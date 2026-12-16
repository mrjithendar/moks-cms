## The database pool exhaustion of 2026-12-14: what happened and what changed (Phase 02, G-RUN-11, 2026-12-16)

Phase 01 backlog row 10 (P1, owned by Phase 02). Read from the live run history (MCP `list_flow_runs`, read only) and
the deployment files in `jithendar.com/kubernetes` and `k8s-deployments`. Nothing in production was changed.

### What happened

Between 17:14 and 17:46 UTC on 2026-12-14, a batch of `validate_calendar_topic_flow` runs was started by hand within
a few minutes. Each chained on to `schedule_topic_flow`, `content_research_agent_flow`, `draft_topic_flow` and
`add_images_to_draft_flow`, whose `image_generation_flow` children run in pods of their own, so many run pods were
up at once. Read from `list_flow_runs` (failed runs started 17:00 to 18:00 UTC):

- Eight runs failed with `PoolTimeout: couldn't get a connection after 30.00 sec`: one validation (started 17:16),
  one scheduling, one research, two drafting and three image generation runs (the last started 17:40).
- Three more (two `add_images_to_draft_flow`, one `image_generation_flow`) ended "its pod exited with code 1 (Error)
  before it recorded a result" without ever reaching running. A run pod opens its pool at start-up
  (`build_container`, `pool.open(timeout=30)`) and exits when it cannot.
- Every `PoolTimeout` run failed 120 to 121 seconds after it started running. That matches PgBouncer's default
  `query_wait_timeout` (120 s) for a client waiting for a server connection; the PgBouncer settings in
  `k8s-deployments/deploy/minikube/postgres/cluster.yaml` do not override it. This is an inference from the timing,
  not something a log showed.
- Pods waited up to 6.5 minutes between being started and running (two drafting runs started 17:28 and 17:29 both
  began running at 17:34), which also points to contention.

### Why

- PgBouncer runs in session mode with `default_pool_size: 20` on each of its two pods, and role `jithendar` is limited
  to 50 server connections (`k8s-deployments`: `cluster.yaml`, `vars/mk4.tfvars` default `connection_limit`). In
  session mode every client connection holds one server connection.
- The web app holds up to `DATABASE_POOL_MAX` (5) per pod, 2 to 8 pods (`jithendar.com/kubernetes/35-autoscaling.yaml`).
  The agent service holds its own pools.
- Each run pod holds up to 5 (`app/runner.py`: pool 3, CrewAI persistence 1, plus the run's advisory-lock connection),
  and at least 3 from start-up.
- `FLOW_MAX_CONCURRENT` ("Flow pods at once") caps root runs only; it defaults to 0, no limit, and children are never
  counted. The live value could not be read here (the admin MCP does not expose the agent-limits group). The burst
  above is what an unlimited or high value allows. As an estimate from the configured maxima, not a measurement:
  ten run pods at 3 to 5 connections each, beside the web pods and the agent service, is more than the 40 server
  connections the two PgBouncer pods give the role.

### What changed in this PR

- `seo-agent/app/runs.py` `run_error_text`: a run that fails with `PoolTimeout` records what it means and which
  setting holds runs back, instead of the bare exception. Other errors are recorded as before. `error_type` stays
  `error`, so no retry policy starts because of it (automatic retries stay held, row 5).
- `seo-agent/app/execution/manager.py`: logs `flow_pods_unlimited` once per process when the limit is 0.
- `docs/seo/EXECUTION.md`: the connection count, worked through, under Concurrency.
- Tests: `tests/test_execution.py` `test_no_pod_limit_is_said_once_in_the_log`,
  `test_a_pool_timeout_says_which_setting_holds_runs_back`.
- No migration. Rollback: revert.

### For the owner (not done here)

Setting "Flow pods at once" is a production setting, so it is left to the owner. An estimate from the configured
maxima, not a measurement: with 2 web pods (10 connections) and the agent service (8), about 22 of the 40 server
connections are left for run pods, about 4 pods at 5 each. Children use those pods too but are not counted by the
limit, so 2 or 3 root runs at once is the range that fits. A higher limit needs a larger PgBouncer pool or role
limit, which is an infrastructure change. At its maximum of 8 web pods, the web app alone can hold all 40.
