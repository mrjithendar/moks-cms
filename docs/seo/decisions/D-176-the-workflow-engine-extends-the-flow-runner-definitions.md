## D-176 The workflow engine extends the flow runner: definitions, retries, time-outs, event triggers, one execution record (2026-12-06)

- **Why.** Owner brief "Phase 2: workflow orchestration and execution engine" (2026-12-06): registration with name,
  version and schemas; manual, scheduled and event triggers; dependencies; retries with backoff; cancellation;
  time-outs; idempotency; atomic claims; concurrency limits; correlation ids; one record per execution; long runs as
  isolated Kubernetes Jobs; no new orchestration platform. The Phase 1 assessment (Work/plans/editorial-crewai-2026-12-06)
  found that most of this already exists (D-114 run pods, `seo_flow_runs`, idempotency keys, advisory locks, claims,
  schedules) and recommended extending it.
- **Extend, not replace.** No second engine, table or service. Every flow stays a `SeoFlow` in SPECS and runs through
  `FlowRunner` and the execution manager. `seo-agent/app/workflows/` adds what the runner reads: `WorkflowDefinition`
  (version, output model, retry policy, time limit, runs at once, resources, credentials, subject ids, event
  triggers), the registry (checked at start: unknown flows, cycles, person-only targets), the backoff, and events.
  GET /workflows lists them.
- **One row per execution.** Migration 0074: `workflow_version`, `attempt`/`max_attempts`, `next_attempt_at`,
  `running_at`/`claimed_at`, `error_type`, `attempts` (the earlier ones), `topic_ids`/`calendar_ids`/`article_ids`
  (GIN), `trigger_run_id`, `events_pending`; statuses `retrying` and `timed_out`; trigger `event`. A retry is the same
  run, not a new one, so its idempotency key, run number, steps and log stay together; a retrying run still holds its
  flow + target (the one-active index and the numbering trigger count it).
- **Retries are opt-in twice.** A workflow must be declared retryable (every step safe to run twice) and the owner must
  set Agent limits → Automatic retries (empty/0 = none). No existing flow is declared retryable, so behaviour is
  unchanged until a workflow opts in. The owner sets the numbers: the backoff fields have defaults, but nothing
  retries until the attempts are set. Retried: a failed step, a lost pod, a time limit. Never: a failed result, a cancel, the budget.
  In isolated mode each attempt is a Job of its own (`<flow>-<n>-retry<k>`); `backoffLimit` stays 0.
- **`timed_out` is a status.** A run over its limit, or a Job at its deadline with no more specific cause, was `failed`.
  Every web query that counts failures now counts both (CrewAI overview, reports, health, editorial overview), and
  the `SeoFlowRepeatedFailures` alert matches `failed|timed_out`.
- **Events are durable without a queue.** The end and `events_pending` are one UPDATE; the ending process fires, the
  execution manager's sweep (10 s) or the local sweep fires what a dead process did not; the key
  `event:<run>:<workflow>` makes a second firing start nothing. An event for a workflow busy on the same target waits
  for that run to end instead of being absorbed into it.
- **Least privilege per Job.** A workflow may declare the credential groups it needs (`llm`, `rag`); the manager drops
  the other keys from the template's projected Secret and from the environment. Declared for the D-170 job flows,
  the D-171 queue flows and `backup_flow` (they only call the web app).
- **Correlation.** Children and event runs keep their starter's correlation id; every log line of a run carries it.
- **Before 0074 is applied** the agent records runs as before (it asks every 30 s).
- **Not in this decision** (Phase 1 assessment §16, Phase 2 list): a step-idempotency helper on `SeoFlow` and
  `Idempotency-Key` on state-changing editorial callbacks; generating `src/lib/crewai/flows.ts` and `metrics.FLOWS`
  from SPECS; a pause that also stops drafting and images; runs per calendar item on the Pipeline page; Langfuse (not
  deployed, D-51; Phase 3 #334 adds an optional exporter). The ten editorial workflows are Phases 5–9.
