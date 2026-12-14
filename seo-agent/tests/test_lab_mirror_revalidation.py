"""Mirror index pages revalidated with conditional GETs, not fetched whole on every install (KAN-94)."""

from __future__ import annotations

import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

from app.tool_mirrors import Fetched, Mirrors, _fetch

PAGE = b'<a href="https://files.pythonhosted.org/packages/ab/cd/' + b"e" * 60 + b'/pandas-2.0.0-cp312-none-any.whl">x</a>'
URL = "https://pypi.org/simple/pandas/"


class Site:
    """A fake PyPI: answers 304 when the request names the current ETag or Last-Modified."""

    def __init__(self, body: bytes = PAGE, etag: str = '"v1"', modified: str = "Mon, 14 Dec 2026 10:00:00 GMT"):
        self.body, self.etag, self.modified, self.down = body, etag, modified, False
        self.requests: list[dict[str, str]] = []

    def fetch(self, url: str, headers: dict[str, str] | None = None) -> Fetched:
        h = dict(headers or {})
        self.requests.append(h)
        if self.down:
            raise OSError("site down")
        validators = {k: v for k, v in (("ETag", self.etag), ("Last-Modified", self.modified)) if v}
        if (self.etag and h.get("If-None-Match") == self.etag) or (not self.etag and self.modified and h.get("If-Modified-Since") == self.modified):
            return 304, b"", validators
        return 200, self.body, validators


def _mirrors(tmp_path: Path, site: Site) -> Mirrors:
    (tmp_path / "sets").mkdir(parents=True, exist_ok=True)
    (tmp_path / "sets" / "data.txt").write_text("pandas==2.0.0 \\\n    --hash=sha256:" + "a" * 64 + "\n", encoding="utf-8")

    def no_get(url: str, headers: dict[str, str] | None = None) -> bytes:
        raise AssertionError("documents go through fetch")

    return Mirrors(tmp_path / "store", frozenset({"pypi", "npm"}), tmp_path / "sets", get=no_get, fetch=site.fetch)


def test_the_second_request_is_a_conditional_get_and_a_304_serves_the_kept_copy(tmp_path: Path) -> None:
    site = Site()
    m = _mirrors(tmp_path, site)
    first = m.serve("/pypi/simple/pandas/", "cache")
    assert first[0] == 200 and first[3] == {"X-Cache": "download", "X-Upstream": "200"}
    assert "If-None-Match" not in site.requests[0] and "If-Modified-Since" not in site.requests[0]
    second = m.serve("/pypi/simple/pandas/", "cache")
    assert site.requests[1]["If-None-Match"] == '"v1"' and site.requests[1]["If-Modified-Since"] == site.modified
    assert second == (200, first[1], "text/html", {"X-Cache": "revalidated", "X-Upstream": "304"})
    assert isinstance(second[1], bytes) and b'href="/pypi/files/packages/ab/cd/' in second[1]  # the kept copy is rewritten the same way


def test_last_modified_alone_is_enough_to_revalidate(tmp_path: Path) -> None:
    site = Site(etag="")
    m = _mirrors(tmp_path, site)
    m.serve("/pypi/simple/pandas/", "cache")
    assert m.serve("/pypi/simple/pandas/", "cache")[3]["X-Cache"] == "revalidated"
    assert "If-None-Match" not in site.requests[1] and site.requests[1]["If-Modified-Since"] == site.modified


def test_a_changed_page_replaces_the_kept_copy(tmp_path: Path) -> None:
    site = Site()
    m = _mirrors(tmp_path, site)
    m.serve("/pypi/simple/pandas/", "cache")
    site.body, site.etag = PAGE + b"<a>new</a>", '"v2"'
    changed = m.serve("/pypi/simple/pandas/", "cache")
    assert isinstance(changed[1], bytes) and changed[3]["X-Cache"] == "download" and changed[1].endswith(b"<a>new</a>")
    again = m.serve("/pypi/simple/pandas/", "cache")
    assert site.requests[2]["If-None-Match"] == '"v2"' and again[3]["X-Cache"] == "revalidated" and again[1] == changed[1]


def test_a_page_without_validators_is_fetched_whole_each_time(tmp_path: Path) -> None:
    site = Site(etag="", modified="")
    m = _mirrors(tmp_path, site)
    m.serve("/pypi/simple/pandas/", "cache")
    assert m.serve("/pypi/simple/pandas/", "cache")[3]["X-Cache"] == "download" and site.requests[1] == {}


def test_the_kept_copy_is_served_stale_when_the_site_is_down(tmp_path: Path) -> None:
    site = Site()
    m = _mirrors(tmp_path, site)
    body = m.serve("/pypi/simple/pandas/", "cache")[1]
    site.down = True
    assert m.serve("/pypi/simple/pandas/", "cache") == (200, body, "text/html", {"X-Cache": "stale"})


def test_a_copy_kept_before_revalidation_is_still_the_stale_backup(tmp_path: Path) -> None:
    site = Site()
    site.down = True
    m = _mirrors(tmp_path, site)
    legacy = tmp_path / "store" / "mirrors" / "pypi" / "simple" / "pandas.html"
    legacy.parent.mkdir(parents=True)
    legacy.write_bytes(b"old rewritten page")
    assert m.serve("/pypi/simple/pandas/", "cache") == (200, b"old rewritten page", "text/html", {"X-Cache": "stale"})


def test_a_304_to_an_unconditional_request_is_a_failure(tmp_path: Path) -> None:
    m = _mirrors(tmp_path, Site())
    m.fetch = lambda url, headers=None: (304, b"", {})
    assert m.serve("/pypi/simple/pandas/", "cache")[0] == 502


def test_npm_documents_are_rewritten_for_the_asking_host_from_one_kept_copy(tmp_path: Path) -> None:
    doc = b'{"dist": {"tarball": "https://registry.npmjs.org/left-pad/-/left-pad-1.3.0.tgz"}}'
    site = Site(body=doc)
    m = _mirrors(tmp_path, site)
    m.serve("/npm/left-pad", "a:8080")
    other = m.serve("/npm/left-pad", "b:8080")
    assert isinstance(other[1], bytes) and other[3]["X-Cache"] == "revalidated" and b"http://b:8080/npm/left-pad/-/left-pad-1.3.0.tgz" in other[1]


@pytest.fixture
def http_site() -> Iterator[tuple[str, list[dict[str, str]]]]:
    seen: list[dict[str, str]] = []

    class H(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: object) -> None:
            pass

        def do_GET(self) -> None:
            seen.append(dict(self.headers))
            if self.headers.get("If-None-Match") == '"v1"':
                self.send_response(304)
                self.send_header("ETag", '"v1"')
                self.end_headers()
                return
            self.send_response(200)
            self.send_header("ETag", '"v1"')
            self.send_header("Last-Modified", "Mon, 14 Dec 2026 10:00:00 GMT")
            self.send_header("Content-Length", "4")
            self.end_headers()
            self.wfile.write(b"page")

    server = ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_address[1]}/", seen
    server.shutdown()


def test_fetch_turns_urllibs_304_error_into_a_304_answer(http_site: tuple[str, list[dict[str, str]]]) -> None:
    url, seen = http_site
    assert _fetch(url) == (200, b"page", {"ETag": '"v1"', "Last-Modified": "Mon, 14 Dec 2026 10:00:00 GMT"})
    assert _fetch(url, {"If-None-Match": '"v1"'}) == (304, b"", {"ETag": '"v1"'})
    assert seen[1]["If-None-Match"] == '"v1"'
