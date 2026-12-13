"""The lab's tool cache (D-225, KAN-93): the only part of the lab that downloads anything.

A lab pod has no internet route. When a command needs a tool marked `install = "cache"` in app/data/lab_tools.toml,
the lab runner asks this service for it:

    GET /tools/<name>/<version>/<arch>   the tool's download (archive or binary), exactly as the list names it
    GET /healthz                         200 when the service answers
    GET /skipped                         the files skipped now and why (JSON)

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

from app.execution.lab_tools import ARCHES, Catalogue, LabTool, _download, load

_PATH_RE = re.compile(r"^/tools/(?P<name>[a-z0-9][a-z0-9._+-]*)/(?P<version>[A-Za-z0-9._+-]+)/(?P<arch>[a-z0-9]+)$")


def _log(event: str, **fields: object) -> None:
    print(json.dumps({"ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "event": event, **fields}), flush=True)


class Skipped(RuntimeError):
    """The file's last upstream download failed less than skip_s ago."""


class ToolCache:
    """Find, fetch and keep the files the list names. Thread-safe: one download per file at a time."""

    def __init__(self, cat: Catalogue, root: Path, download: Callable[[str], bytes] = _download, skip_s: float = 0.0, clock: Callable[[], float] = time.monotonic):
        self.cat = cat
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
        path = self.root / tool.name / tool.version / arch / "file"
        want = tool.sha256[arch]
        with self._lock(f"{tool.name}/{tool.version}/{arch}"):
            if path.is_file():
                data = path.read_bytes()
                if hashlib.sha256(data).hexdigest() == want:
                    return data, "cache"
                path.unlink()  # a damaged copy is never served; fetch it again
            key = f"{tool.name}/{tool.version}/{arch}"
            failed = self._failed.get(key)
            if failed and self.skip_s and self.clock() - failed[0] < self.skip_s:
                left = int(self.skip_s - (self.clock() - failed[0])) + 1
                raise Skipped(f"{tool.name} {tool.version} ({arch}) is skipped for {left}s more: {failed[1]}")
            url = tool.url_for(arch)
            try:
                data = self.download(url)
                got = hashlib.sha256(data).hexdigest()
                if got != want:
                    raise RuntimeError(f"{tool.name} {tool.version} ({arch}): {url} has sha256 {got}, the list says {want}")
            except Exception as e:
                self._failed[key] = (self.clock(), str(e)[:200])
                raise
            if self._failed.pop(key, None):
                _log("tool_cache_recovered", tool=tool.name, version=tool.version, arch=arch)
            path.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
                tmp.write(data)
            os.replace(tmp.name, path)
            return data, "download"

    def prefetch(self) -> dict[str, str]:
        """Download every cache tool for every architecture now, one at a time. Returns "name version arch" → outcome."""
        out: dict[str, str] = {}
        for tool in self.cat.cache_tools():
            for arch in ARCHES:
                key = f"{tool.name} {tool.version} {arch}"
                started = time.monotonic()
                try:
                    _, source = self.get(tool, arch)
                    out[key] = source
                    _log("tool_cache_prefetched", tool=tool.name, version=tool.version, arch=arch, source=source, ms=int((time.monotonic() - started) * 1000))
                except Exception as e:  # a later request tries again
                    out[key] = f"failed: {str(e)[:200]}"
                    _log("tool_cache_prefetch_failed", tool=tool.name, version=tool.version, arch=arch, error=str(e)[:300])
        return out


def make_handler(cache: ToolCache) -> type[BaseHTTPRequestHandler]:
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

        def do_GET(self) -> None:
            if self.path == "/healthz":
                self._send(200, b"ok\n")
                return
            if self.path == "/skipped":
                self._send(200, json.dumps(cache.skipped(), indent=1).encode() + b"\n", "application/json")
                return
            m = _PATH_RE.match(self.path)
            tool = m and cache.lookup(m["name"], m["version"], m["arch"])
            if not m or not tool:
                _log("tool_cache_refused", path=self.path[:200])
                self._send(404, b"not on the lab's tool list\n")
                return
            started = time.monotonic()
            try:
                data, source = cache.get(tool, m["arch"])
            except Skipped as e:
                _log("tool_cache_skipped", tool=tool.name, version=tool.version, arch=m["arch"], reason=str(e)[:300])
                self._send(503, f"{e}\n".encode())
                return
            except Exception as e:
                _log("tool_cache_failed", tool=tool.name, version=tool.version, arch=m["arch"], error=str(e)[:300])
                self._send(502, f"could not fetch {tool.name} {tool.version}: {e}\n".encode())
                return
            _log("tool_cache_served", tool=tool.name, version=tool.version, arch=m["arch"], source=source, bytes=len(data), ms=int((time.monotonic() - started) * 1000))
            self._send(200, data, "application/octet-stream", {"X-Sha256": tool.sha256[m["arch"]], "X-Cache": source})

    return Handler


def main() -> int:
    root = Path(os.environ.get("LAB_TOOL_CACHE_DIR") or "/var/cache/lab-tools")
    port = int(os.environ.get("LAB_TOOL_CACHE_PORT") or 8080)
    cat = load()
    cache = ToolCache(cat, root, skip_s=float(os.environ.get("LAB_TOOL_CACHE_SKIP_SECONDS") or 0))
    server = ThreadingHTTPServer(("0.0.0.0", port), make_handler(cache))  # noqa: S104 - a cluster Service in front
    _log("tool_cache_ready", port=port, dir=str(root), tools=[t.name for t in cat.cache_tools()])
    if (os.environ.get("LAB_TOOL_CACHE_PREFETCH") or "1").strip() != "0":
        threading.Thread(target=cache.prefetch, name="prefetch", daemon=True).start()
    server.serve_forever()
    return 0


if __name__ == "__main__":
    sys.exit(main())
