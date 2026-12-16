## D-364 Every keyword-metric and rank reader reads one market only (Phase 14 follow-up, 2026-12-16)

- **Why.** The Phase 15 review of Phases 08 to 14 found that some reports could still mix countries: keyword figures
  fell back to another market's row when the configured market had none, and three rank readers ignored the market.
- **Root cause.** D-351 (migration 0102) keyed keyword metrics and ranks by market, but `keywordMetricsSql()` kept a
  fallback ("the configured market's row, else the newest of any other") so that a market change would not empty the
  reports, and the rank reads in `strategy.ts` (live rank for the strategist's query facts), `research-briefs.ts`
  (the stored results page given to research) and `freshness.ts` (latest keyword and rank data) predate markets.
  `serpHistory` filtered only when a caller passed a market, so the MCP's tracked-keyword view read every market.
- **What changed.**
  1. `src/lib/seo-intel/keyword-metrics-sql.ts`: `marketSql()` (the given market, else the one saved in the SEO
     settings) and `inMarketSql(alias, market?)`, a condition on `location_code` and `language_code` that refuses
     anything but a plain table alias. `keywordMetricsSql()` now keeps only that market's rows, with no fallback.
  2. Rank readers filter by market: `serpHistory` (the configured market unless one is given), the strategist's live
     rank, the research brief's stored results page, and data freshness. Strategy and freshness use the market of the
     settings object they are given.
  3. Keyword-metric readers already go through `keywordMetricsSql()`, so keyword table, content gaps, strategy, topic
     validation, metrics and the MCP views all follow.
- **Effect.** A keyword bought or ranked only for another market shows no figures (the reports say the data is
  missing) until the DataForSEO jobs buy it for the configured market. No data is deleted or rewritten; switching the
  market back shows the old market's rows again.
- **No migration.** Rollback: revert the commit.
- **Tests.** `tests/seo-market-readers.test.ts` (configured market only, no fallback, a given market, language
  matched, alias refused, `serpHistory` default and given market, freshness per market; four of them fail on the old
  code); `tests/editorial-research-drafting.test.ts` (another market's figures and ranks are not used in a brief);
  fixtures in three suites now store rows in the configured market, as the jobs do.
