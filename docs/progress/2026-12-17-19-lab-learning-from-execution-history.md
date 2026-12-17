## Lab learns from execution history and drafts recipe proposals (D-423, KAN-218, Phase 39, 2026-12-17)

- New tables `lab_execution_outcome` (sanitised run outcomes, one per run attempt) and `lab_recipe_proposal` (draft,
  reviewed or rejected only) in migration 0132, rollback `src/db/rollback/0132_lab_learning.down.sql`; Drizzle
  definitions at the end of `src/db/schema.ts`.
- `src/lib/lab-learning/`: `config.ts` (switches, all off by default), `outcomes.ts` (runner evidence document and
  signed envelope to a comparable, sanitised outcome; failure classes), `analysis.ts` (contexts, problems,
  deterministic / transient / inconclusive, Wilson confidence, insufficient data, ranking, flaky recipes), `reuse.ts`
  (exact compatibility, freshness and provenance gate over signed evidence), `proposals.ts` (template-written
  proposals with reproducer and tests), `store.ts` (record, analyse, draft, review, find reusable evidence).
- Admin API `GET /api/admin/lab/learning`, `POST /api/admin/lab/learning/proposals`, `PATCH
  /api/admin/lab/learning/proposals/:id`; Lab settings page sections "Execution history" and "Recipe proposals"
  (`lab-learning.tsx`, `LabLearningActions.tsx`); audit `lab.learning.proposal.*`. User guide (Lab entry), `.env.example`.
- Tests: `tests/lab-learning.test.ts`, `tests/lab-learning-helpers.ts`, synthetic fixture
  `tests/fixtures/lab-learning/replay.json`.
- Off and not wired: `LAB_LEARNING_SUGGESTIONS` and `LAB_EVIDENCE_REUSE` unset; nothing posts run outcomes to the CMS
  yet (needs a Lab Manager callback, and Phases 26 and 27 merged). Requires manual configuration before real use.
