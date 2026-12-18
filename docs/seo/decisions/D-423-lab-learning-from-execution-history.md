## D-423 Lab learns from execution history and drafts reviewed recipe proposals (KAN-218, Phase 39, 2026-12-17)

- **Why.** Phase 39 of the Lab plan (KAN-188): use past runs to find recurring failures, flaky recipes and work that
  was already verified, so the owner fixes recipes from evidence instead of anecdotes, without anything changing a
  recipe or production by itself.
- **What existed.**
  - Recipes are reviewed, versioned TOML in `seo-agent/app/data/lab_recipes` (D-407): each has an id, an integer
    version and a sha256 digest, and AI-written recipes are refused at load (`lab_recipes.parse`).
  - The recipe runner (`lab_recipe_runner.py`) ends every run with an evidence document (`moks.lab.recipe-evidence/1`):
    recipe id/version/digest, resolved inputs, per-step status and exit code, outcome `passed` / `failed` / `error` /
    `refused` / `paused`, and whether cleanup quarantined the session.
  - Signed evidence v3 (D-408, migration 0120, `src/lib/lab/signed-evidence.ts`, `evidence-ingest.ts`): per-run
    envelopes with target, mode, kind, image digest, tool versions, recipe digest and each command's sha256, accepted
    rows countersigned with this site's own key; `countersignatureValid` and `envelopeSha256` already verify them.
  - Redactors: `src/lib/lab-cloud/redact.ts` (credential keys, JWTs, access keys), `src/lib/lab/status.ts`
    `redactCredentials` (credential-named fields), and the seo-agent's `verification_record.sanitize` (infrastructure
    names, IPs, lab paths), which has no TypeScript copy.
  - The Lab settings page (`src/app/admin/settings/sections/lab.tsx`) with expandable sections and the admin API pattern
    of `src/app/api/admin/lab/cloud/*`.
- **Gaps.**
  - The CMS stores no recipe run history: `lab_signed_evidence` has no recipe id or version, no input digest and only
    accepted or rejected ingestion, not run outcomes; nothing posts runner evidence documents to the CMS.
  - No failure classification on the CMS side. Phase 27's `seo-agent/app/workflows/failures.py` (transient, terminal,
    ambiguous; handover patch, not merged) classifies flow exceptions, not recipe runs; its vocabulary is reused in
    spirit (transient vs deterministic), not imported.
  - No evidence reuse at all; no proposal store. Phases 26 (tracing/versioning, PR #739, D-410), 27 (recovery/replay,
    handover patch) and 28 (SLOs/evals, PR #737, D-412) are not merged; Phase 38 is in progress elsewhere. Their data is
    not read here; `recordOutcome` is the seam where it would arrive.
- **Decision.**
  1. **History** (`lab_execution_outcome`, migration 0132): one sanitised row per run attempt (unique run id and
     attempt, so a repeated post is a no-op): site (origin host), recipe id, version and digest, environment
     (`target/mode/kind` from the signed envelope), toolchain digest (image digest, OS, CPU, tool versions), input
     digest (canonical JSON of the real inputs, computed before redaction), command digest (sorted signed command
     hashes), outcome, failure class, a sanitised detail, the inputs as they may be kept for a reproducer (URLs lose
     user info, query and fragment; credential-named inputs are dropped; `inputs_redacted` says so), subject, evidence
     id and session. CHECKs: a pass has no failure class and anything else has one; digests are `sha256:<64 hex>`.
     `outcomeFromRecipeEvidence` maps a runner document plus its envelope; `recordOutcome` sanitises again whoever
     built the row. Sanitising reuses `lab-cloud/redact` and `redactCredentials`, plus a TypeScript port of the
     infrastructure scrubbing of `verification_record.sanitize`.
  2. **Failure classes** (`<category>[:detail]`): `exit:<code>:<step>`, `output_mismatch:<step>`,
     `artifact_missing:<name>` (deterministic by nature); `timeout:<step>`, `environment_unavailable`, `setup_error`,
     `step_error:<step>` (transient by nature); `refused`, `paused`, `no_observation` (inconclusive: nothing ran that
     judges the recipe).
  3. **Analysis** (`src/lib/lab-learning/analysis.ts`, pure): runs are grouped into contexts (site, recipe id, version
     and digest, environment, toolchain, input digest); each failure class in a context is a problem. Deterministic:
     no pass in the context, a deterministic class, and no other deterministic class there. Transient: the context
     also passed (intermittent, so the recipe version is listed as flaky), failures vary, or the class is transient.
     Confidence is the Wilson lower bound (95 %) of the problem's failure rate over the context's decisive runs.
     Below `LAB_LEARNING_MIN_SAMPLE` (default 5) decisive runs the state is **insufficient data**: no confidence, score
     0, never actionable. Rank = frequency x confidence x impact; impact = kind weight (deterministic 1, transient 0.6,
     inconclusive 0.1, because an inconclusive run says nothing about the recipe) x spread over subjects (1 + 0.5 per
     extra subject, at most 3) x 1.5 when a run left a quarantined session. Actionable: deterministic with confidence
     at least 0.6, transient (failure rate's lower bound) at least 0.1; inconclusive never (fix the worker, not the
     recipe).
  4. **Evidence reuse** (`reuse.ts`, `findReusableEvidence`): only with `LAB_EVIDENCE_REUSE=on` (default off). Exact
     equality of site, recipe id, version and digest, environment, toolchain, inputs and commands; the earlier run
     passed with a clean session; its evidence row is accepted, its countersignature verifies with this site's key
     (so another site's evidence never does) and its envelope is unchanged; the envelope itself, not the unsigned
     outcome row, states the same recipe digest, environment, toolchain and commands and no failing item; signed at
     most `LAB_EVIDENCE_REUSE_MAX_AGE_HOURS` (default 24) ago, not in the future, not expired. Otherwise a fixed
     reason (`REUSE_REFUSALS`), the one of the candidate that came closest.
  5. **Proposals** (`lab_recipe_proposal`, `proposals.ts`): an admin can draft one only with
     `LAB_LEARNING_SUGGESTIONS=on` (default off) and only for an actionable problem; one open draft per problem. The
     text comes from fixed templates (no model): title, rationale with counts and confidence, suggested change to the
     recipe file as version n+1, a reproducer (recipe, version, digest, site, environment, toolchain, inputs, the
     failing runs and the replay command for the runner), the tests to add, and the linked outcome ids (a CHECK needs
     at least one). Status is only `draft`, `reviewed` or `rejected` (CHECK); reviewing records who, when and a note.
     No code path edits a recipe, a target or evidence, or applies a proposal: a reviewed proposal is written up by a
     person as a pull request.
  6. **Admin.** Settings → AI & SEO → Lab gains two expandable sections (no new page): "Execution history (N runs)" with
     the ranked problems, kind, runs, confidence or insufficient data, flaky recipes and the switches, and "Recipe
     proposals" with Draft proposal, Review note, Mark reviewed and Reject. Admin-only API:
     `GET /api/admin/lab/learning`, `POST /api/admin/lab/learning/proposals`, `PATCH /api/admin/lab/learning/proposals/:id`.
     Audit: `lab.learning.proposal.draft` (info), `.review` and `.reject` (notice). No metric or alert: the ticket asks
     for none.
- **Not wired (requires manual configuration).** Nothing records outcomes in production yet: the Lab Manager does not
  post runner evidence documents to the CMS, and the tracing/replay history of Phases 26 and 27 is not merged. Wiring
  it is a follow-up: a callback (like `/internal/seo-agent/lab/evidence`) that calls `outcomeFromRecipeEvidence` and
  `recordOutcome`. Evidence reuse is a library gate the Lab Manager would ask before running; nothing asks it yet, and
  it is off. Until then the page shows an empty history.
  **Update 2026-12-18 (D-446):** wired. The cloud experiment lifecycle records every finished run and asks the reuse
  gate before apply; the evidence callback records an accepted recipe run when its post carries the runner's document
  (`src/lib/lab/run-lifecycle.ts`). The seo-agent still has no recipe dispatcher (D-444), so nothing posts one yet.
- **Rollback.** The ticket's: set `LAB_LEARNING_SUGGESTIONS` and `LAB_EVIDENCE_REUSE` off (their defaults): nothing is
  drafted or reused; the history and the proposals stay. Recipes are never changed by this feature, so "restore the
  last reviewed recipe version" is a revert of the recipe's own pull request in Git; each proposal records the recipe
  version and digest it was drafted against. The schema rollback (`src/db/rollback/0132_lab_learning.down.sql`) drops
  both tables, history included; export `lab_execution_outcome` first if it is still wanted. The audit log keeps
  every `lab.learning.*` entry.
- **Tests.** `tests/lab-learning.test.ts` with `tests/lab-learning-helpers.ts` and the synthetic replay fixture
  `tests/fixtures/lab-learning/replay.json` (consistent, intermittent, insufficient, inconclusive and
  timeouts-then-pass series): migration up/down and CHECKs; Wilson bounds; classification, confidence, insufficient
  data and ranking; sanitising and idempotency; reuse accepted and refused across sites, versions, recipe digests,
  environments, toolchains, inputs, modified commands, stale, expired and future signatures, a tampered envelope and
  another site's countersignature; one actionable proposal linked to the eight reproducible failures with recipe files,
  targets, evidence and history unchanged and no network call; review and reject are final; routes are admin-only;
  the page renders without secrets.
