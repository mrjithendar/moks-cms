## D-351 SEO markets, mobile ranks, 90-day outcomes with cost, and suggested editorial actions (Phase 14, 2026-12-16)

- **Why.** The owner's Phase 14 asked that the same keyword keep independent metrics per market and language, that
  ranks be tracked on mobile and desktop, that published content be measured after 7, 28 and 90 days (impressions,
  clicks, CTR, position, ranking keywords, sessions, engagement, conversions and generation and refresh cost), and that
  every recommendation be tied to an editorial action, without learning from noise and without fabricating data or
  enabling paid integrations.
- **Already in place (not new here).** DataForSEO keyword, rank and backlink jobs with a metered budget (D-173, D-340);
  Search Console and GA4 sync; the Results panel of the Calendar with 7, 28 and 29–56 day windows (D-156, D-216); the
  topic model, activated only when it beats the fixed weights and the owner switches it on (human approval); the
  recommendation rules (low CTR, striking distance, content decay, content gap, internal links, cannibalization);
  keyword cannibalization and content gap views; search intent from DataForSEO; AI visibility checks; backlink diffs.
- **Root causes found.**
  1. `seo_keyword_metrics` was keyed by query alone, so buying a keyword for a second market overwrote the first
     market's numbers (the upsert also overwrote `location_code` and `language_code`).
  2. `seo_serp_ranks` had no device and its unique key ignored the language: a mobile check could only replace the
     desktop one.
  3. Outcomes stopped at day 56 and carried neither the number of ranking queries nor what the article cost.
  4. Results showed numbers but no action an editor could take.
- **What changed.**
  1. *Migration 0102* (rollback `src/db/rollback/0102_seo_markets_outcomes.down.sql`): primary key
     (query, location_code, language_code); `seo_serp_ranks.device` ('desktop' default, check desktop/mobile) and the
     unique key (query, checked_on, location_code, language_code, device); `seo_topic_outcomes.d90`. No row is
     rewritten. The rollback keeps, per query, the configured market's newest metrics and the desktop ranks.
  2. *Market-aware readers*: `keywordMetricsSql()` gives one row per query (the configured market's when present),
     used by Keywords, performance metrics and strategy, research briefs, topic flows and the agent callbacks. Stale
     detection is per market, so a market change buys only what that market lacks.
  3. *Mobile ranks*: `rankTracking.mobile`, **off by default** (no new spend until the owner ticks it; it doubles the
     rank job's billed requests). Tracked keywords shows both positions when mobile data exists.
  4. *90-day window, ranking queries, cost*: `d90` (days 1–90) measured like the others; each window records the
     distinct Search Console queries the article showed for; `ArticleCost` sums LiteLLM-reported `cost_usd` on flow
     runs linked to the item or post (before publication = generation, after = refresh). Unlinked site-wide runs are
     not counted, so the cost is a floor, never an estimate. Shown in Results, the CSV export and the metrics.
  5. *Suggested editorial action* (`src/lib/editorial/outcome-actions.ts`, pure): consolidate (3+ shared Search
     Console queries with another article, 90 days, 5+ impressions each), refresh (days 29–56 kept ≤ 70% of the first
     28 days' clicks, on 20+ clicks; not news), review intent (page one with under half the expected CTR on 200+
     impressions, or under 50 impressions in 28 days), improve article (position 8–20 on 100+ impressions), add
     internal links (beyond 20 on 100+ impressions). Below those samples nothing is suggested. A suggestion only links
     to the existing page where the editor acts; it changes nothing and does not feed the topic model.
- **Not done here (outstanding).** Competitor keyword gap and competitor backlinks need a competitor data source
  (DataForSEO Labs competitor endpoints or the Backlinks API, both billed): owner's decision with cost. SERP feature
  monitoring beyond AI Overview, topic cluster coverage and AI citations per article in Results reuse stored data and
  are the next step. Additional markets beyond the configured one would buy keywords again: owner's decision.
- **Rolling deploy.** A keyword or rank job started by a pod still on the old code while the new one migrates fails
  on its ON CONFLICT clause and runs again at its next slot; nothing is lost.
