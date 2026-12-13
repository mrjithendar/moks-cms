"""The ephemeral lab's tool list (app/data/lab_tools.toml, D-158): what Dockerfile.lab installs, what CI checks in the
built image, and what the article writer is told the sandbox has.

Standard library only, and no imports from the rest of the app: the lab image runs this file with Ubuntu's python3.

    python3 app/execution/lab_tools.py install --arch amd64 --dest /usr/local/bin   # Dockerfile.lab
    python3 app/execution/lab_tools.py check                                        # CI's lab image smoke test
    python3 app/execution/lab_tools.py check --cache-tools amd64                   # CI: fetch + run every cache tool

A tool with `install = "cache"` is not built into the image (D-225, KAN-93): a lab run that needs it fetches it from the
in-cluster tool cache (app/tool_cache.py), which downloads only the URLs on this list and checks every sha256. The lab
runner checks the sha256 again before it runs anything.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import os
import re
import shlex
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import tomllib
import urllib.error
import urllib.request
import zipfile
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from functools import cache
from pathlib import Path

CATALOGUE = Path(__file__).resolve().parent.parent / "data" / "lab_tools.toml"
ARCHES = ("amd64", "arm64")
_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9._+-]*$")  # + for g++
_MODULE_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$")
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
_ARCH_NAME_RE = re.compile(r"^[A-Za-z0-9._-]+$")
INSTALLS = ("image", "cache")
# How safe it is to run a fallback in a tool's place: drop-in (same command line, e.g. tofu for terraform) or none.
COMPATS = ("drop-in", "none")


@dataclass(frozen=True)
class LabTool:
    name: str
    version: str
    check: str
    url: str
    sha256: dict[str, str]
    member: str = ""
    install: str = "image"
    fallbacks: tuple[str, ...] = ()
    compat: str = "none"
    # What the project calls each architecture in its file names (x86_64, aarch64, 64bit…); empty = amd64/arm64.
    arch_names: dict[str, str] = field(default_factory=dict)

    def url_for(self, arch: str) -> str:
        return self.url.format(version=self.version, arch=self.arch_names.get(arch, arch))

    def member_for(self, arch: str) -> str:
        return self.member.format(version=self.version, arch=self.arch_names.get(arch, arch))


@dataclass(frozen=True)
class Catalogue:
    base_commands: tuple[str, ...]
    tools: tuple[LabTool, ...]
    python_modules: tuple[str, ...] = ()

    def image_tools(self) -> tuple[LabTool, ...]:
        return tuple(t for t in self.tools if t.install == "image")

    def cache_tools(self) -> tuple[LabTool, ...]:
        return tuple(t for t in self.tools if t.install == "cache")

    def tool(self, name: str) -> LabTool | None:
        return next((t for t in self.tools if t.name == name), None)

    def commands(self) -> list[str]:
        """Every command the sandbox has besides bash and coreutils, in the list's order (image tools only)."""
        return [*self.base_commands, *(t.name for t in self.image_tools())]

    def describe(self, cache_on: bool = False) -> str:
        """For the writer and the run log: "bash, coreutils, curl, …, kubectl v1.32.3, terraform 1.17.3". With the tool
        cache on, also the tools a run installs when a command needs them."""
        commands = ", ".join(["bash", "coreutils", *self.base_commands, *(f"{t.name} {t.version}" for t in self.image_tools())])
        if cache_on and self.cache_tools():
            commands += "; installed when a command needs them: " + ", ".join(f"{t.name} {t.version}" for t in self.cache_tools())
        if not self.python_modules:
            return commands
        return f"{commands}; python3 can import {', '.join(self.python_modules)}"


def load(path: Path = CATALOGUE) -> Catalogue:
    """Read and check the list. Raises ValueError naming the entry and field that is wrong."""
    with open(path, "rb") as f:
        raw = tomllib.load(f)
    base = raw.get("base_commands") or []
    if not isinstance(base, list) or not all(isinstance(c, str) and _NAME_RE.match(c) for c in base):
        raise ValueError(f"{path.name}: base_commands must be a list of command names")
    modules = raw.get("python_modules") or []
    if not isinstance(modules, list) or not all(isinstance(m, str) and _MODULE_RE.match(m) for m in modules):
        raise ValueError(f"{path.name}: python_modules must be a list of importable module names")
    tools: list[LabTool] = []
    for name, t in (raw.get("tools") or {}).items():
        where = f"{path.name} [tools.{name}]"
        if not _NAME_RE.match(name) or name in base:
            raise ValueError(f"{where}: the name must be a command name, not already in base_commands")
        if not isinstance(t, dict):
            raise ValueError(f"{where}: must be a table")
        for key in ("version", "check", "url"):
            if not isinstance(t.get(key), str) or not t[key].strip():
                raise ValueError(f"{where}: {key} is missing")
        if not t["url"].startswith("https://") or "{arch}" not in t["url"]:
            raise ValueError(f"{where}: url must be https:// and contain {{arch}}")
        if shlex.split(t["check"])[0] != name:
            raise ValueError(f"{where}: check must run {name} itself")
        sha = t.get("sha256")
        if not isinstance(sha, dict) or sorted(sha) != sorted(ARCHES) or not all(isinstance(v, str) and _SHA256_RE.match(v) for v in sha.values()):
            raise ValueError(f"{where}: sha256 needs a 64-character lowercase hex value for each of {', '.join(ARCHES)}")
        member = t.get("member", "")
        if not isinstance(member, str):
            raise ValueError(f"{where}: member must be a path inside the archive")
        archive = t["url"].endswith((".tar.gz", ".tgz", ".zip"))
        if archive != bool(member):
            raise ValueError(f"{where}: member is needed for a .tar.gz or .zip download, and only then")
        install = t.get("install", "image")
        if install not in INSTALLS:
            raise ValueError(f"{where}: install must be one of {', '.join(INSTALLS)}")
        fallbacks = t.get("fallbacks", [])
        if not isinstance(fallbacks, list) or not all(isinstance(f, str) and f != name for f in fallbacks):
            raise ValueError(f"{where}: fallbacks must be a list of other tools on this list")
        compat = t.get("compat", "drop-in" if fallbacks else "none")
        if compat not in COMPATS:
            raise ValueError(f"{where}: compat must be one of {', '.join(COMPATS)}")
        if fallbacks and compat != "drop-in":
            raise ValueError(f"{where}: fallbacks are run in the tool's place, so compat must be drop-in")
        arch_names = t.get("arch_names", {})
        if not isinstance(arch_names, dict) or not set(arch_names) <= set(ARCHES) or not all(isinstance(v, str) and _ARCH_NAME_RE.match(v) for v in arch_names.values()):
            raise ValueError(f"{where}: arch_names maps {' and '.join(ARCHES)} to the name the download uses, e.g. x86_64")
        tools.append(
            LabTool(
                name=name, version=t["version"], check=t["check"], url=t["url"], sha256=dict(sha), member=member,
                install=install, fallbacks=tuple(fallbacks), compat=compat, arch_names=dict(arch_names),
            )
        )
    names = {t.name for t in tools}
    for t in tools:
        unknown = [f for f in t.fallbacks if f not in names]
        if unknown:
            raise ValueError(f"{path.name} [tools.{t.name}]: fallbacks {', '.join(unknown)} are not on the list")
    return Catalogue(base_commands=tuple(base), tools=tuple(tools), python_modules=tuple(modules))


@cache
def catalogue() -> Catalogue:
    return load()


# --- Installing (Dockerfile.lab) ---------------------------------------------------------------------------------


def _download(url: str, attempts: int = 3) -> bytes:
    for n in range(1, attempts + 1):
        try:
            with urllib.request.urlopen(url, timeout=120) as r:  # noqa: S310 - https:// only (load checks it)
                return r.read()
        except OSError as e:
            if n == attempts:
                raise RuntimeError(f"could not download {url} after {attempts} attempts: {e}") from e
            time.sleep(2 * n)
    raise AssertionError("unreachable")


def _binary(data: bytes, url: str, member: str) -> bytes:
    """The binary itself: the download, or the named member of a .tar.gz/.zip (only that member is read)."""
    if url.endswith(".zip"):
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            return z.read(member)
    if url.endswith((".tar.gz", ".tgz")):
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tf:
            f = tf.extractfile(member)
            if f is None:
                raise RuntimeError(f"{member} in {url} is not a regular file")
            return f.read()
    return data


def install_tool(tool: LabTool, arch: str, dest: Path, download: Callable[[str], bytes] = _download) -> Path:
    url = tool.url_for(arch)
    data = download(url)
    got = hashlib.sha256(data).hexdigest()
    want = tool.sha256[arch]
    if got != want:
        raise RuntimeError(f"{tool.name} {tool.version} ({arch}): the download's sha256 is {got}, the list says {want}; refusing {url}")
    target = dest / tool.name
    target.write_bytes(_binary(data, url, tool.member_for(arch)))
    target.chmod(0o755)
    return target


def install(cat: Catalogue, arch: str, dest: Path, download: Callable[[str], bytes] = _download) -> list[Path]:
    if arch not in ARCHES:
        raise ValueError(f"architecture {arch!r} is not one of {', '.join(ARCHES)}")
    dest.mkdir(parents=True, exist_ok=True)
    tools = cat.image_tools()  # cache tools are fetched by the lab run that needs them (D-225)
    with ThreadPoolExecutor(max_workers=max(1, len(tools))) as ex:
        return list(ex.map(lambda t: install_tool(t, arch, dest, download), tools))


# --- Installing at run time from the tool cache (lab_runner, D-225) ----------------------------------------------

# Words that start a command in a shell line: after a pipe, `&&`, `||`, `;`, a newline or `(`, `$(` or a backtick.
_SPLIT_RE = re.compile(r"\|\||&&|[|;&\n(]|\$\(|`")
_ASSIGN_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")
_PREFIX_WORDS = frozenset({"sudo", "time", "env", "exec", "command", "nohup", "xargs", "watch", "timeout", "then", "do", "else", "!", "{"})


def commands_in(command: str) -> list[str]:
    """The command names a shell line runs, in order and without repeats: `aws s3 ls | jq .` → ["aws", "jq"]. A
    best-effort scan; a command it misses still gets one more try after bash reports it missing (exit 127)."""
    found: dict[str, None] = {}
    for part in _SPLIT_RE.split(command or ""):
        try:
            words = shlex.split(part, comments=True)
        except ValueError:
            words = part.split()
        for w in words:
            if _ASSIGN_RE.match(w) or w in _PREFIX_WORDS or w.startswith("-") or w.isdigit():
                continue
            name = w.rsplit("/", 1)[-1]
            if _NAME_RE.match(name):
                found[name] = None
            break
    return list(found)


def cache_url_for(cache: str, tool: LabTool, arch: str) -> str:
    return f"{cache.rstrip('/')}/tools/{tool.name}/{tool.version}/{arch}"


class CacheSkipped(RuntimeError):
    """The tool cache is skipping this tool for now: its last upstream download failed (D-229). Trying again in this
    run would only fail the same way, so the runner goes straight to the tool's fallbacks."""


def _download_from(url: str) -> bytes:
    try:
        with urllib.request.urlopen(url, timeout=int(os.environ.get("LAB_INSTALL_TIMEOUT_SECONDS") or 60)) as r:  # noqa: S310 - the cache's in-cluster URL
            return r.read()
    except urllib.error.HTTPError as e:
        if e.code == 503:
            raise CacheSkipped(e.read().decode(errors="replace").strip()[:200] or "the tool cache is skipping this tool") from e
        raise


def fetch_from_cache(tool: LabTool, arch: str, cache: str, dest: Path, download: Callable[[str], bytes] = _download_from) -> Path:
    """Fetch one cache tool for this run into `dest`. Refuses a file whose sha256 is not the list's, wherever it came from."""
    data = download(cache_url_for(cache, tool, arch))
    got = hashlib.sha256(data).hexdigest()
    if got != tool.sha256[arch]:
        raise RuntimeError(f"{tool.name} {tool.version} ({arch}) from the tool cache has sha256 {got}, the list says {tool.sha256[arch]}")
    dest.mkdir(parents=True, exist_ok=True)
    target = dest / tool.name
    target.write_bytes(_binary(data, tool.url_for(arch), tool.member_for(arch)))
    target.chmod(0o755)
    return target


# --- Checking the built image (CI) ---------------------------------------------------------------------------------


def check(cat: Catalogue) -> list[str]:
    """Every base command is on PATH, every Python module imports with the `python3` on PATH, and every tool's check
    prints its listed version. Returns the problems."""
    problems = [f"{c}: not on PATH" for c in ["bash", *cat.base_commands] if shutil.which(c) is None]
    for m in cat.python_modules:
        p = subprocess.run(["python3", "-c", f"import {m}"], capture_output=True, text=True, timeout=60, check=False)  # noqa: S603, S607
        if p.returncode != 0:
            problems.append(f"python module {m}: does not import: {(p.stderr or '').strip()[-200:]}")
    for t in cat.image_tools():
        try:
            p = subprocess.run(shlex.split(t.check), capture_output=True, text=True, timeout=30, check=False)  # noqa: S603
        except (OSError, subprocess.TimeoutExpired) as e:
            problems.append(f"{t.name}: `{t.check}` did not run ({e})")
            continue
        out = (p.stdout or "") + (p.stderr or "")
        if p.returncode != 0:
            problems.append(f"{t.name}: `{t.check}` exited {p.returncode}: {out.strip()[:200]}")
        elif t.version.lstrip("v") not in out:
            problems.append(f"{t.name}: `{t.check}` does not show version {t.version}: {out.strip()[:200]}")
        else:
            print(f"ok {t.name} {t.version}")
    return problems


def check_cache_tools(cat: Catalogue, arch: str, download: Callable[[str], bytes] = _download) -> list[str]:
    """CI (D-229): download every cache tool for this architecture straight from its URL, check its sha256 the way the
    cache does, and run its check. A cache tool is never in the image, so this is the only place it is run before a
    lab run needs it. Returns the problems."""
    problems: list[str] = []
    with tempfile.TemporaryDirectory(prefix="lab-cache-tools-") as d:
        dest = Path(d)

        def one(t: LabTool) -> str | None:
            try:
                install_tool(t, arch, dest, download)
            except Exception as e:
                return f"{t.name} {t.version} ({arch}): {str(e)[:300]}"
            return None

        with ThreadPoolExecutor(max_workers=8) as ex:
            problems += [p for p in ex.map(one, cat.cache_tools()) if p]
        env = {**os.environ, "PATH": f"{dest}:{os.environ.get('PATH', '')}", "HOME": d}
        for t in cat.cache_tools():
            if not (dest / t.name).is_file():
                continue
            try:
                p = subprocess.run(shlex.split(t.check), capture_output=True, text=True, timeout=60, check=False, env=env, cwd=d)  # noqa: S603
            except (OSError, subprocess.TimeoutExpired) as e:
                problems.append(f"{t.name}: `{t.check}` did not run ({e})")
                continue
            out = (p.stdout or "") + (p.stderr or "")
            if p.returncode != 0:
                problems.append(f"{t.name}: `{t.check}` exited {p.returncode}: {out.strip()[:200]}")
            elif t.version.lstrip("v") not in out:
                problems.append(f"{t.name}: `{t.check}` does not show version {t.version}: {out.strip()[:200]}")
            else:
                print(f"ok {t.name} {t.version} ({arch}, cache)")
    return problems


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    inst = sub.add_parser("install", help="download, verify and install every tool on the list")
    inst.add_argument("--arch", required=True, choices=ARCHES)
    inst.add_argument("--dest", default="/usr/local/bin")
    chk = sub.add_parser("check", help="check the installed tools against the list")
    chk.add_argument("--cache-tools", metavar="ARCH", choices=ARCHES, help="instead: download and check every cache tool for ARCH")
    args = ap.parse_args(argv)
    cat = load()
    if args.cmd == "install":
        for path in install(cat, args.arch, Path(args.dest)):
            print(f"installed {path}")
        return 0
    problems = check_cache_tools(cat, args.cache_tools) if args.cache_tools else check(cat)
    for p in problems:
        print(p, file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
