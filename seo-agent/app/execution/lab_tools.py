"""The ephemeral lab's tool list (app/data/lab_tools.toml, D-158): what Dockerfile.lab installs, what CI checks in the
built image, and what the article writer is told the sandbox has.

Standard library only, and no imports from the rest of the app: the lab image runs this file with Ubuntu's python3.

    python3 app/execution/lab_tools.py install --arch amd64 --dest /usr/local/bin   # Dockerfile.lab
    python3 app/execution/lab_tools.py check                                        # CI's lab image smoke test
"""

from __future__ import annotations

import argparse
import hashlib
import io
import re
import shlex
import shutil
import subprocess
import sys
import tarfile
import time
import tomllib
import urllib.request
import zipfile
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from functools import cache
from pathlib import Path

CATALOGUE = Path(__file__).resolve().parent.parent / "data" / "lab_tools.toml"
ARCHES = ("amd64", "arm64")
_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9._+-]*$")  # + for g++
_MODULE_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$")
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")


@dataclass(frozen=True)
class LabTool:
    name: str
    version: str
    check: str
    url: str
    sha256: dict[str, str]
    member: str = ""

    def url_for(self, arch: str) -> str:
        return self.url.format(version=self.version, arch=arch)

    def member_for(self, arch: str) -> str:
        return self.member.format(version=self.version, arch=arch)


@dataclass(frozen=True)
class Catalogue:
    base_commands: tuple[str, ...]
    tools: tuple[LabTool, ...]
    python_modules: tuple[str, ...] = ()

    def commands(self) -> list[str]:
        """Every command the sandbox has besides bash and coreutils, in the list's order."""
        return [*self.base_commands, *(t.name for t in self.tools)]

    def describe(self) -> str:
        """For the writer and the run log: "bash, coreutils, curl, …, kubectl v1.32.3, terraform 1.17.3"."""
        commands = ", ".join(["bash", "coreutils", *self.base_commands, *(f"{t.name} {t.version}" for t in self.tools)])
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
        tools.append(LabTool(name=name, version=t["version"], check=t["check"], url=t["url"], sha256=dict(sha), member=member))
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
    with ThreadPoolExecutor(max_workers=max(1, len(cat.tools))) as ex:
        return list(ex.map(lambda t: install_tool(t, arch, dest, download), cat.tools))


# --- Checking the built image (CI) ---------------------------------------------------------------------------------


def check(cat: Catalogue) -> list[str]:
    """Every base command is on PATH, every Python module imports with the `python3` on PATH, and every tool's check
    prints its listed version. Returns the problems."""
    problems = [f"{c}: not on PATH" for c in ["bash", *cat.base_commands] if shutil.which(c) is None]
    for m in cat.python_modules:
        p = subprocess.run(["python3", "-c", f"import {m}"], capture_output=True, text=True, timeout=60, check=False)  # noqa: S603, S607
        if p.returncode != 0:
            problems.append(f"python module {m}: does not import: {(p.stderr or '').strip()[-200:]}")
    for t in cat.tools:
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


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    inst = sub.add_parser("install", help="download, verify and install every tool on the list")
    inst.add_argument("--arch", required=True, choices=ARCHES)
    inst.add_argument("--dest", default="/usr/local/bin")
    sub.add_parser("check", help="check the installed tools against the list")
    args = ap.parse_args(argv)
    cat = load()
    if args.cmd == "install":
        for path in install(cat, args.arch, Path(args.dest)):
            print(f"installed {path}")
        return 0
    problems = check(cat)
    for p in problems:
        print(p, file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
