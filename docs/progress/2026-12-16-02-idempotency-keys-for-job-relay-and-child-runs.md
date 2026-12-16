## Idempotency keys for the job relay, news dispatch, weekly fan-out and custom-flow children (Phase 02, G-RUN-8, G-RUN-9, 2026-12-16)

Phase 01 backlog row 9 (P1, owned by Phase 02). D-184 gave the agent `SeoFlow.once()`: a state-changing call carries an
`Idempotency-Key` of `<run id>:<flow>:<step>`, and the web app (`src/lib/seo-agent/idempotency.ts`, `onceFor`) does the
work once and answers a repeat from the first time (425 while the first call still runs). Four places that start work
did not use it.

- G-RUN-8, `seo-agent/app/flows/jobs.py`: the scheduled-job flows called `POST /jobs/run` through `self.retry`, with no
  key. A read timeout or a dropped connection after the web app had started the job made the retry run the whole job a
  second time (a second Search Console pull, a second DataForSEO spend). The call now goes through
  `self.once("run_job", ...)`: same retries, plus the key, so a repeat gets the first call's result. A new scheduled run
  or a manual run has a new run id, so it still runs the job.
- G-RUN-9, child runs. `runner.kickoff(..., idempotency_key=)` already returns the existing run for a repeated key
  (`existing: true`); these callers passed none, so a retried attempt of the parent started a second child:
  - `seo-agent/app/flows/weekly.py`: each `optimize_article_flow` child is keyed `<run id>:weekly_recommendations_flow:optimize:<draft id>`.
  - `seo-agent/app/flows/custom.py`: each child step is keyed `<run id>:custom_flow:child:<step id>`.
  - `seo-agent/app/news/dispatch.py`: each news job run is keyed `news:<job id>:<slot>`. Two dispatchers that read
    `slot_ran` in the same tick (two agent replicas, or a restart mid-tick) now start one run, not two.
- Tests (each failed on the old code and passes now):
  - `tests/test_flow_engine.py` `test_a_child_run_and_the_job_relay_carry_keys_from_their_run`: a custom flow's child
    carries its key, starting it again returns the same run, and the child's `run_job` call carries `<child run id>:gsc_sync_flow:run_job`.
  - `tests/test_news_flows.py` `test_two_dispatchers_in_the_same_tick_start_one_run`: two concurrent `dispatch_jobs`
    for one due slot leave one `news_job_flow` run.
  - `tests/test_flows.py`: the weekly fan-out test now checks each child's key.
- Agent suites (`test_flows`, `test_news_flows`, `test_custom_builder`, `test_flow_engine`, `test_execution`,
  `test_run_history`, `test_console`) pass; `ruff check` and `mypy` clean.
- Unchanged on purpose: retries themselves (row 5, held for the budget decision) and the 15-minute in-progress window
  of D-184. A job relay call that outlives that window can still run twice, as before.
- No migration, no web app change. Rollback: revert; calls go back to carrying no key.
