# SEO v4: CrewAI Flows (the only agent and job engine)

Every AI workflow and every scheduled SEO job runs as a **CrewAI Flow** (crewai 1.15.30) in `moks-seo-agent`.
Flows orchestrate; **Crews** do the multi-agent steps ([CREWS.md](CREWS.md)); plain Python steps do the data work
(sync, scoring, crawling) without a model. There is no other workflow engine: no LangGraph, LangChain, n8n, Airflow,
Temporal or Celery. Kubernetes CronJobs only **trigger** flows. The MCP servers ([MCP.md](MCP.md)) are an interface
onto the same service functions and the same kickoff, never a second orchestrator.

Related: [CREWS.md](CREWS.md) · [MCP.md](MCP.md) · [RAG.md](RAG.md) · [COSTS.md](COSTS.md) ·
[MANUAL_SETUP.md](MANUAL_SETUP.md#v4-crewai-flows-mcp-report-pdfs) · [decisions](decisions/README.md) [D-54](decisions/D-054-versions-and-the-apis-checked.md) onward.

## Where a run executes (D-114)

In the agent service (`FLOW_EXECUTION=local`, the default) or in a Kubernetes pod of its own (`kubernetes`):
[EXECUTION.md](EXECUTION.md). Everything below is the same either way.

## Flows and crews in the admin (D-100)

Every flow and crew of the agent is also a row of the admin's catalogue (moks-cms `crewai_flows` / `crewai_crews`,
migration 0041), next to the ones made in the admin. The admin can rename, recategorise, retag, switch off, delete or
duplicate any of them; a code flow switched off there is refused by the runner (`GET /internal/seo-agent/flow-switches`,
`app/flows/switches.py`). Flows made of steps run on `custom_flow` (`app/flows/custom.py`). See [CATALOGUE.md](CATALOGUE.md).

## Finding the SEO agent

The agent is optional: it ships as its own image (`moks-tech/moks-seo-agent`). The web app looks for it and uses it only
when it answers (`src/lib/seo-agent/endpoint.ts`):

1. `SEO_AGENT_URL`, when the deployment sets it; else
2. the endpoint an admin saved in **Admin → Automation & AI → SEO agent** (setting `seo_agent`, audit-logged); else
3. discovery: `http://seo-agent:8080` (a Service named `seo-agent` in the web app's namespace, or a compose service),
   then `http://seo-agent.<namespace>.svc.cluster.local:8080` when the namespace is known (`POD_NAMESPACE`, or the
   service-account file when it is mounted).

The agent is **on** when that endpoint answers `GET /healthz` as the agent does (`{"status": "ok", "version": …}`) and
`SEO_AGENT_TOKEN` is set. Then every AI workflow and the flow-owned scheduled jobs go through the flows, and Ask the
Blog, the MCP servers, Improve and promotion runs can be used. Otherwise it is **disabled**: the web worker runs every
SEO job itself (the v2 path) and those features are off. Each web process keeps the answer for 60 s (on) or 30 s (off)
and refreshes it in the background; the card's **Check again** checks at once. The check goes over `node:http`, not
`fetch`: public pages ask too (the footer's MCP link), and an uncached `fetch` while Next.js regenerates a static page
fails that page with HTTP 500 and reads as "unreachable".

`SEO_ORCHESTRATOR` is an override, not a requirement: `legacy` switches the agent off whatever answers (rollback),
`crewai` (or `langgraph`) switches it on without probing. Leave it unset to use discovery. The callback listener on the
web pods (port 9465) runs whenever `SEO_AGENT_CALLBACK_TOKEN` is set, unless `SEO_ORCHESTRATOR=legacy`.

## Architecture

```mermaid
flowchart LR
  subgraph k8s["namespace jithendar"]
    cron["CronJob seo-flow-dispatcher\n(every minute: python -m app.trigger dispatch)"]
    subgraph web["jithendar-com pods (Next.js)"]
      ui["/admin/review UI\n(approve = only here)"]
      cb[":9465 callback API\n(v1/v2 functions)"]
      oauth["OAuth AS for /mcp/admin"]
    end
    subgraph agent["seo-agent pod"]
      api[":8080 internal API\n/flows/*, /review/*, /ask"]
      runner["FlowRunner\n(locks, seo_flow_runs)"]
      flows["CrewAI Flows"]
      crews["Crews: optimization ·\neditorial · report"]
      mcp[":8090 MCP edge\n/mcp/public · /mcp/admin"]
      svc["app/services\n(shared functions)"]
    end
  end
  kong["Kong (/mcp/*)"] --> mcp
  pg[("PostgreSQL\nseo_flow_runs · drafts · usage ·\narticle index: moks-rag cms_content (Qdrant, D-119) ·\nMCP tokens (hashes)")]
  r2[("Cloudflare R2\nreport PDFs")]
  claude["Anthropic API"]
  cron -- "kickoff (service token)" --> api
  ui -- "kickoff / decision (service token)" --> api
  api --> runner --> flows --> crews
  mcp --> svc --> runner
  api --> svc
  flows -- "callbacks" --> cb
  cb --> r2
  crews --> claude
  runner --> pg
  oauth --> pg
  mcp -. "token lookup" .-> pg
```

## Trigger table

| Flow | Trigger | Steps (`@start` → `@listen` / `@router`) | Ends at |
|---|---|---|---|
| `gsc_sync_flow` | CronJob daily 06:10 UTC; "Sync now" | run_job (v1 GSC sync) → record_stats | done |
| `ga4_sync_flow` | CronJob daily 06:20 UTC; "Sync now" | run_job (v1 GA4 sync) → record_stats | done |
| `tech_audit_flow` | CronJob Mon 03:00; MCP | run_job (v1 crawler + audit) → record_stats | done |
| `recommendations_flow`, `keywords_refresh_flow`, `outcomes_flow`, `retention_flow`, `drafts_digest_flow`, `auto_links_flow`, `link_check_flow`, `dataforseo_keywords_flow`, `serp_ranks_flow`, `backlinks_flow`, `ai_visibility_flow` (D-170) | the web app's scheduler from SEO settings (one run per slot, Idempotency-Key `seo:<type>:<slot>`); the Run now buttons; Run; an admin's schedule (no built-in one) | run_job (the web app's SEO job; its log lines come back into the run log) → record_stats | done; no model is called by the flow |
| `search_submission_flow`, `rag_sync_flow`, `report_data_flow`, `report_email_flow`, `alt_text_flow`, `content_export_flow`, `seo_backfill_flow` (D-171) | the web worker, when a queued job of the flow's kind is due and no run of it is going; Run | drain (web: `POST /queue/<kind>/next` until none is due, at most 50 jobs or 25 minutes; each job's log lines come back into the run log) → record_stats | the kind's queue is empty; no model is called by the flow |
| `ask_gaps_flow` | CronJob Mon 04:30 | cluster (unanswered questions → "Asked on site" content gaps) | done |
| `weekly_recommendations_flow` | CronJob Mon 07:00; "Run now" | prepare (freshness → rules → scoring → top N without an open draft → reserve drafts) → fan_out (≤ 2 `optimize_article_flow` at once) | done |
| `optimize_article_flow` | weekly flow; "Draft/Fix with Claude"; keyword actions; regenerate; MCP | fetch_context → analyze → draft (**Optimization Crew**) → validate_draft → router: ok → save_draft · retry once → draft · fail → failed | **draft awaiting review** |
| `internal_linking_flow` | CronJob Mon 09:00; MCP | candidates (pgvector + shared queries) → plan_and_merge (v2 planner, every limit in code) | drafts updated |
| `content_research_agent_flow` (D-179) | every calendar draft, including each entry `schedule_topic_flow` just scheduled; Improve and the review queue's Regenerate, with `feedback` (D-197); MCP `kickoff_flow`; Run | load → gather (moks-rag, stored search data) → research (**Editorial Researcher**, cms-primary, max_tokens = Research checks → Researcher output limit, D-189) → store | research brief: `research_complete`, or `research_insufficient` / failed (item stopped, nothing written) |
| `draft_topic_flow` (D-179) | event trigger after `content_research_agent_flow` with `research_complete`; Run | load (brief + latest research; with feedback, the current draft too) → write (**Content Writer**, cms-primary) → check (structured output) → verify (lab) → web validation → router: ok → save · problems once → write · again → failed | **draft in the item's post** (`draft_ready`); never approved or published |
| `add_images_to_draft_flow` (D-179) | event trigger after `draft_topic_flow` with `draft_ready`; Run | plan (web: rows + image jobs) → follow (settle every 15 s) → finish | `images_ready` / `images_partial` / `images_failed` / `images_held`; never publishes or schedules |
| `publish_flow` | **only a human approval** (`POST /review/{id}/decision`), or (calendar mode, D-181) the web app's publication tick (`POST /editorial/publications/{id}/start`, trigger `publication`) | review: apply_changes → cms_publish → verify_live → router: passed → submit_search → schedule_measure · failed → offer_rollback. Calendar: claim → publish → verify_live (each a web callback that checks eligibility again) | done |
| `reindex_flow` (D-363) | the site's weekly index pipeline (Sun 03:17); the Reindex button; Run | the same plan → index → remove → finish as `rag_reindex_flow` (one full rebuild, `app/flows/rag_reindex.py`); `article_ids` limits it to those posts | done |
| `rag_reindex_flow` (D-107) | Settings → Editorial calendar → Hybrid RAG → "Reindex all posts"; Run; an admin's schedule (no built-in one) | plan (web: every post, what happens to it and why) → index (web syncs each published post, one at a time) → remove (every other post) → finish (totals; fails if a post was refused) | moks-rag `cms_content` holds what readers see ([RAG.md](../RAG.md#backfill)) |
| `x_topic_spikes_flow` (D-140) | Settings → Editorial calendar → Search Console & GA4 → X topic spikes → "Run now"; daily `hourUtc` tick; Run; an admin's schedule (no built-in one) | plan (web: `GET /x-topics/plan`, settings, token source, budget) → check (web: `POST /x-topics/check` per topic, logging counts, baseline, ratio and daily breakdown) → finish (web: `POST /x-topics/finish`, calendar ideas + `seo_sync_jobs` row) | daily counts stored and spiking topics added as unscheduled calendar ideas ([X_TOPICS.md](X_TOPICS.md)); no model is called |
| `find_content_topics_flow` (D-178) | built-in schedule `find-content-topics` (`0 * * * *`, hourly since D-185); Editorial → Topics → Run discovery (`force`); Run | plan (each source due or not) → x → dataforseo → news → seo → merge → store (idempotent per source item; repeats of published or scheduled content dropped) → finish (each source's outcome, back-off) | new topics `status new`, `validation_status new`; a failing source never stops the others ([EDITORIAL_AUTOMATION.md](EDITORIAL_AUTOMATION.md#topic-flows-d-178)) |
| `validate_calendar_topic_flow` (D-178) | event trigger after `find_content_topics_flow` when topics wait; Topics → Run validation / Validate (one topic); Run; a schedule | claim (atomic, recovers failed, held and dead claims) → context (moks-rag, Search Console) → review (**Editorial Strategist**, cms-primary) → store | valid / invalid / held / failed, with the improved words, score, explanation, evidence and model; nothing scheduled |
| `schedule_topic_flow` (D-178) | event trigger after `validate_calendar_topic_flow` when valid topics wait; Topics → Run scheduling / Schedule; Run; a schedule | load → rank (deterministic Python, fixed weights) → commit (store every ranking; claim at most five a request, all valid topics five at a time when the owner chose so (D-189); slots; calendar entries) | calendar entries with dates; the rest stay valid; nothing drafted; no model, no moks-rag |
| `backup_flow` (D-108) | a CrewAI schedule (jithendar.com: `website-full-backup`, `0 2 * * *` Asia/Kolkata, from crewconfig); Run (no built-in schedule) | start (web: `POST /backups/start` queues the site backup) → wait (web: `GET /backups/runs/{id}` every 15 s; stalled after 10 min without a heartbeat) → report (archive, size, location, database/media/validation status; email via `POST /backups/notify`) | a verified full site backup in the bucket ([BACKUPS.md](../BACKUPS.md)); no model is called |
| `image_generation_flow`, `video_generation_flow` (D-112) | Media → Generate and the editor; Run; a schedule; a step of another flow | prepare → prompt (Visual crew) → generate (web: LiteLLM) → review → metadata → store (web: media library) | results in the media library ([MEDIA_GENERATION.md](../MEDIA_GENERATION.md)) |
| `seo_ml_flow` (v5) | CronJob `seo-flow-ml` Sun 04:47; ML models → Run now | decay → query_clusters → intent → priority → related → rag_eval → finish (each step independent; the run fails if any failed) | done ([ML.md](ML.md)) |
| `report_flow` | CronJob Mon 08:00 (weekly) and the 2nd 08:00 (monthly); "Generate"; MCP | aggregate → narrate (**Report Crew**) → router check: store · mismatch → render_pdf (R2) → notify | done |
| `promotion_flow` | CronJob `seo-flow-promotion` daily 07:40 UTC; Promotion → "Find opportunities" / "Re-score and draft posts" | collect (web: Reddit read, channel scores) → draft (**Promotion Crew** copywriter) → save | **drafts awaiting a person** ([PROMOTION.md](PROMOTION.md)) |
| `content_ideas_flow` | CronJob `seo-flow-content-ideas` Tue 05:20 UTC; Promotion → "Suggest content ideas" | collect_signals (web: Search Console demand, Reddit threads) → ideate (**Promotion Crew** strategist) → save (evidence verified by the web app) | **ideas awaiting a person** |
| `seo_strategist_flow` (D-182) | Run; an admin's schedule (no built-in one) | gather (web: numbered facts from Search Console, GA4, DataForSEO, the rules and the published posts, each number actual / estimate / missing; freshness) → strategize (**SEO Strategist**, cms-primary) → store (only items citing given facts, a published target and their facts' numbers) | **pending recommendations** for a person ([PERFORMANCE_INTELLIGENCE.md](PERFORMANCE_INTELLIGENCE.md)); nothing on the site changes |
| `content_performance_audit_flow` (D-182) | Run with `window_days` 7/30/60/90 and optional `deep_max`; an admin's schedule (daily, one per window; no built-in one) | gather (web: each article's window vs the window before, signals, freshness) → classify (**Content Performance Analyst**, cms-fast, labels checked against the numbers) → analyse (same agent, cms-primary, flagged articles up to `deep_max`) → store | a report and **pending recommendations**; nothing on the site changes |

"CronJob" in this table means the flow's built-in schedule: since D-98 (2026-11-19) the times are rows in the database,
edited in CrewAI console → Schedules and started by one dispatcher (see [Scheduling](#scheduling)). "Run now" buttons,
CrewAI console → Run with parameters and the MCP `kickoff_flow` tool call the same `POST /flows/{name}/kickoff` endpoint.

## Flow inventory (D-190, 2026-12-13)

Every flow in `seo-agent/app/flows/__init__.py` `SPECS` and what starts it, from the code (schedules seeded by
migrations, `schedule_topic_flow`-style event triggers in `seo-agent/app/workflows/catalogue.py`, web call sites of
`kickoff`, admin buttons, the admin MCP server). Rows an admin made in CrewAI console → Schedules are not in the code:
"console only" means nothing in the code starts the flow, an admin's schedule or Run with parameters does. **No flow was
removed** then: every one had a live starter. The full reasoning is in
[D-190](decisions/D-190-flow-inventory-no-flow-is-unused-new-article-flow-stays-dead.md). Since
[D-197](decisions/D-197-new-article-flow-retired-research-first-is-the-only-drafting-path.md) `new_article_flow` is removed.

| Flow | Started by | Status |
|---|---|---|
| `find_content_topics_flow` | schedule `find-content-topics` (0075, hourly 0082); Topics → Run discovery | used |
| `validate_calendar_topic_flow` | event after `find_content_topics_flow`; Topics → Run validation / Validate | used |
| `schedule_topic_flow` | event after `validate_calendar_topic_flow`; schedule row renamed in 0075; Topics → Run scheduling | used |
| `content_research_agent_flow` | every calendar draft, Improve, review-queue Regenerate (`orchestrate.ts` `startDrafting`, `services/review.py`); MCP | used |
| `draft_topic_flow` | event after `content_research_agent_flow` | used |
| `add_images_to_draft_flow` | event after `draft_topic_flow` | used |
| `visual_auditor_flow`, `editorial_quality_flow` | the quality check run (`lib/editorial/quality/service.ts`) | used |
| `publish_flow` | a person's approval; the publication tick | used |
| `optimize_article_flow` | `weekly_recommendations_flow`; Draft/Fix with Claude (`api/admin/seo/drafts`); Regenerate; MCP | used |
| `weekly_recommendations_flow` | schedule `weekly-recommendations` (0037); Run now | used |
| `internal_linking_flow` | schedule `internal-linking` (0037); MCP | used |
| `report_flow` | schedules `report-weekly`/`report-monthly` (0037); Reports → Generate; `report_data_flow`; MCP | used |
| `gsc_sync_flow`, `ga4_sync_flow`, `tech_audit_flow` | schedules (0037); the web app's SEO scheduler (`lib/seo-intel/job-flows.ts`); Sync now / Scan; MCP | used |
| the eleven D-170 job flows (`recommendations_flow` … `ai_visibility_flow`) | the web app's SEO scheduler; Run now buttons | used |
| the seven D-171 queue flows (`search_submission_flow` … `seo_backfill_flow`) | the web worker when a queued job is due (`lib/queue-flows.ts`) | used |
| `reindex_flow` | schedule `reindex` (0037), now the weekly index pipeline; Reindex button. The same full rebuild as `rag_reindex_flow` (D-363) | used |
| `ask_gaps_flow` | schedule `ask-gaps` (0037) | used |
| `seo_ml_flow` | schedule `seo-ml` (0037); ML models → Run now | used |
| `seo_intel_sync_flow` | console only (README: schedule it after `seo_ml_flow`; no built-in schedule) | kept; see D-190 |
| `rag_reindex_flow` | Settings → Hybrid RAG → Reindex all posts | used |
| `x_topic_spikes_flow` | X topic spikes → Run now; the daily tick | used |
| `backup_flow` | Backups (`lib/backup/manual.ts`); the site's crewconfig schedule | used |
| `image_generation_flow`, `video_generation_flow` | media generation jobs (`lib/media-gen/jobs.ts`) | used |
| `promotion_flow`, `content_ideas_flow` | schedules `promotion`/`content-ideas` (0037); Promotion buttons | used |
| `editorial_feedback_flow` | SEO feedback → Run now (`api/admin/editorial/feedback/run`) | used |
| `seo_strategist_flow`, `content_performance_audit_flow` | Workflows board → Run | used |
| `news_job_flow` | each content flow's own time (`app/news/dispatch.py`); Run / Retry; MCP news tools | used |
| `news_ingest_flow` | Content sources → Test | used |
| `news_train_flow` | Content topics → Retrain now / Bootstrap labels | used |
| `crew_test_flow`, `skill_test_flow` | Crews → Test run; Skills → Test | used |
| `custom_flow` | custom flows made in the admin (their schedules, Test) | used |

Names of flows removed earlier stay where old run history needs them, on purpose: `BACKGROUND_FLOWS`
(`news_dispatch_flow`, D-184: its runs stay out of the console's totals), `RETIRED_FLOWS` (`new_article_flow`, D-197: old
runs show as "New article (retired)" with no rerun), the run-log step words of
`app/news/runlog.py`, the 410 answers of the removed news actions (`lib/news/agent.ts`), the catalogue fixture and the
tests that check they stay removed.

## The flows

All diagrams show method names; router labels carry a `to_` prefix in code (CrewAI 1.15 refuses a label equal to a
method name). Network steps retry transient errors only (connection, timeout, 429, 5xx) three times with backoff.

### optimize_article_flow

```mermaid
flowchart TD
  S([start]) --> FC[fetch_context]
  FC -->|not published| SK([skip: no_changes])
  FC --> AN[analyze]
  AN -->|nothing eligible| SK
  AN -->|links only| VA[validate_draft]
  AN -->|model work| DR["draft (Optimization Crew)"]
  DR -->|budget| PB([paused_budget])
  DR --> VA
  VA -->|errors, first try| DR
  VA -->|errors after retry| GF([failed: generation_failed])
  VA -->|no changes| NC([superseded])
  VA -->|ok| SD[save_draft] --> RR([draft_ready: awaiting review])
```

`validate_draft` runs the web app's v2 validators (block exists, `before` matches exactly once, code untouched, no
invented URLs, lengths…) and adds the planner's internal links. The technical reviewer's `needs_fact_check` items become
flags the reviewer sees. `save_draft` is the only write: the change set on the draft, every change `pending`.

### Research-first drafting (D-179, D-197)

A calendar draft runs three flows, each started by the one before
(workflow event triggers). Every calendar draft goes this way: Generate draft, a date picked for an item without a
draft, the editorial tick, the news and content-ideas intake (`orchestrate.ts` `draftingFlow`, trigger `calendar`).
Improve and the review queue's Regenerate run the same chain with `feedback`: the writer revises the current draft
(D-197). Details: [EDITORIAL_AUTOMATION.md](EDITORIAL_AUTOMATION.md#research-drafting-and-images-d-179).

```mermaid
flowchart TD
  R([content_research_agent_flow]) --> G[gather: moks-rag, stored search data] --> RS["research (Editorial Researcher)"]
  RS -->|budget| P1([paused_budget])
  RS --> ST[store brief]
  ST -->|insufficient / failed| X([item stopped: Research insufficient])
  ST -->|complete| D([draft_topic_flow])
  D --> W["write (Content Writer)"] --> C[check, lab, web validation]
  C -->|problems, first try| W
  C -->|problems again| F([generation_failed])
  C -->|ok| SV[save draft] --> I([add_images_to_draft_flow])
  I --> PL[plan] --> FO[follow] --> FI([images_ready / partial / failed / held])
```

### publish_flow

```mermaid
flowchart TD
  D(["POST /review/{id}/decision\n(approve, approval_id from the web UI)"]) --> AC[apply_changes]
  AC -->|no accepted changes / bad edits| ST([publish_failed])
  AC --> CP["cms_publish\n(web publishWithApproval)"]
  CP -->|approval missing, used, expired, changed| ST
  CP -->|"response lost after the commit: replayed (Idempotency-Key)\nor draft already published by this approval"| VL
  CP --> VL["verify_live\n(3 attempts: 40 s, 30 s, 60 s)"]
  VL -->|failed| RB(["offer_rollback: alert + one-click rollback\n(verify_failed, nothing submitted)"])
  VL -->|passed| SU["submit_search\n(IndexNow, sitemap, URL Inspection later)"] --> SM[schedule_measure] --> P([published])
```

**Calendar mode (D-181).** A calendar post due for publication is not a reviewed draft: the web app's publish tick
(`lib/editorial/publication.ts publishDue`) checks its eligibility (validated topic, complete article, checks, visual
audit, a person's approval, a confirmed and due schedule, no other publication), records an attempt in
`seo_publications` and starts publish_flow with that attempt only (`publication_id`, trigger `publication`). Only the
tick can: the generic kickoff accepts `cron` and `manual`, MCP cannot start publish_flow, `check_kickoff` refuses the
trigger for any other flow, and `_publish_admits` refuses a calendar attempt on another trigger and a reviewed draft on
this one. The flow publishes nothing itself:

```mermaid
flowchart TD
  T(["web publish tick: eligible → attempt pending\nPOST /editorial/publications/{id}/start"]) --> C["apply_changes: claim\n(POST …/claim: eligibility again, pending → claimed, 5 min lease)"]
  C -->|not eligible, cancelled, already claimed| R([publish_refused])
  C --> P["cms_publish: publish\n(POST …/publish, Idempotency-Key publication:id:\neligibility again; post + attempt in one transaction)"]
  P -->|refused| F([publish_failed: the web app retries with backoff])
  P --> V["verify_live (40 s, 30 s, 60 s)\nPOST …/verify: status, canonical, title, meta, JSON-LD"]
  V -->|passed| OK([published])
  V -->|failed| VF(["verify_failed: audit + admin alert;\nthe post stays published"])
```

The search-engine pings and the index sync are the web app's publish (`afterPostChange`). An attempt the flow never
claims within 10 minutes, or claims and abandons for 5, is recovered by the editorial tick (`publicationSweep`); the
next one runs in the web app. Without the agent (legacy, or the start fails) the web app claims and publishes itself
and runs the live check in the same sweep.

### weekly_recommendations_flow, internal_linking_flow, report_flow

```mermaid
flowchart LR
  subgraph weekly
    P1[prepare] --> F1["fan_out: optimize_article_flow × N\n(≤ 2 at once, each ends at its draft)"]
  end
  subgraph linking
    C2[candidates] --> M2["plan_and_merge\n(v2 planner limits)"]
  end
  subgraph report
    A3[aggregate] --> N3["narrate (Report Crew)"] --> K3{check}
    K3 -->|every number matches| S3[store] --> R3[render_pdf → R2]
    K3 -->|mismatch| X3["mismatch (run failed)"] --> R3
    R3 --> T3["notify (skipped after a mismatch)"]
  end
```

The job flows (`gsc_sync_flow`, `ga4_sync_flow`, `tech_audit_flow`) are `run_job → record_stats` around the v1 job
runner, which keeps its own lease, `seo_sync_jobs` row and metrics. A scheduled run passes a dated slot; the web app
skips a job type whose scheduled run for that slot already exists, so the CronJob and (before switching) the in-process
scheduler can never both run it.

## The human gate: split-flow approval (D-56)

```mermaid
sequenceDiagram
  participant F as optimize_article_flow / draft_topic_flow
  participant W as Web review UI (admin)
  participant A as seo-agent /review/{id}/decision
  participant P as publish_flow
  F->>W: save_draft (status ready_for_review), flow ends
  Note over W: review: accept/reject/edit each change (hours or days later)
  W->>W: Approve → preflight → seo_draft_approvals row (approver, accepted ids, 7-day expiry, single use)
  W->>A: decision approve {approval_id, accepted_change_ids, edits}
  A->>P: kickoff publish_flow (triggered_by=approval)
  P->>W: cms_publish → publishWithApproval re-checks everything, consumes the approval
  W-->>A: (reject) rejectDraft + decision reject → drafting runs cancelled
  W-->>A: (regenerate) decision regenerate → new drafting run with the feedback
```

Nothing waits in memory: a drafting flow **ends** at `ready_for_review` with its final state in `seo_flow_runs`.
Approval starts a new flow. This survives restarts and redeploys. CrewAI's `@human_feedback` exists in 1.15 but holds a
flow open (persisted) until feedback arrives; the split pattern was chosen instead because the approval must be recorded
and re-checked by the web app (v3 D-43), and nothing should depend on a paused run.

Guarantees (all tested):
- No drafting flow, crew, tool or MCP module calls the web app's publish/verify/submit callbacks; only
  `flows/publish.py` does (static test over the source).
- `publish_flow` is refused by the run manager for every trigger except `approval`, which only the decision endpoint sets
  (`POST /flows/publish_flow/kickoff` → 403; MCP `kickoff_flow("publish_flow")` → refused).
- The web app publishes only for an unused, unexpired approval for this draft with exactly these accepted change ids, an
  approver who is still an admin, and edits equal to what the review UI stored.

## State and persistence

Typed Pydantic state per flow (`app/state.py`); every input is validated against a strict model first (extra fields
refused, bounded sizes, UUID patterns).

| State | Fields (besides `id`, `triggered_by`, `outcome`, `errors`, `cost_usd`, `tokens`) |
|---|---|
| `JobState` | job_type, slot, result |
| `WeeklyState` | limit, prepared, children |
| `OptimizeState` | draft_id, article_id, recommendation_ids, extra, trigger, feedback (reviewer), validator_feedback (automatic retry), context, related, plan, change_set, crew, changes, validation_report, attempts |
| `LinkingState` | article_ids, candidates, results |
| `NewArticleState` | draft_id, calendar_id, article_id, feedback (reviewer), validator_feedback (automatic retry), brief, document, crew, changes, validation_report, attempts |
| `PublishState` | draft_id, article_id, approval_id, accepted_change_ids, edits, actor, publish_result, verification, submission_results, reindex (always empty since D-363; kept for old runs), measurement |
| `ReindexState` | article_ids, full, result |
| `AskGapsState` | result |
| `ReportState` | period, report_id, numbers, narrative, check, crew, pdf, notified |
| `PromotionState` | article_id, limit, reddit, articles, drafts, results, result |
| `ContentIdeasState` | reddit, signals, ideas, crew, result |

`seo_flow_runs` (web migration 0016): run_id, flow_name, target_id, draft_id, status (queued · running · succeeded ·
failed · cancelled · paused_budget), current_step, state_json, inputs, outputs, error, tokens, cost_usd, started_at,
finished_at, updated_at, triggered_by (cron · manual · approval · flow · mcp), correlation_id, actor.

- **Persistence:** `PgFlowPersistence` implements CrewAI's `FlowPersistence` and writes the state, step, tokens and cost
  into the run's row after every step (CrewAI calls it synchronously; a 2-connection sync pool). CrewAI's default SQLite
  persistence is never used: every flow class is decorated with `@persist(INSTANCE_ONLY)`, a backend that refuses to
  work, and each instance gets the Postgres one. Flows also skip CrewAI's auto-created memory (`_skip_auto_memory`; it would need LanceDB, which is not installed, D-103).
- **One active run per flow + target:** a partial unique index (`flow_name, target_id` where queued/running) refuses a
  second row; a Postgres **session advisory lock** on a dedicated connection is held for the whole run (a dead pod's
  connection closes and releases it). A second kickoff returns the existing run (`existing: true`).
- **Failures:** a step that raises marks the run `failed` with the error. A rerun starts from the beginning; steps are
  idempotent (upserts, one open draft per article, single-use approvals). On start-up, runs the previous process left
  queued/running are failed ("interrupted by a restart") and their drafts set to "regenerate". A drafting run that
  fails, times out, is cancelled or stopped, or whose pod is lost marks its draft `generation_failed` (Regenerate).
- **Drafts left "generating":** the same sweep (start-up, then every minute on every agent) calls the web app's
  `POST /drafts/reconcile` (`src/lib/seo-intel/stuck-drafts.ts`): every draft the agent owns that is still
  `generating`, untouched for `SEO_FLOW_TIMEOUT_SECONDS` + 300 s (the sweep's own "a live run would have timed out"
  margin), with no queued/running run naming it becomes `generation_failed` with "No drafting run is working on this
  draft any more". That grace is the longest a reserved draft waits for its run: `weekly_recommendations_flow` reserves
  all its drafts, then starts their runs a few at a time within its own wall-clock limit. The check and the update are
  one statement, and a run's writes (save, status) accept a failed draft, so a run recorded meanwhile still delivers.
  It catches a pod that died without reporting, a best-effort marking that failed, and a draft reserved for a run that
  was never created (21 such optimisation drafts, 2026-11-21 to 11-30, were found on 2026-12-05). A weekly run that is
  cancelled or reaches its limit releases at once the drafts whose runs it had not started yet, and "Draft/Fix with
  Claude" releases its draft when the kickoff fails.
- **Wall clock:** `SEO_FLOW_TIMEOUT_SECONDS` (1800) per run; crews have their own shorter limit. A cancelled or timed-out
  run also stops its crew: the crew's worker thread makes no further model call (CREWS.md "Cancellation").
- **Publish retries:** `cms_publish` sends the approval id as `Idempotency-Key`. If a publish commits and its response is
  lost (timeout, 5xx), the retry gets the earlier success back from `publishWithApproval` (`replayed: true`) instead of a
  403 for the used approval. Against a web app without that, a non-transient error after a transient one makes the flow
  read the draft (`GET /drafts/{id}`): `published` by this approval (`publishedApprovalId`) counts as success.

## Run history (CrewAI console)

Admin → AI room → **CrewAI console** (`/admin/crewai`, D-97) shows every run like a GitHub Actions run: a number per
flow, the steps, a log grouped by step, the model calls with their transcripts, the cost per agent and model, the
runs it started, and Re-run / Cancel. Web migration 0036:

| Table | Written by | What |
|---|---|---|
| `seo_flow_runs.run_number` | a `BEFORE INSERT` trigger (`seo_flow_run_counters`, `SECURITY DEFINER`) | `#N` per flow; a refused second active run takes no number |
| `seo_flow_run_steps` | `SeoFlow.step()` (seo-agent/app/flows/base.py) | one row per step: running → succeeded · failed · cancelled, seconds, error |
| `seo_flow_run_logs` | `RunLogHandler` (seo-agent/app/run_history.py) | the agent's own log records that belong to the run, written in batches every 0.5 s |
| `seo_flow_run_calls` | `RecordingLlm` (same file) | each model call's system prompt, prompt and answer, while Run history → transcripts is on |

- **Which lines:** a record belongs to a run when `CURRENT_RUN_ID` is set or the record carries `run_id` (crew worker
  threads pass it with `extra=`). Its step is the one it names, else the step running in its task, else the run's open
  step (worker threads do not inherit context variables). Library INFO lines (httpx, psycopg, anthropic) are kept at
  debug. At most 20,000 lines a run; the rest stay in Loki only. Lines still go to stderr → Loki as before.
- **Model calls:** every call of a flow run gets a `llm_call` line (agent, model, tokens, cost, seconds, outcome). The
  transcript is stored while the setting is on (read through `GET /internal/seo-agent/run-history/settings`, cached
  60 s; on when it cannot be read). Ask the Blog calls carry no run and are not recorded.
- **Never breaks a run:** writes are best effort; with the tables missing or not granted (scripts/db-role.sql) nothing
  is written. A run that ends with a step still open closes it (cancelled, or failed).
- **Step detail:** `seo_flow_run_steps.detail`, the run page's Steps in detail (`StepInspector`). A step flow's crew step
  also records the crew's whole answer as `answer` (redacted with `redact_text`, at most `MAX_ANSWER` = 60,000
  characters, the same as a step value), outside the 16,000-byte cap that shortens the rest of a detail, and also when
  the crew did not finish or its answer was refused. So a step flow that ends in a report, not a draft step, shows its
  result. Kept only while Run history → step inputs and outputs (`step_io`) is on; never copied into the log line that
  closes the step.
- **Retention:** the daily `retention` job deletes log lines older than `runHistory.logRetentionDays` (90) and
  transcripts older than `runHistory.transcriptRetentionDays` (14). Runs, steps and cost stay.
- **Re-run** calls `POST /flows/{flow}/kickoff` (`triggered_by=manual`, the admin as actor) with the run's inputs or
  edited ones (the agent validates them). Not offered for drafting flows (Regenerate in the review queue), publish_flow
  (approval only), the news dispatcher (cron) and per-story news runs (the news run page). Cancel calls
  `POST /flows/runs/{id}/cancel`.

## Scheduling

Schedules are rows in `seo_flow_schedules` (web migration 0037, D-98), edited in **CrewAI console → Schedules**
(`/admin/crewai/schedules`): a name, the flow, a 5-field cron in an IANA time zone, the inputs the run gets, and a
switch. One CronJob (`seo-flow-dispatcher` in the site repository's `kubernetes/seo-agent-60-dispatcher.yaml`, every
minute) runs `python -m app.trigger dispatch`: one authenticated `POST /schedules/dispatch`, then `/quitquitquit`. The
agent (moks-seo-agent `app/schedules.py`) then, for each enabled schedule:

- takes the latest fire time within the catch-up window (`SCHEDULE_CATCHUP_MINUTES`, 60) that is after `armed_at`.
  The web app moves `armed_at` when the cron, time zone or switch changes, so a new or edited schedule never fires a
  time that has already passed; missed times are not replayed one by one (like `concurrencyPolicy: Forbid`);
- claims that slot (`20261119T0610Z`) with one conditional `UPDATE … where last_slot < slot`, so a retried CronJob, a
  second call or a second pod starts it once;
- starts the flow through `FlowRunner.kickoff(triggered_by="cron", actor="schedule:<name>")` with the schedule's
  inputs (checked by the flow's input model) and writes the outcome back: `last_status` started · already_running (a
  run of the same flow and target was going) · failed, `last_run_id`, `last_error`.

Only `CRON_FLOWS` can be scheduled (the agent refuses `triggered_by=cron` for any other flow). The fifteen built-in
schedules (`builtin`, the times the per-flow CronJobs had until 2026-11-19) can be edited, paused and reset to
`default_*`, not deleted; admins add their own. The agent may write only the `last_*` columns (`scripts/db-role.sql`).
Without the table the dispatcher answers 503 and starts nothing. Pause everything with
`kubectl -n jithendar patch cronjob seo-flow-dispatcher -p '{"spec":{"suspend":true}}'`. While the agent is on the web app's
in-process scheduler skips these job types (`FLOW_OWNED_JOBS`): gsc_sync, ga4_sync, technical_scan, recommendations,
drafts_weekly, report_weekly, report_monthly. Every other SEO job (keyword refresh, retention, outcomes, the digest,
links, DataForSEO, AI visibility, X topic spikes) is still made due by that scheduler from SEO settings, and since
D-170 it starts the job's own flow instead of queueing it (`src/lib/seo-intel/job-flows.ts`), with the slot as the
kickoff's Idempotency-Key; if the agent does not answer, the slot is asked for again on the next tick and nothing runs
in the web worker instead.

Missed and failed starts are checked by the web worker every 5 minutes (`src/lib/seo-agent/dispatcher-alert.ts`,
D-357), only while the SEO agent is in use: an enabled schedule with a due time after `armed_at` that was not started
within 15 minutes (`last_fired_at` older than it) counts as missed; a fire in the last 6 hours with `last_status`
failed counts as a failed start. Missed schedules on two rounds in a row are emailed once to the editorial alert
recipients, with a second email when they start again; each failed start is emailed once. The counts are exported as
`moks_schedule_dispatch_missed`, `moks_schedule_start_failed` and `moks_schedule_dispatch_check_timestamp_seconds`
(rules `SchedulesNotDispatched`, `ScheduleStartFailed`, `ScheduleDispatchCheckStale`).

## Internal API (seo-agent :8080, bearer `SEO_AGENT_TOKEN`)

```
GET  /flows                         every flow: inputs as JSON Schema, schedulable, approval_only, crews
POST /flows/{flow_name}/validate    {inputs} → {inputs} as the flow would get them, or 422
POST /flows/{flow_name}/kickoff     {inputs, triggered_by: cron|manual, actor?} → {run_id, status, existing}
POST /schedules/dispatch            start every schedule that is due (the dispatcher CronJob)
GET  /crews                         each crew's editable configuration as the code defines it (CREWS.md)
POST /crews/{crew}/validate         {config} → {config} as it would be stored, or 422 {issues}
GET  /flows/runs                    ?flow=&status=&draft_id=&limit=
GET  /flows/runs/{run_id}           status, current_step, outcome, outputs, error, tokens, cost (+ state)
POST /flows/runs/{run_id}/cancel
POST /review/{draft_id}/decision    {approve|reject|regenerate, approval_id, accepted_change_ids, edits, feedback}
POST /ask                           Ask the Blog (proxied by the web app's rate-limited /api/ask)
GET  /budget · /healthz · /readyz · /metrics
```

The web app's `/api/admin/seo/*` routes proxy to these through `src/lib/seo-agent/client.ts` and `orchestrate.ts`; the v2
review UI is unchanged (it reads the latest `seo_flow_runs` row for a draft).

## Operations

- <a id="failed-runs"></a>**Failed runs:** the CrewAI console (`/admin/crewai/runs?status=failed`) shows the failed
  step, its log and the model calls; Sync history and MCP `list_flow_runs(status=failed)` show the error; the
  state is kept in `state_json`. Fix the cause and rerun (Re-run, Run with parameters, the schedule's Run now, or for drafts
  "Regenerate"). Alert `SeoFlowRepeatedFailures`.
- <a id="agent-outage"></a>**Agent outage:** when the web app cannot reach the agent it uses the legacy path by itself
  (no new calendar drafts; scheduled posts publish from the web worker). After 10 minutes of that, the editorial alert
  recipients get one email, and one more when the agent answers again (`lib/seo-agent/agent-down-alert.ts`); metrics
  `moks_seo_agent_up` / `moks_seo_agent_down_seconds`, alert `SeoAgentLegacyFallback`. Check the reason on Settings →
  SEO agent (Check again), then the agent container's logs.
- **Stale flows:** `SeoFlowStale` fires when a flow hasn't succeeded within twice its schedule (from
  `seo_flow_last_success_timestamp_seconds`). Check the schedule's Last column in CrewAI console → Schedules,
  `kubectl -n jithendar get cronjob seo-flow-dispatcher` (and its last Jobs' logs) and the last runs.
- **Restarts:** since D-105 the agent is a container of every site pod (2–8 with KEDA), so several agents run at once.
  A run executes in the agent that started it; when that pod stops, any other agent fails the run within a minute
  ("interrupted by a restart", once its advisory lock is free); rerun it. A cancel that reaches another pod stops the
  run where it runs within 5 s (app/runs.py).
- **Cancel:** the review page's run strip or `POST /api/admin/seo/agent/runs/{draftId}/cancel`.
- **Emergency control (D-395):** Editorial → Calendar → Emergency control sets Normal, Drain (no new root run; queued
  ones held; running ones finish), Stop (no new run at all; running ones cancelled at their next step) or Human
  approval only. The agent reads it from `GET /flow-switches` every 30 s; its queue panel cancels single runs.
- **Metrics:** `seo_flow_runs_total{flow,status}`, `seo_flow_duration_seconds{flow}`, `seo_flow_step_duration_seconds{flow,step}`,
  `seo_crew_runs_total{crew,status}`, `seo_llm_tokens_total{model,purpose}`, `seo_llm_cost_usd_total{purpose}`,
  `seo_drafts_awaiting_review`, `seo_editorial_mode{mode}`, `seo_editorial_mode_changed_timestamp_seconds`, `seo_flow_last_success_timestamp_seconds{flow}`, `seo_ask_requests_total{outcome}`,
  `seo_embeddings_reindex_chunks_total`, `seo_mcp_requests_total{server,tool,status}`, `seo_mcp_auth_failures_total{server}`,
  `seo_mcp_request_duration_seconds{server,tool}`, budget ratios. All labels come from fixed sets.
- **Tracing:** OTel spans `flow.<flow>.<step>` and `crew.<name>` to the existing collector → Jaeger. CrewAI's own
  telemetry and tracing are off (`CREWAI_DISABLE_TELEMETRY`, `CREWAI_DISABLE_TRACKING`, `CREWAI_TRACING_ENABLED=false`,
  `suppress_flow_events`, `tracing=False`).

### Resources

| | |
|---|---|
| Production virtualenv | 161 locked packages (v3: 177): LangGraph/LangChain removed; anthropic 2.3.0, mcp 1.30.0, reportlab 5.1.0 added |
| Model | 127 MB (bge-small-en-v1.5 ONNX, 384 dimensions) |
| Image | v3 estimate ~0.7 GB; v4 drops the LangChain family and adds ReportLab (pure Python, ~4 MB). CI reports the real size; no container runtime here |
| Idle RSS / reindex peak | ~310 MiB / ~700 MiB (v3 measurements; the flows add no resident model) |
| Requests / limits | 250m / 768Mi and 1 CPU / 1280Mi; trigger pods 10m / 48Mi |
