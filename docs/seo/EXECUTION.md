# Isolated execution: one Kubernetes pod per flow run (D-114)

With `FLOW_EXECUTION=kubernetes`, no flow, crew, agent or tool runs inside the web app or inside the agent service.
Every flow run gets a Kubernetes Job of its own, with one pod, which ends when the run ends. With
`FLOW_EXECUTION=local` (the default) runs execute in the agent service, as before: local development, and sites that do
not run on Kubernetes.

## What runs where

| Process | Image and command | Does |
|---|---|---|
| Web pods (`WEB_ROLE=web`) | `moks-cms`, `node server.js` | Pages, admin, public API. No background work |
| Worker pod (`WEB_ROLE=worker`) | `moks-cms`, `node server.js` | Scheduled publishing, the job queue, backups, and the agent's callbacks (crawls, syncs, feed fetches, media) |
| Execution manager | `moks-cms-runner`, `python -m app.main` | The agent's API and MCP, Ask the Blog, schedules, and one Job per queued run |
| Run pods | `moks-cms-runner`, `python -m app.runner` | One flow run each |
| Dispatcher CronJob | `moks-cms-runner`, `python -m app.trigger dispatch` | Asks the manager to start what is due |

Scheduled runs, runs started by hand, runs from MCP or an approval, runs started by another flow, built-in flows and
custom flows all take the same path. There is no second way to run one.

## A run, start to end

1. A kickoff records a row in `seo_flow_runs`: `queued`, `executor = kubernetes`. Nothing else happens in that process.
2. The manager (`app/execution/manager.py`) creates the Job `<flow>-<run number>` from the deployment's template: run
   #12 of `backup_flow` is Job `backup-flow-12`, its pod `backup-flow-12-xxxxx`. Run numbers are per flow and come from
   the database, so a run can never get two Jobs.
3. The pod (`app/runner.py`) claims the row (`queued → running`, once) and takes the flow + target advisory lock.
4. It loads the definition as it is now (custom flow and crew versions from the web app), runs the flow, and writes
   steps, log lines, model calls, state and result to the database as the run goes.
5. It records what it used (`definition`: release, crew versions, custom flow version) and its metric counts, then exits.
6. The manager adds the counts to its own `/metrics` and deletes the Job 30 s after it ends, so the log collector can
   read the last lines. Kubernetes' TTL (600 s) is the backstop.

The pod reads its inputs from the row. They are never put in the pod spec.

## How a run can end without finishing, and what it says

| What happened | Status and error |
|---|---|
| The flow failed | `failed`, the flow's own error |
| The flow's time limit (the workflow's own, else `SEO_FLOW_TIMEOUT_SECONDS`) | `timed_out`, "flow time limit …s reached" (or "waited …s for a slot" when it never got one); retried where its workflow allows. Before migration 0074 it is recorded as `failed` |
| Cancelled in the admin | `cancelled`. The pod notices within 5 s; it is deleted after 60 s if it has not stopped |
| SIGTERM: Job deadline, eviction, node drain | `failed`, "Kubernetes stopped its pod …" |
| Out of memory, crash, image pull failure, no node with room | `failed`, with that reason, recorded by the manager |
| The Job disappeared | `failed`, "its pod is gone …" |
| Kubernetes refused the Job (missing permission, invalid template) | `failed`, with Kubernetes' message |
| Kubernetes unreachable or a quota full | stays `queued` and is tried again |
| Still `queued` and untouched for `FLOW_QUEUE_MAX_WAIT_SECONDS` (default 3 h): no manager gave it a pod | `failed` (`lost`), "waited … in the queue and no pod started it"; its flow + target is free again. Only while still queued, never retried |
| The flow ended without raising but reported research_failed, research_insufficient, images_failed, failed_validation, unverified or incomplete | `failed` (`outcome`), so run history, metrics and alerts count it. images_partial, publish_refused and nothing_stored stay `succeeded` (see `SOFT_FAILED_OUTCOMES` in `app/runs.py`) |

A Job is never retried (`backoffLimit: 0`): a run that dies is rerun by hand, as before, because a retry could repeat
side effects. A workflow marked safe to run twice may be retried as a new attempt with a Job of its own (D-176,
"Workflows" below). A drafting run that is lost marks its draft `generation_failed`, so the review queue offers "regenerate".
One failed run touches no other.

## Duplicates

- One active run per flow and target (a unique index). A second request gets the first run back.
- `Idempotency-Key` on `POST /flows/{flow}/kickoff`: the same key returns the run it started, even after it ended.
- One Job name per run; one claim per row; the advisory lock for as long as the flow runs.

## Concurrency

- **AI & SEO → Settings → Agent limits → "Flow pods at once"** (`FLOW_MAX_CONCURRENT`). 0 = no limit. Runs over the
  limit stay `queued`.
- A run started by another run never waits for a slot: its parent holds a pod until it ends, so waiting could stop both
  for ever. The namespace's ResourceQuota is the hard ceiling and must leave room for those children.
- A queued run waiting for a slot or a node is not "stalled": the media job watchdog starts its clock when the pod does
  (`src/lib/media-gen/jobs.ts`). Reports keep their own two-hour cap.
- **Database connections:** each run pod uses up to 5 (pool 3, CrewAI persistence 1, the run's lock 1). Count them
  against the database role's limit before raising the limit. `SEO_AGENT_DB_POOL_MAX` changes the pool.
  Count the children too: they hold pods outside the limit. A worked count: behind PgBouncer in session mode every client
  connection holds one server connection, so the role's server connections must cover the web pods
  (pods × `DATABASE_POOL_MAX`), the agent service and (root runs + their children) × 5. With no limit, a burst of runs
  goes past that: their pods wait for a connection and fail with `PoolTimeout` (the run's error now says so and names
  this setting) or exit before recording anything (G-RUN-11, 2026-12-14). The execution manager logs
  `flow_pods_unlimited` once when the limit is 0.

## Workflows (D-176)

Every flow in `seo-agent/app/flows` SPECS is a **workflow**: the flow (its CrewAI class, input model and lock target)
plus a definition in `seo-agent/app/workflows/catalogue.py`. A flow with no definition gets the defaults, which are how
every flow ran before D-176. `GET /workflows` on the agent lists them all.

| Field (WorkflowDefinition) | Default | What it does |
|---|---|---|
| `version` | `"1"` | Recorded on each run (`workflow_version`). Bump it when the steps or outputs change meaning |
| `output_model` | none | A succeeded run whose outputs do not fit fails (`error_type` `output`) |
| `retry` | not retryable | `RetryPolicy(retryable=True)` once every step is safe to run twice; which failures retry (`on`); a cap in code |
| `timeout_s` | Agent limits → Flow run time limit | The run's limit, and its Job's deadline (plus the pod start time) |
| `max_concurrent` | no limit of its own | Runs of this workflow at once, all targets. The rest wait queued |
| `resources` | the Job template's | Requests and limits for the run pod's `flow` container |
| `credentials` | everything the template mounts | Only these groups (`llm`, `rag`); the database, callback token and settings key always |
| `subjects` | `topic_id(s)`/`candidate_id(s)`, `calendar_id(s)`, `article_id(s)`/`post_id(s)` in inputs and outputs | The run's `topic_ids` (topic candidates), `calendar_ids` (calendar items) and `article_ids` |
| `after` | none | Event triggers: start this workflow when a run of another ends (its dependencies) |

The registry checks the definitions when the service starts: an unknown flow, a cycle in the dependency graph, an
event that would start an approval-only or console-only flow, or an unknown kind of failure stops the service.

### Lifecycle

```
queued → running → succeeded | failed | timed_out | cancelled | paused_budget
                 ↘ retrying → queued (attempt + 1) → running → …        (retryable workflows only)
```

One row in `seo_flow_runs` is the whole execution: `attempt` of `max_attempts` (fixed when the run is recorded),
the earlier attempts in `attempts` (status, kind of failure, error, step, start, end, tokens, cost), `error_type`
(`error`, `outcome`, `timeout`, `lost`, `cancelled`, `budget`, `output`), `running_at` (first start) and `claimed_at`
(this attempt's start), `topic_ids` (topic candidates), `calendar_ids` (editorial calendar items; a flow that knows
both records both, so `calendar_ids @> array[<id>]` finds every run of an item), `article_ids`, and `trigger_run_id`
(the run whose end started it, or that a person retried). `trigger_run_id` is not `parent_run_id`: a parent is a
running run whose step started this one and waits for it; a trigger run has ended. A retrying run still holds its
flow + target: nothing else starts for it while it waits.

**Retries.** Agent limits → Automatic retries (0 = never, the default), First retry after, Longest wait between
retries. The wait doubles each time, ±20 % jitter. Only workflows marked retryable are retried; no existing flow is,
so nothing changes until a workflow opts in. A failed step, a lost pod (OOM, eviction, node gone, SIGTERM) and a time
limit can be retried; a failed result (`outcome`), a cancel and the budget never are. In isolated mode each attempt is
a Job of its own: `backup-flow-12`, then `backup-flow-12-retry1`; the Job's `backoffLimit` stays 0.

**Time limits.** A run over its limit ends `timed_out` (was `failed`), in the service or in its pod. A Job that reaches
its deadline with nothing more specific to say does too; a pod that never pulled its image or found a node is `failed`.

**Cancel and retry by hand.** Cancel stops a queued, running or retrying run. On the run page, **Retry now** starts a
retrying run's next attempt at once (`POST /flows/runs/{id}/retry`; for a failed, timed-out or cancelled run the same
call starts it once more as a new run, idempotency key `retry:<run id>`).

**Resume from failed stage (D-391).** A drafting chain that failed after its research finished is resumed from the
Calendar (admins, audited, one at a time): content_research_agent_flow runs with `resume: true`, computes the hash of
what it would research from (`app/flows/checkpoints.py`) and asks `POST /editorial/research/{calendarId}/checkpoint`.
With the same hash as the stored checkpoint (`seo_flow_checkpoints`, lineage `calendar:<id>`, stage `research`) it
reuses that brief with no model calls and ends `research_complete`, so draft_topic_flow follows as usual; otherwise
it records why (`outputs.checkpoint.reason`) and researches. Automatic retries are unchanged.

### Event triggers

```python
WorkflowDefinition("validate_calendar_topic_flow",
                   after=(EventTrigger(on="find_content_topics_flow", when=frozenset({"succeeded"}),
                                       inputs=lambda run: {"topic_ids": run["topic_ids"]}),))
```

When a run ends, its end and `events_pending = true` are written in one UPDATE. The process that ended it then starts
each waiting workflow with `triggered_by = event`, the ended run's correlation id, `trigger_run_id`, and the
idempotency key `event:<run id>:<workflow>`, and clears the flag. If that process died first, the execution manager
(every 10 s) or, in local mode, each agent's sweep fires them. Firing twice starts nothing twice. A workflow that
already has a run going for the same target waits: the flag stays set until that run ends and the event can start a
new one. A refused start (switched off, inputs that do not fit) is written to the ended run's log and not tried again.
A retrying run has not ended: its events wait for the last attempt.

### Idempotency, claims and concurrency

- Kickoffs: `Idempotency-Key` (API), `schedule:<schedule id>:<slot>` (schedules), `event:<run id>:<workflow>`
  (events), `retry:<run id>` (a person's retry). The key's run is returned, even after it ended.
- One active run per flow + target, `retrying` included (the unique index `seo_flow_runs_one_active`).
- Claims: `queued → running` once (one UPDATE); `retrying → queued` once per due attempt (`for update skip locked`).
- Runs at once: Flow pods at once (all workflows) and `max_concurrent` (per workflow) in the execution manager; in
  local mode a workflow's slots are advisory locks.

### Kubernetes metadata

Each Job carries the labels `seo-agent/run-id`, `seo-agent/flow`, `seo-agent/attempt`, `seo-agent/trigger` and the
annotations `seo-agent/workflow-version`, `seo-agent/correlation-id`, `seo-agent/run-number` (on the pod too).
Flows that only call the web app's own jobs (the D-170 SEO jobs, the D-171 queue flows, backups) declare no
credentials: their pods get neither `LITELLM_API_KEY` nor the moks-rag keys.

### Observability

- Every log line of a run has `run_id` and `correlation_id` (one id for a chain of workflows: children and event runs
  keep their starter's). The run's root span has `workflow.version`, `workflow.attempt` and `correlation_id`.
- Metrics: `seo_flow_runs_total{status}` gains `timed_out`; `seo_flow_retries_total{flow,error_type}`;
  `seo_workflow_events_total{workflow,outcome}`. The `SeoFlowRepeatedFailures` alert counts `failed|timed_out`.
- Langfuse is not deployed here (D-51); the run spans go to the OTel collector, so an OTel processor that forwards to
  Langfuse sees them.

### Before migration 0074

The agent asks once whether `seo_flow_runs` has the new columns (again every 30 s while it does not). Until the web app
has applied 0074, runs are recorded as before: no retries, no events, a time limit is `failed`.
Rollback of the columns: `src/db/rollback/0074_workflow_engine.down.sql`.

## Step idempotency (D-184)

A retried attempt (D-176) runs the flow from its first step, so a step that already notified someone or submitted a page
would do it again. A side effect that one run must do once goes through `SeoFlow.once(name, call)`:

- the call carries `Idempotency-Key: <run id>:<flow>:<name>`. The run id stays the same over a run's attempts and
  changes with a new run, so a retry does the side effect once and a rerun does it again;
- the web app (`src/lib/seo-agent/idempotency.ts`, table `seo_callback_requests`, migration 0081) does a callback with a
  key once per route and key. A repeat gets the first answer back; one that arrives while the first is still running
  gets 425 (the agent retries it); a first request whose process died is taken over after 15 minutes; an answer other
  than 2xx is not kept, so the next request does the work again; the same key with a different body is answered from
  the first request and logged;
- used for: report and site-report notifications, the backup report e-mail, the news desk's notifications, and the
  search-engine submission after a publish. The publish callback keeps its own key (the approval id);
- not used for calls whose body changes from one attempt to the next by design (a draft a crew writes again): those
  are upserts already;
- keys are removed with the run history's log lines (Run history → log retention), by the retention job.

## Configuration (the execution manager)

| Variable | Meaning |
|---|---|
| `FLOW_EXECUTION` | `local` (default) or `kubernetes`. Anything else stops the service at start |
| `FLOW_RUNS_NAMESPACE` | The namespace Jobs are created in |
| `FLOW_JOB_TEMPLATE` | A Job manifest with the pod spec; its container must be named `flow` |
| `FLOW_ENV_DIR` | The agent's ConfigMap mounted as files; every key is passed to each run pod |
| `FLOW_MAX_CONCURRENT` | See above |
| `FLOW_POD_START_SECONDS` (600) | Added to the flow's limit for the Job's `activeDeadlineSeconds` |
| `FLOW_JOB_KEEP_SECONDS` (30), `FLOW_JOB_TTL_SECONDS` (600) | Removal of finished Jobs |
| `SEO_AGENT_SECRETS_DIR` (run pods) | A mounted Secret whose keys are read as settings, so none is in the pod spec |
| `SEO_AGENT_CALLBACK_URL` | Must point at the worker's callback port, not at the web pods |

The manager sets `backoffLimit: 0`, `restartPolicy: Never`, `automountServiceAccountToken: false`, one pod per Job, and
the run's ids. Image, resources, volumes, security context, ServiceAccount and labels are the template's.

## Security

- The manager's ServiceAccount: `jobs` create, get, list, delete and `pods` get, list, in the runs namespace only.
  Give the runs namespace only the Secrets a run needs: whoever can create a Job there can mount them.
- Run pods have no Kubernetes token. Recommended in the runs namespace: Pod Security `restricted`, a default-deny
  NetworkPolicy with only the services above, a ResourceQuota and a LimitRange.
- Run pods are given LiteLLM's virtual key, never a provider key. The database password and the tokens are files.
  These credentials are long-lived: nothing in this stack issues short-lived ones.

## Web roles

`WEB_ROLE`: `all` (default), `web` or `worker` (`src/lib/web-role.ts`). A `web` deployment needs a `worker`. The worker
needs the same environment and cache bus as the web pods, so that what it publishes clears their caches.

## Releases and settings

- A run pod runs **the release the manager runs**: write the image's tag as `sha-{build}` in the template and the manager
  puts its own `GIT_SHA` there (CI pushes that tag with every release). With `:latest` a release would reach run pods at
  once, before the web app, its migrations and the manager have it.
- Run pods change no schema: the service prepares the article index and its own tables when it starts. After changing
  the embeddings model, restart the agent service; until then runs leave the index alone and say why.
- A setting marked "restart" applies to new runs at once (each pod is a fresh start) and to the service after its
  restart.

## Health

`GET /readyz` on the manager reports `execution` and, in `notes`, why isolated execution is not working (no
ServiceAccount token, missing variables, migration 0048 not applied, or the last reconcile error). Runs stay `queued`
until it works. They are never executed in the service instead.

## The image

`seo-agent/Dockerfile`: Ubuntu 26.04 LTS and uv pinned by digest, Python 3.13 by exact version, the locked production
dependencies, the two baked models, user 10001, no web server. CI builds and smoke-tests it on every pull request
(`scripts/smoke-runner-image.sh`) and releases `ghcr.io/mrjithendar/moks-cms-runner` when its code changed (D-117:
since then it is the only image with the agent, in `local` and `kubernetes` mode alike; the website image has none).
Dependabot proposes new digests; a new LTS or Python version is changed by hand.

## Turning it off

Set `FLOW_EXECUTION=local` on the agent and remove `WEB_ROLE` from the web app. Let runs that have pods finish first.
Rollback of the columns: `src/db/rollback/0048_flow_run_pods.down.sql`.
