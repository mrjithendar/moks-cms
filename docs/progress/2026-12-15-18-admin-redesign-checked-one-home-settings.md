## Admin redesign clean-up: comments, title templates and the knowledge base checked to have one home (Phase 8, 2026-12-15)

- The Phase 1 plan listed comments settings, title templates and the knowledge base (retrieval) settings as
  duplicates. Checking each showed one editable place already: comments in Appearance → General, title templates in
  Appearance → SEO (Settings → Content shows both read only with "Edit in Appearance"), and the Hybrid RAG collection,
  reindexing and test search in Settings → AI & SEO → Hybrid RAG (the Article index page and the ML section only show
  its state; the connection is the MOKS RAG integration).
- Nothing to move. `tests/settings-one-home-checked.test.tsx` now fails if a second editable copy appears. The
  clean-up inventory drops the three from its list of duplicates left.
- No code, data or address change. Manual step after merge: none.
