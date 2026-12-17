## Measured AI search visibility and reviewed GEO / AEO suggestions (D-428, KAN-223, Phase 44, 2026-12-17)

- New tables `seo_ai_query_set`, `seo_ai_query_set_item`, `seo_ai_budget_approval`, `seo_ai_collection_run` and
  `seo_ai_observation` (migration 0137, rollback `src/db/rollback/0137_seo_ai_geo.down.sql`, which keeps the dated
  observations), Drizzle definitions at the end of `src/db/schema.ts`.
- `src/lib/seo-intel/ai-geo/`: `classify.ts` (pure: linked citation, unlinked mention, absent, unavailable; canonical
  cited URLs through redirects with duplicates collapsed; invented citations rejected; ambiguous names need a context
  term; manual observation checks), `visibility.ts` (pure: rates over answered observations with numerator,
  denominator, samples and dates; outages apart; coverage), `recommend.ts` (pure: concise answer, question heading,
  original findings, provenance, structured data; ranking-promise guard), `store.ts` (versioned query sets with
  review and restore, budget estimate / request / approve / reject / revoke, observations, suggestions to the review
  queue), `settings.ts` (ambiguous names, window, minimum samples, cap, pause).
- `ai-visibility.ts`: the job asks only the active reviewed query set, within an approved budget, and records a run
  (planned, collected, unavailable, spend, what was not collected and why) and one observation per answer;
  `SEO_AI_VISIBILITY_DISABLED_PROVIDERS` switches collection off per assistant.
- Admin API `GET/POST /api/admin/seo/ai-visibility/geo` (admin only, audited as `seo.ai_visibility.*`). AI visibility
  page: expandable "Measured visibility" section. Recommendations: category "AI answer clarity" (never drafted).
  MCP `ai-visibility` view adds `measured`.
- Tests: `tests/seo-ai-geo.test.ts`; `tests/seo-ai-visibility.test.ts` approves a set and budget before its job tests.
- Needs a person: approve a query set version and a budget on the AI visibility page; until then the weekly job asks
  nothing (`skipped`, `no_query_set` / `budget_approval_required`). Off switches: `SEO_AI_VISIBILITY_DISABLED_PROVIDERS`,
  `SEO_AI_GEO_RECOMMENDATIONS_PAUSED` or Pause suggestions.
