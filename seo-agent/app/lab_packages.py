"""Package installs inside a lab run, through the tool cache's mirrors (D-235, KAN-94). The lab pod stays offline: pip,
npm and Terraform/OpenTofu talk only to the cache.

- Python sets: a command that imports a module of a set (lab/python-sets.toml) gets that set installed first, from its
  hash-locked file (`pip --require-hashes --only-binary=:all: --target /tmp/venvs/<set>`); "No module named X" for a
  set's module installs the set and runs the command once more.
- Terraform/OpenTofu providers: when `init` says it cannot get a provider, the newest release for this architecture
  is fetched from the cache into a filesystem mirror (TF_CLI_CONFIG_FILE) and the command runs once more. Version
  constraints in the configuration are not read: an article pinning an older provider gets the newest.
- npm: NPM_CONFIG_REGISTRY points at the cache.
- Command-line tools (D-245): a command that runs a set's `commands` entry (`aws`, `az`, `ansible-lint`…) gets that set
  installed first; a command that runs an npm tool's command (`wrangler`, `cdk`, `gemini`…, lab/npm/npm-tools.toml) gets
  `npm ci --ignore-scripts` from its committed lock (every package's sha512) into the run's scratch folder.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tomllib
import urllib.parse
import urllib.request
from pathlib import Path

from app.execution.lab_tools import InstallClock

SETS_DIR = Path(os.environ.get("LAB_PYTHON_SETS_DIR") or "/opt/lab-python/sets")
NPM_TOOLS_DIR = Path(os.environ.get("LAB_NPM_TOOLS_DIR") or "/opt/lab-npm")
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


def load_set_commands(sets_dir: Path = SETS_DIR) -> dict[str, str]:
    """Command name → the Python set that provides it (sets with a lock file only)."""
    path = sets_dir / "python-sets.toml"
    if not path.is_file():
        return {}
    raw = tomllib.loads(path.read_text(encoding="utf-8"))
    return {c: name for name, s in (raw.get("sets") or {}).items() if (sets_dir / f"{name}.txt").is_file() for c in s.get("commands") or ()}


def load_npm_tools(tools_dir: Path = NPM_TOOLS_DIR) -> dict[str, str]:
    """Command name → the npm tool folder that provides it (folders with a package-lock.json only)."""
    path = tools_dir / "npm-tools.toml"
    if not path.is_file():
        return {}
    raw = tomllib.loads(path.read_text(encoding="utf-8"))
    return {c: name for name, t in (raw.get("tools") or {}).items() if (tools_dir / name / "package-lock.json").is_file() for c in t.get("commands") or ()}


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


def cache_host(cache_url: str) -> str:
    """The cache's host name. The cache is plain HTTP inside the cluster, and pip ignores an HTTP index unless its host is
    trusted (live run 2026-12-14: "use HTTPS instead … --trusted-host", every set failed with "from versions: none").
    Trusting it costs nothing: pip still checks every file against the lock's sha256 (--require-hashes)."""
    return urllib.parse.urlsplit(cache_url).hostname or ""


def mirror_env(cache_url: str, scratch: Path) -> dict[str, str]:
    """Environment that points pip, npm and Terraform/OpenTofu at the cache."""
    cache = cache_url.rstrip("/")
    tf_mirror = scratch / "tf-mirror"
    rc = scratch / "terraformrc"
    if not rc.exists():
        rc.write_text(f'provider_installation {{\n  filesystem_mirror {{\n    path = "{tf_mirror}"\n  }}\n}}\n', encoding="utf-8")
    return {
        "PIP_INDEX_URL": f"{cache}/pypi/simple/",
        "PIP_TRUSTED_HOST": cache_host(cache),
        "PIP_ONLY_BINARY": ":all:",
        "NPM_CONFIG_REGISTRY": f"{cache}/npm/",
        "NPM_CONFIG_CACHE": str(scratch / "npm-cache"),
        "TF_CLI_CONFIG_FILE": str(rc),
    }


class Packages:
    """Installs Python sets and providers for one run, and says what it did."""

    def __init__(self, cache_url: str, arch: str, scratch: Path, sets_dir: Path = SETS_DIR, python: str = "python3", npm_dir: Path = NPM_TOOLS_DIR, npm: str = "npm"):
        self.cache, self.arch, self.scratch, self.sets_dir, self.python = cache_url.rstrip("/"), arch, scratch, sets_dir, python
        self.npm_dir, self.npm = npm_dir, npm
        self.sets = load_sets(sets_dir)
        self.set_commands = load_set_commands(sets_dir)
        self.npm_tools = load_npm_tools(npm_dir)
        self.npm_bins: list[str] = []
        self.installed: list[str] = []
        self.errors: list[str] = []
        self._done: set[str] = set()
        self.clock: InstallClock | None = None  # the installs' own time (D-254); run_sandbox sets it

    def _timeout(self, what: str, cap: float) -> float | None:
        """The time `what` may take: what is left of the install time, at most `cap`. None (and an error) when the
        install time is already over."""
        if self.clock is None:
            return cap
        if self.clock.left() <= 0:
            self.errors.append(self.clock.over(what))
            return None
        return self.clock.timeout(cap)

    def _run(self, what: str, argv: list[str], cap: float, **kw: object) -> subprocess.CompletedProcess[str] | None:
        """One install command. None (and an error that says so) when it ran past the install time."""
        timeout = self._timeout(what, cap)
        if timeout is None:
            return None
        try:
            return subprocess.run(argv, capture_output=True, text=True, timeout=timeout, check=False, **kw)  # type: ignore[call-overload]  # noqa: S603
        except subprocess.TimeoutExpired:
            self.errors.append(self.clock.over(what) if self.clock else f"installing {what} took longer than {int(cap)} s")
            return None

    @property
    def python_paths(self) -> list[str]:
        return [str(self.scratch / "venvs" / s) for s in sorted(self._done) if s in self.sets and f"python set {s}" in self.installed]

    def need_commands(self, commands: list[str]) -> bool:
        """Install the Python sets and npm tools that provide these commands (D-245). True when something new was installed."""
        new = self._install_sets([self.set_commands[c] for c in commands if c in self.set_commands])
        for c in commands:
            tool = self.npm_tools.get(c)
            if tool and f"npm:{tool}" not in self._done:
                self._done.add(f"npm:{tool}")
                new = self._npm_ci(tool) or new
        return new

    def _npm_ci(self, tool: str) -> bool:
        target = self.scratch / "npm" / tool
        target.mkdir(parents=True, exist_ok=True)
        for f in ("package.json", "package-lock.json"):
            shutil.copyfile(self.npm_dir / tool / f, target / f)
        env = {**os.environ, **mirror_env(self.cache, self.scratch), "HOME": str(self.scratch)}
        p = self._run(
            f"npm tool {tool}", [self.npm, "ci", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error"],
            int(os.environ.get("LAB_NPM_TOOL_TIMEOUT_SECONDS") or 600), cwd=target, env=env,
        )
        if p is None:
            return False
        if p.returncode == 0:
            self.installed.append(f"npm tool {tool}")
            self.npm_bins.append(str(target / "node_modules" / ".bin"))
            return True
        self.errors.append(f"npm tool {tool}: {(p.stderr or p.stdout).strip()[-300:]}")
        return False

    def need_modules(self, modules: list[str]) -> bool:
        """Install the sets holding these modules. True when something new was installed."""
        return self._install_sets([n for n in (set_for(m, self.sets) for m in modules) if n])

    def _install_sets(self, names: list[str]) -> bool:
        new = False
        for name in names:
            if name in self._done:
                continue
            self._done.add(name)
            target = self.scratch / "venvs" / name
            p = self._run(
                f"python set {name}",
                [self.python, "-m", "pip", "install", "--no-cache-dir", "--disable-pip-version-check", "--require-hashes", "--only-binary=:all:",
                 "--target", str(target), "--index-url", f"{self.cache}/pypi/simple/", "--trusted-host", cache_host(self.cache), "-r", str(self.sets_dir / f"{name}.txt")],
                int(os.environ.get("LAB_PYTHON_SET_TIMEOUT_SECONDS") or 600),
            )
            if p is None:
                continue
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
            if (t := self._timeout(f"provider {key}", 60)) is None:
                continue
            try:
                with urllib.request.urlopen(f"{self.cache}/terraform/{key}/versions", timeout=t) as r:  # noqa: S310 - the cache
                    versions = json.loads(r.read()).get("versions") or []
                ok = [v["version"] for v in versions if _VERSION_RE.match(v.get("version", "")) and any(
                    p.get("os") == "linux" and p.get("arch") == self.arch for p in v.get("platforms") or [])]
                if not ok:
                    raise RuntimeError(f"no release for linux_{self.arch}")
                ver = max(ok, key=lambda s: tuple(int(x) for x in s.split(".")))
                if (t := self._timeout(f"provider {key} {ver}", 300)) is None:
                    continue
                with urllib.request.urlopen(f"{self.cache}/terraform/{key}/{ver}/linux_{self.arch}.zip", timeout=t) as r:  # noqa: S310
                    data = r.read()
                dest = self.scratch / "tf-mirror" / host / ns / typ / f"terraform-provider-{typ}_{ver}_linux_{self.arch}.zip"
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(data)
                self.installed.append(f"provider {key} {ver}")
                new = True
            except Exception as e:
                timed_out = isinstance(e, TimeoutError) and self.clock is not None and self.clock.left() <= 0
                self.errors.append(self.clock.over(f"provider {key}") if timed_out and self.clock else f"provider {key}: {str(e)[:200]}")
        return new
