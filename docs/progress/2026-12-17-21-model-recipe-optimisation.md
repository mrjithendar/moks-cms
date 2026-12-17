## Model and recipe optimisation recommendations (D-425, KAN-220, Phase 41, 2026-12-17)

- New tables `model_opt_baseline`, `model_opt_measurement`, `model_opt_recommendation` and `model_opt_rollout` in
  migration 0134, rollback `src/db/rollback/0134_model_recipe_optimisation.down.sql`; Drizzle definitions at the end of
  `src/db/schema.ts`.
- `src/lib/model-optimisation/`: `config.ts` (`MODEL_OPT_TRIALS` off by default, minimum paired and held-out cases),
  `families.json` / `families.ts` (task families and configuration owners), `compare.ts` (paired comparison, hard
  gates, Phase 28 tolerances, Phase 40 cost per success, ranking), `adapters.ts` (Phase 28 cases and version fixtures,
  Phase 39 Lab outcomes), `store.ts` (pin, record, compare, propose, review, rollout stages, reverse, stop trials).
- `src/lib/runtime-settings.ts`: `setRuntimeValue` (one text setting, audited like a form save). `src/lib/slo/compare.ts`:
  `jitter` exported (unchanged). `src/lib/audit.ts`: `model_opt.*` severities.
- Admin API under `/api/admin/model-optimisation` (overview, baselines, measurements, recommendations, rollouts, stop);
  Settings → Integrations → LiteLLM section "Model and recipe optimisation" (`model-optimisation.tsx`,
  `ModelOptimisationActions.tsx`). User guide entry, `.env.example`, `docs/LLM_GATEWAY.md`.
- Tests: `tests/model-recipe-optimisation.test.ts`, fixtures `tests/fixtures/model-optimisation/` (synthetic).
- Off and not wired: `MODEL_OPT_TRIALS` unset; no baseline is pinned and no measurement recorded until an admin does it
  through the API; Lab recipes stay "needs evidence" (no privacy check recorded by the runner). Requires manual
  configuration before real use.
