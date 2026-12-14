"""Package installs inside a lab run, through the tool cache's mirrors (D-235, KAN-94). The lab pod stays offline: pip,
npm and Terraform/OpenTofu talk only to the cache.

- Python sets: a command that imports a module of a set (lab/python-sets.toml) gets that set installed first, from its
  hash-locked file (`pip --require-hashes --only-binary=:all: --target /tmp/venvs/<set>`); "No module named X" for a
  set's module installs the set and runs the command once more.
- Terraform/OpenTofu providers: when `init` says it cannot get a provider, the newest release for this architecture
  is fetched from the cache into a filesystem mirror (TF_CLI_CONFIG_FILE) and the command runs once more. An exact pin
  (`version = "3.7.2"`, read from init's "versions matching" line) is fetched as pinned; any other constraint gets the newest.
- npm: NPM_CONFIG_REGISTRY points at the cache.
- apt (D-256): APT_CONFIG points apt at the cache's apt mirror with lists and archives under the scratch folder. The
  pod runs as non-root on a read-only root, so dpkg cannot install: BASH_ENV defines an `apt-get`/`apt` function whose
  `install` runs `apt-get install --download-only` (dependencies resolved against the image's dpkg status) and unpacks
  each .deb with `dpkg-deb -x` into <scratch>/apt-root, then puts its bin folders on PATH and its lib folders on
  LD_LIBRARY_PATH. No maintainer scripts run. With the mirror off, apt gets the cache's "apt mirror is off" 404 (the pod
  has no other route anyway).
- Command-line tools (D-245): a command that runs a set's `commands` entry (`aws`, `az`, `ansible-lint`…) gets that set
  installed first; a command that runs an npm tool's command (`wrangler`, `cdk`, `gemini`…, lab/npm/npm-tools.toml) gets
  `npm ci --ignore-scripts` from its committed lock (every package's sha512) into the run's scratch folder.
- npm modules (D-259): a command that loads an npm tool's `modules` entry (`require("playwright-core")`) gets that tool
  installed the same way, with its node_modules on NODE_PATH (CommonJS `require` reads it; ESM `import` does not).
- Homebrew (D-272): every `brew install <formula…>` in the command (plain formula names only) is run once before the
  command, through the bottles-only wrapper (D-269), inside the install time. Unpacking ~11 bottles at 500m CPU ran past
  the command's own time (`brew install wget`); the command's `brew install` then finds them installed and returns fast.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import time
import tomllib
import urllib.parse
import urllib.request
from collections.abc import Callable
from pathlib import Path

from app.execution.lab_tools import InstallClock
from app.tool_mirrors_apt import ARCHIVES

SETS_DIR = Path(os.environ.get("LAB_PYTHON_SETS_DIR") or "/opt/lab-python/sets")
NPM_TOOLS_DIR = Path(os.environ.get("LAB_NPM_TOOLS_DIR") or "/opt/lab-npm")
_IMPORT_RE = re.compile(r"(?:^|[\s;(\"'])(?:import\s+([A-Za-z_][\w.]*)|from\s+([A-Za-z_][\w.]*)\s+import)")
_NO_MODULE_RE = re.compile(r"No module named '([A-Za-z_][\w.]*)'")
# `\s+`: Terraform wraps its error text, so "provider" and the address can be on different lines.
_PROVIDER_RE = re.compile(r"provider\s+(?:(registry\.(?:terraform\.io|opentofu\.org))/)?([a-z0-9_-]+)/([a-z0-9_-]+)")
_VERSION_RE = re.compile(r"^\d+\.\d+\.\d+$")
# "- Finding hashicorp/random versions matching \"3.7.2\"..." (stdout): an exact pin is fetched as pinned.
_PIN_RE = re.compile(r"Finding (?:(registry\.(?:terraform\.io|opentofu\.org))/)?([a-z0-9_-]+)/([a-z0-9_-]+) versions matching \"=?\s*(\d+\.\d+\.\d+)\"")


# D-272: `brew install a b` at the start of a shell command (after `;`, `&&`, `|`, `(`, a newline, `then`, `do`, `else`
# or `sudo`). The arguments stop at the next separator; a call with anything but plain formula names (a flag, a tap or
# file, a quote, a redirect, a variable) is left to the command itself.
_BREW_INSTALL_RE = re.compile(r"(?:^|[;&|(\n]|\b(?:then|do|else|sudo)\s)\s*brew\s+install\s+([^;&|()\n]*)")
_FORMULA_RE = re.compile(r"^[a-z0-9][a-z0-9@+._-]*$")


def brew_installs_in(command: str) -> list[str]:
    """The formulae the command's plain `brew install` calls name, in order, once each (D-272)."""
    names: list[str] = []
    for m in _BREW_INSTALL_RE.finditer(command):
        args = m.group(1).split()
        if args and all(_FORMULA_RE.match(a) for a in args):
            names += args
    return list(dict.fromkeys(names))


def load_sets(sets_dir: Path = SETS_DIR) -> dict[str, tuple[str, ...]]:
    path = sets_dir / "python-sets.toml"
    if not path.is_file():
        return {}
    raw = tomllib.loads(path.read_text(encoding="utf-8"))
    return {name: tuple(s.get("modules") or ()) for name, s in (raw.get("sets") or {}).items() if (sets_dir / f"{name}.txt").is_file()}


def load_set_carries(sets_dir: Path = SETS_DIR) -> dict[str, tuple[str, ...]]:
    """Set → modules its lock also holds without installing it for them (`carries`, D-270): the sentence-transformers
    set carries torch, so `import sentence_transformers, torch` installs that set only, not the torch set as well."""
    path = sets_dir / "python-sets.toml"
    if not path.is_file():
        return {}
    raw = tomllib.loads(path.read_text(encoding="utf-8"))
    return {name: tuple(s.get("carries") or ()) for name, s in (raw.get("sets") or {}).items() if s.get("carries")}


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


def load_npm_modules(tools_dir: Path = NPM_TOOLS_DIR) -> dict[str, str]:
    """npm package name a command may require → the npm tool folder that provides it (D-259)."""
    path = tools_dir / "npm-tools.toml"
    if not path.is_file():
        return {}
    raw = tomllib.loads(path.read_text(encoding="utf-8"))
    return {m: name for name, t in (raw.get("tools") or {}).items() if (tools_dir / name / "package-lock.json").is_file() for m in t.get("modules") or ()}


_NPM_REQUIRE_RE = re.compile(r"""(?:\brequire\s*\(\s*|\bfrom\s+|\bimport\s*\(\s*)["'\\]*(@?[a-z0-9][\w.@/-]*)""")


def npm_modules_in(command: str) -> list[str]:
    """npm package names a command loads: require("x"), import … from "x", import("x"); a subpath counts as its package."""
    out = []
    for m in _NPM_REQUIRE_RE.findall(command):
        parts = m.split("/")
        out.append("/".join(parts[:2]) if m.startswith("@") else parts[0])
    return out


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
    """Environment that points pip, npm, Terraform/OpenTofu, apt and Homebrew at the cache."""
    cache = cache_url.rstrip("/")
    tf_mirror = scratch / "tf-mirror"
    tf_mirror.mkdir(parents=True, exist_ok=True)  # an empty mirror says "no versions", not "lstat … no such file"
    rc = scratch / "terraformrc"
    if not rc.exists():
        rc.write_text(f'provider_installation {{\n  filesystem_mirror {{\n    path = "{tf_mirror}"\n  }}\n}}\n', encoding="utf-8")
    return {
        "PIP_INDEX_URL": f"{cache}/pypi/simple/",
        "PIP_TRUSTED_HOST": cache_host(cache),
        "PIP_ONLY_BINARY": ":all:",
        "NPM_CONFIG_REGISTRY": f"{cache}/npm/",
        "NPM_CONFIG_CACHE": str(scratch / "npm-cache"),
        # D-259: Playwright clients use the pool's browser (LAB_BROWSER_WS); they never download browsers of their own.
        "PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD": "1",
        "TF_CLI_CONFIG_FILE": str(rc),
        **apt_env(cache, scratch),
        **brew_env(cache, scratch),
    }


def brew_env(cache: str, scratch: Path) -> dict[str, str]:
    """Homebrew through the cache (D-263): the signed package list from the brew mirror, and bottles and their
    manifests through it as a ghcr.io proxy, never ghcr.io itself (NO_FALLBACK). Its download cache, temp and logs go
    in the run's scratch folder. Dockerfile.lab sets the rest (no auto-update, no analytics, no GitHub API)."""
    d = scratch / "brew"
    for sub in ("cache", "tmp", "logs"):
        (d / sub).mkdir(parents=True, exist_ok=True)
    return {
        "HOMEBREW_API_DOMAIN": f"{cache}/brew/api",
        "HOMEBREW_ARTIFACT_DOMAIN": f"{cache}/brew",
        "HOMEBREW_ARTIFACT_DOMAIN_NO_FALLBACK": "1",
        "HOMEBREW_CACHE": str(d / "cache"),
        "HOMEBREW_TEMP": str(d / "tmp"),
        "HOMEBREW_LOGS": str(d / "logs"),
    }


UBUNTU_SOURCES = Path("/etc/apt/sources.list.d/ubuntu.sources")

APT_SHELL = r"""# Lab apt (D-256): `apt-get install` unpacks into $LAB_APT_ROOT; a non-root pod cannot run dpkg.
sudo() {  # `sudo apt-get install` reaches the function below; other commands run as they would without it
  local -a args=("$@"); while [ "${#args[@]}" -gt 0 ] && [ "${args[0]#-}" != "${args[0]}" ]; do args=("${args[@]:1}"); done
  case "${args[0]}" in apt-get|apt) "${args[@]}" ;; *) if command -v sudo >/dev/null 2>&1; then command sudo "$@"; else "$@"; fi ;; esac
}
apt-get() {
  local a skip=0 inst=0 deb; local -a pkgs=()
  for a in "$@"; do
    if [ "$skip" = 1 ]; then skip=0; continue; fi
    case "$a" in -o|-t|-c|--option|--target-release|--config-file) skip=1 ;; install) inst=1 ;; -*) ;; *) [ "$inst" = 1 ] && pkgs+=("$a") ;; esac
  done
  if [ "$inst" != 1 ]; then command apt-get "$@"; return; fi
  [ "${#pkgs[@]}" -gt 0 ] || return 0
  ls "$LAB_APT_DIR"/lists/*_Packages* >/dev/null 2>&1 || command apt-get -q update || return
  rm -f "$LAB_APT_DIR"/archives/*.deb
  command apt-get -q -y --download-only install "${pkgs[@]}" || return
  for deb in "$LAB_APT_DIR"/archives/*.deb; do
    [ -e "$deb" ] || continue
    dpkg-deb -x "$deb" "$LAB_APT_ROOT" || return
  done
  local r="$LAB_APT_ROOT" t; t="$(uname -m)-linux-gnu"
  export PATH="$r/usr/local/bin:$r/usr/bin:$r/usr/sbin:$r/bin:$r/sbin:$PATH"
  export LD_LIBRARY_PATH="$r/usr/lib/$t:$r/lib/$t:$r/usr/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
  echo "lab: unpacked ${pkgs[*]} into $r (no maintainer scripts: the lab runs as non-root)" >&2
}
apt() { case "$1" in install|update|download|source) apt-get "$@" ;; *) command apt "$@" ;; esac; }
"""


def _apt_sources(cache: str, sources: Path = UBUNTU_SOURCES) -> str:
    """The image's Ubuntu sources (deb822) with every URI moved to the cache's apt mirror; suites, components and
    Signed-By stay, so apt checks the archive's signatures with the image's keyring."""
    out: list[str] = []
    stanzas = sources.read_text(encoding="utf-8").split("\n\n") if sources.is_file() else []
    for stanza in stanzas:
        fields = dict(line.split(":", 1) for line in stanza.splitlines() if ":" in line and not line.startswith(("#", " ")))
        fields = {k.strip(): v.strip() for k, v in fields.items()}
        if "deb" not in fields.get("Types", "").split():
            continue
        uris = []
        for uri in fields.get("URIs", "").split():
            parts = urllib.parse.urlsplit(uri)
            root = parts.path.strip("/")
            if root not in ("ubuntu", "ubuntu-ports"):
                continue
            host = parts.hostname or ""
            if ARCHIVES.get(host) != root:  # a build-time mirror (Dockerfile.lab: azure, kernel.org): the archive it copies
                host = "ports.ubuntu.com" if root == "ubuntu-ports" else ("security.ubuntu.com" if "security" in host else "archive.ubuntu.com")
            uris.append(f"{cache}/apt/{host}/{root}/")
        if not uris:
            continue
        lines = ["Types: deb", f"URIs: {' '.join(dict.fromkeys(uris))}", f"Suites: {fields.get('Suites', '')}", f"Components: {fields.get('Components', '')}"]
        if fields.get("Signed-By"):
            lines.append(f"Signed-By: {fields['Signed-By']}")
        out.append("\n".join(lines))
    return "\n\n".join(out) + "\n"


def apt_env(cache: str, scratch: Path, sources: Path = UBUNTU_SOURCES) -> dict[str, str]:
    """APT_CONFIG and BASH_ENV for apt through the cache (files written once per scratch folder)."""
    d = scratch / "apt"
    conf = d / "apt.conf"
    if not conf.exists():
        for sub in ("lists/partial", "archives/partial", "cache", "sources.list.d", "log"):
            (d / sub).mkdir(parents=True, exist_ok=True)
        (d / "sources.list").write_text("", encoding="utf-8")
        (d / "sources.list.d" / "lab-cache.sources").write_text(_apt_sources(cache, sources), encoding="utf-8")
        (d / "lab-apt.sh").write_text(APT_SHELL, encoding="utf-8")
        conf.write_text("".join(f'{k} "{v}";\n' for k, v in {
            "Dir::Etc::SourceList": d / "sources.list", "Dir::Etc::SourceParts": d / "sources.list.d",
            "Dir::State::Lists": d / "lists", "Dir::State::extended_states": d / "extended_states",
            "Dir::Cache": d / "cache", "Dir::Cache::Archives": d / "archives", "Dir::Cache::pkgcache": "", "Dir::Cache::srcpkgcache": "",
            "Dir::Log": d / "log", "Debug::NoLocking": "true", "Acquire::Languages": "none",
        }.items()), encoding="utf-8")
    return {"APT_CONFIG": str(conf), "BASH_ENV": str(d / "lab-apt.sh"), "LAB_APT_DIR": str(d), "LAB_APT_ROOT": str(scratch / "apt-root")}


# pip's words when the cache's PyPI mirror did not answer (D-276): the cache pod being replaced, or the mesh with no
# ready endpoint. A locked set's pins are all in the mirror, so "versions: none" there means no answer, not no release.
_MIRROR_UNREACHABLE_RE = re.compile(
    r"from versions: none|Connection refused|NewConnectionError|Max retries exceeded|Connection reset|RemoteDisconnected|"
    r"Read timed out|Temporary failure in name resolution|no healthy upstream|503 Service Unavailable",
    re.IGNORECASE,
)


def mirror_unreachable(output: str) -> bool:
    """Whether an install failed because the tool cache did not answer (worth trying again), not for another reason."""
    return bool(_MIRROR_UNREACHABLE_RE.search(output or ""))


class Packages:
    """Installs Python sets and providers for one run, and says what it did."""

    def __init__(self, cache_url: str, arch: str, scratch: Path, sets_dir: Path = SETS_DIR, python: str = "python3", npm_dir: Path = NPM_TOOLS_DIR, npm: str = "npm", brew: str = "brew"):
        self.cache, self.arch, self.scratch, self.sets_dir, self.python = cache_url.rstrip("/"), arch, scratch, sets_dir, python
        self.npm_dir, self.npm, self.brew = npm_dir, npm, brew
        self.sets = load_sets(sets_dir)
        self.carries = load_set_carries(sets_dir)
        self.set_commands = load_set_commands(sets_dir)
        self.npm_tools = load_npm_tools(npm_dir)
        self.npm_modules = load_npm_modules(npm_dir)
        self.npm_bins: list[str] = []
        self.npm_paths: list[str] = []  # node_modules folders for NODE_PATH (D-259)
        self.installed: list[str] = []
        self.errors: list[str] = []
        self._done: set[str] = set()
        self.clock: InstallClock | None = None  # the installs' own time (D-254); run_sandbox sets it
        # D-274: told about every install as it ends (what, ok, seconds, attempt, reason), for the pod's own log lines.
        self.on_install: Callable[[str, bool, float, int, str], None] | None = None

    def _note(self, what: str, ok: bool, t0: float, attempt: int = 1) -> None:
        """Tell on_install how one install ended; a failure's reason is the error it just recorded."""
        if self.on_install is not None:
            self.on_install(what, ok, time.monotonic() - t0, attempt, "" if ok else (self.errors[-1] if self.errors else "failed"))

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
        for tool in [self.npm_tools[c] for c in commands if c in self.npm_tools]:
            new = self._npm_tool(tool) or new
        return new

    def need_npm_modules(self, modules: list[str]) -> bool:
        """Install the npm tools that provide these packages (D-259). True when something new was installed."""
        new = False
        for tool in [self.npm_modules[m] for m in modules if m in self.npm_modules]:
            new = self._npm_tool(tool) or new
        return new

    def _npm_tool(self, tool: str) -> bool:
        if f"npm:{tool}" in self._done:
            return False
        self._done.add(f"npm:{tool}")
        return self._npm_ci(tool)

    def _npm_ci(self, tool: str) -> bool:
        t0 = time.monotonic()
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
            self._note(f"npm tool {tool}", False, t0)
            return False
        if p.returncode == 0:
            self.installed.append(f"npm tool {tool}")
            self.npm_bins.append(str(target / "node_modules" / ".bin"))
            self.npm_paths.append(str(target / "node_modules"))
            self._note(f"npm tool {tool}", True, t0)
            return True
        self.errors.append(f"npm tool {tool}: {(p.stderr or p.stdout).strip()[-300:]}")
        self._note(f"npm tool {tool}", False, t0)
        return False

    def need_brew(self, formulae: list[str]) -> bool:
        """Pour these formulae before the command, through the bottles-only wrapper on PATH (D-269, D-272), inside the
        install time. Tried LAB_INSTALL_ATTEMPTS times, LAB_INSTALL_WAIT_SECONDS apart; a refusal is not tried again.
        True when something new was installed."""
        todo = [f for f in formulae if f"brew:{f}" not in self._done]
        if not todo or shutil.which(self.brew) is None:
            return False
        self._done.update(f"brew:{f}" for f in todo)
        what = "brew " + " ".join(todo)
        env = {**os.environ, **mirror_env(self.cache, self.scratch)}
        attempts = max(1, int(os.environ.get("LAB_INSTALL_ATTEMPTS") or 1))
        wait_s = max(0.0, float(os.environ.get("LAB_INSTALL_WAIT_SECONDS") or 0))
        for n in range(attempts):
            t0 = time.monotonic()
            p = self._run(what, [self.brew, "install", *todo], float(os.environ.get("LAB_INSTALL_TIMEOUT_SECONDS") or 600), cwd=self.scratch, env=env)
            if p is None:  # out of install time: the error says so
                self._note(what, False, t0, n + 1)
                return False
            if p.returncode == 0:
                self.installed += [f"brew {f}" for f in todo]
                self._note(what, True, t0, n + 1)
                return True
            out = (p.stderr or p.stdout).strip()
            if "(D-269)" in out or "No available formula" in out or n + 1 == attempts:
                self.errors.append(f"{what}: {out[-300:]}")
                self._note(what, False, t0, n + 1)
                return False
            if self.on_install is not None:
                self.on_install(what, False, time.monotonic() - t0, n + 1, f"{out[-200:]} (trying again)")
            if wait_s:
                time.sleep(wait_s)
        return False

    def need_modules(self, modules: list[str]) -> bool:
        """Install the sets holding these modules. True when something new was installed."""
        wanted = {m: n for m in modules if (n := set_for(m, self.sets))}
        chosen = set(wanted.values()) | {s for s in self.sets if f"python set {s}" in self.installed}

        def carried(module: str, own: str) -> bool:  # another chosen set's lock already holds it
            return any(module == c or module.startswith(c + ".") for s in chosen if s != own for c in self.carries.get(s, ()))

        return self._install_sets([n for m, n in wanted.items() if not carried(m, n)])

    def _install_sets(self, names: list[str]) -> bool:
        """pip-install these Python sets from the cache's PyPI mirror. A failure that means the mirror did not answer
        (pip's "from versions: none", a refused or dropped connection, D-276) is tried again, LAB_INSTALL_ATTEMPTS
        times, LAB_INSTALL_WAIT_SECONDS apart, inside the install time; any other failure is not."""
        new = False
        attempts = max(1, int(os.environ.get("LAB_INSTALL_ATTEMPTS") or 1))
        wait_s = max(0.0, float(os.environ.get("LAB_INSTALL_WAIT_SECONDS") or 0))
        for name in names:
            if name in self._done:
                continue
            self._done.add(name)
            what = f"python set {name}"
            target = self.scratch / "venvs" / name
            for n in range(attempts):
                t0 = time.monotonic()
                p = self._run(
                    what,
                    [self.python, "-m", "pip", "install", "--no-cache-dir", "--disable-pip-version-check", "--require-hashes", "--only-binary=:all:",
                     "--target", str(target), "--index-url", f"{self.cache}/pypi/simple/", "--trusted-host", cache_host(self.cache), "-r", str(self.sets_dir / f"{name}.txt")],
                    int(os.environ.get("LAB_PYTHON_SET_TIMEOUT_SECONDS") or 600),
                )
                if p is None:
                    self._note(what, False, t0, n + 1)
                    break
                if p.returncode == 0:
                    self.installed.append(what)
                    new = True
                    self._note(what, True, t0, n + 1)
                    break
                out = (p.stderr or p.stdout).strip()
                if n + 1 == attempts or not mirror_unreachable(out):
                    self.errors.append(f"{what}: {out[-300:]}")
                    self._note(what, False, t0, n + 1)
                    break
                if self.on_install is not None:
                    self.on_install(what, False, time.monotonic() - t0, n + 1, f"{out[-200:]} (trying again)")
                if wait_s:
                    time.sleep(wait_s)
        return new

    def need_providers(self, command: str, stderr: str) -> bool:
        """After a failed `init`: fetch every provider the error names. True when something was fetched."""
        if not re.search(r"\b(terraform|tofu)\b[^|;&]*\binit\b", command):
            return False
        default_host = "registry.opentofu.org" if re.search(r"\btofu\b", command) else "registry.terraform.io"
        new = False
        pins = {(h or default_host, n, t): v for h, n, t, v in _PIN_RE.findall(stderr)}
        for host, ns, typ in dict.fromkeys(_PROVIDER_RE.findall(stderr)):
            host = host or default_host
            key = f"{host}/{ns}/{typ}"
            if key in self._done:
                continue
            self._done.add(key)
            t0 = time.monotonic()
            if (t := self._timeout(f"provider {key}", 60)) is None:
                self._note(f"provider {key}", False, t0)
                continue
            try:
                with urllib.request.urlopen(f"{self.cache}/terraform/{key}/versions", timeout=t) as r:  # noqa: S310 - the cache
                    versions = json.loads(r.read()).get("versions") or []
                ok = [v["version"] for v in versions if _VERSION_RE.match(v.get("version", "")) and any(
                    p.get("os") == "linux" and p.get("arch") == self.arch for p in v.get("platforms") or [])]
                if not ok:
                    raise RuntimeError(f"no release for linux_{self.arch}")
                pinned = pins.get((host, ns, typ))
                if pinned and pinned not in ok:
                    raise RuntimeError(f"version {pinned} has no release for linux_{self.arch}")
                ver = pinned or max(ok, key=lambda s: tuple(int(x) for x in s.split(".")))
                if (t := self._timeout(f"provider {key} {ver}", 300)) is None:
                    self._note(f"provider {key}", False, t0)
                    continue
                with urllib.request.urlopen(f"{self.cache}/terraform/{key}/{ver}/linux_{self.arch}.zip", timeout=t) as r:  # noqa: S310
                    data = r.read()
                dest = self.scratch / "tf-mirror" / host / ns / typ / f"terraform-provider-{typ}_{ver}_linux_{self.arch}.zip"
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(data)
                self.installed.append(f"provider {key} {ver}")
                self._note(f"provider {key} {ver}", True, t0)
                new = True
            except Exception as e:
                timed_out = isinstance(e, TimeoutError) and self.clock is not None and self.clock.left() <= 0
                self.errors.append(self.clock.over(f"provider {key}") if timed_out and self.clock else f"provider {key}: {str(e)[:200]}")
                self._note(f"provider {key}", False, t0)
        return new
