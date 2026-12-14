"""The lab's tool cache (D-225, KAN-93): the only part of the lab that downloads anything.

A lab pod has no internet route. When a command needs a tool marked `install = "cache"` in app/data/lab_tools.toml,
the lab runner asks this service for it:

    GET /tools/<name>/<version>/<arch>   the tool's download (archive or binary), exactly as the list names it
    GET /healthz                         200 when the service answers
    GET /skipped                         the files skipped now and why (JSON)
    GET /manifest                        what the cache holds and where each file's R2 copy is (JSON, D-236)

The cache downloads only the URL the list gives for that name, version and architecture, and only when the file's
sha256 matches the list: the list is the allowlist, so a request for anything else is a 404 and nothing is fetched.
Good files are kept in LAB_TOOL_CACHE_DIR, so an upstream outage after the first download changes nothing. At start the
cache downloads every listed cache tool for both architectures in the background (LAB_TOOL_CACHE_PREFETCH, on unless
"0"): a lab run then never waits on the upstream download (sops, 52 MB, took about two minutes from GitHub). Standard
library only: it runs from the lab image (`python3 -m app.tool_cache`).

A tool whose upstream download fails is skipped for LAB_TOOL_CACHE_SKIP_SECONDS (D-229; 0, the default, never skips):
in that time a request for it gets 503 at once instead of another slow failing download, and the lab runner goes
straight to the tool's fallbacks. After that time the next request (or prefetch) is the health check: it downloads
again, and a good download ends the skip.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import sys
import tempfile
import threading
import time
from collections.abc import Callable
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from app.execution.lab_tools import ARCHES, Catalogue, LabTool, download_file, load
from app.tool_cache_r2 import MANIFEST_KEY, R2Copy, from_env, sha_key
from app.tool_mirrors import Mirrors, enabled_from_env

_PATH_RE = re.compile(r"^/tools/(?P<name>[a-z0-9][a-z0-9._+-]*)/(?P<version>[A-Za-z0-9._+-]+)/(?P<arch>[a-z0-9]+)$")


# Prometheus counters for GET /metrics, kept by _log (standard library only: the cache runs from the lab image, which
# has no prometheus_client). Labels: the event, the tool (only names on the list, the rest "other") and, for served and
# prefetched files, where the file came from (cache, r2, download).
_COUNTS: dict[tuple[str, str, str], int] = {}
_BYTES: dict[str, int] = {}
_COUNT_LOCK = threading.Lock()
_TOOL_NAMES: set[str] = set()


def _count(event: str, fields: dict[str, object]) -> None:
    tool = str(fields.get("tool") or "")
    key = (event, tool if tool in _TOOL_NAMES else ("other" if tool else ""), str(fields.get("source") or fields.get("cache") or ""))
    with _COUNT_LOCK:
        _COUNTS[key] = _COUNTS.get(key, 0) + 1
        if event in ("tool_cache_served", "tool_cache_mirror") and isinstance(fields.get("bytes"), int):
            _BYTES[key[2] or "unknown"] = _BYTES.get(key[2] or "unknown", 0) + int(fields["bytes"])  # type: ignore[call-overload]


def metrics_text(cache: ToolCache | None = None) -> str:
    """The counters in Prometheus text format."""
    def esc(v: str) -> str:
        return v.replace("\\", "\\\\").replace('"', '\\"')

    lines = ["# HELP lab_tool_cache_events_total Tool cache events by event, tool and source (D-229, D-236).", "# TYPE lab_tool_cache_events_total counter"]
    with _COUNT_LOCK:
        for (event, tool, source), n in sorted(_COUNTS.items()):
            lines.append(f'lab_tool_cache_events_total{{event="{esc(event)}",tool="{esc(tool)}",source="{esc(source)}"}} {n}')
        lines += ["# HELP lab_tool_cache_served_bytes_total Bytes served, by where they came from.", "# TYPE lab_tool_cache_served_bytes_total counter"]
        lines += [f'lab_tool_cache_served_bytes_total{{source="{esc(src)}"}} {n}' for src, n in sorted(_BYTES.items())]
    if cache is not None:
        lines += ["# HELP lab_tool_cache_skipped_files Files skipped now after a failed download (LAB_TOOL_CACHE_SKIP_SECONDS).", "# TYPE lab_tool_cache_skipped_files gauge", f"lab_tool_cache_skipped_files {len(cache.skipped())}"]
    return "\n".join(lines) + "\n"


def _log(event: str, **fields: object) -> None:
    _count(event, fields)
    print(json.dumps({"ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "event": event, **fields}), flush=True)


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(1 << 20):
            h.update(chunk)
    return h.hexdigest()


SKIPPED_HEADER = "X-Lab-Tool-Cache"  # set to "skipped" on the cache's own 503, so the runner can tell it from a mesh 503


class Skipped(RuntimeError):
    """The file's last upstream download failed less than skip_s ago."""


class ToolCache:
    """Find, fetch and keep the files the list names. Thread-safe: one download per file at a time."""

    def __init__(self, cat: Catalogue, root: Path, download: Callable[[str], bytes] | None = None, skip_s: float = 0.0, clock: Callable[[], float] = time.monotonic, r2: R2Copy | None = None):
        self.cat = cat
        _TOOL_NAMES.update(t.name for t in cat.tools)  # metric labels: only names on the list
        self.r2 = r2  # the second copy (D-236): volume → R2 → original site
        self._in_r2: set[str] = set()  # sha256s known to be in R2
        self.root = root
        self.download = download
        self.skip_s = max(0.0, skip_s)
        self.clock = clock
        self._failed: dict[str, tuple[float, str]] = {}  # "name/version/arch" → (when the download failed, why)
        self._locks: dict[str, threading.Lock] = {}
        self._guard = threading.Lock()

    def skipped(self) -> dict[str, str]:
        """The files being skipped now and why: for the health endpoint and the logs."""
        now = self.clock()
        return {k: why for k, (at, why) in list(self._failed.items()) if self.skip_s and now - at < self.skip_s}

    def lookup(self, name: str, version: str, arch: str) -> LabTool | None:
        t = self.cat.tool(name)
        if t is None or t.version != version or arch not in ARCHES:
            return None
        return t

    def _lock(self, key: str) -> threading.Lock:
        with self._guard:
            return self._locks.setdefault(key, threading.Lock())

    def get(self, tool: LabTool, arch: str) -> tuple[bytes, str]:
        """The file's bytes and where they came from ("cache" or "download"). Raises RuntimeError on a bad download."""
        path, source = self.get_path(tool, arch)
        return path.read_bytes(), source

    def get_path(self, tool: LabTool, arch: str) -> tuple[Path, str]:
        """The checked file on disk and where it came from. The handler sends it from disk in pieces (D-234: runtimes
        such as a JDK are hundreds of MB)."""
        path = self.root / tool.name / tool.version / arch / "file"
        want = tool.sha256[arch]
        with self._lock(f"{tool.name}/{tool.version}/{arch}"):
            if path.is_file():
                if _sha256_file(path) == want:
                    return path, "cache"
                path.unlink()  # a damaged copy is never served; fetch it again
            path.parent.mkdir(parents=True, exist_ok=True)
            if self.r2 is not None:
                tmp = self._tmp(path)
                try:
                    with open(tmp, "wb") as f:
                        found = self.r2.get_to(want, f)
                    if found and _sha256_file(tmp) == want:
                        self._in_r2.add(want)
                        os.replace(tmp, path)
                        return path, "r2"
                except Exception as e:  # R2 down: the original site is the next option
                    _log("tool_cache_r2_failed", tool=tool.name, version=tool.version, arch=arch, op="get", error=str(e)[:300])
                finally:
                    tmp.unlink(missing_ok=True)
            key = f"{tool.name}/{tool.version}/{arch}"
            failed = self._failed.get(key)
            if failed and self.skip_s and self.clock() - failed[0] < self.skip_s:
                left = int(self.skip_s - (self.clock() - failed[0])) + 1
                raise Skipped(f"{tool.name} {tool.version} ({arch}) is skipped for {left}s more: {failed[1]}")
            url = tool.url_for(arch)
            tmp = self._tmp(path)
            try:
                got = download_file(url, tmp, self.download)  # streamed to disk while hashing (never whole in memory)
                if got != want:
                    raise RuntimeError(f"{tool.name} {tool.version} ({arch}): {url} has sha256 {got}, the list says {want}")
                os.replace(tmp, path)
            except Exception as e:
                self._failed[key] = (self.clock(), str(e)[:200])
                raise
            finally:
                tmp.unlink(missing_ok=True)
            if self._failed.pop(key, None):
                _log("tool_cache_recovered", tool=tool.name, version=tool.version, arch=arch)
            self.copy_to_r2(tool, arch, path)
            return path, "download"

    @staticmethod
    def _tmp(path: Path) -> Path:
        fd, name = tempfile.mkstemp(dir=path.parent, prefix=".part-")
        os.close(fd)
        return Path(name)

    def copy_to_r2(self, tool: LabTool, arch: str, path: Path) -> bool:
        """Write the file's second copy once (never overwritten: the key is its sha256). Best effort: logged on failure."""
        sha = tool.sha256[arch]
        if self.r2 is None:
            return False
        if sha in self._in_r2:
            return True
        try:
            if not self.r2.has(sha):
                self.r2.put_file(sha, path)
                _log("tool_cache_r2_copied", tool=tool.name, version=tool.version, arch=arch, bytes=path.stat().st_size)
            self._in_r2.add(sha)
            return True
        except Exception as e:
            _log("tool_cache_r2_failed", tool=tool.name, version=tool.version, arch=arch, op="put", error=str(e)[:300])
            return False

    def manifest(self) -> dict[str, object]:
        """What the cache holds and where each file's R2 copy is: a full site backup copies this (D-236)."""
        files = []
        for tool in self.cat.cache_tools():
            for arch in ARCHES:
                sha = tool.sha256[arch]
                files.append({
                    "tool": tool.name, "version": tool.version, "arch": arch, "sha256": sha, "url": tool.url_for(arch),
                    "r2_key": sha_key(sha), "in_r2": sha in self._in_r2,
                    "on_volume": (self.root / tool.name / tool.version / arch / "file").is_file(),
                })
        return {"updated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "r2_key_prefix": sha_key(""), "files": files}

    def write_manifest(self) -> bool:
        if self.r2 is None:
            return False
        try:
            self.r2.put_manifest(json.dumps(self.manifest(), indent=1).encode())
            _log("tool_cache_manifest_written", key=MANIFEST_KEY, files=len(self.cat.cache_tools()) * len(ARCHES), in_r2=len(self._in_r2))
            return True
        except Exception as e:
            _log("tool_cache_r2_failed", op="manifest", error=str(e)[:300])
            return False

    def prefetch(self) -> dict[str, str]:
        """Download every cache tool for every architecture now, one at a time. Returns "name version arch" → outcome."""
        out: dict[str, str] = {}
        for tool in self.cat.cache_tools():
            for arch in ARCHES:
                key = f"{tool.name} {tool.version} {arch}"
                started = time.monotonic()
                try:
                    path, source = self.get_path(tool, arch)
                    if source != "download" and self.r2 is not None and tool.sha256[arch] not in self._in_r2:
                        self.copy_to_r2(tool, arch, path)  # files kept from before the R2 copy existed
                    out[key] = source
                    _log("tool_cache_prefetched", tool=tool.name, version=tool.version, arch=arch, source=source, ms=int((time.monotonic() - started) * 1000))
                except Exception as e:  # a later request tries again
                    out[key] = f"failed: {str(e)[:200]}"
                    _log("tool_cache_prefetch_failed", tool=tool.name, version=tool.version, arch=arch, error=str(e)[:300])
        self.write_manifest()
        return out


def make_handler(cache: ToolCache, mirrors: Mirrors | None = None) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        server_version = "lab-tool-cache"

        def log_message(self, format: str, *args: object) -> None:
            return  # one JSON line per request below instead

        def _send(self, status: int, body: bytes, ctype: str = "text/plain; charset=utf-8", extra: dict[str, str] | None = None) -> None:
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)

        def do_HEAD(self) -> None:
            # BuildKit asks the registry mirror for a manifest with HEAD first (D-267); the other paths have no HEAD.
            if mirrors is not None and mirrors.handles(self.path) and mirrors.kind_of(self.path) == "registry":
                self._mirror(head=True)
                return
            self._send(405, b"")

        def _mirror(self, head: bool = False) -> None:
            assert mirrors is not None
            started = time.monotonic()
            status, body, ctype, extra = mirrors.serve(self.path, self.headers.get("Host", ""))
            size = body.stat().st_size if isinstance(body, Path) else len(body)
            self.send_response(status)
            for k, v in {"Content-Type": ctype, "Content-Length": str(size), **extra}.items():
                self.send_header(k, v)
            self.end_headers()
            if head:
                pass
            elif isinstance(body, Path):  # a kept package file: sent from disk in pieces, never whole in memory
                with open(body, "rb") as f:
                    while chunk := f.read(1 << 20):
                        self.wfile.write(chunk)
            else:
                self.wfile.write(body)
            _log(
                "tool_cache_mirror",
                method="HEAD" if head else "GET",
                path=self.path[:200],
                status=status,
                cache=extra.get("X-Cache", ""),
                upstream=extra.get("X-Upstream", ""),
                bytes=size,
                ms=int((time.monotonic() - started) * 1000),
            )

        def do_GET(self) -> None:
            if self.path == "/metrics":
                self._send(200, metrics_text(cache).encode(), "text/plain; version=0.0.4; charset=utf-8")
                return
            if self.path == "/healthz":
                self._send(200, b"ok\n")
                return
            if self.path == "/manifest":
                # The mirrors it serves and the files it skips now, for Settings → AI & SEO → Lab (D-266); the R2 copy
                # of the manifest (write_manifest) stays the files only.
                doc = {**cache.manifest(), "mirrors": sorted(mirrors.enabled) if mirrors is not None else [], "skipped": cache.skipped()}
                self._send(200, json.dumps(doc, indent=1).encode() + b"\n", "application/json")
                return
            if self.path == "/skipped":
                self._send(200, json.dumps(cache.skipped(), indent=1).encode() + b"\n", "application/json")
                return
            if mirrors is not None and mirrors.handles(self.path):  # package mirrors (D-235)
                self._mirror()
                return
            m = _PATH_RE.match(self.path)
            tool = m and cache.lookup(m["name"], m["version"], m["arch"])
            if not m or not tool:
                _log("tool_cache_refused", path=self.path[:200])
                self._send(404, b"not on the lab's tool list\n")
                return
            started = time.monotonic()
            try:
                path, source = cache.get_path(tool, m["arch"])
            except Skipped as e:
                _log("tool_cache_skipped", tool=tool.name, version=tool.version, arch=m["arch"], reason=str(e)[:300])
                self._send(503, f"{e}\n".encode(), extra={SKIPPED_HEADER: "skipped"})
                return
            except Exception as e:
                _log("tool_cache_failed", tool=tool.name, version=tool.version, arch=m["arch"], error=str(e)[:300])
                self._send(502, f"could not fetch {tool.name} {tool.version}: {e}\n".encode())
                return
            size = path.stat().st_size
            self.send_response(200)
            for k, v in {"Content-Type": "application/octet-stream", "Content-Length": str(size), "X-Sha256": tool.sha256[m["arch"]], "X-Cache": source}.items():
                self.send_header(k, v)
            self.end_headers()
            with open(path, "rb") as f:
                while chunk := f.read(1 << 20):
                    self.wfile.write(chunk)
            _log("tool_cache_served", tool=tool.name, version=tool.version, arch=m["arch"], source=source, bytes=size, ms=int((time.monotonic() - started) * 1000))

    return Handler


def main() -> int:
    root = Path(os.environ.get("LAB_TOOL_CACHE_DIR") or "/var/cache/lab-tools")
    port = int(os.environ.get("LAB_TOOL_CACHE_PORT") or 8080)
    cat = load()
    r2 = from_env()
    cache = ToolCache(cat, root, skip_s=float(os.environ.get("LAB_TOOL_CACHE_SKIP_SECONDS") or 0), r2=r2)
    mirrors = Mirrors(root, enabled_from_env(), Path(os.environ.get("LAB_PYTHON_SETS_DIR") or "/opt/lab-python/sets"), r2=r2)
    server = ThreadingHTTPServer(("0.0.0.0", port), make_handler(cache, mirrors))  # noqa: S104 - a cluster Service in front
    _log("tool_cache_ready", port=port, dir=str(root), tools=[t.name for t in cat.cache_tools()], r2_copy=r2 is not None, mirrors=sorted(mirrors.enabled))
    if (os.environ.get("LAB_TOOL_CACHE_PREFETCH") or "1").strip() != "0":
        threading.Thread(target=cache.prefetch, name="prefetch", daemon=True).start()
    server.serve_forever()
    return 0


if __name__ == "__main__":
    sys.exit(main())
