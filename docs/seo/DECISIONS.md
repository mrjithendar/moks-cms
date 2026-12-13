# SEO intelligence platform: decisions and deviations

Each entry: what the brief asked, what the repository actually has, what was done and why.

## D-01 Commits and the PR, despite `AGENTS.md` rule 12
`services/www/AGENTS.md` says agents leave changes uncommitted. The owner's brief for this project explicitly asks for one
commit per phase on `feature/ai-seo-intelligence-platform` and a PR. The brief is the more specific, more recent
instruction, so commits are made **only on the feature branch**. Nothing is merged, force-pushed or deployed;
`master` is untouched.

## D-02 No Kubernetes CronJobs; the existing in-process worker schedules SEO jobs
The repo has a Postgres job queue (`src/lib/jobs.ts`) and a 30-second worker in every replica
(`src/lib/scheduler.ts`), and no CronJobs. Adding CronJobs would mean a second scheduler, a second container
entrypoint and new RBAC. Instead, `seoTick()` runs inside the existing worker: it checks the schedules stored in
the SEO settings, **enqueues** due jobs into the existing `job` table with a per-slot `dedupe_key`, and each
SEO job takes a **per-job-type lease** in Postgres before running. That gives the same guarantee as
`concurrencyPolicy: Forbid` (one run per type across both replicas) with no new workload.

Why a lease row (`seo_job_locks`) rather than `pg_try_advisory_lock`: the app talks to Postgres through a
postgres.js pool (up to 5 connections) behind PgBouncer. A session-level advisory lock is held by whichever pooled
connection ran the `SELECT`, and the matching unlock may run on a different connection, where it silently does
nothing, leaking the lock until that connection closes. A transaction-level lock would have to hold a transaction
open for the whole sync, which deadlocks PGlite (tests, local dev). The lease is acquired with one atomic
`INSERT … ON CONFLICT DO UPDATE … WHERE locked_until < now()`, released by holder id, renewed while a long run
progresses, and expires on its own if a pod dies mid-run.

## D-03 Docs live in `services/www/docs/seo/`, not `docs/seo/`
All project docs are in `services/www/docs/`; there is no root `docs/` folder.

## D-04 `audit_log` instead of a new `seo_audit_logs` table
`audit_log` already records actor, action, target, detail (before/after), IP, user agent and severity, and is
browsable and exportable in Admin → Audit log. SEO mutations write `seo.*` actions there.

## D-05 `setting` row `seo` instead of a `seo_settings` table
Every other feature keeps its settings as one validated JSON document in the `setting` table (practice,
integrations, email), with cross-replica cache invalidation (`cache-bus`). SEO settings (weights, schedules,
thresholds, recipients, LLM provider, property ids) follow the same pattern.

## D-06 "Accept" writes to the editor's working copy, never to the post
The CMS has versioning (`revision` = committed snapshots, `autosave` = one uncommitted working copy per user and
post). `updatePost` on a published post changes the live page at once, so the SEO platform **never calls
`updatePost` or `publishPost`**. Accepting a proposed edit writes it into the accepting admin's `autosave` copy
(based on their existing working copy if there is one). The editor then shows its existing "You have autosaved
changes … Restore / Discard" banner; a human restores, reviews the diff and presses Update/Publish. Rollback:
before commit, "Discard" (or Reject in the SEO panel, which restores the previous working copy); after commit,
the editor's existing revision restore. A test asserts that no SEO module imports a publishing function.

## D-07 Google APIs over REST with a hand-signed service-account JWT (no `googleapis` dependency)
Only three Google endpoints are needed (Search Analytics `query`, Analytics Data `runReport` /
`checkCompatibility`, optionally URL Inspection). OAuth for a service account is a single RS256 JWT exchange,
done with `node:crypto`. `googleapis` (~100 MB installed) would be the largest dependency in the app for that.
The key comes only from the environment (`GOOGLE_SEO_SERVICE_ACCOUNT_JSON`, in the existing `jithendar-com-env`
Secret); it is never stored in the database, logged, returned by an API, or sent to an LLM.

## D-08 No Helm chart / Argo CD app changes
The site is deployed with Kustomize by a person (`./deploy.sh`), not Argo CD; there is no Helm chart. Since no new
workload is added (D-02) and egress to Google (443) is already allowed, **no manifest change is required**. The
property ids are optional ConfigMap/Secret entries set with a new helper script, `scripts/set-seo-config.sh`, in
the style of the existing `set-*-config.sh` scripts.

## D-09 Reports: CSV + printable HTML instead of a PDF library
There is no PDF generation in the repo. Reports are exportable as CSV and as a print-optimised HTML page
(`/admin/seo/reports/{id}/print`) that the browser saves as PDF. Adding a headless browser or PDF library to the
image was not justified for a weekly admin report.

## D-10 Charts are dependency-free SVG
There is no chart library; the practice dashboard uses small accessible SVG components. The SEO dashboard follows
that pattern (`src/components/seo/Charts.tsx`).

## D-11 Migration rollback
The migrator is forward-only. The SEO migration is purely additive (`CREATE TABLE IF NOT EXISTS`, no changes to
existing tables). A matching rollback script is kept in `src/db/rollback/0011_seo_intelligence.down.sql`
(never applied automatically), and a test applies up → down → up on a clean PGlite database. Running the down
script in production deletes SEO data only, so it is a manual, owner-approved step (see BACKUP_ROLLBACK in
`OPERATIONS.md`).

## D-12 Alert rules are delivered as a snippet
Prometheus rules live in the separate `miniKube` repository. The SEO rules are provided in
`services/www/docs/seo/prometheus-alerts.yml` in the same format, for a human to add to that repo's `alerts.yml`.

## D-13 Internal-link relatedness without embeddings
No embedding store exists. Relatedness uses shared GSC queries (when synced), shared tags, category, and
configured related-category pairs. Adding a vector store was not justified.

## D-14 GA4 compatibility: tested allowlist plus an on-demand check
Every report the sync requests uses a fixed dimension/metric combination listed in `GA4_REPORTS`. "Test connection"
calls `checkCompatibility` for each of them against the live property, so an incompatible combination is reported
before a sync runs. The sync does not call it on every run (quota).

## D-15 `seo_url_map.article_id` references `post.id`
Bundled MDX articles that were never imported into the database have no `post` row; their URLs are still mapped
(by path) with a null `article_id`, as the brief allows. FKs use `ON DELETE SET NULL` because posts can be
permanently deleted from the trash.

## D-16 LLM settings are separate from the practice tutor's
The SEO platform reuses `callModel()` but has its own provider/model/key (sealed) in the `seo` settings,
**disabled by default**, so turning on SEO enrichment never changes the tutor's behaviour or budget.

## D-17 No CI workflow change
New tests live in `services/www/tests/` and run in the existing `npm test` step of `ci-jithendar-com.yml` (PR `check` job).
Dependency scanning already exists: Dependabot version and security updates for npm, Terraform and Actions
(`.github/dependabot.yml`). The project adds **no npm dependency**, so nothing new needs scanning. `npm audit` was run
locally in Phase 9 and its result is reported, but it is not added as a blocking CI step (it would fail on
pre-existing advisories unrelated to this work).

## D-18 Restart-safe alert inputs
Process counters reset on restart and are per replica, so "N consecutive failures" cannot be computed from them.
`seo_sync_consecutive_failures` and `seo_sync_last_success_timestamp_seconds` are gauges computed from
`seo_sync_jobs` at scrape time (cached 30 s with the other database gauges); alerts use them.

## D-19 Log correlation
The cluster's log collector keeps only allowlisted fields (`event`, `operation`, `outcome`, `errorCode`, `traceId`, …),
so a `correlationId` field would be dropped before Loki. Runs log `operation=seo_<job>` and `outcome`, and every job run
is inside a trace (`job seo` span); the run's `correlation_id` and `traceId` are stored on its `seo_sync_jobs` row,
which links the dashboard's Sync history to Loki/Jaeger.

## D-20 Grafana dashboard
`sites/jithendar.com/grafana/jithendar-com-seo.json` (uid `jithendar-com-seo`) is added to the existing folder synced by the shared
`grafana` Argo CD app. It only reads metrics/logs this site already exports. Like the other dashboards, it is loaded
after merge and an Argo CD sync of the `grafana` app (a person does that).

---

# v2 (branch `feature/seo-v2-drafts-review-ui`, from `feature/ai-seo-intelligence-platform` @ `ee8ab6c`)

## D-21 Approval publishes through the CMS's own update path (supersedes D-06 for approved drafts only)
v1 never wrote `post` (D-06). v2's brief asks that an explicit "Approve & publish" makes the page live. Automation
still stops at `ready_for_review`: generation, validation, merging and the weekly batch never write `post` (a static
test enforces this for every SEO module except `publish.ts`). Only `publish.ts`, called from the admin-only approve
route (same-origin, rate-limited, audit-logged) or from a schedule the admin set, calls `updatePost` with the
approving admin as actor and the draft's `base_version` as optimistic-concurrency guard. That is the same function
the editor's "Update" button uses, so permission checks, validation, revision history, redirects, IndexNow and cache
invalidation all apply unchanged.

## D-22 Claude is one more provider of `callModel`, via the official SDK
`@anthropic-ai/sdk@1.3.0` (released 2026-10-23, older than two weeks at install) is added as `provider: "anthropic"`
in `src/lib/practice/ai/providers.ts` (implementation in `anthropic.ts`). The SEO-specific parts (pricing, the
monthly cap, usage rows, Message Batches) live in `src/lib/seo-intel/claude.ts` and reuse the same client factory and
request builder, so there is one AI layer. The tutor's provider list (`AI_PROVIDERS`) is unchanged: Claude is not
offered to the Python-practice tutor by this work. The v1 SEO enrichment (`llm.ts`) can now also select Claude.

## D-23 The API key is a secret reference only
`ANTHROPIC_API_KEY` comes from the existing `jithendar-com-env` Secret. Unlike the v1 LLM key, it cannot be saved in
the database (no sealed copy), never appears in settings, logs or API responses.

## D-24 Structured output via `output_config.format`, validated twice
Every Claude response uses a JSON schema (`MODEL_OUTPUT_JSON_SCHEMA`) and is then validated server-side with zod and
the change-set validators (block exists, `before` matches exactly once, code untouched, no invented URLs, …). Any
schema or semantic failure triggers exactly one retry, with the validator's messages as feedback; a second failure
marks the draft `generation_failed` with the reason. Soft problems (lengths, unsourced technical detail, large
rewrites) do not retry; they become flags the reviewer sees.

## D-25 Internal links are never written by Claude
Claude may not add internal links (a validator rejects them). Links come only from the deterministic planner
(Phase 4), whose limits are testable and auditable. They are reviewed like any other change.

## D-26 Budget: hard cap from the environment, estimated before each call
`SEO_LLM_MONTHLY_BUDGET_USD` (default $15 when unset since v5; $10 before) is a ceiling the settings can lower but not raise. Before every
synchronous call and every batch, an upper-bound estimate (input characters / 3.5, full `max_tokens`) is checked
against month-to-date spend plus batch reservations; when it would cross the cap, nothing is sent, the draft records
"Paused", the weekly job reports `skipped/budget` and every `/admin/seo` page shows a banner. Prices are first-party
list prices (Sonnet 5.5 $2/$10, Haiku 5.5 $0.10/$0.50 per MTok; cache reads 0.1×, writes 1.25×; batches −50 %),
overridable with `SEO_LLM_PRICES_JSON`. Unknown models are priced at the most expensive known rate.

## D-27 Weekly generation uses Message Batches; "regenerate now" uses the synchronous API
The weekly job submits one batch (custom_id `d_<draftId>`), reserves its estimated cost, and an hourly
`drafts_poll` job applies results. A batch result that fails validation gets its single retry through the
synchronous API. The Batches API rejects `fallbacks`, so batch requests carry none; synchronous Sonnet/Opus calls use
the server-side refusal fallback (`fallbacks: "default"`, beta `server-side-fallback-2026-07-01`).
User-triggered generation runs as a `seo_draft` job in the existing queue, so the request returns immediately.

## D-28 Style guide is generated, and also compiled into the app
`scripts/seo-style-guide.ts` measures the articles and writes `docs/seo/STYLE_GUIDE.md` plus
`src/lib/seo-intel/style-guide.ts` (same text), because `docs/` is not in the runtime image. It is the second cached
system block (after the rules), so it is billed at cache-read rates after the first call in a 5-minute window.

## D-29 `seo_audit_logs` → the existing `audit_log` (D-04 continues)
Every v2 action (generate, decide change, approve, schedule, publish, verify, submit, rollback, reject) is written to
`audit_log` as `seo.draft.*` / `seo.submission.*`, like v1.

## D-30 News articles
News drafts are generated like blog drafts but with their own category set (default: title/meta, alt text, internal
links — no body rewrites of reported facts) and appear in a separate News tab of the queue and recommendations.

## D-31 Submission only after verification; the editor's IndexNow ping only on visible changes
`updatePost` gained `notifySearchEngines: false` so an approved draft is submitted only after the live page passed
verification (the existing hook would otherwise ping IndexNow before the check). Independently, the existing
editor hook now skips saves that change no visible field, and goes through the batched submission log instead of one
job per URL. Legacy queued `indexnow` jobs still drain through the old handler.

## D-32 No Google Indexing API; sitemap resubmission needs Full permission
See SUBMISSION.md. The write scope is requested only for `sitemaps.submit`; syncs stay read-only.

## D-33 IndexNow key generated automatically, unless turned off
The first SEO submission generates a key (via the existing Admin → Integrations code path, audit-logged) when none
exists. If an admin turned IndexNow off, it stays off.

## D-34 Link relevance uses TF-IDF, not embeddings
There is no embedding store (v1 D-13). TF-IDF over title/headings/body plus shared GSC queries, category and tags.

## D-35 Popover built in-repo
The brief asks for the existing UI library's Popover/HoverCard; the repo has none (only a modal Dialog). A small
accessible Popover (`components/seo/Popover.tsx`) implements hover (mouse only) / focus as tooltip with
`aria-describedby`, click/tap as non-modal dialog with focus trap, Esc everywhere.

## D-36 Keyword data is Search Console only
No search volume or keyword difficulty columns: no licensed third-party source is configured. Expected CTR comes from
the site's own curve (positions with < 200 impressions in 90 days use the v1 yardstick, and the page says how many).

## D-37 Admin CSS split from public CSS
The new admin UI added ~20 KB of utilities to the single render-blocking stylesheet that public pages load, and the
first "after" Lighthouse run showed it (article LCP +2 %, consistent across runs). `globals.css` now excludes
`components/seo` and `app/admin/seo` with `@source not`; those get `app/admin/seo/seo.css`, loaded only by the SEO admin
layout. The theme moved verbatim to `theme-tokens.css` so both stylesheets share it.

## D-38 E2E-only verification origin
`SEO_VERIFY_FETCH_ORIGIN` lets a local E2E run verify against `http://localhost:…` (the SSRF-safe fetcher refuses
loopback by design). Ignored when `APP_ENV=production`; only `localhost` / `127.0.0.1` accepted.

## D-39 The SEO snapshot URLs
The brief asks for the 20 most-trafficked URLs; there is no traffic data locally. The committed snapshot covers the home
page, the indexable category pages and the newest articles of the bundled content (20). `SEO_SNAPSHOT_URLS` takes the
real top 20 from Search Console for a production check.

## D-40 Public-site additions that were already there
Reading width (~70ch), skip link, reading time, "Updated" date, author box, breadcrumbs + BreadcrumbList, copy button and
language label, mobile TOC, instant search and self-hosted fonts with `font-display: swap` already existed and were left
as they were. Added: fence-meta filenames and line highlighting (opt-in; existing articles render unchanged),
TOC scroll-spy (~1 KB), related reading from the internal-link graph, series/topic previous-next, category "Start here"
hub row. Nothing in metadata, JSON-LD, canonicals, sitemap or robots changed (snapshot test).

---

# v3 (branch `feature/seo-v3-orchestration`, from master `b08d54a`)

## D-41 Library versions and the two-week rule
The brief asks for the latest stable releases. The v1/v2 rule is the newest stable release that's at least two weeks
old at install time. On 2026-11-10 that gives `langgraph==1.2.18`, `langgraph-checkpoint-postgres==3.2.0`
(`langgraph-checkpoint` 4.3.1), `langchain-core==1.7.0`, `langchain-anthropic==1.7.6` (anthropic SDK 1.17.0),
`langchain-text-splitters==1.1.3`, `crewai==1.15.30` (pydantic 2.12.5, which crewai caps below 2.13),
`fastapi==0.162.0`, `uvicorn==0.54.0`, `psycopg[binary]==3.3.6`, `psycopg-pool==3.3.3`, `onnxruntime==1.31.1`,
`tokenizers==0.23.3`, `numpy==2.5.4`, `prometheus-client==0.26.0`, `opentelemetry-sdk`/`-exporter-otlp-proto-http`
1.45.1, Python 3.13 (crewai needs < 3.14 and numpy ≥ 3.12). The direct pins are exact, and `uv.lock` pins all 177.
`tool.uv.exclude-newer = "2 weeks"` applies the same rule to transitive dependencies on every re-lock, Dependabot's
included (cooldown 14 days). API names were checked against the installed packages: `interrupt`, `Command(resume=)`,
`RetryPolicy`, `AsyncPostgresSaver`, `with_structured_output(include_raw=True)`, and CrewAI `Agent`/`Task`/`Crew`/
`Process.sequential`/`BaseLLM.call`. pip-audit's own dependencies conflict with crewai's `tomli-w` pin, so CI runs
it in isolation (`uvx`) on the exported production lock.

## D-42 A Python service, `services/seo-agent`
CrewAI is Python-only, and the backend is Next.js/TypeScript, so the agent layer is a separate FastAPI service, as
the brief planned. It has one replica and a ClusterIP Service only. Service-to-service auth uses bearer tokens from
Secrets. Istio STRICT mTLS already encrypts the hop, but every pod here runs as the `default` service account, so mTLS
identity can't tell the site from other pods. Two tokens are used, one per direction, so a leak in one direction
doesn't give the other.

## D-43 The approval gate lives in the web app
The brief keeps human approval as the only way to publish. Trusting the agent's `approve` decision wouldn't be
enough, because anything that can call `/runs/{id}/resume` could forge one. So the admin approve route records an
approval (`seo_draft_approvals`: approver, exact accepted change ids, expiry, single use), and the agent's publish
callback goes through `publishWithApproval`, which re-checks all of it plus "approver still admin". The agent's
writes are limited to its own drafts, with every change saved as `pending`. The static no-publish test now also scans
`src/lib/seo-agent`, and `publishNewArticle` was added to the allowed callers of `updatePost`.

## D-44 v2 code is called, not reimplemented: a callback API on its own port
Prompts, validators, the link planner, publish/verify/submit and the SSRF-safe fetcher are TypeScript. The agent
calls them through `/internal/seo-agent/*`, which is served by a separate listener in the web process (port 9465,
like the metrics port). It has a `jithendar-com-internal` Service that the VirtualService never routes, a
NetworkPolicy that admits only `seo-agent`, and a token compared in constant time. A contract test checks every client
call against the parsed route table. Agent documentation fetches go through the same SSRF-safe fetcher with a
documentation allowlist, so the agent itself needs internet egress only for the Anthropic API.

## D-45 Direct SQL for pgvector, and a custom chunker
`langchain-postgres` (0.0.19) owns its table layout. The brief's `seo_article_chunks` needs an article foreign key,
heading path, anchor and content hash, and the column dimension follows the embeddings model. Direct SQL is simpler,
so `langchain-postgres` isn't installed. LangChain is still used for the model wrapper (`langchain-anthropic`,
`langchain-core` messages) and LangGraph. LangChain's `MarkdownHeaderTextSplitter` was tried and dropped: it removes
blank lines, so paragraph boundaries are lost, and it can't tell repeated headings apart, which breaks rehype-slug's
`-1` anchors. Both were caught by tests. `seo_article_chunks` is created by `seo-agent` when the extension exists,
not by the web app's migrations.

## D-46 No Message Batches inside graphs
`weekly_recommendations` fans out to `optimize_article` children. Each child needs its model answer inline
(validate → one retry → human_review), and a batch result can take up to 24 hours. Children therefore use the
synchronous API with prompt caching, with concurrency capped at 2. The legacy path keeps Batches (−50 %); the
difference is about $1 a month at the current size (COSTS.md).

## D-47 CrewAI's unused stores
**The lancedb half was replaced by D-91 (2026-11-17) and is back since D-103 (2026-11-26): LanceDB is overridden away again.** The chromadb half stands.

crewai 1.15 hard-requires chromadb and lancedb for memory features this service never enables (`memory=False`).
lancedb (with pyarrow, ~290 MB) is excluded with a uv override marker that never matches; a test asserts it isn't
installed. chromadb stays because crewai imports it at load. The production venv went from 761 to 469 MB.

## D-48 Ask-the-Blog spend is separate from the admin budget
The brief asks for a daily public cap separate from the admin budget. Public rows (purpose `ask…`) are excluded from
the monthly admin total in both the agent's guard and v2's `budgetState`, so a busy assistant can never pause
drafting. The daily cap also bounds the public month (≤ 31 × daily).

## D-49 Kustomize groups, not Helm or Argo CD
The site has no Helm chart and isn't an Argo CD app (D-08). The agent is a new manifest group `seo-agent-*.yaml`
(`scripts/manifests.sh seo-agent`), applied by a person once its Secret and pgvector exist. CI renders it, and applies
the Deployment, Service and ConfigMap kinds only via the existing applier. `CronJob` is classified as manual (a
schedule that runs workloads stays a person's decision). The reindex CronJob calls the service and then the Istio
sidecar's `/quitquitquit`, so the Job completes in the mesh. The Deployment uses `Recreate`, so two pods never drive
the same runs.

## D-50 The orchestrator stays `legacy` until switched
`SEO_ORCHESTRATOR` defaults to `legacy`. That makes rollback a config change, and merging this branch changes nothing
until the agent, its Secret and pgvector are in place. Drafts remember their owner (`thread_id`), so switching modes
never strands one.

## D-51 Tracing and telemetry
OTel spans per node and per crew run go to the existing collector (`OTEL_EXPORTER_OTLP_ENDPOINT`, then Jaeger; this
cluster uses Jaeger, not Tempo). LangSmith is off (`LANGSMITH_TRACING=false`). CrewAI telemetry and tracing are off
via `CREWAI_DISABLE_TELEMETRY`, `CREWAI_DISABLE_TRACKING`, `CREWAI_TRACING_ENABLED=false` and
`CREWAI_DISABLE_VERSION_CHECK`, as read in crewai_core 1.15.30. `OTEL_SDK_DISABLED` is deliberately **not** set: it
would silence this service's own tracing. Langfuse (self-hosted) is documented as an option and not deployed.

## D-52 Phases 1–5 in one commit
The service's modules depend on each other (`main.py` wires graphs, crew, index and ask together), so Phases 1–5 landed
in one commit (`d0aeea7`) that builds and passes tests. Phase 6 (deploy/CI/observability) and Phase 7 (docs) are
separate commits.

## D-53 Dependency audit findings (pip-audit, 2026-11-10)
- `oauthlib 4.0.0` → **4.0.1** (CVE-2026-49272, device-flow token disclosure). 4.0.1 is 10 days old, so it's a
  deliberate exception to the two-week rule: a released security fix beats the waiting period (`constraint-dependencies`
  + a per-package `exclude-newer-package` in `pyproject.toml`). oauthlib is a transitive dependency of crewai; this
  service runs no OAuth flow.
- `chromadb 1.5.9`: PYSEC-2026-311 and -3813/-3814/-3815, with **no fixed release**. crewai pins `~=1.5.9` and imports it
  at load, so it can't be removed (D-47). The advisories concern a Chroma server or client (pre-auth code injection,
  tenant/RBAC checks). This service never starts or connects to one: crewai memory and knowledge are off, and
  NetworkPolicy allows no inbound traffic except from the site, the reindex job and Prometheus. **Accepted risk**,
  ignored by those exact IDs in CI. Revisit when crewai allows a fixed chromadb.
- **Hardened 2026-11-13** (Dependabot #4–#7: GHSA-f4j7-r4q5-qw2c / CVE-2026-45829, GHSA-2wm9-hf6c-p5cr / CVE-2026-45830,
  GHSA-xph7-9rjv-w5fr / CVE-2026-45831, GHSA-36p7-vc44-83pf / CVE-2026-45833; every chromadb ≤ 1.5.9, still no fixed
  release, and crewai 1.15.30 still pins `chromadb~=1.5.9`). Rechecked: crewai imports `chromadb.config`, `chromadb.api`
  types and the embedding-function modules at load (`crewai.memory` → `crewai.rag`), so chromadb can't be overridden
  away. Importing every `app.*` module loads none of the vulnerable parts. The Dockerfile now deletes them from the image:
  `chromadb_rust_bindings` (the `chroma run` server, 50 MB), `chromadb/server`, `cli`, `app.py`,
  `auth/basic_authn`, `auth/simple_rbac_authz` and `bin/chroma`. The build fails unless `crewai` still imports and
  `chromadb.server` no longer does. `tests/test_chromadb_surface.py` fails if a service module ever imports one of them.
  The full test suite passed with them removed (only the macOS-local LightGBM/libomp failures, unrelated). The
  installed version is still 1.5.9, so scanners keep reporting it; the alerts are "vulnerable code not used".

---

# v4 (branch `feature/seo-v4-crewai-mcp`, from master `7ac533f`)

## D-54 Versions and the APIs checked
The brief asks for the latest stable releases; the v1–v3 rule is the newest stable release at least two weeks old
(cut-off 2026-10-27). Checked on PyPI/npm on 2026-11-10:
- **crewai 1.15.30** (kept; 1.15.39 is one day old). APIs read from the installed package, not from memory:
  `Flow[State]`, `@start`/`@listen`/`@router`/`or_`, `kickoff_async(inputs=…)`, state restored by `inputs["id"]`,
  `FlowPersistence` (`init_db`, `save_state`, `load_state`; sync), `@persist(backend)` at class level with an instance
  `persistence=` that overrides it, `suppress_flow_events`, `BaseLLM.call`, `Crew(max_rpm=…)`, `Agent(max_rpm, max_iter,
  max_execution_time, allow_code_execution)`. Differences found and handled: (1) a Flow auto-creates CrewAI's unified
  `Memory` (LanceDB, which v3 excluded) unless the class sets `_skip_auto_memory`; (2) `@persist()` without a backend
  creates a SQLite `flow_states.db` even when an instance backend is passed (hence `INSTANCE_ONLY`, D-57); (3) a router
  label equal to a method name is refused (labels carry a `to_` prefix); (4) `@start`/`@listen` methods inherited from a
  base class are not registered (each job flow is built by a factory); (5) a flow method named `validate` shadows
  pydantic's `BaseModel.validate` (renamed `validate_draft`; mypy found it).
- **anthropic 2.3.0** (newest ≥ 2 weeks; 2.7.0 is one day old). LangChain's `ChatAnthropic` is gone; the official SDK is
  called directly: `messages.parse(output_format=Model)`, `messages.create`, `messages.stream`, and the beta namespace
  for Sonnet/Opus with `betas=["server-side-fallback-2026-07-01"], fallbacks="default"`. 2.x sends API version
  2026-10-21: no `temperature`/`top_p`/`top_k` are sent (none were), credentials as `Authorization: Bearer`. Usage:
  `input_tokens` is already the uncached part; cache reads/writes come separately. A test checks the exact request body.
- **mcp 1.30.0** (newest 1.x). mcp 2.3.0 is the newest stable, but crewai 1.15.30 requires `mcp<2`. FastMCP: Streamable
  HTTP (`streamable_http_app`, `stateless_http`), `TransportSecuritySettings` (Host/Origin), `token_verifier` +
  `AuthSettings(resource_server_url, required_scopes, validate_token_resource=True)` (401 + `WWW-Authenticate
  resource_metadata`, 403 `insufficient_scope`), `ToolAnnotations`.
- **reportlab 5.1.0** (report PDFs, D-61). **MCP Inspector 2.12.0** for manual verification.
- Removed: langgraph, langgraph-checkpoint-postgres, langchain-core, langchain-anthropic, langchain-text-splitters
  (177 → 161 locked packages).

## D-55 Claude for the crews: a CrewAI `BaseLLM` over the Anthropic SDK
"Use CrewAI's LLM layer with Claude": CrewAI's extension point for models is `BaseLLM`, and `ClaudeCrewLLM` implements it
on top of this service's `AnthropicLlm`, so every crew call shares the budget guard, usage rows, prices, refusal fallback
and caching with everything else. CrewAI's built-in Anthropic provider (`crewai[anthropic]`) would also stamp
`cache_control`, but pins `anthropic~=0.73`, which conflicts with 2.3.0, and would bypass the budget guard.
**Prompt caching:** supported; the stable prefix (untrusted-data rule + the agent's system prompt) is a cached system
block. Per-agent models: `SEO_CREW_MODELS` (`"<crew>.<agent>"` → model).

## D-56 Split-flow approval instead of CrewAI human feedback
As the brief requires. Drafting flows end at `ready_for_review` with their state in `seo_flow_runs`; the web review UI
records the approval (v3 D-43 unchanged) and `POST /review/{id}/decision` starts `publish_flow`. CrewAI 1.15 has
`@human_feedback` / async pending feedback, which persists a paused flow; it isn't used because the approval must be
recorded and re-checked by the web app, and nothing should depend on a paused run surviving deploys. `publish_flow` is
refused for every trigger but `approval` (run-manager policy), and the decision endpoint is the only code that sets it.

## D-57 Flow persistence and locks in the one Postgres
`PgFlowPersistence` (a CrewAI `FlowPersistence`) writes each step's state into the run's `seo_flow_runs` row through a
2-connection sync pool (CrewAI calls `save_state` synchronously). Never SQLite: classes use `@persist(INSTANCE_ONLY)`, a
backend that raises, and each instance gets the Postgres one; a test asserts no `.db` file appears. One active run per
flow + target: partial unique index + a session advisory lock on a dedicated connection for the run's lifetime (v1 D-02
avoided advisory locks because a *shared* pool may unlock on another connection; a dedicated connection doesn't have that
problem, and PgBouncer session mode keeps one server connection per client connection). Runs are not resumed after a
crash: they're failed on start-up and rerun from the beginning (idempotent steps), as the brief specifies.

## D-58 Ask the Blog stays a pipeline; v3's graph code became plain functions
Not a Crew or a Flow (brief). The v3 graph's node functions were kept verbatim as one async pipeline
(`app/services/ask_pipeline.py`), so its guards and tests carry over; the public MCP `ask_blog` uses it.

## D-59 Report numbers are checked mechanically
The Report Crew gets labelled, pre-formatted facts; `check_numbers` requires every number in the narrative to equal a
fact at the precision written, and ISO dates to be period dates. A mismatch fails the run (`report_mismatch`): the
narrative is neither stored nor emailed. The numbers-only PDF is still saved, since its figures come straight from the
data. The web callback refuses to store a narrative whose check didn't pass (second gate).

## D-60 The admin MCP authorization server is a minimal one inside the site
Better Auth 1.7.18 here has no OAuth-provider/MCP plugin; it moved to `@better-auth/oauth-provider`, whose matching
versions (1.7.16–1.7.19) are all under two weeks old, and which adds five tables, its own consent flow and JWT key
management. A heavyweight identity server (Keycloak, Authentik) would cost more memory than the agent itself on
Minikube. So the web app implements the minimum compliant set: RFC 8414 + RFC 9728 metadata, RFC 7591 registration (public
PKCE clients only), an admin-only consent page on the existing session, `authorization_code` + PKCE S256, rotating refresh
tokens with reuse detection, RFC 7009 revocation, RFC 8707 resource binding. Tokens are opaque and stored as SHA-256
hashes in the shared Postgres; the resource server verifies them with one lookup (and that the grant's user is still an
admin), so there are no signing keys and revocation is immediate. Trade-off: ~400 lines of security code to maintain
instead of a library; covered by 6 web tests and the end-to-end Inspector check. Revisit when the Better Auth plugin
matures (it would replace `src/lib/mcp-oauth` and the 0016 OAuth tables).

## D-61 Report PDFs: ReportLab in the agent, stored in R2 by the web app (owner request, 2026-11-10)
The owner asked for weekly/monthly reports as rich PDFs saved in R2 (v1 D-09 had chosen print-to-PDF). ReportLab is pure
Python (no Cairo/Pango system libraries, unlike WeasyPrint), so the CPU-only slim image stays slim. `report_flow`
renders the PDF (cover, KPI cards with direction-aware deltas, daily-clicks chart vs. the previous period, top-articles
chart, the checked summary, styled tables) and hands it to the web callback, which stores it with the site's existing R2
client under a private, unguessable key; admins get a 5-minute presigned link. The legacy path (SEO_ORCHESTRATOR=legacy)
still produces CSV + printable HTML only.

## D-62 MCP on its own port; Kong entities as a decK file
The brief mounts both servers in the seo-agent app. They run in the same process, but on a second listener (8090), so the
NetworkPolicy can admit the gateway to MCP only: a public request can never reach `/flows/*` or `/review/*` on 8080, even
if a route were misconfigured. Kong on mk4 runs in DB mode with entities in the tools repository (branch
`feat/kong-db-migration`); there are no Kong CRDs here. The additive entities are delivered as
`kubernetes/kong/seo-agent-mcp.deck.yaml` (tagged, for `deck --select-tag`), outside the kubectl glob, unapplied. Master
currently routes through the Istio gateway and the namespace is STRICT mTLS, which the Kong branch predates; the exact
mesh steps for either gateway are in MANUAL_SETUP §27. No existing route, plugin or certificate was changed.

## D-63 Each job runs once: CronJobs own the flow jobs, the web scheduler skips them
With `SEO_ORCHESTRATOR=crewai`, `seoTick` skips gsc_sync, ga4_sync, technical_scan, recommendations, drafts_weekly,
drafts_poll, report_weekly and report_monthly; one `seo-flow-*` CronJob per flow triggers them. A scheduled job flow
passes a dated slot, and the web runner skips a type whose scheduled run for that slot already exists, so even an overlap
during the switch can't run a job twice. Keywords refresh, retention, outcomes and the digest stay in the web worker
(not AI workflows; no flow in the brief). Schedules live in the CronJob manifests (the brief's "Helm values"; there is
no Helm chart here, v1 D-08). The v3 `seo-agent-reindex` CronJob is replaced by `seo-flow-reindex`.

## D-64 Shared service functions
`app/services/{content,review,seo_data}.py` are the single implementation behind the internal API, the crews' tools
(`vector_search` calls `content.search`) and both MCP servers. The admin read tools wrap the web app's own TypeScript read
models (`overview`, `keywordTable`, `articlePanel`, `reviewQueue`, `getDraft`, `latestScan`) through new callback routes,
so MCP shows exactly what the dashboard shows. `explain_traffic_change` is the one new query (period-over-period by
query/page, device and country from `seo_gsc_query_daily`).

## D-65 Phases 1–5b in one commit
As in v3 (D-52): the Python flows, the web callbacks they call and the contract test that ties them together only build
and pass together. Phase 6 (deployment) and Phase 7 (docs, tests) are separate commits. Two owner requests made during
the work (the admin menu layout and the sync-history error popover) were committed separately so they can ship to master
on their own.

---

# v5 (branch `feature/seo-v5-ml-rag`)

## D-66 Kube-context guard: explicit or confirmed, never hard-coded
Every cluster-changing script sources `scripts/lib/kube-context.sh`. It resolves the context from `KUBE_CONTEXT` or, failing
that, the current context (no name is hard-coded, so the 2026-11-10 removal of `--context mk4` stands), checks that it
exists, prints it with its API server, and pins every kubectl call to it with `--context` (a `kubectl config
use-context` in another terminal can't redirect a running script). Only an implicit context is confirmed, and only on a
TTY with `YES` ≠ 1, so CI and pipes never block. Calls that bring a generated kubeconfig (`--kubeconfig`, the CI
setup scripts) use `command kubectl` to bypass the wrapper. `manifests.sh` only prints and has no guard. Tested with
a stub kubectl in plain bash (bats isn't installed here or on the runner image by default).

## D-67 Budget default $15; per-flow cost from seo_flow_runs
The admin month is estimated at $8–10.5 (COSTS.md), too close to $10. The default is now $15 in all three places (web
default, agent default, `seo-agent-config`). The per-flow breakdown reads `seo_flow_runs.cost_usd`, which the agent's
persistence already writes per run, so no column was added to `seo_llm_usage`; the remainder of the admin month is
shown as "outside flows". The 80 % alert (`SeoLlmBudget80`) already existed.

## D-68 Image size gate against a committed baseline
`scripts/image-size.sh` reports uncompressed (`docker image inspect`) and compressed (`docker save | gzip`, close to the
registry's gzip layers) sizes in the job summary and fails above +15 % of `image-size-baseline.json`. The seo-agent gate
runs on the pull-request build (amd64); the web image is only built at release, so its gate runs there, before the
push. A baseline with null values reports and warns instead of failing, until it is filled from a CI run: this machine
has no container runtime, so no size was invented.

## D-69 One generated alerts file for the miniKube repo
`scripts/build-alerts.py` combines the SEO and news groups into `docs/seo/alerts-for-minikube-repo.yaml`; the sources
stay where they were (D-12). CI checks staleness and runs `promtool check rules` from the pinned `prom/prometheus:v3.5.0`
image; promtool isn't installed on this machine (and downloading it was not allowed), so local runs do structural checks.

## D-70 Token chunking with code windows; one row per window
The chunker budgets tokens with the model's tokenizer (target 350, hard max 480, prefix included). An oversized code
block keeps one display copy (`content`) and is embedded as overlapping windows, one row each (`part`, `embed_text`),
so `similar_articles`' mean embedding and the HNSW index need no change; retrieval merges windows by content. The
chunker version is in the stored hash, so the first reindex after deploying re-embeds everything once. Measured: v4 had
16 % of inputs over 512 tokens; v5 has none.

## D-71 Retrieval defaults decided by the eval set: vector, ≤ 3 per article
Hybrid (RRF over pgvector + `tsvector` + exact identifiers) is built and tested but not the default: on the 55-question
set it does not beat vector on Recall@3 (95.7 vs 100 at ≤ 3 per article; a tie at ≤ 2) and has fewer anchor hits.
Diversification is 3 per article, not the brief's 2: 2 cost 10.7 points of section-anchor hits for no recall gain.
Both are one environment variable (`RAG_MODE`, `RAG_MAX_PER_ARTICLE`). The eval set saturates article-level Recall@3,
so a harder set should come before revisiting this (RAG.md "Reading it honestly").

## D-72 ASK_BLOG_MIN_SCORE 0.66, applied to cosine before fusion; retrieval logged per question
The floor is calibrated on the eval set (highest floor losing no expected answer) and stays a cosine pre-filter in
both modes; `Hit.score` keeps meaning cosine everywhere. `seo_ask_log` gains `retrieval` and `prompt_version`
(migration 0018) so `scripts/rag_calibrate.py` can check the floor against real traffic. It prints, never applies.

## D-73 The grader names the relevant excerpts (ask-blog-v3)
`Relevance.relevant_excerpts` is optional (default `[]` = all), so an older or cached grader answer and the fake model in
tests keep v4 behaviour. The answer step sees only the named excerpts, renumbered; citations map back to them.

## D-74 Reranker left off without downloading a model
Its gate (+3 points of Recall@3) is unreachable when Recall@3 is already 100 %. Downloading and measuring a 280 MB model
that cannot be enabled was skipped; the code and eval config stay for a harder set.

## D-75 STL in numpy, not statsmodels
The brief names statsmodels for STL, and the rules allow a new library only if nothing installed can do the job.
statsmodels needs pandas and patsy (~100 MB installed) for one function; STL is iterated LOESS, which numpy does.
`app/seo_ml/stl.py` follows Cleveland et al. (1990), with a vectorised LOESS for evenly spaced days that matches the
reference loop to 1e-15 (tested), and yearly seasonality by a second STL pass (MSTL-style). Decay detection adds a
last-week confirmation to the brief's conditions, because STL's trend at the end of a series cannot yet tell a dip that
just ended from a decline. The detector was designed on one seed range and is judged on a held-out range.

## D-76 One flow, one registry, one decision function
All five models are steps of `seo_ml_flow` and register versions in `seo_ml_models` through one `register()` (activation
rule, carried-over review, automatic fallback with a metric). The web app decides "model or rule" in one place
(`ml.ts mlDecision`: override, active, fresh within 14 days), and every consumer labels its output with that decision.
Outputs are written even for inactive models, so "force the model" works and the Models page can show them.

## D-77 Clusters and intents reach the existing tables at refresh time
The keyword views, content gaps and "Asked on site" already read `seo_query_clusters` / `seo_query_intents`. The daily
keyword refresh copies the model's clusters (plus token-set clusters for queries the weekly model hasn't seen, id-offset)
and the confident intent predictions into them, with a `source`, instead of rewriting every reader. Ask-the-Blog gaps
are embedded in the same HDBSCAN run as `ask:<normalized>` rows.

## D-78 Cluster activation gates on ARI, purity within 0.05
Purity alone rewards over-splitting (singletons score 1), which is what token-set clustering does; the brief asks to
compare ARI and purity. ARI must be strictly higher; purity may be at most 0.05 lower; inverse purity is reported.

## D-79 Related articles: an A/B by id parity; link ranking only uses an active model
The public block shows the model's list on even article ids while the model is `experiment_running`, measured with a
consent-gated `related_click` GA4 event. Internal-link candidate ranking uses the model's score (25 % blend) only when
the model is active or forced, so an unvalidated experiment can't change draft links; the v2 link limits stay in the
planner. GA4 page-pair data is fetched outside `GA4_REPORTS`, so a property that rejects the pair can't fail the sync or
"Test connection".

## D-80 Settings improvements as their own commit (owner request during v5)
The owner asked for better SEO settings mid-build and chose: organise the form (tabs, change tracking, defaults, field
errors), a connections card, and ML/RAG controls. The first two were committed separately (`de84e76`); the ML/RAG
card ships with Phase 3 because it needs the model registry.

## D-81 SEO-ML review fixes: reviews bound to a configuration, leakage-free priority, honest intent metrics
- **Decay.** The activation benchmark is a fixed set of held-out seeds, so it gives the same answer every week, and a
  review used to carry over to every retrain that passed it, even after `DecayConfig` or the method changed. A review
  now binds to `review_key` (method + a hash of the config) and carries over only while the key matches and the real
  back-test's Jaccard agreement with the rule stays within 0.15 of the reviewed version's. Activation also needs the
  back-test's alerts within 1.5 × the rule's (+ 2). The benchmark gained zero-inflated pages and step changes (gain:
  negative; loss: positive), which showed the detector catches fewer abrupt step losses than the rule; that is
  reported, not tuned away.
- **Priority.** `outcomes()` used the post body, decay signal, intent and cluster as they are today, i.e. after the
  change it measures. With no snapshot of those at implementation time, they were dropped rather than kept (no
  web-app change: `score_inputs` and the evidence are already frozen once a recommendation leaves review, and
  `baseline_metrics` is captured at "implemented"). One 10-row hold-out was replaced by expanding-window CV and a
  bootstrap CI; a proposal needs the CI's lower bound above 0.
- **Intent.** `MIN_TRAIN` 60 → 300; stratified 5-fold × 2 for the metrics; the threshold is tuned on a calibration
  split of each training fold, so "accuracy when confident" is no longer measured on the rows that chose the threshold.

## D-82 LLM review fixes: book every call once, reserve before calling
A call that stops at `max_tokens` raises `Truncated` (a subclass of `InvalidOutput`, so existing handlers fall back
instead of shipping half a text); a stream closed by the client is booked from an upper-bound estimate in its
`finally`; a schema miss the SDK raises before returning the message is booked as an estimate (`schema_estimated`)
rather than not at all, because `messages.parse` has no raw-response variant to read usage from. The budget guard holds
each call's estimate as pending spend until it is booked: concurrent calls no longer pass on the same reading.
In-process only; a cross-replica reservation (row or advisory lock on `seo_llm_usage`) waits for a second replica.
Spans are emitted after the call (start time kept), because a streamed call lives across generator yields where a
context-managed current span would be detached in another context.

## D-83 Dimension change: build next to the live table, swap when complete
Dropping the live table on start-up lost the index on a failed or reverted provider change. The new table is built
as `seo_article_chunks_next` and swapped in one transaction after a complete reindex. Answers still fall back until
the swap (old vectors can't be searched with the new model), so no automatic reindex was added to start-up: the
container builds before the web app is guaranteed reachable, and the manual step was already documented.

## D-84 Ask the Blog: stream only after a valid citation; narrower injection filter
Deltas used to go out before `guard_output`, so a link or an uncited (later discarded) answer could reach the reader.
Streaming now starts at the first in-range `[n]` and strips links per whitespace-bounded piece. The injection filter
refused honest questions on an AI blog ("how do I write a system prompt…", a reader named Dan): it now matches only
phrasing aimed at this assistant's prompt and a capitalised `DAN`. The eval set's hard questions and the opt-in
generation eval (citation precision, faithfulness via an `eval_judge` call) replace a CI recall gate, which hashed
embeddings can't make meaningful.

## D-85 SEO is part of the CMS; calendar articles are written into their CMS draft post (owner request 2026-11-11)

"Do not make anything separate, integrate the SEO dashboard into the CMS." Two changes:

- **One admin shell.** The SEO section rail is gone; every SEO page is an item in the main admin sidebar (Editorial calendar and AI review queue under Content, analysis pages under SEO, SEO settings/integrations/MCP under Site, sync history and ML models under Operations). URLs are unchanged. The dashboard keeps its view controls and ⌘K palette.
- **No separate review step for calendar articles.** When the Editorial Crew saves a calendar draft, `seo-intel/handoff.ts` writes its title, meta description and body into the item's CMS **draft** post (through `updatePost`, never publishing, never changing status) and marks the seo_drafts row superseded. It only replaces the generated outline: if the post body was edited, nothing is overwritten. Opening the post in the editor runs the same handoff, so drafts that finished earlier move too. The crew's fact-check flags are shown above the editor. Publishing is the editor's own Publish button; the calendar follows the post status. News desk drafts are unchanged. This narrows D-21 (publish.ts is the only SEO module that publishes) rather than replacing it; `tests/seo-intel-cms.test.ts` pins both.

The crew's reviewer sometimes wrapped the body ("## Corrected MDX body", notes, a ```mdx fence, a "needs_fact_check items" heading). `split_review` (seo-agent) and `cleanCrewBody` (www) now unwrap it, including a wrapper cut off by the token cap.

## D-86 No separate SEO area: one CMS (owner request 2026-11-11)

"Do not make separation like SEO dashboard / CMS, merge everything." D-85 put the SEO pages in the main sidebar; this removes the SEO area itself.

- **No /admin/seo.** The pages live in the route group `app/admin/(growth)` (no URL prefix): `/admin/calendar`, `/admin/review`, `/admin/search`, `/admin/analytics`, `/admin/page-insights`, `/admin/keywords`, `/admin/recommendations`, `/admin/content-audit`, `/admin/links`, `/admin/technical`, `/admin/reports`, `/admin/sync`, `/admin/models`, `/admin/automation` (+ `/mcp`). The group layout keeps the admin-only guard, the budget banner and the ⌘K palette; the stylesheet loads in the admin layout (every admin page). Old `/admin/seo/*` links (bookmarks, emails already sent) redirect (`lib/seo-intel/old-urls.ts`). API routes stay under `/api/admin/seo`.
- **Merged pages.** The SEO overview is the "Search & traffic" part of the admin Dashboard (admins). Search Console / GA4 is a section of Admin → Integrations. The per-article SEO panel is `/admin/posts/{id}/insights`, linked from the post editor.
- **Sidebar by job, no "SEO" group.** Content: Posts, Editorial calendar, Review queue, …; Insights: search, analytics, keywords, recommendations, content audit, linking, technical health, reports; Site: Integrations, Automation & AI, MCP access; Operations: Data sync, ML models.

## D-87 Admin sidebar: categories that expand and collapse (owner request 2026-11-11)

"Make admin sidebar menu category wise and can be expand collapse." Same 37 links, regrouped by job: Overview
(Dashboard); Content (posts, pages, media, categories, tags, Python practice); Editorial & AI (editorial calendar,
review queue, news desk); Insights (search, analytics, keywords, reports…); Community (comments, messages, bookings);
Site settings; Operations; Account. Every category is a disclosure button (`aria-expanded`/`aria-controls`). Overview
and the current page's category are open by default; the current page's category is always open; choices are kept in
the browser (`localStorage`, key `admin-nav-open-v1`). A collapsed category shows the sum of its badges (pending
reviews, unread messages) as a pill, otherwise its item count. Expand all / Collapse all. Authors see only the
categories they have pages in. `components/admin/AdminNav.tsx`, `app/admin/layout.tsx`, `tests/admin-nav.test.tsx`.


## D-88 Promotion: drafts and ideas for a person, never automatic posting (owner request 2026-11-12)

"Enable promotion opportunities for content in the SEO dashboard", "suggest content creation for promoting, not only
for existing", "implement Reddit and Search Console". Built as Admin → Promotion ([PROMOTION.md](PROMOTION.md)).

- **No posting code.** Every channel is posted by hand. Reddit, Hacker News and Facebook groups penalise automated
  self-promotion, and AGENTS.md A3.10 keeps AI output behind a person. "Mark as posted" records the owner's own act.
  Posting through the DEV, Hashnode and LinkedIn APIs was left out of this version rather than half-built.
- **Scores are rules, not a model.** `channels.ts` is deterministic and shows its reasons. There is no outcome data yet
  to train on, and a number the owner can trace beats one they cannot. It is labelled as an ordering, not a forecast.
- **CrewAI only** (owner rule: no other job engine): two flows and a tool-less Promotion Crew in `services/seo-agent`.
  The Reddit read is in the web app because the agent has no internet egress except the Anthropic API (as for news).
- **Evidence is verified, not trusted.** The strategist must cite signals; the web app re-checks each against its own
  tables and stores an idea only with verified evidence. An unverifiable claim never reaches the page (A3.6).
- **Reddit: read-only and minimal.** Application-only OAuth, one listing request per subreddit per run, no usernames,
  bodies or comments stored, credentials only in the environment (A3.8, "Requires manual configuration").
- **Ideas feed the existing calendar.** No second drafting path: an accepted idea becomes an approved calendar item
  and `new_article_flow` writes it as before.
- **Own settings row** (`setting` key `promotion`) instead of a new section in the `seo` document, so the feature can
  be switched off or rolled back without touching the SEO settings schema.
- **Not built:** traffic per promotion in the admin (the GA4 sync has no `sessionSource` report), Hacker News as a
  signal, alerts and a dashboard panel for the two flows.

## D-89 Ask the Blog: an admin switch, an audience setting and editable options (owner request 2026-11-13)

"Enable Ask the Blog; the admin can enable or disable it from settings; add more customisations; a setting for only
logged-in users or all users." See [RAG.md](RAG.md) "Admin settings".

- **Two switches, both needed.** `ASK_BLOG_ENABLED` stays as the deployment's switch and is now `true` in the manifests;
  the admin's switch decides whether the assistant is actually on, without a restart. It ships **off**, so merging and
  deploying this exposes nothing (A3.5): the owner turns it on after the reindex and, ideally, the real-model eval run
  that RAG.md still lists as open.
- **Signed-in readers only is the default audience.** It bounds abuse and spend while the hard-set and generation
  evals are pending. The session is checked on the server for every question; the widget's own check is only for the
  prompt. The public MCP `ask_blog` tool has no site sign-in, so it answers `disabled` in that mode rather than being a
  way around it.
- **Own settings row** (`setting` key `ask_blog`), as for promotion (D-88): no migration, and the SEO settings schema
  is untouched. The seo-agent reads the same row with a 30-second cache instead of taking options from the web app per
  request, because the MCP tool does not pass through the web app. The agent fails closed (no row, invalid row or an
  unreadable database before the first read = off) and keeps the last known value through a later database error.
- **The environment keeps the last word on money.** The saved daily budget is capped by `ASK_BLOG_DAILY_BUDGET_USD`.
- **Retrieval and models are not editable.** Top-k and the 0.66 floor came from the evaluation set (D-72); a model
  picker would change cost and invalidate the eval. Answer length is editable, with "standard" kept byte-identical to
  the evaluated prompt and the other lengths logged under their own prompt version.
- **The web switch moved from `jithendar-com-public` to the Deployment manifest** so it is in Git. A key left in that
  ConfigMap no longer has any effect; the hard kill switch is `seo-agent-config` (MANUAL_SETUP.md §18).
- **Commit and pull request by the agent**, at the owner's explicit request for this change (an exception to A3.12).

## D-90 Ask the Blog as a sitewide chat (owner request 2026-11-14)

"Ask the Blog should be like a chat bot site wide … proceed with fully enabled, can control all the settings from
admin." See [RAG.md](RAG.md) "Sitewide chat".

- **Everything new is on by default, every part has an admin switch.** Sitewide launcher, follow-ups, page context,
  kept conversations and feedback default to on; each has its own control on the Ask the Blog card, along with the
  launcher style, the extra hidden paths and the number of earlier turns. The two existing switches still decide
  whether the assistant is on at all, and the audience still defaults to signed-in readers (D-89): "fully enabled" was
  read as all features on, not as opening it to everyone.
- **Follow-ups are rewritten, not answered with history.** A condense step turns the follow-up into a standalone
  question; the evaluated answer prompt, the grounding rule and the citation guards see exactly what they saw before.
  The rewrite is the cache key and the gap-log entry, so a follow-up and the same question asked directly share an
  answer. The conversation is client-supplied and untrusted: guarded turn by turn, inside `<data>`, never rewriting a
  question the guards refuse.
- **No server-side conversation store.** The thread lives in the reader's tab (sessionStorage), so the privacy note
  stays true and nothing ties questions together on the server.
- **Feedback by token, not by row id.** An unguessable token per logged answer means a rating can only reach the row
  it was handed out for; the endpoint gives the same answer whether or not a token exists.
- **Page context is a ranking nudge (+0.05), not a filter.** Other articles can still answer. The value is not
  evaluated yet; it is a constant in `ask_pipeline.py` (`CONTEXT_BOOST`), not an admin setting, for the same reason as
  top-k (D-89).
- **Migration 0029** adds nullable columns and a partial unique index; the agent detects them, so the order of deploys
  does not matter.

## D-91 LanceDB on Cloudflare R2 for CrewAI's memory and the article index (owner request 2026-11-17)
**Withdrawn by D-103 (2026-11-26): LanceDB is removed.** Kept for the record.


"Lancedb data should be stored on cloudflare r2 and this can be managed from seo dashboard: can see and edit and
delete." Asked what LanceDB should hold, the owner chose **agent memory and the article index**, with the R2 keys
taken from **Admin → Storage**. This reverses two earlier rules, on purpose: D-47 (LanceDB not installed) and "one
database: the existing PostgreSQL holds the vectors, no vector database" (v3 ground rules).

- **Step 0 (this entry): the dependency only.** The uv override that excluded LanceDB is gone, so `lancedb` 0.40.0 and
  `pyarrow` 26.0.0 are installed. The image grew from 363.8 to 468.9 MiB as stored (+105 MiB, +28.9 %; D-47's 290 MB was
  the unpacked virtual environment), and the image-size baseline was raised to match. Nothing is switched on by this: crews are still built with
  `memory=False`, flows still set `_skip_auto_memory`, and the article index is still `PgVectorIndex`. The guard test
  now asserts that LanceDB **is** importable; the `.lance` file test and the `crew.memory is False` test stay.
- **The lockfile was regenerated by a temporary workflow on the pull request** (owner decision: the change was written
  where packages cannot be downloaded). It ran `uv lock` in a job with no write access and handed only the diff of
  `uv.lock` to a second job that committed it; the workflow was deleted in the same pull request. The diff: the
  override and its marker removed, wheels added for `lancedb` and `pyarrow`, no other version changed.
- **Planned, each as its own pull request and decision:**
  1. The R2 connection and CrewAI's memory. CrewAI's `LanceDBStorage` (1.15.34) calls `mkdir` on its path and opens a
     local folder only, so R2 needs a subclass that connects with `s3://…` and the R2 endpoint; it depends on CrewAI
     internals and gets a contract test. Keys come from the web app (Admin → Storage) over the internal API: the agent
     then holds the media bucket's keys, which the owner accepted. Data goes under `jithendar/seo-agent/lancedb/`.
     Memory is off by default with a switch per crew.
  2. SEO dashboard → Memory: see, edit and delete records (CrewAI's `list_records`, `update`, `forget(record_ids=…)`).
  3. The article index in LanceDB behind a switch, next to `PgVectorIndex` (both implement `Retriever`), with the RAG
     evaluation run on both stores.
  4. Cut-over of Ask the Blog, and an index view in the dashboard. pgvector stays until the evaluation shows equal
     quality, so the move can be undone.
- **Known limits to design around.** LanceDB's documentation warns that an S3-compatible store is not safe for two
  processes writing the same table, so the agent stays at one replica and every write goes through it. Every recall
  reads from R2, which is slower than local disk. Memory carries text from one run into later prompts, including text
  derived from fetched pages, so the dashboard has to show where each record came from.

## D-92 A LanceDB browser in the admin, and the R2 connection from Admin → Storage (owner request 2026-11-18)
**Withdrawn by D-103 (2026-11-26): LanceDB is removed.** Kept for the record.


"Enable feature that can browse lancedb data, can be viewed and modified from jithendar.com/admin." This delivers the
R2 connection of D-91 step 1 and a generic form of step 2 (see, edit, delete), before anything writes to LanceDB.

- **Where the data is.** The agent asks the web app for the R2 connection on first use (`GET
  /internal/seo-agent/storage/lancedb`, callback port and token only): `s3://<media bucket>/jithendar/seo-agent/lancedb`
  with the endpoint and keys from Admin → Storage or the `R2_*` Secret. Until storage is set up the answer is
  `{configured: false}`, and the agent asks again at most once a minute. `LANCEDB_URI` on the agent overrides this with
  a folder, for local development only. There are no `LANCEDB_S3_*` variables: the keys come from Admin → Storage, as D-91
  decided.
- **Who reaches it.** Only seo-agent opens LanceDB (D-91: one writer, one replica). `/admin/lancedb` (admin role)
  calls the agent's internal API: `GET /lancedb`, `GET /lancedb/tables/{name}`, `POST /lancedb/tables/{name}/row`,
  `/update` and `/delete`, all behind `SEO_AGENT_TOKEN` (`app/lance_admin.py`).
- **What may change.** One row per request, picked by a scalar key column whose value must match exactly one row (409
  otherwise). Only text, number, boolean and timestamp columns can be edited; vectors and nested values are shown
  abridged and are read-only. Table and column names must be plain identifiers that exist, and values become filter
  literals only through one quoting function (tests cover quotes and injection attempts). No table can be created or
  dropped from the browser.
- **Record.** Every write is a new LanceDB table version, an `info` log line on the agent (`lancedb_update`,
  `lancedb_delete`, with the admin), and an audit log entry on the web app (`lancedb.update`, `lancedb.delete` at
  `warning`).
- **Not in this change.** Nothing writes to LanceDB yet, so the browser shows no tables until D-91 step 1 (CrewAI
  memory) or step 3 (the article index) lands. A memory-specific view that shows where each record came from (D-91's
  known limit) belongs to step 1.

## D-93 The article index copied into LanceDB (owner request 2026-11-18; D-91 step 3, first half)
**Withdrawn by D-103 (2026-11-26): LanceDB is removed.** Kept for the record.


"Tables and rows are 0 … I want real data", with the owner choosing both D-91 steps, the article index first. This puts
the real article index in LanceDB without changing what any search reads.

- **A copy, not a second index.** After every reindex that changed something, and once at startup when the table is
  missing, seo-agent copies the published articles' chunks from pgvector's `seo_article_chunks` into the LanceDB
  table `article_chunks` (`app/lance_index.py`), with the vectors pgvector already holds: nothing is embedded twice and
  both stores always hold the same vectors, which is what the RAG evaluation of step 3 needs. Columns: `id`
  (`<article_id>:<chunk_index>`, the unique key /admin/lancedb edits by), article, title, path, category, heading,
  anchor, content, hash, model, `updated_at`, `vector` (fixed-size float32).
- **Whole rewrite, then cleanup.** Each sync writes the whole table as one new version (about 1–2k rows), so the copy
  cannot drift from Postgres; versions older than one hour are removed, so R2 holds about one copy. An admin edit to
  `article_chunks` in /admin/lancedb lasts until the next sync, which is stated in the code; edits belong in the
  article, not in the index.
- **Never harms the reindex.** Postgres is the source of truth: a failed sync is a warning (`lancedb_index_failed`)
  and the reindex result gets `lancedb_synced: 0`. An empty query result never replaces a filled table. Syncs run under
  the reindex lock, so the agent stays the only writer (D-91).
- **Switch.** `LANCEDB_ARTICLE_INDEX` (default `true`; `false` turns the copy off). On by default because it changes no
  behaviour: Ask the Blog, related articles and the crews still search pgvector.
- **Next (step 3, second half).** A LanceDB `Retriever` next to `PgVectorIndex`, and `rag-eval.yml` run on both, before
  any cut-over (step 4).

## D-94 Editorial calendar: unscheduled, scheduled, published; Generate, Improve, Schedule publishes (owner request 2026-11-18)

> **Amended by D-148 (2026-12-04).** Scheduling by a person is unchanged. Automatic scheduling exists again, but only
> under the publishing policy the admin chooses (`lib/editorial/pipeline.ts`), never from the handoff.

"There is no approved pending, just scheduled unscheduled, published … publish is scheduled, user can schedule on their
interest … each item should have a Generate draft button … and an Improve button … remove approve, drop." Asked what
scheduling should do, the owner chose **auto-publish: scheduling is the approval**.

- **Three phases**, computed, not stored: published (the linked post is published), scheduled (the item has a date),
  unscheduled. The stored `status` keeps its old values (history, the suggestion engine's cap on open ideas); no
  Approve, Drop or status buttons remain. **Delete** hides the item (`status = 'dropped'`) and keeps its fingerprint, so
  the suggestion engine does not add it again; its post is kept.
- **The draft is found before anything is offered.** Each listing first clears links to deleted or trashed posts (an
  item then shows "No draft" and Generate, instead of a dead "draft" link), links an item without a post to the one
  live post with the same title (a draft written by hand, or an already published article, which makes the item
  published), and follows posts to published. Draft states: none, outline (the generated outline only), writing (the
  agent's run), failed, ready, scheduled, published.
- **Generate draft** (none, outline or failed): the outline post (an existing outline post is reused) and, with the SEO
  agent, `new_article_flow` writes it into the post (D-85's handoff).
- **Improve** (ready or scheduled): `new_article_flow` again, with the post's current body as `currentDraft` in the brief
  and the editor's optional instructions as feedback; the writer gets REVISE_TASK (keep what is correct, fix, complete,
  cut) instead of WRITE_TASK. The new run snapshots the post as it is, so the handoff replaces it only if nobody edits it
  meanwhile. A scheduled post goes back to draft first.
- **Schedule** (`lib/seo-intel/calendar-schedule.ts`, the only new module allowed to change a post): a person's Schedule
  calls `publishPost` with that future date in their name, exactly as the editor's Schedule button, and the CMS's own
  scheduler publishes it then. It schedules only what the person could read: a written draft (not the outline) with no
  fact-check errors from the agent, valid to publish, at least two minutes ahead (publishing now stays the editor's
  button). Otherwise the date is kept with a note saying why; a missing draft is generated, and the person reviews it
  and presses Schedule again. Nothing schedules on its own: no agent, job or tick imports the module (a test enforces
  the importers and the checks). Unschedule, Delete and Improve put a scheduled post back to draft.
- AGENTS.md rule 10 still holds: the person's Schedule on a draft they could read is the approval; the agent never
  schedules or publishes.

## D-95 Editorial calendar ideas added automatically from the AI, ML, Google Analytics and Search Console (owner request 2026-11-18)

"Content calendar items should add automatically based on the ML/AI/Google Analytics and Search Console data. User can
add manually also can delete." Search Console content gaps and editorial ideas were already added (editorial.ts);
`lib/seo-intel/calendar-auto.ts` adds the rest after the same weekly run (recommendations.ts):

- **AI, readers:** Ask-the-Blog question clusters asked at least 2 times that no article answered (`seo_ask_gaps`,
  through the existing `sendGapToCalendar`).
- **AI, Promotion:** the Promotion crew's ideas scoring "high" (≥ 70; `seo_content_ideas`, through `updateIdea`).
- **ML:** `seo_ml_query_clusters` labels with ≥ 100 Search Console impressions in 28 days that no published article's
  title covers; fingerprinted like a Search Console gap for that query, so a subject is on the calendar once.
- **Google Analytics:** for the ten articles with the most engaged sessions (≥ 20 in 28 days), the next uncovered topic
  of their theme, with the article as an internal link; fingerprinted like editorial.ts's idea for that topic.
- **Limits:** at most 2 per source a run; nothing while 12 automatic items are open (no post, no date). A source that
  fails is logged and skipped. Items carry `brief.source` (ask, promotion, ml, analytics) for the calendar's Source
  filter and land unscheduled; a deleted item keeps its fingerprint and is not added again. Nothing is drafted,
  scheduled or published automatically (D-94).

## D-96 Agent skills for every crew, managed on AI room → Skills (owner request 2026-11-18)

"Add skills to each AI run … enable a skills menu and manage skills from there, add default skills, additionally admin
can add more skills." Details: CREWS.md "Skills".

- **CrewAI's own Agent Skills, activated.** crewai 1.15.34 has `Agent(skills=…)`. Skills are passed as `Skill` objects
  at INSTRUCTIONS level, so their full text is in the system prompt (cached with it). Not used: path skills with
  progressive disclosure (CrewAI then adds a `load_skill` tool outside our allowlist, and the model may not call it),
  and registry refs (downloads from CrewAI's platform at run time, which the crews keep off).
- **Stored by the web app, read through the callback API.** Like the news writing profiles, the web app owns the data
  and the admin page; unlike them, the agent reads skills over `GET /internal/seo-agent/skills` instead of a database
  grant, so a skill change needs no agent deploy and the agent's role is unchanged. Defaults live in code
  (`DEFAULT_SKILLS`) and are inserted when missing, so they are reviewed like code and Reset can restore them.
- **Chosen by code from signals the run already has, not by the model.** Tags come from the brief's intent and source,
  the recommendation categories, the news classifier's topics and mode, and the report period. Where a calendar item
  has no intent (ML query clusters, ideas added by hand), `calendarBrief` takes the ML intent model's prediction for its
  queries, only when the model is in use (mlDecision) and the prediction is above the model's threshold. So the ML that
  picks a topic (query clusters, D-95) also picks how it is written (intent → skill).
- **Admin-only, instructions by design.** Skills are trusted text from admins (seoRoute: admin, same-origin, rate
  limit, audit), placed outside the `<data>` blocks. Guards: no `<skill>` tags in a skill, length caps per skill and per
  agent, and "the task wins" over a skill, so a skill cannot change an output format the code parses.
- **Not given skills:** the single-shot calls outside the crews (news classification and vision checks, the style
  review, ML labelling, the RAG-eval judge, Ask the Blog). They are classifiers, checks or a judge with fixed rules,
  and their prompt versions are measured; guidance there would move those measurements.

## D-97 CrewAI console: run history like GitHub Actions and Jenkins (owner request 2026-11-18)

"seo-agent crews and jobs can be managed from jithendar.com/admin/crewai, can see all run logs like github actions …
make it like enterprise applications … inspire from gh actions jenkins jobs." The owner accepted a phased plan and four
choices: built-in flows keep their structure in code and get an editable, versioned configuration (phase 3); schedules
move from the CronJobs to the database with one dispatcher (phase 2); full prompts and answers are kept, 14 days, with
a switch; admins edit, authors have no access, a demo account reads. This entry is phase 1: runs and logs.
Details: FLOWS.md "Run history (CrewAI console)".

- **The agent writes, the web app reads.** Steps, log lines and transcripts go straight into the shared database
  (migration 0036), like `seo_llm_usage`, so the run page streams them without asking the agent, and history stays
  readable while the agent is off. Starting and cancelling still go through the agent's API.
- **The log is the agent's own structured log**, not a second logging system: a root handler copies the records of a
  run into the table, so every existing `log.info(..., extra={"event": …})` appears in the console with its fields,
  and Loki keeps getting the same lines. New lines only where the console needed them: a crew task starting, and one
  line per model call.
- **Run numbers by a trigger,** so the agent's insert is unchanged and an older agent still gets numbers; a refused
  second active run takes none (no gaps from the one-active-run rule).
- **Transcripts on by default, bounded:** each text is cut at 200,000 characters, kept 14 days, and the switch (Automation
  & AI → settings → Run history) applies to the agent's next call within a minute. Prompts hold the site's own content
  and tool results, no secrets (the agent never puts a credential in a prompt).
- **Re-run only where it is safe from a console:** drafting flows keep one open draft per article (Regenerate in the
  review queue), publish_flow starts only from an approval, and per-story news runs have their own retry.
- **No new dependency.** Icons are inline SVG; the per-day chart is plain HTML.

## D-98 CrewAI console, phases 2–3: schedules in the database, Run with parameters, crew versions and Test run, import / export (owner request 2026-11-19)

"Replace the 15 CronJobs with one dispatcher and schedules stored in the database, Run with parameters from the UI, a
crew editor with versioned prompts and a test-run button, like Jenkins Replay, and enable import export of
configurations." Phases 2 and 3 of D-97, as accepted on 2026-11-18. Details: FLOWS.md "Scheduling", CREWS.md
"Configuration versions and Test run", the user guide's CrewAI console entries.

- **One dispatcher, called by one CronJob every minute, not a scheduler loop in the agent.** That is the accepted
  design, it keeps "is anything firing" visible as Kubernetes Jobs, and a suspended CronJob pauses everything. The
  agent does the work (`POST /schedules/dispatch`): which times are due, in each schedule's own time zone, with the
  cron evaluator the news desk already uses. Cost: one short pod a minute instead of fifteen spread over the week.
- **Exactly once per time slot, without a lease:** one conditional `UPDATE … where last_slot < slot`. A retried
  CronJob, two calls or two pods start a slot once; the flow's own one-active-run lock still applies on top.
- **No surprise runs:** `armed_at` moves when the cron, time zone or switch changes, and the dispatcher never fires a
  time at or before it. Missed times (agent down) run late within an hour, and only the latest, like
  `startingDeadlineSeconds: 3600` with `concurrencyPolicy: Forbid` before.
- **The fifteen schedules are built-in rows of migration 0037** (same times, UTC), with their defaults on the row, so
  Reset needs no copy of them in code. They were site configuration in jithendar.com's manifests; they are now product
  defaults every site gets, and import / export carries a site's own times.
- **The agent may write five columns of the schedules table** (`last_*`, column grants in scripts/db-role.sql) and
  nothing else of the console's configuration. Crew versions reach it through the callback API, like the skills.
- **Run with parameters uses the flows' own input models** (JSON Schema from Pydantic), so the form never drifts from
  what the agent accepts, and the agent validates again. Same limits as Re-run: no drafting, publish or per-story news
  flows from the console.
- **Crew configuration is an overlay on code, never code:** text, models, limits and tools from the crew's own set.
  Output contracts and safety rules stay in code and are shown as "Added by the code". Custom crews and flows (phase 4
  of D-97) are not part of this.
- **Test run replays the crew, not the flow:** it starts from the source run's persisted state, so it needs no
  dry-run mode in every flow and cannot write a draft, report, post or article. The configuration under test is in
  the run's inputs, so the run records exactly what it ran and can be saved as a version from its page.
- **Import is a plan first and only adds or changes** (nothing deleted or paused); crews are checked by the agent,
  schedules matched by name. No secrets, IDs or run history in the file.
- **No new dependency.** The word diff uses `diff`, already a dependency.

## D-99 Flows and crews only: crew jobs are content flows (owner request 2026-11-23)

"Make only crews, flows, no jobs, merge it." AI & SEO had Jobs (content jobs and system jobs), Job runs, Flow runs,
Flows and Crews: three words for things that all start a flow. Now it has Flows, Runs and Crews (moks-cms #190,
moks-seo-agent #32).

- **A crew job is a content flow,** shown with the other flows (AI & SEO → Flows: Content flows, Custom flows, Built-in
  flows). It is a saved flow configuration with its own schedule, exactly what the `news_jobs` row already was, so it
  keeps its table, its versions, its editor and its dispatcher path; only the names and pages change.
- **No data moves.** Tables (`news_jobs`, `news_runs`, `seo_flow_schedules`), API routes (`/api/admin/news/*`), flow ids
  (`news_job_flow`), metric names and alert names stay. Renaming them would touch both repositories' migrations,
  dashboards and alerts for no difference anyone sees. Migration 0040 only rewords one built-in schedule's description.
- **One Runs list.** A content flow's run already has its flow run's id (moks-seo-agent `app/flows/news.py` `open_run`),
  so the Job runs page is a panel on the flow run's page (timeline, articles, candidates, retry / rerun) and the Runs
  list shows such a run under the content flow's name; `?content=<id>` filters to one content flow.
- **Schedules stay one table for the built-in and custom flows** (`/admin/crewai/schedules`, linked from Flows); a
  content flow's time stays on the content flow. Both are started by the same one dispatcher (D-98), as before.
- **Old addresses keep working**: `/admin/crewai/jobs/*` and `/admin/news/*` redirect (`src/lib/news/old-addresses.ts`).
- **MCP follows:** `list_content_flows`, `get_content_flow`, `run_content_flow` replace `list_news_jobs`,
  `get_news_job`, `kickoff_news_job`; an old name in `MCP_ADMIN_TOOLS_OFF` still switches the renamed tool off. The old
  names are not kept as aliases: duplicate tools would confuse a client choosing between them.

## D-100 One catalogue of crews and flows; AI & SEO follows the SEO agent module (owner brief 2026-11-24)

The brief: every crew and every flow can be created, edited, duplicated, switched off, deleted and filtered the same
way; no system, custom, content or SEO kinds; categories and tags for organisation only; one engine; the AI & SEO menu
only when the SEO agent is there; no Skills/Content settings inside the crew console; structured, redacted run logs.
Built in moks-cms (this repository) and moks-seo-agent, one PR each. Guide: [CATALOGUE.md](CATALOGUE.md).

- **One table per entity.** `crewai_crews` and `crewai_flows` (migration 0041) hold every crew and every flow with the
  same columns: name, description (and a crew's objective), categories, tags, on/off, deleted, created/changed. Where a
  row's work is defined (`definition`: code, spec, content) only decides how it is edited and run. It is not a kind: it
  is not shown as one, not filtered on, and every action (edit, duplicate, switch, delete, restore) exists for all.
- **What stays code, and why.** The agent's own crews and flows are Python with logic around the model (drafts, the
  approval gate, syncs). Their prompts, models, tools and limits stay editable as versions (D-98); their structure
  stays in code, because their flows read those agents and tasks by key. Duplicate turns any of them into a spec that
  can be changed entirely: a code crew becomes a spec crew (materialized by the agent from its active version, with the
  tools that need no fixed article), a code flow becomes a step flow whose first step starts it.
- **One engine.** Step flows run on the agent's generic engine, which now runs any crew (spec or code), starts any other
  flow as a step (never an approval-only one or the console's test run), and gives every step needs, a condition,
  retries with backoff, a time limit and stop / continue / fallback. Code flows are started by the same runner, which
  now refuses any flow switched off here, whoever starts it (GET /flow-switches).
- **Categories are data.** `crewai_categories` is seeded with SEO, Content, AI, Automation, Research, Monitoring and
  Custom; admins add, rename (the slug stays) and remove them. The agent serves default categories for its own flows
  (used once, when a row is added) and never reads them; a test checks the engine modules do not mention them.
- **Old rows move, nothing is lost.** seo_custom_crews / seo_custom_flows rows are copied with their keys, specs,
  versions, switches, deletions and times; every content flow (news_jobs) gets a row, kept in step by a trigger; the
  old tables stay until the copy is checked on mk4, then a later migration drops them. Old routes
  (`/api/admin/crewai/custom/*`, `/admin/crewai/*/custom/*`, `?kind=`) keep working.
- **Deleting keeps the row** (run history names it) and is restorable; a crew a flow runs cannot be deleted or switched
  off; a flow whose crew is off cannot be switched on. A spec flow's schedules are removed, a code flow's paused.
- **The SEO agent is a module** (`lib/modules.ts`): installed when an endpoint is set or found, available when it
  answers. AI & SEO is drawn only while it is installed, so a set-up agent that is briefly down keeps its menu (its pages
  say it is off) and a site without one has no menu and no empty pages; it is set up under Settings → Integrations →
  SEO agent. GET /api/admin/capabilities serves the same answer. No hard-coded flag decides the menu.
- **The console is crews and flows only**: its Skills ↗, Content ↗ and Settings ↗ tabs are gone (those pages are in the
  AI & SEO menu); skills work exactly as before (D-96), and Import / export still carries them.
- **Logs**: the agent redacts every log line, step detail and transcript (by key and by shape) before storing it; each
  step records attempts, conditions, versions, child runs, tokens, cost and short input/output previews; two new Run
  history switches (`logs`, `stepIo`, both on) decide what is kept. Retention is as before.

## D-101 The CrewAI configuration as files in the site's repository (owner brief 2026-11-24)

The brief: the Import / export file had schedules but empty `crews` and `skills`, and no flows, agents, tasks or tools;
make the whole configuration exportable, versioned in Git in the site repository (`crewconfig/`), managed from the
admin, and restored automatically after each Kubernetes deployment. Built in moks-cms (this repository), moks-seo-agent
(GET /config-catalogue) and jithendar.com (crewconfig/, its check and the deploy stage). Guide:
[CREWCONFIG.md](CREWCONFIG.md).

- **Root cause.** Format 1 exported crew versions (none while a crew runs on its code defaults) and only added or edited
  skills (the shipped ones were left out), and nothing else. Format 2 discovers everything when it exports.
- **Files, not one JSON.** One file per crew, agent, task, flow and skill (Markdown bodies for the long texts) so a
  change is a readable diff; collections for schedules, sources and categories; JSON Schemas generated from the same zod
  schemas the importer uses, so the site repository's own check needs no copy of them.
- **The database stays the runtime; Git is the source a deployment restores.** Rows are not replaced by files: the
  catalogue, crew versions, skills, schedules and content flows keep their tables and pages. The bundle is their
  portable form, and `crewai_config_syncs` records each import and export with its Git revision, a baseline for drift,
  and a snapshot for rollback. A second, file-backed configuration store would have been a duplicate system.
- **Conflicts have a rule.** An item changed here since the last sync is never overwritten by a deployment (`skip`);
  the admin, who sees the plan, overwrites by default. Without an earlier sync every difference is a conflict, so the
  first deployment after bootstrapping crewconfig/ only adds what is missing.
- **One transaction, verified.** Every write function used by the import takes the caller's transaction; the import
  exports again inside it and rolls back on any difference. A refused item refuses the import unless asked otherwise.
- **Code stays code.** Code crews and flows keep their structure in the agent; the bundle changes only what their pages
  change. Nothing in a bundle runs: YAML core schema, zod, then the agent's own checks.
- **Git access is one fine-grained token on one repository**, saved sealed in the admin or given to the deployment as a
  Secret; saves are commits or pull requests with conflict detection by base commit and blob. Deployments use an API key
  with the new `crewai:read` / `crewai:import` scopes (admins only), never cluster credentials.

## D-102 One report system for the CrewAI console and SEO-AI reports (owner brief 2026-11-24)

- **One table.** `seo_reports` (D-59's weekly / monthly briefings) also holds console reports (`request` set) rather
  than a second table; the briefings' uniqueness moved to a partial index. Deliveries are their own table because one
  report has many emails and each needs its status. See docs/seo/REPORTS.md.
- **Who does what.** The web app owns the data (its own database), R2, email, RBAC and audit, and builds reports in its
  existing job queue; the SEO agent owns every LLM call (budget, run history, cost ledger) and the PDF (ReportLab, as for
  the briefing), through report_flow with a `report_id`. No new service.
- **The AI explains, code decides what is true.** Findings are rules over the figures; the Report crew's analysis is
  kept only where its numbers are the report's figures and its items cite the report's evidence; "confirmed" needs
  direct evidence. A source that is not there is reported, never filled in; costs are recorded costs only.
- **Degrade, do not fail.** Without the agent, the LLM budget, R2 or email, a report is still made with what can be
  made, and says what is missing.

## D-103 LanceDB removed; the article index is browsed in pgvector (owner decision 2026-11-26)

Replaces D-91, D-92 and D-93; D-47's override is back.

- **Why.** LanceDB only ever held D-93's copy of `seo_article_chunks` on R2, and nothing searched it: Ask the Blog and
  the crews search pgvector, CrewAI memory (D-91 step 1) was never built, and the LanceDB retriever (step 3, second
  half) never came. Measured on 2026-11-24: a query on the R2 copy took about 730 ms against 3.5 ms in pgvector, and
  the copy drifted (a deleted article's chunks stayed). The owner asked for it to be removed completely.
- **Removed.** In the agent: `app/lance_index.py` (the copy), `app/lance_admin.py` and `/lancedb*` (the browser), the
  `LANCEDB_ARTICLE_INDEX` setting, and the dependency (`override-dependencies` drops lancedb, pyarrow and
  lance-namespace, about 105 MiB of image). In the web app: `/admin/lancedb` (now a redirect), its client calls and
  `GET /internal/seo-agent/storage/lancedb`, which handed the agent the media bucket's keys. The agent no longer gets
  any storage keys from the web app.
- **Added: Article index (AI & SEO → Models & data, `/admin/article-index`).** A read-only view of pgvector through the
  agent's `GET /chunks…` routes (moks-seo-agent `app/chunk_browser.py`), because the agent owns the tables and their
  vector size follows the model: counts, model, vector column, index method, size; articles with chunk counts and
  status; one article's chunks; a text search over chunks; one chunk in full with its nearest chunks. During a
  rebuild after an embeddings model change it shows the new table beside the live one and how far the rebuild has got.
- **Read-only on purpose.** D-92 allowed one-row edits because LanceDB was a copy. In pgvector a chunk edited by hand
  would no longer match its vector, and the next reindex rewrites it anyway: change the article instead.
- **Left to the owner.** The files under `jithendar/seo-agent/lancedb/` in the media bucket: nothing reads or writes
  them any more; delete them in the Cloudflare dashboard.

## D-104 Published posts synced to the shared Hybrid RAG service, moks-rag (owner brief 2026-11-26)

- **What.** Published posts are kept in moks-rag's `cms_content` collection (rag-api in namespace `rag`: bge-m3
  dense + BM25 sparse vectors in Qdrant, RRF fusion), so Open WebUI's `moks-cms` model and other services can search the
  site's content by meaning. `docs/RAG.md`.
- **How.** Every post change that readers could or can see queues a `rag_sync` job per address (Postgres job queue,
  run by the worker in the site pods). The job reads the post when it runs: visible → `POST /ingest`; otherwise
  `DELETE /documents/{collection}:{slug}?collection=cms_content`. Saving and publishing never call rag-api, so its
  outage never blocks the editor: 10 s timeout, two quick retries on 5xx/timeouts, then the queue's backoff
  (8 attempts, about two hours). Admin → Integrations → Hybrid RAG: settings, sync status, Reindex all posts
  (the backfill) and a test search (`POST /query`, `include_answer: false`).
- **Same rule as the SEO agent's index.** Only what every reader can see: members-only posts send their free preview,
  noindex posts are left out. This is a second, independent index: the SEO agent keeps its own pgvector index for Ask
  the Blog and the crews; nothing here changes it.
- **Off by default.** Nothing is sent until `RAG_BEARER_TOKEN` is set (deployment Secret `jithendar-com-rag`, or the
  admin). A site that buys moks-cms without moks-rag sees no change.

## D-105 The SEO agent is part of moks-cms again: one repository, one Dockerfile, one image, one Deployment (owner decision 2026-11-26)

- **What.** mrjithendar/moks-seo-agent is merged into this repository as `seo-agent/`, with its whole history (a
  subtree merge of its master at b4f058f). There is one `Dockerfile` (`Dockerfile.ci` is gone) and one image,
  `registry.jithendar.com/jithendar/moks-cms`: the web app's standalone build and the agent's virtualenv and ONNX
  models, on python:3.13-slim-trixie with Node's binary from node:26-trixie-slim (Debian: the agent's wheels and sharp
  need glibc). `seo-agent:latest` is no longer built. The owner's words: "only 1 application one docker file for cms
  and seo", and, asked how it runs, "one container runs both" over two Deployments.
- **How it runs.** One Deployment, the site's: each site pod runs the image as two containers, `web` (the default
  command, `node server.js`) and `seo-agent` (`python -m app.main`, workingDir `/srv`, user 10001). The site calls its
  own pod's agent (`SEO_AGENT_URL=http://127.0.0.1:8080`). The `seo-agent` and `seo-agent-mcp` Services, the metrics
  Service (Prometheus job `seo-agent`) and the agent's NetworkPolicy select the site's pods. The dispatcher CronJob runs
  the same image (`python -m app.trigger dispatch`). Manifests: jithendar.com `kubernetes/30-jithendar-com.yaml`.
- **Two containers, not one process.** The site and the agent share variable names with different values
  (`OTEL_SERVICE_NAME` jithendar-com / seo-agent, `LOG_LEVEL` info / INFO), and each needs its own memory limit (a crew
  run that runs out of memory must restart the agent, not the site) and probes. Containers of one pod give all of that
  and still start, scale and stop together.
- **Several agents (app/runs.py).** KEDA runs 2 to 8 site pods, so 2 to 8 agents share one database. Until now the agent
  assumed one replica (Recreate): at start-up it failed every queued/running run, and a cancel only stopped a run in its
  own process. Now each run executes in the agent that started it and its Postgres advisory lock says that agent is
  alive. Every agent sweeps, at start-up and every 60 s, only runs whose lock nobody holds (or older than the flow
  wall-clock limit + 5 min, for a lock a dead node's connection still holds), never rows younger than 30 s (a kickoff
  takes its lock just after creating its row). Every 5 s it cancels a run of its own whose row another agent ended (a
  cancel that reached another pod, or a sweep), keeping that agent's status. `wait()` on another agent's run follows
  its row. The schedule dispatcher already claimed each time slot in the database, the MCP servers are stateless and
  live settings were already re-read every period. Tests: `seo-agent/tests/test_several_agents.py`, and on Postgres
  `test_an_agent_sweeps_only_the_runs_whose_lock_nobody_holds`.
- **Known limits.** The LLM budget's in-flight reservations are per agent: with N pods, calls that start at the same
  moment in different pods can go over the budget by at most N-1 calls' estimates (booked spend is shared). The public
  MCP server's daily limits are counted per agent, so per pod (MCP.md). A manual news ingest in one pod while a
  scheduled one runs in another can fetch a source twice (items stay unique). Every site
  rollout and scale-down now ends the flow runs of the pods it stops (they are swept as "interrupted by a restart"; a
  rerun starts from the beginning), where before only agent releases did. Every site pod pulls the agent's layers
  (about 480 MB compressed) and reserves its memory too (request 768Mi, limit 1280Mi per pod). Gauges every agent sets
  from the database (drafts awaiting review, last success, budget ratio) now come from every pod: read them with
  `max()`, not `sum()` (the dashboards and alerts already do).
- **CI.** `ci-moks-cms.yml` has a `seo-agent` job (ruff, mypy, pytest with pgvector, the RAG eval smoke, pip-audit) on
  the same events as `check`. The contract tests read this repository directly (`seo-agent/tests/moks_cms.py`), so they
  run in CI for the first time. `image` and `release` build `Dockerfile` and smoke-test the image as the site and as
  the agent (`scripts/smoke-seo-agent-image.sh`); `release` waits for `seo-agent` like it waits for `check` and `test`.
  The manual retrieval evaluation is `seo-agent-rag-eval.yml`. Dependabot updates `seo-agent/` (uv) from here.
- **Replaces** the "own repository, own image, no cross-repository credentials" layout of 2026-11-18 (moks-cms #145,
  #147; moks-seo-agent #3) and the agent's one-replica rule. `moks-seo-agent#N` in these docs refers to pull requests of
  the archived repository.

## D-106 One Settings area: every setting in one place, by category (owner brief 2026-11-26)

- **What.** Admin → Settings (`/admin/settings`) holds every setting of the admin and nothing else holds one. It is a
  directory of 13 categories (General, Users & access, Content & publishing, Email, Media & storage, Payments &
  bookings, AI & models, SEO agent, Assistants, Search & SEO, Integrations, Practice, System) with a search over
  section names and field labels, and one page per category (`/admin/settings/<category>?section=<id>`). The menu's
  Settings group lists the overview and the categories; AI & SEO no longer lists Settings and MCP. This is decision
  D2 of docs/SETTINGS.md ("one home per knob, under Settings by category"), which the owner's brief settles.
- **Where it is written down.** `src/lib/settings-areas.ts` (pure): the categories, the sections (id unique across
  all), which belong to the SEO agent module, the old addresses. `src/app/admin/settings/sections/index.ts`: what each
  section draws. The menu, the redirects, the user guide and the tests read the first; a test fails when the two
  disagree, when a section is drawn outside Settings, or when a `/admin/settings/...` link names a section of another
  category.
- **What moved, unchanged.** The forms of Integrations, Media & storage, Email and AI & SEO → Settings (each a
  section now), and the settings cards of Users (members-only, profile pictures), Cache (Cloudflare), Payments
  (Razorpay), Bookings (Cal.com), Invoices → Settings, Practice, Posts → Promotion (Settings tab), Tools → Backups
  (schedule, encryption, bucket), AI & SEO → Configuration (Settings tab) and Content sources (fetching). Same server
  actions, stores, validation, audit entries and permissions (admins only); only where they are drawn and where a save
  returns to changed. The feature pages keep their records and operations and end with a link to their settings.
- **Not moved.** The Appearance editor stays the one home of the site's design and identity: it is one draft with a
  live preview and one Publish, so drawing part of it elsewhere would let a Publish there push unrelated draft changes
  live. Settings → General shows the published identity, features and maintenance mode and links into Appearance;
  splitting General (D9) remains the owner's call. Per-user pages (Profile, API keys) and records that behave like
  settings (flow schedules, ML overrides, crews) stay where they are.
- **Gating.** The SEO agent's sections are listed only while the module is set up (lib/modules.ts), as its menu was;
  opened by address they say how to set it up. SEO agent → Connection, where it is set up, is always listed. Whether
  Search & SEO should be reachable without the agent (D7) is unchanged.
- **Merged.** The SEO agent's endpoint card was drawn twice (Integrations → SEO agent, AI & SEO → Settings → Overview):
  one section now, Settings → SEO agent → Connection.
- **Old addresses.** `/admin/integrations`, `/admin/storage`, `/admin/email`, `/admin/automation` (with the ids merged
  on 2026-11-23), `/admin/automation/mcp`, `/admin/invoices/settings`, `/admin/advanced`, Promotion `?tab=settings` and
  Configuration `?tab=settings` redirect to the section that has their settings, keeping the rest of the query.
  `/admin/settings`, which opened Appearance → General, is the overview now.
- **Fixed on the way.** Saving a runtime-settings group returned to `#group` on a sectioned page, which ignores
  anchors, so the page opened another section (docs/SETTINGS.md P1.10): it returns to `?section=<id>` now.

## D-107 Reindex all posts is a flow with a run log (owner request 2026-11-26)

- **What.** Settings → Integrations → Hybrid RAG → Reindex all posts starts the SEO agent's `rag_reindex_flow`
  ("Hybrid RAG reindex": plan → index → remove → finish) and opens its run page, instead of queueing one background
  job per post (D-104). The owner asked that a flow execute and that its log be detailed: the run log says where the
  posts go, what the posts table holds, the plan, and what happened to each post (indexed with its chunks and time,
  unchanged, removed and why, refused and why), then the totals and the slowest post.
- **Who writes cms_content.** Still moks-cms, with its own token: the flow calls the callback API (`GET /rag/posts`,
  `POST /rag/posts/sync`, `POST /rag/posts/queue`, `src/lib/rag/callbacks.ts`), and each sync is the job's code run in
  the request (`ragSyncNow`). The agent's moks-rag client keeps refusing writes outside `seo_intel`; the document rules
  (members-only previews, noindex) stay in one place.
- **One post at a time**, so a reindex never queues bge-m3 (the 504s of 2026-11-26) and each line is in order.
- **Failures.** rag-api down, slow or overloaded, or the web app not answering: the run stops and hands the rest to the
  background jobs (their backoff retries them). Token refused or the sync off: the run stops. A post refused on its own:
  logged, the run goes on and fails at the end naming it. No new settings or limits.
- **Privacy.** Titles and addresses of posts readers cannot see go only to the run's own log (`run_only`), not to
  stderr → Loki.
- **Without the SEO agent** the button queues the jobs as before. The flow is schedulable (no built-in schedule) and
  not startable from MCP.

## D-108 Complete site backups, and a backup flow (owner briefs 2026-11-28)

- **Why.** The backup was a list of 12 tables in `backup.json` plus `README.txt`. Every table added after that list
  (sign-in methods, Python practice, invoices, SEO, news, CrewAI, every setting but Appearance) and every file in the
  bucket was missing: it could not recover the site.
- **What.** One zip per backup (format 2, `src/lib/backup/`): every table of the schema found from the PostgreSQL
  catalog, exported from one `REPEATABLE READ, READ ONLY` snapshot as JSON Lines; every file under `jithendar/` in the
  media bucket (except the backups and the expiring AI images); settings, site files, application and deployment
  metadata; SHA256SUMS; a manifest signed with a key derived from `SETTINGS_ENCRYPTION_KEY`. Types are full, database
  and prerestore. Encryption is as before (WinZip AES-256, server key); downloads are decrypted, streamed.
- **Never in a backup:** sessions, verification tokens, API keys, preview links, MCP codes and tokens, the job queue,
  the backup history, the migration ledger, rate limits, agent locks, queued practice executions, the model-answer
  cache; account passwords and OAuth tokens; every sealed credential (a placeholder, which a restore fills from the
  site's current value). `tests/backup-catalog.test.ts` fails when a new table holds a credential-like column without
  a policy.
- **Background operations.** Backups, verifications and restores are jobs (kind `backup`, one dedupe key: one operation
  at a time across replicas) on their own worker loop, with progress, cancel, retries for transient storage errors, and
  an interrupted upload aborted by the next backup. A backup counts only after the whole archive was read back and
  verified. Streamed to the bucket as a multipart upload: no pod disk, at most 16 MiB in memory.
- **Storage.** The bucket (R2/S3/S3-compatible), not a PersistentVolume: the site runs 2 to 8 replicas, and a volume
  dies with its cluster. Retention keeps the newest N per type, plus an optional age limit and an optional size limit
  (empty = no limit). It never removes the newest of a type or a backup in use.
- **Restore.** Verify everything first; refuse another site's archive or a newer schema; back up the current database
  first; put back missing files (never delete or overwrite); the database in one transaction, parents first by foreign
  key. Accounts are merged (staff roles come back only from a signed archive), the audit log only gains entries,
  sequences are reset, row counts are checked. Readers are not blocked (MVCC); writes may wait; jobs and publishing
  pause. Format-1 archives keep their own restore (`restoreLegacyBackup`).
- **Scheduling: one scheduler, never two.** The CrewAI flow `backup_flow` ("Website backup", `seo-agent/app/flows/
  backup.py`) is the orchestration: it queues the same backup, follows it, reports it and asks the web app to email the
  report. It has no crew and calls no model; the web app builds and checks the archive. jithendar.com schedules it in
  `crewconfig/schedules/schedules.yaml` (`website-full-backup`, `0 2 * * *`, Asia/Kolkata). The built-in schedule
  (Settings → System → Backups) stands down while an enabled CrewAI schedule runs `backup_flow`; it stays for sites
  without the SEO agent. No built-in CrewAI schedule row: when a site backs up is its own choice.
- Resolves docs/SETTINGS.md problem 7 and decision D8. Guide: docs/BACKUPS.md. Migration 0044 (`backup_run`:
  operation, type, progress, detail, sha256, error, cancel, attempts; statuses pending/running/completed/failed/cancelled).

## D-109 LiteLLM is the LLM gateway: models by alias, budgets in LiteLLM (owner decision 2026-11-28)

- **Owner's choices** (asked 2026-11-28): every text call goes through LiteLLM; budgets only in LiteLLM; a team plus
  one key per caller; models chosen by aliases in LiteLLM.
- **What.** With `LITELLM_BASE_URL` and `LITELLM_API_KEY` set:
  - the SEO agent's model client becomes `GatewayLlm` (`seo-agent/app/llm_gateway.py`, LiteLLM's Chat Completions API);
  - the web app's drafts, keyword intents, SEO enrichment and Practice tutor use the `litellm` provider
    (`src/lib/practice/ai/providers.ts`, `src/lib/llm-gateway.ts`).
- **Keys:** agent, Ask the Blog, web, Practice, in team `jithendar.com`.
- **Aliases:** `moks-cms-default` and `moks-cms-fast`. A Claude id from the site's settings is asked by its tier.
- **Not through it:** AI visibility (it measures each assistant), images, video, embeddings. Anthropic Message Batches
  are skipped (the agent's weekly flow drafts).
- **Budgets.** LiteLLM's team and key budgets refuse a call over them (HTTP 422 `budget_exceeded` → BudgetExceeded /
  GatewayBudgetError: a flow pauses as before).
  - The agent's guard books every call at LiteLLM's charge, but checks none of the calls that go through LiteLLM.
  - The site's budget remains only for calls outside LiteLLM (AI visibility holds, counted on non-LiteLLM spend), so
    those are not left without a limit.
  - Ask the Blog's own cap and the tutor's USD budget are not used (their keys' budgets replace them). Request-count
    quotas stay.
- **Why chat completions, not LiteLLM's Anthropic passthrough:** the aliases can point at any provider, and the OpenAI
  shape is the one LiteLLM translates for all of them. Checked against LiteLLM 1.111 with a local proxy, a database
  and a fake upstream: cost headers, the 422 body, key and team info readable with the key itself, stream usage
  without a cost header, and cache_control and images passed through.
- Off by default: a moks-cms site without these settings is unchanged. Guide: docs/LLM_GATEWAY.md.


## D-110 LiteLLM is the only LLM gateway: no provider, model, key or budget in moks-cms (owner brief 2026-11-28)

Supersedes D-109's "off by default" and its exceptions for AI visibility and Message Batches.

- **What.** Every chat-model call of moks-cms goes to LiteLLM, and moks-cms never calls a model provider itself.
  - Web app: one client, `src/lib/llm/client.ts`. It covers drafts and keyword intents (`seo-intel/model-calls.ts`),
    SEO enrichment, AI visibility and the Python practice tutor.
  - SEO agent: one client, `seo-agent/app/llm_gateway.py`. It covers flows, crews, content flows, reports and Ask the
    Blog.
  - Without `LITELLM_BASE_URL` and `LITELLM_API_KEY` no model is called, and there is no fallback to a provider.
- **Removed from moks-cms:**
  - the provider and model registry: the agent's `llm_providers/` and `llm_adapters/`, its tables, its admin card and
    its routes;
  - the price tables and cost estimates (web and agent);
  - every budget: the one LLM budget, its holds and its routes and card, Ask the Blog's daily cap, the tutor's daily
    USD budget, and the content flows' LLM caps;
  - the provider settings: SEO `llm.provider/model/baseUrl/region`, the sealed LLM key, `drafts.draftModel`,
    `classifyModel` and `effort`, the tutor's provider, model, key and prices, and AI visibility's per-answer price;
  - the Anthropic SDK (web and agent), the Bedrock SDK, and Anthropic Message Batches (weekly drafts are now ordinary
    draft jobs);
  - the environment variables `ANTHROPIC_API_KEY`, `PERPLEXITY_API_KEY`, `SEO_DRAFT_MODEL`, `SEO_CLASSIFY_MODEL`,
    `SEO_LLM_MONTHLY_BUDGET_USD`, `SEO_LLM_PRICES_JSON`, `ASK_BLOG_DAILY_BUDGET_USD` and `LITELLM_MODEL_DEFAULT`.
- **Models are aliases.**
  - `LITELLM_MODEL` (default `moks-cms-default`) drafts and runs crews.
  - `LITELLM_MODEL_FAST` (default `moks-cms-fast`) classifies, enriches and answers Ask the Blog.
  - `LITELLM_MODEL_PRACTICE` serves the tutor; it falls back to the fast alias.
  - Crews, content flows and profiles may name any alias. The admin picks from the aliases LiteLLM lists for the
    agent's key.
  - Migration 0045 turned stored Claude ids into aliases: Haiku → `moks-cms-fast`, Opus → `moks-cms-quality`, others →
    `moks-cms-default`. All three are added by hand in LiteLLM's Admin UI: nothing creates a model there automatically
    (owner's rule, moks-rag 37fbaaa).
- **AI visibility** asks each assistant through its own alias, with `web_search_options`
  (`moks-cms-visibility-claude`, `-chatgpt`, `-perplexity`, `-gemini`; empty = not asked). Google AI Overview stays on
  DataForSEO, which is a SERP API, not a model.
- **Budgets and usage are LiteLLM's.**
  - The team and the per-caller keys of D-109 stay. A refusal (HTTP 422 `budget_exceeded`) pauses a flow, stops an AI
    visibility run, pauses a draft and closes the tutor.
  - moks-cms only records what LiteLLM charged per call (`x-litellm-response-cost`) in `seo_llm_usage`, for run and
    draft attribution. It never computes a cost.
  - Settings → AI & models → LiteLLM shows the connection, the aliases, and the keys' and team's spend read through
    LiteLLM's API with the keys themselves (never the master key).
  - A banner on the AI & SEO pages says when a LiteLLM budget is used up.
- **Kept outside LiteLLM** (not chat-model calls, owner's brief: image generation and embeddings are separate
  capabilities):
  - Gemini image generation (`src/lib/gemini.ts`, key check in `integrations.ts`);
  - Veo video (`src/lib/video-generation.ts`);
  - the news desk's OpenAI image provider (`seo-agent/app/news/images.py`);
  - embeddings (Ollama/bge-m3, ONNX).
- **Data (migration 0045).** The CMS's provider, model and budget configuration is copied to `llm_config_archive` (never
  a sealed key), then the tables and fields go. A table the migration's role may not drop is kept with a NOTICE.
  Rollback: `src/db/rollback/0045_litellm_only.down.sql`.
- **Release order:** the aliases in LiteLLM's Admin UI first, then the LiteLLM keys in both Secrets (moks-rag
  `scripts/issue-litellm-keys.sh`), then this release, then jithendar.com (ConfigMap cleanup). Released without the
  keys, the site makes no model calls until they are set. Guide: docs/LLM_GATEWAY.md.

## D-111 New names for the two main LiteLLM aliases (owner request 2026-11-29)

- **What.** `moks-cms-default` is now `cms-claude-sonnet-latest` (drafting, crews) and `moks-cms-fast` is now
  `ops-claude-haiku-latest` (classifying, enrichment, Ask the Blog, the tutor). They are the defaults of
  `LITELLM_MODEL` and `LITELLM_MODEL_FAST` in the web app and the SEO agent. The names are the owner's.
- **Unchanged:** `moks-cms-quality` and the AI visibility aliases.
- **Stored names (migration 0046).** Settings, content flows and their versions, writing profiles, crew overlays,
  crews, flows and schedule inputs that hold an old name as a whole value get the new one. Usage, run history and
  drafts keep the name they were charged under. Rollback: `src/db/rollback/0046_litellm_alias_names.down.sql`.
- **Release order:** add both new aliases in LiteLLM's Admin UI, and to the team `jithendar.com`'s and each key's
  models, keeping the old ones; then release this and jithendar.com; then remove the old ones. Nothing creates a model
  in LiteLLM automatically (D-110).

## D-112 Image and video generation: background jobs, the Visual crew, LiteLLM only (owner brief 2026-11-29)

Completes D-110: images and video were the last calls moks-cms made to a provider itself.

- **What.** Requests are recorded and answered at once (202 with the job); the SEO agent's `image_generation_flow` /
  `video_generation_flow` run the new Visual crew (brief → prompt → generate → review → metadata) and the web app calls
  LiteLLM's `/images/generations`, `/images/edits`, `/videos`. The direct Gemini and Veo code, their settings, routes
  and dialogs, and the news desk's direct OpenAI image call are removed. Details: [MEDIA_GENERATION.md](../MEDIA_GENERATION.md).
- **The web app calls the media API, not the agent.** It owns the files, the media library and the limits, so the agent
  never holds a storage or media key; the agent writes prompts and judges results with LiteLLM's text models.
- **Options are declared, not guessed.** Size and count always; quality, format, transparency, durations only when the
  alias's model info lists them (`media_controls`). A model name never decides what is offered.
- **Without the agent** the web app's job queue sends the person's words; no alt text is invented.
- **Kept results are saved to the media library when the job completes** (before: only on "Use as cover"). Rejected
  ones are dropped; the author deletes what they do not want.
- **Old data.** Migration 0047 adds `media_generation_job`, columns on `image_generation`, `media.tags`; moves the
  saved `GEMINI_*` limits to `MEDIA_*`; archives the Gemini integration's options to `llm_config_archive` and deletes its
  sealed key. Old `gemini`/`openai` news cover providers mean the LiteLLM image model.
- **Not done**: masked inpainting/outpainting; test replay for the Visual crew; live verification with real models
  (verified against LiteLLM 1.111 with a fake upstream).

## D-113 The image is on GitHub's container registry, not Harbor (owner request 2026-11-29)

- **What.** The release pushes `ghcr.io/mrjithendar/moks-cms` (`:pr-<number>` and `:latest`) with the run's own
  `GITHUB_TOKEN`, as moks-rag does. Repository secrets `HARBOR_USERNAME` and `HARBOR_PASSWORD` are no longer read.
- **Why.** One less service to run: the self-hosted Harbor on mk4 is being removed.
- **Public.** Sites pull without a password. The release fails when the pushed image cannot be pulled that way (a new
  package can be private until someone changes its visibility once).
- **Not carried over:** releases already in Harbor. A rollback can only name a tag pushed after this change.
- **Release order:** release this, make the package public, then jithendar.com names the new image, then Harbor goes.

## D-114 Every flow run in a pod of its own (owner brief 2026-11-29)

- **What.** With `FLOW_EXECUTION=kubernetes` the agent service only records runs. An execution manager in that service
  creates one Kubernetes Job per run; its pod (`python -m app.runner`) runs the flow and exits. The web app's background
  work and the agent's callbacks can move to a worker pod (`WEB_ROLE`). Guide: [EXECUTION.md](EXECUTION.md).
- **The database is the queue.** A kickoff inserts a row; only the manager talks to Kubernetes. Run pods have no
  Kubernetes rights, so a flow that starts flows only records them.
- **Names** (owner request 2026-11-29): Job `<flow>-<run number>` (`backup-flow-12`), the number the admin shows.
  Kubernetes names take no underscore.
- **Not KEDA ScaledJob** (installed on mk4): the brief asks for a manager that tracks the Job lifecycle, and lost pods,
  cancels and reasons need one either way. **Not Jobs created by the web app**: the internet-facing process would hold
  Kubernetes rights.
- **A second image.** `moks-cms-runner` (Ubuntu 26.04 LTS) is the manager and the run pods. This changes D-105 ("one
  Dockerfile, one image") at the owner's request. The `moks-cms` image keeps the agent for `local` execution.
- **Local stays the default**, so a release changes nothing until a site's manifests switch it on.
- **Release order:** this release (migration 0048 runs when the web app starts; make the new
  `moks-cms-runner` package public), then the cluster parts (runs namespace, its Secrets, the mesh allow lists), then
  the site's manifests.
- **With D-115.** In `kubernetes` mode a kickoff succeeds as soon as the run is recorded, so Back up now's direct
  fallback covers only a refused kickoff (agent unreachable, flow switched off). A run whose pod cannot start fails
  later and queues no backup, and one held back by the pod limit waits. The built-in backup schedule does not use pods.
- **Open.** The brief arrived cut off inside its section 6 ("Web Application Responsibilities"); only sections 1–5 are
  implemented. The `moks-cms` image still contains the agent's Python: removing it is a later change, after the switch.

## D-115 Back up now runs the CrewAI backup flow (owner request 2026-11-29)

- **What.** On a site with the SEO agent, Admin → Backups → Back up now starts `backup_flow` and opens its run page
  (`src/lib/backup/manual.ts`), as Hybrid RAG's Reindex all posts does (D-107). The web app still makes, verifies and
  stores the archive (D-108): the flow asks for it, follows it and reports it. Without the agent the button queues the
  backup as before.
- **Unlike D-107, a direct fallback.** When the agent is set up but does not start the flow (unreachable, switched off,
  an error), the backup is queued directly and the page says why. A backup is wanted most when something is broken.
- **Who.** The history names the admin and records the backup as manual, so it does not stand in for a scheduled one.
- **Not changed.** Verify, restore, download and the built-in schedule do not use CrewAI.

## D-116 An optional prompt review before every crew (owner request 2026-11-29)

- **What.** One model call before a crew starts adds notes to its tasks (`seo-agent/app/crews/prompt_review.py`,
  CREWS.md "Prompt review before a crew"). Asked for "using OpenAI API": the agent names a LiteLLM alias and the owner
  points it at an OpenAI model. No OpenAI SDK or key in moks-cms (D-110 stands).
- **Where.** In `run_crew`, which every crew goes through, not as a step in each flow: one place, and a flow without a
  crew has no prompt to review.
- **Notes, not a rewrite.** A task holds its data blocks, the output contract the code parses and the guardrails. A
  rewrite could drop them, or turn untrusted text into instructions.
- **Off by default.** No alias is chosen for the owner, and no model is created (owner's rules).
- **Fails open**, except for a budget refusal.
- **Also fixed.** `custom_flow` never added a crew step's tokens and cost to its run: the run showed 0 while
  `seo_llm_usage` had the calls. Runs made before this keep their zeros.


## D-117 Two images, each built and released only when its own code changed (owner request 2026-12-01)

- **What.** The owner: "make crew seperate docker image and deployment. it make build deply easy". The website image
  (`ghcr.io/mrjithendar/moks-cms`, root `Dockerfile`) is the web app only, on node:26-trixie-slim, without npm, npx or
  corepack. The crews image (`moks-cms-runner`, `seo-agent/Dockerfile`, D-114) is the only one with the agent: the
  agent service in either execution mode (`local` runs in that service, `kubernetes` in its run pods), the run pods and
  the dispatcher. This closes D-114's open point and replaces D-105's "one image". The website image was 488 MB
  compressed (amd64) with a copy of the agent that no site pod used.
- **Deployments** were already separate since D-114: a site's pages and worker run the website image; `seo-agent`, its
  run pods and the dispatcher CronJob run the crews image.
- **Build only what changed.** `scripts/changed-images.mjs` sorts paths into website, crews, both (ci-moks-cms.yml
  itself) or neither (docs, Markdown, the agent's tests and scripts). Pull requests build and smoke-test only what they
  change. A release builds an image when its files changed since the commit its published `:latest` was built from
  (`GIT_SHA`, read by `scripts/published-sha.sh`), not only in the merged pull request: a crews release that failed or
  was cancelled is then made up by the next merge instead of being skipped for good. An unknown commit builds the
  image. Manual runs: input `images` = changed / both / website / crews. `scope` keeps its `image` output (website or
  crews), which check, test, seo-agent and release read; publish moves `:latest` (and the crews' `sha-<commit>`) only for
  what was built.
- **Deploy only what changed.** The release summary names what to restart: everything, website or crews. A site's
  deploy takes it as input (jithendar.com `deploy-kubernetes.yml` `restart`, by image, website before crews: the web
  app applies the migrations the agent needs when it starts). Superseded by D-165: a release restarts everything.
- **Website and crews can now run different commits.** What they share (the callback API, the tables and migrations
  the web app owns) changes only in pull requests that touch both, and those release both. The contract tests run on
  every pull request. The crews' dispatcher CronJob pulls `:latest` on every tick, so a crews release reaches it
  before any deploy.
- **Rollback**: `pr-<n>` tags exist only for the image a pull request built: use the last tag that exists for that
  image.
- **Kept**: the name `moks-cms-runner` (a new name would need new manifests and a new public package).

## D-118 moks-rag's models in Settings → ML & retrieval (owner request 2026-12-01)

- **What.** The owner's ML plan for moks-rag (mrjithendar/moks-rag, phase 5): "In moks-cms, add a moks-rag card to AI &
  SEO settings -> ML & retrieval, reusing MlSettingsCard." The **moks-rag models** card sits under the SEO models'
  card: each moks-rag model kind per collection, what it uses and why, its override, the latest training runs and Run
  training now.
- **Reuse.** MlSettingsCard reads the SEO tables itself and is about SEO, so the parts both need were shared instead:
  `MlModelRows` (the list of models, now used by both cards) and `ModelOverride`, which takes an `endpoint` and a
  `collection` (moks-rag has a model per collection; the SEO models' calls are unchanged).
- **rag-api decides.** moks-cms stores nothing about these models: the card reads rag-api live, and the two routes
  (`/api/admin/rag/models/{kind}`, `/api/admin/rag/models/run`) pass the change to rag-api with the Hybrid RAG token,
  whose access rule needs `"ml"` (moks-rag PR). They are `seoRoute`s (admin, same origin, rate limits) with a new
  `auditPrefix` option, so the audit log says `rag.ml.override` / `rag.ml.run`.
- **Run now never starts a Job from the site.** rag-api records the request and its own CronJob runs it (moks-rag
  docs/ML.md "Run now").
- **Open.** The card is in the ML & retrieval section, listed only while the SEO agent is set up; a site using Hybrid
  RAG without the agent does not see it.

## D-119 One article index: moks-rag's Qdrant, not the agent's pgvector table (owner request 2026-12-01)

- **Why.** Every published post was chunked, embedded and stored twice: in the agent's `seo_article_chunks`
  (pgvector, bge-small by default), which Ask the Blog, the MCP search and related articles read, and in moks-rag's
  `cms_content` (Qdrant, bge-m3 + BM25), which only the new-article flow's grounding and Open WebUI read. Two chunkers,
  two evaluations, and moks-rag's four models tuned a search no reader used. The owner: "remove pgvector index and
  route to qdrant for all."
- **What.** `app/rag_index.py` `MoksRagIndex` implements the existing `Retriever` on the moks-rag client and is the
  only article index. `PgVectorIndex`, its DDL and build-then-swap, the chunk browser (`app/chunk_browser.py`,
  `GET /chunks*`) and their tests are removed. `/admin/article-index` shows the collection and the sync jobs instead
  of rows. The site report counts article index syncs instead of rows of the old table.
- **Nothing in moks-rag changes.** rag-api 0.2.0 already returns `dense_score` and `heading_path`, lists doc_ids and
  takes `min_dense_score`. Three things it does not offer are approximated here, and each is a candidate for a small
  rag-api endpoint later: a passage's anchor (derived from its innermost heading), article-to-article similarity (the
  article's outline as the query), and a version that changes when a stored post's text changes (doc_ids only).
- **The web app writes, the agent reads.** Unchanged from D-104/D-107: the agent's client still refuses to write
  `cms_content`. The agent's reindex asks the web app to queue sync jobs.
- **Not dropped.** `seo_article_chunks` is left in place, unused, so the previous image can be rolled back to. A person
  drops it later (docs/seo/RAG.md "Removing the old table"). AGENTS.md A6: deletion is the owner's step.
- **Kept on purpose.** The agent's embeddings providers, chunker and fusion code: the news desk and SEO-side ML embed
  their own data, and the offline evaluation harness measures the local chunker. Whether that harness is still worth
  keeping now that production does not use its chunker is a separate decision.
- **Open.**
  - `BGE_M3.ask_min_score` (0.52) is interim; calibrate it on moks-rag's eval report. A floor saved in the admin for
    bge-small must be cleared.
  - Recall on the 95-question set through moks-rag was not measured for this change (no access to the cluster). Run
    moks-rag's `rag-eval` and `seo_ml_flow`'s `rag_eval` before switching Ask the Blog's traffic, and compare with the
    pgvector numbers in docs/seo/RAG.md.
  - The news desk's fixed 0.86 "update candidate" cosine and `internal_linking_flow`'s similarity weight were set on
    bge-small and on mean-vector similarity; on bge-m3 and outline queries they select fewer articles until recalibrated.
  - `RAG_MODE` no longer chooses anything (rag-api always fuses dense and sparse); `seo_rag_chunk_tokens` and
    `seo_rag_chunks_truncated_total` are no longer observed. Remove the setting, the metrics and the
    `SeoRagChunksTruncated` alert in a follow-up.
  - rag-api and LiteLLM run one replica each: Ask the Blog now depends on both.

## D-120 crewconfig bundle format 3: a crew is one file, fewer folders (owner request 2026-12-01)

- **Why.** Format 2 (D-101) had 42 folders for about 100 files: a folder per collection holding one file, a folder per
  skill holding one `SKILL.md`, and a crew spread over three folders (Editorial: 10 files). A 1,241-line
  `manifest.json` carried an inventory, a dependency graph and a SHA-256 per file and item, all derivable from the
  files; every hand edit had to refresh it. Code flows were mostly a read-only input schema, and every item repeated
  its defaults (`model: null`, `tags: []`, `enabled: true`). The owner reviewed the plan and chose "format 3 layout is
  best".
- **What.** `crews/<key>.yaml` holds the crew with its `agents` and `tasks` inline (backstory and instructions as
  block text; code tasks keep their read-only `contract`, `variables`, `output_editable`; the read-only `code` block
  last). `flows/<key>.yaml` holds only flows defined here (spec, content); the code flows' editable fields are one
  list, `builtin-flows.yaml`. `skills/<name>.md`. `categories.yaml`, `schedules.yaml`, `sources.yaml` (only when there
  are sources) at the root. `reference.yaml`, read-only: tools, guardrails, and each code flow's start, crews and
  inputs. `schemas/` has one schema per file kind. Values equal to their zod default are left out and filled back in
  when read. The manifest keeps kind, format, min_format, generator, exported_at, source, app, checksum, counts and
  unsupported.
- **Only the file layer changed.** `src/lib/crewai/bundle/files.ts` folds agents and tasks into their crew's file and
  unfolds them when reading; model.ts keeps its kinds, so plans, checksums, drift, verification and rollback are as
  in format 2, and a format 2 folder of the same configuration plans `unchanged`.
- **Reading.** The importer reads formats 1, 2 and 3; the layout is the manifest's format, or, without a manifest, 2
  when a path only format 2 has is present. In a format 3 folder a format 2 file is an error that names where its
  content goes, and a code flow in `flows/` is an error (it is an entry of `builtin-flows.yaml`). A crew file is one
  unit: an error in one of its agents or tasks keeps the whole crew out.
- **Drift and conflicts without file checksums.** Drift was already the database's baseline (`crewai_config_syncs`),
  and repository saves already check the base commit and each file's blob; the manifest's per-file checksums only
  produced "stale checksum" warnings. A format 2 manifest's checksums are still checked when present.
- **Converting.** An export always writes format 3. Write to Git over a format 2 folder writes format 3 and removes
  every format 2 file in the same commit or pull request. A save in the repository editor on a format 2 folder
  converts the whole folder with the edit (its configuration exactly, from Git, not from the site), and says so in
  the commit message, so a folder is never half one format. Files that are not part of the bundle are kept.
- **Migration.** After this is released, run AI & SEO → Configuration → Write to Git once, in pull request mode,
  without prune. The site repository's `scripts/crewconfig.py` reads both formats (its own PR).
- **Not changed.** What a bundle may change, the import's policies, prune rules and the agent's checks.


## D-121 A readers' sitemap at /sitemap, made from the same list as sitemap.xml (owner plan P1, 2026-12-03)

- **What the plan asked.** A public HTML sitemap at `/sitemap` listing published, indexable content grouped by
  collection and category plus the static pages; the same data source as `src/lib/seo/sitemap.ts` so the XML and
  HTML sitemaps never disagree; noindex, members-only-hidden and trashed content left out; an Appearance toggle for a
  footer link; a canonical URL and `BreadcrumbList` JSON-LD.
- **One list, two outputs.** `sitemapEntries()` in `src/lib/seo/sitemap.ts` returns every canonical, indexable URL
  with its kind, title and (for articles) collection and category. `buildSitemap()` maps it to `/sitemap.xml`;
  `src/lib/seo/html-sitemap.ts` groups the same entries for the page and adds nothing. Which articles and pages are
  listed is decided in one place, `isListedArticle()` / `isListedPage()`: a hidden kind of post added later (P15's
  private and password-protected posts) is excluded there and both sitemaps follow. `tests/html-sitemap.test.ts`
  proves the two sets of URLs are equal, on the file fixtures and on Postgres content with noindex, trashed,
  externally canonical, draft, members-only and noindex/trashed pages.
- **"Members-only-hidden" does not exist.** Members-only articles have a public preview and carry the paywall markup
  (`isAccessibleForFree: false`); they were already in `sitemap.xml` and stay in both. There is no option that hides a
  members-only post, so there was nothing to exclude. Trashed posts and pages never reach the sitemaps (the content
  loader drops `deleted_at` rows).
- **The page.** `src/app/sitemap/page.tsx`, ISR like the other public pages: Pages (home, Admin → Pages, Hire me),
  Topics (indexable category pages), Authors, then each section (Articles, News, Projects) with its articles under
  their category, newest first, and the public user manual while it is public. A thin category (not in sitemap.xml)
  is a plain heading. Canonical `/sitemap`, `BreadcrumbList` (Home → Sitemap), indexable. It does not link to itself.
- **No route clash.** `src/app/sitemap.ts` is served at `/sitemap.xml` and `src/app/sitemap/page.tsx` at `/sitemap`
  (checked with a two-route `next build` and `next start`). No other workload's path prefix, redirect
  (`config/redirects.json`) or gone URL covers `/sitemap`. `sitemap` is now a reserved page slug and an app route
  for the admin bar; a page from Admin → Pages with that slug would be shadowed by the new route.
- **Footer link: off by default.** Appearance → Footer → Sitemap link (`footer.showSitemap`, draft and Publish like
  every Appearance field) adds "Sitemap" next to the policy links. Off by default, so publishing this changes no
  live footer until the owner turns it on. While it is on, `sitemap.xml` also lists `/sitemap`; while it is off the
  page is served but not listed, because a listed page linked from nowhere is an orphan in the technical audit.
- **Technical audit.** Nothing changed in the audit: with the footer link on, every page links to `/sitemap`, which
  links to every listed URL, so the audit crawls it and its orphan and click-depth checks see those links.
- **Caching.** Publishing or changing a post purges `/sitemap` at Cloudflare with `/sitemap.xml`; saving, trashing or
  restoring a page now purges both sitemaps too (it purged neither before).
- **Open.** One page, no pagination: fine at today's size; split it (like `generateSitemaps()` for the XML) if the site
  ever holds thousands of articles.

## D-122 Redirect manager: database redirects in the proxy, after the site folder's rules, live content first (plan P2, 2026-12-03)

- **Why.** The `redirect` table only held slug changes (`recordRedirect`), with no admin screen: an old address from
  another site, or a page removed for good, needed a database insert or a change in the site repository. The owner's
  plan (gap 1) asked for a page to list, search, add, edit and delete redirects, show the file-based ones read-only,
  validate saves, count hits, offer 410 Gone per row and audit every change.
- **Where requests are answered.** Before this, database redirects were looked up only by three pages after they found
  no content (`/[page]`, `/<collection>/<slug>`, `/category/<slug>`), so an arbitrary old path could not redirect and a
  page cannot answer 410 at all. The proxy (`src/proxy.ts`) now answers database rows too, from a per-process copy of
  the table (`src/lib/redirects.ts`: one small query, kept 30 s and refreshed in the background like the maintenance
  switch; dropped at once on a `redirects` or `content` cache-bus message, so every replica follows a change within
  about a second). The pages' own lookup stays as a fallback.
- **Precedence (today's order kept).** 1. `config/gone.json` (410), 2. `config/redirects.json` (308), 3. a database row
  (308, or 410 for a Gone row), 4. the trailing-slash rule, 5. the app. A database row applies only while nothing is
  live at its path (`src/lib/live-paths.ts`: a published post, a page, a category, a tag with posts, an author, a route
  of the app, a file in public/), which is exactly what happened before, when only a page with no content looked the
  row up. A staff member with the preview cookie is left to the pages, as before. `/admin`, `/api` and `/_next` are
  never looked up.
- **Validation** (`src/lib/redirect-manager.ts`, so a later REST API reuses it): the source is a path of this site
  (an absolute address of this site is turned into its path), without query string; no redirect from a live address;
  none where the site folder already has a rule (it would never answer); the target is a path unless "External target"
  is ticked (then http(s) only, no credentials); no loops; no chains: a target that already redirects (in the table or
  the site folder) is followed to its end, and rows that pointed at the source are re-pointed to the new target, as
  `recordRedirect` does. A Gone row has no target (`to_path` is ''), no redirect may end at one, and marking a path
  Gone while others redirect to it is refused.
- **Hits.** Counted in memory by the proxy and written every 10 s as one `hits = hits + n` per row; a failed write is
  logged and the counts dropped. The redirect response never waits for the database.
- **Audit.** `redirect.create`, `redirect.update` (with `previousFrom` when the source changed, and the re-pointed
  rows), `redirect.delete`, severity notice, in the same transaction as the change; they are in the audit log's
  "Posts, pages & comments" filter.
- **Menu.** AI & SEO → Authority & health → Redirects (`/admin/redirects`), admin-only like its neighbours. The page
  itself does not need the SEO agent; its menu entry follows the module like the rest of the group.
- **Migration 0049** adds `gone`, `hits`, `last_hit_at`, `updated_at`, `created_by` (constant defaults, no rewrite).
  `to_path` stays NOT NULL so a replica still running the previous release reads a Gone row as "no redirect".

## D-123 Bulk SEO editing saves each row like the editor's Update (owner plan P3, 2026-12-03)

- **What.** Posts → Bulk SEO editing (`/admin/posts/seo`) is a table of posts with their SEO title, meta description
  and noindex as fields that can be changed in place, filtered by missing SEO title, missing or short meta description,
  noindex, section and category. Save sends the changed rows only.
- **One save path.** `bulkSeoAction` (`src/app/admin/posts/actions.ts`) saves each row through `saveExisting`, the
  same function the editor's Save draft / Update now calls (`updatePost` with the row's loaded version and
  `incompleteDrafts`). So a bulk edit gets the editor's permission check (authors only their own posts), the same
  validation (a published post's SEO title 10–110 characters, meta description 50–160; an incomplete draft is saved
  with what to fix), the optimistic version check, and one transaction with a revision and an audit entry. There is no
  second save path. The patch holds only the three SEO fields, so a row's other fields keep their stored values.
- **Rows fail on their own.** A row that fails (a newer save elsewhere, an invalid value, no permission) is reported
  with its reason; the other rows are still saved. The browser keeps the failed rows' edits. A version conflict offers
  Load latest or Overwrite with mine, as the editor does; overwriting replaces only the SEO fields of the newer version.
  A batch holds at most 200 rows, the same cap as the list's bulk status actions.
- **"Short" is the SEO checks' number.** The editor's counter says 50–160 and validation refuses less than 50 on
  anything but a draft, so on published posts a description under 50 cannot exist. The filter instead uses the
  minimum the SEO checks flag: `DESCRIPTION_CHARS.min` (70) in `src/lib/seo-intel/technical.ts`, the same 70 the
  article audit calls short. "Missing" is a post with no meta description of its own (the summary is used).
- **One set of counters.** The numbers the post editor used inline (SEO title 110; summary and meta description
  50–160) and its counter texts are in `src/lib/seo/field-limits.ts`, read by the editor and the bulk view. The numbers
  did not change. The page editor still has its own copy.
- **Not done.** Post locking (P16) will decide what a locked post does here. The view edits posts only, not pages.

## D-124 Robots.txt and the AI crawler policy in Settings, over site.json (owner plan P4, 2026-12-03)

- **Why.** The AI crawler policy came only from site.json (`aiCrawlers`, read at start-up) and robots.txt had no other
  input, so blocking model training or adding a rule for one crawler meant a commit to the site repository and a
  release. The owner's plan (gap 9) asks for both in the admin, site.json staying the default.
- **Where.** Settings → Search & SEO → Robots.txt & AI crawlers (section `robots`, shown with or without the SEO
  agent). One `setting` row, `robots`: `aiCrawlers` (`search`, `training`: "allow", "block" or empty = site.json's;
  `overrides`: per-crawler decisions by token), `extraRules` (text) and `confirmedBlocking`. No migration: the
  `setting` table is key/value, and backups already hold every row (D-108).
- **One policy function.** `effectiveAiCrawlerPolicy()` (lib/seo/robots-settings.ts) = site.json's policy with the
  admin's choices laid over it (`mergeAiCrawlerPolicy`, pure): per purpose, then per crawler; a crawler's exception
  wins over its purpose. robots.txt, the technical audit and anything later that states the policy (Content-Signal
  lines, P5) read it there.
- **Extra rules are merged, not appended.** Only User-agent, Allow, Disallow and Crawl-delay (any case), comments and
  blank lines; every other line is an error naming its line. A crawler obeys only the group that names it, and Google
  lets `Allow: /` win a tie with `Disallow: /`, so appending the owner's groups after the generated ones would have
  silently cancelled a `Disallow: /` for `*` and left the AI crawlers outside any `*` rule. The file therefore keeps
  one group per crawler: rules for `*` join the `*` group and every allowed crawler's group (they apply to everyone,
  also to a crawler named in the extra rules: a deliberate difference from raw robots.txt, said in the form and visible
  in its preview); rules for an AI crawler join its group, and a blocked AI crawler takes no Allow (the policy wins;
  the form refuses such an Allow); any other crawler gets a group starting from the `*` rules. The generated
  `Allow: /` is dropped from a group that disallows `/`. Comments are not copied (the file is public), and Sitemap
  lines stay the site's (`ROBOTS_SITEMAPS`, the one list a new sitemap is added to).
- **Confirmation.** Rules that keep `*`, or a search engine given its own group (Googlebot, Bingbot, Applebot,
  DuckDuckBot, YandexBot), away from `/` or from a sitemap are judged on the merged groups with Google's matching
  (longest rule, `*`, `$`) and saved only with the confirmation box. The confirmed blocks are stored, so a later save
  that keeps them does not ask again; a new one does. Audit log `seo.robots` (warning while such a block is saved).
- **Preview = served.** The form computes `buildRobotsTxt()` in the browser from the same inputs the route uses
  (site.json's policy, the form's choices, the extra rules, `siteUrl()`), so the preview is the production file; a test
  compares the drawn preview with the route's response. Outside production nothing changes: `User-agent: * / Allow: /`
  and no settings read (noindex comes from the proxy).
- **Takes effect without a release.** A save clears the cached row on every replica (cache bus "integrations") and
  queues a Cloudflare purge of `/robots.txt` under the owner's purge policy (Settings → System → Cloudflare cache; off
  means Cloudflare refreshes within the route's one-hour `max-age`). The route is dynamic. If the database cannot be
  read, robots.txt falls back to site.json's policy with no extra rules (logged), as runtime settings fall back to the
  environment.
- **Audit.** The technical audit checks robots.txt against the effective policy (it used site.json's), names the
  exceptions in its summary, and warns when the robots.txt served is not the one the settings produce (a stale cache
  or a rule in front of the site); lines added around the site's own (Cloudflare's managed robots.txt) are only noted.

## D-126 Title and meta description templates per type of page, in Appearance (owner plan P6, 2026-12-03)

- **What the plan asked.** Title and meta description templates for articles, news, projects and pages, and for
  topic (category), tag, author and search listings; variables for the title, site name, separator, category,
  author, page number and year, unknown variables failing validation; a post's own SEO title and meta description
  always winning; the settings in Appearance next to Titles and descriptions with a live `SearchPreview`; distinct
  titles for paginated listings.
- **Where.** Appearance → SEO & integrations → Title and description templates, under the draft and Publish model
  like every Appearance field. Stored in the site configuration document as `seo.templates.<type>.{title,description}`
  (`src/lib/site-config/schema.ts`); a stored document without them gets empty templates from the defaults, so no
  migration. One pure, isomorphic module, `src/lib/seo/title-templates.ts`, renders and validates; the public pages
  (`pageMeta()` in `src/lib/seo/metadata.ts`), the schema and the editor's previews all use it.
- **Syntax and variables.** The `{name}` syntax the footer's copyright line and report subjects already use:
  `{title}` (the page's own title), `{site}`, `{sep}`, `{category}`, `{author}`, `{page}`, `{year}`, and
  `{description}` (the page's own description) in description templates only. `{description}` is an addition to the
  plan's list: without it a description template could only replace every post's written description with a
  generic sentence, and a paginated listing's description could not keep its intro and add `{page}`. Each type has
  only the variables it can fill (`{page}` on topic, tag and author listings; `{category}` and `{author}` on articles
  and their own listings). An unknown variable, one the type does not have, a stray brace, or a title template
  without `{title}` (topic and author listings may use `{category}` / `{author}`; the one search page needs neither)
  is an error. The schema calls the same validator, so the editor shows it on the field at once, draft saves return
  it, and Publish refuses it.
- **Collapsing.** A template is split into parts at `{sep}` and at separators typed into it (`|`, `·`, `•`, `»`,
  `›`, `: `, `, `, and a dash or slash with spaces around it). A part whose variables are all empty (no topic, page 1)
  is left out with its words and the separator before it (the first part: the one after it); empty brackets and
  doubled spaces are tidied. `{page}` is "Page N" from page 2 and empty on page 1. `{year}` is the current year in the
  editorial time zone. `{sep}` always reads with a space on each side.
- **Precedence and the site name.** A post's or page's own SEO title wins and keeps the behaviour it had (the root
  layout's `| Site` while the whole title fits 60 characters); its own meta description wins over a description
  template. Otherwise a non-empty template gives the whole title as `title.absolute`, so Next's root `title.template`
  is not applied on top and the site name never appears twice; as with the root template, `{site}` is left out when
  the title would pass 60 characters. An empty template, or one that renders to nothing, gives exactly the title and
  description the page had before (`tests/title-templates.test.tsx` checks every type with no templates set).
- **Pagination.** Titles of page 2 onwards were already distinct ("Title (page 2)") and still are without a template.
  With a template, `{page}` does it; a template without `{page}` gets "(page N)" after `{title}`, so page 2 never
  shares page 1's title. Descriptions differ by page only where the description template uses `{page}`; without
  templates they are unchanged.
- **Not templated.** The Articles, News and Projects listings (`/blog`, `/news`, `/projects`) keep their search titles
  and descriptions from code (`collectionSeo` in `src/lib/pages/listings.ts`), which act as those pages' own SEO
  title, and their "(page N)" pages. The homepage keeps its Homepage title. Other routes (Hire me, Python practice,
  the user manual, the readers' sitemap) keep the root layout's `%s | Site`. Social cards keep their titles (the
  social title, else the SEO title, else the title); their description follows the meta description as before.
- **Open.** The post and page editors' search previews still show "title | Jithendar.com"; they do not apply the
  templates yet.

## D-127 Cornerstone articles: a flag on the post, a link priority after the cut-off, a stale reminder (owner plan 2026-12-03)

- **Why.** The owner's SEO/CMS gap plan (item 10): mark the site's key articles so internal linking favours them and so
  they are not left to go stale.
- **The flag.** `post.cornerstone` (migration 0050, `boolean not null default false`), set in the post editor (Search
  appearance → Cornerstone article). It is a row field, not frontmatter: readers never see it, it is not in the public
  content schema, and changing only it is not a visible change (no Cloudflare purge, no IndexNow, no RAG sync). It is
  saved through the normal save path (`updatePost`: permission, version check, revision, audit), so whoever may edit a
  post may flag it, as with noindex. The posts list filters by it ("Cornerstone only") and marks such posts; the REST
  API returns and accepts `cornerstone`.
- **Link priority.** `links.cornerstoneBonus` (Settings → Search & SEO → Content & links) is added to a cornerstone
  target's score after the relevance cut-off, like the series and orphan bonuses. It only reorders targets that already
  qualify; it never lets a below-cut-off target in, and every limit still applies (docs/seo/INTERNAL_LINKING.md). It
  starts empty (null) = no bonus: the owner sets the number (rule: no preset values). Orphans are still tried first. The
  SEO settings form gained "optional numbers" (`OPTIONAL_NUMBERS` in settings-meta.ts): an empty field saves null, not 0.
- **Stale reminder.** "Substantively updated" is the post's existing update date: `updated_at`, falling back to
  `published_at`. It moves only when an editor ticks "Substantive update" when saving a published post, or when an
  approved SEO draft is published as substantive; autosaves (the `autosave` table) and ordinary saves (`saved_at`)
  never move it. A published cornerstone article whose date is `thresholds.cornerstoneStaleDays` (default 180, the
  owner's number; 0 = off) or more days old is:
  - a recommendation, category `cornerstone_stale` (rule `cornerstone_stale.days_since_update`; fingerprint includes
    the date, so after a refresh the next reminder is a new one). Its AI draft category is `freshness`. A pending,
    unreviewed reminder that a run no longer produces (the article was updated, unflagged, unpublished, or the setting
    changed) is deleted by that run, unless an SEO draft names it; reviewed ones keep their decision.
  - listed in the weekly and monthly briefings (`staleCornerstones`, `cornerstoneStaleDays` in the payload; computed
    at generation, not limited to the period): admin report page, email text, CSV, and the agent's PDF and narrative
    facts (seo-agent `reports_pdf.py`, `crews/report.py`). Briefings stored before this have no such list.
- **Not changed.** The v1 related-article candidates (`internalLinkRule`), the 18-month `freshness` audit finding and
  the ML priority model's category features (`seo_ml/priority.py`; a `cornerstone_stale` outcome has no category
  one-hot, like any category the model was not trained on).

## D-147 One click: featured image, article image, infographic; job types, stages, metrics and one trace per job (2026-12-04)

- **Why.** Owner brief "One-click AI image & infographic generation": exactly three generation types in the editor, each a
  CrewAI background job through LiteLLM's Gemini alias, a lightweight status with real stages, approval before anything
  changes, structured logs, `moks_media_*` metrics, one OpenTelemetry trace per job, a Grafana dashboard and alerts.
- **Editor.** Featured image: **✨ Generate featured image**, one click, no dialog: a job with D-146's prompt plus a topic
  line (category, up to three tags), 16:9. In the text: **✨ AI image** → *Article image* (one click, 3:2, the selection
  or the section at the cursor) or *Infographic* (the dialog opens and drafts at once; the author edits every word).
  `MediaJobCard` shows the stages, elapsed time and failure reason; Cancel, Try again, Regenerate, Dismiss; the image
  with its alt text and Use as cover / Insert image. Removed from the editor: the Generate image dialog, the video
  generation dialog, the separate ✨🖼 / 📊 / ✨🎬 buttons and D-143's 🧭 Plan images (its section analysis stays for the
  "this section already has an image" note). Video and every option stay in Media → Generate.
- **Placement.** The block at the cursor is remembered by its text and section (`anchorAt`); the approved image goes
  right after that block, found again nearest its old position, else at its section's end, else at the end.
- **Job types and stages** are derived, no migration: `featured_image_generation`, `article_image_generation`,
  `infographic_generation` (`video_generation` from Media → Generate); stages queued → preparing → generating →
  validating → storing → completed from the job's status and the flow's step. Every job view has `jobType` and `stage`.
  An infographic draft (a text job) no longer counts against the per-author image concurrency limit.
- **Logs.** One JSON line per lifecycle event with the job's fields (`jobLog`); approval is recorded through
  `POST /api/admin/media-gen/outputs/{id}/used` (audit `media.generate.used`). No prompt or article text in a log line.
- **Metrics.** D-143's `jithendar_media_*` became the brief's `moks_media_*` set (counters and histograms per pod, gauges
  from the database, plus `moks_media_oldest_active_job_seconds` for the long-running alert). Bounded labels only.
- **Traces.** The agent client sends `traceparent` on every call; the agent keeps a kickoff's traceparent in the run's
  `definition` and the run's root span continues it in its own pod. The web app also propagates context to
  `SEO_AGENT_URL` and `LITELLM_BASE_URL` (cluster services only).
- **Elsewhere.** Dashboard *MOKS-CMS – AI Media Generation* (mrjithendar/monitoring `jithendar-com-ai-media`); alerts
  group `moks-cms-media` (k8s-deployments): failure rate, queue backlog, worker pod failures, LiteLLM errors, long jobs.
- **Not done.** SVG export (next/og draws PNG only); a job-type column (derived instead); per-job worker health checks
  (the flow-run pod is a Kubernetes Job with the template's limits and deadline, D-114).

## D-146 The editor's Generate is one prompt box: the title and summary as written, one 16:9 image (2026-12-04)

- **Why.** Owner 2026-12-04: "not satisfied with images generated", "10 days back images were good", "I don't want a
  bunch of options", "remove the Use an infographic instead option". Checked in production: the November covers came
  from the same model (`gemini-3.1-flash-image`, 1K, the archived Gemini setting) with the pre-D-112 prompt (title,
  summary, "Clean, modern, professional style suitable for a blog header. No text, letters, logos or watermarks.") at
  16:9, 1376×768. Since 2026-12-01 (cms #248/#250) the prompt also held the `##` section headings and the Explainer look
  with labels: runs #59–#62 drew posters of the headings with misspelled words; the size was 1536x1024 → 3:2.
- **What.** The editors' Generate dialog (cover, inline, Plan images) has one prompt box and Generate, then alt text
  and Use as cover / Insert image. The request (`src/lib/media-gen/simple.ts`): prompt as written, purpose recorded, no
  preset, `enhance: false`, `review: false`, one image, the offered size nearest 16:9. The automatic cover of a handed-off
  calendar draft sends the same. Still a job of image_generation_flow through LiteLLM (pods, history, alt text from the
  image); D-112's options stay in Media → Generate.
- **Gemini sizes.** For an alias LiteLLM reports as a Gemini model, with no `media_controls.sizes`, the offered sizes
  are Gemini's 1K sizes that LiteLLM maps exactly (`1376x768` 16:9, `1024x1024`, `768x1376`, `1264x848`, `848x1264`),
  the rule LiteLLM itself uses (`is_gemini_image_model`). Other providers keep the generic three.
- **Removed.** *Make an infographic cover* / *Use an infographic instead* under Featured image. Infographics stay in the
  toolbar (📊) and in Plan images.

## D-143 Image plans from the text, drawn architecture diagrams, page jobs and "AI-generated" labels (2026-12-03)

- **Why.** Owner brief "MOKS-CMS – Complete image generation review & implementation". The review found LiteLLM already
  the only image gateway (D-110/D-112), jobs on the Visual crew with review and alt text from the image, the media
  library on R2 with usage tracking, and drawn infographics (D-141/D-142). Missing: content-aware suggestions of where
  images help, exact technical diagrams, jobs for static pages, a reader-facing distinction of AI images (news
  especially), and metrics for the generation queue.
- **Plan images = analysis in code, generation in the existing dialogs.** `src/lib/media-gen/plan.ts` reads the
  Markdown's top-level sections and suggests at most one visual per section, from structure the text has: system
  terms + an architecture heading (or many terms) → a drawn **architecture** diagram; numbered steps → process;
  a comparing heading → comparison; dates/versions → timeline; figures → key numbers; a long plain section → one AI
  illustration (News illustration for news). It skips short sections, sections with a visual or a table, a second
  drawing of the same layout, adjacent illustrations, and more than about one visual per 350 words (existing visuals
  count). A cover is suggested only when there is none: nothing replaces an image the author chose. No model is called
  for the plan: it is free, instant, testable and explains every skip; the prompt work stays the Visual crew's when a
  suggestion is generated. Chosen over a crew "planner" agent, which would cost a run per opening, change the crew
  (crewconfig drift) and still need these rules to stop it suggesting filler.
- **Placement.** A result goes at the end of its section, found by heading text and level (the n-th such heading),
  else by position, in the visual editor (top-level blocks) and in Markdown mode (`insertAtSectionEnd`). Nothing
  changes until the author accepts the image (alt text included) and saves.
- **Architecture diagrams are drawn, not generated** (D-141's renderer): layout `architecture`, items = stages, value =
  components (comma-separated, ≤ 4 boxes), detail = a note; arrows between stages (inline SVG). A drafted diagram keeps
  only components the article names (`checkNames`), like the labelled cover's `checked_labels`. Mermaid/SVG export
  was not added: Mermaid needs a browser to lay out, and the spec is already the editable source.
- **Pages.** `media_generation_job.page_slug` (no foreign key, so a renamed page keeps its history); the crew's article
  is the page's title, description and text. A job is for a post or a page, never both.
- **News.** Purpose `news` ("News illustration", Editorial look, guidance: never a photograph of a real event or
  person). The Photorealistic and Cinematic looks are refused for it.
- **Labels.** `media.ai_generated` (migration `0067`, backfilled from `image_generation` and the "AI-generated image (…)"
  description line both writers use) is set when a generation is kept or the news desk stores an AI cover. Readers see
  a small "AI-generated" label on such images inline (`ContentImage`) and on listing cards (`Article.coverAiLabel`);
  drawn infographics and uploads are never labelled. On by default (a reader's cue, not a watermark); Settings → AI &
  models → AI image labels (`MEDIA_AI_LABEL_OFF`) switches it off.
- **Metrics.** Per pod: `jithendar_media_backend_requests_total{endpoint,outcome}` and
  `…_request_duration_seconds{endpoint}` around every LiteLLM media call. From the database: active jobs, the last 24
  hours by status, failures by code, queue wait and run time (avg/max), restarts, extra attempts, LiteLLM's cost, and
  the AI-generated files and bytes kept. No prompt, key, user or job id in a label.
- **Already in place, unchanged.** Every generation is a background job run as its own flow-run pod (D-114) from the
  crews image, which is already on Ubuntu 26.04 (`seo-agent/Dockerfile`); CPU and memory come from the deployment's pod
  template, concurrency from `FLOW_MAX_CONCURRENT` and the media limits, with cancel, restart-on-silence, dedupe and
  attempts as before (D-112).
- **Not done, on purpose.** Generating several suggestions in one go: the owner's rule is one image at a time, and the
  per-author concurrency limit applies. Mermaid rendering and SVG export (above).

## D-128 Sticky (pinned) posts: pinned order, expiry without a job, listings only (owner plan, gap 18 part 1)

- **What.** A post has `pinned_at` (when it was pinned; null = not pinned) and an optional `pinned_until` (migration
  `0062_sticky_posts.sql`). The post editor's Status & publishing panel has **Pin to the top** and **Pinned until**;
  they save through `updatePost`/`createPost` like every field (permission, version check, revision, audit). The API
  writes `pinned`/`pinnedUntil` and reads `pinnedAt`/`pinnedUntil`.
- **Pinned order = most recently pinned first** (`pinned_at` descending, then newest published, then slug). Chosen
  over an explicit order column: no extra UI, and pinning a post puts it on top, which is what pinning usually means.
  A pin in force keeps its time on later saves, so editing a pinned post never moves it; a new pin, or a renewed one
  (after it ended), takes the time of that save.
- **Only admins pin, unpin or change the end** (WordPress likewise needs `edit_others_posts` for sticky): pinned posts
  lead the homepage and listings with everyone's posts. Authors see the pin read-only; their saves send it back
  unchanged and pass; a changed pin from an author is refused (403). Saves that do not send the fields (bulk actions,
  AI drafts, MDX pushes) keep the pin. A duplicate is not pinned.
- **Expiry needs no job.** A pin counts only while `pinned_until` is empty or later than now, compared as UTC instants
  when a listing renders (`pinActive`). The ISR page refresh (300 s) and Cloudflare's copy bound how long an ended pin
  can still show. A new end must be in the future; a stored end that has passed never blocks a save.
- **Listings only, in the data layer.** `pinnedFirst()` (`src/lib/content/pins.ts`) is applied by the listing queries
  (`src/lib/pages/listings.ts`: collection and category listings, `homeListing()` for the homepage's Latest and
  Projects sections, capped per list). It returns a reordering of the same list, so pagination on it shows each post
  exactly once and page boundaries are fixed: pinned posts take the first slots of page 1 and leave the date-ordered
  remainder. `getPublishedContent()` stays newest first, so feeds, sitemaps, the news sitemap, `llms.txt`, search,
  related reading, tag and author pages keep date order. The category "Start here" row is computed from date order.
- **Settings (Appearance → Blog & articles → Pinned posts).** `blog.listing.maxPinned`: empty (null) = every pinned
  post first, the owner's rule for numbers; pinned posts past it stay in their date position; 0 lists everything by
  date without unpinning. `blog.listing.showPinnedLabel`: a "Pinned" label on the cards moved to the top, off by
  default.
- **Cache.** A pin change on a live post queues the usual Cloudflare purge of the post's listings (home, collection,
  category, tag and author pages, every page number) but no IndexNow ping and no moks-rag sync: nothing readers or
  search engines index changed.
- **Not done.** MDX files cannot pin (not frontmatter). No "Pinned" filter in Admin → Posts; the list marks pinned posts
  under their status.

## D-130 FAQ block as a body shortcode, custom JSON-LD per post, both checked on the served page (owner plan P10, 2026-12-03)

- **What the plan asked.** An FAQ block in the editor (question and answer pairs) that renders as a visible,
  accessible section and emits FAQPage JSON-LD mirroring what the page shows; an optional per-post custom JSON-LD
  field in the SEO panel (valid JSON, allow-listed schema.org types, size-capped, serialised with `serializeJsonLd`,
  never able to override the article's own node); both in the post's insights (Structured data), the technical audit
  and the post-publish live check.
- **FAQ stored in the body, not in a post field.** A `:::faq{title="…"}` shortcode whose headings are the questions and
  whose blocks under each heading are its answer. `faqParts()` (`src/lib/mdx/faq.ts`) is the only rule for what is a
  question; `remarkShortcodes` renders those parts (a `<section>` with the title as H2 and each question as an H3 over
  its answer) and hands the same parts, after nested shortcodes are rendered, to `compileMdx`, which turns them into
  FAQPage (`src/lib/mdx/faq-markup.ts`, `faqPageLd()` in `src/lib/seo/jsonld.ts`). The page and the markup therefore
  come from one parse of one body, so they cannot disagree; a separate field would have needed its own rendering and
  could drift from the text around it. Answers are HTML limited to the tags Google shows (others unwrapped, site links
  made absolute). A question without an answer is shown but not marked up. On a members-only post the markup comes
  from the public preview the page renders, so a gated FAQ is not marked up. Pages (Admin → Pages) get FAQPage too.
- **Editor round trip is exact.** Like every shortcode, the block is a protected block in the visual editor: kept byte
  for byte (`tests/faq-custom-jsonld.test.tsx` checks parse → serialize and `fidelity()`). Its card opens a form
  (title, introduction, question/answer pairs) that writes the block's Markdown (`buildFaqSource`), with **Edit
  source** for anything the form cannot show. An answer with a nested container shortcode gets a longer outer fence.
- **Real headings, not `<details>`.** Questions are always visible headings: screen readers list and jump between
  them, they get ids and appear in the table of contents, and nothing marked up is hidden.
- **Custom JSON-LD.** `post.custom_json_ld` (migration 0056, nullable text) and the `customJsonLd` frontmatter /
  API field, checked by `src/lib/seo/custom-jsonld.ts`: valid JSON; one object, a list or a `@graph`; every top-level
  node's `@type` from HowTo, SoftwareSourceCode, SoftwareApplication, WebApplication, Course, LearningResource, Event,
  Dataset, VideoObject, Review, ClaimReview, Product, Book, ItemList, DefinedTermSet, Quiz (nested nodes may be any
  type, e.g. a Review's Person author); the page's own kinds (Article and its subtypes, CreativeWork, WebPage and
  subtypes such as FAQPage, WebSite, Organization, Person, BreadcrumbList) refused by name; no `@id` at any depth
  (relative ones resolved against the page) equal to the page URL, `#article`, `#faq`, the canonical URL, the
  site's `/#organization` and `/#website` or the author's `#person`; `@context` only at the top and only schema.org;
  only the keywords `@type`, `@id`, `@value`, `@language`, `@list` (no `@reverse`, `@included`, `@nest` or nested
  `@graph`, which could attach properties to the page's nodes). Caps: **16 KiB** (UTF-8) and 12 levels, technical
  limits that keep the page small (a long HowTo is a few KiB); not owner numbers. The article node now carries
  `@id` `<page>#article` so the rule has something to protect.
- **Where it is checked.** In the editor as you type; on save (`validate()` in `src/lib/posts.ts`: a "to fix" note on a
  draft, refused for publishing and in the strict API); when the page is rendered (an invalid value, e.g. under a later
  rule, adds nothing and the post stays on the site; the content schema accepts any string for that reason). Emitted
  as its own `<script type="application/ld+json" data-jsonld="custom">` through `serializeJsonLd`, after the page's
  own block, so the checks can tell it apart.
- **Checks.** `src/lib/seo/structured-data-checks.ts` reads a served page: FAQPage needs Questions with a name and an
  Answer with text, each question shown on the page and its answer's text after it in order (screen-reader-only notes
  the page adds, like "opens in a new tab", are ignored), one FAQPage per page; custom blocks follow the save rules.
  The technical audit reports `faq_schema` and `custom_schema` per crawled page; the post-publish live check adds
  `structured_data`, which also expects FAQPage to have as many questions as the post's visible FAQ blocks and the
  post's valid custom JSON-LD to be present (a stale page fails). The insights page lists FAQPage (questions marked
  up, unanswered ones, ones behind the members-only cut) and custom JSON-LD (types and size, or why it is left out).
- **Not claimed.** Since August 2023 Google shows FAQ rich results only for a few authoritative government and health
  sites; FAQPage stays valid structured data for other search engines and AI answers. Nothing here promises a rich
  result. Custom JSON-LD must describe what the post shows (Google's structured data guidelines); the rules stop it
  from overriding the site's nodes, not from describing something untrue.

## D-132 AI alt text for the media library: suggested by a vision model, saved only when a person accepts (plan P12, 2026-12-03)

- **First check.** Nothing in the media library (`src/app/admin/media/*`, `src/lib/media.ts`) wrote alt text with a
  model. Model-written alt text existed only for images the Visual crew generates (`seo-agent/app/flows/media.py`,
  written from the finished image) and for the news desk's covers (`seo-agent/app/news/desk.py`). An image uploaded to
  the library, or one with its alt text missing, had no AI help.
- **What.** Attachment details → Suggest alt text (staff), and for every public image missing alt text a bulk run
  (admins: it is many paid calls). A suggestion is stored as pending in `media_alt_suggestion` and shown for review;
  Accept writes it, as edited, through `updateMediaDetails` (title, caption, description and tags kept) and the audit
  log; Reject leaves the image alone. A bulk run (`media_alt_run`) never writes to images: its suggestions wait in
  Media → Alt text suggestions. Private images are not in bulk runs (one by one only).
- **Which model, and vision support.** The model is a LiteLLM alias like every other model call (no model is created or
  seeded): the runtime setting `MEDIA_ALT_TEXT_MODEL` (Settings → AI & models → AI alt text), empty meaning
  `LITELLM_MODEL`. Whether it reads images is what LiteLLM's `GET /model/info` says for that alias with this site's key
  (`supports_vision: true`), read with the same function image generation uses (`media-gen/litellm.ts aliasInfo`).
  Anything else (false, missing, not a chat model, alias not listed, LiteLLM unreachable) refuses with a message and
  sends nothing; vision is never inferred from a model name. An empty setting is not "off" because the model info is a
  reliable answer: a default alias that reads images works without configuration, one that does not says so.
- **Which client and budget.** A suggestion is a chat completion with an image, so it goes through the web app's one LLM
  client (`lib/llm/client.ts`, D-110) on `LITELLM_API_KEY`, not the media key: it is an LLM call and counts against the
  LLM budget. Before calling, the key's and team's budget is read from `/key/info` (`llmUsage`); used up = refused with
  the amounts. LiteLLM's own `budget_exceeded` refusal is reported the same way and stops a bulk run. Each call writes a
  `seo_llm_usage` row (purpose `media_alt_text`), a log line and the `seo_llm` metric; suggestions and runs keep cost.
- **Rules.** Only the image is sent (a 1024 px JPEG), never its file name, title or caption, which could carry a name.
  The answer is JSON `{alt, people_visible}`; post-processing removes labels, quotes and a leading "Image of" /
  "Picture of" / "Photo of" (kinds such as screenshot or diagram stay), capitalises, and cuts at 125 characters at a
  word. Names are forbidden in the prompt and flagged heuristically (a title such as "Dr.", or two capitalised words
  when people are visible); the reviewer is the guard, as a heuristic cannot be.
- **Technical constants** (not owner limits): 10 images per job batch, so other queued jobs run between batches; a run
  with no progress for 30 minutes is marked failed; a run stops after 3 images in a row without an answer; the Suggest
  button allows 30 suggestions per person per 10 minutes (an abuse guard); the copy sent is at most 1024 px.

## D-134 Live SEO and readability analysis in the editor: one rule set, warn-only (owner plan P14, 2026-12-03)

- **What the plan asked.** A live SEO and readability panel in the post editor that reuses the post-publish audit's
  rules (one source of truth), an optional focus keyphrase stored on the post (title, SEO title, meta description, slug,
  first paragraph, a subheading; no keyword density), readability on the prose only, the other on-page checks, a
  pre-publish checklist in the publish dialog that warns and never blocks, and debounced analysis.
- **One rule set, two scopes.** The audit's checks moved from one function in `audit-article.ts` into pure rule
  functions in `src/lib/seo-intel/article-rules.ts` (no server-only imports). `audit-article.ts` stays the server entry
  (score, `node:crypto` content hash) and re-exports everything it exported before, so its callers did not change. Each
  rule has a scope: `audit` rules run after publishing and in the editor; the new `editor` rules (focus keyphrase,
  external links, sentence and paragraph length, subheading spacing, passive voice, reading ease) run only in the editor.
  **The server audit does not run them**: they would shift every stored audit score and the recommendations ranked by
  it, and the readability measures are English heuristics, not ranking signals. `tests/live-seo-analysis.test.ts`
  compares the refactored audit with a frozen copy of the old code on every fixture article and edge cases that trip
  each audit rule: identical output.
- **Readability.** The body is parsed with the site's remark setup (GFM, directives); code, inline code, HTML, MDX,
  directives, tables and images are left out. Flesch reading ease with the seo-agent's syllable rule; passive voice is a
  be/get + past participle heuristic (limits in `docs/seo/LIVE_ANALYSIS.md`). Thresholds: reading ease below 25 (the
  news desk's default minimum), more than 25% of sentences over 20 words, paragraphs over 150 words, more than 300 words
  without a subheading, more than 10% passive sentences. Constants in code, not settings: they are conventions for
  advice, not limits the owner sets.
- **Focus keyphrase.** `post.focus_keyphrase` (migration 0057, nullable text, at most 100 characters: a technical bound).
  Saved through the normal save path (`updatePost`/`createPost`: version check, revision, autosave), kept when a save
  omits it, not frontmatter, not a visible change (no cache purge or IndexNow), in the API as `focusKeyphrase`.
  Matching is case- and accent-insensitive, whole-word, hyphen- and slug-tolerant, with no stemming and no density.
- **Warn-only publish dialog.** Publish and Schedule now open a dialog listing the checks that need attention (it also
  replaces the browser confirm that asked before scheduling). *Publish anyway* always proceeds; the server's existing
  validation is unchanged and remains the only thing that refuses a publish. Update on a published post is unchanged.
- **Performance.** The analysis re-runs 500 ms after typing stops, in a browser idle callback, never on the keystroke;
  the module and its Markdown parser load on first use in their own chunk. About 15–25 ms for a 22 kB article. No web
  worker: not needed at that cost.
- **Not done.** The page editor has no panel (the plan names the post editor). The server audit could show the editor
  rules later as unscored notes if wanted.

## D-138 Portable content export and import: derived fields, drafts only, pages to the trash (owner plan P18, 2026-12-03)

- **Why.** Backups (D-108) restore this site; nothing moved content elsewhere or let someone read it with ordinary
  tools. Tools → Export & import writes a zip with one Markdown file per post and page (every field in YAML front
  matter, the body below it byte for byte) or a JSON variant, plus categories, tags, authors, redirects and a media
  manifest with URLs, under a versioned `manifest.json` (`moks-cms-content-export`, version 1). docs/CONTENT_EXPORT.md
  is the format; the same site, or another moks-cms site, imports it.
- **Fields derived from the tables.** A post's and a page's front matter are every column of `post` / `page`
  (drizzle `getTableColumns`), less an explicit list with reasons (`body`, `authorId` → the public `author` slug,
  `deletedAt`) and less any column whose name says it holds a secret or names a person of this site (`…password…`,
  `…hash…`, `…token…`, `…email…`, `…By`, `…ById`). So a new column (cornerstone, pinned…) is exported without a code
  change, a password-protected post's hash or `redirect.createdBy` (an admin's address) never is, and
  tests/content-export.test.ts fails when a column is neither exported nor excluded. Authors are their public profile;
  `user`, `account`, `session`, keys and settings are never read.
- **Without media files the zip is streamed** into the response and stored nowhere. **With media files** it is a
  background job on the existing queue (kind `content_export`, its own 15 s loop like backups, one at a time), writing
  to the media bucket under `jithendar/www/tmp/exports/<random>/` with the backup code's multipart sink, with progress
  and Stop. Download is a presigned link valid **15 minutes** from each (audited) click; the archive is deleted after
  **24 hours** (the tmp/ lifecycle rule is the backstop). Both are technical expiries, not settings. Without media
  storage the option is disabled with the reason.
- **A table of its own** (`content_export`, migration 0065), not `backup_run`: that table's checks (operation, status),
  its single-operation queue (an export would block backups and the reverse) and the Backups page all assume backups,
  verifications and restores. It is excluded from backups; who asked is unlinked on erasure (privacy inventory).
- **Import creates drafts only.** Every post is a new draft through `createPost` (same validation, revision, audit),
  with no publication date (as the push API and bundled posts do); an existing post is never changed: a taken slug gets
  `-imported`, `-imported-2`… and the report says so. `createPost` gained `authorId` for an admin, so a byline whose
  slug matches an author here keeps that author; any other is the importing admin's. **No account is created.**
- **Pages go to the trash.** A page has no draft state, so a new page would be live at once; an imported page is
  created in Pages → Trash, and restoring it is what publishes it.
- **Categories are created only from the export's categories.json** (an icon or tone this site lacks becomes the
  default); a category with no definition is reported, never invented, because its intro is public text. Tags come with
  the posts. **Redirects and media files are not imported**: a redirect changes live addresses (A6), media are
  uploaded by hand from the manifest's URLs; the report says so.
- **Limits are technical guards, not owner numbers**: the upload is the existing server-action body limit (11 MB), a
  post or page file at most 1 MiB (the push API's), 64 MiB of text per archive (zip bombs).

## D-139 Personal-data export and erasure: one inventory, comments anonymised, tax records kept (owner plan P19, 2026-12-03)

- **Why.** People could delete their Python practice data and download it, but not their account or the rest of what
  the site keeps about them, and an admin had no way to answer "send me / delete my data" without the database.
- **One inventory.** `src/lib/privacy/inventory.ts` lists every table of the whole database (the SEO agent's too) that
  ties rows to a person by account id or email address, with what the export holds and whether an erasure erases,
  anonymises or keeps them. `tests/privacy-inventory.test.ts` reads the migrated catalogue: a new `user_id`, `email`,
  `…_email`, `…_by_id` column or foreign key to `user` fails until it is classified; foreign keys must agree with the
  treatment; docs/PRIVACY.md must list each table. Erasing a person with a row in every table is tested end to end.
- **Comments are anonymised, not deleted** (owner): `comment.user_id` becomes nullable (migration 0052, catalogue-only)
  and the erasure clears it; readers see "Former member". The foreign key stays ON DELETE CASCADE, so Admin → Users →
  Delete keeps its behaviour; the guide points people's requests to Privacy requests instead.
- **Invoices and payments are kept** (tax law) with the name and email they were issued under, and listed to the person
  on the confirmation page and in the email afterwards. Bookings keep their slot, without attendee details. The audit
  log keeps its entries with the email, name and account id replaced ("erased user"); IP addresses stay until
  AUDIT_LOG_RETENTION_DAYS. Staff attribution columns on site records (`created_by`, `decided_by`, `actor`…) get the
  same replacement, found from the catalogue at run time.
- **Re-authentication = a fresh session.** The site signs in with a password, Google or GitHub (no magic links), so the
  one mechanism that covers all three is Better Auth's fresh-session rule already used for connecting sign-in methods:
  a sign-in within the last hour (`FRESH_SESSION_SECONDS`), for the person's request and for an admin's erasure.
- **The confirmation is a signed, expiring, single-use link** (HMAC-SHA256 over request, account and expiry, key derived
  from BETTER_AUTH_SECRET; 24 hours, a security window chosen like a password reset's). It opens a page that shows what
  will happen; only its button deletes, because mail scanners open links. Without working email the account page says
  so and offers no button (rule 8); an admin can still erase.
- **Admin erasure** types the address again, refuses the admin's own account, the only admin and accounts that own
  posts (the existing `deleteUser` rule), and works for an address without an account.
- **Records, not data.** `privacy_request` holds what was asked, by whom, when and counts; exports go straight to the
  browser. The address is cleared when its erasure completes; a keyed hash stays to recognise it later. Backups treat
  the table like the audit log (append). A restore of an older backup brings an erased account back: the admin page
  flags it for a second erasure (re-erasing automatically during a restore was left out: the restore is generic).

## D-140 X topic spikes: daily post counts from X API, calendar ideas only (2026-12-03)

- **What.** An optional daily job (`x_topic_counts`, `src/lib/seo-intel/x-topics.ts`) queries X API v2
  `GET /2/tweets/counts/recent` (`granularity=day`) for each topic configured in **Settings → Search & SEO → Data
  sources → X topic spikes**, compares the latest complete UTC day against the median of the preceding complete days,
  stores the counts in `seo_x_topic_counts` (migration `0053_seo_x_topic_counts.sql`), and adds an unscheduled editorial
  calendar idea (`source: "x"`) when a topic meets the configured spike ratio and minimum post count.
- **Counts only, never post text.** No posts, authors or user records are read or stored, keeping the feature outside
  the personal-data inventory and preventing unverified social text from entering prompts.
- **Token and budget controls.** `X_BEARER_TOKEN` is stored sealed via **Settings → Integrations → X API** (or the
  deployment environment). Off by default, with every numeric threshold starting empty (`hourUtc`, `spikeRatio`,
  `minPosts`, `monthlyRequestCap`) so nothing is scheduled or sent until configured. `monthlyRequestCap` hard-stops a
  run before crossing the UTC calendar month's request limit. Guide: [X_TOPICS.md](X_TOPICS.md).

## D-141 Infographics are drawn by the site from structured text, never by an image model (2026-12-03)

- **What.** Posts and pages can get infographics, inline (editor: 📊 in the toolbar, or Insert → *Infographic*) or as
  the cover (*Make an infographic cover*). Five layouts (key numbers, process, comparison, timeline, checklist), three
  shapes (16:9, 4:5, 1:1), light or dark. Code: `src/lib/infographics/` (spec, render, draft, service),
  `src/components/admin/GenerateInfographicDialog.tsx`, `/api/admin/media-gen/infographics{,/draft,/preview}`.
- **Why not the image model.** A technology research publication's infographic is its numbers and names. Diffusion
  models misspell labels and invent figures (the reviewer's "labels" checks in the Visual crew exist because of it), so
  the text is never theirs: the web app draws the spec with next/og (Satori + Resvg), the renderer the social cards
  already use. No new dependency, no network call, deterministic output.
- **AI drafts, the author decides.** "Draft from the text" is one LiteLLM text call (`media_infographic`, logged in
  `seo_llm_usage`, counted against the site key's budget, 20 per author per 10 minutes). The model only selects and
  condenses; every figure in an item must appear in the article (`checkFigures`, thousands separators ignored, a number
  inside a longer one not counted) or the item is dropped and the author is told. The author edits every word and
  previews before anything is stored. Without LiteLLM the author starts blank: the feature then needs storage only.
- **Accessibility.** The alt text is written from the items (`altFor`, ≤300 characters); the whole content is kept as a
  text equivalent in the media item's description, which also says it was drawn by the site, not AI-drawn.
- **Limits.** Only the default font (Geist Regular, bundled with next/og); hierarchy is size and colour, not weight.
  Non-Latin characters or emoji in the text make next/og fetch a font at render time; without egress they render blank.

## D-142 "Draft from the text" runs on the Visual crew; the site still draws the infographic (2026-12-03)

- **Why.** 2026-12-03 the owner's draft for the Contabo k3s article failed with a bare "Request failed (502)": the web
  app's single call (Sonnet through LiteLLM) used exactly its 1,200 output tokens, the JSON was cut off, nothing parsed,
  and the route answered 502 (`seo_llm_usage` row: 3,361 in, 1,200 out, outcome `invalid`). The owner asked for the
  draft to use the crew image generator instead, so it is a run like every generated image, in the CrewAI console.
- **What.** With the SEO agent, a draft is a `media_generation_job` of kind `infographic` (migration
  `0066_media_job_infographic.sql`), run by **image_generation_flow** (prepare → draft → store). The Visual crew's new
  **Infographic writing agent** (task `infographic`, 4,000 output tokens) drafts the words from the article's current
  text (saved or not, sent with the job) around the focus. The layouts, item fields and length limits come from the
  web app with the job (`INFOGRAPHIC_RULES`), so the crew writes for what the site can draw. On completion the web app
  applies the same check as before (`checkDraft`: normalise, keep the chosen layout, drop items whose figures the
  article does not contain) and keeps the draft on the job (`brief`); the dialog follows the job and shows it.
- **Still never an image model.** The crew drafts words only: an infographic job is refused by the generate callback,
  and the site draws the picture (D-141). Nothing reaches the media library until the author saves.
- **Without the agent** the web app's own call drafts it (D-141), now with 4,000 output tokens; a draft with no usable
  words answers 422 with its message (and says when the answer was cut off), not a 502.
- **Where it shows.** AI & SEO → Runs (Image generation flow), the job's progress in the dialog (with Cancel). Drafts
  are not in Media → Generate's history (they are the editor's, and drawn nowhere). Switching the Image generation flow
  off fails the draft and says so; Start blank always works. The crew's model is the Visual crew's (the agent's
  default alias unless the console sets one for the Infographic writing agent); its usage is the agent's.

## D-128 Sticky (pinned) posts: pinned order, expiry without a job, listings only (owner plan, gap 18 part 1)

- **What.** A post has `pinned_at` (when it was pinned; null = not pinned) and an optional `pinned_until` (migration
  `0062_sticky_posts.sql`). The post editor's Status & publishing panel has **Pin to the top** and **Pinned until**;
  they save through `updatePost`/`createPost` like every field (permission, version check, revision, audit). The API
  writes `pinned`/`pinnedUntil` and reads `pinnedAt`/`pinnedUntil`.
- **Pinned order = most recently pinned first** (`pinned_at` descending, then newest published, then slug). Chosen
  over an explicit order column: no extra UI, and pinning a post puts it on top, which is what pinning usually means.
  A pin in force keeps its time on later saves, so editing a pinned post never moves it; a new pin, or a renewed one
  (after it ended), takes the time of that save.
- **Only admins pin, unpin or change the end** (WordPress likewise needs `edit_others_posts` for sticky): pinned posts
  lead the homepage and listings with everyone's posts. Authors see the pin read-only; their saves send it back
  unchanged and pass; a changed pin from an author is refused (403). Saves that do not send the fields (bulk actions,
  AI drafts, MDX pushes) keep the pin. A duplicate is not pinned.
- **Expiry needs no job.** A pin counts only while `pinned_until` is empty or later than now, compared as UTC instants
  when a listing renders (`pinActive`). The ISR page refresh (300 s) and Cloudflare's copy bound how long an ended pin
  can still show. A new end must be in the future; a stored end that has passed never blocks a save.
- **Listings only, in the data layer.** `pinnedFirst()` (`src/lib/content/pins.ts`) is applied by the listing queries
  (`src/lib/pages/listings.ts`: collection and category listings, `homeListing()` for the homepage's Latest and
  Projects sections, capped per list). It returns a reordering of the same list, so pagination on it shows each post
  exactly once and page boundaries are fixed: pinned posts take the first slots of page 1 and leave the date-ordered
  remainder. `getPublishedContent()` stays newest first, so feeds, sitemaps, the news sitemap, `llms.txt`, search,
  related reading, tag and author pages keep date order. The category "Start here" row is computed from date order.
- **Settings (Appearance → Blog & articles → Pinned posts).** `blog.listing.maxPinned`: empty (null) = every pinned
  post first, the owner's rule for numbers; pinned posts past it stay in their date position; 0 lists everything by
  date without unpinning. `blog.listing.showPinnedLabel`: a "Pinned" label on the cards moved to the top, off by
  default.
- **Cache.** A pin change on a live post queues the usual Cloudflare purge of the post's listings (home, collection,
  category, tag and author pages, every page number) but no IndexNow ping and no moks-rag sync: nothing readers or
  search engines index changed.
- **Not done.** MDX files cannot pin (not frontmatter). No "Pinned" filter in Admin → Posts; the list marks pinned posts
  under their status.

## D-131 AI-suggested SEO title and meta description in the post and page editors (owner plan P11, 2026-12-03)

- **First check.** The editors had no way to generate either field. The post editor (`PostEditor.tsx`), the page
  editor, the editor chrome (`EditorChrome.tsx`) and their server actions only take what the author types. The nearest
  thing is the post's Search insights page (`/admin/posts/<id>/insights`, admins only): "Generate proposals"
  (`seo-intel/optimize.ts`) can add up to three LLM search titles and one meta description as stored proposals that an
  admin accepts into the editor working copy, when the SEO enrichment model is switched on. Pages have nothing. So
  this was built; the insights page is unchanged.
- **In the editor, stored nowhere.** ✨ Suggest title / ✨ Suggest description sit under the two fields (sidebar →
  Search appearance) of both editors. The options come back to the browser and are never stored; **Use** sets the
  field as typing would (the editor's usual working-copy autosave follows), and the post or page changes only on Save
  draft / Update / Publish. No proposal table, no migration.
- **The editor's text, not the saved row.** The model gets the title, summary, headings and body as they are in the
  editor (unsaved edits included; body cut at 12,000 characters at a line), the field's current text so it offers
  something different, and, when the post or page is saved, its top Search Console queries of the last 28 days
  (`topQueriesFor` from `seo-intel/drafts.ts`, the drafts' own reader, personal-looking queries dropped by
  `safeQueries`). No data → no queries block. Text and queries go in `<data>` blocks with secrets redacted
  (`dataBlock`).
- **The SEO agent's style guide.** The system prompt is the suggestion rules plus `STYLE_GUIDE`
  (`seo-intel/style-guide.ts`, generated by `scripts/seo-style-guide.ts` into docs/seo/STYLE_GUIDE.md), the text the
  web app hands the agent as each brief's `styleGuide` and the agent stores as `style_guide:site`. It is imported, not
  copied; its "≤ 60 characters" title and "≤ 155" description targets are the model's guidance, the editor's limits
  are the hard check.
- **Checks on the server.** The model returns `{"options": [string]}` (structured output, typed items) with five
  candidates; up to three are shown after `screenOptions` (`seo/meta-suggest-rules.ts`): cleaned of quotes and
  labels, within the editor's limits (`seo/field-limits.ts`: title 10–110, the content schema's minimum; description
  50–160), no repeat of another option or of the current text, and no number or year the article (title, summary,
  whole body) does not contain, by the infographics' figure rule (`figuresMissing` in `infographics/spec.ts`, D-141).
  Out-of-limit options are dropped, not cut. When nothing passes, `modelJson` asks once more with the reasons.
- **Through the gateway, like alt text.** One call per click through `modelJson` (`seo-intel/model-calls.ts`) on the
  site's key and LiteLLM's fast alias (`LITELLM_MODEL_FAST`, as the SEO enrichment's title proposals use; no new
  setting): a `seo_llm_usage` row (purpose `seo_meta_suggest`, prompt version `seo-meta-suggest-1`), a log line
  without the text, and the `seo_llm` metric. As in D-132, the key's and team's budget is read from `/key/info` before
  the call and a LiteLLM `budget_exceeded` is treated the same; the refused call gets a usage row too.
- **Off with a reason.** On editor load one server action reports whether a model is configured and the budget has
  room (`/key/info` read at most once a minute per server process); the buttons are disabled with that sentence next
  to them. A call that finds the budget spent disables them the same way.
- **Who.** Whoever may edit it: `editorActor` (admins and authors, not demo or expired sessions), then `getPostRow`
  (authors: their own posts) or any page (as `savePage` allows). 30 suggestions per person per 10 minutes: an abuse
  window like the alt text button's, not a budget.

## D-144 Flow-run pods ask for lab runs with a token derived from the callback token (2026-12-04)

- **What broke.** new_article_flow's lab verification (#272) never ran in production. A flow-run pod (D-114) has no
  `SEO_AGENT_TOKEN`, by design (its Job template: "a run serves nothing"), so `POST /internal/lab/run` answered 401
  (new_article_flow #17, 2026-12-03, both commands). Behind that, the endpoint refused every body with 422: its
  `LabRunBody` model was defined inside `create_app`, and with `from __future__ import annotations` FastAPI read it as a
  missing query parameter. The 401s were added to the draft as one fact-check flag per command, with HTTP error text.
- **Decision.** The run pod sends `lab_run_token(callback_token)` (`app/execution/lab.py`: HMAC-SHA256 of a fixed
  context, keyed with `SEO_AGENT_CALLBACK_TOKEN`, which the run pods and the seo-agent already hold). Only
  `/internal/lab/run` accepts it, besides the agent token. No new Secret, setting or manifest change; it rotates with the
  callback token. Not chosen: mounting `SEO_AGENT_TOKEN` in run pods (it opens every agent endpoint), and a separate
  Secret (one more value to create and rotate through the deploy workflows).
- **Trade-off.** Whoever holds the callback token (the web app and the run pods) can ask the seo-agent for a lab run.
  The lab's own limits still apply: sandbox pods without a ServiceAccount token or egress, read-only `kubectl` verbs.
- **Errors.** A 422 (the lab will not run that command) is a warning on that command. Any other error, or no answer,
  stops the step: one note "The lab did not run (…); N commands in this draft not checked" and a run-log warning, instead
  of a flag per command. A command that ran and failed is still an error flag with its output.

## D-145 Extra documentation sites add to the built-in list, and the web app's fetcher allows them too (2026-12-04)

- **What happened.** new_article_flow #17 ("Serving models with vLLM", 2026-12-03) wrote its article without one vLLM
  source: docs.vllm.ai is not on the documentation allowlist. Nothing warned, because the warning came only when no page
  at all was fetched, and three Kubernetes pages were. The fix through Settings did not work either (settings review F2):
  Agent limits → "Documentation sites agents may read" **replaced** the 45 built-in hosts, and the web app's fetcher,
  which every fetch goes through, never read it. A saved host passed the agent's check and was refused by the web.
- **Decision.** `SEO_AGENT_DOCS_ALLOWLIST` (env, and the Settings field, now "Extra documentation sites agents may
  read") **adds** hosts. In the agent it is `docs_extra_hosts`; `docs_allowlist` becomes a property (built-in + extra),
  so a live change applies at once. The web app's fetcher (`src/lib/seo-agent/docs-hosts.ts`) allows the built-in list,
  its own env value and the hosts saved in the agent, asked through `GET /admin-settings` at most every 30 seconds.
  When the agent cannot be asked, the last answer is kept (D6: kept by the agent, read by the web). The news fetcher
  uses the same list.
- **What the reviewer sees.** Every site the crew was refused becomes a warning on the draft ("Documentation not read:
  docs.vllm.ai … add it under Settings → Agent limits → Extra documentation sites agents may read, then regenerate"),
  at most five plus one summary flag, and a run-log warning, even when other pages were fetched. Only allowlist
  refusals count, including a redirect the web refuses; an `http://` URL is the agent's own mistake and is not listed.
- **Also.** A timeout, 429 or 5xx is no longer kept for the run. Run #17's agent retried a timed-out Kubernetes page and
  got the cached failure back, which it read as a refusal.
- **Not done.** A check before the crew starts: no calendar item has `sources` (0 of 17), so there is nothing to check
  the hosts of. A deployment can no longer shrink the built-in list (nobody set the variable: not on the web pod, not
  on the agent, no saved value).

## D-148 Editorial automation: a publishing policy the admin chooses, an emergency pause, pipeline states and limits (2026-12-04)

- **Why.** The owner's brief "AI-powered editorial calendar and automated news publishing" (2026-12-04) asks for an
  end-to-end pipeline that may publish on its own, but only under a policy the administrator explicitly chooses. Since
  #273 (2026-12-03) every dated calendar item already scheduled itself as soon as its draft landed
  (`handoff.ts` → `autoScheduleReadyItem`), before its cover existed, with no policy, no pause, no limits and no
  decision recorded. It contradicted D-94 and AGENTS.md rule 10.
- **Decision.**
  - **Publishing policy** (`setting` key `editorial_automation`, Settings → Editorial calendar → Publishing and
    scheduling):
    - `auto`: the AI publishes, which is the admin's explicit choice;
    - `approval`: a slot is proposed and a person presses Schedule;
    - `drafts`: a validated draft and nothing more;
    - null, never chosen: nothing is scheduled automatically.
    AGENTS.md rule 10 is amended accordingly.
  - **Emergency pause.** Stops automatic scheduling, and the publish tick skips automation-scheduled posts. After Resume
    they are checked again and go out. Posts a person scheduled keep their time.
  - **Pipeline states.** Each item has `seo_editorial_calendar.pipeline_state` (topic_selected … published, plus
    research_failed, generation_failed, image_generation_failed, validation_failed, publish_failed and cancelled) with a
    note. Every change goes to `seo_calendar_events` with its actor (migration 0068).
  - **Who moves items.** The handoff only writes the draft and starts the cover; it moves the item to `article_drafted`.
    The worker's editorial tick (`lib/editorial/pipeline.ts`, database work only) then:
    - waits for the item's image jobs;
    - validates it with the publishing checks (`posts.ts publishIssues`), no fact-check errors and a cover;
    - applies the policy.
  - **Under `auto`:**
    - an item with a planned date (or time-sensitive news) gets the earliest slot the admin's limits allow;
    - the limits are per day, per week, minimum gap and publishing times, all empty by default (empty = no limit), in
      the site's time zone (site.json `timeZone`; the calendar's IST constants now follow it);
    - news that finds no room moves the earliest evergreen item the automation scheduled to its next free slot;
    - undated evergreen items wait for a date.
  - **Who controls a schedule.** `schedule_origin` records it: a person's Schedule or Unschedule makes the item theirs,
    and the automation never schedules it again.
  - **Publishing.** `publishDuePosts` isolates each post. An automation-scheduled post passes a gate first: paused,
    backoff, and the same checks again, so a post that no longer passes goes back to draft with `validation_failed`.
    A publishing error is retried with backoff (1, 2, 4, 8 minutes); after 5 attempts the post returns to draft with
    `publish_failed`. The item follows the moment its post is published.
  - **Preparation lead.** Optional, empty by default. When set, a dated item starts writing that many hours before its
    time; news is always written at once.
  - **News flow.** The flow no longer picks a publish delay (`30 + 15·i` minutes). The web app proposes the slot, and
    `publishDelayMinutes` is accepted and ignored.
  - **Audit.** Every automatic step is audited as `editorial-automation`: `seo.calendar.auto_schedule`,
    `publish_held`, `publish_failed`, and `editorial.pause` / `editorial.resume` / `editorial.settings.update`.
- **Also fixed.**
  - Improve's feedback could exceed new_article_flow's 2,000-character input. It is now built to fit, with the newest
    comments first.
  - A failed kickoff left the draft "writing" forever. It now marks the draft and the item failed.
  - One failing post no longer holds back the other due posts.
- **Not in this decision.** The settings consolidation, topic discovery and ranking, the research gate, in-article images
  and infographics in the pipeline, the calendar views, the SEO feedback loop and the dashboards. They follow as their
  own PRs (plan: editorial automation, 2026-12-04).

## D-149 Every AI & SEO setting is in Settings → Editorial calendar, under nine headings, with service status at the top (2026-12-04)

- **Why.** The owner's editorial automation brief (2026-12-04) asks for the AI & SEO settings to live in one Editorial
  calendar settings section, organised by purpose, with connection status, tests and last successful sync. Until now
  they were spread over five categories: AI & models, SEO agent, Assistants, Search & SEO, and Content & publishing,
  plus Hybrid RAG and X API under Integrations.
- **Decision.**
  - Those sections now belong to the category `editorial` ("Editorial calendar"). The registry stays
    `lib/settings-areas.ts` (D-106 stands: one Settings area, one home per knob).
  - A section's `subgroup` places it under one of `EDITORIAL_SUBGROUPS`: General automation; Social media and trend
    sources; News discovery; SEO and keyword research; ML and topic ranking; Article generation; Image generation;
    Publishing and scheduling; Notifications and monitoring. The Settings navigation draws these as headings.
  - Section ids, stores, values and module gating are unchanged: the SEO agent's sections are still listed only while
    it is set up, and the web app's own sections always are.
  - Old category addresses redirect with their query (`CATEGORY_ALIASES`, checked before the 404 in
    `app/admin/settings/[category]`). Old section addresses keep working through `OLD_ADDRESSES`.
  - `/admin/calendar/settings` redirects into the category.
  - Every link and breadcrumb in the code now names Editorial calendar. This includes MCP's documentation URL in the
    agent and the e-mail link to Agent limits.
- **Service status.** The top of the category lists LiteLLM, the SEO agent, X API, Search Console, GA4, DataForSEO,
  Hybrid RAG and Reddit (`lib/editorial/integrations.ts`). For each it shows:
  - its state (ok, degraded, down, not configured) and why;
  - when it last worked, from the existing checks and sync history;
  - the last test, with a Test button where a live check costs nothing:
    - LiteLLM: `/models`;
    - the agent: a fresh probe;
    - GSC/GA4: the existing test;
    - DataForSEO: the free `appendix/user_data` endpoint;
    - rag-api: an authenticated GET;
    - Reddit: the existing test.
  - X has no Test yet: which endpoints the account may call is the capability probe of the topic discovery PR.
  - The checks run in parallel with 5-second limits. Results are kept in setting `editorial_integration_tests`.
  - Tests are audited as `editorial.integration.test`. No credential is returned or logged.
- **Not changed.** Field-level moves (e.g. X topic spikes out of Data sources into X API) and the SEO document's tabs.
  Those need a section list for `SettingsForm` and come with the PRs that add their new fields.

## D-150 Topic discovery: X (only the endpoints the account may call), news, Search Console and ideas into merged topic candidates (2026-12-04)

- **Why.** The owner's brief asks for periodic discovery of news and article topics from X trends, RSS and sites,
  SEO data and existing content. It must use only the X endpoints the configured access level permits, filter spam,
  bots, promotion and duplicates, keep trend history, respect rate limits and never expose credentials. X must be one
  source, not the source of truth. Until now X was one counts call (D-140), and news went straight from a content
  flow to the calendar (#273).
- **Decision.**
  - **Flow.** A code flow `editorial_discovery_flow` in the agent (CRON_FLOWS, its own pod, no default schedule; the
    owner adds one). Steps:
    - **plan:** reads the switch, whether an X token is set, the last X capability check, the monthly budget, the
      sources and the open topics;
    - **x:** trends per place and, per query, post counts (growth) and recent posts (engagement), only where usable;
    - **news:** the content sources are fetched (the same ingest as news_ingest_flow), then their recent story clusters;
    - **seo:** Search Console gaps and content ideas;
    - **merge:** identical words, then by meaning with the embeddings model's own `cluster_join_cosine`
      (calibration.py), against this run and the open topics; then a site match through the retriever (0.86 = the
      desk's "covered" rule);
    - **store:** topics are written, then the run is finished.
  - **Where calls are made.** The web app makes every X request (callbacks `/editorial/discovery/*`) and stores
    everything. The agent never sees the token.
  - **X capability probe.** Settings → Topic discovery → Check X access, or Service status → X → Test. It asks each
    endpoint once and records what X answered:
    - endpoints: counts/recent, search/recent, trends/by/woeid, personalized_trends;
    - answers: available, rate_limited, not_permitted (403 not enrolled / 404), needs_user_context (403 unsupported
      authentication), no_credits (402), unauthorized (401), error.
    The answers are kept in setting `x_api_capabilities` with the rate-limit headers. Discovery refuses an endpoint the
    last check did not find usable. An X refusal stops X for the run and the other sources go on.
  - **Budget.** X requests from discovery and the probe count on `seo_sync_jobs` (`x_discovery`, `x_capabilities`,
    one row per run, updated per request). X topic spikes' monthly cap now covers all three (`X_REQUEST_JOB_TYPES`).
  - **Spam and quality.** Always dropped: possibly sensitive posts, promotional wording, fewer than three words besides
    links/tags/mentions, more than five hashtags, and copies of a kept post. Minimum followers, account age and
    engagement apply only when the owner sets them. Trends that are promotional or have no word are dropped.
  - **Storage** (migration 0069).
    - `seo_trend_snapshots`: one row per X request with counts, engagement sums, hashtags, filter tallies and top post
      ids/links. No post text.
    - `seo_topic_candidates`: unique fingerprint (sorted words without stopwords) plus `mergeInto` from the semantic
      merge. Holds sources, raw `signals` (previous values under `history`, last ten runs), `site_match`, and status
      `discovered`. A topic decided as rejected or expired stays decided when seen again.
  - **Settings.** Setting `editorial_discovery`, section Settings → Editorial calendar → Topic discovery (the SEO
    agent's module). Off by default; every number empty.
- **Not in this decision.** Scoring, selection, calendar entries and scheduling (topic ranking). Search volume and
  difficulty for new topics (DataForSEO lookups) also come with ranking, as an optional enrichment.

## D-151 Topic ranking: the owner's weighted factors (or an evaluated model), owner-set selection, an Editorial planning crew, calendar entries with a plan (2026-12-04)

- **Why.** The brief: do not select topics just because they trend. Combine SEO signals, ML and editorial relevance in
  a configurable, explained score; fall back deterministically without ML; avoid repeats; create calendar entries
  with keywords, intent, score, sources, gap analysis, outline, slot, assigned flow and the SEO opportunity; schedule
  intelligently.
- **Decision.**
  - **Factors** (`lib/editorial/ranking-score.ts`, pure), each 0–1 or empty when the topic has no data:
    - search volume (log vs the batch's largest);
    - keyword difficulty (1 − KD/100);
    - intent fits (the owner's listed intents);
    - trend velocity (max of X's day-over-usual ratio and the news burst, log vs batch);
    - social engagement (X engagement + trend posts, log vs batch);
    - topic relevance (site topic or theme, else similarity to the site);
    - content gap (not covered, or a Search Console gap);
    - historical performance (28-day clicks per article of its category vs the best category);
    - freshness (min-max of first-seen in the batch);
    - competition (1 − Ads competition);
    - evergreen (1 − variation of 12-month searches, at least six months of data);
    - category priority (the owner's 0–100).
  - **Score.** The weighted mean over factors with both a value and a weight (`weightedScore`). A missing value is
    never a zero; no weights means not scored.
  - **Model.** With "use the topic model" and an active model (`seo_topic_models`, migration 0070; trained and
    evaluated by the SEO feedback loop), the model's logistic probability is the score. Missing factors take their
    training means, and the weighted score is kept beside it. Without a model the weights are the deterministic
    fallback.
  - **Explanation.** One sentence per topic: the top contributions, the factors without data, the method and the
    decision.
  - **Selection** (`shortlist`). Hard rejections, with the reason stored on the topic:
    - a near-duplicate of an open calendar entry or of an article published in the last year;
    - already covered by the site and not time-sensitive.

    Otherwise a topic is selected when it is at or above the owner's minimum score (empty: nothing is selected
    automatically, a person selects), in an allowed category, up to maxPerRun. A person's Select skips the score
    rules, never the repeat check.
  - **Planning.** A new code crew, `planning` ("Editorial planning crew"): one tool-less planner with an editable
    prompt and a default skill. It proposes title, primary and secondary keywords, intent, audience, angle, outline,
    gap analysis, SEO opportunity and category from the topic's own evidence. If the crew fails or skips a topic, a
    deterministic fallback plan (the topic's own words) is used and marked.
  - **Flow.** `editorial_selection_flow` (agent, its own pod, cron-able; also started after discovery when "select
    after discovery" is on): score → plan → calendar.
  - **Calendar entries.** Callback `POST /editorial/ranking/plan`, idempotent per topic (calendar fingerprint
    `topic:<id>`).
    - The entry is created with `brief.source = "discovery"`, `collection` news when time-sensitive, `primaryKeyword`,
      `secondaryKeywords`, `angle`, `seoOpportunity` and `sources`. `brief.topic` holds the score, method,
      explanation, factors and source kinds. `assignedFlow` is new_article_flow.
    - The priority score is the topic score, with evidence rows.
    - History: `topic_selected` then `calendar_created`.
    - The proposed slot comes from D-148's scheduler. Evergreen topics wait out the preparation lead; with "spread
      categories", days that already have the same category are avoided when another day fits.
    - Writing starts as `draftIfScheduled` allows. The Editorial crew reads the new brief keys.
  - **Keyword data.** "Look up keywords" adds open topics' titles and keywords to DataForSEO's existing keyword job:
    its budget and per-run limit apply, and no new metered client is added.
  - **Settings.** Setting `editorial_ranking`, section Settings → Editorial calendar → Topic ranking (agent module),
    with the ranked list and Select / Reject / Restore. Every weight, the minimum score, the cap and the priorities
    start empty.
- **Not in this decision.** Training and evaluating the topic model, and outcome labels (SEO feedback loop).

## D-152 A research gate before writing; confirmed, reported and unconfirmed claims; keyword checks and a clean slug (2026-12-04)

- **Why.** The brief asks that article generation:
  - verify important claims against independent sources and tell confirmed facts from allegations and speculation;
  - never publish unverified breaking news, never copy sources;
  - optimise for the planned keywords;
  - and, when research is insufficient, flag the article rather than generate unsupported claims.
  Until now the Editorial crew always went on to write; the reviewer only flagged unsourced claims afterwards.
- **Decision.**
  - **Research gate.** A CrewAI guardrail on the Editorial crew's research task (`app/crews/research_gate.py`)
    checks two things before the writer starts:
    - the notes are not empty;
    - enough independent sources were read. These are distinct hosts of the fetched official pages, plus, for
      time-sensitive news, the distinct publishers in the brief's sources.

    The minimums are the owner's (setting `editorial_research`, Settings → Editorial calendar → Research checks,
    sent in the brief as `researchRules`). Empty means no minimum for evergreen articles, as before, and at least one
    source for news. First-hand articles (author notes) and revisions are exempt. A failed check gives the researcher
    one more try with the reason (`GATE_RETRIES`). If it still fails, the crew stops before writing and
    new_article_flow reports `Research insufficient: …`. The web app shows that as `research_failed` with the reason,
    and Generate again retries.
  - **Claims.** Code-owned rules, added to every saved prompt version:
    - the researcher tags each fact [confirmed] (official source or two independent sources), [reported] (one secondary
      source) or [unconfirmed], with source dates;
    - the writer states confirmed facts, attributes reported ones, leaves out or marks unconfirmed ones, keeps analysis
      recognisably its own and never copies a source's wording.
  - **Validator.** Warns when the planned primary keyword is in neither title nor meta description, or not in the text.
  - **Handoff.** A never-published draft takes a clean slug from its final title (no random suffix). If that slug is
    taken, the old one stays.
- **Not done.** An automatic check that the text does not copy a source: the web app does not hold the fetched pages.
  The writer rule and the reviewer stand in for it.

## D-153 Images in the editorial pipeline: the owner's number of article images and infographics, inserted into the draft (2026-12-04)

- **Why.** The brief asks for a featured image, contextual article images and infographics for every generated article:
  through LiteLLM and the background job infrastructure, placed where they fit, validated, with metadata, alt text and
  job references. Exact text and numbers must come from the deterministic renderer, never an image model.
- **Decision.**
  - **Cover.** As before (D-146, handoff.ts), required before validation.
  - **Choice.** After the handoff, the pipeline's image step (`lib/editorial/images.ts`, called from the editorial tick)
    requests the owner's numbers (setting `editorial_images`, Settings → Editorial calendar → Images in drafts; both
    empty = none). It uses the same job types as the editor's one-click buttons (D-147):
    - article images (image_generation_flow, `inlinePrompt` from one section's own text, 3:2) for the longest headed
      sections without a visual;
    - infographics (`createInfographicJob`: the Visual crew drafts the words from the section; `completeInfographicJob`
      checks figures and names against the text) for the section richest in figures, dates and system terms.

    Never two images in one section. Job ids, targets, status and media ids are kept in `brief.images`.
  - **Insertion.** A finished article image (its kept media, with alt text) is placed at the end of its section in the
    draft (`insertAtSectionEnd`, `updatePost` with the post's version). A finished infographic is drawn by the site
    first (`saveInfographic`, as the automation's admin). Only posts in draft or review are touched; a published post
    never is. A version conflict is retried on the next tick; a section that is gone is noted.
  - **Waiting and validation.** The item waits (`article_drafted`, "Waiting for N image jobs") until every image is
    inserted or failed. The publishing checks then validate every image in the body: alt text, stored locally, exists.
    A failed article image or infographic is noted on the `images_generated` step but never blocks publishing; only a
    missing cover does (`image_generation_failed`).
  - **Metadata.** Unchanged homes: `media` (alt, title, caption, dimensions, `ai_generated`), `image_generation`
    (job, attempt), `media_generation_job` (purpose, post, stages). Generation limits (Image generation) apply to the
    automation's requests.
## D-154 Settings in eleven categories; Integrations is the one home of every connection and credential (2026-12-04)

- **Why.** The owner's settings brief (2026-12-04) asks for a final Settings navigation of eleven categories and for
  Integrations to be the single source of truth for every external connection: credentials, OAuth, connection health,
  tests and errors in one place, with Editorial calendar and AI & SEO using those connections by reference and storing
  none of their own. After D-149, Editorial calendar held both the editorial workflow and every AI, SEO and connection
  setting, and credentials were entered in six categories.
- **Decision.**
  - Categories, in order (`SETTINGS_CATEGORIES`): General & appearance, Content & publishing (new; `publishing` is its
    alias again), Editorial calendar, Integrations, AI & SEO (new; `ai`, `agent`, `assistants`, `seo` alias here), Users
    & access, Email & notifications, Media & storage, Payments & bookings, Python practice, System & operations. Sidebar
    groups: Site & content, Connections & AI, People & delivery, Platform.
  - Headings are per category (`SETTINGS_SUBGROUPS`): Editorial calendar has Topic discovery, Editorial planning,
    Article generation, Publishing & scheduling, Promotion, Reports & history; Integrations the directory's seven
    groups; AI & SEO has AI configuration, SEO intelligence, Search engine controls, ML & retrieval.
  - **Every form that holds a credential is a section of Integrations**: social sign-in (Google, GitHub), Turnstile,
    email delivery, R2/S3, Cloudflare, Cloudflare Stream, Mux, Bunny Stream, Razorpay, Cal.com, X API, LiteLLM, MOKS RAG,
    the embeddings provider, the SEO agent and the GitHub configuration repository.
    `tests/integrations-directory.test.tsx` fails if a runtime group with a secret field, or any section outside
    Integrations, draws a password field.
  - Section ids, stores, server actions, API routes and saved values are unchanged. Where a form mixed a credential with
    a policy it was split without touching storage:
    - runtime groups split into new group ids with the same environment names: `cloudflare` (zone, token) and
      `cloudflare-purge` (policy, System & operations); `video-destinations` (the four switches, Media & storage) and
      `cloudflare-stream`, `mux`, `bunny-stream` (credentials); `rag-connection` (address, token, service name) and
      `rag` (collection, AI & SEO). No field is in two groups, so saving one never clears another
      (`saveRuntimeGroup` only writes its own group's fields);
    - SEO document tabs (`SETTINGS_TABS`) split by top-level group, which `SettingsForm only=` already saves
      separately: Data sources became Google properties (`search-console`, Integrations, now editable without the SEO
      agent), DataForSEO (`dataforseo`, Integrations), X topic spikes (`x-topic-spikes`, Editorial calendar) and Data
      sync (`data`, System & operations); Content & links became Topics & keywords (`topics`, Editorial planning) and
      Internal links & submission (`content`, AI & SEO);
    - the agent's `embeddings` group card moved from ML & retrieval to Integrations → Embeddings provider.
  - **Integrations directory** (`lib/integration-catalogue.ts`, `lib/integration-health.ts`, section
    `integration-directory`): every integration with its group, description, state, what it is missing, last success,
    last check (one store, setting `editorial_integration_tests`), webhook URL and whether its secret is set, the
    categories that use it, where its credential is kept, the access or scopes it needs, documentation, Configure (or
    Set up) and Test connection. States come only from existing checks and data (no paid request to draw it; X's test is
    its capability probe). Integrations the site cannot use (Google Tag Manager, LinkedIn, Amazon Bedrock, news APIs,
    web search providers) are listed as Not available with what to use instead, never as connected.
    - Live tests: the eight editorial checks of D-149, plus Cloudflare's zone check, the storage bucket listing,
      GitHub's repository read and the practice executor's status, through `POST /api/admin/integrations/test`
      (admins, 20 per 10 minutes, audited `integrations.integration.test`). `POST /api/admin/editorial/integrations/test`
      keeps working.
    - Each integration's own section starts with its card (fresh state, Test); each category that uses integrations
      starts with "Connections used here" (`CATEGORY_INTEGRATIONS`), which replaces Editorial calendar's Service status
      panel.
  - New read-only sections bring together values decided elsewhere, each linking to its one home: Content types &
    defaults, Comments & moderation and Titles & meta templates (Appearance draft and code), History (the editorial
    records pages), Sign-in & registration, Sender & notifications.
  - Google Search Console and GA4 keep the service account (`GOOGLE_SEO_SERVICE_ACCOUNT_JSON`, deployment Secret): no
    second credential system (no OAuth flow) was built.
- **Fixed on the way.** Hybrid RAG's test search posted to another category and lost its query in the redirect; the
  Google properties could not be edited without the SEO agent (docs/SETTINGS.md P1.6, for the properties).
- **Not changed.** No migration and no new setting: the brief's default author, default status, permalink and
  canonical defaults, content types and editorial guidelines have no setting today (they are code or records) and are
  shown as such. GSC/GA4 property pickers (`sites.list`, account summaries) and an OAuth connection are not built.

## D-155 Calendar views: an automation overview, a pipeline board and the topic discovery history (2026-12-04)

- **Why.** The brief asks for a calendar UI that shows what the automation is doing: calendar and list views, the
  discovery history, selected and rejected topics, each item's state, its run, retry and cancel, previews of the
  article and images, and an overview of the last N days. The data was already written by the pipeline (calendar events,
  topic candidates, flow runs, sync rows, media jobs), but there was nowhere to read it in one place.
- **Decision.**
  - **Three views under Editorial calendar** (`CalendarViews` tabs): Calendar (the existing month view and list),
    Pipeline (`/admin/calendar/pipeline`) and Topics (`/admin/calendar/topics`). Admin only, like the settings.
  - **Automation overview** (`lib/editorial/overview.ts` `automationOverview`, window 7 or 30 days): last and next
    discovery (the agent's schedules; none without the SEO agent), last selection run, topics discovered, selected and
    rejected, articles generated (`article_drafted` events), drafts with images done (`images_generated`), scheduled,
    published, failed jobs (failed editorial flow runs plus failed media jobs of calendar posts and infographics) and
    items at a failed state now. Counts only, read from the pipeline's own rows; nothing is estimated.
  - **Pipeline board** (`pipelineRows`): every open item, plus the last 14 days of published ones, grouped as Needs
    attention (failed states, with the reason), In progress, Ready, Scheduled (time, and whether the automation chose
    it) and Published. Each row shows the cover, the images (added, failed, pending), the topic score, a link to the
    writing run and its last six events. Actions reuse what exists: Generate again (calendar generate), Cancel (the
    CrewAI run's cancel), Preview / edit (the post editor).
  - **Retry images** (`POST /api/admin/editorial/items/{id}` `{action: "retry_images"}`, audited
    `editorial.item.retry_images`): for an item past the image step, a new cover job when the post has none, the
    recorded article images cleared so the next tick asks again for sections still without an image, and the item
    back to `article_drafted`. A cover that cannot be requested (no LiteLLM, no storage, a limit) returns 422 with the
    reason and leaves the item where it was.
  - **Topics** (`discoveryRuns`, candidates by status): discovery runs with each source's counts and errors, Run
    discovery and Run selection, then topics by status (Discovered, Selected, On the calendar, Rejected) with the
    score's explanation, sources and calendar entry. Select, Reject and Restore use the D-151 topic API.
- **Not done.** No new tables or settings; no drag-and-drop rescheduling (the calendar's own editor does that).

## D-156 The SEO feedback loop: calendar articles' outcomes, and a topic model that must beat the owner's weights (2026-12-04)

- **Why.** The brief asks for a loop that feeds published articles' search performance back into topic selection,
  with no fabricated SEO or ML data. D-151 left a slot for a trained topic model (`seo_topic_models`, "use the topic
  model") but nothing measured calendar articles or trained one.
- **Decision.**
  - **Outcomes** (migration 0071, `seo_topic_outcomes`, `lib/editorial/feedback.ts`): one row per published calendar
    article (not dropped, published time passed). It holds what was predicted when its topic was selected (the factor
    values, score, method and sources frozen in the calendar brief by D-151) and what it measured over three windows
    from the day after publication: days 1–7, 1–28 and 29–56. The numbers are Search Console clicks, impressions, CTR
    and position for every URL the article has had (`seo_url_map`), plus GA4 sessions, engaged sessions and key events
    when GA4 is connected. A window is recorded only when Search Console (and GA4, if connected) has synced its last
    day. Without Search Console nothing is recorded; there are no zeros for missing data.
  - **When.** The daily SEO `outcomes` job (with the recommendations' and drafts' outcomes), and the first step of
    every editorial_feedback_flow run.
  - **Topic model** (agent `app/seo_ml/topics.py`, flow `editorial_feedback_flow`, schedulable, no default schedule):
    - Logistic regression over the twelve frozen factors. The label is "more 28-day clicks than the median calendar
      article".
    - Evaluated with seo_ml's time-ordered expanding-window folds: held-out ROC AUC against the owner's weighted score
      on the same factors, with a bootstrap 95 % interval of the difference.
    - Stored through `POST /editorial/feedback/model`. It is active only when the interval's lower end is above 0 (the
      web app refuses a "passed" model without that). A retrain that does not pass leaves no model active, so topics
      fall back to the weights at once.
    - Audited `editorial.topic_model.activated` or `.stored`. Topic ranking uses the active model only when the owner
      switches it on (D-151).
  - **Results view** (`/admin/calendar/results`, a fourth calendar tab): every article's predicted score against its
    three windows, groups by discovery source and by category (mean 28-day clicks, impressions, position, predicted
    score), Spearman's rank correlation of predicted score and 28-day clicks, the sync dates, and every topic model
    with its held-out AUCs and result. "Measure and train now" starts the flow (`POST /api/admin/editorial/feedback/run`).
- **No preset numbers.** The label's threshold is the data's median; the evaluation constants are the learned
  priority's (ML.md 3.4: 4 folds, oldest 50 % first, 1,000 resamples, 95 %). There is no sample minimum: the model waits until every fold
  has both outcomes.
- **Not done.** Outcomes do not change scores directly (no per-source bonus). They reach selection only through the
  evaluated model, which the owner switches on.

## D-157 Editorial automation metrics, traces and the "MOKS-CMS – Editorial AI Automation" dashboard (2026-12-04)

- **Why.** The brief asks for Prometheus metrics, tracing and a Grafana dashboard named *MOKS-CMS – Editorial AI
  Automation*. Until now the automation could be followed only in the admin pages and logs.
- **Decision.**
  - **Counters** where the work happens, with fixed label sets (states, endpoints, kinds; anything else becomes
    `other`):
    - in the web app: state changes in `moveTo`, the editorial tick, the publishing check holding a post, pipeline
      images (requested, then inserted or failed), X requests by endpoint and outcome (discovery and the capability
      check), and measured outcome windows;
    - in the agent: topics found per source, research checks (passed, insufficient, exempt), planned topics (crew or
      fallback, and outcome), and feedback trainings by result.
  - **Gauges from the database at scrape time**, the same on every replica (dashboards use `max`): items per state,
    the oldest item's wait per open or failed state (a stuck step shows without a threshold), topics per status, the
    pause and policy, discovery's last success and failures in a row, each X endpoint's last answer, X requests this
    month, the topic model (active, version, held-out AUC of model and weights), and outcome counts and mean 28-day
    clicks per topic source.
  - **Traces.** An `editorial.tick` span around every tick. The agent's flow and step spans, and the fetch spans of the
    X API, LiteLLM and callbacks, already cover the rest.
  - **Dashboard** in mrjithendar/monitoring (private, folder Jithendar.com, uid `jithendar-com-editorial-automation`).
    Rows: overview, pipeline, topic discovery and selection, X API, research and images, the SEO feedback loop, and log
    lines and traces.
- **No alerts.** Every useful editorial alert needs a threshold (how long is stuck, how many failures). Thresholds are
  the owner's (no preset numbers), so none is added here. The gauges are ready for one.

## D-158 The lab's tools come from one list, and a tool the lab lacks is a warning (2026-12-04)

- **Why.** A Terraform calendar draft failed validation with "2 fact-check errors": `terraform version` and
  `terraform plan -help` exited 127, `terraform: command not found`. Both commands are right; the lab image had no
  terraform. The writer was told the sandbox runs "Linux/CLI tools like sshd, ssh-keygen, openssl, helm, bash", so it
  marked a tool the image did not have, and every non-zero exit counted as an error about the article.
- **Decision.**
  - **One list.** `seo-agent/app/data/lab_tools.toml` names every command-line tool in the lab: for each, the version,
    the download URL per architecture, the binary's path inside an archive and the sha256 of each download. Dockerfile.lab
    installs from it (`app/execution/lab_tools.py install`, standard library only) and refuses a download whose sha256
    does not match; kubectl and helm moved there (they were downloaded unchecked), terraform 1.17.3 and OpenTofu
    1.13.11 are new. CI's lab smoke test runs `lab_tools.py check`: every base command on PATH, every tool's check
    printing its listed version. The writer's instructions and the run log list exactly these commands.
  - **Adding a tool** is one table in the list and a merge: changed-images.mjs sends the list to the lab and crews
    images, CI releases the lab image, and lab Jobs pull the newest. The agent needs a `restart: crews` deploy for the
    writer to hear about it.
  - **A missing tool is a warning.** Exit 127 with bash's "X: command not found" gives the draft a warning ("Not
    verified: the lab has no X"), and the run log names the missing tools. So does a lab pod that never answers
    (LabManager's timeout, now marked `timed_out`), which can happen while a node pulls a new, larger lab image. Any
    other non-zero exit is still an error.
- **Not done.** No tool is installed when a command runs: the sandbox has no internet access on purpose, because the
  writer, a model, chooses its commands. No bot opens "add this tool" pull requests yet; the run log shows what is
  missing. No offline Terraform providers: `terraform init`, `validate` and `plan` still cannot run in the lab.

## D-159 Editorial calendar: one row of tabs, and the content pages under its Settings tab (2026-12-04)

- **Why.** The owner asked for the calendar's tabs as "scheduled unscheduled published all pipeline topics results",
  then a Settings tab after Results with Content settings, Content sources, Topics, Profiles & playground, Content
  analytics, Keywords, Recommendations, Content audit and Internal linking below it, deleted from AI & SEO. The page
  had two rows of tabs (D-155's views, then the phases), and those eight pages were AI & SEO → Content.
- **Decision.**
  - One row: Scheduled · Unscheduled · Published · All (phase filters of the calendar's list, with counts) | Pipeline ·
    Topics · Results · Settings (pages). The calendar opens on Scheduled; `?phase=all` is All. It scrolls sideways
    where it does not fit and brings the current tab into view.
  - Settings has a second row: **Content settings** (`/admin/calendar/settings`), then the eight pages at their old
    addresses. "Topics" there is labelled **Content topics** (the classifier's topics), so it is not mistaken for the
    Topics tab (topic discovery) in the row above.
  - "Inside settings everything should be tabbed" (owner): Content settings has a tab per group of Settings →
    Editorial calendar (Topic discovery, Editorial planning, Article generation, Publishing & scheduling, Promotion,
    Reports & history), then Content & publishing; inside a group, a tab per section, one form at a time
    (`?tab=<group>`, `?section=<id>`). The forms are Settings' own renders (`app/admin/settings/sections`), so every
    setting is still stored and edited by one implementation (D-106); Settings → Editorial calendar shows the same
    ones. A form that saves through a server action still returns to its Settings address afterwards (unchanged).
    The calendar's links to its settings (header Settings button, the publishing policy banner, Topics and Results)
    now open these tabs (`calendarSettingsHref`).
  - The eight pages are no longer menu entries (`app/admin/layout.tsx`, `lib/admin-menu.ts`); while one is open the
    menu marks Editorial calendar as current (`MENU_HOMES`). The menu's filter no longer finds them by name; the
    calendar's Settings tab and the user guide do. AI & SEO keeps Flows & crews, Traffic, Authority & health, and
    Models & data.
- **Not changed.** The pages, their addresses, APIs and settings, and the Settings area itself.

## D-160 The crew token cap does not count cache reads (2026-12-04)

- **Why.** Six of the last nine new_article_flow runs stopped at "crew token cap 300000 reached". In runs #21–#23
  (2026-12-04) the researcher alone used 223k–260k tokens over its 11 model calls, of which 180k–218k were cache
  reads: since the conversation cache (#290) each call re-reads the agent's own growing transcript from the cache. The
  cap counted those reads like fresh input, so it grew with the square of the transcript, not with the work. Runs #22
  and #23 stopped in the writer step: no technical review, no SEO editor, an empty meta description, and the
  Editorial Calendar item failed validation ("1 fact-check error · description: Too small"). Cost had already halved
  (researcher $0.44 → $0.18), so the cap no longer tracked spend either.
- **Decision.** The owner chose (2026-12-04) to leave cache reads out of the cap. `CREW_MAX_TOKENS_PER_RUN` is checked
  against `Usage.capped_tokens` = input + cache writes + output. The owner's value (300,000) is unchanged. Counted this
  way, run #21 (all four agents) used 117,562 and #22/#23 (stopped in the writer) 81,117 and 85,696.
- **What still counts every token.** `CrewRun.tokens`, the run history (`seo_flow_runs.tokens`), `seo_llm_usage`,
  `seo_crew_tokens_total` and the run cost. The crew span and the crew_finished log line also carry `capped_tokens`.
- **Not done.** The researcher still re-reads its transcript on every call; trimming the doc excerpts it keeps would
  lower every count and the cost. The news desk's per-draft cap (`max_tokens_per_draft`) uses the same CrewRun and
  now also leaves out cache reads.

## D-161 Topic validation: a quality gate before a topic reaches the editorial calendar; an article that already ranks gets the suggestion instead (2026-12-04)

- **Why.** The owner asked for a gate that checks a topic before it is added to the calendar, so only valid ones get
  there, and that suggests updating an existing article (in Content audit or Technical SEO) when one already covers
  it. The trigger: "Next.js vs Traefik: Different Layers, and How They Fit Together" came from a Search Console content
  idea for "next.js vs traefik" (46 impressions in three weeks, no clicks). It scored 90% because the factors without
  data are left out (D-151), was planned, drafted and given images, and then failed validation. Search Console already
  showed that query on /projects/nextjs-site-on-kubernetes at position 10.5: the right action was to answer it on that
  page. None of the existing checks catch this before the calendar: selection rejects repeats and topics at least 0.86
  similar to an article (this one was 0.62), the research gate (D-152) runs while writing, and the cannibalization
  check (new_article_flow) is a warning on the draft that compares titles and keywords.
- **Decision.**
  - **Where.** Inside `shortlist` (lib/editorial/ranking.ts), after a topic passes the owner's rules and before it is
    selected, so the planning crew, the calendar entry and the draft are never made for a topic that is not valid. A
    person's Select is validated too. A topic the gate does not pass does not take a place under "At most per run".
  - **Search Console.** The topic's queries are its title, keywords, a content idea's target query and a Search
    Console gap's queries. They are matched with the site's Search Console queries over the window the SEO rules use
    (28 days to the latest synced day), ignoring word order, stop words ("vs", "and"), dots inside words ("next.js" =
    "nextjs") and a plural s. When one published article ranks in the top 20 for one of them (the same boundary as the
    content-gap rule, now `TOP_POSITIONS`), the topic is **routed**: a pending `content_update` recommendation on that
    article ("answer the query here instead"), with the impressions, position, clicks and the topic as evidence. Content
    audit's Open recs counts it, Recommendations lists it, and approving it lets a draft act on it as
    `striking_expansion`. Two or more articles in the top 20: a `cannibalization` recommendation (decide which one
    should rank), shown on Technical SEO under "From topic validation". A page that is not an article (home, a tag
    page) does not stop a topic.
  - **Demand.** Minimum Search Console impressions (28 days) and minimum monthly search volume, both empty (not
    checked). A topic passes when it meets either minimum that is set. When a minimum is set and the topic has neither
    impressions nor search volume, the owner chose what happens: let it through (default, the old behaviour) or reject
    it. A topic below the minimum is rejected before anything is routed, so a query with almost no demand does not
    become a recommendation.
  - **News.** Time-sensitive topics are only checked for repeats: a new event has no search history yet.
  - **Add anyway.** On Editorial calendar → Topics, a topic the gate routed or rejected can be added anyway (Topics →
    Update instead / Rejected). The override (who, when, reason) is kept on the topic and audited
    (`editorial.topic.override`), and selection starts for it. The repeat check still applies.
  - **Storage** (migration 0072). `seo_topic_candidates.validation` (the verdict: outcome, reason, each check, the
    article and competing articles, demand, window, the override), `validated_at`, `recommendation_id`, status
    `routed`. A routed topic seen again by discovery stays routed. Its content idea is dismissed (not suggested again).
    `storeCandidate` (lib/seo-intel/recommendations.ts) is now the one way a recommendation is written, shared by the
    daily rules and the gate; a recommendation someone already reviewed is linked as it is, never reopened.
  - **Settings.** `editorial_validation`, Settings → Editorial calendar → Topic validation (Editorial planning). Off by
    default: with it off nothing changes.
  - **Seen where.** The calendar brief carries the verdict (`brief.topic.validation`). editorial_selection_flow's score
    step logs how many topics went where and why each one did not reach the calendar. Metric
    `moks_editorial_topic_validation_total{outcome}`; `moks_editorial_topics{status="routed"}`.
- **Not in this decision.** The checks that need research (is the premise true, can the topic carry an article, are
  there enough sources), done by a Topic validation crew in its own flow, and coverage judged on the articles' full
  text (moks-rag) instead of Search Console only. The content-gap rule still compares a query with an article's title
  and tags only, which is how this content idea was made.

## D-162 Topic research: topic_validation_flow and the Topic validation crew check each selected topic before it is planned (2026-12-04)

- **Why.** The owner asked for "a flow that will do some research on a topic before adding it; if it is valid only then
  it should be added to the calendar". D-161 added the cheap checks (Search Console, demand). What only research can
  tell: is the topic's premise true (a planned "Next.js vs Traefik" brief said Traefik serves jithendar.com; Traefik was
  uninstalled on 2026-11-09), does it need a new article or a section of an existing one, and are there sources to
  write it from. Until now the first research happened while writing, after the calendar entry, the draft and its images.
- **Decision.**
  - **Flow.** `topic_validation_flow` (agent; its own run and pod; one run per set of topics at a time). Steps: load →
    context → review → report → plan. A selection run hands its selected topics to it when the setting is on, and
    plans nothing itself; Topics → Check runs it on one topic without planning (`plan: false`). Not schedulable.
  - **Crew.** "Topic validation crew": one reviewer with read-only tools (vector_search, read_article,
    fetch_allowlisted_docs), one topic per run so each source it reads belongs to that topic. Its prompt is editable like
    every crew's. Default skill `topic-validation`.
  - **Context.** Gathered by the flow, given as data: passages of the site's articles (cms_content), the articles that
    may already cover the keyword (the cannibalization check, moved before the calendar), and, when
    `RAG_REPOS_COLLECTION` names the repo index (empty by default), passages of the author's repositories, the source of
    truth for claims about the author's systems. moks-rag's access policy must also let this agent read that collection.
  - **Rules (code, `decide`).** No finished review, an unknown verdict, or "update an article" without naming one: held
    (the topic stays selected and is checked again at the next run; it is never let through). Premise false or verdict
    reject: rejected. Update existing (or substance "section"): routed to a `content_update` recommendation on the named
    published article (`content_update.topic_research`); an article that is not published holds the topic. Fewer
    independent sources than Research checks' minimum (D-152, the same `minimum`): rejected. Otherwise valid; an
    unchecked premise becomes a caveat for the writer.
  - **Writer.** The research's facts and caveats are added to the calendar entry's notes (the Editorial crew's brief).
  - **Settings.** `editorial_validation.research`, Settings → Editorial calendar → Topic validation ("Research each topic
    before it is planned"), off. It needs the validation switch on.
- **Shared code.** Planning and adding to the calendar moved to `app/flows/topic_planning.py` (selection and validation
  both use it). `settleTopic` (web) is the one way a topic that will not be planned is stored, for the cheap checks
  and the research.
- **Not in this decision.** The Topic validation crew is not replayable from Crews → Test run (the planning crew is
  not either). The repo index needs an access-policy change in moks-rag and the env var in the deployment.

## D-163 A Search Console query an article of the site already answers is not a new-article idea (2026-12-04)

- **Why.** "Next.js vs Traefik" became a content idea because the ideas' Search Console signals (page-two queries:
  30+ impressions, average position 8–30) were grouped by query only, as demand "a dedicated article could move onto page
  one". The page Google showed for "next.js vs traefik" was /projects/nextjs-site-on-kubernetes, whose text explains
  Traefik and Next.js. The content-gap rule had the same blind spot: an article in the top 20 counted as "only loosely
  about" a query when its title and tags shared few words with it, whatever its body said. Topic validation (D-161,
  D-162) catches such topics later; this stops them being suggested at all.
- **Decision.**
  - `articleCoversQuery` (lib/seo-intel/rules.ts): every word of the query (stop words left out, a plural s either way,
    sentence dots trimmed) is in the article's title, search title, tags or body.
  - **Content ideas** (`signalData`): each page-two query carries the page with most of its impressions; a query whose
    page is a published article that covers it is left out of the strategist's signals. A query a page that is not an
    article ranks for (home, a tag page), or an article that does not cover it, stays.
  - **Content-gap rule**: a weak match (title and tags) is no longer a gap when the best page is an article in the top
    20 whose text covers the query. Such a query belongs to that article (the striking-distance rule, with its own
    thresholds). Beyond the top 20 it is still a gap.
- **Not changed.** Existing content ideas and recommendations (topic validation handles ideas already made); the
  keyword gaps view (clusters with no query in the top 15).

## D-164 The admin menu in two parts: Editorial calendar (content and SEO) and Admin settings; content settings only in the calendar (2026-12-04)

- **Why.** The owner's brief ("Refactor the admin UI so that all content-related settings live exclusively inside an
  Editorial Calendar section. Admin Settings must be a completely separate area"): Calendar, Posts, Keywords, Media,
  Pages, Comments and the SEO content tools together, open by default; Dashboard, Users, Billing, Appearance, Tools,
  General Settings and Practice apart, collapsed by default; no content creation, editing or SEO query tools there.
  The menu was one flat list of twelve groups (WordPress order since moks-cms #179), with the SEO pages under AI & SEO and the
  content settings in both Settings → Editorial calendar and the calendar's Settings tab (D-159).
- **Decision.**
  - `lib/admin-menu.ts` `MENU_SECTIONS`: two parts, each a heading that opens and closes its groups. **Editorial
    calendar** (open): Calendar (Calendar, Pipeline, Topics, Results; Review queue, Promotion; Content settings), Posts,
    Keywords (Keyword opportunities and its Striking distance, Content gaps and Cannibalization views as `?view=` links,
    Tracked keywords), Media, Pages, Comments, SEO tools (Content: Recommendations, Content audit, Internal linking,
    Content analytics; Traffic: Search performance, Visitor analytics, Page insights, SEO-AI reports; Authority &
    health: Technical health, Backlinks, AI visibility, Redirects). **Admin settings** (closed): Dashboard, Users,
    Billing, Appearance, Tools, AI & automation, Settings, Practice.
  - **AI & SEO is split.** Its SEO pages are the calendar's Keywords and SEO tools; what is left (CrewAI console,
    Flows, Runs, Crews, CrewAI reports, Categories, Skills, Configuration, ML models, Article index) is **AI &
    automation** under Admin settings: the SEO agent's machinery, not content work. The brief did not place it; this
    was my call, and moving it is one line per page in `MENU_PLACES`. The SEO agent module now owns three menu groups
    (`ai`, `keywords`, `seo`), hidden together while the agent is not set up, as AI & SEO was.
  - **Open and closed.** A part opened or closed is kept in the `admin_nav` cookie (`sections`), so the server draws it
    as it was left. The part holding the current page is open while the person is there; closing it there is allowed
    and remembered. A closed part shows the total of its badges. In the icons-only menu both parts are open.
  - **Content settings only in the calendar.** `CALENDAR_SETTINGS_CATEGORIES` (`editorial`, `content`): `settingsHref`
    and `settingsCategoryHref` for their sections give `/admin/calendar/settings?section=…` (so every form saves back
    there through `flash`), `/admin/settings/editorial|content` redirect there with their query (`calendarSettingsTarget`),
    and the Settings area (menu, overview, category list) does not list them; the overview says where they are.
    "Open in Settings" on Content settings is gone (it would open the same page). The forms, their storage and the
    registry are unchanged (D-106).
  - **The calendar's tabs** get an **SEO** tab between Results and Settings: its row is Keywords, Recommendations,
    Content audit, Internal linking and Content analytics (D-159 had them under Settings, but they are where content
    is planned from, not settings). Settings keeps Content settings, Content sources, Content topics and Profiles &
    playground. Tracked keywords shows the SEO row too.
  - **Planning against keywords.** A calendar item has a **target keyword** (`brief.primaryKeyword`, the field the
    planning crew (D-151), the writer and the publish checks already used): Add an item has a Target keyword field,
    the item's Brief can set or change it, the item shows it with a link to Keywords (`?q=`), and Keywords has **Plan
    in calendar** per query (`/admin/calendar?keyword=…`, the form starts with it). Draft new article now stores the
    query as the target keyword too. **Day view** beside Month and Week (`?view=day&day=`); a day's number opens it.
  - Labels that named a moved page ("AI & SEO → Flows", "→ Redirects", "→ Content sources"…) say where it is now.
- **Not changed.** Every page keeps its address (the Keywords page is still `/admin/keywords`; no redirect is needed
  because AI & SEO never had addresses of its own); roles (the layout still decides who sees what); `/admin` is still
  the Dashboard and where sign-in lands (Editorial calendar is the first part and open, Calendar its first entry);
  the admin bar; Appearance.

## D-165 A release restarts every Deployment, StatefulSet and DaemonSet in namespace jithendar (2026-12-04)

- **Why.** The owner asked that a moks-cms image build restart, in namespace jithendar, its Deployments, StatefulSets and
  DaemonSets, listed dynamically. Until now moks-cms told no site about a release (owner decision 2026-11-18), and a
  person ran jithendar.com's deploy and picked `restart: website` or `crews` from the last release's summary; from
  12-03 to 12-04 six deploys in a row said `website`, which left the SEO agent and its run pods on an old build for a
  day.
- **Decision.**
  - **Job `restart`** in `ci-moks-cms.yml`, after `publish` (so only once the new tags are public). It lists every
    Deployment, StatefulSet and DaemonSet in namespace `jithendar` from the cluster, not from a list in Git, restarts
    them and waits for each (`scripts/rollout-restart.py`, 5 minutes each). The ones whose containers run
    `ghcr.io/mrjithendar/moks-cms` restart first and must be ready before the rest restart: the web app applies the
    migrations the agent needs. Every release restarts everything, whichever images it built (the practice executor
    too). A paused Deployment, or an OnDelete StatefulSet or DaemonSet, is left alone with a warning.
  - **Access.** ServiceAccount `jithendar/github-ci-restarter` (jithendar.com `kubernetes/86-ci-restarter.yaml`): get,
    list, watch and patch Deployments, StatefulSets and DaemonSets, read pods, nothing else. Its token and the SSH
    tunnel secrets (`CONTABO_K3S_*`) are written into this repository by k8s-deployments → Contabo k3s CI access
    (`contabo-k3s/ci-access.yml`). Until they are, the job warns and stops; the release itself is unaffected.
  - **jithendar.com's deploy** restarts the same way after applying, and lost its `restart` input. The script is one
    file kept identical in both repositories; its tests are in jithendar.com.
- **Not in this decision.** `patch` cannot be narrowed to the restart annotation by RBAC, and no admission policy
  limits this token (ValidatingAdmissionPolicies took the Contabo API server down on 2026-12-01). moks-cms still applies
  no manifests: an image release does not change a site's configuration.
- **Superseded for moks-cms's release by D-167** (same day): a rolling update of the workloads that run its images, not
  a restart of the namespace. jithendar.com's deploy still restarts everything.

## D-166 Editorial calendar → Settings: one workspace with a vertical list of groups, no rows of tabs (2026-12-04)

- **Why.** The owner's brief: the Content Settings page had four levels of horizontal navigation (the calendar's tabs;
  Content settings / Content sources / Content topics / Profiles & playground; the groups; a tab per section) and
  settings were hard to find. Wanted: one settings workspace, a vertical secondary navigation, no nested horizontal
  tabs, every existing setting and behaviour kept, at most Editorial calendar → Settings → group → section.
- **Decision.**
  - `src/lib/content-settings.ts` is the one list of groups: the six headings of the Editorial calendar category
    (Topic discovery, Editorial planning, Article generation, Publishing & scheduling, Promotion, Reports & history)
    under "Editorial workflow"; Content & publishing, Content sources, Content topics and Profiles & playground under
    "Content". The settings groups take their sections from the registry (lib/settings-areas.ts), so a new content
    setting needs no navigation change; a test fails when a content setting has no group or two.
  - `/admin/calendar/settings?group=<id>` draws all of a group's sections one after the other (each section loads and
    saves on its own, as before). `?section=<id>` opens its group, scrolls to it and shows a saved form's message in
    it; `?tab=` (D-159) still opens a group. Content sources, Content topics and Profiles & playground keep their
    pages and addresses and are drawn in the same workspace (`ContentSettingsWorkspace`), not moved into the settings
    page, so their records, routes and APIs are untouched.
  - Navigation: from `lg` a sticky, independently scrolling list (13 rem, 15.5 rem from `xl`; labels wrap, never
    clipped) with the open group's sections under it as in-page links; below `lg` one `<select>`. It reuses the
    Settings area's nav styles and its unsaved-changes guard (`UnsavedChangesBoundary`, `useMayLeave`), which the
    calendar page did not have before: forms that report unsaved changes now make leaving a group ask first.
  - One heading per section: the page's, or none when the render draws its own (`SectionImpl.ownHeading`: the
    runtime-settings groups, the overviews, Image & video generation, Content fetching, Promotion, X topic spikes,
    AI alt text); a group of one section shows one heading for both. A test renders every content section and fails
    on a title drawn twice or an element id used twice.
  - Profiles & playground: writing profiles (with the A/B playground) then image profiles, one after the other; they
    were two tabs of one editor (`ProfileStudio` now takes a `kind`).
  - Without a group in the address the page opens on the first group with something to show; without the SEO agent its
    groups say why they are empty and link to its set-up.
  - Removed the Newsroom-era tab strip that `app/admin/(growth)/content/layout.tsx` drew above every /admin/content/*
    page (`ContentNav`: Content sources · Topics · Profiles & playground · Content analytics · Content flows ↗), a
    second row of tabs found during the browser check; its one link not reachable otherwise (Content flows) is a
    button on Content sources. `SettingsForm` in single-area mode (`only`, every section) no longer reserves 96 px
    under its save bar, which left a gap between stacked sections.
- **Not changed.** Every form, field, validation, API and store; the calendar's own tabs and the SEO tab's row; the
  Settings area; the groups' and sections' names (from the registry). Not invented: the brief's example sub-items
  (Keyword research, Trending topics…) were mapped onto the sections that exist (table in docs/ADMIN_MENU.md).

## D-167 A release is a rolling update of the workloads that run its images, not a restart of the namespace (2026-12-04)

- **Why.** The owner: "moks-cms should rolling update not restart". Under D-165 every release restarted all five
  workloads in namespace jithendar: the D-166 release (website only) also restarted the practice dispatcher and
  executor and the SEO agent, whose images had not changed. Each restart is a burst of new pods (KEDA scales the site on
  their boot CPU) and kills whatever the agent was running.
- **Decision.**
  - **Job `rollout`** (was `restart`) in `ci-moks-cms.yml`, after `publish`. It reads what `moks-cms:latest` and
    `moks-cms-runner:latest` are now, by digest, from ghcr.io, and runs `scripts/rollout-update.py`: list the
    Deployments, StatefulSets and DaemonSets in namespace `jithendar` from the cluster; set every container (init
    containers too) whose image is from one of those repositories to `<repository>@sha256:<digest>` with
    `kubectl set image`; wait for each (`rollout status`, 5 minutes). Changing the image is what rolls the pods, by the
    workload's own strategy (jithendar: maxSurge 1, maxUnavailable 0), and the Deployment's history now names the
    digest, so `kubectl rollout undo` goes back one release.
  - **Only what changed moves.** A workload running neither image (the practice executor) is not touched; neither is
    one whose live pods already run that digest (they pulled `:latest` after it was pushed, as after a jithendar.com
    deploy), so a website-only release leaves the SEO agent's pods alone.
  - **Both images, every time.** The job resolves both `:latest` tags whichever this release built: its concurrency
    group replaces a waiting job with a newer one, and the newer one must still bring the image the older was for.
    Resolving at run time also means a re-run never moves a workload back to an older digest.
  - **Order.** The web app's workloads first; the agent's only once those are ready (the web app applies the migrations
    the agent needs). If the web app is not ready, the agent is left as it is and the job fails; the old web pods keep
    serving (maxUnavailable 0).
  - **Access unchanged.** `jithendar/github-ci-restarter` already has get and patch on the three kinds and reads pods
    (`kubectl set image` is a patch; the pod check is a list). Checked with `kubectl auth can-i --as` and a server-side
    dry run of `set image` with a digest on 2026-12-04.
  - moks-cms's copy of `scripts/rollout-restart.py` is deleted; jithendar.com keeps its own for its deploy. The new
    script's tests are in `scripts/tests/` (standard library `unittest`, run by job `check`).
- **Not changed.** jithendar.com's deploy applies its manifests (`:latest`) and restarts every workload, as D-165 set.
  When it applies, the web app and the agent go back from `@sha256:…` to `:latest` (one more rolling update to the same
  image); the next release pins them again. The lab image has no workload (its pods are made per run).

## D-168 Editorial calendar → SEO: one workspace with a vertical list of views and tools, filters as chips, no rows of tabs (2026-12-04)

- **Why.** The owner's brief: the SEO pages under the Editorial calendar had three rows of navigation (the calendar's
  tabs; Keywords · Recommendations · Content audit · Internal linking · Content analytics; Keywords' eight views), and
  Recommendations' status and category were more rows of links. Wanted: a vertical secondary navigation, sticky on
  desktop, a select on phones, filters presented as a filter bar, nothing lost.
- **Decision.**
  - `src/lib/seo-workspace.ts` is the list: under "Keywords" the eight views of Keyword opportunities (All queries,
    Striking distance, Low CTR, Rising, New, Lost / declining, Cannibalization, Content gaps; their names and
    descriptions moved here from the page) and Tracked keywords; under "Content" Recommendations, Content audit,
    Internal linking and Content analytics. Every entry keeps its address; a keyword view's link keeps the page's
    filters and starts page, sort and view over, as the view tabs did. A test keeps the list in step with the views the
    page knows (`VIEWS`).
  - `components/editorial/SeoWorkspace.tsx`: the calendar's tabs (SEO open) and the list beside the page. The list is
    D-166's navigation made generic (`components/editorial/WorkspaceNav.tsx`, `WorkspaceLayout`): Content settings
    uses the same component, so both workspaces look and behave alike (sticky from `lg`, a `<select>` below, labels
    wrap).
  - The SEO tab's second row (`SEO_TABS`) and Keywords' view row are gone; `CalendarViews` has no second row at all.
    The open keyword view heads the content column with what it shows. The header buttons "Tracked keywords" and "All
    keywords" are gone (both are entries of the list).
  - Filters that narrow a list are a bar of chips above it (`components/seo/FilterBar.tsx`): Recommendations' Status
    (with counts) and Category (readable names, e.g. "Low CTR"), and Content audit's Collection (Articles / News, which
    were tabs; `?tab=` stays the address). Internal linking's sort links stay a sort control of its link graph.
  - The keyword table beside the list keeps its Query column readable (`min-w-40`, words break only when longer):
    it broke mid-word once the list took its share of the width.
- **Not changed.** Every filter, form, table, card, action (Generate now, Approve / Reject, evidence, Saved views,
  Export CSV), query, address and empty state; the menu's Keywords and SEO tools groups (D-164).
## D-169 Admin settings: one workspace with a vertical list of groups, each group's sections stacked; Integrations a compact directory (2026-12-04)

- **Why.** The owner's brief ("Refactor site-wide Admin Settings: unified vertical navigation & UX modernization"):
  Admin settings should be a dedicated workspace for global configuration with the same navigation and look as
  Editorial calendar → Settings (D-166), no nested horizontal tabs, a clear place for every existing setting, the two
  workspaces strictly separate, and every form, API, store and permission kept.
- **Before.** `/admin/settings` was an overview (pinned sections, collapsible category cards, a search);
  `/admin/settings/<category>?section=<id>` showed one section at a time beside a two-level sidebar (collapsible
  parent groups, quick filter, the open category's sections) and, below `lg`, a category select plus a row of section
  pills; a sticky section header over the form. Integrations: a grid of large cards with filter pills.
- **Decision.**
  - The categories are the groups (lib/settings-areas.ts; their ids, so every address, stay). Eleven, under three
    headings (`SETTINGS_GROUPS`): **Site & people** (General, Users & access, Billing & payments, Appearance & theme),
    **Connections & AI** (Integrations, Email & notifications, AI & SEO, Media & storage), **Security & operations**
    (Security & privacy, System & operations, Python practice). New: `appearance` (its `appearance` section came from
    General & appearance, now "General") and `security` (one read-only section). "Payments & bookings" is "Billing &
    payments". The brief's "Tools & utilities" is the Tools pages listed in System & operations, and its "System &
    infrastructure" is System & operations: the only settings that exist for either.
  - `/admin/settings/<category>` draws all of the category's sections one after the other, as D-166 does
    (`app/admin/settings/stacked.tsx`, shared by both workspaces); `?section=<id>` scrolls to the section and shows a
    saved form's message in it; the navigation lists the open group's sections (AI & SEO under its four headings).
    `/admin/settings` opens General (`?q=` fills the search); an unknown category opens General; old category
    addresses (`CATEGORY_ALIASES`), a section asked under the wrong category and the content categories redirect as
    before. A section the address names is drawn even when it has nothing to do (Move media).
  - One layout for every workspace: `components/editorial/WorkspaceNav.tsx` (D-168's `WorkspaceLayout`, which
    Editorial calendar → Settings and → SEO use): sticky list from `lg` (13 rem, 15.5 rem from `xl`), one `<select>`
    below, the unsaved-changes guard. It gains optional `search`, `footer` and sub-headings, unchanged for the
    calendar's workspaces. Admin settings adds the search over every section (name, group, description, keywords, field names from
    the user guide's settings reference; it replaces the overview's) and a footer pointing to Editorial calendar →
    Settings. The old `#tab-<id>` links still go to their section (`components/admin/OldTabLinks.tsx`).
  - Integrations is one compact list (`IntegrationDirectory.tsx`): a row per integration with its group's icon,
    state, what is missing and Configure / Test; Details (last check, webhook, credentials and access, used by) on
    demand; Find, State and Group filters as a search box and two selects. Configure opens the integration's form
    under its row at `?section=<id>` (only that form is rendered, and the states of the integrations it configures
    are checked fresh); a section that configures several integrations opens under the first; Close goes back. A
    test fails if a section of Integrations has no row.
  - Security & privacy (`sections/security.tsx`) shows what is in effect and links to where each is changed: the
    password rule, email verification, Turnstile, the sign-in rate limits and session lengths (fixed in code: now
    read from `lib/auth-policy.ts`, which `lib/auth.ts` uses too, so the page cannot drift from what is enforced),
    the last 24 hours of sign-ins (`securityOverview`), active API keys, MCP access, privacy requests, and where each
    retention is set. It holds no form.
  - Each section has one heading: `SectionImpl.ownHeading` now also marks the 20 Admin settings renders that draw their own; a group of one
    section whose own heading has the group's name shows it once. Billing & payments and System & operations end
    with their record and tool pages (`lib/settings-pages.ts`).
  - The menu's Settings group lists the eleven groups under the same headings; "All settings" is gone with the
    overview. Removed: `SettingsHub.tsx`, `SettingsDirectory.tsx`, `groupSettingsCategories`, the `pinned` flag.
- **Not changed.** Every form, field, validation, server action, API route, store and value; who may open Settings
  (admins); the Editorial calendar's settings and their workspace; the main menu's parts and groups; the Appearance
  editor (one draft with preview and Publish, its own vertical sections; Appearance & theme links into it); the
  credentials rule of D-154. AI & SEO stays in Admin settings as D-164 left it (whether its SEO intelligence sections
  belong in the calendar is the owner's call).

## D-170 Every SEO job runs as a CrewAI flow run, with the job's log lines in the run log and one trace (2026-12-05)

- **Why.** The owner (2026-12-05, after the first DataForSEO runs): "all jobs should run on crewai sitewide with logs
  and tracings". Until now only three SEO jobs (Search Console sync, GA4 sync, technical audit) and the flow-owned ones
  ran through CrewAI; the other eleven ran in the web worker's queue, visible only as a `seo_sync_jobs` row and stdout,
  in a trace of their own.
- **What.** This is the first step: the SEO jobs (`seo_sync_jobs`). The rest of the site's queued work (search
  submissions, RAG sync, report e-mail, alt text, content export, the backfills) follows in its own pull request.
  - Each SEO job has its own flow (`seo-agent/app/flows/jobs.py`, built by `_job_flow` like the first three):
    recommendations_flow, keywords_refresh_flow, outcomes_flow, retention_flow, drafts_digest_flow, auto_links_flow,
    link_check_flow, dataforseo_keywords_flow, serp_ranks_flow, backlinks_flow, ai_visibility_flow. Two steps: run_job
    (`POST /internal/seo-agent/jobs/run`, the web app runs `runSeoJob` as before: lease, row, metrics) and
    record_stats. **No model is called by the flows**; a job that calls a model itself (AI visibility, the optional
    recommendation suggestions) still does so in the web app. Every one is schedulable, listed and counted.
  - Who starts them (`src/lib/seo-intel/job-flows.ts` `startSeoJob`): while the agent is on, the web app's scheduler
    (`seoTick`) starts each due slot's flow from the owner's SEO settings, with `seo:<type>:<slot>` as the agent's
    Idempotency-Key (the same run comes back for the same slot, finished or not); Run now buttons (technical scan,
    recommendations, DataForSEO, broken links, AI visibility, sync now) start the flow and link to the run; the agent's
    own stale-data Search Console sync goes through gsc_sync_flow. The job types with built-in flow schedules
    (`FLOW_OWNED_JOBS`) keep those. No new schedule rows: the times stay the owner's SEO settings (no preset values).
  - **Nothing runs outside CrewAI when the agent does not answer**: the button says why, the scheduler logs it and asks
    again on the next tick. X topic spikes lost its fallback to the worker for the same reason. Without the agent
    (legacy mode) the worker's queue runs them all, as before.
  - Logs: the web app keeps the log lines a job writes while it runs (`captureLogs` in `src/lib/log.ts`,
    AsyncLocalStorage, at most 200 lines of flat, short fields) and `/jobs/run` returns them; the flow writes each into
    the run log at its own level ("web app: …"). Every call the agent makes inside a run carries `X-Flow-Run-Id`; the
    job row keeps it (`seo_sync_jobs.detail.flowRunId`) and the "seo job finished" log line says it.
  - Tracing: a scheduled or manual start is a span (`seo.job.start <type>`) whose traceparent the kickoff carries
    (D-147), so the run, in its own pod, continues it; the callback is already a span of the run's trace; the job is now
    a span of its own (`seo.job <type>`, with status, rows and error type). One trace from the button or the tick to
    the job's last write.
- **Not changed.** What each job does, its settings, lease, row, metrics and alerts; the queue and legacy mode; the
  flow-owned job types and their schedules; who may start a flow (`check_kickoff`).

## D-171 The site's queued work runs in CrewAI flow runs, one flow per kind, each job in the trace that queued it (2026-12-05)

- **Why.** The second step of the owner's "all jobs should run on crewai sitewide with logs and tracings" (D-170 did the
  SEO jobs). The queue's other kinds still ran in the web worker's loops, logged only to stdout, each in a new trace
  unrelated to the request that queued it.
- **What.**
  - Seven queue flows (`seo-agent/app/flows/queue.py`, one class per kind like the job flows), with no model call:
    search_submission_flow (`seo_submit`), rag_sync_flow (`rag_sync`), report_data_flow (`report`), report_email_flow
    (`report_email`), alt_text_flow (`media_alt_text`), content_export_flow (`content_export`) and seo_backfill_flow
    (`seo`: the Search Console / GA4 backfill slices, and any SEO job queued while the agent was off). Registered,
    schedulable (the worker starts them with triggered_by cron), described and counted.
  - **One run drains a kind.** While the agent is on, the worker's tick no longer runs these kinds; it starts a kind's
    flow when one of its jobs is due and no run of that flow is queued or running (`src/lib/queue-flows.ts`
    `startQueueFlows`). The run calls `POST /internal/seo-agent/queue/<kind>/next` until the kind is empty (at most 50
    jobs or 25 minutes, then the next run takes the rest). Each call runs one job through `runDueJobs` with a limit of
    one, so claiming, attempt counting, lock renewal, retry with backoff and failure are exactly the worker's; the
    answer says what happened (done, back in the queue, failed for good, taken over), how many still wait, and the
    lines the job logged, which the run writes into its log. A burst (ten posts saved at once) is one run and one pod.
  - A failed call ends the drain and is never retried by the flow, so a job is never claimed twice for one call; the
    job keeps its lock in the web app and the worker hands it back when the lock runs out. A site restore pauses every
    queue flow (the callback answers empty with the reason), as it pauses the worker's loops.
  - Tracing: `enqueue` keeps the current traceparent on the job (migration 0073: `job.traceparent`). The job's span
    continues that trace when the worker runs it (legacy mode), so the request that queued the job and the job are one
    trace; inside a flow run's trace it links to it instead. `job.flow_run_id` names the run that ran the last attempt.
  - Correction of D-170's "nothing runs outside CrewAI when the agent does not answer": that holds while the agent's
    status check finds it. When the check finds no agent (`orchestrator()` = legacy), the site is in legacy mode and the
    worker runs the SEO jobs and these kinds itself, as before; a refused or failed kickoff to an agent that is found
    still runs nothing in the worker.
- **Not changed.** What each job does, its payload, dedupe key, attempts and backoff; the worker in legacy mode;
  site backups (backup_flow follows them, D-108; restores and verifications stay admin actions in the backup loop),
  image and video generation (their flows, D-112), the legacy-only kinds (seo_draft, seo_verify, indexnow), and the
  ticks that decide when work starts (publishing, practice sweeps, the editorial pipeline, watchdogs, retention): they
  stay in the worker, since a pod per 30-second tick would only add start-up time.

## D-172 SEO review fixes: duplicates refused at go-live, edge blocks are one warning, stuck drafts released, empty GA4 syncs flagged (2026-12-05)

- **Why.** The owner's DataForSEO-powered SEO review of jithendar.com (2026-12-05), checked against production, found
  three pairs of live duplicate posts, 1,053 of 1,059 audit errors being Cloudflare 403s seen only by the crawler, 21
  drafts stuck in "generating" since Nov 21–30, GA4 data ending Nov 10 while every sync reported success, 1 of 96 posts
  with an SEO title, and two admin MCP keyword views returning the plain keyword list.
- **Duplicate posts.** A post duplicates another when, after `normalizeText` (case, accents, punctuation, spacing),
  their titles (title or SEO title) or meta descriptions (description or SEO description) are equal, and the other is
  published or scheduled and not in the trash. No similarity score, so no threshold (`src/lib/post-duplicates.ts`).
  - Going live (publish, schedule, create as published) is refused with 409 naming the existing address. An admin may
    publish deliberately from the editor ("… this copy anyway", audited as `duplicateOf`); authors and bulk publish
    cannot. Chosen over limiting the check to automated paths, because an admin publish most likely made the second
    copy live.
  - Machines are refused earlier: the API and file pushes (`POST /api/v1/posts`, `PUT …/by-path`) refuse a new draft
    too, and a push to an address that now redirects to a post answers 409 "moved to …". People's drafts only warn.
  - Editing a live post re-checks only a changed title or description, so existing pairs stay editable.
  - Automated publishing (D-148) holds the post (`validation_failed`) instead; it never overrides.
- **Edge blocks in the technical audit.** A 403, a 429 or a Cloudflare challenge on an internal URL is not a broken
  page: one `crawler_blocked` warning per scan (count, answers, sample) replaces the per-page and per-link errors, and
  links on a challenge page are not followed. 404, 410 and 5xx without a challenge stay errors. The AI crawler check
  reports such a refusal from the cluster as "can't verify" (warning for answer engines, info for training crawlers).
  No retry was added: the crawler has none to reuse.
- **Drafts left generating.** The agent's sweep (`FlowRunner.recover`, every minute) calls `POST /drafts/reconcile`,
  which moves an agent-owned draft from `generating` to `generation_failed` when no queued or running flow run names it
  and it has not changed for `SEO_FLOW_TIMEOUT_SECONDS + ORPHAN_STALE_MARGIN_S` (the bound the run sweep already uses).
  A failed kickoff in `requestDraft` releases its draft; a cancelled or timed-out weekly run releases the drafts whose
  child run never started. Legacy drafts (no thread) are out of scope.
- **Empty GA4 syncs.** A GA4 run that reads no landing-page rows stays `succeeded` (a new property may have none) but
  records `errorCode` `no_data` and a warning naming the GA4 measurement ID setting when it is empty; the integration's
  state becomes `no_data` (dashboard, Connections, Site health: degraded) until a sync reads data.
- **SEO titles.** Frontmatter `seoTitle` / `seoDescription` are applied on import and push only when the file sets
  them, so a file without them never clears the CMS's value. The Editorial crew may propose `seo_title` (≤ 60
  characters); it fills `post.seoTitle` only when the post has none, never replacing an editor's.
- **Crawler-facing lists** (sitemap.xml, /sitemap, the news sitemap, feeds, llms.txt) leave out the site folder's
  redirect sources and gone paths. The home entry already equals the home canonical (`https://jithendar.com`): the
  review's trailing-slash finding did not reproduce.
- **Admin MCP keyword views.** `cannibalization` and `gaps` return the admin page's data with paging; gap rows carry the
  head query's DataForSEO volume, difficulty and intent (the parent topic when it has metrics, else the highest-
  impression query that does; null otherwise), and "Asked on site" questions on the first page as untrusted text.
  `get_tracked_keywords` returns every stored Google result (10, not 5), titles as untrusted text.

## D-173 DataForSEO runs say why they wrote nothing, name who started them and show their cost; one backlink snapshot a day (2026-12-05)

- **Why.** The first runs of the three DataForSEO flows (2026-12-05 04:42Z) all ended "done": Keyword volume and
  difficulty and Live Google ranks wrote 0 rows with no reason anywhere (nothing stale; no tracked keywords), Data sync
  named `seo-agent` instead of the admin who pressed Run now, the runs list said "no model calls" for a backlinks run
  that cost $0.05, and a second Run now stored an identical backlink snapshot 76 minutes after the first, so gained and
  lost compared with an hour earlier.
- **Nothing to buy is a note, not silence.** Following D-172's GA4 `no_data`: `dataforseo_keywords` with no stale query
  stays `succeeded` with `errorCode` `up_to_date` and a note (how many metrics are stored, the day the oldest fall due
  again). `serp_ranks` with no tracked keyword is `skipped` / `no_tracked_keywords`, like AI visibility's `no_prompts`;
  it buys nothing either way. Data sync shows such notes in grey (red stays for failed runs, amber for partial).
- **Run outcome.** A job flow whose job succeeded with a note ends with the note's code as its outcome ("up to date",
  "no data") instead of "done"; the runs list and the run page show the note (outputs.result.error, only for job
  flows: their result carries the job's correlation id).
- **Actor.** `POST /jobs/run` writes the flow run's actor (`seo_flow_runs.actor`) on a manual job's row; scheduled
  runs, and a run whose actor cannot be read, stay `seo-agent`. Chosen over sending the actor in the request: the run
  id the agent already sends is enough, and the agent needs no change.
- **Cost.** `/jobs/run` returns `costUsd` (the job's `detail.costUsd`); the flow keeps it in `outputs.result`, says it in
  the log, and the runs list shows "API $0.05" when the run made no model calls. It is not added to the run's
  `cost_usd`, which counts model spend only (budgets and the console's usage read it).
- **One backlink snapshot per UTC day.** A second backlinks run on a day still buys (a person asked for fresh data) but
  replaces that day's earlier snapshot, so gained and lost compare with the last different day. Refusing the second run
  was rejected: Run now would silently do nothing, and the cost is small.

## D-174 Topic discovery says why a source found nothing; scheduled runs recorded as scheduled (2026-12-05)

- **Why.** The owner asked (2026-12-05) "as of now Topic discovery coming from twitter only right?". Not so, but
  the runs could not show it. X had made no request since 2026-12-04 08:53 because Topic discovery had no searches and
  no places, and "Also search the X topic spikes topics" was off (14 topics in X topic spikes). Search Console gaps had
  given 0 in every run because the site's 317 queries never form a cluster with 50 impressions in 28 days that ranks
  below 15. A gaps failure would also have shown as 0 (`contentGaps(...).catch(() => [])`). Every run row said
  `manual` / `seo-agent`, though most came from the schedule.
- **Notes, not silence** (as D-173 does for DataForSEO jobs). A source that is on and finds nothing records one
  sentence: the run log line (`discovery_source_empty`) and `detail.notes` on the run's `seo_sync_jobs` row, per source
  (`x`, `news`, `gaps`, `ideas`). Topics → Discovery runs and Settings → Topic discovery → Runs show them. A source the
  owner switched off gets no note (that is a choice, not a finding).
- **Where the reasons come from.** The plan now says whether the spike topics are used and how many there are
  (`x.useSpikeTopics`, `x.spikeTopics`) and how many content sources are on (`news.sources`). seo-signals returns
  `notes` (gaps: `keywords.ts contentGapsEmptyReason`, the closest cluster's numbers and where the minimum is set;
  ideas) and `errors`. The agent keeps an older web app's answers working: a missing field means no note.
- **A gaps failure is an error.** It goes to the run's errors, so the run ends `partial` with the message, instead of 0.
- **Trigger and actor.** `/finish` reads `seo_flow_runs` by the run id. A `cron` run is `schedule` / `seo-agent`; any
  other is `manual` with the run's actor (as D-173 does for job flows); an unknown run stays `manual` / `seo-agent`.
- **Not in this decision.** New sources (DataForSEO trends, Google News, keyword ideas), and any change to the gap
  minimum or X settings: those are the owner's.

## D-175 Specialized agents in three logical crews, LiteLLM tiers, Langfuse as an option (2026-12-06)

- **Why.** Phase 3 of the editorial CrewAI plan (owner, 2026-12-06): reusable specialized agents for the workflows of
  the later phases. The Editorial Intelligence crew has five agents, the Visual Quality crew one and the Performance
  Intelligence crew one, on the LiteLLM tiers `cms-primary`, `cms-fast` and `cms-vision`, with Langfuse tracing.
- **Agents, not crew runs.** A workflow runs one agent per step (`run_agent`), so no step pays for agents it does not
  need. The crews are groupings in the catalogue (`app/agents/catalogue.py`), not services or fixed pipelines. Ranking,
  scheduling, database writes and publishing stay in deterministic Python.
- **Same runtime as the other crews.** A crew agent runs through `crews/common.py`, so the LiteLLM adapter, the tool
  allowlist, skills, the token cap, the wall clock, cancellation, spans and metrics are the existing ones, not copies.
  The Visual Auditor is one structured call, because a CrewAI agent cannot send images to the model.
- **New crew keys.** `editorial_intelligence`, `visual_quality` and `performance_intelligence`. Reusing `editorial` or
  `visual` would hand these agents the older crews' skills and per-agent models.
- **Tiers on the current aliases** (owner, 2026-12-06, after the Phase 1 audit's D-2). `cms-primary`, `cms-fast` and
  `cms-vision` are logical roles. By default primary and vision resolve to `LITELLM_MODEL` (`cms-claude-sonnet-latest`)
  and fast to `LITELLM_MODEL_FAST` (`ops-claude-haiku-latest`). `CMS_MODEL_*` can point a tier at another alias and
  `SEO_CREW_MODELS` one agent. Rejected: new LiteLLM aliases named `cms-*`, which would make every agent call fail with
  `model_access` until they were added by hand.
- **Replace, not wrap** (owner, 2026-12-06, the audit's D-10, for the agents). Five of the seven agents do jobs older
  agents do (`editorial.researcher/writer/reviewer/seo_editor`, `planning.planner`, `topic_validation.reviewer`). These
  agents become the editorial agents. Each later phase switches its flow over and retires the older agent in the same
  phase, so there is never a second live path. The older skills that name `editorial.*` must be re-pointed to the new
  keys when their agent is retired.
- **Timeouts and retries are the owner's numbers.** Per agent they come from `CMS_AGENT_TIMEOUTS` and
  `CMS_AGENT_RETRIES`. Without them, the crew time limit and one retry apply, as CrewAI's own `max_retry_limit` does.
  Only a transient failure is retried.
- **Failures are results.** `run_agent` returns a failed result with an error code. A budget refusal still raises (as a
  `BudgetExceeded`), so a flow pauses as it does for every crew.
- **Honest sources by code.** A source the agent was neither given nor fetched is removed from the strategist's evidence
  and from the researcher's sources and facts. The strategist always answers once per topic: a skipped topic is `held`.
- **Langfuse as an option (D-51 stays: not deployed).** An extra OTel span processor sends only agent executions and
  their subtree to Langfuse's OTLP endpoint, without the Langfuse SDK and with metadata only. Off unless all three
  `LANGFUSE_*` settings are set.
- **Not in this decision.** The workflows that call these agents and the retirement of the older agents (the later
  phases), the Admin's crews catalogue and editor for them (they are not in `crews/config.py`'s registry yet), and the
  Grafana panels for `seo_agent_*`.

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

## D-177 A skill registry of versioned SKILL.md packages beside the admin's skills (Phase 4, 2026-12-06)

- **Why.** The owner's Phase 4 brief: a reusable skill registry for the CrewAI agents, with ten skills, each a SKILL.md
  with fixed sections, assigned to the seven Phase 3 agents (PR #334), with discovery, registration, loading,
  validation, versioning, activation, dependencies, execution metadata, audit history and missing/invalid detection;
  assignments configurable without changing agent code; only the skills relevant to the task; the exact version per
  execution; agents unable to change their own skills; no admin UI yet; no crew per skill.
- **Beside D-96, not inside it (owner's choice, 2026-12-06).** The Phase 1 assessment recommended extending
  `seo_agent_skills` instead (one store). Asked, the owner chose the file registry: the shipped skills are
  code-reviewed, semantically versioned packages; the admin's own skills stay live-editable in the admin. This is the
  split D-96 already had (defaults in code, admin skills in the table). Both go through the same injection
  (`crews/skills.py select`, activated CrewAI skills in the cached system prompt) and the same per-agent limits. Next
  step for one home for built-ins: move the 25 D-96 defaults into packages.
- **CrewAI's own API.** crewai 1.15.41 implements the Agent Skills standard (`crewai.skills`): the registry parses with
  `load_skill_metadata` / `load_skill_resources` and `SkillFrontmatter`, and hands agents `Skill` objects at
  INSTRUCTIONS level through `Agent(skills=…)`. Our fields go in `metadata` (`version`, `task-kinds`, `requires`,
  `owner`), as the standard allows. Not used, for the D-96 reasons: progressive disclosure (`load_skill` tool outside
  the allowlist, the model may skip a skill) and registry refs (downloads at run time).
- **Packages in `seo-agent/app/data/skills/`.** The runner image copies only `app/`, and flow runs execute in their own
  pods (D-114). References (`references/*.md`) are appended to the instructions: the agents have no file tool.
  `scripts/` and `assets/` are refused (no code execution, D-57).
- **A version means one text.** `skills.lock.json` holds each skill's version and the sha256 of its files; a mismatch
  refuses the skill in CI and at run time, and the lock command refuses a changed skill whose version was not raised.
  The service also records every (name, version, sha256) it ships (`crew_skill_versions`): a version first seen with
  other files is refused. Files are re-hashed before every run (tampering after load is refused and audited).
- **One way to get skills.** `SkillRegistry.skills_for_run` (registry plan + admin skills, shadowing) is what
  `run_crew` and the Visual Auditor's vision call (`agents/runner.py`, D-175) use; both record with the same rows.
- **Assignments are data.** `skill_assignments.yaml`: profiles (one per agent job) bound to `<crew>.<agent>` keys,
  with skills in order and optional version pins. A profile's skill must have its dependencies in the same profile, so
  a dependency never reaches an agent that was not given it. The file is checked against the per-agent limits when
  read. Only #334's agents are bound; the older crews keep only admin skills until bound.
- **Relevant to the task.** Run tags `task:<kind>` narrow each profile to the skills for those kinds plus what they
  require. No `task:` tag means every assigned skill: a caller that does not tag never loses skills silently. An
  unknown kind is ignored with a warning, for the same reason (three later phases first guessed kind names).
- **Activation is runtime state, not a file edit.** `crew_skill_states` (no row = active), switched through the
  agent's internal API with an actor and reason, audited in `crew_skill_audit`. Unreadable states in a process that
  never read them: registry skills are left out of the run (a switched-off skill must not come back during a database
  hiccup); after one read, the last known states are used.
- **The agent's own tables, no web migration.** Created at start-up by the service like `seo_agent_settings`; the web
  app does not read them yet, and the future admin page will go through the internal API, as Admin settings does.
- **Execution record.** One `crew_skill_executions` row per crew run × agent × skill considered (loaded with version
  and sha256, skipped, failed, with the reason and the run's status); admin skills too. Written after the run; a
  cancelled run writes it in the background; a failed write never fails the run.
- **Not now.** The admin page; moving the D-96 defaults; retention for the execution rows.

## D-178 Topic discovery, validation and scheduling as three flows: find_content_topics, validate_calendar_topic, schedule_topic (2026-12-06)

- **Why.** Owner brief "Phase 5: topic discovery, validation and editorial scheduling" (2026-12-06) and the owner's own
  note (redesign, delete unused flows; find → validate → schedule, valid and invalid tabs). Owner answers: the discovery
  schedule is literally every minute (each run is a pod, D-114); the three old flows are replaced and deleted; DataForSEO
  is a source with a seed list, off while empty, on the shared monthly budget; the PR follows Phases 2–4.
- **Replaced and deleted.** `editorial_discovery_flow` → `find_content_topics_flow`; `topic_validation_flow` and the
  research part of selection → `validate_calendar_topic_flow`; `editorial_selection_flow` → `schedule_topic_flow`.
  Deleted with them: `topic_planning.py`, the Editorial planning and Topic validation crews and their two built-in
  skills, the callbacks `/editorial/ranking/score|plan` and `/editorial/validation/topics|result`, the web's TS scorer
  (`ranking-score.ts`) and `POST /api/admin/editorial/ranking/score`. Migration 0075 removes their schedules and
  catalogue rows; a schedule of the old selection flow now starts `schedule_topic_flow`.
- **One topic table, two statuses.** `seo_topic_candidates`: `status` new (was discovered) → scheduled, or rejected /
  routed / expired (`selected` goes); `validation_status` new / valid / invalid / held / failed. `title` and `summary`
  stay the original words; the validator's improved title, description, angle, audience and keywords sit beside them
  with its score, explanation, evidence and model metadata. Old rows: scheduled → valid; rejected, routed → invalid;
  researched-valid → valid; the rest are validated again.
- **Discovery** runs every minute; each source (X, DataForSEO, content sources, Search Console gaps, content ideas) has
  its own rate limit (the owner's interval; empty = every run, DataForSEO only with an interval) and failure back-off
  (1, 2, 4 … minutes, at most 6 hours) in `seo_discovery_sources`, so one failing source never stops the others.
  Ingestion is idempotent per source item (`seo_topic_source_items`); a repeat of an open calendar entry or a recent
  article, or a topic the site covers, is dropped. A run that asked nothing leaves no history row. It never
  validates, ranks, schedules or drafts.
- **Validation** uses the Phase 3 Editorial Strategist (D-175, tier cms-primary, which resolves to the service's alias)
  with the Phase 4 skills (content-research, seo-content-optimization; D-177). Claims are atomic (`FOR UPDATE SKIP
  LOCKED`) with a 30-minute lease; failed topics are retried after 15 min × 2^(attempts − 1), held ones after a day, at
  most three attempts. The Search Console facts are always evidence; D-161's rules apply on top only when the owner
  switches them on. A crash or timeout is `failed`, never a pass; evidence keeps only URLs the agent was given or
  fetched; search metrics come from the sources, never the model.
- **Scheduling** is deterministic Python (`app/topic_ranking.py`) with the brief's fixed weights (SEO opportunity 25,
  trending 20, audience 20, freshness 15, intent 10, editorial priority 10), log-scale normalisation against the batch,
  freshness half-lives (24 h news, 14 days evergreen) and duplicate penalties. These weights and half-lives are the
  brief's and documented constants, not settings; the owner keeps category priorities and a cap below five. At most
  five topics per run, claimed atomically; slots under the publishing settings count dated calendar entries too, so
  no two topics share a slot. Unselected topics stay valid. Nothing is drafted: the old plan callback started writing at
  once; now writing starts at the preparation lead (editorialTick) or by a person, until Phase 6.
- **Chain on the workflow engine (D-176).** Event triggers: validation after a discovery run that left topics waiting,
  scheduling after a validation run that left valid ones (not after a person's single Validate). The web app reports
  no pending topic while a validation run holds live claims, so an every-minute discovery queues at most one
  validation run. Discovery and scheduling are declared retryable (idempotent); scheduling has no model or moks-rag
  credentials.
- **UI only where needed.** The Topics view gets tabs by validation status (New, Valid, Invalid, Held, Failed, On the
  calendar, Rejected) and Validate / Schedule / Add anyway; Topic discovery gets the DataForSEO seeds, per-source
  intervals and source state; Topic ranking shows the fixed weights; Topic validation loses its research switch.
- **The topic model (D-156)** now trains over the six factors against the fixed weights; it is reported, never used to
  rank (the brief asks for deterministic ranking).
- **Fix (after #340/#342).** Live runs revealed that all-`null` default intervals left `next_due_at = NULL` and ran every
  source every minute. `DEFAULT_DISCOVERY_SETTINGS.intervals` now defaults to `news: 60`, `ideas: 60`, `x: 360`,
  `gsc: 1440`, `dataforseo: null`; `merge()` applies those defaults when legacy saved settings omit `intervals`; an
  explicit `null` interval is now skipped on scheduled runs (still runnable via manual Run now for non-paid sources);
  and existing `seo_discovery_sources` rows with `last_attempt_at` and `next_due_at IS NULL` respect the effective
  interval immediately. `discoverySeoSignals` now excludes `seo_content_ideas` already recorded in
  `seo_topic_source_items` (`source = 'content_idea'`) with an explicit note when all waiting ideas were already
  imported. `desk.ingest()` and `find_content_topics.news()` short-circuit empty `dedupe`/`classify` (and empty
  `news_runs`) when no content sources are due and no unclustered/stale-embedding backlog exists, and empty `news` runs
  do not advance `last_success_at`. `find_content_topics.dataforseo()` now records its skip reason via `_note()` as well
  as `_skip()`. Every-minute scheduled pod dispatch stays unchanged pending owner confirmation of the pod-churn vs.
  `pendingValidation` recovery trade-off.

## D-179 Research, drafting and images as three flows: content_research_agent, draft_topic, add_images_to_draft (2026-12-06)

- **Why.** Owner brief "Phase 6: research, article drafting and image generation" (2026-12-06). Owner answers: a
  switch with rollback (Editorial calendar → Settings → Research checks → Research first, off by default;
  `new_article_flow` stays for Improve, regenerate and rollback until Phase 10); the drafting flow does its own
  research when it runs (at drafting time), not when a topic is scheduled. The owner's own note (Work/content.txt):
  when schedule_topic finishes, draft the scheduled topic (status drafting), add a featured image and diagrams, check
  the facts in the lab, and schedule only once the facts pass.
- **The switch.** `editorial_research.researchFlows` (setting `editorial_research`, beside the source minimums).
  On: a calendar draft (`runEditorialCrew` with trigger `calendar`) starts `content_research_agent_flow` in place of
  `new_article_flow` (`draftingFlow` in `lib/seo-agent/orchestrate.ts`); every other trigger (Improve, regenerate,
  a person's Generate draft from the editor) still runs `new_article_flow`. Off again: the next draft goes the old
  way; briefs, drafts and images already made stay.
- **Drafting after scheduling.** With the switch on, `scheduleCommitCallback` (D-178) drafts each entry it just
  scheduled through `draftIfScheduled`, the same path as picking a date: at once, or at its preparation time when the
  owner set a lead, and held back while paused with "also stop writing and images". The item becomes `drafting` with
  its CMS draft post. Off: as D-178 left it (preparation lead or a person). A draft that does not start never undoes
  the scheduling; schedule_topic_flow logs which entries started.
- **content_research_agent_flow** (`seo-agent/app/flows/content_research.py`): load → gather (moks-rag `seo_intel`
  and site articles, best effort; stored search data from `POST /editorial/research/search`, never a live paid
  DataForSEO request) → research (Phase 3 Editorial Researcher, tier cms-primary, skills content-research and
  fact-checking) → store (`POST /editorial/research`). The brief (`seo_editorial_research`, one row per run, upsert on
  `run_id`) has topic and scope, search intent, summary, findings, claims with evidence and source ids, sources (URL,
  title, publisher, date, reliability, kind), conflicts, gaps, a suggested outline, internal links (published paths
  only), the model and a timestamp. Nothing is invented: the agent's post-processing drops every URL it was not given
  or did not fetch; the web app keeps http(s) URLs and published site paths, never marks a claim without a source
  verified, and stores the brief `insufficient` when the owner's minimum of independent sources (D-152) is not met.
  Insufficient or failed stops the item ("Research insufficient: …") and nothing is written.
- **draft_topic_flow** (`app/flows/draft_topic.py`): reads the latest brief (`GET /editorial/research/{id}/latest`;
  none → `research_failed`), the Phase 3 Content Writer (cms-primary; skills editorial-writing,
  seo-content-optimization, internal-linking, image-seo) writes from the verified claims and the brief's sources only,
  then a deterministic check (CMS lengths, slug form, focus keyword, allowed content type, sources where the type needs
  them), the lab check, and the web app's usual validation; one more attempt with the problems, then
  `generation_failed`. **Lab check** (the owner's "use lab and check facts"): the writer is given the Editorial crew's
  lab instructions and marks safe commands with `verify="sandbox"` / `verify="k3s-ro"`; each runs in the ephemeral
  lab (the step new_article_flow has, now shared in `app/flows/lab_verify.py`). A command that fails is a fact-check
  flag of severity error on the draft, so the pipeline's validation stops the item at `validation_failed` and it is
  never scheduled until a person fixes it; once validation passes, the publishing policy schedules it for its date. The document
  has H1, SEO title, meta description, slug, focus and secondary keywords, excerpt, body, Open Graph title and
  description, canonical URL and schema.org type (derived), content type, suggested category and tags, source
  references (a subset of the brief's sources) and `topic.original` / `topic.improved`. `save_draft` records
  `seo_drafts.research_id`.
- **Hand-off** (`lib/seo-intel/handoff.ts`): a draft with a research id fills only empty fields of the post (focus
  keyphrase, social title and description, sources, tags; the excerpt as description when it fits 50–160) and a
  content type only when the collection allows it and its sources are there. It never writes the canonical URL or the
  category (a suggestion in the draft only). No cover job here: the images flow makes the cover.
- **add_images_to_draft_flow** (`app/flows/draft_images.py`, web `lib/editorial/draft-images.ts`): plan (cover, then
  diagrams and illustrations in section order from the owner's Images in drafts settings; images already in the body
  recorded as `inline_image`) → follow (settle every 15 s until nothing is being made) → finish (`images_ready`,
  `images_partial`, `images_failed`). It reuses the site's image generation: the cover and illustrations through
  `image_generation_flow` (the editor's one-click requests), technical diagrams as infographics drawn by the site
  (their spec is kept as `diagram_source`, editable). Not draw.io: the site has no draw.io generator or renderer; the
  owner's note asks for draw.io diagrams, which stays open. Each row of `seo_draft_images` keeps filename, alt, title,
  description, caption, asset type, credit, post and position, section, width, height, file size, MIME and generation
  metadata (job, model, prompt, purpose). Alt text is the one the librarian wrote from the finished image; alt text
  that is empty, too long, starts "image of" or reads like a keyword list is flagged (`alt_issues`), and an
  illustration with no alt text is not put in the draft. The owner's limit on generations at once makes the next
  image wait (`requested`, no job, "Waiting to start: …") instead of failing; it is asked again on the next settle.
  Nothing is published or scheduled.
- **Recovery.** The editorial tick follows a research draft's images (`checkDraftImages` in `pipeline.ts`): it waits
  for the images flow while one is queued or running, or for 10 minutes after the draft when none started, then plans
  the images itself; failed rows can be asked again (Retry images on Editorial calendar → Pipeline); only the cover is required to move
  on, as on the Editorial crew's path. Under D-184's pause with "also stop writing and images" nothing is planned or
  started (the plan and settle callbacks check it too, and the flow ends `images_held`); finished images are still
  placed, and the tick plans the rest after Resume.
- **Chain on the workflow engine (D-176).** Event triggers: `draft_topic_flow` after a research run with outcome
  `research_complete`, `add_images_to_draft_flow` after `draft_ready`. None is retryable (each calls a model or starts
  jobs). Credentials: research {llm, rag}, draft {llm}, images none.
- **Admin.** `GET /api/admin/editorial/calendar/{id}/research` (latest brief and history) and `…/images` (the draft's
  image rows); Retry images works on both paths. Migration 0076 (+ rollback) adds the two tables and
  `seo_drafts.research_id`.

## D-180 Article quality validation: one check run per post version, agent checks unverified until they report, a person approves (Phase 7, 2026-12-06)

- **Why.** The owner's Phase 7 brief: one shared validation service for content, SEO, images and workflow; a
  `visual_auditor_flow` on the Visual Auditor (cms-vision, image-seo + technical-diagram-review) that inspects the actual
  image files; the Editorial Quality Reviewer; mandatory failed or unverified checks block approval; human approval
  mandatory; manual correction and re-audit; no publishing in this phase.
- **One service, three sources.** `src/lib/editorial/quality/`: a fixed, versioned catalogue of checks (`checks.ts`,
  `quality-v1`), each with a category, mandatory or advisory, and its source: the web app's rules (pure functions over
  facts read from the database, `facts.ts`), the Visual Auditor or the Editorial Quality Reviewer. The agents only read
  and judge (D-175); deterministic code turns their output into check statuses on the web side, so the rules for
  "failed" and "unverified" live in one place and are tested on plain objects.
- **A check run is about one version.** `seo_quality_runs.content_hash` hashes the post's fields and every image it
  shows (src, alt, caption, credit, size). Results and approval are about that hash: an edit makes them stale
  (`qualityGate` status `stale`), approval of an earlier version never carries over, and the workflow check says so.
  A newer run of a post cancels its running one; a late result of a cancelled run, or from another flow run than the one
  the run started, is refused (409). Each flow's report is a D-184 step (`SeoFlow.once`), so a retried attempt of the
  same flow run gets the first stored answer back instead of that 409.
- **Unverified is the default, not passed.** A source that cannot start (agent off, kickoff refused), whose run ends
  without reporting (failed, cancelled, timed out, out of budget, lost: the worker tick asks the agent), or whose model
  failed, gets every one of its checks as unverified. A mandatory check with no result at all counts as unverified.
  Mandatory failed or unverified → `blocked`. The agent flows catch a budget refusal and report it rather than pausing:
  a check run must not wait on a budget a person may never raise; Check again starts a new one.
- **The actual files.** Run pods have no storage credentials or internet (D-114), so the web app serves each image as a
  downscaled JPEG (the media reviewer's size, `REVIEW_SIDE`), SVG and GIF rendered. Infographics are drawn by the site
  (D-141), so their stored image is the rendered preview the auditor sees; there is no page screenshot in this phase.
  One image per vision call, with its alt text, caption and the text of its section, so a failure costs one image's
  result, not the run's.
- **One new state, failures reuse `validation_failed`.** `ready_for_review` between `images_generated` and
  `content_validated`. Blocked runs reuse `validation_failed`, which the tick already re-checks after the post is saved:
  that is the manual correction → re-audit loop. An edit while waiting for review or after approval sends the item back
  to be checked, and so does an item that reached `content_validated` before the gate was switched on: with the gate
  on, nothing reaches the publishing policy without a person's approval. Approve (a person) records approver, time and note on the run, an event and an audit row, and moves
  the item to `content_validated`; the owner's publishing policy then applies unchanged.
- **Off by default.** New pipeline behaviour behind a setting (`editorial_quality.enabled`). The owner's Phase 8 choice
  (approval required at release) is a separate decision; turning this gate on is a one-click setting. With the gate off,
  items waiting for review go through the D-148 validation instead. The D-184 pause ("also stop writing and images")
  does not hold checks back: a check writes nothing on the post (it does call the vision and review models).
- **No preset limits.** Minimum image size, maximum file size and duplicate similarity are the owner's settings, empty
  = not checked (sizes still reported, the closest post still named). An upload with no credit or source is
  `image_attribution` unverified: the site cannot know its right to use it.
- **Not now.** Page screenshots of the rendered article; applying a suggested alt text (a person does it in the media
  library); publishing (Phase 8 reads `qualityGate`).

## D-181 Calendar publication through publish_flow, seven publication requirements, a person's approval, and five lifecycle fields (Phase 8, 2026-12-06)

- **Why.** Owner brief "Phase 8: publication pipeline and editorial lifecycle enforcement" (2026-12-06): publish_flow
  publishes calendar posts only when they are eligible, idempotently and verified; five independent lifecycle fields
  with valid transitions and history; "do not weaken any previously implemented quality or approval requirements".
  Owner answers: a new setting **Require a person's approval to publish**, on at release, which the owner may switch
  off; and every calendar item needs validation (valid, or a person's override with a reason), news and person-added
  items included.
- **Seven requirements, one check** (`lib/editorial/eligibility.ts`): validated topic, complete article, quality checks
  (the existing `publishIssues`, plus Phase 7's `qualityGate` when Quality review is on), visual audits (Phase 7's
  `visualAuditGate`: the image checks; one failure is reported once, under 3 or 4), a person's current approval, a
  confirmed and due schedule, no other publication. Run when a person schedules or publishes a calendar post (their save is
  their approval), when the automation would schedule, at the publish tick, at the claim and at the publish. Reasons
  are words with their requirement and kind: wait (stays scheduled), hold (back to draft, `validation_failed`, as
  D-148), refuse (back to draft).
- **Approval** is an admin signed in as themselves (email label; never the automation label, a flow, the SEO agent or an
  API key), bound to `editorial_content_hash(post)` and to the approver still being an admin. A person's Schedule (D-94)
  stays an approval; existing person-scheduled posts keep theirs (backfill, admins only). Under "Fully automated" an
  item now waits at Validated for an approval before it is scheduled (with the setting on). The review queue's Approve
  & publish (D-147 crew articles) is the approving admin's approval. **One approval for both reviews:** Approve in
  Pipeline → Publication on an item waiting in the quality review (D-180 `ready_for_review`) runs `approveQuality` first
  (refused with the failures unless every mandatory check passed on this version), and an admin's Approve in the
  quality review records the publication approval too (source `quality`); an API key's approves the checks only.
- **publish_flow calendar mode.** The web tick records an attempt (`seo_publications`) and starts publish_flow with
  only its id (trigger `publication`, `POST /editorial/publications/{id}/start` on the agent); the flow claims,
  publishes and verifies through web callbacks that check eligibility again. Nothing else can start it with that
  trigger (`check_kickoff`, `FlowSpec.admits`, the generic kickoff takes cron/manual only, MCP cannot). The web app owns
  every post write (pods have no internet, D-114). Without the agent, or when an attempt was lost, the web app claims and
  publishes itself. Idempotency: one attempt in progress per item and one published row per post (unique indexes);
  the publish commits the post and the attempt together; a repeated publish replays its result; leases (10 min
  pending, 5 min claimed) are recovered by the editorial tick. Verification: status, canonical (the post's override),
  indexable, title, meta description and og:title, JSON-LD; a final failure audits and alerts, the post stays
  published.
- **Lifecycle.** `topic_state`, `validation_state`, `draft_state`, `asset_state`, `publication_state` derived from facts
  (pipeline state, post, candidate validation, approval, attempts) by one function, stored with a compare-and-set,
  every change in `seo_lifecycle_events` (out-of-order changes recorded and counted, never blocked: the facts win).
  The calendar date (topic `scheduled`) and the publication (`publication_state`) are separate. People's actions in
  Pipeline → Publication: approve, reject (reason), mark topic validated (reason), retry, cancel (before publishing
  starts), check the live page; transitions the table does not allow are refused in words.
- **Validation source.** `seo_topic_candidates.validation_status` (D-178); `processing` while a validate run holds it.
  Items with no valid candidate (news topics, items a person added, items from before D-178) need a person's override.
- **Asset state follows the visual audit**: running while a check run is open, blocked when a mandatory image check
  failed or is unverified on the current version.
- **Not done here.** Unpublishing stays in the post editor (a published publication never moves again in the
  lifecycle).
- Migration `0078_publication_lifecycle.sql` (needs 0075's `validation_status`; adds `publication` to
  `seo_flow_runs_triggered_by_check`, keeping 0074's list); rollback `src/db/rollback/0078_publication_lifecycle.down.sql`.

## D-182 Performance intelligence: seo_strategist_flow and content_performance_audit_flow, recommendation-only (Phase 9, 2026-12-06)

- **Why.** The owner's Phase 9 brief: an SEO strategy workflow and a content performance audit workflow on the
  Phase 3 agents (D-175) and the existing SEO integrations, recommendation-only, with actual metrics kept apart from
  estimates and missing data. Details: [PERFORMANCE_INTELLIGENCE.md](PERFORMANCE_INTELLIGENCE.md).
- **Task variants, not new agents.** #334's SEO Strategist and Content Performance Analyst are per-article, draft-time
  agents on `cms-fast`. The brief asks for site-wide strategy on `cms-primary`, and for classification on `cms-fast`
  with deeper analysis on `cms-primary`. A variant (`dataclasses.replace` of the catalogue spec) changes only the task,
  schemas, tools and tier, and keeps the agent's key. Its skills, `SEO_CREW_MODELS` entry, timeouts and metrics stay
  the agent's. `run_agent` now also accepts an `AgentSpec` and refuses one whose ref is not in the catalogue.
- **A basis on every number.** Each number is marked `actual`, `estimate` or `missing`, in the agent's input, the
  stored report and the recommendation evidence (`seo_recommendation_evidence.basis`). Missing is null, never 0.
  Previous values are missing when the source did not cover the previous period. An article published part-way
  through the previous window says so. A DataForSEO live rank is actual; volume, difficulty, CPC, intent and clusters
  are estimates.
- **No new thresholds** (no preset values). Signals reuse the SEO settings thresholds, scaled by window length / 28.
  Freshness reports age, coverage and the last sync without a "stale" cut-off. `deep_max`, the number of in-depth
  analyses per run, is a flow input: empty means every flagged article.
- **Checks in code, after the model.** A label must agree with the numbers. A finding, change or strategy item may only
  use numbers from its own input or cited facts, through the report crew's `check_numbers`. Dates are matched whole:
  as numbers, a period's month and day let "12" through, which a test caught. A strategy item must cite a fact and
  target a published path. What is left out is stored in the report's `check` with the reason.
- **Approval before any change.** Crew recommendations go into the existing Recommendations list
  (`origin = 'crew'`). They are filed under existing categories, so an approved one can become the usual draft. They
  are pending, and a pending crew recommendation feeds no automatic draft. The gate is
  `origin <> 'crew' or review_status = 'approved'` in `eligibleRecommendations`, `weeklyDrafts`, `weeklyCandidates`
  and `proposeOptimizations`. Without it, a pending crew recommendation in an auto-eligible category such as
  `low_ctr` would have reached the weekly drafts. Link suggestions are never written: `auto_links_flow` publishes them
  on its own.
- **Separate supporting jobs stay separate.** Keyword refresh, rank tracking and backlink monitoring keep their own
  flows and schedules; these flows only read their tables.
- **Reports in the web app's tables** (migration 0079): `seo_performance_reports`, `seo_performance_articles`. A
  retried store for the same run replaces its report. The read functions are ready for the Phase 10 admin page; this
  phase adds no page.
- **Not now.** A reports page (Phase 10); automatic application of any recommendation (never: a person approves, and
  the draft is reviewed again before publishing).

## D-183 Editorial admin: workflows board, agents and their executions, registry skills managed in the admin (Phase 10, 2026-12-06)

- **Why.** The owner's Phase 10 brief: centralised monitoring of the editorial workflows with Run, Retry and Cancel;
  crew and agent management with execution history, errors, tokens and cost; a Skills page for the ten registry skills
  (enable/disable, assign to agents, inspect, test, history) without editing skill code from the admin; RBAC on all of
  it. This decision is the part that needs only Phases 2–4 (merged); the calendar lifecycle columns, the cross-item
  Quality page and the SEO & performance views read Phases 5–9 and follow once those merge.
- **One execution row per agent execution (migration 0080, `seo_agent_executions`).** `run_agent` already built an
  `ExecutionMetadata` (D-175) but only logged it, and `seo_llm_usage` has no execution id, status or error. The agent
  writes one row at the end of every execution, completed or not (`app/agents/executions.py`): ids, crew and agent,
  status (completed, failed, budget), error code and message (500 characters, one line), attempts, model alias and the
  models that answered, calls, tokens, cost, tool names, skills (`name@version`), trace id, times. No prompt, input or
  output text: those stay in the run's transcripts under their retention. Rows are kept like runs. The write never
  fails or delays the execution (5 s cap); the agent records nothing until the table exists (one warning), since the
  web app may deploy later. The role gets `INSERT` only: the insert uses `on conflict do nothing` without a conflict
  target, which needs no `SELECT`.
- **Skill assignments: the database wins over the YAML (owner, 2026-12-06).** Asked, the owner chose admin changes in
  the database, audited, winning over `skill_assignments.yaml`, with "Reset to Git default". `crew_skill_assignments`
  (agent-owned, created at start-up like the other registry tables) holds only differences from the file; setting an
  agent back to the file deletes its row. At run time a changed agent gets its own profile and `<crew>.*` binds are
  spelled out, so nothing else changes. Requirements and the per-agent limits are checked on every change (422).
  Reads are fail-closed like the activation states.
- **Skill text is never edited in the admin.** The page enables, assigns, previews and tests; the text stays package
  files in the image, locked by hash (D-177). There is no endpoint that writes a skill's text or code.
- **Testing a skill is a flow run, not a new service.** `skill_test_flow` runs one agent once with the skill forced for
  that run only (a context variable read by the registry's planner), on an admin-typed input validated against the
  agent's input model. Admin-only (`MANUAL_ONLY`), one per skill at a time, saves nothing; the result and whether the
  skill reached the agent are in the run. Preview is a planner call without a model call.
- **`GET /agents`.** The crews and agents as code defines them, with this deployment's alias and where it comes from
  (`SEO_CREW_MODELS`, `CMS_MODEL_*`, or the service default), limits, input/output schemas and effective skills. An
  agent's definition and model are not editable in the admin: code and deployment settings, reviewed.
- **Workflows board (`/admin/crewai/workflows`).** The ten editorial workflows of the plan, by stage, read from
  `seo_flow_runs` (the one execution record, D-176): last run, next run (schedules, or a retry's next attempt), who or
  what started it, duration, attempts, triggers and retry policy (from `GET /workflows`), the last error, 7-day runs,
  failures, retries and cost, the last ten runs. A workflow the running agent does not define shows as "not on this
  agent", never as an error, so this page can ship before Phases 5–9.
- **Retry from the console** now covers failed, timed-out and cancelled runs, through the agent's own retry (a new run
  with the same inputs, linked by `trigger_run_id`; retrying twice opens the same run). The console's start rules apply
  as for Re-run; a flow newer than the console's list is left to the agent's `check_kickoff`. Retry and Cancel ask for
  confirmation.
- **RBAC.** Every new route is `seoRoute`: 401 without a session, 403 for authors, users and demo accounts, same-origin
  for changes, rate-limited, audit-logged (`seo.crewai.skill.*`, `seo.crewai.retry`). The 401/403 sweep test now covers
  every route under `/api/admin/editorial` and `/api/admin/crewai`, not only `/api/admin/seo`.
- **Rollback.** Revert the code, then `src/db/rollback/0080_agent_executions.down.sql` (manual) and, to drop the admin's
  assignment changes, `drop table crew_skill_assignments` (every agent returns to the YAML).
- **Not in this decision.** Calendar lifecycle columns, per-item runs on the Pipeline page, the cross-item Quality page
  and SEO & performance (Phases 5–9's data); retention for `seo_agent_executions`.

## D-184 Phase 2 follow-ups: step idempotency for agent callbacks, flow lists from SPECS, a pause that also stops writing and images (2026-12-06)

- **Why.** The Phase 1 assessment's Phase 2 list (Work/plans/editorial-crewai-2026-12-06/ASSESSMENT.md §9, §16) beyond
  what D-176 built. Two of its items went elsewhere: runs per calendar item on the Pipeline page are Phase 10's, and
  CREW_CATEGORIES for the planning and topic validation crews is moot because Phase 5 removes those crews.
- **Step idempotency.** D-176 retries rerun a flow from its first step, so a side effect could happen twice. A callback
  with an `Idempotency-Key` is done once per route and key (`src/lib/seo-agent/idempotency.ts`, table
  `seo_callback_requests`, migration 0081): the first request's 2xx answer is kept and a repeat gets it back. Only 2xx
  answers are kept (a failure is redone next time); a second request while the first runs gets 425, which the agent
  already retries; a first request whose process died is taken over after 15 minutes (longer than the agent's longest
  callback timeout, 900 s). The same key with a different body is answered from the first request and logged: the key
  names the side effect, and a retried attempt's notification text may differ slightly. The publish callback keeps its
  own key (the approval id).
- **The agent sends keys only where a replay is right.** `SeoFlow.once(name, call)` sets the key
  `<run id>:<flow>:<name>` for that one call (a context variable, so the web client's interface and the test fakes are
  unchanged). Used for report, site-report, backup and news notifications and the search-engine submission. Not for
  upserts whose body changes by design (a draft a crew writes again), and never for draining calls such as
  `POST /queue/<kind>/next`, where every call must do new work.
- **Retention.** Keys go with the run history's log lines (Run history → log retention), in the retention job.
- **One registration source.** `metrics.FLOWS` takes every flow in SPECS (crew_test_flow, custom_flow and
  topic_validation_flow were counted as "other"). The console test now also checks that `CREW_OF_FLOW` and
  `CREW_CATEGORIES` name only flows and crews that exist, so a flow or crew a phase removes cannot leave a stale name.
  `BACKGROUND_FLOWS` keeps `news_dispatch_flow` on purpose: the flow is gone (migration 0054) but its runs are still in
  the table and must stay out of the 7-day totals.
- **Backups.** `seo_callback_requests` is excluded from site backups: its keys belong to this deployment's runs, and
  restored they could hold back a side effect.
- **Pause can also stop writing and images** (`pauseStopsWork`, off by default; the assessment's D-7 recommendation).
  Pause alone stops scheduling and publishing; with this on, no draft starts on its own (preparation time, a date picked
  for an item, news topics, content ideas) and no image job starts. Held-back items carry `brief.writingDeferred` and a
  calendar note; after Resume the tick writes them at once, whatever the preparation lead. A news topic held back is
  answered without a run, which its flow already records as "scheduled". Buttons a person presses are never held back.
- **Fix (after #339).** The handoff of a draft that was already being written still requested its automatic cover while
  work was halted, and the tick skipped a drafted item entirely, so a cover a person added did not move it on. Now the
  handoff holds the cover back (note "Images wait …"; the tick requests it after Resume), and while halted the tick's
  image step runs without starting jobs: finished images are placed and an item with its cover moves on.
- **Not in this decision.** Keys on the editorial callbacks Phases 5–8 are rewriting (they add `once` to their own
  side effects); per-item runs on the Pipeline page (Phase 10).

## D-185 Topic discovery runs once an hour, and a source is due a little early (2026-12-06)

- **Decision.** The built-in schedule `find-content-topics` fires at minute 0 of every hour (`0 * * * *`), not every
  minute. Migration `0082_find_topics_hourly.sql` changes only the seeded row of 0075: cron, default cron, description
  and `armed_at` move only where they still hold the seeded values, so a schedule the owner edited (another cron,
  disabled) keeps its settings. Rollback restores `* * * * *` only where the cron is still `0 * * * *`.
- **Why.** Every run starts a pod (about 16 s) even when the outcome is `nothing_due`, which was the open issue of the
  D-178 fix; the shortest default interval is 60 minutes (news and ideas), so 59 of 60 runs did nothing.
- **A source is due up to five minutes early.** An hourly run starts a few seconds into the hour, and a source asked at
  13:00:03 is 59m57s old at 14:00:00: with a 60-minute interval it would wait until 15:00 and the real cadence would be
  two hours. `sourceDue()` now treats a source as due when it is within `DUE_GRACE_MINUTES` (5) of its next time, never
  more than a tenth of its wait (a 10-minute interval is early by one minute at most, a 1-minute one by six seconds). Default
  intervals, ranking weights and the five-a-run scheduling limit are unchanged.
- **Recovery is slower, not broken.** `validate_calendar_topic_flow` starts only from a successful discovery run with
  `pending_validation > 0` (also a `nothing_due` run: `pendingValidation()` counts new, expired-lease, failed-after-back-off
  and held-for-a-day topics). With hourly discovery a topic whose validation failed (retry 15 min × 2^(attempts − 1)),
  one whose claim lease (30 minutes) expired because a run died, and any topic that arrives while a validation run holds
  claims (reported as 0 pending) waits for the next hour's discovery run instead of the next minute's: up to an hour of
  extra wait. A person's Validate is unaffected. Smallest fix if that matters: a second built-in schedule row for
  `validate_calendar_topic_flow` (for example `30 * * * *`) whose run claims nothing when nothing is claimable; it
  needs the flow in the schedulable lists of the agent's tests. Not built here.
- **Not in this decision.** The discovery review (coverage, dedupe, back-off, cost, observability) is in the pull
  request description; nothing in it is implemented.

## D-188 A source may name no publisher; the calendar status follows the pipeline state (2026-12-13)

- **Found live.** Five calendar items stopped at `validation_failed` with `sources.0.publisher: Too small: expected
  string to have >=1 characters` (also `sources.1.publisher`): a data-format refusal, not a fact error. The outline post
  copies the brief's sources with `publisher: ""` when a web source names none (`createDraftFromItem`), and the editor
  stores "" for a line `Title | URL |`, but the article schema (`lib/content/schema.ts`) required a non-empty publisher.
  Separately, the row's `status` disagreed with `pipeline_state`: "drafting" on `generation_failed` / `research_failed`,
  "in_review" on `validation_failed`, because only some writers set `status` and `moveTo()` never did.
- **Decision 1.** A source's publisher is optional. The schema reads an empty or blank one as absent; the article page
  shows the title alone; `post.sources[].publisher` is typed optional; the editor accepts `Title | URL`. Title and URL are
  still required. Fact checks are unchanged: an error flag on the draft still fails validation
  (tests/editorial-research-drafting.test.ts). The agent's pydantic models already allowed `publisher = ""`.
- **Decision 2.** One table (`lib/editorial/calendar-status.ts` `STATUS_RULES`) says which statuses each pipeline state
  rules out and what the status becomes (EDITORIAL_AUTOMATION.md "The stored status follows the state"). `moveTo()`
  applies it to the item on every call that is not refused by `from`; `reconcileCalendar()` applies it before the
  calendar is shown, which catches writers that set `status` without moving the state. Only contradictions change;
  `published` and `dropped` are never touched; drafting / in_review are never set on an item without a post (the
  existing rule sends those back to approved). No pipeline transition changed.
- **Migration 0085** (`0085_calendar_status_sync.sql`) applies the same table once to the rows written before; a test
  seeds every state × status × post combination and checks the migration against the table. Rollback
  (`src/db/rollback/0085_calendar_status_sync.down.sql`) only removes the ledger row: the replaced statuses were
  contradictions the app would correct again, so they are not restored.
- **Not in this decision.** Items already in `validation_failed` because of the publisher are checked again only after
  their post is saved (unchanged rule) or a person retries them.



## D-190 Flow inventory: no flow is unused; new_article_flow stays; dead code of removed flows deleted (2026-12-13)

- **Asked.** The owner's plan ("redesign and delete unused flows"): the editorial chain is `find_content_topics_flow` →
  `validate_calendar_topic_flow` → `schedule_topic_flow` → `content_research_agent_flow` → `draft_topic_flow` →
  `add_images_to_draft_flow` (→ quality → `publish_flow`); delete what nothing uses.
- **Inventory.** Every flow in `SPECS` was checked against the code: schedules seeded by migrations (0037, 0075, 0082),
  workflow event triggers (`app/workflows/catalogue.py`), web call sites of `kickoff` (admin buttons, the web scheduler
  and queue worker, the calendar), the admin MCP server. The production database was not read, so schedules an admin
  made in the console are unknown. The table, one row per flow or family, is in [FLOWS.md](FLOWS.md#flow-inventory-d-190-2026-12-13).

  | Flow | Used by | Decision |
  |---|---|---|
  | find_content_topics_flow, validate_calendar_topic_flow, schedule_topic_flow | schedule + event chain + Topics buttons | kept |
  | content_research_agent_flow, draft_topic_flow, add_images_to_draft_flow | every calendar draft while researchFlows is on; event chain | kept |
  | new_article_flow | Improve (always); review-queue Regenerate of a new-article draft (`services/review.py`); calendar drafts while researchFlows is off; MCP `kickoff_flow`; the Editorial crew's test runs replay it | **kept** (see below) |
  | visual_auditor_flow, editorial_quality_flow | quality check runs | kept |
  | publish_flow | approval, publication tick | kept |
  | optimize_article_flow, weekly_recommendations_flow, internal_linking_flow, report_flow | schedules (0037), buttons, MCP | kept |
  | gsc_sync_flow, ga4_sync_flow, tech_audit_flow + 11 D-170 job flows | web SEO scheduler, buttons, MCP | kept |
  | 7 D-171 queue flows | web queue worker | kept |
  | reindex_flow, ask_gaps_flow, seo_ml_flow | schedules (0037); Reindex / Run now | kept |
  | seo_intel_sync_flow | no code starter: an admin's schedule or Run (README: schedule after seo_ml_flow); its documents ground drafting | kept (check prod schedule) |
  | rag_reindex_flow, x_topic_spikes_flow, backup_flow | settings buttons, daily tick, crewconfig schedule | kept |
  | image_generation_flow, video_generation_flow | media generation jobs | kept |
  | promotion_flow, content_ideas_flow | schedules (0037), Promotion buttons | kept |
  | editorial_feedback_flow, seo_strategist_flow, content_performance_audit_flow | Run now / Workflows board | kept |
  | news_job_flow, news_ingest_flow, news_train_flow | content flow dispatch, Run/Retry, Test, Retrain; MCP news tools | kept |
  | crew_test_flow, skill_test_flow, custom_flow | console test pages, custom flows | kept |

- **No flow removed, so no migration.** Number 0087 was not taken. Nothing changes for a run, a schedule or a button.
- **new_article_flow stays.** Calendar drafting already goes research-first (researchFlows on), but four live paths
  still start `new_article_flow`: Improve (`orchestrate.ts` `improveCalendarDraft`, trigger `improve`), the review
  queue's Regenerate of a new-article draft (also one written by `draft_topic_flow`), the admin MCP `kickoff_flow`
  allowlist, and the researchFlows=false fallback. Removing it would break the first two. **Proposed** (not built):
  (1) give `content_research_agent_flow` / `draft_topic_flow` a `feedback` input and the current draft, and route
  Improve and Regenerate through them; (2) swap `new_article_flow` for `content_research_agent_flow` in
  `MCP_KICKOFF_ALLOWLIST` and the MCP `KickoffName`; (3) make research-first the only path (drop the setting); then
  (4) remove `new_article_flow`, the Editorial crew, `NewArticleInput` and the run-page handling, with old runs kept as
  `BACKGROUND_FLOWS`-style history.
- **Dead code removed** (paths of flows removed earlier, nothing calls them):
  - agent `app/news/desk.py` `style_review` + `edit_distance_ratio` and the stores' `edited_articles` (the body of
    `news_style_review_flow`, removed in 0054; the web route already answers 410);
  - `src/lib/crewai/flows.ts` rerun kinds `cron` (`news_dispatch_flow`) and `news` (per-story news runs): no flow had
    them; such runs fall back to "no", like any unknown flow;
  - `app/news/dispatch.py` no longer says `news_dispatch_flow` does the housekeeping.
- **Kept on purpose.** `BACKGROUND_FLOWS = ["news_dispatch_flow"]` (D-184, old runs out of the totals), the runlog
  word for `style_review` (old run logs), the 410 stubs in `lib/news/agent.ts`, the tests that check the removed names
  stay removed, and the catalogue fixture.
- **Found, not changed.** (a) Since `news_dispatch_flow` went (0054), nothing calls the news store's `prune` (news run
  logs and items are no longer pruned by age); `retention_flow` does not cover the news tables. (b) The agent's
  `draft_story` / `make_cover` chain in `app/news/desk.py` (the body of `news_draft_flow`) is only reached by tests and
  the News crew's test replay. (c) The Content profiles page still shows the style-review button, whose route answers
  410. Each needs an owner decision.

## D-189 Researcher output limit and "all valid topics" are owner settings (2026-12-13)

- **Problem.** On live, 5 of 7 drafting items failed in content_research_agent_flow with "researcher truncated: output
  cut off at max_tokens=8192": the Editorial Researcher's limit was fixed in code (`max_tokens=8192` on the agent in
  `seo-agent/app/agents/catalogue.py`) and nothing told it how long its brief could be. Separately, schedule_topic_flow
  schedules at most five topics a run (`MAX_SCHEDULED_PER_RUN`), and the owner's plan is that it "takes all the valid
  topics and schedules them".
- **Researcher output limit.** Research checks gains **Researcher output limit (tokens)**
  (`editorial_research.researcherMaxTokens`, an integer 256–64,000, the range crewconfig allows an agent's
  `max_tokens`). Default 8,192, the limit the agent always had, so nothing changes until the owner changes it; an
  install saved before this decision reads 8,192. The calendar brief carries it as `researchRules.researcherMaxTokens`;
  content_research_agent_flow runs the researcher as a variant of the catalogue agent with that `max_tokens` (an
  invalid or missing value: the catalogue's). The settings schema moved to `src/lib/editorial/research-policy.ts` (no
  server dependencies) so the form can use the range.
- **A bounded brief.** The researcher's task gets a length rule: the limit in tokens, that an answer cut off at it fails
  the research, short evidence, no fact repeated as a finding, and fewer well-sourced items when space runs short, plus
  what a stored brief keeps of each list (`BRIEF_LIMITS`: 80 facts, 60 sources, 60 findings, 20 conflicts, 30 open
  questions, 30 headings, 20 internal links). Those were already `brief_body`'s caps; they are named constants now, not
  new numbers. Prompt version `agents-v2+length`.
- **Truncation still fails.** A truncated answer is never stored in part: the brief is stored `failed` with no claims,
  and the item shows "The research did not finish: researcher truncated: … (the researcher output limit is N tokens:
  raise it in Editorial calendar → Settings → Research checks)". Only this flow's researcher uses the setting; the
  Editorial crew's researcher in new_article_flow keeps crewconfig's `max_tokens`.
- **All valid topics.** Topic ranking → Scheduling gains **All valid topics**: `editorial_ranking.selection.maxPerRun =
  "all"` (beside 1–5 and empty = five; a saved number, like the live 1, is kept as it is). The candidates callback
  serves `maxPerRun: "all"`, `topic_ranking.select()` then takes every allowed valid topic best first, and the flow
  commits them five at a time (the commit callback's per-request cap is unchanged; the ranking goes with the first
  request). Only the per-run cap goes: publishing times, per day, per week, minimum gap, the preparation lead and
  spread categories still decide slots, so "all" means all that fit in the next 90 days (of the newest 500 valid topics
  a run reads); the rest are released and stay valid. With Research first on, each scheduled topic is researched and
  drafted at once. Ranking weights are unchanged.
- **No migration.** Both are JSON settings read with defaults.
