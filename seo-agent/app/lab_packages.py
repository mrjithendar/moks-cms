"""Package installs inside a lab run, through the tool cache's mirrors (D-235, KAN-94). The lab pod stays offline: pip,
npm and Terraform/OpenTofu talk only to the cache.

- Python sets: a command that imports a module of a set (lab/python-sets.toml) gets that set installed first, from its
  hash-locked file (`pip --require-hashes --only-binary=:all: --target /tmp/venvs/<set>`); "No module named X" for a
  set's module installs the set and runs the command once more.
- Terraform/OpenTofu providers: when `init` says it cannot get a provider, the newest release for this architecture
  is fetched from the cache into a filesystem mirror (TF_CLI_CONFIG_FILE) and the command runs once more. Version
  constraints in the configuration are not read: an article pinning an older provider gets the newest.
- npm: NPM_CONFIG_REGISTRY points at the cache.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import tomllib
import urllib.request
from pathlib import Path

SETS_DIR = Path(os.environ.get("LAB_PYTHON_SETS_DIR") or "/opt/lab-python/sets")
_IMPORT_RE = re.compile(r"(?:^|[\s;(\"'])(?:import\s+([A-Za-z_][\w.]*)|from\s+([A-Za-z_][\w.]*)\s+import)")
_NO_MODULE_RE = re.compile(r"No module named '([A-Za-z_][\w.]*)'")
_PROVIDER_RE = re.compile(r"provider (?:(registry\.(?:terraform\.io|opentofu\.org))/)?([a-z0-9_-]+)/([a-z0-9_-]+)")
_VERSION_RE = re.compile(r"^\d+\.\d+\.\d+$")


def load_sets(sets_dir: Path = SETS_DIR) -> dict[str, tuple[str, ...]]:
    path = sets_dir / "python-sets.toml"
    if not path.is_file():
        return {}
    raw = tomllib.loads(path.read_text(encoding="utf-8"))
    return {name: tuple(s.get("modules") or ()) for name, s in (raw.get("sets") or {}).items() if (sets_dir / f"{name}.txt").is_file()}


def set_for(module: str, sets: dict[str, tuple[str, ...]]) -> str | None:
    for name, modules in sets.items():
        for m in modules:
            if module == m or module.startswith(m + ".") or m.startswith(module + "."):
                return name
    return None


def imports_in(command: str) -> list[str]:
    return [a or b for a, b in _IMPORT_RE.findall(command)]


def missing_modules(stderr: str) -> list[str]:
    return _NO_MODULE_RE.findall(stderr)


def mirror_env(cache_url: str, scratch: Path) -> dict[str, str]:
    """Environment that points pip, npm and Terraform/OpenTofu at the cache."""
    cache = cache_url.rstrip("/")
    tf_mirror = scratch / "tf-mirror"
    rc = scratch / "terraformrc"
    if not rc.exists():
        rc.write_text(f'provider_installation {{\n  filesystem_mirror {{\n    path = "{tf_mirror}"\n  }}\n}}\n', encoding="utf-8")
    return {
        "PIP_INDEX_URL": f"{cache}/pypi/simple/",
        "PIP_ONLY_BINARY": ":all:",
        "NPM_CONFIG_REGISTRY": f"{cache}/npm/",
        "NPM_CONFIG_CACHE": str(scratch / "npm-cache"),
        "TF_CLI_CONFIG_FILE": str(rc),
    }


class Packages:
    """Installs Python sets and providers for one run, and says what it did."""

    def __init__(self, cache_url: str, arch: str, scratch: Path, sets_dir: Path = SETS_DIR, python: str = "python3"):
        self.cache, self.arch, self.scratch, self.sets_dir, self.python = cache_url.rstrip("/"), arch, scratch, sets_dir, python
        self.sets = load_sets(sets_dir)
        self.installed: list[str] = []
        self.errors: list[str] = []
        self._done: set[str] = set()

    @property
    def python_paths(self) -> list[str]:
        return [str(self.scratch / "venvs" / s) for s in sorted(self._done) if s in self.sets and f"python set {s}" in self.installed]

    def need_modules(self, modules: list[str]) -> bool:
        """Install the sets holding these modules. True when something new was installed."""
        new = False
        for module in modules:
            name = set_for(module, self.sets)
            if not name or name in self._done:
                continue
            self._done.add(name)
            target = self.scratch / "venvs" / name
            p = subprocess.run(  # noqa: S603
                [self.python, "-m", "pip", "install", "--no-cache-dir", "--disable-pip-version-check", "--require-hashes", "--only-binary=:all:",
                 "--target", str(target), "--index-url", f"{self.cache}/pypi/simple/", "-r", str(self.sets_dir / f"{name}.txt")],
                capture_output=True, text=True, timeout=int(os.environ.get("LAB_PYTHON_SET_TIMEOUT_SECONDS") or 600), check=False,
            )
            if p.returncode == 0:
                self.installed.append(f"python set {name}")
                new = True
            else:
                self.errors.append(f"python set {name}: {(p.stderr or p.stdout).strip()[-300:]}")
        return new

    def need_providers(self, command: str, stderr: str) -> bool:
        """After a failed `init`: fetch every provider the error names. True when something was fetched."""
        if not re.search(r"\b(terraform|tofu)\b[^|;&]*\binit\b", command):
            return False
        default_host = "registry.opentofu.org" if re.search(r"\btofu\b", command) else "registry.terraform.io"
        new = False
        for host, ns, typ in dict.fromkeys(_PROVIDER_RE.findall(stderr)):
            host = host or default_host
            key = f"{host}/{ns}/{typ}"
            if key in self._done:
                continue
            self._done.add(key)
            try:
                with urllib.request.urlopen(f"{self.cache}/terraform/{key}/versions", timeout=60) as r:  # noqa: S310 - the cache
                    versions = json.loads(r.read()).get("versions") or []
                ok = [v["version"] for v in versions if _VERSION_RE.match(v.get("version", "")) and any(
                    p.get("os") == "linux" and p.get("arch") == self.arch for p in v.get("platforms") or [])]
                if not ok:
                    raise RuntimeError(f"no release for linux_{self.arch}")
                ver = max(ok, key=lambda s: tuple(int(x) for x in s.split(".")))
                with urllib.request.urlopen(f"{self.cache}/terraform/{key}/{ver}/linux_{self.arch}.zip", timeout=300) as r:  # noqa: S310
                    data = r.read()
                dest = self.scratch / "tf-mirror" / host / ns / typ / f"terraform-provider-{typ}_{ver}_linux_{self.arch}.zip"
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(data)
                self.installed.append(f"provider {key} {ver}")
                new = True
            except Exception as e:
                self.errors.append(f"provider {key}: {str(e)[:200]}")
        return new
