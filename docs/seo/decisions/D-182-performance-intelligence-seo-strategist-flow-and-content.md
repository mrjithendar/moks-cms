## D-182 Performance intelligence: seo_strategist_flow and content_performance_audit_flow, recommendation-only (Phase 9, 2026-12-06)

- **Why.** The owner's Phase 9 brief: an SEO strategy workflow and a content performance audit workflow on the
  Phase 3 agents (D-175) and the existing SEO integrations, recommendation-only, with actual metrics kept apart from
  estimates and missing data. Details: [PERFORMANCE_INTELLIGENCE.md](../PERFORMANCE_INTELLIGENCE.md).
- **Task variants, not new agents.** #334's SEO Strategist and Content Performance Analyst are per-article, draft-time
  agents on `cms-fast`. The brief asks for site-wide strategy on `cms-primary`, and for classification on `cms-fast`
  with deeper analysis on `cms-primary`. A variant (`dataclasses.replace` of the catalogue spec) changes only the task,
  schemas, tools and tier, and keeps the agent's key. Its skills, `SEO_CREW_MODELS` entry, timeouts and metrics stay
  the agent's. `run_agent` now also accepts an `AgentSpec` and refuses one whose ref is not in the catalogue.
- **A basis on every number.** Each number is marked `actual`, `estimate` or `missing`, in the agent's input, the
  stored report and the recommendation evidence (`seo_recommendation_evidence.basis`). Missing is null, never 0.
  Previous values are missing when the source did not cover the previous period. An article published part-way
  through the previous window says so. A DataForSEO live rank is actual; volume, difficulty, CPC, intent and clusters
  are estimates.
- **No new thresholds** (no preset values). Signals reuse the SEO settings thresholds, scaled by window length / 28.
  Freshness reports age, coverage and the last sync without a "stale" cut-off. `deep_max`, the number of in-depth
  analyses per run, is a flow input: empty means every flagged article.
- **Checks in code, after the model.** A label must agree with the numbers. A finding, change or strategy item may only
  use numbers from its own input or cited facts, through the report crew's `check_numbers`. Dates are matched whole:
  as numbers, a period's month and day let "12" through, which a test caught. A strategy item must cite a fact and
  target a published path. What is left out is stored in the report's `check` with the reason.
- **Approval before any change.** Crew recommendations go into the existing Recommendations list
  (`origin = 'crew'`). They are filed under existing categories, so an approved one can become the usual draft. They
  are pending, and a pending crew recommendation feeds no automatic draft. The gate is
  `origin <> 'crew' or review_status = 'approved'` in `eligibleRecommendations`, `weeklyDrafts`, `weeklyCandidates`
  and `proposeOptimizations`. Without it, a pending crew recommendation in an auto-eligible category such as
  `low_ctr` would have reached the weekly drafts. Link suggestions are never written: `auto_links_flow` publishes them
  on its own.
- **Separate supporting jobs stay separate.** Keyword refresh, rank tracking and backlink monitoring keep their own
  flows and schedules; these flows only read their tables.
- **Reports in the web app's tables** (migration 0079): `seo_performance_reports`, `seo_performance_articles`. A
  retried store for the same run replaces its report. The read functions are ready for the Phase 10 admin page; this
  phase adds no page.
- **Not now.** A reports page (Phase 10); automatic application of any recommendation (never: a person approves, and
  the draft is reviewed again before publishing).
