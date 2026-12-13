"""The tool cache's second copy in R2 and its manifest for site backups (D-236, KAN-107)."""

from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

from app.tool_cache import ToolCache
from app.tool_cache_r2 import MANIFEST_KEY, R2Copy, from_env, sha_key
from tests.test_lab_tool_cache import ALT, FAKE, SHA, _cat, _downloads


@pytest.fixture
def s3():
    objects: dict[str, bytes] = {}
    auth: list[str] = []
    down = {"on": False}

    class H(BaseHTTPRequestHandler):
        def log_message(self, *a: object) -> None:
            return

        def _key(self) -> str:
            assert self.path.startswith("/media/"), self.path
            return self.path[len("/media/"):]

        def _reply(self, code: int, body: bytes = b"") -> None:
            self.send_response(code)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        def do_GET(self) -> None:
            auth.append(self.headers.get("Authorization", ""))
            if down["on"]:
                return self._reply(500)
            k = self._key()
            self._reply(200, objects[k]) if k in objects else self._reply(404)

        def do_HEAD(self) -> None:
            auth.append(self.headers.get("Authorization", ""))
            self._reply(200 if self._key() in objects else 404)

        def do_PUT(self) -> None:
            auth.append(self.headers.get("Authorization", ""))
            objects[self._key()] = self.rfile.read(int(self.headers["Content-Length"]))
            self._reply(200)

    server = ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    r2 = R2Copy(f"http://127.0.0.1:{server.server_address[1]}", "media", "AKID", "secret")
    yield r2, objects, auth, down
    server.shutdown()


def test_a_download_is_copied_to_r2_once_and_the_manifest_lists_it(tmp_path: Path, s3) -> None:
    r2, objects, auth, _ = s3
    cache = ToolCache(_cat(tmp_path), tmp_path / "store", download=_downloads([]), r2=r2)
    cache.prefetch()
    assert objects[sha_key(SHA)] == FAKE and len([k for k in objects if "/sha256/" in k]) == 2
    assert auth and all(a.startswith("AWS4-HMAC-SHA256 Credential=AKID/") and "host;x-amz-content-sha256;x-amz-date, Signature=" in a for a in auth if a)
    manifest = json.loads(objects[MANIFEST_KEY])
    assert {f["tool"] for f in manifest["files"]} == {"faketool", "alttool"}
    assert all(f["in_r2"] and f["on_volume"] and f["r2_key"].startswith("lab-tool-cache/sha256/") for f in manifest["files"])
    puts = len(auth)
    cache.prefetch()  # already in R2: nothing written again but the manifest
    assert len([k for k in objects if "/sha256/" in k]) == 2 and len(auth) == puts + 1


def test_with_an_empty_volume_and_upstream_down_the_cache_refills_from_r2(tmp_path: Path, s3) -> None:
    r2, objects, _, _ = s3
    objects[sha_key(SHA)] = FAKE
    calls: list[str] = []
    cache = ToolCache(_cat(tmp_path), tmp_path / "store", download=_downloads(calls, fail={"example.test"}), r2=r2)
    tool = cache.lookup("faketool", "1.0.0", "amd64")
    assert cache.get(tool, "amd64") == (FAKE, "r2")  # type: ignore[arg-type]
    assert cache.get(tool, "amd64") == (FAKE, "cache")  # type: ignore[arg-type]  # kept on the volume
    assert calls == []


def test_a_damaged_r2_copy_or_r2_down_falls_back_to_the_original_site(tmp_path: Path, s3) -> None:
    r2, objects, _, down = s3
    objects[sha_key(SHA)] = b"tampered"
    cache = ToolCache(_cat(tmp_path), tmp_path / "store", download=_downloads([]), r2=r2)
    assert cache.get(cache.lookup("faketool", "1.0.0", "amd64"), "amd64") == (FAKE, "download")  # type: ignore[arg-type]
    down["on"] = True
    cache2 = ToolCache(_cat(tmp_path), tmp_path / "store2", download=_downloads([]), r2=r2)
    assert cache2.get(cache2.lookup("alttool", "2.0.0", "arm64"), "arm64") == (ALT, "download")  # type: ignore[arg-type]


def test_without_r2_settings_there_is_no_second_copy(tmp_path: Path) -> None:
    assert from_env({}) is None
    assert from_env({"LAB_TOOL_CACHE_R2_BUCKET": "b", "LAB_TOOL_CACHE_R2_ACCESS_KEY_ID": "k"}) is None
    r2 = from_env({"LAB_TOOL_CACHE_R2_BUCKET": "b", "LAB_TOOL_CACHE_R2_ACCESS_KEY_ID": "k", "LAB_TOOL_CACHE_R2_SECRET_ACCESS_KEY": "s", "R2_ACCOUNT_ID": "acc"})
    assert r2 is not None and r2.endpoint == "https://acc.r2.cloudflarestorage.com"
    cache = ToolCache(_cat(tmp_path), tmp_path / "store", download=_downloads([]))
    assert cache.write_manifest() is False and cache.get(cache.lookup("faketool", "1.0.0", "amd64"), "amd64")[1] == "download"  # type: ignore[arg-type]
