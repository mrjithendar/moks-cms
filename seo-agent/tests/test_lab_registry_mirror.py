"""The tool cache's container registry mirror for lab image builds (D-267, KAN-100)."""

from __future__ import annotations

import hashlib
import io
import json
import threading
import urllib.error
import urllib.request
from email.message import Message
from http.server import ThreadingHTTPServer
from pathlib import Path

from app.execution.lab_tools import load
from app.tool_cache import ToolCache, make_handler
from app.tool_mirrors import Mirrors

INDEX = json.dumps({"schemaVersion": 2, "mediaType": "application/vnd.oci.image.index.v1+json", "manifests": []}).encode()
INDEX_SHA = hashlib.sha256(INDEX).hexdigest()
LAYER = b"layer bytes" * 1000
LAYER_SHA = hashlib.sha256(LAYER).hexdigest()
CHALLENGE = 'Bearer realm="https://auth.docker.io/token",service="registry.docker.io",scope="repository:library/alpine:pull"'


class _Resp(io.BytesIO):
    def __init__(self, body: bytes, headers: dict[str, str]):
        super().__init__(body)
        self.status = 200
        self.headers = Message()
        for k, v in headers.items():
            self.headers[k] = v


def _upstream(calls: list[tuple[str, str, str]], layer: bytes = LAYER, down: bool = False):
    def open_url(url: str, headers: dict[str, str], method: str = "GET"):
        calls.append((method, url, headers.get("Authorization", "")))
        if down:
            raise urllib.error.URLError("no route")
        if url.startswith("https://auth.docker.io/token?"):
            assert "scope=repository%3Alibrary%2Falpine%3Apull" in url and "service=registry.docker.io" in url
            return _Resp(b'{"token": "tok"}', {})
        if headers.get("Authorization") != "Bearer tok":
            h = Message()
            h["WWW-Authenticate"] = CHALLENGE
            raise urllib.error.HTTPError(url, 401, "Unauthorized", h, io.BytesIO(b""))
        if "/manifests/" in url:
            hdr = {"Content-Type": "application/vnd.oci.image.index.v1+json", "Docker-Content-Digest": f"sha256:{INDEX_SHA}"}
            return _Resp(b"" if method == "HEAD" else INDEX, hdr)
        if url.endswith(f"/blobs/sha256:{LAYER_SHA}"):
            return _Resp(layer, {})
        raise urllib.error.HTTPError(url, 404, "Not Found", Message(), io.BytesIO(b""))

    return open_url


def _mirrors(tmp_path: Path, calls: list, **kw) -> Mirrors:
    (tmp_path / "sets").mkdir(exist_ok=True)
    return Mirrors(tmp_path / "store", frozenset({"registry"}), tmp_path / "sets", registry_open=_upstream(calls, **kw))


def _body(r: tuple) -> bytes:
    return r[1].read_bytes() if isinstance(r[1], Path) else r[1]


def test_a_tag_manifest_comes_through_the_token_dance_and_is_kept_by_digest(tmp_path: Path) -> None:
    calls: list = []
    m = _mirrors(tmp_path, calls)
    r = m.serve("/v2/library/alpine/manifests/3.20?ns=docker.io", "")
    assert r[0] == 200 and _body(r) == INDEX and r[2] == "application/vnd.oci.image.index.v1+json"
    assert r[3]["Docker-Content-Digest"] == f"sha256:{INDEX_SHA}" and r[3]["X-Cache"] == "download"
    assert ("GET", "https://registry-1.docker.io/v2/library/alpine/manifests/3.20", "Bearer tok") in calls
    # Again: a HEAD shows the digest is unchanged, so no GET (Docker Hub counts GETs as pulls)
    calls.clear()
    r = m.serve("/v2/library/alpine/manifests/3.20?ns=docker.io", "")
    assert r[0] == 200 and _body(r) == INDEX and r[3]["X-Cache"] == "revalidated"
    assert [c[0] for c in calls] == ["HEAD"]
    by_digest = m.serve(f"/v2/library/alpine/manifests/sha256:{INDEX_SHA}?ns=docker.io", "")
    assert by_digest[0] == 200 and by_digest[3]["X-Cache"] == "cache"


def test_a_blob_is_checked_against_its_digest_and_kept(tmp_path: Path) -> None:
    calls: list = []
    m = _mirrors(tmp_path, calls)
    r = m.serve(f"/v2/library/alpine/blobs/sha256:{LAYER_SHA}?ns=docker.io", "")
    assert r[0] == 200 and _body(r) == LAYER and r[3]["Docker-Content-Digest"] == f"sha256:{LAYER_SHA}"
    calls.clear()
    r = m.serve(f"/v2/library/alpine/blobs/sha256:{LAYER_SHA}?ns=docker.io", "")
    assert r[0] == 200 and r[3]["X-Cache"] == "cache" and calls == []


def test_a_blob_whose_bytes_do_not_match_its_digest_is_refused(tmp_path: Path) -> None:
    m = _mirrors(tmp_path, [], layer=b"tampered")
    r = m.serve(f"/v2/library/alpine/blobs/sha256:{LAYER_SHA}?ns=docker.io", "")
    assert r[0] == 502
    assert not list((tmp_path / "store" / "mirrors" / "registry" / "blobs").rglob(LAYER_SHA))


def test_a_manifest_by_digest_must_match_the_digest(tmp_path: Path) -> None:
    other = "f" * 64
    r = _mirrors(tmp_path, []).serve(f"/v2/library/alpine/manifests/sha256:{other}?ns=docker.io", "")
    assert r[0] == 502


def test_short_names_unknown_registries_and_off_switch(tmp_path: Path) -> None:
    calls: list = []
    m = _mirrors(tmp_path, calls)
    assert m.serve("/v2/alpine/manifests/3.20?ns=docker.io", "")[0] == 200  # alpine → library/alpine
    assert m.serve("/v2/x/y/manifests/1?ns=evil.example.com", "")[0] == 404
    assert m.serve("/v2/x/y/manifests/1", "")[0] == 404  # no ns: nothing is guessed
    assert m.serve("/v2/", "")[0] == 200
    off = Mirrors(tmp_path / "s2", frozenset({"pypi"}), tmp_path / "sets", registry_open=_upstream([]))
    assert off.handles("/v2/library/alpine/manifests/3.20?ns=docker.io")
    assert off.serve("/v2/library/alpine/manifests/3.20?ns=docker.io", "")[0] == 404


def test_a_seen_tag_is_served_stale_when_the_registry_is_down(tmp_path: Path) -> None:
    _mirrors(tmp_path, []).serve("/v2/library/alpine/manifests/3.20?ns=docker.io", "")
    r = _mirrors(tmp_path, [], down=True).serve("/v2/library/alpine/manifests/3.20?ns=docker.io", "")
    assert r[0] == 200 and _body(r) == INDEX and r[3]["X-Cache"] == "stale"


def test_the_cache_answers_head_for_registry_paths(tmp_path: Path) -> None:
    calls: list = []
    server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(ToolCache(load(), tmp_path / "tools"), _mirrors(tmp_path, calls)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        url = f"http://127.0.0.1:{server.server_port}/v2/library/alpine/manifests/3.20?ns=docker.io"
        with urllib.request.urlopen(urllib.request.Request(url, method="HEAD")) as r:
            assert r.status == 200 and r.headers["Docker-Content-Digest"] == f"sha256:{INDEX_SHA}" and r.read() == b""
            assert r.headers["Content-Length"] == str(len(INDEX))
        with urllib.request.urlopen(url) as r:
            assert r.read() == INDEX
    finally:
        server.shutdown()
