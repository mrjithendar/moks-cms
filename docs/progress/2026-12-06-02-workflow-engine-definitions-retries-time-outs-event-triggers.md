## Workflow engine: definitions, retries, time-outs, event triggers (D-176, 2026-12-06)

- **Why.** Owner brief "Phase 2: workflow orchestration and execution engine"; Phase 1 assessment: extend the D-114
  engine, do not build a second one.
- **What changed.**
  - seo-agent `app/workflows/` (new): `definition.py`, `registry.py` (checks + GET /workflows), `retry.py`,
    `events.py`, `catalogue.py` (credentials-free job, queue and backup flows).
  - seo-agent `app/runs.py`: statuses `retrying`/`timed_out`, attempts, per-workflow time limit and slots, event
    firing in the same UPDATE as the end, `retry()` (POST /flows/runs/{id}/retry), correlation id inherited.
  - seo-agent `app/execution/`: requeues due retries, one Job per attempt (`-retry<k>`), per-workflow pod limit,
    deadline → `timed_out`, run metadata labels/annotations, resources and credentials per workflow.
  - seo-agent: schedules pass `schedule:<id>:<slot>` as idempotency key; step `seq` continues across attempts; log
    lines carry `correlation_id`; Agent limits gain Automatic retries, First retry after, Longest wait between retries;
    metrics `seo_flow_retries_total`, `seo_workflow_events_total`.
  - Migration `0074_workflow_engine.sql` (+ rollback).
  - Web: new statuses everywhere a run status is shown or counted; run page shows attempt N of M, the next attempt,
    the trigger run, earlier attempts and **Retry now**; cancel works on a retrying run.
  - Docs: `docs/seo/EXECUTION.md` "Workflows", `docs/seo/DECISIONS.md` D-176, alert rule.
- **Manual steps.** None for current behaviour (nothing is retried until a workflow is declared retryable and Agent
  limits → Automatic retries is set). monitoring: the flow-runs panels may add `timed_out`, retries and events.
