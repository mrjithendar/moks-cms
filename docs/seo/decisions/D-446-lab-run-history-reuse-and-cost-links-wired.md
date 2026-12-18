## D-446 Lab run history, evidence reuse and cost links wired into the Lab run lifecycle (KAN-218, KAN-219, KAN-188, 2026-12-18)

Follow-up of D-423 (KAN-218, Phase 39) and D-424 (KAN-219, Phase 40). Jira: KAN-218, KAN-219 (children of KAN-188).

- **Why.** The KAN-188 acceptance audit (docs/engineering/kan-188-acceptance-matrix.md, rows KAN-218 and KAN-219) found
  that `recordOutcome` and `findReusableEvidence` (`src/lib/lab-learning/store.ts`) and `linkRun`
  (`src/lib/lab-cost/store.ts`) had no caller outside their libraries and tests, although their switches are on in
  production. The history, the reuse gate and the cost ledger therefore stayed empty.
- **What existed.**
  - Two places where a Lab run ends in the CMS: the cloud experiment lifecycle (`runExperiment`, `cleanup`,
    `recoverRuns` in `src/lib/lab-experiments/lifecycle/lifecycle.ts`, KAN-213, D-418), whose Terraform runner is not
    wired (D-418), and signed evidence ingestion (`POST /internal/seo-agent/lab/evidence`, `labEvidenceCallback`,
    KAN-195, D-408), where the flow that ran a Lab check posts the run's v3 envelope.
  - The seo-agent has no dispatcher for recipe runs: `lab_recipe_runner.py` is a CLI in the Lab image that nothing
    starts, and D-444 paused Lab dispatch altogether (`SEO_LAB_DISPATCH_PAUSED=1`). So no live run reaches either place
    now; the wiring has to be correct and do nothing harmful while that is so.
  - Switches: `LAB_LEARNING_SUGGESTIONS`, `LAB_EVIDENCE_REUSE` (D-423) and `LAB_COST_FORECAST` (D-424), runtime
    settings read through `runtimeEnv()`. History recording itself had no switch.
- **Decision.**
  1. **One seam, `src/lib/lab/run-lifecycle.ts`.** `labRunFinished(outcome, link)` appends the run's sanitised outcome
     with `recordOutcome` and links it with `linkRun`; `reuseBeforeDispatch(request)` asks `findReusableEvidence`. No
     new table, migration, API route or setting; the libraries' own validation, sanitising and idempotency are used
     as they are.
  2. **Switches (existing only).** Outcomes are recorded while any of the three switches is on (the history is the input
     of both the learning and the cost features); runs are linked only with `LAB_COST_FORECAST` on; reuse is asked only
     with `LAB_EVIDENCE_REUSE` on (off: no database read, the run runs). All three off: nothing is called.
  3. **Never fails a run.** Every error (database, validation, a 409 for a run attributed differently) becomes a
     structured warning (`event: lab_run_history_skipped`, `operation`, `errorType`) and a state in the report
     (`recorded`, `duplicate`, `not_comparable`, `failed`; `linked`, `unchanged`, `conflict`, `failed`). Reuse fails
     closed: an error answers "no earlier run" and the run runs.
  4. **Idempotent.** `recordOutcome` stores one row per run id and attempt (a repeat is a `duplicate`); `linkRun` adds
     one link per run (the same link again is `unchanged`; another attribution is refused, never moved). A run reported
     twice therefore never counts twice in the analysis or the ledger.
  5. **Cloud experiment runs** (`lifecycle.ts`, mapping in `lifecycle/history.ts`).
     - When a run ends (`cleanup` reaches `completed` or `cleanup_failed`, including a run taken over after a crash),
       it is reported once. Recovery of a `cleanup_failed` run adds nothing (the run was reported when it ended).
     - Outcome from the lifecycle's own verdict: succeeded → passed; workload failure → failed
       `output_mismatch:workload`; failure before the workload, or a partial apply → error `setup_error`; timeout →
       timeout `timeout:workload`; cancelled → inconclusive `no_observation`; crashed → error `step_error:worker`.
       `session` is `quarantined` when the run was handed to recovery.
     - Digests the lifecycle already checks: recipe = the approved specification digest, inputs = the generated
       source digest, commands = the Terraform plan digest; environment `cloud/<region>/terraform`; the Terraform
       runner states no image or tool versions, so the toolchain digest is that of an unstated toolchain. No evidence
       id: cloud runs have no signed v3 envelope.
     - Cost link: experiment, `recipe@version`, controls digest (sha256 of the specification's controls), no flow runs
       (the generator uses no model), and cleanup seconds: destroy start to verification when this pass destroyed and
       verified the run, 0 when nothing was applied, and unknown (null, never 0) when the run went to recovery. LiteLLM
       usage booked to the run id is counted by the ledger as before.
     - Reuse: after the plan and the apply gate, before anything is applied. A hit applies nothing, saves the earlier
       outcome and evidence ids as the run's evidence, audits `lab.experiment.run.reused`, and cleanup verifies and
       releases the reservation; a reused run records no outcome and no cost (nothing ran). Because cloud runs have no
       signed evidence, the real gate refuses them all with "no signed evidence" today: nothing is reused until a runner
       returns signed, countersigned evidence.
  6. **Recipe runs** (`labEvidenceCallback`). The existing evidence callback also accepts the runner's own evidence
     document (`recipeEvidence`, `moks.lab.recipe-evidence/1`) and the flow run that served the run (`flowRunId`). Only
     when the envelope is accepted and countersigned, and the document names the same recipe digest as the signed
     envelope, is the outcome recorded (with that evidence id, so the reuse gate can later verify it) and the run linked
     (configuration `recipe@version`, the draft's article, the flow run; cleanup time unknown, because the envelope says
     only whether the Job was deleted). A rejected envelope records nothing. The callback's answer never changes.
- **Not changed / still open.** The seo-agent still has no dispatcher for recipe runs and does not post
  `recipeEvidence` (D-444 paused dispatch); when one is built, it posts the runner document with the envelope and asks
  the reuse gate before dispatching. No seo-agent code changed. Refused or paused recipe runs (no envelope) are not
  recorded. Nothing here edits a recipe, reserves, approves or spends.
- **Rollback.** The tickets' own: turn `LAB_LEARNING_SUGGESTIONS`, `LAB_EVIDENCE_REUSE` and `LAB_COST_FORECAST` off
  (Settings → AI & SEO → Lab, or the deployment's variables). With all three off nothing is recorded, linked or
  reused; with only reuse off the run always runs. Code rollback: revert this change; no schema change to undo, the
  rows already written stay (D-423 and D-424 rollbacks drop them if wanted).
- **Tests.** `tests/lab-run-lifecycle.test.ts` (switches; success, failure and inconclusive outcomes; a repeat is a
  duplicate; links idempotent and a conflicting attribution refused and logged; errors never thrown; reuse off reads
  nothing, a hit on the replay fixtures, refusals across sites, versions, modified commands and stale signatures, an
  error fails closed; the evidence callback recording an accepted recipe run with its evidence id and link, a replay
  adding nothing, reuse then finding it, and nothing recorded for a rejected envelope, another recipe digest or
  switches off) and `tests/lab-experiments-lifecycle.test.ts` (outcomes and links for success, failure, timeout and
  cancel; a duplicate execution adds nothing; the ledger unit with one success and an unknown cost until LiteLLM usage
  is booked; switches off store nothing; a failing report never fails the run; the reuse gate asked with the run's
  exact digests, a refusal runs the run, the real gate refuses a cloud run for want of signed evidence; a reuse hit
  applies nothing and records nothing; a run handed to recovery recorded as quarantined with an unknown cleanup time).
