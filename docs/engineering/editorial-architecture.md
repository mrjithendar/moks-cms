# Editorial platform architecture (as built)

Phase 01 audit, 2026-12-15. This document describes how the MOKS-CMS editorial platform works today, from a raw
content source to a published and re-verified article. It changes nothing. Its companions are
[editorial-workflow-inventory.md](editorial-workflow-inventory.md) (every flow, field by field) and
[editorial-gap-analysis.md](editorial-gap-analysis.md) (findings, root causes and the prioritized backlog).

## Evidence and scope

| Tag | Meaning |
|---|---|
| **code** | Read in the repository at the commits below. `file:line` references point at those commits. |
| **code, re-checked** | A finding read twice: once by the audit, then again line by line before it was written here. |
| **live** | Read from production through the site's MCP read tools (`list_flow_runs`, `get_flow_run`, `list_calendar`, `get_settings`, `get_llm_usage`) on 2026-12-15 around 14:40 UTC. No write or flow-start tool was used. |
| **unverified** | Could not be settled read-only (no cluster or database access). Each says why. |

Repositories and heads:

| Repo | Head | Role |
|---|---|---|
| `mrjithendar/moks-cms` | `693e9f6` | The CMS: Next.js web app (`src/`), the CrewAI service (`seo-agent/app/`), migrations (`src/db/migrations/`) |
| `mrjithendar/jithendar.com` | `4505387` | The deployment: Kubernetes manifests (`kubernetes/`), crewconfig export (`crewconfig/`), LiteLLM model list (`litellm/`) |
| `mrjithendar/moks-rag` | `bfc625e` | RAG API over Qdrant, LiteLLM server manifest, RAG eval CronJobs |
| `mrjithendar/k8s-deployments` | `dd71303` | Cluster infrastructure: Prometheus, Grafana, OTel, KEDA, database and Redis tenants |

Paths without a prefix are in moks-cms. `site:` is jithendar.com, `rag:` is moks-rag, `k8s:` is k8s-deployments.
`app/` is short for `seo-agent/app/`.

Existing docs this one builds on, rather than repeats: `docs/seo/ARCHITECTURE.md`, `docs/seo/FLOWS.md`,
`docs/seo/EXECUTION.md`, `docs/seo/DISCOVERY.md`, `docs/seo/EDITORIAL_AUTOMATION.md`, `docs/seo/CREWS.md`,
`docs/seo/SKILLS.md`, `docs/seo/CREWCONFIG.md`, `docs/CALENDARS.md`, `docs/OBSERVABILITY.md`, `docs/LLM_GATEWAY.md`,
`docs/RAG.md`. Several of them are out of date in places; [editorial-gap-analysis.md](editorial-gap-analysis.md)
section 12 lists where.

---

## 1. System context

```mermaid
flowchart LR
  subgraph Sources["Content sources"]
    NEWS[News feeds]
    DFS[DataForSEO]
    GSC[Search Console / GA4]
    X[X API]
    GIT[Git push via API key]
    PERSON[Person in the admin]
  end

  subgraph NS["Kubernetes namespace jithendar"]
    WEB["jithendar-com (WEB_ROLE=web)<br/>KEDA 2..8, serves readers and admin"]
    WORKER["jithendar-com-worker (WEB_ROLE=worker)<br/>1 replica: ticks, job queue,<br/>callback API :9465"]
    AGENT["seo-agent API :8080<br/>execution manager, schedules,<br/>MCP :8090"]
    DISP["CronJob seo-flow-dispatcher<br/>every minute"]
    RUN["Flow run Jobs<br/>one pod per run (app.runner)"]
    LAB["Lab Jobs and lab pool<br/>sandboxes and emulators"]
    CACHE[(Valkey page cache)]
  end

  PG[(PostgreSQL)]
  LLM["LiteLLM gateway<br/>(namespace rag)"]
  RAG["moks-rag API + Qdrant<br/>cms_content, seo_intel"]
  R2[(Cloudflare R2)]
  OBS["OTel collector, Prometheus,<br/>Loki (no Alertmanager)"]

  DISP -->|POST /schedules/dispatch| AGENT
  WORKER -->|POST /flows/:flow/kickoff| AGENT
  AGENT -->|creates| RUN
  RUN -->|HTTP callbacks, Bearer token| WORKER
  RUN --> LLM
  RUN --> RAG
  RUN --> LAB
  RUN --> PG
  WORKER --> PG
  WEB --> PG
  WEB --> CACHE
  WORKER --> LLM
  WORKER --> RAG
  WORKER --> R2
  Sources --> RUN
  GIT --> WEB
  PERSON --> WEB
  WEB --> OBS
  WORKER --> OBS
  AGENT --> OBS
```

Facts behind the diagram:

- **Web and worker** are one image with two roles (`src/lib/web-role.ts`). `WEB_ROLE=web` serves pages only;
  `worker` runs the background loops and the agent's callback listener; `all` (the default) does both
  (`src/instrumentation.ts:69-79`, code, re-checked). Production runs `jithendar-com` with `web` under KEDA 2..8 and
  `jithendar-com-worker` with `worker`, 1 replica, RollingUpdate `maxSurge 1` (`site:kubernetes/30-jithendar-com.yaml`,
  worker block around lines 328-420; `site:kubernetes/35-autoscaling.yaml:30,34`).
- **seo-agent** is a separate Deployment, image `moks-cms-runner`, `python -m app.main`, 1 replica
  (`site:kubernetes/seo-agent-40-seo-agent.yaml:339-404`).
- **Flow runs** execute as one Kubernetes Job per run when `FLOW_EXECUTION=kubernetes`
  (`site:kubernetes/seo-agent-40-seo-agent.yaml:24`; template at `:277-335`). **live:** every run listed on
  2026-12-15 had `executor: kubernetes`.
- **The dispatcher** is the only CronJob in the namespace. It replaced 15 per-flow CronJobs; all flow timing now lives
  in the database table `seo_flow_schedules` (`site:kubernetes/seo-agent-60-dispatcher.yaml:1-27`).
- **LiteLLM** is the single model gateway for chat, vision and image models (`docs/LLM_GATEWAY.md`;
  `src/lib/llm/client.ts`, `app/llm_gateway.py`). Two paths can bypass it; see gap analysis G-AI-2.
- **moks-rag** serves `cms_content` (articles) and `seo_intel` (search intelligence) collections
  (`rag:deploy/k8s/rag-api/rag-api.yaml:42-53`). The agent indexes articles only through moks-rag since D-119
  (`app/rag_index.py:1-6`).

---

## 2. Where state lives

The editorial tables are created by raw SQL migrations and read with `db.execute(sql…)`; they are not in
`src/db/schema.ts` (code).

| Table | Holds | Created in |
|---|---|---|
| `seo_topic_candidates` | Discovered topics, validation status, claims | 0069, status CHECK widened in 0075, 0089, 0090 |
| `seo_editorial_calendar` | One row per planned article: dates, brief, four state systems, approval, publish backoff, trash | 0011, changed in 0020, 0034, 0068, 0078, 0086, 0090 |
| `seo_calendar_events` | Pipeline history of each calendar item | 0068 |
| `seo_lifecycle_events`, `seo_publications` | Lifecycle transitions; publication attempts (one active per item, one live per post) | 0078, index recreated in 0095 |
| `seo_drafts`, research and draft image tables | Drafts, research briefs, image plans | 0076 and earlier |
| quality runs, `seo_quality_checks`, `seo_visual_audits` | Editorial and visual quality checks | 0077 |
| `seo_post_reverify` | Re-verification of published Lab examples | 0094, 0096 |
| `seo_callback_requests` | Idempotency replay for agent callbacks | 0081 |
| `seo_flow_runs` | One row per flow run: status, outcome, state, attempt, executor, parent, subjects | agent migrations |
| `seo_flow_schedules` | Cron rows the dispatcher fires | 0037, changed in 0046, 0054, 0075, 0082, 0087, 0094 |
| `seo_llm_usage` | Per-call model ledger with run and agent | agent |
| `setting` | Editorial settings, one JSON value per key | web |
| `seo_agent_settings` | Agent settings saved in the admin; they override env vars | agent (`app/admin_settings/store.py:5`) |

### 2.1 Four state systems on one calendar row (code)

1. **Legacy `status`**: suggested, approved, drafting, in_review, published, dropped. No CHECK constraint. Derived
   from `pipeline_state` (`src/lib/editorial/calendar-status.ts:307-356`) but also written directly by
   `reconcileCalendar`, `enterCalendar`, `startDrafting` and migration 0095.
2. **`pipeline_state`** (D-148): 15 states, no CHECK constraint, moved by `moveTo` with a compare-and-set on the
   caller's own `from` list (`src/lib/editorial/pipeline.ts:36-55,122-148`).
3. **Five lifecycle fields** (D-181): topic, validation, draft, asset and publication state, each with a CHECK
   constraint and a transition table (`src/lib/editorial/lifecycle.ts:28-131`). Automation writes that break the
   order are stored anyway with a warning (`lifecycle.ts:326-348`).
4. **Topic status** on `seo_topic_candidates` plus `validation_status`, folded by the UI into 19 stages
   (`src/lib/editorial/topic-lifecycle.ts:22,125-150`).

There is no version column for optimistic locking on any of these tables.

```mermaid
stateDiagram-v2
  [*] --> topic_new: discovery or a person
  topic_new --> topic_valid: validate_calendar_topic_flow
  topic_new --> topic_invalid
  topic_valid --> scheduled: schedule_topic_flow commit (cap 5 per request)
  scheduled --> article_research: content_research_agent_flow
  article_research --> research_failed
  article_research --> article_drafted: draft_topic_flow
  article_drafted --> images: add_images_to_draft_flow
  images --> ready_for_review
  ready_for_review --> content_validated: quality approval (if enabled)
  content_validated --> scheduled_post: approval and publishing policy
  scheduled_post --> published: publishDue, publish_flow
  published --> reverified: reverify_published_flow (hourly)
  article_drafted --> generation_failed
  published --> content_validated: unpublish (D-295)
```

The state names above are simplified for reading; the exact list is `pipeline.ts:36-52`.

---

## 3. Execution lifecycle, raw source to published article

```mermaid
sequenceDiagram
  autonumber
  participant D as Dispatcher CronJob
  participant A as seo-agent
  participant J as Run Job pod
  participant W as Web worker (callbacks, ticks)
  participant L as LiteLLM
  participant P as PostgreSQL
  participant H as Human reviewer

  D->>A: POST /schedules/dispatch (every minute)
  A->>J: find_content_topics_flow (hourly row)
  J->>W: GET discovery plan, POST x / dataforseo, read seo-signals
  J->>J: news ingest inside the run, embedding merge
  J->>W: POST discovery candidates, finish
  W->>P: insert seo_topic_candidates
  J->>W: same run (KAN-239): claim up to 30 new topics (SKIP LOCKED, 30 min lease)
  J->>L: Editorial Strategist agent
  J->>W: POST validation result (invalid / held / failed: Calendar → Invalid topics)
  A->>J: event: validate_calendar_topic_flow (only for topics the run left)
  A->>J: event: schedule_topic_flow (also every 30 min, schedule-topics, skipped when nothing waits or paused)
  J->>W: candidates, deterministic rank, commit (max 5)
  W->>P: calendar item, events, topic scheduled
  W->>A: kickoff content_research_agent_flow (draftScheduled)
  J->>L: Editorial Researcher (+ web search, + Lab research)
  J->>W: POST research
  A->>J: event: draft_topic_flow
  J->>L: Writer, gap research, verify (Lab, link check)
  J->>W: save draft
  A->>J: event: add_images_to_draft_flow
  J->>W: image plan, then W starts image_generation_flow runs
  W->>W: editorialTick: advanceReady, quality poll
  W->>A: quality runs (visual_auditor, editorial_quality) when enabled
  H->>W: approve (requireApproval), Git items skip this
  W->>W: publish tick: publishDue at the slot
  W->>A: kickoff publish_flow (publication:id)
  J->>W: claim, publish, verify (40/30/60 s)
  W->>P: post live, revision, publications, audit_log
  D->>A: reverify-published-posts (hourly at :17)
```

Step by step, with the code that does it:

| # | Step | Started by | Work | Writes |
|---|---|---|---|---|
| 1 | Discovery | DB schedule `find-content-topics`, `0 * * * *` (migrations 0075, 0082); manual run | `app/flows/find_content_topics.py`: plan, X, DataForSEO, news ingest, SEO signals, embedding merge, store | `seo_topic_candidates`, `news_runs` |
| 2 | Validation | Event after discovery when topics wait (`topic-flows.ts:161-165`); manual; a person's new topic | Editorial Strategist agent (`app/flows/validate_calendar_topic.py:91-98`) | `validation_*` on candidates |
| 3 | Ranking and scheduling | Event after validation or discovery; manual | Deterministic fixed-weight rank, commit up to 5 per request under advisory lock (`topic-flows.ts:613-837`) | New calendar item, events, topic `scheduled` |
| 4 | Research | `draftScheduled` right after commit (`topic-flows.ts:847-863`); tick `startDueDrafts` (batch 20); Generate | Editorial Researcher agent with RAG grounding, optional web search and Lab research | Research brief |
| 5 | Writing | Event on `research_complete` | Writer agent, gap research, Lab verification, link check, provenance | `seo_drafts`, post draft |
| 6 | Images | Event on `draft_ready` | Image plan; the web app starts `image_generation_flow` jobs; Visual crew prompts and reviews | Media jobs, draft images, `asset_state` |
| 7 | Quality | `startQualityRun` when the quality setting is on (`quality/service.ts:82-111`) | `visual_auditor_flow`, `editorial_quality_flow` | Quality checks |
| 8 | Approval | A person (`approvePublication`, `approveQuality`) | Seven publication requirements (`eligibility.ts`) | Approval columns, `audit_log` |
| 9 | Scheduling | `actOnPolicy` / `actOnGit` / `scheduleAutomatically` (`pipeline.ts:461-600`) | Slot from limits and times | `post.status=scheduled` |
| 10 | Publication | Publish tick every 30 s (`posts.ts:626-659`, `publication.ts:623-667`) | `publish_flow` or inline when the agent is absent | Post, revision, publication attempt |
| 11 | Verification | `publish_flow` verify, or `publicationSweep` | Live-page check, 3 tries | Publication verify state, email on final failure |
| 12 | Re-verification | DB schedule `17 * * * *` (migration 0094) | Re-runs Lab commands on one due post | `seo_post_reverify` |
| 13 | Feedback | Manual or an admin-created schedule | Trains the topic model from outcomes | `seo_topic_outcomes`, `seo_topic_models` |

Side entries that skip steps 1-3:

- **News.** `news_job_flow` posts selected clusters to `/news/schedule-calendar`. `newsScheduleToCalendar`
  (`src/lib/news/callbacks.ts:172-260`, code, re-checked) creates the calendar item and calls `draftOrDefer`
  straight away. It applies no validation, no ranking and no per-run cap.
- **Git push.** `PUT /api/v1/posts/by-path/...` accepts scope `posts:draft` or `posts:write`
  (`src/app/api/v1/posts/by-path/[collection]/[slug]/route.ts:18`). `pushPostFile` creates the post and calls
  `enterCalendar` (`src/lib/post-files.ts:118-140`), which puts it at `in_review` with the topic counted as
  validated. Git items skip the approval requirement (`pipeline.ts:415-424`, `eligibility.ts:253-254`, D-223) and are
  scheduled whatever the publishing policy (`pipeline.ts:584-600`). All code, re-checked.
- **Other topic sources** that add calendar ideas: `content_ideas_flow`, `x_topic_spikes_flow`, `ask_gaps_flow`,
  `seo_strategist_flow`, `news_ingest_flow`, and a person adding a topic.

---

## 4. Triggers and schedules

Five things start work. A flow whose own schedule is disabled can still run through one of the others.

| Trigger | Mechanism | Examples |
|---|---|---|
| DB schedule | `seo_flow_schedules` row; dispatcher claims a slot with a conditional UPDATE, key `schedule:<id>:<slot>`, catch-up 60 min, latest missed slot only (`app/schedules.py:58-139`) | discovery hourly, reverify hourly, report, pipelines |
| Pipeline step | `custom_flow` runs its steps as child runs (`app/flows/custom.py:547`) | `daily_search_pipeline` runs gsc_sync, ga4_sync, promotion |
| Event | `events_pending` set when a run ends; swept every 10 s by the execution manager; key `event:<run>:<workflow>` (`app/workflows/events.py:66`) | discovery → validate → schedule; research → draft → images |
| Web worker | `seoTick` from SEO settings (`src/lib/seo-intel/jobs.ts:354-440`), queue flows when jobs are due (`src/lib/queue-flows.ts`), editorial tick, quality runs | job flows, queue flows, research kickoff, publish |
| Person or MCP | Run now, Generate, approval; MCP kickoff allowlist (`app/flows/__init__.py:188`) | optimize, Regenerate, manual validation |

### 4.1 Git schedules versus database schedules

The database is authoritative at run time: the dispatcher reads only `seo_flow_schedules`. Git
(`site:crewconfig/schedules/schedules.yaml`, 16 rows) is imported after each deploy with the `skip` policy, so any
admin edit made after the last import wins, and built-in rows are never removed by an import
(`src/lib/crewai/bundle/import.ts:26-43`; `site:.github/workflows/crewconfig.yml:80`). Code.

| Source | Rows |
|---|---|
| Built-in rows from migrations | 0037 seeded 15; 0054 deleted 3 news rows; 0075 renamed `editorial_selection_flow` to `schedule_topic_flow` and added `find-content-topics`; 0082 made discovery hourly; 0087 deleted `new_article_flow`; 0094 added `reverify-published-posts` |
| Git, enabled | ask-gaps, content-ideas, report-weekly, report-monthly, website-full-backup (Asia/Kolkata), and three pipelines: daily-search-pipeline, weekly-seo-pipeline, weekly-index-pipeline |
| Git, disabled | gsc-sync, ga4-sync, tech-audit, internal-linking, promotion, reindex, seo-ml, weekly-recommendations. These still run as pipeline steps. They are not unused. |
| In the DB but not in Git | find-content-topics, reverify-published-posts |

**live:** the run history of 2026-12-15 shows discovery at every hour, reverify at :17, and outcomes, auto_links,
rag_sync and search_submission around 09:00 UTC. The actual rows of `seo_flow_schedules` were not readable
(unverified: no database access, and the MCP has no schedule tool).

### 4.2 Web worker loops

`startWorker` (`src/lib/scheduler.ts:195-203`) runs five non-reentrant loops in each process whose role is not `web`.

| Loop | Interval | Work |
|---|---|---|
| publish | 30 s | `publishDuePosts`, `publishDue` |
| worker | 30 s | job queue (10), queue flows, `editorialTick`, `seoDraftTick`, `seoScheduleTick` (every 5 min), retention, external calendar sync |
| backups | 15 s | backup worker |
| media_generation | 10 s | media jobs |
| content_export | 15 s | exports |

`editorialTick` (`pipeline.ts:698-736`) runs in order: link topics, return undated items, `startDueDrafts` (20),
quality poll, `advanceReady` (3 passes), lifecycle sync (200), publish requests (20), publication sweep, stuck alerts.

The loops are guarded per process only (`globalThis`). In production one worker pod runs them; two can overlap
during a rolling update (`maxSurge 1`), and any `WEB_ROLE=all` deployment would add more. See G-RUN-6.

---

## 5. Flow execution model (seo-agent)

| Concern | Behaviour | Where |
|---|---|---|
| Catalogue | 55 flows in `SPECS`: 14 job relays, 7 queue drains, 34 hand-written | `app/flows/__init__.py:111-177` |
| Kickoff policy | `publish_flow` only by approval or publication; `crew_test`/`skill_test` only manual; `new_article_flow` retired; only `CRON_FLOWS` may be scheduled | `app/flows/__init__.py:187-213` |
| Idempotency | Idempotency-Key returns the existing run; `self.once` keys each side-effecting step | `app/runs.py:752-755`; `app/flows/base.py:162-183` |
| Concurrency | Unique partial index on (flow, target) for active runs, plus an advisory lock for the whole run; a second run ends `cancelled` | `app/runs.py:1-43,1255-1261` |
| Global limit | `FLOW_MAX_CONCURRENT` 0 = unlimited; only reverify sets `max_concurrent=1` | `app/config.py:252` |
| States | queued, running, retrying → succeeded, failed, cancelled, paused_budget, timed_out | `app/runs.py:74-79` |
| Outcome mapping | Only `generation_failed`, `publish_failed`, `verify_failed`, `report_mismatch`, `failed` make a run fail; every other outcome is `succeeded` | `app/runs.py:93` (code, re-checked) |
| Time limit | `SEO_FLOW_TIMEOUT_SECONDS`, code default 1800 s; production 2700 s. No workflow sets its own | `app/config.py:244`; `site:…/seo-agent-40-seo-agent.yaml:58`; **live:** a run timed out with "flow time limit 2700s reached" |
| Automatic retry | `FLOW_RETRY_ATTEMPTS` default 0; only `find_content_topics_flow` and `schedule_topic_flow` are retryable; 60 s backoff doubling to 1 h | `app/workflows/retry.py`; `app/workflows/catalogue.py:207-226` |
| In-step retry | 3 attempts on transient HTTP errors | `app/flows/base.py:62-77` |
| Isolated execution | Leader-locked execution manager ticks every 2 s, one Job per run, pod DB pool 3 + 1, Job deadline = limit + 600 s | `app/execution/manager.py` |
| Recovery | `recover` fails orphaned local rows every 60 s, but skips isolated rows | `app/runs.py:1002-1028` (code, re-checked) |
| Drafts on loss | `_draft_failed` marks the draft `generation_failed` for optimize, research and draft runs | `app/runs.py:1053-1062` |

---

## 6. AI layer

All model access is meant to go through LiteLLM aliases defined in `site:litellm/models.json`:
`cms-claude-sonnet-latest`, `ops-claude-haiku-latest`, `moks-cms-quality`, `moks-cms-image`,
`ops-gpt-prompt-review`. Production maps the editorial writer and reviewer to `moks-cms-quality`
(`site:…/seo-agent-40-seo-agent.yaml:56`).

### 6.1 Crews (CrewAI `CrewDef`, `app/crews/`)

| Crew | Agents | Used by |
|---|---|---|
| optimization | analyst, editor, reviewer | `optimize_article_flow` |
| report | analyst, site_analyst | `report_flow` |
| promotion | copywriter, strategist | `promotion_flow`, `content_ideas_flow` |
| visual | art_director, prompt_engineer, reviewer, librarian, infographic_writer, diagram_writer | `image_generation_flow`, `video_generation_flow` |
| news | retired | removed in D-365 (G-DUP-5); its agents stay listed so stored skills stay valid |
| custom | admin-defined, 1-8 agents | `custom_flow` steps |

Common run path: sequential process, no delegation, no code execution, `max_retry_limit=1`, per-run token cap
`CREW_MAX_TOKENS_PER_RUN` (code 150000, production 300000) checked before each CrewAI call, crew wall clock
`CREW_TIMEOUT_SECONDS` (code 600, production 1200) (`app/crews/common.py`).

### 6.2 Phase 3 agents (`app/agents/catalogue.py`, run by `run_agent`)

| Agent | Tier | Used by |
|---|---|---|
| researcher | primary | `content_research_agent_flow`, gap research in `draft_topic_flow` |
| strategist | primary | `validate_calendar_topic_flow` |
| writer | primary | `draft_topic_flow` |
| seo_strategist | primary (variant) | `seo_strategist_flow` |
| quality_reviewer | primary | `editorial_quality_flow` |
| visual_auditor | vision | `visual_auditor_flow` |
| performance_analyst | fast classify, primary deep | `content_performance_audit_flow` |

### 6.3 Skills and tools

- **Packaged skills** (D-177, `app/data/skills/`, assignments in `app/data/skill_assignments.yaml:15-55`): ten,
  every one assigned. Caps: 6 skills and 20,000 characters per agent (`app/crews/skills.py:61-64`).
- **Admin skills** (D-96, `src/lib/seo-agent/skills.ts:93-410`). The six that targeted the dead news crew were removed in D-365 (G-DUP-6).
- **Tools** are allowlisted per agent: vector search, read article, allowlisted docs fetch, GSC queries, release
  versions, style guide, capture output, web search and official site (when web search is on), Lab research (when
  `SEO_LAB_RESEARCH_CREW` is set).

### 6.4 Lab

`SEO_LAB_VERIFICATION_ENABLED=true` in production. `draft_topic_flow` runs article commands in sandbox Jobs;
`reverify_published_flow` re-runs them hourly; Lab research runs a coding agent in a Job whose model base URL is
`SEO_LAB_RESEARCH_LLM_BASE_URL` (`app/execution/lab.py:1431-1432`). The lab pool deploys 15 emulator Deployments, of
which the agent is configured to use 13 (`site:kubernetes/seo-agent-55-lab-pool.yaml`; `seo-agent-40:144`).

---

## 7. Internal callback API

The agent never writes editorial tables through the web app's public API. It calls the worker's listener on port
9465 under `/internal/seo-agent`, with `Authorization: Bearer` and the shared `SEO_AGENT_CALLBACK_TOKEN` (32
characters or more) (`src/lib/seo-agent/internal-server.ts:30-269`). Callbacks with an Idempotency-Key are replayed
from `seo_callback_requests` (`internal-server.ts:244-252`, migration 0081). The web app starts flows with
`POST {SEO_AGENT_URL}/flows/{flow}/kickoff`, 15 s timeout, with a W3C traceparent (`src/lib/seo-agent/client.ts:63-100`).

Some flows read or write Postgres directly instead of through callbacks: `seo_ml_flow` and `seo_intel_sync_flow`
(`ml_store`), `internal_linking_flow` (related scores).

---

## 8. Observability

| Signal | What exists | Gaps (details in the gap analysis) |
|---|---|---|
| Logs | JSON lines from web (`src/lib/log.ts`) and agent; Alloy ships them to Loki | — |
| Metrics | Web on :9464 (`moks_editorial_*` counters and gauges, `src/lib/metrics.ts:335-489`); agent on :8080 (`seo_flow_runs_total` and others, `app/metrics.py`) | Validation counter never exported; topics gauge misses three statuses; no metric for dispatch failures or LLM budget |
| Traces | OTel from web, worker and agent to the collector, then Jaeger | Crew spans reach Langfuse only for agent roots, and Langfuse is off |
| Alerts | 21 editorial rules generated in `docs/seo/alerts-for-minikube-repo.yaml` | None of them is applied in `k8s:…/prometheus/files/alerts.yml`, and no Alertmanager delivers any alert |
| Email | Final live-check failure; stuck items (off) | No notice for failed research, drafting, validation or publishing |
| Run history | `seo_flow_runs`, step rows, transcripts, `seo_llm_usage` | Failures recorded as `succeeded` (G-EV-1) |

---

## 9. Configuration precedence

For the agent, the effective value of a setting is: a value saved in the admin (`seo_agent_settings`), else the
environment variable from the ConfigMap, else the code default (`app/admin_settings/store.py:5`). For the web app,
editorial behaviour comes from the `setting` table (keys `editorial_automation`, `editorial_ranking`,
`editorial_discovery`, `editorial_validation`, `editorial_research`, `editorial_quality`, `editorial_images`,
`editorial_stuck_alerts`). Schedules come from `seo_flow_schedules`, with Git as a seed only. The drift between these
layers is in [editorial-gap-analysis.md](editorial-gap-analysis.md) section 11.

---

## 10. Live snapshot (read-only, 2026-12-15)

These figures were read through the MCP read tools and are kept here as the baseline for later phases.

| Area | Reading |
|---|---|
| Executor | Every listed run ran as a Kubernetes Job |
| Discovery | Hourly runs. Of the last 50 (Dec 13 13:00 to Dec 15 14:00 UTC), 5 found topics; about 9 to 10 topics were created in the last 24 h. Most runs end "nothing_found" because no source is due (news and ideas every 60 min, X every 360, DataForSEO and GSC every 1440). X is always skipped: no queries or locations are set |
| Chain | About hourly: schedule_topic (event) → content_research (recorded as `manual`) → draft_topic (event, 200-430 s, $0.38-0.70 per run) → add_images (event) → 3 image_generation runs |
| Failures seen | A cluster of database pool timeouts across five flows on Dec 14 17:16-17:41 UTC with pods lost; draft_topic failures (focus keyword missing from title, missing source references, "draft is superseded"); researcher output cut at 8192 tokens on Dec 9-13 (the setting is now 16000); news dispatch SSL errors Nov 27-28; one custom pipeline timed out at 2700 s on Dec 6; image runs failed when the reviewer rejected every image |
| Queue | No queued runs at the time of reading |
| Editorial settings | Policy `approval`, approval required, not paused, 5 per day, 35 per week, 120 min gap, slots 09/12/15/18/21; ranking `maxPerRun` 1; validation on with "pass when no data" and no thresholds; quality **off**; stuck alerts **off**; research min sources 1 (news 2), researcher max tokens 16000, web search on |
| Calendar, Dec 1-31 | 53 items: 21 published; 29 in review (18 of them waiting for approval at content_validated); 2 with legacy status drafting while `pipeline_state` is `validation_failed`; 1 approved while `pipeline_state` is `research_failed`; 2 overdue |
| LLM spend, last 7 days | Crews on the Sonnet alias: 1,624 calls, 33.2 M tokens, $51.70; prompt review $1.11; visual metadata $0.72. Key `jithendar-agent` $70.80 with no maximum. Team `jithendar.com` $84.32 of a $100 budget with **no reset period** |
