"""Package mirrors in the lab's tool cache (D-235, KAN-94): PyPI for the Python sets, npm, Terraform/OpenTofu
providers and Homebrew bottles. The lab pod stays offline; only the cache fetches, only from these sites, and each mirror
is off until named in LAB_TOOL_CACHE_MIRRORS (comma list: pypi, npm, terraform, brew, apt, registry; empty = all off, the
owner's "approved sites" decision). The apt mirror (D-256) is in app/tool_mirrors_apt.py, the container registry mirror
for lab image builds (/v2/..., D-267) in app/tool_mirrors_registry.py.

    GET /pypi/simple/<name>/                         PyPI's index page, file links pointed at the cache; only
                                                     packages named in a Python set's lock file (lab/sets/*.txt)
    GET /pypi/files/packages/<..>/<file>             the file from files.pythonhosted.org (pip checks the lock's hash)
    GET /pypi/pytorch/whl/cpu/<file>                 a file from the PyTorch CPU index (D-270): a package a lock pins
                                                     with a `+cpu` version (torch) gets that index's page at
                                                     /pypi/simple/<name>/ instead of PyPI's, its links pointed here.
                                                     CPU-only wheels: PyPI's Linux torch pulls ~3 GB of CUDA libraries
    GET /npm/<name>                                  npm's package document, tarball links pointed at the cache
    GET /npm/<name>/-/<file>.tgz                     the tarball (npm checks the lock's integrity)
    GET /terraform/<host>/<ns>/<type>/versions       the registry's version list (registry.terraform.io,
                                                     registry.opentofu.org)
    GET /terraform/<host>/<ns>/<type>/<ver>/<os>_<arch>.zip
                                                     the provider zip, refused unless its sha256 is the registry's
    GET /brew/api/internal/packages.<tag>.jws.json   Homebrew's signed package list for one bottle tag (brew 7 reads
                                                     only this; brew checks the signature, D-263)
    GET /brew/v2/homebrew/core/<image>/blobs/sha256:<sha256>
    GET /brew/v2/homebrew/core/<image>/manifests/sha256:<sha256>
                                                     a bottle and its manifest from ghcr.io, as an OCI registry proxy
                                                     (HOMEBREW_ARTIFACT_DOMAIN): only a sha256 a kept package list names,
                                                     refused unless the file has that sha256

Files are kept under LAB_TOOL_CACHE_DIR/mirrors. Index pages and package documents are kept too, with the site's ETag and
Last-Modified, and revalidated on every request with a conditional GET (If-None-Match / If-Modified-Since, KAN-94): a 304
serves the kept copy (X-Cache: revalidated), so a 4 MB page such as boto3's crosses the internet only when it changes.
There is no freshness time: every request still asks the site. If the site is down, the last good copy is served
(X-Cache: stale). Package files (wheels, tarballs, provider zips, bottles)
are streamed to disk while hashing and sent from disk in pieces, never held whole in memory (as the tool cache, D-240):
wrangler's workerd tarball is 52 MB, and the cache's memory limit is 1 GiB with runs in parallel. Standard library only.

Package files also get the cache tools' second copy in R2 (D-256, as D-236): read volume → R2 → site, kept at
`lab-tool-cache/sha256/<sha256>`. A file whose sha256 the request does not say (npm tarballs, PyPI files the kept index
page gives no hash for) also gets a pointer `lab-tool-cache/mirrors/<path>` holding its sha256, so the next empty volume
finds it. Nothing happens until the R2 settings exist (app/tool_cache_r2.py).
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from pathlib import Path
from typing import IO

from app.tool_cache_r2 import R2Copy
from app.tool_mirrors_apt import AptMirror
from app.tool_mirrors_registry import RegistryMirror

MIRRORS = ("pypi", "npm", "terraform", "brew", "apt", "registry")
TF_HOSTS = ("registry.terraform.io", "registry.opentofu.org")

_PYPI_SIMPLE = re.compile(r"^/pypi/simple/(?P<name>[A-Za-z0-9._-]+)/?$")
_PYPI_FILE = re.compile(r"^/pypi/files/(?P<path>packages/[0-9a-f]{2}/[0-9a-f]{2}/[0-9a-f]{60}/[A-Za-z0-9._+!-]+)$")
_NPM_DOC = re.compile(r"^/npm/(?P<name>(?:@[a-z0-9._~-]+(?:/|%2[fF]))?[a-z0-9._~-]+)/?$")
_NPM_TGZ = re.compile(r"^/npm/(?P<name>(?:@[a-z0-9._~-]+/)?[a-z0-9._~-]+)/-/(?P<file>[A-Za-z0-9._~-]+\.tgz)$")
_TF_VERSIONS = re.compile(r"^/terraform/(?P<host>[a-z0-9.-]+)/(?P<ns>[A-Za-z0-9_-]+)/(?P<type>[A-Za-z0-9_-]+)/versions$")
_TF_ZIP = re.compile(
    r"^/terraform/(?P<host>[a-z0-9.-]+)/(?P<ns>[A-Za-z0-9_-]+)/(?P<type>[A-Za-z0-9_-]+)/(?P<ver>[0-9][A-Za-z0-9.+-]*)/(?P<os>linux)_(?P<arch>amd64|arm64)\.zip$"
)
_BREW_PACKAGES = re.compile(r"^/brew/api/internal/packages\.(?P<tag>[a-z0-9_]+)\.jws\.json$")
_BREW_OCI = re.compile(
    r"^/brew/v2/homebrew/core/(?P<image>[a-z0-9][a-z0-9._-]*(?:/[a-z0-9][a-z0-9._-]*)?)/(?P<kind>blobs|manifests)/sha256(?::|%3[aA])(?P<sha>[0-9a-f]{64})$"
)
_SHA256_HEX = re.compile(rb"[0-9a-f]{64}")
BREW_MANIFEST_TYPE = "application/vnd.oci.image.manifest.v1+json"
_LOCK_LINE = re.compile(r"^([A-Za-z0-9._-]+)==", re.M)
_LOCK_CPU_LINE = re.compile(r"^([A-Za-z0-9._-]+)==[^\s;]+\+cpu\b", re.M)  # `torch==2.15.0+cpu`: from the PyTorch CPU index
PYTORCH_CPU_INDEX = "https://download.pytorch.org/whl/cpu"
_PYTORCH_FILE = re.compile(r"^/pypi/pytorch/whl/cpu/(?P<file>(?:[A-Za-z0-9._!+-]|%2[bB])+\.whl)(?P<meta>\.metadata)?$")
_PYTORCH_HOSTS = (b"https://download-r2.pytorch.org/whl/", b"https://download.pytorch.org/whl/")

Response = tuple[int, bytes | Path, str, dict[str, str]]  # a Path body is a kept file, sent from disk in pieces
Fetched = tuple[int, bytes, dict[str, str]]  # (200 or 304, body, the site's validators: ETag, Last-Modified)
VALIDATORS = ("ETag", "Last-Modified")
CHUNK = 1 << 20


def _normalize(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def lock_names(sets_dir: Path) -> set[str]:
    """Every package named in a Python set's lock file: the PyPI mirror's allowlist."""
    names: set[str] = set()
    for f in sorted(sets_dir.glob("*.txt")) if sets_dir.is_dir() else []:
        names |= {_normalize(n) for n in _LOCK_LINE.findall(f.read_text(encoding="utf-8"))}
    return names


def pytorch_cpu_names(sets_dir: Path) -> set[str]:
    """Packages a lock pins with a `+cpu` version: the PyPI mirror serves them from the PyTorch CPU index (D-270)."""
    names: set[str] = set()
    for f in sorted(sets_dir.glob("*.txt")) if sets_dir.is_dir() else []:
        names |= {_normalize(n) for n in _LOCK_CPU_LINE.findall(f.read_text(encoding="utf-8"))}
    return names


def _pytorch_links(page: bytes) -> bytes:
    """The PyTorch index page with its file links pointed at the cache."""
    for host in _PYTORCH_HOSTS:
        page = page.replace(host, b"/pypi/pytorch/whl/")
    return page


def _get(url: str, headers: dict[str, str] | None = None) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "lab-tool-cache", **(headers or {})})  # noqa: S310 - fixed https sites
    with urllib.request.urlopen(req, timeout=int(os.environ.get("LAB_TOOL_CACHE_FETCH_TIMEOUT") or 300)) as r:  # noqa: S310
        return r.read()


def _validators(headers: object) -> dict[str, str]:
    get = getattr(headers, "get", None)
    return {k: str(v) for k in VALIDATORS if get is not None and (v := get(k))}


def _fetch(url: str, headers: dict[str, str] | None = None) -> Fetched:
    """A conditional GET: (304, b"", validators) when the site says the copy named in `headers` is current."""
    req = urllib.request.Request(url, headers={"User-Agent": "lab-tool-cache", **(headers or {})})  # noqa: S310 - fixed https sites
    try:
        with urllib.request.urlopen(req, timeout=int(os.environ.get("LAB_TOOL_CACHE_FETCH_TIMEOUT") or 300)) as r:  # noqa: S310
            return r.status, r.read(), _validators(r.headers)
    except urllib.error.HTTPError as e:
        if e.code == 304:
            return 304, b"", _validators(e.headers)
        raise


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
    def __init__(
        self,
        root: Path,
        enabled: frozenset[str],
        sets_dir: Path,
        get: Callable[..., bytes] = _get,
        get_to: Callable[..., str] | None = None,
        fetch: Callable[..., Fetched] | None = None,
        r2: R2Copy | None = None,
        apt_verify: Callable[[bytes, bytes], bool] | None = None,
        registry_open: Callable[..., object] | None = None,
    ):
        self.root, self.enabled, self.get, self.r2 = root / "mirrors", enabled, get, r2
        if fetch is None and get is not _get:  # tests hand in `get` (bytes): a site without validators, always 200
            def fetch(url: str, headers: dict[str, str] | None = None) -> Fetched:
                return 200, get(url, headers), {}
        self.fetch = fetch or _fetch
        if get_to is None and get is not _get:  # tests hand in `get` (bytes); files are written from it
            def get_to(url: str, out: IO[bytes], headers: dict[str, str] | None = None) -> str:
                data = get(url, headers)
                out.write(data)
                return hashlib.sha256(data).hexdigest()
        self.get_to = get_to or _get_to
        self.allowed_pypi = lock_names(sets_dir)
        self.pytorch_cpu = pytorch_cpu_names(sets_dir)
        self._brew_shas: dict[str, tuple[int, frozenset[bytes]]] = {}  # kept package list → (mtime_ns, its sha256s)
        self.apt = AptMirror(self.root, get, self._file, self._document, **({"verify": apt_verify} if apt_verify else {}))
        self.registry = RegistryMirror(self.root, self._file, **({"open_url": registry_open} if registry_open else {}))

    @staticmethod
    def kind_of(path: str) -> str:
        if path == "/v2" or path.startswith(("/v2/", "/v2?")):  # the registry mirror speaks the registry API (D-267)
            return "registry"
        return path.split("/", 2)[1] if path.startswith("/") and path.count("/") >= 2 else ""

    def handles(self, path: str) -> bool:
        return self.kind_of(path) in MIRRORS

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

    def _keep_upstream(self, rel: str, validators: dict[str, str], raw: bytes) -> None:
        """The site's copy and its validators in one file (a JSON line, then the body), replaced in one step so the two
        always belong together."""
        self._keep(f"{rel}.upstream", json.dumps(validators).encode() + b"\n" + raw)

    def _kept_upstream(self, rel: str) -> tuple[dict[str, str], bytes] | None:
        data = self._kept(f"{rel}.upstream")
        if data is None:
            return None
        head, _, raw = data.partition(b"\n")
        try:
            meta = json.loads(head)
        except ValueError:
            return None
        return ({k: str(v) for k, v in meta.items() if k in VALIDATORS} if isinstance(meta, dict) else {}), raw

    def _file(self, rel: str, url: str, sha256: str = "", headers: dict[str, str] | None = None, get_to: Callable[..., str] | None = None) -> Response:
        """An immutable file: served from disk, else streamed to disk (checked when the sha256 is known) and kept. The
        body is the file's path: the handler sends it in pieces."""
        path = self.root / rel
        if path.is_file() and (not sha256 or _sha256_file(path) == sha256):
            return 200, path, "application/octet-stream", {"X-Cache": "cache"}
        path.parent.mkdir(parents=True, exist_ok=True)
        if self.r2 is not None and self._from_r2(rel, path, sha256):
            return 200, path, "application/octet-stream", {"X-Cache": "r2"}
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".part-", delete=False) as tmp:
            try:
                got = (get_to or self.get_to)(url, tmp, headers)
            except BaseException:
                tmp.close()
                os.unlink(tmp.name)
                raise
        if sha256 and got != sha256:
            os.unlink(tmp.name)
            return 502, f"{url} has sha256 {got}, expected {sha256}\n".encode(), "text/plain", {}
        os.replace(tmp.name, path)
        self._to_r2(rel, path, got, pointer=not sha256)
        return 200, path, "application/octet-stream", {"X-Cache": "download", "X-Sha256": got}

    # --- the second copy in R2 (D-256) ------------------------------------------------------------------------------

    def _from_r2(self, rel: str, path: Path, sha256: str) -> bool:
        """Fill `path` from R2: by the known sha256, else by the pointer an earlier download left. Best effort."""
        assert self.r2 is not None
        try:
            want = sha256 or self.r2.get_pointer(rel)
            if not want:
                return False
            with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".part-", delete=False) as tmp:
                found = self.r2.get_to(want, tmp)
            if found and _sha256_file(Path(tmp.name)) == want:
                os.replace(tmp.name, path)
                return True
            os.unlink(tmp.name)
        except Exception as e:  # R2 down: the site is the next option
            print(json.dumps({"event": "tool_cache_r2_failed", "op": "get", "path": rel[:200], "error": str(e)[:300]}), flush=True)
        return False

    def _to_r2(self, rel: str, path: Path, sha256: str, pointer: bool) -> None:
        """Write the file's second copy once (its key is its sha256), and the pointer when the path does not carry it."""
        if self.r2 is None:
            return
        try:
            if not self.r2.has(sha256):
                self.r2.put_file(sha256, path)
            if pointer:
                self.r2.put_pointer(rel, sha256)
        except Exception as e:
            print(json.dumps({"event": "tool_cache_r2_failed", "op": "put", "path": rel[:200], "error": str(e)[:300]}), flush=True)

    def _document(self, rel: str, url: str, rewrite: Callable[[bytes], bytes], ctype: str, headers: dict[str, str] | None = None) -> Response:
        """A changing document (index page, package document): the site's copy is kept with its ETag and Last-Modified
        and revalidated on every request with a conditional GET; a 304 serves the kept copy. When the site fails the
        kept copy is served stale (or, from before KAN-94, the kept rewritten copy)."""
        kept = self._kept_upstream(rel)
        cond: dict[str, str] = {}
        if kept is not None:
            if etag := kept[0].get("ETag"):
                cond["If-None-Match"] = etag
            if modified := kept[0].get("Last-Modified"):
                cond["If-Modified-Since"] = modified
        try:
            status, raw, validators = self.fetch(url, {**(headers or {}), **cond})
            if status == 304:
                if kept is None or not cond:
                    raise ValueError(f"{url} answered 304 to an unconditional request")
                if (merged := {**kept[0], **validators}) != kept[0]:
                    self._keep_upstream(rel, merged, kept[1])
                return 200, rewrite(kept[1]), ctype, {"X-Cache": "revalidated", "X-Upstream": "304"}
            data = rewrite(raw)
        except Exception as e:
            if kept is not None:
                return 200, rewrite(kept[1]), ctype, {"X-Cache": "stale"}
            legacy = self._kept(rel)
            if legacy is None:
                return 502, f"could not fetch {url}: {str(e)[:200]}\n".encode(), "text/plain", {}
            return 200, legacy, ctype, {"X-Cache": "stale"}
        self._keep_upstream(rel, validators, raw)
        return 200, data, ctype, {"X-Cache": "download", "X-Upstream": str(status)}

    # --- the mirrors ------------------------------------------------------------------------------------------------

    def serve(self, path: str, host: str) -> Response:
        kind = self.kind_of(path)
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
            if name in self.pytorch_cpu:
                return self._document(f"pypi/pytorch/simple/{name}.html", f"{PYTORCH_CPU_INDEX}/{name}/", _pytorch_links, "text/html")
            rewrite = lambda b: b.replace(b"https://files.pythonhosted.org/", b"/pypi/files/")  # noqa: E731
            return self._document(f"pypi/simple/{name}.html", f"https://pypi.org/simple/{name}/", rewrite, "text/html")
        if m := _PYTORCH_FILE.match(path):
            return self._pytorch_file(m["file"], m["meta"] or "")
        if m := _PYPI_FILE.match(path):
            fname = m["path"].rsplit("/", 1)[1]
            project = _normalize(re.split(r"-\d", fname, maxsplit=1)[0])
            if project not in self.allowed_pypi:
                return 404, f"{fname} is in no Python set's lock file\n".encode(), "text/plain", {}
            kept = self._kept_upstream(f"pypi/simple/{project}.html")  # the index page's #sha256= for this file, when kept
            page = kept[1] if kept is not None else (self._kept(f"pypi/simple/{project}.html") or b"")
            sha = re.search(rb"/" + re.escape(m["path"].encode()) + rb"#sha256=([0-9a-f]{64})", page)
            return self._file(f"pypi/files/{m['path']}", f"https://files.pythonhosted.org/{m['path']}", sha.group(1).decode() if sha else "")
        return 404, b"not a PyPI mirror path\n", "text/plain", {}

    def _pytorch_file(self, file: str, meta: str = "") -> Response:
        """A wheel (or its `.metadata`, PEP 658) from the PyTorch CPU index, for a package a lock pins with `+cpu`. The
        kept index page gives the wheel's URL and sha256; without a kept page it comes from download-r2.pytorch.org
        unchecked here (pip checks the lock's hash, and the page's metadata hash)."""
        name = urllib.parse.unquote(file)
        project = _normalize(re.split(r"-\d", name, maxsplit=1)[0])
        if project not in self.pytorch_cpu:
            return 404, f"{name} is in no Python set's lock file as a +cpu build\n".encode(), "text/plain", {}
        quoted = name.replace("+", "%2B").encode()
        kept = self._kept_upstream(f"pypi/pytorch/simple/{project}.html")
        page = kept[1] if kept is not None else b""
        url, sha = f"https://download-r2.pytorch.org/whl/cpu/{quoted.decode()}", ""
        for spelled in (quoted, name.encode()):
            if found := re.search(rb"(https://download(?:-r2)?\.pytorch\.org/whl/(?:[A-Za-z0-9._-]+/)*)" + re.escape(spelled) + rb"#sha256=([0-9a-f]{64})", page):
                url, sha = found.group(1).decode() + spelled.decode(), found.group(2).decode()
                break
        if meta:  # pip checks it against the page's data-dist-info-metadata hash
            return self._file(f"pypi/pytorch/files/{name}{meta}", url + meta)
        return self._file(f"pypi/pytorch/files/{name}", url, sha)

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
        """Homebrew 7 (D-263): the signed package list, then bottles and their manifests by sha256. Every blob a lab run
        may fetch is one the kept package list names, and brew checks the list's signature and each file's sha256 too."""
        if m := _BREW_PACKAGES.match(path):
            url = f"https://formulae.brew.sh/api/internal/packages.{m['tag']}.jws.json"
            return self._document(f"brew/api/internal/packages.{m['tag']}.jws.json", url, lambda b: b, "application/json")
        if m := _BREW_OCI.match(path):
            if not self._brew_listed(m["sha"].encode()):
                return 404, b"no bottle in Homebrew's package list has that sha256\n", "text/plain", {}
            url = f"https://ghcr.io/v2/homebrew/core/{m['image']}/{m['kind']}/sha256:{m['sha']}"
            headers = {"Authorization": "Bearer QQ=="}  # ghcr.io's anonymous token for public images, as brew sends it
            if m["kind"] == "manifests":
                headers["Accept"] = BREW_MANIFEST_TYPE
            status, body, ctype, extra = self._file(f"brew/{m['kind']}/{m['sha']}", url, m["sha"], headers)
            return status, body, (BREW_MANIFEST_TYPE if status == 200 and m["kind"] == "manifests" else ctype), extra
        return 404, b"not a Homebrew mirror path\n", "text/plain", {}

    def _brew_listed(self, sha: bytes) -> bool:
        """Whether a kept package list names this sha256 (a bottle or a manifest); a list is read again only when it
        changes."""
        for f in sorted((self.root / "brew/api/internal").glob("packages.*.jws.json.upstream")):
            key, mtime = str(f), f.stat().st_mtime_ns
            if (memo := self._brew_shas.get(key)) is None or memo[0] != mtime:
                memo = (mtime, frozenset(_SHA256_HEX.findall(f.read_bytes())))
                self._brew_shas[key] = memo
            if sha in memo[1]:
                return True
        return False

    def _apt(self, path: str, host: str) -> Response:
        return self.apt.serve(path)

    def _registry(self, path: str, host: str) -> Response:
        return self.registry.serve(path)
