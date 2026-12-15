## D-328 A 404 fetch points the researcher at the site's root and docs index (KAN-142, 2026-12-15)

- **Why.** On KWOK (2026-12-14) the researcher fetched several 404 doc pages
  (kwok.sigs.k8s.io/docs/user/kwokctl-platform-specific-...) before it found the right one.
- **What.** A `fetch_failed` answer with status 404 carries `note: "not found: try https://<host>/ or
  https://<host>/docs/ and follow its links to the page"` (`_not_found_note`, seo-agent `app/tools/__init__.py`); the
  editorial researcher and lab research mode's `fetch_page` both use it. Other failures are unchanged.
- **Not built.** A second `official_site` search with the topic's context word when Google and Bing disagree: it needs
  the topic passed to the web app's official-site callback and one more paid SERP pair per call, so not a small change.
