## Ranking changes, content decay and overlapping search intent (D-427, KAN-222, Phase 43, 2026-12-17)

- New tables `seo_attention_scan` and `seo_attention_issue` (migration 0136, rollback
  `src/db/rollback/0136_seo_attention.down.sql`), Drizzle definitions at the end of `src/db/schema.ts`.
- `src/lib/seo-intel/attention/`: `detect.ts` (pure: canonical pages through redirects, comparable windows, ingestion
  gaps, sparse data, seasonality, sustained loss, volatility, competing pages, possible-correlation notes, ranking),
  `store.ts` (loads stored Search Console, GA4 and DataForSEO rows, one suggestion and one issue per problem, Calendar
  item reuse, before and after windows of an accepted refresh), `settings.ts` (pause and thresholds),
  `algorithm-changes.json` (reviewed list, empty by default).
- The recommendations job runs the scan and leaves out the 28-day decay rule's candidate for pages the scan judged;
  paused, the rule works as before. The outcomes job records the after window.
- Admin API `GET/PATCH /api/admin/seo/attention`, `POST /api/admin/seo/attention/scan` (admin only, audited).
  Recommendations page: expandable "Pages that need attention" section (Scan now, Pause, Thresholds, Reset).
- Tests: `tests/seo-attention.test.ts`.
- Off switch: `SEO_ATTENTION_PAUSED` or Pause in the section. No provider is called; the algorithm-update list needs
  reviewed entries before any note appears (D-427 "Not wired").
