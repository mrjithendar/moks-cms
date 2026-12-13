"""Package mirrors in the lab's tool cache (D-235, KAN-94): PyPI for the Python sets, npm, Terraform/OpenTofu
providers and Homebrew bottles. The lab pod stays offline; only the cache fetches, only from these sites, and each mirror
is off until named in LAB_TOOL_CACHE_MIRRORS (comma list: pypi, npm, terraform, brew; empty = all off, the owner's
"approved sites" decision).

    GET /pypi/simple/<name>/                         PyPI's index page, file links pointed at the cache; only
                                                     packages named in a Python set's lock file (lab/sets/*.txt)
    GET /pypi/files/packages/<..>/<file>             the file from files.pythonhosted.org (pip checks the lock's hash)
    GET /npm/<name>                                  npm's package document, tarball links pointed at the cache
    GET /npm/<name>/-/<file>.tgz                     the tarball (npm checks the lock's integrity)
    GET /terraform/<host>/<ns>/<type>/versions       the registry's version list (registry.terraform.io,
                                                     registry.opentofu.org)
    GET /terraform/<host>/<ns>/<type>/<ver>/<os>_<arch>.zip
                                                     the provider zip, refused unless its sha256 is the registry's
    GET /brew/api/formula/<name>.json                homebrew/core's formula document
    GET /brew/bottles/<name>/<sha256>                the formula's bottle with that sha256 (from ghcr.io), checked

Files are kept under LAB_TOOL_CACHE_DIR/mirrors. Index pages and package documents are kept too, as the backup copy: if
the site is down, the last good copy is served (X-Cache: stale). Package files (wheels, tarballs, provider zips, bottles)
are streamed to disk while hashing and sent from disk in pieces, never held whole in memory (as the tool cache, D-240):
wrangler's workerd tarball is 52 MB, and the cache's memory limit is 1 GiB with runs in parallel. Standard library only.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import tempfile
import urllib.parse
import urllib.request
from collections.abc import Callable
from pathlib import Path
from typing import IO

MIRRORS = ("pypi", "npm", "terraform", "brew")
TF_HOSTS = ("registry.terraform.io", "registry.opentofu.org")

_PYPI_SIMPLE = re.compile(r"^/pypi/simple/(?P<name>[A-Za-z0-9._-]+)/?$")
_PYPI_FILE = re.compile(r"^/pypi/files/(?P<path>packages/[0-9a-f]{2}/[0-9a-f]{2}/[0-9a-f]{60}/[A-Za-z0-9._+!-]+)$")
_NPM_DOC = re.compile(r"^/npm/(?P<name>(?:@[a-z0-9._~-]+(?:/|%2[fF]))?[a-z0-9._~-]+)/?$")
_NPM_TGZ = re.compile(r"^/npm/(?P<name>(?:@[a-z0-9._~-]+/)?[a-z0-9._~-]+)/-/(?P<file>[A-Za-z0-9._~-]+\.tgz)$")
_TF_VERSIONS = re.compile(r"^/terraform/(?P<host>[a-z0-9.-]+)/(?P<ns>[A-Za-z0-9_-]+)/(?P<type>[A-Za-z0-9_-]+)/versions$")
_TF_ZIP = re.compile(
    r"^/terraform/(?P<host>[a-z0-9.-]+)/(?P<ns>[A-Za-z0-9_-]+)/(?P<type>[A-Za-z0-9_-]+)/(?P<ver>[0-9][A-Za-z0-9.+-]*)/(?P<os>linux)_(?P<arch>amd64|arm64)\.zip$"
)
_BREW_FORMULA = re.compile(r"^/brew/api/formula/(?P<name>[a-z0-9][a-z0-9@._+-]*)\.json$")
_BREW_BOTTLE = re.compile(r"^/brew/bottles/(?P<name>[a-z0-9][a-z0-9@._+-]*)/(?P<sha>[0-9a-f]{64})$")
_LOCK_LINE = re.compile(r"^([A-Za-z0-9._-]+)==", re.M)

Response = tuple[int, bytes | Path, str, dict[str, str]]  # a Path body is a kept file, sent from disk in pieces
CHUNK = 1 << 20


def _normalize(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def lock_names(sets_dir: Path) -> set[str]:
    """Every package named in a Python set's lock file: the PyPI mirror's allowlist."""
    names: set[str] = set()
    for f in sorted(sets_dir.glob("*.txt")) if sets_dir.is_dir() else []:
        names |= {_normalize(n) for n in _LOCK_LINE.findall(f.read_text(encoding="utf-8"))}
    return names


def _get(url: str, headers: dict[str, str] | None = None) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "lab-tool-cache", **(headers or {})})  # noqa: S310 - fixed https sites
    with urllib.request.urlopen(req, timeout=int(os.environ.get("LAB_TOOL_CACHE_FETCH_TIMEOUT") or 300)) as r:  # noqa: S310
        return r.read()


def _get_to(url: str, out: IO[bytes], headers: dict[str, str] | None = None) -> str:
    """Stream `url` into `out` 1 MiB at a time and return its sha256."""
    req = urllib.request.Request(url, headers={"User-Agent": "lab-tool-cache", **(headers or {})})  # noqa: S310 - fixed https sites
    h = hashlib.sha256()
    with urllib.request.urlopen(req, timeout=int(os.environ.get("LAB_TOOL_CACHE_FETCH_TIMEOUT") or 300)) as r:  # noqa: S310
        while chunk := r.read(CHUNK):
            h.update(chunk)
            out.write(chunk)
    return h.hexdigest()


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(CHUNK):
            h.update(chunk)
    return h.hexdigest()


def enabled_from_env() -> frozenset[str]:
    raw = os.environ.get("LAB_TOOL_CACHE_MIRRORS") or ""
    return frozenset(m.strip() for m in raw.split(",") if m.strip() in MIRRORS)


class Mirrors:
    def __init__(self, root: Path, enabled: frozenset[str], sets_dir: Path, get: Callable[..., bytes] = _get, get_to: Callable[..., str] | None = None):
        self.root, self.enabled, self.get = root / "mirrors", enabled, get
        if get_to is None and get is not _get:  # tests hand in `get` (bytes); files are written from it
            def get_to(url: str, out: IO[bytes], headers: dict[str, str] | None = None) -> str:
                data = get(url, headers)
                out.write(data)
                return hashlib.sha256(data).hexdigest()
        self.get_to = get_to or _get_to
        self.allowed_pypi = lock_names(sets_dir)

    def handles(self, path: str) -> bool:
        return path.split("/", 2)[1] in MIRRORS if path.startswith("/") and path.count("/") >= 2 else False

    # --- storage ----------------------------------------------------------------------------------------------------

    def _keep(self, rel: str, data: bytes) -> None:
        path = self.root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
            tmp.write(data)
        os.replace(tmp.name, path)

    def _kept(self, rel: str) -> bytes | None:
        path = self.root / rel
        return path.read_bytes() if path.is_file() else None

    def _file(self, rel: str, url: str, sha256: str = "", headers: dict[str, str] | None = None) -> Response:
        """An immutable file: served from disk, else streamed to disk (checked when the sha256 is known) and kept. The
        body is the file's path: the handler sends it in pieces."""
        path = self.root / rel
        if path.is_file() and (not sha256 or _sha256_file(path) == sha256):
            return 200, path, "application/octet-stream", {"X-Cache": "cache"}
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".part-", delete=False) as tmp:
            try:
                got = self.get_to(url, tmp, headers)
            except BaseException:
                tmp.close()
                os.unlink(tmp.name)
                raise
        if sha256 and got != sha256:
            os.unlink(tmp.name)
            return 502, f"{url} has sha256 {got}, expected {sha256}\n".encode(), "text/plain", {}
        os.replace(tmp.name, path)
        return 200, path, "application/octet-stream", {"X-Cache": "download", "X-Sha256": got}

    def _document(self, rel: str, url: str, rewrite: Callable[[bytes], bytes], ctype: str, headers: dict[str, str] | None = None) -> Response:
        """A changing document (index page, package document): fetched fresh, kept as the backup copy, served stale
        from that copy when the site fails."""
        try:
            data = rewrite(self.get(url, headers))
        except Exception as e:
            kept = self._kept(rel)
            if kept is None:
                return 502, f"could not fetch {url}: {str(e)[:200]}\n".encode(), "text/plain", {}
            return 200, kept, ctype, {"X-Cache": "stale"}
        self._keep(rel, data)
        return 200, data, ctype, {"X-Cache": "download"}

    # --- the mirrors ------------------------------------------------------------------------------------------------

    def serve(self, path: str, host: str) -> Response:
        kind = path.split("/", 2)[1]
        if kind not in self.enabled:
            return 404, f"the {kind} mirror is off (LAB_TOOL_CACHE_MIRRORS)\n".encode(), "text/plain", {}
        try:
            return getattr(self, f"_{kind}")(path, host)
        except Exception as e:
            return 502, f"could not fetch {path}: {str(e)[:200]}\n".encode(), "text/plain", {}

    def _pypi(self, path: str, host: str) -> Response:
        if m := _PYPI_SIMPLE.match(path):
            name = _normalize(m["name"])
            if name not in self.allowed_pypi:
                return 404, f"{name} is in no Python set's lock file\n".encode(), "text/plain", {}
            rewrite = lambda b: b.replace(b"https://files.pythonhosted.org/", b"/pypi/files/")  # noqa: E731
            return self._document(f"pypi/simple/{name}.html", f"https://pypi.org/simple/{name}/", rewrite, "text/html")
        if m := _PYPI_FILE.match(path):
            fname = m["path"].rsplit("/", 1)[1]
            project = _normalize(re.split(r"-\d", fname, maxsplit=1)[0])
            if project not in self.allowed_pypi:
                return 404, f"{fname} is in no Python set's lock file\n".encode(), "text/plain", {}
            return self._file(f"pypi/files/{m['path']}", f"https://files.pythonhosted.org/{m['path']}")
        return 404, b"not a PyPI mirror path\n", "text/plain", {}

    def _npm(self, path: str, host: str) -> Response:
        if m := _NPM_TGZ.match(path):
            return self._file(f"npm/{m['name']}/-/{m['file']}", f"https://registry.npmjs.org/{m['name']}/-/{m['file']}")
        if m := _NPM_DOC.match(path):
            name = urllib.parse.unquote(m["name"])
            base = f"http://{host}/npm/".encode()
            rewrite = lambda b: b.replace(b"https://registry.npmjs.org/", base)  # noqa: E731
            quoted = name.replace("/", "%2f")
            return self._document(f"npm/docs/{quoted}.json", f"https://registry.npmjs.org/{quoted}", rewrite, "application/json")
        return 404, b"not an npm mirror path\n", "text/plain", {}

    def _terraform(self, path: str, host: str) -> Response:
        if m := _TF_VERSIONS.match(path):
            if m["host"] not in TF_HOSTS:
                return 404, b"not an approved provider registry\n", "text/plain", {}
            url = f"https://{m['host']}/v1/providers/{m['ns']}/{m['type']}/versions"
            return self._document(f"terraform/{m['host']}/{m['ns']}/{m['type']}/versions.json", url, lambda b: b, "application/json")
        if m := _TF_ZIP.match(path):
            if m["host"] not in TF_HOSTS:
                return 404, b"not an approved provider registry\n", "text/plain", {}
            rel = f"terraform/{m['host']}/{m['ns']}/{m['type']}/{m['ver']}/{m['os']}_{m['arch']}.zip"
            meta = json.loads(self.get(f"https://{m['host']}/v1/providers/{m['ns']}/{m['type']}/{m['ver']}/download/{m['os']}/{m['arch']}"))
            if not str(meta.get("download_url", "")).startswith("https://") or not re.fullmatch(r"[0-9a-f]{64}", str(meta.get("shasum", ""))):
                return 502, b"the registry gave no https download_url and sha256\n", "text/plain", {}
            return self._file(rel, meta["download_url"], meta["shasum"])
        return 404, b"not a provider mirror path\n", "text/plain", {}

    def _brew(self, path: str, host: str) -> Response:
        if m := _BREW_FORMULA.match(path):
            url = f"https://formulae.brew.sh/api/formula/{m['name']}.json"
            return self._document(f"brew/formula/{m['name']}.json", url, lambda b: b, "application/json")
        if m := _BREW_BOTTLE.match(path):
            formula = json.loads(self.get(f"https://formulae.brew.sh/api/formula/{m['name']}.json"))
            files = ((formula.get("bottle") or {}).get("stable") or {}).get("files") or {}
            url = next((f["url"] for f in files.values() if f.get("sha256") == m["sha"] and str(f.get("url", "")).startswith("https://ghcr.io/")), "")
            if not url:
                return 404, b"no homebrew/core bottle of that formula has that sha256\n", "text/plain", {}
            return self._file(f"brew/bottles/{m['name']}/{m['sha']}", url, m["sha"], {"Authorization": "Bearer QQ=="})
        return 404, b"not a Homebrew mirror path\n", "text/plain", {}
