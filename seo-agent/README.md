# seo-agent

The SEO agent of moks-cms. It's written in Python and runs CrewAI Flows and Crews as the only job engine. It also hosts
the MCP servers, retrieval from the shared moks-rag article index (D-119), Ask the Blog and report PDFs. It reads and writes the web app's PostgreSQL
database and calls the web app's internal callback API.

**Part of moks-cms since 2026-11-26 (D-105).** It lived in its own repository, mrjithendar/moks-seo-agent, from
2026-11-18 (split out of `services/seo-agent`) until it was merged back here with its history. So `moks-seo-agent#N` in
docs and old commit messages refers to that repository's pull requests, and `moks-tech/moks-cms#N` in its old commit
messages to this repository's. Its image is `moks-cms-runner`, built from `seo-agent/Dockerfile` (D-114) only when this
folder's code changed (D-117); the website image (`moks-cms`, the root `Dockerfile`) has no copy of the agent. A site
runs it as the agent's Deployment (`python -m app.main` in `/srv`), one pod per flow run (`python -m app.runner`) and the
dispatcher CronJob ([EXECUTION.md](../docs/seo/EXECUTION.md)).

| Path | What |
|---|---|
| `app/` | The service: internal API on port 8080 (`app/main.py`), MCP edge on port 8090 (`app/mcp`), flows, crews, tools |
| `tests/` | pytest; `tests/moks_cms.py` points the contract tests at the web app (the parent folder) |
| `scripts/` | RAG eval and calibration, the reranker's PyTorch tooling (`reranker_model.py`), the database role (`db-role.sql`) |
| `../Dockerfile` | The image (stages `agent-build` and `runtime`): locked dependencies, the bge-small-en-v1.5 ONNX model and the reranker's int8 ONNX model (checksums verified in the build) |

The design docs are in `../docs/seo/` (FLOWS, CREWS, RAG, MCP, ML, OPERATIONS, SECURITY, MANUAL_SETUP, DECISIONS) and
`../docs/news/`. A path written as `moks-cms/<path>` in code comments means that file in this repository (`../<path>`
from here).

## Local development

```bash
uv sync --frozen
uv run ruff check app tests
uv run mypy app
uv run pytest -q -rs
```

Run these in `seo-agent/`. Some tests check that the agent and the web app still agree: they read the web app's
migrations, the callback server's route table and a few shared constants from the parent folder, so they run
everywhere, CI included (`$MOKS_CMS_DIR` points them at another moks-cms checkout).

The Postgres tests need `SEO_AGENT_TEST_DATABASE_URL` (pgvector, PostgreSQL 18) or Docker for testcontainers. The CronJob test reads jithendar.com's
`kubernetes/seo-agent-*.yaml` (`$SEO_AGENT_K8S_DIR`, or jithendar.com checked out next to moks-cms): one dispatcher CronJob, every minute.

## Several agents at once

A site may run more than one agent (from D-105 to D-114 every site pod had one, and KEDA scaled them).
A flow run executes in the agent that started it; the run's Postgres advisory lock says that agent is alive.
`app/runs.py` makes this safe: each agent sweeps, at start-up and every minute, only the queued/running runs whose lock
nobody holds (or that are older than the flow wall-clock limit plus 5 minutes), never rows younger than 30 seconds,
and stops within 5 seconds a run of its own that another agent cancelled or swept, keeping the status that agent wrote.
The schedule dispatcher already claims each time slot in the database, so a second agent starts nothing twice. The site
talks to its own pod's agent (`SEO_AGENT_URL=http://127.0.0.1:8080`). LLM budgets are LiteLLM's (below), shared by
every pod's agent through the same keys, so the number of pods does not change what a budget allows.

## Models and budgets: LiteLLM only

Every chat model call goes to LiteLLM (D-109, D-110; `app/llm_gateway.py`, moks-cms docs/LLM_GATEWAY.md): its
OpenAI-compatible Chat Completions API, with a virtual key. LiteLLM holds the provider keys, decides which provider and
model answer behind each alias, and enforces the budgets. This service has no provider SDK, no provider or model list,
no price table and no budget of its own.

| Variable | What |
|---|---|
| `LITELLM_BASE_URL` | LiteLLM's API, `…/v1` (jithendar.com: `http://litellm.rag.svc.cluster.local:4000/v1`) |
| `LITELLM_API_KEY` | The agent's virtual key (Secret `seo-agent-env`; moks-rag `scripts/issue-litellm-keys.sh`) |
| `LITELLM_ASK_API_KEY` | Ask the Blog's own key, so readers have their own budget (optional: the agent's key when unset) |
| `LITELLM_MODEL` | The default alias: drafting, crews, reports (default `cms-claude-sonnet-latest`) |
| `LITELLM_MODEL_FAST` | The fast alias: classifying, Ask the Blog, the news desk's quick calls (default `ops-claude-haiku-latest`) |
| `SEO_CREW_MODELS` | Optional per-agent aliases, `{"<crew>.<agent>": "<alias>"}`, e.g. `{"editorial.writer": "moks-cms-quality"}` |
| `SEO_LLM_TIMEOUT_SECONDS` | Per-request timeout (30–900, default 120) |
| `CMS_MODEL_PRIMARY`, `CMS_MODEL_FAST`, `CMS_MODEL_VISION` | Optional aliases for the specialized agents' tiers (`app/agents`, D-175). Empty: primary and vision use `LITELLM_MODEL`, fast uses `LITELLM_MODEL_FAST` |
| `CMS_AGENT_TIMEOUTS` | Optional per-agent time limit per attempt, `{"<crew>.<agent>": seconds}` (others: `CREW_TIMEOUT_SECONDS`) |
| `CMS_AGENT_RETRIES` | Optional per-agent retries of a transient failure, `{"<crew>.<agent>": 0–5}` (others: 1) |
| `LANGFUSE_HOST`, `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY` | Optional: agent executions also traced to Langfuse (all three, or off) |

- **Not configured** (no URL or no key): the service starts and logs a warning, and every model call fails at once with
  `LlmNotConfigured`. There is no fallback to a provider.
- **Models are alias names**, passed to LiteLLM as they are: the two above, a crew agent's model (the crew editor,
  `SEO_CREW_MODELS`), a content flow's writer/fast/vision model (setting row `news`; empty = the service's aliases) and
  a writing profile's model. The crew editor offers the aliases LiteLLM lists for the agent's key (`GET /v1/models`,
  refreshed every 10 minutes); saving accepts any alias name, and LiteLLM refuses one the key may not use
  (HTTP 403 `key_model_access_denied`).
- **Budgets** are LiteLLM's: the team `jithendar.com` and each key, with their reset periods and rate limits, set at
  https://jithendar.com/llm/ui. A call over one gets HTTP 422 `budget_exceeded` → `BudgetExceeded`: a flow run ends as
  `paused_budget`, Ask the Blog answers that it is resting, a crew stops where it was. Nothing is preset.
- **Usage records.** Every call that reached a model writes one `seo_llm_usage` row (provider `litellm`, the model
  LiteLLM says answered, tokens, and the cost LiteLLM reported in `x-litellm-response-cost`; a stream reports none, so
  its row has cost 0). Flow runs add those costs up (`seo_flow_runs.cost_usd`). Nothing is priced or estimated here.
- **`GET /llm-status`** (internal token): `{gateway, configured, base_url, aliases {default, fast}, healthy, checked_at,
  keys [{caller, alias, spend_usd, max_budget_usd, budget_duration, budget_reset_at, models, tpm_limit, rpm_limit}],
  team {alias, spend_usd, max_budget_usd, budget_duration, budget_reset_at, models} | null, models [{name, target}],
  errors []}`. `healthy` is whether `GET /v1/models` answers 200 with the agent's key (null when not configured); the
  keys and team are read with the keys themselves; LiteLLM writes spend in batches, so totals trail by up to a minute.
  Never a key.
- **Requests**: system text as content blocks with `cache_control` on the last (Anthropic prompt caching through
  LiteLLM), images as data URLs, structured output as `response_format` `json_schema` validated here with one repair,
  retries on timeouts, connection errors and 408/409/429/5xx (twice, with backoff). Errors carry LiteLLM's message and
  code, never the key or the prompt.
- **Images and video** (D-112): the content flows' covers and the Generate jobs use the web app's LiteLLM image and
  video aliases; the agent holds no media key. The Visual crew (`app/crews/visual.py`) and `image_generation_flow` /
  `video_generation_flow` (`app/flows/media.py`) are described in moks-cms docs/MEDIA_GENERATION.md.
- **Not through LiteLLM**: embeddings (ONNX in the image, or Ollama/bge-m3: `EMBEDDINGS_PROVIDER`, `OLLAMA_URL`).
- **Gone (D-110)**: `ANTHROPIC_API_KEY`, `SEO_DRAFT_MODEL`, `SEO_CLASSIFY_MODEL`, `LITELLM_MODEL_DEFAULT`,
  `ASK_BLOG_DAILY_BUDGET_USD`, `SEO_LLM_MONTHLY_BUDGET_USD`, `SEO_LLM_PRICES_JSON`; the routes `/budget`,
  `/llm-budget*`, `/llm-budgets`, `/llm-providers*`, `/llm-models`; the tables the agent created for them
  (`seo_agent_llm_budget`, `seo_agent_llm_budgets`, `seo_agent_llm_providers`, `seo_agent_llm_models`), which it no
  longer creates or reads; the content flows' LLM caps (`llm_daily_usd`, `llm_monthly_usd`, dropped when a row is
  read); the metrics `seo_llm_budget_used_ratio`, `seo_ask_budget_used_ratio`, `seo_llm_budget_blocked_total`.

## Settings an admin can change

Some settings can be changed from the web app (Admin → Settings: AI & models, SEO agent, Assistants, Search & SEO) instead of the deployment's environment.
They live in `app/admin_settings/`:

- **Precedence**: the admin's saved value, then the environment variable, then the default in `app/config.py`. With
  nothing saved, the agent behaves exactly as before.
- **Storage**: the agent's own table `seo_agent_settings` (key = the environment-variable name), created at start-up
  by the agent itself. No moks-cms migration.
- **API** (internal token): `GET /admin-settings` returns every group with its fields, the effective value, where it
  comes from (`admin`, `deployment`, `default`) and whether a restart is pending. `PUT /admin-settings/{group}` takes
  `{"values": {"ENV_NAME": value}, "actor": "..."}`; a field that is not sent stays as it is, and `null`, `""` or `[]`
  clears it. One invalid field refuses the whole save (422 with `issues`).
- **Live or restart**: a `live` field applies at once in this process and within 30 seconds in any other. A `restart`
  field is stored and reported as "restart pending" until the agent restarts.
- **Secrets** are sealed with `SEO_AGENT_SETTINGS_KEY` (32 characters or more; `openssl rand -base64 32`) using the
  same scheme as moks-cms `src/lib/secrets.ts`, with its own key. They are never returned: the API says only whether
  one is set. Without the key, secret fields cannot be saved ("Requires manual configuration"). Rotating the key
  makes stored secrets unreadable.
- **Never registered** (the agent could not start, or the admin could lock itself out): `DATABASE_URL`,
  `SEO_AGENT_DATABASE_URL`, `SEO_AGENT_TOKEN`, `SEO_AGENT_CALLBACK_TOKEN`, `SEO_AGENT_CALLBACK_URL`,
  `SEO_AGENT_SETTINGS_KEY`, `OTEL_*`, `SITE_URL`. The registry refuses them and a test checks it.

### How to add a settings group

1. Add `app/admin_settings/groups/<group>.py` with one `GROUP = Group(id, title, description, fields=(...))`. Each
   `Field` names the environment variable, the `Settings` attribute it feeds (`attr`), a label, a plain hint, a type
   (`text`, `integer`, `number`, `boolean`, `select`, `list`, `secret`), and where they apply a unit, `min`/`max`,
   `options` or a `pattern`. Ranges should match the clamps in `app/config.py`: they refuse a value, they do not set
   one.
2. Append the group to `GROUPS` in `app/admin_settings/groups/__init__.py` (append only: one module per group so
   parallel changes do not collide).
3. Decide `apply` by reading the code: `live` only if every reader takes the value from the shared `Settings` object
   at the time it uses it (`deps.settings.x`, `c.settings.x`). If anything copies it when it is built (a client's
   timeout, a pool size), use `restart`.
4. Nothing else changes: `app/config.py` already parses the variable, and the store lays the saved value over the
   environment before `load_settings` runs.
5. Add the group's fields to `tests/test_admin_settings.py` (which are live, which need a restart).


Groups so far: **Agent limits**; **Embeddings** (the backend's address, key and time limit; the provider and model
stay in the deployment until a guarded re-embed exists); **Retrieval** (passages per answer, lowest similarity, the
reranker's switch and limits, how long questions are kept); **MCP servers** (the two switches, live; their rate limits and
allowed hosts, on restart). It also holds three lists that only take things away: public tools switched off, admin tools switched off (refused at once, out of the tool list after a restart) and flows that may not be started over MCP (narrows the code's allowlist, never widens it). Ask the Blog's own switch, audience, daily limit and cache time stay in Ask the Blog.

## Flows, crews and the flow engine

The admin keeps one catalogue of every flow and crew (moks-cms `crewai_flows` / `crewai_crews`, its docs/seo/CATALOGUE.md).
This service provides what that catalogue runs and shows:

- **`GET /flows` and `GET /crews`** also serve each one's label, description, default categories and how a run may be
  started (`FLOW_INFO` / `CREW_CATEGORIES` in `app/flows/__init__.py`). Categories are organisation only: nothing here
  reads them back.
- **The flow engine** (`app/flows/custom.py`, flow `custom_flow`) runs a flow made of steps: crew (any crew; a code
  crew runs from its defaults plus its active version via `app/crews/custom.py` `materialize`), flow (another flow as a
  child run, within the runner's policy), condition and draft. Each step may have `needs`, `when`, `retry` (attempts,
  delay, backoff), `timeout_seconds` and `on_failure` (stop, continue, fallback). A crew spec has an input schema and an
  optional output schema (checked after each run). A test run (`dry_run`) may carry an unsaved `draft` flow and
  `crew_draft` crew; it never creates drafts or starts other flows.
- **`POST /crews/{crew}/as-spec`** turns a code crew into a spec under a new key (the admin's Duplicate).
- **Performance intelligence** (D-182, moks-cms `docs/seo/PERFORMANCE_INTELLIGENCE.md`): `seo_strategist_flow` and
  `content_performance_audit_flow` (`window_days` 7/30/60/90, `deep_max`) run task variants of the Phase 3 agents
  (`app/agents/performance.py`) on data from `POST /performance/{strategy,audit}/data` and store reports and pending
  recommendations through `POST /performance/{strategy,audit}`. Every number is actual, estimate or missing, and is
  checked after the model. Recommendation-only.
- **Skill registry** (`app/skill_registry/`, D-177, `docs/seo/SKILLS.md`): versioned SKILL.md packages in
  `app/data/skills/`, assigned to agents by `app/data/skill_assignments.yaml`, locked by `app/data/skills.lock.json`.
  `uv run python -m app.skill_registry validate | list | lock`. Internal API: `GET /skills/registry`,
  `POST /skills/registry/{name}/activate|deactivate`, `GET /skills/registry/{audit,versions,executions}`.
- **`GET /config-catalogue`** (`app/config_catalogue.py`): everything code-defined that the web app's CrewAI
  configuration bundle describes (moks-cms docs/seo/CREWCONFIG.md, crewconfig/ in the site repository), read from the
  registries: every crew with its code defaults, every flow with its input schema, every tool (what it tells the model,
  which crews and agents hold it, whether a spec crew may), the guardrail rules every system prompt carries, and the
  LiteLLM aliases an agent can be set to. No secrets. Tool descriptions are data (`TOOL_DESCRIPTIONS`, `NEWS_TOOL_DESCRIPTIONS`) so they can be
  listed without a run. `POST /crews/{crew}/validate` accepts a fixed task's expected output when it is unchanged, so a
  crew exported in full imports back as no change.
- **Flow switches**: before every kickoff the runner asks the web app which flows are switched off
  (`GET /internal/seo-agent/flow-switches`, kept 30 s, `app/flows/switches.py`) and refuses them with 409, whoever starts
  them. When the web app cannot be reached the last answer stands (nothing is off until it has said so).
- **Run logs**: each step records attempts, conditions, versions, child runs, tokens, cost and input/output metadata in
  its run-history row; every log line, step detail and transcript is redacted first (`app/redaction.py`, also used by
  the stderr JSON formatter). The web app's Run history settings `logs` and `step_io` (on by default) decide what is kept.
  A run's log is written for a person (the admin run page), in sentences:
  - the run's first and last lines say how it started (with its plain inputs) and how it ended (status, outcome,
    tokens, cost, error); each step ends with "<step> succeeded: <facts it recorded>", or why it failed (a warning);
  - every flow says what it reads, from where, what it decided and what it wrote, and where: e.g. "Asking the web app
    to run the Search Console sync…", "gsc_sync succeeded: 1,234 rows written for …", "Plan: the optimization crew
    drafts changes for 2 recommendations (low_ctr, title)", "Validation: 1 error (…). Trying once more", "Saved for
    review: draft …";
  - crews: "<crew> crew, task 2 of 3: editor started / finished, answer 2,345 characters", "<crew> crew used <tool>:
    1,234 characters back", "<crew> crew completed: 3 of 3 tasks done, 4 tool calls";
  - every call to the web app in a run: "web app POST /jobs/run: status succeeded, rows 1,234" (debug outside a run);
    content flows (news) group their lines in one step and say what each stage does and its counts;
  - wording helpers are in `app/narrate.py` (`count`, `facts`, `shape`): numbers, yes/no, states and short names only.
    Content (task text, answers, previews, inputs, Search Console queries) goes in `extra={"run_only": {...}}`
    (`app/logs.RUN_ONLY`): shown under a line's details on the run page, never written to stderr → Loki. CrewAI's own
    runtime lines are kept at debug.

## The reranker and PyTorch

Search can reorder its passages with a cross-encoder (`app/reranker.py`): cross-encoder/ms-marco-MiniLM-L6-v2, int8
ONNX, baked into the image. It is **off** until **Rerank passages** is switched on in Admin → Settings → Editorial calendar → ML &
retrieval (Retrieval), which applies at once. The same group holds its limits, all 0 (no limit) until you set them: passages it
reads, a time limit, and reranks at once; plus its CPU threads (on restart). Whatever goes wrong (no model, too slow,
busy, a failure), the search returns the order it has without it. `seo_rag_rerank_total{outcome}` counts what
happened, and `seo_rag_rerank_seconds` is the model's time per search. The news desk's duplicate check never reranks
(it reads the nearest articles by cosine).

Measured on the 95-question eval set (an M3 Pro, not mk4) with the whole search timed. "All" is every candidate left
after the 3-per-article cap: up to 20 (`RAG_CANDIDATES`), about 10 on average.

| Passages reranked | Threads | Recall@3 | MRR | p95 |
|---|---|---|---|---|
| none (production today) | | 90.5 % | 0.865 | 10 ms |
| all | 2 | 95.2 % | 0.899 | 559 ms |
| all | 4 | 95.2 % | 0.899 | 349 ms |
| 10 | 4 | 92.9 % | 0.894 | 211 ms |
| 6 | 4 | 91.7 % | 0.894 | 108 ms |

That table has no similarity floor, which is how the crews' `vector_search` and MCP search run. **Ask the Blog filters
by its lowest similarity first** (`ASK_BLOG_MIN_SCORE`), and the reranker only reorders what passes. At today's 0.66
it gains less: Recall@3 85.7 % → 88.1 % (+2.4, under the +3 rule). At the calibrated 0.59 the floor removes nothing the
eval needs, and the gain is the full 90.5 % → 95.2 %. So for Ask the Blog the reranker passes its accuracy rule only
together with the floor at 0.59.

Measure on mk4's CPU before switching it on: `rag-eval.yml` with `token-vector-div,token-vector-rerank` and
`--reranker-threads N --reranker-candidates N` gives the same table on a GitHub ARM runner, and the live eval in
`seo_ml_flow` records whether it ran with the reranker (`seo_rag_eval_runs.metrics.reranker`).

**PyTorch** is not in the image or in CI. It is the `train` dependency group (torch from PyTorch's CPU index,
transformers, onnx), for model work outside the service:

```bash
uv sync --group train
uv run --group train python scripts/reranker_model.py download --out /tmp/rr/src
uv run --group train python scripts/reranker_model.py export --src /tmp/rr/src --out /tmp/rr/fp32 --int8 /tmp/rr/int8
uv run --group train python scripts/reranker_model.py verify --src /tmp/rr/src --onnx-dir /tmp/rr/int8 --model-dir /models/bge-small-en-v1.5
```

`verify` scores each eval question's real candidates with PyTorch and with the ONNX file through the service's own code,
and reports the logit differences and how often the rankings agree. Run it before baking a new ONNX file. On
2026-11-22 (959 pairs, the 95 questions' bge-small candidates): the fp32 export matched PyTorch to 0.00002 with the
same order for every question; the baked int8 file differs by 0.16 on average (max 0.85), Kendall τ 0.94, the same
best passage for 93 of 95 questions (ONNX Runtime's own int8 quantization of the export: 89 of 95, so the image keeps
the repository's file). Its timings on macOS say nothing about mk4 (PyTorch uses Apple's Accelerate there).

## Browsing the article index

The article index is the shared moks-rag service's `cms_content` collection (D-119, `app/rag_index.py`; docs/seo/RAG.md
"The article index"). The web app's **AI & SEO → Article index** page (`/admin/article-index`) asks this service
`GET /article-index`: whether it can reach the collection and how many posts it holds. The chunk browser
(`app/chunk_browser.py`, `GET /chunks*`) went with the pgvector index; chunks and vectors are browsed in moks-rag's
Qdrant dashboard.

LanceDB is not used. The copy of the index on R2 and the `/admin/lancedb` browser were removed on 2026-11-26 (D-103),
and `pyproject.toml` overrides CrewAI's requirement on LanceDB away again (D-47).

## The shared knowledge base (moks-rag)

[moks-rag](https://github.com/mrjithendar/moks-rag) runs a hybrid (dense + sparse, RRF) search service, rag-api, in
namespace `rag`. The agent owns one collection there, `seo_intel`, and reads moks-cms's `cms_content`. Since D-119
`cms_content` is also the article index itself: Ask the Blog, the MCP search and the crews' `vector_search` read it
through `app/rag_index.py`, and the agent's own pgvector index is gone.

| Variable | Default | |
|---|---|---|
| `RAG_API_URL` | empty (off) | `http://rag-api.rag.svc.cluster.local:8000` on mk4 |
| `RAG_BEARER_TOKEN` | empty (off) | rag-api's shared token, from a Kubernetes Secret |
| `RAG_SEO_COLLECTION` / `RAG_CMS_COLLECTION` | `seo_intel` / `cms_content` | |
| `RAG_REPOS_COLLECTION` | empty (not read) | the repo index (`github_repos`) topic validation reads (D-162); rag-api must let this agent's token read it |
| `RAG_TIMEOUT_SECONDS` / `RAG_QUERY_TIMEOUT_SECONDS` | 120 / 20 | per attempt; 3 attempts on connection errors, timeouts, 429 and 5xx |
| `RAG_CANNIBALIZATION_MIN_SIMILARITY` | empty (not used) | Admin → Settings → Shared knowledge base |

Off unless both the URL and the token are set; every feature below then says so (503 from the API, outcome
`not_configured` from the flow) and drafting works as before.

- **Client** (`app/moks_rag.py`): `/ingest`, `DELETE /documents/{doc_id}`, `/query`, with `Authorization: Bearer`,
  `X-Service-Name: moks-seo-agent` and an `X-Request-ID` that stays the same across retries. The token opens every
  collection of every service, so the client refuses, before sending, any write except to `seo_intel`, any query
  except of the two collections above, and it always names the collection on DELETE (rag-api's default is `all`).
  Queries always send `include_answer: false`: rag-api's answer would be a model call through rag-api's own LiteLLM
  key, not this service's. One JSON log line per request that says what happened (`moks-rag ingest
  seo_intel keyword_cluster:x: 2 chunks, 0.5 s`, `event: moks_rag_request`; never the token or the text), metrics `seo_moks_rag_requests_total{op,outcome}` and `seo_moks_rag_request_seconds{op}`.
- **seo_intel** (`app/seo_intel.py`): `keyword_cluster` (one per seo_ml query cluster, with 28 days of Search Console
  numbers per query) and `gsc_performance` (one per page) are rebuilt by **`seo_intel_sync_flow`**. It sends only new
  and changed documents and deletes the ones that are gone; schedule it after `seo_ml_flow` in the CrewAI console (no
  built-in schedule). `competitor_brief` and `style_guide` (brand and style guidelines) are sent with
  `POST /seo-intel/documents` `{type, title, text, target_keyword?, source?, doc_id?}`. The site's own style guide
  (`style_guide:site`) is refreshed from each new article's brief. Every chunk's metadata has `type`,
  `target_keyword` and `updated_at`. `GET /seo-intel/documents` lists what the agent sent (table
  `seo_agent_rag_documents`, created at start-up; rag-api cannot list a collection), and `DELETE
  /seo-intel/documents/{doc_id}` removes one. Search Console queries that look like an e-mail address, a phone number
  or a secret are left out. The run's log on the admin run page says where the documents go (rag-api's URL and the
  collection), what was read (rows, pages, queries, clusters, what is left out), what was built, the plan (new,
  changed, unchanged, gone), each document before it is sent (with a preview of its text) or deleted (and why), each
  request's result and a summary naming the slowest document. The previews are in the run's log only, never in
  stderr → Loki (`extra={"run_only": {...}}`, `app/logs.py`).
- **cms_content reindex** (**`rag_reindex_flow`**, `app/flows/rag_reindex.py`, D-107): the web app's Settings →
  Integrations → Hybrid RAG → Reindex all posts starts it. The agent never writes `cms_content`: the flow reads the
  web app's plan (`GET /rag/posts`) and has the web app sync one post at a time (`POST /rag/posts/sync`, its own token
  and documents), logging each post before and after (chunks, unchanged or embedded, seconds), each removal (address
  and title in the run's log only) and a summary. rag-api down or slow: it stops and hands the rest to the web app's
  background sync (`POST /rag/posts/queue`). `reindex_flow` (the weekly index pipeline, the Reindex button) runs the
  same full rebuild (D-363; `article_ids` limits it); every other change reaches `cms_content` through the web app's
  change queue, publishing included. See moks-cms docs/RAG.md "Backfill".
- **Website backup** (**`backup_flow`**, `app/flows/backup.py`, D-108): a CrewAI schedule (jithendar.com:
  `website-full-backup`, daily 02:00 Asia/Kolkata) or Run starts it. No crew and no model: the web app's backup service
  makes, verifies and stores the archive (`POST /backups/start`, the same job as Admin → Backups → Back up now); the flow
  follows it (`GET /backups/runs/{id}`, one line per phase, stalled after 10 minutes without a heartbeat), reports the
  archive, size, location and validation, and asks the web app to email the report (`POST /backups/notify`). Another
  backup operation running: the run is skipped. Success only when the web app says completed and verified. See
  moks-cms docs/BACKUPS.md.
- **Drafting help** (`app/site_context.py`), no model call: `POST /site-context/internal-links` `{title, headings,
  exclude?}` returns up to 5 existing articles with their URL, anchor suggestions and the draft heading each fits
  under. `POST /site-context/cannibalization` `{keyword, topic?, exclude?}` flags a published article whose title has
  every word of a keyword of two or more words, or which targets the same keyword, or (only when the owner set the
  floor) which is at least that similar. `validate_calendar_topic_flow` runs the cannibalization check on each topic;
  `content_research_agent_flow`'s `gather` step reads seo_intel, the site's articles and the link candidates for the
  researcher, and keeps the site's style guide current in seo_intel. When moks-rag fails, the step records why and the
  researcher works without it. (new_article_flow's `ground` step did this until D-197 removed the flow.)
- **What cms_content must carry** (moks-cms writes it): per chunk `url` or `canonical_url` on the site's host (or
  `path`, or `slug` + `collection`) and `title`; optionally `heading`, `target_keyword` and `status` (when present,
  only `published` counts). A chunk without a location, or on another host, is never suggested.

## CI and release

- moks-cms's `.github/workflows/ci-moks-cms.yml` runs the agent's checks as the job `seo-agent` on every pull request:
  ruff, mypy, pytest with a pgvector PostgreSQL (with the contract tests), the RAG eval smoke and pip-audit.
- The `image` job (pull requests) and `release` (merges into the default branch) build this folder's image,
  `moks-cms-runner`, from `Dockerfile` when its code changed (D-117; `../scripts/changed-images.mjs`) and smoke-test it
  as the agent (`scripts/smoke-runner-image.sh`, which runs `scripts/smoke-seo-agent-image.sh`: both ports, the guarded
  endpoints, a PDF and an embedding). `release` pushes `ghcr.io/mrjithendar/moks-cms-runner:pr-<n>`, `:sha-<commit>`
  and `:latest`. Job `rollout` then sets `deploy/seo-agent` to the new digest (D-167, a rolling update, after the web
  app's), so the agent and its run pods (`sha-{build}`) move to the new build.
- `.github/workflows/seo-agent-rag-eval.yml` is the manual retrieval evaluation with the production embedding model.

Repository settings: none for the registry (the release pushes to `ghcr.io` with the run's `GITHUB_TOKEN`); the
agent needs nothing of its own.
