"""The tool cache's container registry mirror (D-267, KAN-100): base images for `docker build` in a lab run, off until
`registry` is named in LAB_TOOL_CACHE_MIRRORS.

The lab's BuildKit sidecar (app/execution/lab_build.py) names the cache as the mirror of each registry below in its
buildkitd.toml. BuildKit then asks the cache, in the Docker Registry HTTP API v2, with the original registry in `ns`:

    GET|HEAD /v2/<name>/manifests/<tag>?ns=docker.io     the tag's manifest (or index). The upstream digest is asked with
                                                         a HEAD (Docker Hub does not count a HEAD as a pull); a manifest
                                                         the cache holds for that digest is served without a GET
    GET|HEAD /v2/<name>/manifests/sha256:<hex>?ns=...    a manifest by digest: refused unless its sha256 is the digest
    GET|HEAD /v2/<name>/blobs/sha256:<hex>?ns=...        a layer or config: streamed to disk while hashing, refused
                                                         unless its sha256 is the digest, then kept (and copied to R2 by
                                                         its sha256, as D-256)

Upstreams: docker.io (registry-1.docker.io), ghcr.io, quay.io, gcr.io, registry.k8s.io; anonymous pulls only, with each
registry's bearer token dance (the 401's WWW-Authenticate realm, service and scope). The Authorization header is never
sent on to a redirect (Docker Hub and registry.k8s.io send blobs from a CDN or a bucket). When an upstream is down, a tag
the cache has seen is served from its last kept manifest (X-Cache: stale).

These images are build inputs in a sandbox build, not workloads: the cluster's GHCR-only rule is for what runs as a pod.
Standard library only.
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
from typing import IO, Any

REGISTRIES = {
    "docker.io": "registry-1.docker.io",
    "ghcr.io": "ghcr.io",
    "quay.io": "quay.io",
    "gcr.io": "gcr.io",
    "registry.k8s.io": "registry.k8s.io",
}
MANIFEST_TYPES = (
    "application/vnd.oci.image.index.v1+json",
    "application/vnd.docker.distribution.manifest.list.v2+json",
    "application/vnd.oci.image.manifest.v1+json",
    "application/vnd.docker.distribution.manifest.v2+json",
)
API_HEADER = {"Docker-Distribution-API-Version": "registry/2.0"}
MAX_MANIFEST = 4 << 20  # manifests are a few KB; nothing bigger is read into memory

_COMPONENT = r"[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*"
_PATH = re.compile(rf"^/v2/(?P<name>{_COMPONENT}(?:/{_COMPONENT})*)/(?P<kind>manifests|blobs)/(?P<ref>sha256:[0-9a-f]{{64}}|[A-Za-z0-9_][A-Za-z0-9._-]{{0,127}})$")
_CHALLENGE = re.compile(r'(\w+)="([^"]*)"')

Response = tuple[int, bytes | Path, str, dict[str, str]]
Opener = Callable[..., Any]  # (url, headers, method="GET") -> a response (.status, .headers, .read(n)); HTTPError on 4xx/5xx
FileFn = Callable[..., Response]  # Mirrors._file: (rel, url, sha256, headers, get_to) -> Response


class _NoAuthOnRedirect(urllib.request.HTTPRedirectHandler):
    """Follow redirects (CDN, bucket) without the registry's Authorization header: an S3 bucket rejects a stray one."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        new = super().redirect_request(req, fp, code, msg, headers, newurl)
        if new is not None:
            new.remove_header("Authorization")
        return new


_OPENER = urllib.request.build_opener(_NoAuthOnRedirect())


def _open(url: str, headers: dict[str, str], method: str = "GET") -> Any:
    req = urllib.request.Request(url, headers={"User-Agent": "lab-tool-cache", **headers}, method=method)  # noqa: S310 - fixed https registries
    return _OPENER.open(req, timeout=int(os.environ.get("LAB_TOOL_CACHE_FETCH_TIMEOUT") or 300))


def _not_found(why: str) -> Response:
    return 404, json.dumps({"errors": [{"code": "NAME_UNKNOWN", "message": why}]}).encode() + b"\n", "application/json", dict(API_HEADER)


class RegistryMirror:
    def __init__(self, root: Path, file: FileFn, open_url: Opener = _open):
        self.root = root / "registry"
        self.file, self.open = file, open_url
        self._tokens: dict[tuple[str, str], str] = {}  # (upstream, scope) → bearer token

    def serve(self, raw_path: str) -> Response:
        parts = urllib.parse.urlsplit(raw_path)
        if parts.path in ("/v2", "/v2/"):
            return 200, b"{}\n", "application/json", dict(API_HEADER)
        m = _PATH.match(parts.path)
        ns = (urllib.parse.parse_qs(parts.query).get("ns") or [""])[0]
        if not m:
            return _not_found("not a registry mirror path")
        if ns not in REGISTRIES:
            return _not_found(f"registry {ns or '(no ns)'} is not mirrored ({', '.join(REGISTRIES)})")
        repo = m["name"]
        if ns == "docker.io" and "/" not in repo:
            repo = f"library/{repo}"
        if m["kind"] == "blobs":
            if not m["ref"].startswith("sha256:"):
                return _not_found("blobs are fetched by sha256 digest only")
            return self._blob(ns, repo, m["ref"][7:])
        return self._manifest(ns, repo, m["ref"])

    # --- upstream with the token dance ------------------------------------------------------------------------------

    def _authed(self, ns: str, repo: str, url: str, headers: dict[str, str], method: str = "GET") -> Any:
        upstream = REGISTRIES[ns]
        key = (upstream, f"repository:{repo}:pull")
        token = self._tokens.get(key)
        try:
            return self.open(url, {**headers, **({"Authorization": f"Bearer {token}"} if token else {})}, method)
        except urllib.error.HTTPError as e:
            if e.code != 401:
                raise
            challenge = e.headers.get("WWW-Authenticate", "") if e.headers is not None else ""
            e.close()
        token = self._token(challenge, repo)
        self._tokens[key] = token
        return self.open(url, {**headers, "Authorization": f"Bearer {token}"}, method)

    def _token(self, challenge: str, repo: str) -> str:
        """An anonymous pull token from the realm a 401 names (https only)."""
        if not challenge.lower().startswith("bearer "):
            raise RuntimeError(f"the registry asked for {challenge.split(' ', 1)[0] or 'unknown'} auth; only anonymous bearer tokens are used")
        params = dict(_CHALLENGE.findall(challenge))
        realm = params.get("realm", "")
        if not realm.startswith("https://"):
            raise RuntimeError(f"token realm {realm!r} is not https")
        query = {"scope": params.get("scope") or f"repository:{repo}:pull", **({"service": params["service"]} if params.get("service") else {})}
        with self.open(f"{realm}?{urllib.parse.urlencode(query)}", {}, "GET") as r:
            doc = json.loads(r.read(1 << 20))
        token = doc.get("token") or doc.get("access_token")
        if not token:
            raise RuntimeError(f"{realm} gave no token")
        return str(token)

    # --- manifests --------------------------------------------------------------------------------------------------

    def _manifest_path(self, sha: str) -> Path:
        return self.root / "manifests" / sha

    def _kept_manifest(self, sha: str) -> Response | None:
        path = self._manifest_path(sha)
        if not path.is_file():
            return None
        body = path.read_bytes()
        if hashlib.sha256(body).hexdigest() != sha:
            path.unlink()  # a damaged copy is never served
            return None
        ctype = (path.with_suffix(".type").read_text().strip() if path.with_suffix(".type").is_file() else "") or MANIFEST_TYPES[0]
        return 200, body, ctype, {**API_HEADER, "Docker-Content-Digest": f"sha256:{sha}", "X-Cache": "cache"}

    def _keep_manifest(self, sha: str, body: bytes, ctype: str) -> None:
        path = self._manifest_path(sha)
        path.parent.mkdir(parents=True, exist_ok=True)
        for target, data in ((path.with_suffix(".type"), ctype.encode()), (path, body)):
            with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".part-", delete=False) as tmp:
                tmp.write(data)
            os.replace(tmp.name, target)

    def _get_manifest(self, ns: str, repo: str, ref: str) -> tuple[str, bytes, str]:
        """(sha256, body, content type) from upstream; the body's sha256 must match the upstream's digest header."""
        url = f"https://{REGISTRIES[ns]}/v2/{repo}/manifests/{ref}"
        with self._authed(ns, repo, url, {"Accept": ", ".join(MANIFEST_TYPES)}) as r:
            body = r.read(MAX_MANIFEST + 1)
            ctype = (r.headers.get("Content-Type") or "").split(";")[0].strip()
            said = r.headers.get("Docker-Content-Digest") or ""
        if len(body) > MAX_MANIFEST:
            raise RuntimeError(f"{url}: manifest over {MAX_MANIFEST} bytes")
        sha = hashlib.sha256(body).hexdigest()
        if said and said != f"sha256:{sha}":
            raise RuntimeError(f"{url}: body has sha256:{sha}, the registry said {said}")
        if ctype not in MANIFEST_TYPES:
            raise RuntimeError(f"{url}: unexpected manifest type {ctype!r}")
        return sha, body, ctype

    def _head_digest(self, ns: str, repo: str, tag: str) -> str:
        url = f"https://{REGISTRIES[ns]}/v2/{repo}/manifests/{tag}"
        with self._authed(ns, repo, url, {"Accept": ", ".join(MANIFEST_TYPES)}, "HEAD") as r:
            said = r.headers.get("Docker-Content-Digest") or ""
        return said[7:] if re.fullmatch(r"sha256:[0-9a-f]{64}", said) else ""

    def _manifest(self, ns: str, repo: str, ref: str) -> Response:
        if ref.startswith("sha256:"):
            sha = ref[7:]
            if kept := self._kept_manifest(sha):
                return kept
            got, body, ctype = self._get_manifest(ns, repo, ref)
            if got != sha:
                return 502, f"{ns}/{repo}@{ref}: upstream manifest has sha256:{got}\n".encode(), "text/plain", {}
            self._keep_manifest(sha, body, ctype)
            return 200, body, ctype, {**API_HEADER, "Docker-Content-Digest": ref, "X-Cache": "download"}
        tag_file = self.root / "tags" / ns / repo / ref
        try:
            # A HEAD first: when the cache holds that digest, no GET (Docker Hub counts GETs against its pull limit).
            if (sha := self._head_digest(ns, repo, ref)) and (kept := self._kept_manifest(sha)):
                self._write_tag(tag_file, sha)
                return kept[0], kept[1], kept[2], {**kept[3], "X-Cache": "revalidated"}
            sha, body, ctype = self._get_manifest(ns, repo, ref)
        except Exception:
            if tag_file.is_file() and (kept := self._kept_manifest(tag_file.read_text().strip())):
                return kept[0], kept[1], kept[2], {**kept[3], "X-Cache": "stale"}
            raise
        self._keep_manifest(sha, body, ctype)
        self._write_tag(tag_file, sha)
        return 200, body, ctype, {**API_HEADER, "Docker-Content-Digest": f"sha256:{sha}", "X-Cache": "download"}

    @staticmethod
    def _write_tag(tag_file: Path, sha: str) -> None:
        tag_file.parent.mkdir(parents=True, exist_ok=True)
        tag_file.write_text(sha)

    # --- blobs ------------------------------------------------------------------------------------------------------

    def _blob(self, ns: str, repo: str, sha: str) -> Response:
        def get_to(url: str, out: IO[bytes], headers: dict[str, str] | None = None) -> str:
            h = hashlib.sha256()
            with self._authed(ns, repo, url, {}) as r:
                while chunk := r.read(1 << 20):
                    h.update(chunk)
                    out.write(chunk)
            return h.hexdigest()

        url = f"https://{REGISTRIES[ns]}/v2/{repo}/blobs/sha256:{sha}"
        status, body, ctype, extra = self.file(f"registry/blobs/sha256/{sha}", url, sha, None, get_to)
        if status == 200:
            extra = {**API_HEADER, **extra, "Docker-Content-Digest": f"sha256:{sha}"}
        return status, body, ctype, extra
