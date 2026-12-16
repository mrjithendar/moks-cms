## The news crew's leftovers removed (2026-12-16)

D-367. No migration. Phase 01 gap analysis row 27 (G-DUP-9, the test-only part), after D-365.

- Web app: removed `queryTopics`/`listTopics` from `topic-lifecycle.ts` (tests read `readTopics`); the news review
  page's cover Regenerate and template switch and `regenerateImage` (picking a stored cover stays); the Quality gates
  card and the content flow editor's Quality section. Stored quality values still parse and are saved back unchanged.
- seo-agent: removed the unused quality-gate reader (`desk._quality`, `effective_quality`, `NewsSettings.quality`) and
  the paragraph cutoff from the calibration table. A stored job with `quality` still validates.
- Kept: news metric counters, `news_articles.quality` history.
- Tests: crew-jobs-admin, editorial topic lifecycle, calendar topics, calendar gaps, trash, source labels; seo-agent
  content jobs and embeddings model.
- Rollback: revert.
