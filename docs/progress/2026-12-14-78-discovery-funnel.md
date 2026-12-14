## Topic discovery funnel dashboard (D-304, KAN-12, 2026-12-14)

- seo-agent `app/flows/find_content_topics.py`: per-run funnel counts (`funnel_of`), sent to `/editorial/discovery/finish`.
- Web: `src/lib/editorial/discovery.ts` keeps `detail.funnel` on the run's sync job; new
  `src/lib/editorial/discovery-funnel-policy.ts` (pure rules) and `discovery-funnel.ts` (dashboard query); new page
  `src/app/admin/(growth)/calendar/discovery/page.tsx`; menu entries, a "funnel" link per run under Topics, user guide.
- Migration 0097 (index on `seo_topic_candidates.first_run_id`) + rollback.
- Tests: `tests/editorial-discovery-funnel.test.ts`, `tests/editorial-views.test.ts`,
  `seo-agent/tests/test_find_content_topics.py`.
- After release: runs from before it show totals only; the next discovery run fills the funnel. Competitor
  intelligence, reader questions and GA4 as a discovery source have no data source yet.
