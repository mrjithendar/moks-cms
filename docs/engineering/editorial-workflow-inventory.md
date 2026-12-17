# Editorial workflow inventory

Phase 01 audit, 2026-12-15. One entry per flow, crew, agent, skill, tool, scheduled job and web loop that the editorial
platform runs. Architecture and diagrams are in [editorial-architecture.md](editorial-architecture.md); findings and
the backlog are in [editorial-gap-analysis.md](editorial-gap-analysis.md).

Evidence tags are the same as in the architecture document: **code**, **code, re-checked**, **live** (read-only MCP
reads on 2026-12-15) and **unverified** (with the reason). `app/` is `seo-agent/app/`; `site:` is jithendar.com.

## How to read an entry

- **Trigger** uses: S = DB schedule row; P = step of a Git pipeline (`custom_flow`); E = event after another flow;
  W = web worker or web action; M = a person (Run now, Generate, Approve); MCP = in the MCP kickoff allowlist.
- **Lock** is the FlowSpec target: one active run per (flow, target).
- **Failure** says which outcomes mark the run `failed`. Every outcome not in `FAILED_OUTCOMES` (`app/runs.py:93`)
  ends `succeeded`, so a "soft" failure such as `research_insufficient` looks green in run history.
- **Retry** is the automatic retry from the workflow definition. Every flow also retries transient HTTP errors three
  times inside a step (`app/flows/base.py:62-77`). With production defaults only two flows retry automatically.
- **Resources**: all run pods share one template, 250m/768Mi requested, 1 CPU/1280Mi limit, and one wall clock of
  2700 s (`site:kubernetes/seo-agent-40-seo-agent.yaml:58,277-335`). No flow declares its own. Durations and costs
  are given only where the live run history showed them; otherwise "not measured".
- **Tables** written through web callbacks are listed by the web module that owns them. Job relay flows own no tables
  in the agent; the web job behind each was not traced table by table (unverified).

---

## 1. Summary of all 55 flows

| # | Flow | Trigger | Frequency | LLM | Auto retry | Seen live 2026-12-15 |
|---|---|---|---|---|---|---|
| 1 | gsc_sync_flow | S (disabled in Git), P daily-search / weekly-seo, M, MCP | daily via pipeline 06:10 UTC except Mon; Mon via weekly pipeline | no | no | not in the 50 runs read |
| 2 | ga4_sync_flow | S (disabled in Git), P, M, MCP | as gsc_sync | no | no | not in the 50 runs read |
| 3 | tech_audit_flow | S (disabled), P weekly-seo, M, MCP | Mon 06:10 via pipeline | no | no | yes, a 503 failure in history |
| 4 | recommendations_flow | M only | none | optional (web) | no | no |
| 5 | keywords_refresh_flow | W seoTick, M | daily, GSC hour + 1 | no | no | not in window |
| 6 | outcomes_flow | W, M | daily ~09 UTC | no | no | yes, 09:00 |
| 7 | retention_flow | W, M | daily ~02 UTC | no | no | not in window |
| 8 | drafts_digest_flow | W, M | weekly | no | no | not in window |
| 9 | auto_links_flow | W, M | weekly setting | no | no | yes, 09:00 |
| 10 | link_check_flow | W, M | weekly | no | no | not in window |
| 11 | dataforseo_keywords_flow | W, M | daily, GSC hour + 2 | no | no | not in window |
| 12 | serp_ranks_flow | W, M | weekly | no | no | not in window |
| 13 | backlinks_flow | W, M | weekly | no | no | not in window |
| 14 | ai_visibility_flow | W, M | weekly | yes (web) | no | not in window |
| 15 | search_submission_flow | W queue | when `seo_submit` jobs are due | no | no | yes |
| 16 | rag_sync_flow | W queue | when `rag_sync` jobs are due | no (rag-api embeds) | no | yes |
| 17 | report_data_flow | W queue | when `report` jobs are due | no | no | not in window |
| 18 | report_email_flow | W queue | when `report_email` jobs are due | no | no | not in window |
| 19 | alt_text_flow | W queue | when `media_alt_text` jobs are due | yes (web vision) | no | not in window |
| 20 | content_export_flow | W queue | when export jobs are due | no | no | not in window |
| 21 | seo_backfill_flow | W queue | when `seo` jobs are due | no | no | not in window |
| 22 | weekly_recommendations_flow | S (disabled), P weekly-seo, M | Mon 06:10 via pipeline | children do | no | yes, ReadTimeout and a logging KeyError in history |
| 23 | optimize_article_flow | F from weekly, M Regenerate, MCP | per fan-out | yes | no | not in window |
| 24 | internal_linking_flow | S (disabled), P weekly-seo, M, MCP | Mon via pipeline | no | no | not in window |
| 25 | content_research_agent_flow | W calendar, W news, M, MCP | per calendar item | yes | no | yes, about hourly (recorded as `manual`) |
| 26 | draft_topic_flow | E | after research | yes | no | yes, 200-430 s, $0.38-0.70 |
| 27 | add_images_to_draft_flow | E | after draft | indirect | no | yes |
| 28 | publish_flow | approval or publication only | per publication | no | no | not in window |
| 29 | reindex_flow | S (disabled), P weekly-index, M | Sun 03:17 via pipeline | no | no | yes, "interrupted by restart" in history |
| 30 | ask_gaps_flow | S | Mon 04:30 UTC | unverified (web) | no | not in window |
| 31 | report_flow | S weekly and monthly, F, M, MCP | Mon 08:00; 2nd of month 08:00 | yes | no | yes, a number-check failure in history |
| 32 | seo_ml_flow | S (disabled), P weekly-index, M | Sun via pipeline | optional | no | not in window |
| 33 | seo_intel_sync_flow | P weekly-index, M | Sun via pipeline | no | no | not in window |
| 34 | rag_reindex_flow | M (Settings) | none | no | no | no |
| 35 | x_topic_spikes_flow | W, M | daily if an hour is set | no | no | not in window |
| 36 | backup_flow | S website-full-backup (Git, IST), M | daily 02:00 Asia/Kolkata | no | no | yes, a stall in history |
| 37 | image_generation_flow | W media jobs, M | per job | yes | no | yes, 3 per article; "reviewer turned every image down" failures |
| 38 | video_generation_flow | W, M | per job | yes | no | no |
| 39 | promotion_flow | S (disabled), P daily-search / weekly-seo, M | daily via pipeline | yes | no | not in window |
| 40 | content_ideas_flow | S | Tue 05:20 UTC | yes | no | not in window |
| 41 | find_content_topics_flow | S | hourly | embeddings; optional news labels | **yes** | yes, every hour |
| 42 | reverify_published_flow | S | hourly at :17 | no | no | yes, always `nothing_due` |
| 43 | validate_calendar_topic_flow | E, M | after discovery | yes | no | yes, roughly hourly |
| 44 | schedule_topic_flow | E, S (renamed row), M | after validation | no | **yes** | yes, roughly hourly |
| 45 | visual_auditor_flow | W quality run | per quality run | yes (vision) | no | no (quality is off live) |
| 46 | editorial_quality_flow | W quality run | per quality run | yes | no | no (quality is off live) |
| 47 | editorial_feedback_flow | M, S if a row exists | unverified | no | no | not in window |
| 48 | seo_strategist_flow | M | none | yes | no | no |
| 49 | content_performance_audit_flow | M | none | yes | no | no |
| 50 | news_job_flow | F news dispatcher, M, MCP | per `news_jobs` row cron | yes | no | SSL errors Nov 27-28 in history |
| 51 | news_ingest_flow | M | none | no | no | no |
| 52 | news_train_flow | M Retrain now | none (schedule removed in 0054) | bootstrap only | no | no |
| 53 | crew_test_flow | M only | none | yes | no | no |
| 54 | skill_test_flow | M only | none | yes | no | no |
| 55 | custom_flow | S pipelines, M | daily-search, weekly-seo, weekly-index | per step | no | yes, one timed out at 2700 s on Dec 6 |

"Not in window" means the flow did not appear in the 50 most recent runs read live (Dec 15 08:10-14:17 UTC) and was
not separately queried. Flows marked "S (disabled)" are disabled as standalone schedules in Git but **are not unused**:
they run as steps of the Git pipelines (`site:crewconfig/flows/*.yaml`).

---

## 2. Editorial core flows

### 2.1 find_content_topics_flow

| Field | Value |
|---|---|
| Purpose | Find new topics from news, DataForSEO, X, SEO signals and idea sources, merge near-duplicates, store candidates, then validate them in the same run (KAN-239, D-443: up to 3 claims of 10 through `app/flows/topic_validation.py`) |
| Trigger / frequency | DB schedule `find-content-topics`, `0 * * * *` (migrations 0075, 0082); manual run (`src/app/api/admin/editorial/discovery/run/route.ts:15`). Each source has its own interval in `editorial_discovery` (news 60, ideas 60, X 360, DataForSEO and GSC 1440 min), so most hourly runs find nothing |
| Input | slot, trigger |
| Output / outcomes | candidates stored; `nothing_found`, `nothing_new`, found |
| Crews / agents / skills | none; embeddings for the "same story" merge; the news ingest inside may call a model for labels (`app/news/desk.py:445-463`) |
| Tools | none (no CrewAI tools) |
| Dependencies | Web callbacks; DataForSEO; X API; news feeds; embeddings (ollama bge-m3 in production) |
| Tables | `seo_topic_candidates`, `seo_sync_jobs`, `news_runs` |
| API calls | `GET /editorial/discovery/plan`, `POST …/x`, `POST …/dataforseo`, `GET …/seo-signals`, `POST …/candidates`, `POST …/finish` |
| Failure | exceptions fail the run; source errors back off up to 360 min (`discovery-policy.ts`) |
| Retry | yes, the only discovery flow that retries; a retry can repeat paid label calls |
| Resources | one pod per hour even when no source is due; duration not measured |
| Upstream / downstream | none / E to `validate_calendar_topic_flow` only when topics are left unvalidated (more than 30, or validation stopped), else `schedule_topic_flow` |
| Live | 50 hourly runs: 5 found topics, about 9-10 topics created in 24 h; X always skipped (no queries or locations) |

### 2.2 validate_calendar_topic_flow

| Field | Value |
|---|---|
| Purpose | Judge each new topic: fit, demand, duplication; mark valid, invalid, held or failed |
| Trigger | E after a discovery run that left topics unvalidated (since KAN-239 discovery validates what it finds); manual, a person's Validate or Revalidate (`validation/run/route.ts:9`); a person's new topic. Shares `app/flows/topic_validation.py` with discovery |
| Input / output | topic set / `validated`, `nothing_to_validate`, `nothing_stored` |
| Agent / skills | Editorial Strategist (`strategist`, primary tier); empty skill tags, so all assigned skills (content-research, seo-content-optimization) |
| Tools | vector_search, read_article, gsc_queries_for_topic, fetch_allowlisted_docs |
| Dependencies | LiteLLM, moks-rag, web callbacks |
| Tables | `seo_topic_candidates` (`validation_*`, `claimed_*`) |
| API calls | `POST /editorial/topics/validation/claim` (SKIP LOCKED, 30 min lease), `POST …/result` (accepted only from the claiming run) |
| Failure | `nothing_stored` is not a failure outcome; web side retries a failed topic after 15 min doubling, 3 attempts; held topics retry after 24 h (`topic-flows.ts:35-49,147-158`) |
| Retry | no automatic run retry |
| Resources | not measured |
| Up / down | find_content_topics / E to schedule_topic |
| Note | Live validation setting has no demand thresholds and passes when there is no data, so demand never rejects a topic |

### 2.3 schedule_topic_flow

| Field | Value |
|---|---|
| Purpose | Rank valid topics deterministically and put the best on the calendar |
| Trigger | E after validation or discovery; DB schedule `schedule-topics`, `*/30 * * * *` (migration 0142, KAN-239), skipped by the precheck `app/schedules.py:schedule_precheck` while no valid topic waits or editorial automation is paused; manual; immediately for a valid topic a person added (`topic-flows.ts:422-432`) |
| Input / output | topic set / `scheduled`, `none_scheduled`, `nothing_valid` |
| Crews / agents | none (no model) |
| Dependencies | web callbacks; optional keyword lookup |
| Tables | `seo_editorial_calendar`, `seo_calendar_events`, topic status |
| API calls | `GET /editorial/topics/schedule/candidates`, `POST …/commit` (one transaction per topic under advisory lock 7_250_175) |
| Failure | exceptions only |
| Retry | yes |
| Cap | Owner value `maxPerRun` (live: 1) is honoured by the flow; the web commit body accepts up to 5 per request and the web side keeps no per-run total (`topic-flows.ts:660-682`, code, re-checked) |
| Up / down | validate / `draftScheduled` starts research for each committed item at once (`topic-flows.ts:847-863`) |

### 2.4 content_research_agent_flow

| Field | Value |
|---|---|
| Purpose | Build the research brief for one calendar item |
| Trigger | W `draftScheduled`, tick `startDueDrafts` (batch 20), Generate, Improve/Regenerate, news handler, MCP |
| Input | calendar id, draft id |
| Output | `research_complete`, `research_insufficient` (not a failure), `generation_failed`, `paused_budget` |
| Agent / skills | Editorial Researcher (primary); content-research, fact-checking |
| Tools | vector_search, read_article, fetch_allowlisted_docs, gsc_queries_for_topic, release_versions; web_search and official_site when web search is on; lab_research when `SEO_LAB_RESEARCH_CREW` is set (true in production) |
| Dependencies | LiteLLM; moks-rag; DataForSEO web search via the web app; Lab Jobs |
| Tables | draft status, research tables |
| API calls | `GET /calendar/{id}/brief`, `POST /editorial/research/search`, `POST /editorial/research` |
| Failure | lost run marks the draft `generation_failed` (`app/runs.py:1053-1062`); no automatic retry; no notification |
| Credentials | llm, rag |
| Resources | not measured; Lab research cost is not added to the run's cost (G-AI-3) |
| Up / down | schedule commit or a person / E to draft_topic on `research_complete` |
| Live | runs about hourly, recorded with `triggered_by: manual` although the web app started it; researcher output was cut at 8192 tokens on Dec 9-13 (setting now 16000) |

### 2.5 draft_topic_flow

| Field | Value |
|---|---|
| Purpose | Write the article from the research, close evidence gaps, verify commands and links |
| Trigger | E after `research_complete` |
| Output | `draft_ready`, `generation_failed`, `research_failed` (not a failure), `paused_budget` |
| Agent / skills | writer (primary; editorial-writing, image-seo, internal-linking, seo-content-optimization); researcher for one gap-research pass |
| Tools | read_article, style_guide, capture_output |
| Dependencies | LiteLLM (`moks-cms-quality` for writer and reviewer in production), Lab sandboxes, link checker, web callbacks |
| Tables | `seo_drafts`, post draft, calendar `pipeline_state` |
| API calls | `GET …/research/{cal}/latest`, `POST /editorial/research`, `POST /editorial/link-check`, `POST /articles/{id}/validate`, `POST /drafts/{id}/save` |
| Failure | validation errors fail the run; superseded draft returns 409 |
| Retry | none automatic |
| Resources | **live:** 200-430 s per run, $0.38-0.70 per run |
| Credentials | llm only, although it calls the Lab (G-SEC-2) |
| Up / down | research / E to add_images on `draft_ready` |
| Live failures | focus keyword missing from the title; missing source references; "This draft is superseded" |

### 2.6 add_images_to_draft_flow, image_generation_flow, video_generation_flow

| Field | add_images | image_generation / video_generation |
|---|---|---|
| Purpose | Plan the article's images and wait for them | Produce one image or video for a job |
| Trigger | E after `draft_ready` | W media jobs (started by the image plan), media UI |
| Output | `images_ready`, `images_partial`, `images_failed`, `images_held` (none is a failure) | stored media; video polled every 10 s |
| Crew / agents | none | visual crew: art_director, prompt_engineer, reviewer and librarian (direct vision calls), infographic_writer, diagram_writer |
| Skills | — | image-seo, technical-diagram-review (diagram_writer) |
| Dependencies | Lab (git lab source), web | LiteLLM `moks-cms-image` (Gemini image model), vision alias, R2 through the web app |
| Tables | draft images, `media_job`, `asset_state` | media tables |
| API calls | `POST /editorial/calendar/{id}/images/plan`, `/settle` | `POST /media-gen/jobs/{id}/generate`, `/complete` |
| Failure / quality | polls every 15 s until the flow limit | if every image is rejected the best "safe" one is kept anyway (`app/flows/media.py:229-236`); live runs also recorded "reviewer turned every image down" as failed |
| Retry | none | none |
| Live | 3 image runs per article (settings: 1 article image, 1 infographic) | — |

### 2.7 visual_auditor_flow and editorial_quality_flow

| Field | Value |
|---|---|
| Purpose | Independent visual and editorial review before approval |
| Trigger | W `startQualityRun` (`quality/service.ts:82-111`), key `quality:<run>:<source>` |
| Output | `audited`, `partly_audited`, `unverified`, `superseded`, `not_needed`, `reviewed`; none is a failure |
| Agents / skills | visual_auditor (vision; image-seo, technical-diagram-review); quality_reviewer (primary; content-quality-review, fact-checking, seo-content-optimization) |
| Tables | quality runs, `seo_quality_checks`, `seo_visual_audits` |
| API calls | `GET /editorial/quality/runs/{id}/images`, `POST …/visual`, `GET …/article`, `POST …/editorial` |
| Failure | a source run that ends without reporting leaves checks `unverified`, never passed |
| Live | **not running**: `editorial_quality.enabled` is false |

### 2.8 publish_flow

| Field | Value |
|---|---|
| Purpose | Publish an approved draft or a due calendar publication, verify it live, submit it to search, queue reindex |
| Trigger | Approval (`app/services/review.py:59`) or the publication tick (`app/services/publication.py:22`) only |
| Input | draft id and approval id, or publication id |
| Output | `published`, `publish_failed`, `verify_failed` (failures), `publish_refused` (not a failure), `publish_queued` |
| Dependencies | web, IndexNow and Google submission, moks-rag queue |
| Tables | `post`, revisions, `seo_publications`, `seo_lifecycle_events`, `audit_log` |
| API calls | publications claim, publish (key `publication:<id>`), verify; draft publish (key = approval id); submit (key `submit:<draft>`) |
| Failure / retry | web backoff 1, 2, 4, 8 min, `publish_failed` after 5 attempts, audit only (`publishing.ts:44-67`); verify 3 tries at 40, 30, 60 s, then email |
| Up / down | approval / `rag_sync` and `seo_submit` queue jobs |

### 2.9 reverify_published_flow

| Field | Value |
|---|---|
| Purpose | Re-run a published article's Lab commands and report drift |
| Trigger | DB schedule `reverify-published-posts`, `17 * * * *` (migration 0094; not in Git) |
| Output | `lab_off`, `nothing_due`, `broken`, `checked` |
| Dependencies | Lab sandboxes; web |
| Tables | `seo_post_reverify` |
| API calls | `POST /editorial/reverify/next`, `POST …/report` |
| Concurrency | `max_concurrent=1` (the only flow with a limit) |
| Live | every run in the window ended `nothing_due`: one pod per hour for no work |

### 2.10 editorial_feedback_flow

Purpose: learn which topics perform, from outcomes. Trigger: manual (`feedback/run/route.ts:9`); a DB row if an admin
added one (unverified). Outcomes `collecting_data`, `activated`, `not_better`. No model. Tables
`seo_topic_outcomes`, `seo_topic_models`. API `POST /editorial/feedback/training`, `POST …/model`.

---

## 3. Other topic sources

| Flow | Purpose | Trigger | LLM | Writes | Bypasses validation? |
|---|---|---|---|---|---|
| news_job_flow | Ingest, select and schedule news stories per `news_jobs` row | News dispatcher inside the schedule dispatch (`app/news/dispatch.py:61`, `triggered_by="flow"`, no key), M, MCP | yes | calendar item, then research at once | **yes**: `newsScheduleToCalendar` creates the item and calls `draftOrDefer` with no validation, ranking or per-run cap (`src/lib/news/callbacks.ts:172-260`, code, re-checked) |
| news_ingest_flow | Manual ingest | M | no | news items | n/a |
| news_train_flow | Retrain the news classifier | M | bootstrap labels | model rows | n/a |
| content_ideas_flow | Ideas from promotion signals | S Tue 05:20 UTC | promotion crew | ideas | ideas only |
| x_topic_spikes_flow | Find topic spikes on X | W daily if an hour is set | no | calendar ideas, `seo_sync_jobs` | ideas only |
| ask_gaps_flow | Cluster unanswered on-site questions | S Mon 04:30 UTC | unverified | ask gaps | ideas only |
| seo_strategist_flow | Strategy recommendations | M | seo_strategist | strategy rows | n/a |

---

## 4. Optimization, maintenance, RAG and reporting flows

| Flow | Purpose | Trigger | Crew / agent | Key calls and tables | Failure / retry notes |
|---|---|---|---|---|---|
| weekly_recommendations_flow | Pick the week's articles, fan out optimize runs | P weekly-seo (Mon 06:10) | none (children use optimization crew) | `POST /weekly/candidates`; kicks off `optimize_article_flow` with concurrency 2, no idempotency key | parent pod waits for every child under one wall clock |
| optimize_article_flow | Rewrite an article for search | F weekly, M Regenerate, MCP | optimization crew (analyst, editor, reviewer) | `/articles/{id}/context`, `/validate`, `/drafts/{id}/save` | `generation_failed` fails; lost run marks draft failed |
| recommendations_flow | Refresh rule-based recommendations | M only | optional web enrichment | web job `recommendations` | unscheduled; overlaps weekly `prepare` |
| internal_linking_flow | Plan internal links | P weekly-seo | none | about 650 sequential `gsc_queries` calls for 50 articles; `POST /articles/{id}/links`; direct SQL related scores | — |
| reindex_flow | Queue every post for RAG sync (since D-363: the same full rebuild as rag_reindex_flow) | P weekly-index | none | `GET /rag/posts`, `POST /rag/posts/queue`; `full`/`force` inputs do nothing | live: interrupted by a restart once |
| rag_reindex_flow | Sync every post now | M (Settings) | none | `POST /rag/posts/sync` one post at a time | stops and hands over to the queue on outage |
| rag_sync_flow | Drain `rag_sync` queue | W | none | moks-rag ingest through web | partial when some fail |
| seo_ml_flow | Decay, query clusters, intent, priority, related, RAG eval | P weekly-index | optional fast-model labels | direct SQL `seo_ml_*`, `seo_rag_eval_runs` | `finish` raises if any step failed |
| seo_intel_sync_flow | Push query clusters to the `seo_intel` collection | P weekly-index, M | none | direct SQL; moks-rag ingest | no crewconfig file for it in Git (code flow) |
| report_flow | Weekly and monthly SEO report | S Mon 08:00, 2nd 08:00; F | report crew | `/reports/generate`, PDF to R2 | `report_mismatch` fails; live: a number-check failure |
| report_data_flow / report_email_flow | Drain report queues | W | none | report and email queues | — |
| promotion_flow | Social post drafts | P daily-search, weekly-seo | promotion crew | `/promotion/collect`, `/promotion/articles/{id}/drafts` | — |
| backup_flow | Full site backup | S website-full-backup 02:00 Asia/Kolkata (Git) | none | `/backups/start`, polls every 15 s, stall after ~10 min | live: a stalled backup in history; no alert |
| custom_flow | Admin step flows and the three Git pipelines | S, M | per step | `runner.kickoff(step, triggered_by="flow")` with no idempotency key | outcomes `failed_validation` and `stopped` end `succeeded`; live: timed out at 2700 s on Dec 6 |
| crew_test_flow / skill_test_flow | Test a crew or agent on stored inputs | M only | any | saves nothing | `incomplete` ends `succeeded`; cannot replay news or visual crews |
| content_performance_audit_flow | Classify every article, deep-audit flagged ones | M | performance_analyst (fast, then primary) | `/performance/audit/data`, store | `deep_max` unset = every flagged article gets a primary call |

## 5. Job relays and queue drains

The 14 job flows (`app/flows/jobs.py:146-168`) each relay one web job with `POST /jobs/run` (900 s timeout, retried
on timeout with no idempotency key) and fail only when the web job fails. The 7 queue flows
(`app/flows/queue.py:138-150`) loop `POST /queue/<kind>/next` up to 50 jobs or 1500 s, against a 2700 s pod limit.
Their schedules come from the web app's SEO settings (`src/lib/seo-intel/jobs.ts:354-391`), except gsc, ga4 and
tech_audit, which run through the Git pipelines. Tables are owned by the web jobs (unverified table by table).

---

## 6. Web loops and ticks

| Loop | Every | Runs in | Steps | Locks |
|---|---|---|---|---|
| publish | 30 s | worker pod | `publishDuePosts`, `publishDue` | unique attempt indexes, 5 min claim lease |
| worker | 30 s | worker pod | job queue (10), queue flows, editorialTick, seoDraftTick, seoScheduleTick (5 min), retention, calendar sync (5 min round) | SKIP LOCKED for jobs; none for publish requests, startDueDrafts, stuck alerts |
| backups | 15 s | worker pod | backup worker | — |
| media_generation | 10 s | worker pod | media jobs | — |
| content_export | 15 s | worker pod | exports | — |

`editorialTick` order: linkCalendarTopics → returnUndatedItems → startDueDrafts (20) → quality.pollRunning →
advanceReady (3 passes) → syncOpenLifecycles (200) → publishRequestsTick (20) → publicationSweep → stuckAlertTick.

## 7. Scheduled jobs (Kubernetes and DB)

| Name | Where | When | Starts |
|---|---|---|---|
| seo-flow-dispatcher | CronJob, namespace jithendar | every minute, Forbid, 55 s deadline | every DB schedule and the news dispatcher |
| find-content-topics | DB built-in (not in Git) | hourly | find_content_topics_flow |
| reverify-published-posts | DB built-in (not in Git) | hourly at :17 | reverify_published_flow |
| daily-search-pipeline | Git | 06:10 UTC except Mon | gsc_sync, ga4_sync, promotion |
| weekly-seo-pipeline | Git | Mon 06:10 UTC | gsc, ga4, tech_audit, weekly_recommendations, internal_linking, promotion |
| weekly-index-pipeline | Git | Sun 03:17 UTC | reindex, seo_ml, seo_intel_sync |
| ask-gaps, content-ideas, report-weekly, report-monthly | Git and built-in | see section 1 | own flows |
| website-full-backup | Git | 02:00 Asia/Kolkata | backup_flow |
| rag-eval, rag-ml, rag-ml-requests, repo-index | CronJobs, namespace rag | weekly, weekly, every minute, hourly | moks-rag jobs |

## 8. Crews, agents, skills and tools

See [editorial-architecture.md](editorial-architecture.md) section 6 for the tables. Inventory status:

| Item | Count | Unused or dead |
|---|---|---|
| CrewDef crews | 5 live ids + custom; `editorial` retired | `news` crew has no live caller |
| Crew agents | 6 visual, 3 optimization, 2 report, 2 promotion, 6 news | the 6 news agents |
| Phase 3 agents | 7 | none |
| Packaged skills | 10 | none unassigned; three probable overlapping pairs |
| Admin skills | several | the 6 that targeted the dead news crew were removed (D-365) |
| Tools | 11 named in allowlists | none confirmed unused |
