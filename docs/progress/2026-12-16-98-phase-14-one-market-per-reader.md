## Phase 14 follow-up: every keyword-metric and rank reader reads one market only (2026-12-16)

D-364, no migration. From the Phase 15 review of Phases 08 to 14 (finding 3).

- `src/lib/seo-intel/keyword-metrics-sql.ts`: `marketSql`, `inMarketSql`; `keywordMetricsSql` drops the fallback to
  another market's row.
- `src/lib/seo-intel/dataforseo.ts` (`serpHistory`), `src/lib/seo-intel/performance/strategy.ts`,
  `src/lib/seo-intel/performance/freshness.ts`, `src/lib/editorial/research-briefs.ts`: rank reads filtered by market.
- `docs/seo/DATAFORSEO.md`: readers read one market, no fallback.
- Tests: `tests/seo-market-readers.test.ts` (new), `tests/editorial-research-drafting.test.ts`; fixtures in
  `tests/editorial-topic-flows.test.ts`, `tests/seo-mcp-keyword-views.test.ts` and
  `tests/seo-performance-intelligence.test.ts` store rows in the configured market.
- Rollback: revert the commit.
