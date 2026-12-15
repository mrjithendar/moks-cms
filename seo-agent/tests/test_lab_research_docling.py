"""Research mode's fetch_page reads PDFs, Office files and empty pages through Docling (KAN-109)."""

from __future__ import annotations

import base64
import json
from typing import Any

import httpx
import pytest

from app.config import load_settings
from app.docling import DoclingClient, DoclingError
from app.tools import DOCS_TEXT_CHARS, ToolContext

PDF = b"%PDF-1.7\n\xe2\xe3\xcf\xd3 binary"
URL = "https://www.rfc-editor.org/rfc/rfc9457.pdf"


class _Web:
    """The web app's /fetch-docs: a PDF comes back whole when research asks for documents."""

    def __init__(self, answers: dict[str, dict[str, Any]]) -> None:
        self.answers, self.calls = answers, []

    async def fetch_docs(self, url: str, run_id: str | None = None, *, documents: bool = False) -> dict[str, Any]:
        self.calls.append((url, documents))
        return self.answers[url]


class _Docling:
    def __init__(self, md: str = "# Problem Details\n\nText.", fail: bool = False) -> None:
        self.md, self.fail, self.calls = md, fail, []

    async def to_markdown(self, content: bytes, filename: str) -> str:
        self.calls.append((content, filename))
        if self.fail:
            raise DoclingError("Docling did not answer in 60 s")
        return self.md


def _pdf_answer() -> dict[str, Any]:
    return {"status": 200, "finalUrl": URL, "title": "", "document": {"contentType": "application/pdf", "filename": "rfc9457.pdf", "bytes": len(PDF), "base64": base64.b64encode(PDF).decode()}}


def _block(out: str) -> dict[str, Any]:
    return json.loads(out.split("\n", 1)[1].rsplit("\n", 1)[0])


def test_the_setting_is_off_when_empty_and_the_timeout_is_the_owners() -> None:
    off = load_settings({})
    assert (off.research_docling_url, off.research_docling_timeout_s) == ("", 0)
    on = load_settings({"SEO_RESEARCH_DOCLING_URL": "http://docling-serve.rag.svc.cluster.local:5001/", "SEO_RESEARCH_DOCLING_TIMEOUT_SECONDS": "120"})
    assert (on.research_docling_url, on.research_docling_timeout_s) == ("http://docling-serve.rag.svc.cluster.local:5001", 120)


async def test_a_pdf_is_converted_by_docling_and_marked_so() -> None:
    read: dict[str, str] = {}
    docling = _Docling()
    ctx = ToolContext(_Web({URL: _pdf_answer()}), None, ("rfc-editor.org",), lambda u, t: read.__setitem__(u, t), run_id="r", docling=docling)
    out = _block(await ctx.fetch_allowlisted_docs(URL))
    assert out == {"url": URL, "title": "rfc9457.pdf", "converted_by": "Docling", "text": "# Problem Details\n\nText."}
    assert docling.calls == [(PDF, "rfc9457.pdf")] and ctx.web.calls == [(URL, True)]
    assert read == {URL: "rfc9457.pdf (converted by Docling)"}  # counts as read, and says how


async def test_converted_text_keeps_the_page_length_cap() -> None:
    ctx = ToolContext(_Web({URL: _pdf_answer()}), None, ("rfc-editor.org",), docling=_Docling("x" * (DOCS_TEXT_CHARS + 50)))
    text = _block(await ctx.fetch_allowlisted_docs(URL))["text"]
    assert text.startswith("x" * DOCS_TEXT_CHARS) and text.endswith(f"[Cut at {DOCS_TEXT_CHARS:,} of {DOCS_TEXT_CHARS + 50:,} characters.]")


async def test_a_docling_failure_is_a_failed_fetch_that_says_why() -> None:
    ctx = ToolContext(_Web({URL: _pdf_answer()}), None, ("rfc-editor.org",), docling=_Docling(fail=True))
    out = await ctx.fetch_allowlisted_docs(URL)
    assert out.startswith('<data name="fetch_failed">') and "application/pdf: Docling did not answer in 60 s" in out
    assert ctx.failed_docs == [URL]


async def test_an_empty_page_is_read_again_by_docling_and_a_good_page_is_not() -> None:
    empty, good = "https://kubernetes.io/app", "https://kubernetes.io/docs/"
    web = _Web({empty: {"status": 200, "finalUrl": empty, "title": "App", "body": "<html><body><div id=root></div><script>x()</script></body></html>"}, good: {"status": 200, "finalUrl": good, "title": "Docs", "body": "<main><p>Pods run containers.</p></main>"}})
    docling = _Docling("Rendered by Docling.")
    ctx = ToolContext(web, None, ("kubernetes.io",), docling=docling)
    assert _block(await ctx.fetch_allowlisted_docs(empty))["converted_by"] == "Docling"
    assert docling.calls[0][1] == "page.html"
    assert '"converted_by"' not in await ctx.fetch_allowlisted_docs(good) and len(docling.calls) == 1
    # Docling has nothing better: the plain answer, as before
    ctx2 = ToolContext(web, None, ("kubernetes.io",), docling=_Docling(fail=True))
    assert '"converted_by"' not in await ctx2.fetch_allowlisted_docs(empty)


async def test_without_docling_nothing_changes() -> None:
    web = _Web({URL: {"status": 415, "finalUrl": URL, "error": "Unsupported content type application/pdf."}})
    ctx = ToolContext(web, None, ("rfc-editor.org",))
    assert "Unsupported content type" in await ctx.fetch_allowlisted_docs(URL) and web.calls == [(URL, False)]


async def test_the_client_posts_the_file_and_returns_markdown() -> None:
    seen: list[dict[str, Any]] = []

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append({"path": req.url.path, **json.loads(req.content)})
        if len(seen) == 1:
            return httpx.Response(200, json={"status": "success", "document": {"filename": "a.pdf", "md_content": "# A\n"}, "errors": [], "processing_time": 1.0})
        if len(seen) == 2:
            return httpx.Response(200, json={"status": "failure", "document": {"filename": "a.pdf", "md_content": ""}, "errors": [{"error_message": "bad pdf"}], "processing_time": 1.0})
        return httpx.Response(503, text="upstream connect error")

    c = DoclingClient("http://docling:5001/", 60, transport=httpx.MockTransport(handler))
    assert await c.to_markdown(PDF, "a.pdf") == "# A"
    assert seen[0]["path"] == "/v1/convert/source" and seen[0]["options"] == {"to_formats": ["md"]}
    assert seen[0]["sources"] == [{"kind": "file", "base64_string": base64.b64encode(PDF).decode(), "filename": "a.pdf"}]
    with pytest.raises(DoclingError, match=r"converted nothing.*bad pdf"):
        await c.to_markdown(PDF, "a.pdf")
    with pytest.raises(DoclingError, match=r"answered 503"):
        await c.to_markdown(PDF, "a.pdf")
    await c.close()


async def test_a_404_suggests_the_site_root_and_docs_index() -> None:
    """KAN-142: a page that is not there points at https://<host>/ and https://<host>/docs/."""
    url = "https://kwok.sigs.k8s.io/docs/user/kwokctl-platform-specific-binaries/"
    ctx = ToolContext(_Web({url: {"status": 404, "error": "HTTP 404"}}), None, ("kwok.sigs.k8s.io",))
    block = _block(await ctx.fetch_allowlisted_docs(url))
    assert block["note"] == "not found: try https://kwok.sigs.k8s.io/ or https://kwok.sigs.k8s.io/docs/ and follow its links to the page"
    other = "https://kwok.sigs.k8s.io/x"
    ctx = ToolContext(_Web({other: {"status": 403, "error": "HTTP 403"}}), None, ("kwok.sigs.k8s.io",))
    assert "note" not in _block(await ctx.fetch_allowlisted_docs(other))
