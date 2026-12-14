"""Docling for the lab's research mode (KAN-109): moks-rag's docling-serve turns a PDF, an Office file or a page whose
text came back empty into markdown, for fetch_page.

    research fetch_page ── /fetch-docs (web app: allowlist, SSRF guard, size cap) ──▶ the document's bytes
                       ── POST <SEO_RESEARCH_DOCLING_URL>/v1/convert/source (file, base64) ──▶ markdown

Docling never fetches anything itself: the web app's guarded fetch gets the bytes, so the allowlist, the private-address
guard and the 1.5 MB cap stay where they are. Only this agent calls Docling (its NetworkPolicy and Docling's
AuthorizationPolicy); the lab pod does not.
"""

from __future__ import annotations

import base64
from typing import Any

import httpx


class DoclingError(Exception):
    pass


class DoclingClient:
    def __init__(self, base_url: str, timeout_s: float, transport: httpx.AsyncBaseTransport | None = None):
        self.client = httpx.AsyncClient(base_url=base_url.rstrip("/"), timeout=timeout_s, transport=transport, follow_redirects=False)

    async def close(self) -> None:
        await self.client.aclose()

    async def to_markdown(self, content: bytes, filename: str) -> str:
        """The document as markdown. Raises DoclingError when Docling is unreachable, refuses or converts nothing."""
        body = {"sources": [{"kind": "file", "base64_string": base64.b64encode(content).decode("ascii"), "filename": filename}], "options": {"to_formats": ["md"]}}
        try:
            r = await self.client.post("/v1/convert/source", json=body)
        except httpx.TimeoutException as e:
            raise DoclingError(f"Docling did not answer in {self.client.timeout.read:.0f} s") from e
        except httpx.HTTPError as e:
            raise DoclingError(f"Docling is unreachable ({type(e).__name__})") from e
        if r.status_code >= 400:
            raise DoclingError(f"Docling answered {r.status_code}: {r.text[:200]}")
        try:
            data: dict[str, Any] = r.json()
        except ValueError as e:
            raise DoclingError("Docling's answer was not JSON") from e
        md = str(((data.get("document") or {}).get("md_content")) or "").strip()
        if data.get("status") not in ("success", "partial_success") or not md:
            errors = "; ".join(str(e.get("error_message") or e) for e in (data.get("errors") or [])[:3] if isinstance(e, dict))
            raise DoclingError(f"Docling converted nothing (status {data.get('status')}{': ' + errors[:200] if errors else ''})")
        return md
