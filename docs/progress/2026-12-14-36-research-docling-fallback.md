## Research mode reads PDFs through Docling (D-265, 2026-12-14)

- KAN-109: research `fetch_page` sends PDFs, Office files and empty pages to moks-rag's Docling and returns the
  markdown, marked "converted by Docling". It uses the existing allowlist, size caps and fetch timeout.
- `SEO_RESEARCH_DOCLING_URL` is set in jithendar.com, with egress to Docling. moks-rag admits seo-agent's
  ServiceAccount. `SEO_RESEARCH_DOCLING_TIMEOUT_SECONDS` stays unset for the owner.
