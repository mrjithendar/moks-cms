## D-411 Flow recovery: classified failures, a stage ledger, circuit breakers and an audited stage replay (KAN-206, 2026-12-17)

- **Why.** Phase 27 of the Lab plan (KAN-188 → KAN-206). A run that is interrupted (pod restart, timeout, a provider
  throttling) must resume from its last valid checkpoint without saving a second draft, charging twice or publishing,
  and a person must be able to replay one stage with an audit trail without an old approval publishing new content.
- **Current retry and recovery map (before this change).**

  | Where | What it does | Gap |
  |---|---|---|
  | `seo-agent/app/runs.py` `FlowRunner._end` → `_retry` (D-176) | A `failed`/`timed_out` run whose definition is `retryable` and whose `error_type` is in `RetryPolicy.on` is put in `retrying` and requeued by `requeue_due` after `workflows/retry.py backoff_s` (exponential, capped, ±20% jitter). Attempts are fixed on the run row (`max_attempts`, admin's "Automatic retries", default 0 = none). | Retries the whole flow from the beginning; it cannot tell "the draft was saved but the answer was lost" from "nothing happened", so a non-idempotent step could run twice if a flow were marked retryable. No kill switch other than setting attempts to 0. |
  | `runs.py` `recover()` / `fail_lost()` | The orphan sweep (advisory lock) ends runs whose process died as `lost`, and retries them under the same policy. | Same as above: no record of which stage finished, so a resumed run cannot skip done stages or reconcile an in-flight effect. |
  | `runs.py` `retry()` (person) | `POST /flows/runs/{id}/retry`: new run, same inputs, idempotency key `retry:<id>`. | Restarts from the beginning; no stage-level replay; no audit of why. |
  | `runs.py` `kickoff` | Idempotency key per flow: the same kickoff twice is one run. | — (kept) |
  | `app/llm_gateway.py` `GatewayLlm._post` | Retries 408/409/429/5xx, timeouts and connection errors twice, sleeping `min(8, 0.5·2^n)` without jitter. | Every run hammers a failing provider in step; no per-provider circuit; no per-run retry budget; no failover. |
  | `seo_flow_checkpoints` + `/editorial/research/{id}/checkpoint` (D-391) | Research-only checkpoints the web app writes; the research flow resumes from them. | Not general: other stages (draft, images, Lab callbacks) have none. |
  | `src/lib/editorial/stuck-policy.ts`, `stuck-alerts.ts`, alerts `SeoFlowRepeatedFailures`, `SeoFlowStale` | Stuck calendar items and failing/stale flows alert. | Nothing alerts on an effect nobody can confirm or on an open provider circuit. |
  | Publication approvals (`approved_content_hash`, `eligibility` → `approval_stale`, `posts.publishPost` 409) | An approval covers one content hash; a changed post cannot publish under it. | — (reused as is: a replayed draft changes the post, so the old approval reads `approval_stale`). |

- **Decision.**
  1. **Failure classes** (`seo-agent/app/workflows/failures.py`). Every failure is `transient` (throttling, a 5xx or
     timeout before any side effect, an open circuit), `terminal` (budget, refusal, invalid output, validation,
     permission, a 4xx other than 408/409/429, the run's retry budget used) or `ambiguous` (a timeout, connection error,
     408/409 or 5xx while a side effect was in flight). A side effect is marked in flight by
     `failures.side_effect(run_id, kind, key)` around the call. Terminal failures are never retried; ambiguous ones are
     reconciled first; only transient ones follow the existing retry policy.
  2. **Stage ledger** (`seo-agent/app/workflows/stages.py`, table `seo_flow_stage_checkpoints`, migration
     `0122_flow_recovery.sql`). A flow that opts in runs each stage through `CURRENT_LEDGER.get().run(stage, order,
     inputs, fn, effect=, key=)`. A row is keyed by (lineage, stage, run id, attempt) and holds the input digest
     (sha256 of canonical JSON), the idempotency key, the effect kind and the output reference. A stage done with the
     same digest is reused; a stage done with a different digest invalidates it and every later stage (kept, never
     deleted) and the articles' Lab evidence (`lab_signed_evidence.invalidated_at`), then runs again. Only one row per
     idempotency key can be `committed` (a unique partial index), so a duplicate commit or callback records
     `reconciled` with the first row's output and returns it. The lineage is the run, or for `retry:`/`replay:` runs
     the run that started them, so a rerun sees the earlier stages. The agent writes through the web app's internal
     callback `POST /internal/seo-agent/flows/stage-checkpoints` (agent token), like D-391.
  3. **Reconcile before retry.** On an ambiguous end or a lost run, `Recovery.decide` looks every `started`/`uncertain`
     effect row up: first by its idempotency key in the ledger, then with the flow's reconciler for that effect kind.
     Found → `reconciled` (reused); confirmed absent → `invalidated` (runs again under the same key); unknown →
     `uncertain`, the run ends `failed` with `error_type=needs_reconciliation` and is **never retried automatically**;
     a person's retry or replay of it ends the same way until a person settles it. With every effect settled and a
     valid checkpoint left, the run resumes (a new attempt, `seo_flow_resumes_total`), up to `FLOW_RESUME_ATTEMPTS`.
  4. **LLM resilience** (`seo-agent/app/workflows/circuit.py`, `app/llm_gateway.py`). Gateway retries sleep a jittered,
     capped backoff (±20%, at most 8 s). Behind flags: a per-provider circuit breaker (opens after N retryable failures
     in a window, fails fast with `CircuitOpen` (transient) while open, lets one half-open probe through after the
     cooldown, closes on success; a 4xx answer never opens it), a per-run retry budget (exhausted → terminal
     `RetryBudgetExhausted`), and failover only to an alias pair the admin listed (`LLM_FAILOVER=a=b`), recorded on the
     run's definition and in `seo_llm_failovers_total`. Other providers' flows are unaffected by one open circuit.
  5. **Stage replay with audit** (`src/lib/editorial/stage-checkpoints.ts`).
     `POST /api/admin/editorial/runs/{id}/replay` `{stage, reason}` (admins, same-origin, 10 per 10 minutes) refuses an
     active run, a stage without a checkpoint and a lineage with an unsettled effect; otherwise it invalidates that
     stage and later ones (with Lab evidence) and writes `editorial.run.replay` to the audit log in one transaction, then
     asks the agent (`POST /flows/runs/{id}/replay`) for a new run with idempotency key `replay:<id>:<replay id>`, which
     reuses the earlier stages. The invalidation and audit stay if the agent is down (502 with the agent's error).
     `GET` on the same path shows every stage row and the replay/reconcile history.
     `POST /api/admin/editorial/runs/{id}/reconcile` `{stage, outcome: happened|not_happened, note}` settles an
     uncertain effect, audited as `editorial.run.reconcile` (warning).
  6. **Publishing unchanged.** Nothing here publishes, schedules or approves. A replayed draft changes the post, so the
     existing content-hash check makes the old approval `approval_stale`: eligibility holds it and the publish save is
     refused with 409 (tested).
  7. **Metrics and alerts.** `seo_flow_failures_classified_total{flow,kind}`, `seo_flow_reconciliations_total{result}`,
     `seo_flow_resumes_total{flow}`, `seo_flow_needs_reconciliation` (gauge, set by the orphan sweep),
     `seo_flow_retry_budget_exhausted_total`, `seo_llm_circuit_open{provider}`,
     `seo_llm_circuit_transitions_total{provider,to}`, `seo_llm_failovers_total{provider,to}` (provider label: the first
     20 aliases, then `other`). Alerts in `docs/seo/prometheus-alerts.yml`: `SeoFlowNeedsReconciliation` (> 0 for 15
     minutes), `SeoLlmCircuitOpen` (open for 10 minutes), `SeoFlowRetryBudgetExhausted` (3 or more in an hour). They
     reach the cluster only through the usual handoff (`scripts/build-alerts.py`).
- **Flags** (seo-agent environment; defaults keep today's behaviour except the jittered gateway sleep).

  | Variable | Default | Effect |
  |---|---|---|
  | `FLOW_AUTO_RETRY` | `true` | `false` stops every automatic retry (kill switch); a person's retry still works. |
  | `FLOW_RECOVERY` | `false` | Classification, the stage ledger, reconciliation, resume and the replay endpoint (409 while off). |
  | `FLOW_RESUME_ATTEMPTS` | `3` (1–10) | Most attempts a resumed lineage gets. |
  | `LLM_CIRCUIT_BREAKER` | `false` | Per-provider circuit breakers. |
  | `LLM_CIRCUIT_FAILURES` / `LLM_CIRCUIT_WINDOW_SECONDS` / `LLM_CIRCUIT_COOLDOWN_SECONDS` | `5` / `60` / `60` | Opening threshold, window and cooldown. |
  | `LLM_FAILOVER` | empty | Approved `alias=alias` pairs, comma separated; empty means no failover. |
  | `LLM_RETRY_BUDGET_PER_RUN` | `0` (unlimited) | Gateway retries a run may spend. |

- **Rollback.** Set `FLOW_AUTO_RETRY=false` (no automatic retry of any run) and `FLOW_RECOVERY=false`; checkpoints stay
  in `seo_flow_stage_checkpoints` and are not deleted. Every row still `started` or `uncertain` with an effect goes to
  manual reconciliation: a person checks the effect and settles it with the Reconcile action (or leaves the run
  failed). Turn `LLM_CIRCUIT_BREAKER` off and clear `LLM_FAILOVER` to return to plain gateway retries. Only if the
  schema itself must go: `src/db/rollback/0122_flow_recovery.down.sql` drops the table and the two evidence columns
  (the evidence reader works with or without them).
- **Live flows (follow-up, same day).** draft_topic_flow (`save`) and optimize_article_flow (`save_draft`) run their
  draft save through the ledger with `checkpointed(...)` (a plain call when FLOW_RECOVERY is off), keyed
  `draft:<draft id>:<digest of what is saved>`, so a resumed or repeated attempt with the same content never saves it
  twice. The `draft` reconciler settles an unconfirmed save from the draft's own status: `ready_for_review` (only a
  save makes it so) is committed, `generating` is absent (the upsert runs again), anything else waits for a person.
  publish_flow keeps its own idempotency (web app Idempotency-Key, one publication per attempt), not the ledger.
- **Admin buttons.** The CrewAI run page (`/admin/crewai/runs/{id}`) shows the run's stage checkpoints with Replay on
  each finished stage of an ended run and, for an unconfirmed effect, "It happened" / "It didn't happen"; both go
  through the audited routes above, and the replay and reconciliation history is listed under them.
- **Lab evidence per revision.** Invalidating stages marks only the Lab evidence signed for the drafts those stages
  made (their `output_ref.draftId`, the revision id the evidence is signed for), plus the article's evidence signed for
  no revision; evidence of the article's other revisions stays accepted. Stages that name no draft mark the article's
  evidence as a whole, as before.

### Runbook

- **SeoFlowNeedsReconciliation.** Open `GET /api/admin/editorial/runs/{id}/replay` for the failed run with
  `error_type=needs_reconciliation`; for each `uncertain` row, check whether the effect exists (for example, is there a
  draft with that idempotency key). Then `POST …/reconcile` with `happened` or `not_happened`. Rerun or replay only
  after every row is settled.
- **SeoLlmCircuitOpen.** Check the provider's status and the gateway logs. Calls to it fail fast; if an approved
  failover pair exists they go there. The circuit closes by itself after a successful probe; to stop it opening, set
  `LLM_CIRCUIT_BREAKER=false`.
- **SeoFlowRetryBudgetExhausted.** Runs gave up after spending `LLM_RETRY_BUDGET_PER_RUN` gateway retries: usually a
  throttling or failing provider. Rerun once the provider recovers.
