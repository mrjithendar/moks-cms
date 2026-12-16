## Phase 14: SERP features beyond the AI Overview, each with an editorial action (2026-12-16)

D-358, migration 0106 (rollback `src/db/rollback/0106_serp_owned_features.down.sql`).

- `src/lib/seo-intel/serp-features.ts` (new): feature names, which features link to the site, and the action for each
  feature another site holds (improve the article, or review the search intent).
- `src/lib/seo-intel/dataforseo.ts`: the weekly rank check also stores `owned_features`; `serpHistory` returns the
  latest check's features and owned features. No new DataForSEO request.
- `src/app/admin/(growth)/keywords/tracked/page.tsx`: feature badges and suggested actions per tracked keyword.
- `src/lib/editorial/research-briefs.ts`, `seo-agent/app/flows/content_research.py`: briefs and the drafting agent's
  search context list the features.
- Tests: `tests/seo-dataforseo.test.ts` (owned features, actions, stored and read back), `tests/migration-0106.test.ts`,
  `seo-agent/tests/test_research_drafting.py`.
- Rollback: revert, then run the rollback script.
