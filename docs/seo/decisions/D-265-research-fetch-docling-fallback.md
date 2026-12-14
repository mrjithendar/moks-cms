## D-265 Research mode: `fetch_page` reads PDFs, Office files and empty pages through Docling (KAN-109, 2026-12-14)

- **Why.** Research mode's `fetch_page` (D-232) refused anything that was not HTML or plain text ("Unsupported content
  type application/pdf"), so the lab's Claude CLI could not read an RFC, a vendor whitepaper or a Word spec. moks-rag
  already runs docling-serve 1.39 in namespace `rag`.
- **Change.**
  - `SEO_RESEARCH_DOCLING_URL` (empty = off) turns it on. Only research mode's tools get a Docling client; the
    Editorial Researcher's `fetch_allowlisted_docs` is unchanged.
  - The web app still does the fetch: allowlist, private-address guard, 15 s and 1.5 MB caps. With `documents: true`
    (sent only by research mode), `/fetch-docs` returns a PDF, Word, Excel or PowerPoint file (or `octet-stream`)
    whole, base64. A document over 1.5 MB is refused, not cut. Docling never fetches a URL itself.
  - seo-agent posts the file to Docling's `POST /v1/convert/source` and returns the markdown, capped at the same
    12,000 characters as a page. The block says `"converted_by": "Docling"`, and the source counts as read with
    "(converted by Docling)" after its title.
  - A page whose text comes back empty or unreadable (NUL or replacement characters) goes to Docling as HTML. If
    Docling returns nothing better, the plain answer stands.
  - A Docling failure is a `fetch_failed` that says why, not kept for the run.
- **Timeout.** The web app client's timeout (`WEBAPP_TIMEOUT_S`, 60 s), as for the fetch itself.
  `SEO_RESEARCH_DOCLING_TIMEOUT_SECONDS` is the owner's and is left unset. Docling on CPU took about 32 s for a 214 KB,
  about 20-page RFC. A larger PDF under the 1.5 MB cap can take longer than 60 s.
- **Access.** jithendar.com: egress from `app=seo-agent` to `rag/docling-serve:5001`. moks-rag: the
  `docling-serve-ingress` AuthorizationPolicy admits `jithendar/seo-agent-manager` for `POST /v1/convert/source`
  only. The lab pod has no route to Docling.
- **Tests.** `seo-agent/tests/test_lab_research_docling.py`; `tests/seo-v4-agent.test.ts` (the `documents` flag).
