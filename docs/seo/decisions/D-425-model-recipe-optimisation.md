## D-425 Model and recipe optimisation recommendations: paired comparison against a pinned baseline, human review, versioned rollout (KAN-220, Phase 41, 2026-12-17)

- **Why.** Phase 41 of the Lab plan (KAN-188 child KAN-220): reduce cost or execution time only where factual
  accuracy, safety and evidence stay intact. Compare approved candidate models, prompts, toolchains, regions and
  resource sizes against a pinned baseline on equivalent tasks, held-out cases and paired measurements; present a
  ranked recommendation with tradeoffs and sample size; require human review and a versioned rollout through the
  existing configuration owner; no autonomous switching and no extra evaluation spend.
- **What existed (reused).**
  - Phase 28 (D-412, `src/lib/slo/compare.ts`): one version (model, prompt and skill identifiers) run over the
    labelled quality regression cases (D-400) and the human-scored drafts, metric by metric against the versioned
    thresholds `docs/slo/eval-thresholds.json`; the baseline in force is `docs/slo/eval-baseline.json`. It aggregates
    per metric (no per-case pairs exposed), has no region, resource size, privacy or reproducibility measure, and
    promotion is "replace eval-baseline.json in a pull request".
  - Phase 39 (D-423, `src/lib/lab-learning/`): `lab_execution_outcome`, one sanitised row per Lab run attempt, with
    recipe id, version and digest, environment, toolchain and input digests, outcome and times. No privacy check is
    recorded by the runner.
  - Phase 40 (D-424, `src/lib/lab-cost/`): `costOf` and `perSuccess` (whole cost, failed runs included, over the runs
    that passed; unknown never 0).
  - Configuration owners: LiteLLM aliases are environment variables (`LITELLM_MODEL`, `LITELLM_MODEL_FAST`, …,
    `docs/LLM_GATEWAY.md`) set in the site repository's ConfigMaps; one alias is a runtime setting an admin changes in
    the app (`MEDIA_ALT_TEXT_MODEL`, `src/lib/runtime-settings.ts`, D-132); the news desk's aliases are news settings;
    Lab recipes are TOML files in Git (`seo-agent/app/data/lab_recipes/`, versioned, D-407). Which provider and region
    answer an alias is configured inside LiteLLM itself: moks-rag (`deploy/k8s/litellm/litellm.yaml`) deploys LiteLLM
    with `STORE_MODEL_IN_DB` and no `model_list`, so the gateway's model configuration lives in LiteLLM's database,
    not in Git. Nothing in moks-rag needed to change.
- **Gaps found.** No pinned, versioned baseline per task family beyond the one Phase 28 file; no case-by-case pairing
  or held-out split; no privacy, reproducibility or residency gate; nothing turned "the candidate is cheaper" into a
  ranked recommendation with its sample size; no review record; no staged rollout or reversal through runtime
  settings (only a whole-group form save existed); no history of which model a family used when.
- **Decision.**
  1. **Families** (`src/lib/model-optimisation/families.json`, reviewed in Git): `editorial.fact_check` (owner: the
     Phase 28 baseline file), `editorial.drafting` (owner: `LITELLM_MODEL` in the site repository's
     `seo-agent-config`), `media.alt_text` (owner: the runtime setting `MEDIA_ALT_TEXT_MODEL`), `lab.recipe` (owner:
     the recipe files). Each names how a change is made and reverted, and its allowed regions (empty: the pinned
     baseline's own region only).
  2. **Pinned baseline** (`model_opt_baseline`): model, prompt, toolchain, region and resource size per family,
     versioned. An admin pins the first version (the configuration in force); after that it changes only by a
     promoted or reversed rollout, each a new version. No row is deleted, so every model reference stays on record.
  3. **Paired measurements** (`model_opt_measurement`, immutable, once per content digest): per case, what the
     baseline and the candidate did on the same equivalent task (same case id and task digest), held out or not:
     correct, critical fact, evidence covered, privacy, reproducible, succeeded, latency, cost (USD or unknown) and
     region. Only recorded measurements are compared; nothing here runs a case, calls a model or spends anything.
     Adapters (`adapters.ts`) build them from Phase 28's cases and version fixtures (case by case, the same quality
     code and latency `runVersion` uses) and from Phase 39's Lab outcomes (two recipe versions paired by input digest;
     reproducibility from repeated runs). Held-out split: about 30 % of cases, by sha256 of the case id (or input
     digest), the same on every run.
  4. **Comparison** (`compare.ts`, pure). A set measured against another baseline is stale. Hard gates reject however
     cheap and whatever the sample size: a newly wrong case (accuracy), critical fact, evidence or reproducible case; any
     privacy violation; a region outside the allowed ones; a failing Phase 28 comparison when one is given. Phase 28's
     tolerances (`eval-thresholds.json`: reliability max drop 0.02, latency max 1.25x, cost max 1.2x) reject too. Then
     too few paired (default 30) or held-out (default 10) cases gives "insufficient sample" with the numbers needed;
     a gate measured on fewer pairs than the held-out minimum (privacy: on every pair) gives "needs evidence"; no
     saving of at least 1 % in cost per success (Phase 40) or p95 latency gives "no benefit". Only "qualified" is
     recommended, ranked by saving, then latency gain, with its tradeoffs and sample size.
  5. **Review** (`model_opt_recommendation`): an admin proposes a qualified candidate (anything else is refused with
     its reasons); a person approves (checked again against the same pinned version) or rejects with a reason. The
     database refuses an approval of anything not qualified and a rejection without a reason.
  6. **Controlled rollout** (`model_opt_rollout`, one open per family), only with `MODEL_OPT_TRIALS=on`, each stage an
     audited admin action: prepared (the versioned change request: version N to N+1 through the owner), applied (a
     runtime-setting owner is set through the new `setRuntimeValue`, keeping the value saved before; a Git owner is
     recorded by the reference of the reviewed pull request that made the change), promoted (pinned as version N+1,
     N kept). A runtime-setting owner holds only the model: a candidate that also changes prompt, toolchain, region or
     resources must go through a pull request instead.
  7. **Reversal** works with trials off: the runtime setting goes back to its earlier value (or the deployment's);
     a Git change needs the revert pull request's reference; a promoted rollout re-pins what it replaced as the next
     version. Stop trials and restore pinned does this for every open rollout (a Git change applied is left "revert
     pending" until a person records its revert).
- **Rollback.** The ticket's: `MODEL_OPT_TRIALS` off (the default) stops candidate trials and keeps the pinned
  configuration in force; Settings → Integrations → LiteLLM → Model and recipe optimisation → Stop trials and restore
  pinned (or `POST /api/admin/model-optimisation/stop`) reverses open rollouts; measurements, recommendations,
  rollouts and every baseline version are kept as evidence. Schema: `src/db/rollback/0134_model_recipe_optimisation.down.sql`
  (reverse open rollouts first; dropping the tables does not restore a runtime setting).
- **Not wired / requires manual configuration.**
  - Nothing records measurements automatically: they are recorded through the admin API from runs the owner started
    under a budget elsewhere, or built from the Phase 28 fixtures and Phase 39 outcomes with the adapters. No
    baseline is pinned on any site until an admin pins one.
  - Lab recipes cannot be recommended yet: the Lab runner records no privacy check, so the privacy gate stays unknown
    ("needs evidence"). The Lab adapter takes cost and region as functions; nothing feeds them from Phase 40's
    `lab_cost_run_link` or a region map yet.
  - No percentage or per-scope rollout: the existing owners (one runtime value, one ConfigMap key, one recipe file) have
    none, so "controlled" means staged, admin-gated and reversible. The news desk's aliases (news settings) are not a
    family.
  - Region and resource labels in the fixtures are placeholders; real allowed regions are for the owner to list in
    `families.json`.
- **Tests.** `tests/model-recipe-optimisation.test.ts`: cheaper candidates that regress critical facts (Phase 28's
  seeded `numerical-38`), privacy, reproducibility, evidence coverage or residency are rejected; too few paired or
  held-out cases give no recommendation and say how many are needed; one candidate qualifies and ranks first with its
  tradeoffs and sample size; unknown cost stays unknown; approval rejection; a staged runtime-setting rollout,
  promotion and reversal that restore the pinned model and keep all three baseline versions and both model
  references; a Git-owned rollout by reference with Stop trials leaving the revert pending; Stop trials with trials
  off; migration up and down; admin API refusals and the settings section.
