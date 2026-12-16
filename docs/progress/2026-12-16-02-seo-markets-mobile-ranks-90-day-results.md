## Keyword metrics per market, mobile ranks, 90-day results with cost and suggested actions (D-351, Phase 14, 2026-12-16)

- Migration `0101_seo_markets_outcomes.sql` (+ manual rollback): keyword metrics keyed per market, a device on rank
  rows, the 90-day outcome window. Test `tests/migration-0101.test.ts` (apply twice, two markets and two devices
  coexist, rollback keeps the configured market and desktop, forward again).
- `src/lib/seo-intel/keyword-metrics-sql.ts` and its readers; `dataforseo.ts` upserts and stale checks per market,
  `rankTracking.mobile` (off by default), `serpHistory` by device and market.
- `src/lib/editorial/feedback.ts`: `d90`, `rankingKeywords`, `ArticleCost`, `articleOverlaps`, `actions` in the Results
  view; `src/lib/editorial/outcome-actions.ts`; Results panel and CSV export show them.
- Tests: `tests/seo-dataforseo.test.ts` (per-market metrics, mobile ranks; DataForSEO faked, no paid call),
  `tests/editorial-feedback.test.ts` (90-day window, ranking queries, cost, consolidate, pure action rules, CSV).
- No production change. Rollback: revert, then run the rollback SQL if the migration was applied.
