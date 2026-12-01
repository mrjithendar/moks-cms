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
| The flow's time limit (`SEO_FLOW_TIMEOUT_SECONDS`) | `failed`, "flow wall-clock limit … reached" |
| Cancelled in the admin | `cancelled`. The pod notices within 5 s; it is deleted after 60 s if it has not stopped |
| SIGTERM: Job deadline, eviction, node drain | `failed`, "Kubernetes stopped its pod …" |
| Out of memory, crash, image pull failure, no node with room | `failed`, with that reason, recorded by the manager |
| The Job disappeared | `failed`, "its pod is gone …" |
| Kubernetes refused the Job (missing permission, invalid template) | `failed`, with Kubernetes' message |
| Kubernetes unreachable or a quota full | stays `queued` and is tried again |

A Job is never retried (`backoffLimit: 0`): a run that dies is rerun by hand, as before, because a retry could repeat
side effects. A drafting run that is lost marks its draft `generation_failed`, so the review queue offers "regenerate".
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
