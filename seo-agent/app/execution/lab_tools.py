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
import http.client
import io
import os
import re
import shlex
import shutil
import socket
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
from typing import IO, Any

CATALOGUE = Path(__file__).resolve().parent.parent / "data" / "lab_tools.toml"
ARCHES = ("amd64", "arm64")
_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9._+-]*$")  # + for g++
_MODULE_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$")
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
_ARCH_NAME_RE = re.compile(r"^[A-Za-z0-9._-]+$")
INSTALLS = ("image", "cache")
# How safe it is to run a fallback in a tool's place: drop-in (same command line, e.g. tofu for terraform), rewrite
# (the fallback's own name, plus fixed arguments from `rewrite_args`, in front of the line's arguments) or none.
COMPATS = ("drop-in", "rewrite", "none")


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
    # compat = "rewrite": fixed arguments each fallback gets before the command's own (fallback name → arguments).
    rewrite_args: dict[str, tuple[str, ...]] = field(default_factory=dict)
    # What the project calls each architecture in its file names (x86_64, aarch64, 64bit…); empty = amd64/arm64.
    arch_names: dict[str, str] = field(default_factory=dict)
    # A runtime that is a whole folder (a JDK, Python, Zig…), D-234: the archive is unpacked into the run's tools
    # folder and each of these paths inside it is linked onto PATH under its own file name. Cache tools only.
    bin: tuple[str, ...] = ()

    @property
    def provides(self) -> tuple[str, ...]:
        """The commands this tool puts on PATH: its name, or the file names of its `bin` entries."""
        return tuple(b.rsplit("/", 1)[-1] for b in self.bin) if self.bin else (self.name,)

    def bins_for(self, arch: str) -> tuple[str, ...]:
        return tuple(b.format(version=self.version, arch=self.arch_names.get(arch, arch)) for b in self.bin)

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
        """The tool with this name, or else the folder runtime that puts this command on PATH (javac → java)."""
        return next((t for t in self.tools if t.name == name), None) or next((t for t in self.tools if name in t.provides), None)

    def commands(self) -> list[str]:
        """Every command the sandbox has besides bash and coreutils, in the list's order (image tools only)."""
        return [*self.base_commands, *(t.name for t in self.image_tools())]

    def describe(self, cache_on: bool = False) -> str:
        """For the writer and the run log: "bash, coreutils, curl, …, kubectl v1.32.3, terraform 1.17.3". With the tool
        cache on, also the tools a run installs when a command needs them."""
        commands = ", ".join(["bash", "coreutils", *self.base_commands, *(f"{t.name} {t.version}" for t in self.image_tools())])
        if cache_on and self.cache_tools():
            commands += "; installed when a command needs them: " + ", ".join(_described(t) for t in self.cache_tools())
        if not self.python_modules:
            return commands
        return f"{commands}; python3 can import {', '.join(self.python_modules)}"


def _described(t: LabTool) -> str:
    extra = [p for p in t.provides if p != t.name]
    return f"{t.name} {t.version}" + (f" ({', '.join(extra)})" if extra else "")


_ARCHIVES = (".tar.gz", ".tgz", ".tar.xz", ".zip")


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
        bins = t.get("bin", [])
        if not isinstance(bins, list) or not all(isinstance(b, str) and b and not b.startswith("/") and ".." not in b.split("/") for b in bins):
            raise ValueError(f"{where}: bin must be a list of paths inside the archive")
        archive = t["url"].endswith(_ARCHIVES)
        if member and bins:
            raise ValueError(f"{where}: give member (one binary) or bin (a whole folder), not both")
        if archive != bool(member or bins):
            raise ValueError(f"{where}: member is needed for a .tar.gz, .tar.xz or .zip download, and only then")
        install = t.get("install", "image")
        if install not in INSTALLS:
            raise ValueError(f"{where}: install must be one of {', '.join(INSTALLS)}")
        if bins and install != "cache":
            raise ValueError(f"{where}: a folder runtime (bin) is installed from the cache only, never built into the image")
        if bins and name not in [b.rsplit("/", 1)[-1] for b in bins]:
            raise ValueError(f"{where}: bin must include the {name} command itself")
        fallbacks = t.get("fallbacks", [])
        if not isinstance(fallbacks, list) or not all(isinstance(f, str) and f != name for f in fallbacks):
            raise ValueError(f"{where}: fallbacks must be a list of other tools on this list")
        compat = t.get("compat", "drop-in" if fallbacks else "none")
        if compat not in COMPATS:
            raise ValueError(f"{where}: compat must be one of {', '.join(COMPATS)}")
        if fallbacks and compat == "none":
            raise ValueError(f"{where}: fallbacks are run in the tool's place, so compat must be drop-in or rewrite")
        if compat == "rewrite" and not fallbacks:
            raise ValueError(f"{where}: compat = rewrite needs fallbacks")
        rewrite_args = t.get("rewrite_args", {})
        if not isinstance(rewrite_args, dict) or not all(
            f in fallbacks and isinstance(a, list) and all(isinstance(x, str) and x for x in a) for f, a in rewrite_args.items()
        ):
            raise ValueError(f"{where}: rewrite_args maps a fallback's name to the arguments it gets first, e.g. {{ k3s = [\"kubectl\"] }}")
        if rewrite_args and compat != "rewrite":
            raise ValueError(f"{where}: rewrite_args is only for compat = rewrite")
        arch_names = t.get("arch_names", {})
        if not isinstance(arch_names, dict) or not set(arch_names) <= set(ARCHES) or not all(isinstance(v, str) and _ARCH_NAME_RE.match(v) for v in arch_names.values()):
            raise ValueError(f"{where}: arch_names maps {' and '.join(ARCHES)} to the name the download uses, e.g. x86_64")
        tools.append(
            LabTool(
                name=name, version=t["version"], check=t["check"], url=t["url"], sha256=dict(sha), member=member,
                install=install, fallbacks=tuple(fallbacks), compat=compat,
                rewrite_args={f: tuple(a) for f, a in rewrite_args.items()}, arch_names=dict(arch_names), bin=tuple(bins),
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


def use_fallback(tool: LabTool, fb: LabTool, dest: Path) -> str:
    """Put fallback `fb` on PATH under `tool`'s name in a run's tools folder, and return the run report's line for it.

    drop-in: a link to the fallback ("terraform → tofu 1.13.11"). rewrite: a small script that runs the fallback with
    its fixed arguments in front of the command's own, and the line says so in words the writer's fact-check shows
    ("aws → awslocal 0.22.2 (ran with awslocal instead of aws)")."""
    target = dest / fb.name if fb.install == "cache" else Path(shutil.which(fb.name) or fb.name)
    link = dest / tool.name
    dest.mkdir(parents=True, exist_ok=True)
    link.unlink(missing_ok=True)
    line = f"{tool.name} → {fb.name} {fb.version}"
    if tool.compat != "rewrite":
        link.symlink_to(target)
        return line
    ran_with = [fb.name, *tool.rewrite_args.get(fb.name, ())]
    argv = " ".join(shlex.quote(a) for a in (str(target), *ran_with[1:]))
    link.write_text(f'#!/bin/sh\n# {tool.name} is not installed: run {fb.name} in its place (compat = rewrite)\nexec {argv} "$@"\n', encoding="utf-8")
    link.chmod(0o755)
    return f"{line} (ran with {' '.join(ran_with)} instead of {tool.name})"


# --- Installing (Dockerfile.lab) ---------------------------------------------------------------------------------


CHUNK = 1 << 20  # downloads, hashes and copies go 1 MiB at a time: a tool is never held whole in memory


# Some CDN addresses (Fastly, GitHub's) often stall in the TLS handshake while TCP connects. So the connect + handshake
# has its own short timeout, each try goes to the next address the name resolves to, and there are more tries.
CONNECT_TIMEOUT_S = float(os.environ.get("LAB_DOWNLOAD_CONNECT_TIMEOUT_SECONDS") or 15)
READ_TIMEOUT_S = float(os.environ.get("LAB_DOWNLOAD_READ_TIMEOUT_SECONDS") or 120)
ATTEMPTS = int(os.environ.get("LAB_DOWNLOAD_ATTEMPTS") or 6)


class _RotatingHTTPSConnection(http.client.HTTPSConnection):
    """Connects to address number `attempt` (round robin) of the host, with the connect timeout for TCP + TLS."""

    def __init__(self, host: str, *, attempt: int = 0, connect_timeout: float = CONNECT_TIMEOUT_S, **kw: object) -> None:
        super().__init__(host, **kw)  # type: ignore[arg-type]
        self._attempt, self._connect_timeout = attempt, connect_timeout

    def connect(self) -> None:
        if getattr(self, "_tunnel_host", None):  # through a proxy: the proxy picks the address
            super().connect()
            return
        infos = socket.getaddrinfo(self.host, self.port, type=socket.SOCK_STREAM)
        addrs = list(dict.fromkeys(str(i[4][0]) for i in infos))
        sock = socket.create_connection((addrs[self._attempt % len(addrs)], self.port), self._connect_timeout)
        try:
            sock.settimeout(self._connect_timeout)
            self.sock = self._context.wrap_socket(sock, server_hostname=self.host)  # type: ignore[attr-defined]
        except BaseException:
            sock.close()
            raise
        self.sock.settimeout(self.timeout)  # the read timeout from here on


class _RotatingHTTPSHandler(urllib.request.HTTPSHandler):
    def __init__(self, attempt: int) -> None:
        super().__init__()
        self._attempt = attempt

    def https_open(self, req: urllib.request.Request) -> http.client.HTTPResponse:
        attempt = self._attempt

        def conn(host: str, **kw: Any) -> _RotatingHTTPSConnection:
            return _RotatingHTTPSConnection(host, attempt=attempt, **kw)

        return self.do_open(conn, req, context=self._context)  # type: ignore[attr-defined]


def _open(url: str, attempt: int) -> IO[bytes]:
    """Open `url` for try number `attempt` (from 0): redirects follow the same address rotation."""
    return urllib.request.build_opener(_RotatingHTTPSHandler(attempt)).open(url, timeout=READ_TIMEOUT_S)


def _download(url: str, attempts: int | None = None) -> bytes:
    """The whole download in memory: only for callers that want bytes. Everything on the install path streams."""
    buf = io.BytesIO()
    _download_to(url, buf, attempts)
    return buf.getvalue()


def _download_to(url: str, out: IO[bytes], attempts: int | None = None) -> str:
    """Stream `url` into `out` (a file), 1 MiB at a time, and return its sha256. A failed try starts the file again,
    on the next resolved address, after a short pause."""
    attempts = attempts or ATTEMPTS
    for n in range(1, attempts + 1):
        out.seek(0)
        out.truncate()
        h = hashlib.sha256()
        try:
            with _open(url, n - 1) as r:
                while chunk := r.read(CHUNK):
                    h.update(chunk)
                    out.write(chunk)
            out.flush()
            return h.hexdigest()
        except OSError as e:
            if n == attempts:
                raise RuntimeError(f"could not download {url} after {attempts} attempts: {e}") from e
            time.sleep(min(n, 5))
    raise AssertionError("unreachable")


def download_file(url: str, path: Path, download: Callable[[str], bytes] | None = None) -> str:
    """Put `url` in `path` and return its sha256: streamed by default, or from a `download` that returns bytes (tests)."""
    with open(path, "wb") as f:
        if download is None:
            return _download_to(url, f)
        data = download(url)
        f.write(data)
        return hashlib.sha256(data).hexdigest()


def _copy_binary(src: IO[bytes], url: str, member: str, out: IO[bytes]) -> None:
    """Copy the binary (the download, or the named member of a .tar.gz/.tar.xz/.zip) into `out`, in pieces."""
    if url.endswith(".zip"):
        with zipfile.ZipFile(src) as z, z.open(member) as f:
            shutil.copyfileobj(f, out, CHUNK)
        return
    if url.endswith(_ARCHIVES):
        with tarfile.open(fileobj=src, mode="r:*") as tf:
            m = tf.extractfile(member)
            if m is None:
                raise RuntimeError(f"{member} in {url} is not a regular file")
            shutil.copyfileobj(m, out, CHUNK)
        return
    shutil.copyfileobj(src, out, CHUNK)


def _unpack(src: Path, url: str, root: Path) -> None:
    """Unpack a whole archive into root, refusing paths that leave it (tar's "data" filter; zip names checked)."""
    root.mkdir(parents=True, exist_ok=True)
    if url.endswith(".zip"):
        with zipfile.ZipFile(src) as z:
            for info in z.infolist():
                target = (root / info.filename).resolve()
                if not target.is_relative_to(root.resolve()):
                    raise RuntimeError(f"{info.filename} in {url} leaves the folder")
                z.extract(info, root)
                mode = (info.external_attr >> 16) & 0o777
                if mode and not info.is_dir():
                    target.chmod(mode)
        return
    with tarfile.open(src, mode="r:*") as tf:
        tf.extractall(root, filter="data")


def _place(tool: LabTool, arch: str, src: Path, dest: Path) -> Path:
    """Put a checked download on this folder's PATH: the one binary, or the unpacked folder with its bin links."""
    dest.mkdir(parents=True, exist_ok=True)
    url = tool.url_for(arch)
    if tool.bin:
        root = dest / ".runtimes" / f"{tool.name}-{tool.version}"
        if root.exists():
            shutil.rmtree(root)
        _unpack(src, url, root)
        for rel in tool.bins_for(arch):
            target = root / rel
            if not target.is_file():
                raise RuntimeError(f"{tool.name} {tool.version} ({arch}): {rel} is not in {url}")
            link = dest / target.name
            link.unlink(missing_ok=True)
            link.symlink_to(target)
        return dest / tool.name
    target = dest / tool.name
    with open(src, "rb") as f, open(target, "wb") as out:
        _copy_binary(f, url, tool.member_for(arch), out)
    target.chmod(0o755)
    return target


def install_tool(tool: LabTool, arch: str, dest: Path, download: Callable[[str], bytes] | None = None) -> Path:
    """Download (streamed to a file, never whole in memory), check the sha256, then put the tool on dest's PATH."""
    url = tool.url_for(arch)
    want = tool.sha256[arch]
    dest.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(dir=dest, prefix=f".{tool.name}-")
    os.close(fd)
    try:
        got = download_file(url, Path(name), download)
        if got != want:
            raise RuntimeError(f"{tool.name} {tool.version} ({arch}): the download's sha256 is {got}, the list says {want}; refusing {url}")
        return _place(tool, arch, Path(name), dest)
    finally:
        os.unlink(name)


def install(cat: Catalogue, arch: str, dest: Path, download: Callable[[str], bytes] | None = None) -> list[Path]:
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
    run would only fail the same way, so the runner goes straight to the tool's fallbacks. Only a 503 that carries the
    cache's `X-Lab-Tool-Cache: skipped` header counts: a 503 from the mesh (the cache pod being replaced, "no healthy
    upstream") is an ordinary failure that gets the normal retries (D-246)."""



class InstallClock:
    """The installs' own time in one lab run (D-254, KAN-94), apart from the command's: the tool cache, the Python sets,
    npm tools and providers, the exit-127 second pass included. The manager sets it (LAB_INSTALL_TIMEOUT_SECONDS) to
    the pod start time, SEO_LAB_START_TIMEOUT_SECONDS. Before D-254 install time was taken out of the command's 45 s."""

    def __init__(self, limit_s: float, now: Callable[[], float] = time.monotonic):
        self.limit_s, self._now = max(1.0, float(limit_s)), now
        self.deadline = now() + self.limit_s

    def left(self) -> float:
        return self.deadline - self._now()

    def timeout(self, cap: float) -> float:
        """A subprocess/socket timeout: what is left of the install time, at most `cap`, never under 1 s."""
        return max(1.0, min(float(cap), self.left()))

    def over(self, what: str) -> str:
        return f"installing {what} took longer than {int(self.limit_s)} s (the lab's install time, SEO_LAB_START_TIMEOUT_SECONDS)"


class InstallTookTooLong(TimeoutError):
    """The install time ran out while a download was still coming."""


def _stream_from(url: str, out: IO[bytes], clock: InstallClock | None = None) -> str:
    """Write the cache's answer to `out` a megabyte at a time (a JDK is 200 MB; the lab pod's memory is small) and
    return its sha256. With `clock`, stops once the install time is over."""
    h = hashlib.sha256()
    cap = int(os.environ.get("LAB_INSTALL_TIMEOUT_SECONDS") or 60)
    try:
        with urllib.request.urlopen(url, timeout=clock.timeout(cap) if clock else cap) as r:  # noqa: S310 - the cache's in-cluster URL
            while chunk := r.read(1 << 20):
                h.update(chunk)
                out.write(chunk)
                if clock and clock.left() <= 0:
                    raise InstallTookTooLong(f"the download stopped after {int(clock.limit_s)} s")
    except urllib.error.HTTPError as e:
        if e.code == 503 and (e.headers.get("X-Lab-Tool-Cache") or "").strip().lower() == "skipped":  # the cache's own skip, not a mesh 503
            raise CacheSkipped(e.read().decode(errors="replace").strip()[:200] or "the tool cache is skipping this tool") from e
        raise
    return h.hexdigest()


def fetch_from_cache(tool: LabTool, arch: str, cache: str, dest: Path, download: Callable[[str], bytes] | None = None, clock: InstallClock | None = None) -> Path:
    """Fetch one cache tool for this run into `dest`. Refuses a file whose sha256 is not the list's, wherever it came
    from. The download goes to a file in `dest` as it arrives, never all into memory."""
    dest.mkdir(parents=True, exist_ok=True)
    url = cache_url_for(cache, tool, arch)
    with tempfile.NamedTemporaryFile(dir=dest, prefix=f".{tool.name}-", delete=False) as tmp:
        if download is None:
            got = _stream_from(url, tmp, clock)
        else:
            data = download(url)
            tmp.write(data)
            got = hashlib.sha256(data).hexdigest()
    try:
        if got != tool.sha256[arch]:
            raise RuntimeError(f"{tool.name} {tool.version} ({arch}) from the tool cache has sha256 {got}, the list says {tool.sha256[arch]}")
        return _place(tool, arch, Path(tmp.name), dest)
    finally:
        os.unlink(tmp.name)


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


def check_cache_tools(cat: Catalogue, arch: str, download: Callable[[str], bytes] | None = None) -> list[str]:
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
