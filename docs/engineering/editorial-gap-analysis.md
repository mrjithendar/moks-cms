# Editorial platform gap analysis and backlog

Phase 01 audit, 2026-12-15. Findings from reading the code of all four repositories and from read-only production
data, with root causes and a prioritized backlog mapped onto phases 02-15. Nothing was changed. The system itself is
described in [editorial-architecture.md](editorial-architecture.md) and every flow in
[editorial-workflow-inventory.md](editorial-workflow-inventory.md).

## 1. Method and evidence

- Code: moks-cms `693e9f6`, jithendar.com `4505387`, moks-rag `bfc625e`, k8s-deployments `dd71303`.
- Live: MCP read tools only (`list_flow_runs`, `get_flow_run`, `list_calendar`, `get_settings`, `get_llm_usage`,
  `list_content_flows`), 2026-12-15 around 14:40 UTC. No write or flow-start tool was used.
- Each finding carries a source: **code**, **code, re-checked** (read again line by line before writing), **live**,
  or **unverified** with the reason. Severity: **H** high, **M** medium, **L** low.

Corrections made during the audit, so later phases do not inherit them:

- "Every web replica runs every background loop" is wrong for production. Only `WEB_ROLE` worker or all runs the loops
  (`src/lib/web-role.ts`, `src/instrumentation.ts:69-79`). Production has one worker pod; the real risk is two worker
  pods overlapping during a rolling update (G-RUN-6).
- "Up to 500 drafts at once with All valid topics" is a code-path risk only. The live cap is 1 per run.
- Production is confirmed to run flows as Kubernetes Jobs with a 2700 s limit (live).

## 2. Summary of the highest risks

| ID | Sev | Finding | Source |
|---|---|---|---|
| G-AI-1 | H | The LiteLLM team budget is $84.32 spent of $100 with no reset period, while crews spend about $52 a week. When it is reached, every model call fails: research, writing, validation, images | live |
| G-SEC-1 | H | An API key with only `posts:draft` can create a Git-source calendar item that skips human approval and is scheduled whatever the publishing policy, while quality review is off live | code, re-checked; live (quality off) |
| G-EV-1 | H | Many failed outcomes are recorded as `succeeded`, so run history, metrics and events cannot tell them from success | code, re-checked |
| G-QC-1 | H | News topics skip validation, ranking and the per-run cap and start research at once | code, re-checked |
| G-OBS-1 | H | No editorial alert is applied and no Alertmanager delivers any alert; the dispatcher, the single trigger for scheduled work, has no alert | code (k8s and site repos) |
| G-RUN-1 | M | Almost no automatic retry: failed or lost research and drafting wait for a person, with no notification | code; live (failures in history) |
| G-RUN-2 | M | Isolated runs stuck in `queued` are never swept, and they block their (flow, target) | code, re-checked |

---

## 3. Duplicate functionality and unused code

| ID | Sev | Finding | Evidence | Root cause |
|---|---|---|---|---|
| G-DUP-1 | M | Five RAG indexing paths: post change queue, publish_flow reindex step, weekly reindex_flow (queue all), rag_reindex_flow (sync one by one), rag_sync_flow (drain) | `src/lib/rag/sync.ts:121-140`; `app/rag_index.py:173-193`; `app/flows/rag_reindex.py` | Paths added per feature, never consolidated |
| G-DUP-2 | M | Seven topic entry points (discovery, news job, news ingest, content ideas, X spikes, ask gaps, strategist), and news ingest runs both inside hourly discovery and per news job cron | `app/flows/find_content_topics.py:385-414`; `app/news/dispatch.py:61` | News desk predates unified discovery (D-148) |
| G-DUP-3 | M | Two publication systems that both verify live pages and both email: calendar publishing and SEO-draft publishing | `src/lib/editorial/publication.ts`; `src/lib/seo-intel/publish.ts:131,269,325` | Optimization drafts kept their older path |
| G-DUP-4 | L | `recommendations_flow` is unscheduled (FLOW_OWNED but no row) and overlaps `weekly_recommendations` prepare; FLOW_OWNED_JOBS lists three names with no flow | `src/lib/seo-agent/config.ts:109-115`; `app/flows/weekly.py:3-4` | Not unused: it runs by hand. Duplicated |
| G-DUP-5 | M | The news crew and its six agents have no live caller (`draft_story` has no caller since `news_draft_flow` was removed) | `app/news/desk.py:655,676,721`; `app/flows/news.py:11-13` | Removal left the crew behind |
| G-DUP-6 | L | Six admin skills target the dead news crew | `src/lib/seo-agent/skills.ts:93-410` | As G-DUP-5 |
| G-DUP-7 | L | News runs recorded twice (`news_runs` and `seo_flow_runs`) | `app/flows/find_content_topics.py`; RunRecorder | Two run ledgers |
| G-DUP-8 | L | Two admin API trees for calendar items (`/api/admin/seo/calendar/*` and `/api/admin/editorial/*`) | `src/app/api/admin/…` | Migration to the editorial tree unfinished |
| G-DUP-9 | L | Dead code: `listTopics`/`queryTopics` used only in tests; reindex_flow `full`/`force` inputs do nothing; four `/admin/calendar/*` pages are pure redirects | `topic-lifecycle.ts:222-251`; `app/flows/maintenance.py:122` | — |

**Not unused, although their standalone schedules are disabled in Git:** gsc_sync, ga4_sync, tech_audit,
internal_linking, promotion, reindex, seo_ml and weekly_recommendations run as steps of the three Git pipelines
(`site:crewconfig/flows/*.yaml`). Every flow in `SPECS` has at least one live start path.

## 4. Missing dependencies

| ID | Sev | Finding | Evidence |
|---|---|---|---|
| G-DEP-1 | M | LiteLLM aliases used by code but not in the Git model list: `moks-cms-video` and four `moks-cms-visibility-*` aliases. The Lab key `seo-lab-research` is in no key list | `src/lib/media-gen/litellm.ts:39`; `site:litellm/models.json:5-9`; `rag:scripts/issue-litellm-keys.sh:62-68`. Live model list unverified (stored in the LiteLLM DB) |
| G-DEP-2 | L | `weekly_index_pipeline` calls `seo_intel_sync_flow`, which has no crewconfig file; it resolves only because it is a code flow | `site:crewconfig/flows/weekly_index_pipeline.yaml:18-31`; `app/flows/__init__.py` |
| G-DEP-3 | L | The cache bus Redis tenant is not provisioned, though the manifest says Terraform writes its secret | `site:kubernetes/30-jithendar-com.yaml:112-121`; `k8s:minikube-infrastructure/vars/mk4.tfvars:56-60`. Live unverified |
| G-DEP-4 | L | Langfuse tracing cannot work as deployed: no keys in the ConfigMap, and run pods receive only projected secrets | `site:…/seo-agent-40-seo-agent.yaml:318-335`; `app/langfuse.py:1-3` |
| G-DEP-5 | L | The MCP `get_settings` tool rejects the hyphenated group ids that `list_settings_groups` returns (`agent.agent-limits`, `agent.knowledge-base`, `agent.crew-prompts`) | live |

## 5. Conflicting settings

| ID | Sev | Finding | Evidence |
|---|---|---|---|
| G-CFG-1 | M | Per-run cap: schema allows 1-100 or "all", code clamps to 5, the commit endpoint allows 5 per request whatever the owner set; only the agent honours the owner's lower value (live: 1) | `ranking-policy.ts:50`; `topic-flows.ts:660-682` (code, re-checked) |
| G-CFG-2 | M | With "All valid topics" every committed item starts drafting at once, outside the tick's batch of 20, up to 500 candidates read, with no spend guard | `topic-flows.ts:620,847-863` |
| G-CFG-3 | M | Agent waits 240 s per model call; the LiteLLM server times out at 120 s with 2 retries, so long Opus calls may fail at the gateway and be retried | `site:…/seo-agent-40:51`; `rag:deploy/k8s/litellm/litellm.yaml` (~56). Effect unverified live |
| G-CFG-4 | M | Validation is on but demand has no thresholds and passes when there is no data, so it never rejects on demand | live `editorial_validation` |
| G-CFG-5 | L | max_iter and max_tokens bounds differ between crew overlays (≤25, ≤64000), custom crews (≤25, ≤16000) and `SEO_CREW_MAX_ITERS` (1-20) | `app/crews/config.py:111`; `app/config.py:429-439` |
| G-CFG-6 | L | `RAG_MODE: vector` in production has no effect; the code forces hybrid | `app/rag_index.py:80` |
| G-CFG-7 | L | Kong allows 60 public MCP calls a minute per IP; the app allows 30; two edges route to the same service | `site:kong/seo-agent-mcp.deck.yaml:45,62`; `site:kubernetes/60-istio-routing.yaml:19-35` |
| G-CFG-8 | L | Settings saves are read-modify-write without a lock; two saves can lose one, including a pause | `src/lib/editorial/settings.ts:69-99` |

## 6. Unnecessary or uncontrolled AI operations

| ID | Sev | Finding | Evidence |
|---|---|---|---|
| G-AI-1 | H | Team budget nearly spent with no reset period; key `jithendar-agent` has no maximum; spend logs are disabled on the server; no metric or alert on spend (the alert rule references a metric nothing emits) | live `get_llm_usage`; `rag:deploy/k8s/litellm/litellm.yaml` (~53); `docs/seo/prometheus-alerts.yml:89-103` |
| G-AI-2 | M | Two paths can bypass LiteLLM: embeddings mode `api`, and Lab research via `SEO_LAB_RESEARCH_LLM_BASE_URL` with its own token | `app/embeddings.py:8,250-251`; `app/execution/lab.py:1431-1432`. Production routing of the Lab path unverified |
| G-AI-3 | M | Lab research cost is returned to the model but never added to the run's cost or the token cap | `app/lab_research.py:195`; `app/flows/content_research.py:426` |
| G-AI-4 | M | Prompt review, visual vision calls and the auditor's structured call bypass the per-run token cap | `app/crews/common.py:128-134,595-597`; `app/crews/visual.py:740-760` |
| G-AI-5 | M | Performance audit deep-analyses every flagged article (`deep_max` unset) after a fast-model pass over every article | `app/flows/performance_audit.py:11,63,162` |
| G-AI-6 | L | A retried discovery run can buy news labels again | `app/news/desk.py:445-463`; `app/workflows/catalogue.py:112-114` |
| G-AI-7 | L | The per-run token cap is doubled in production (300000 vs 150000) while writer and reviewer run on the Opus alias | `site:…/seo-agent-40:43,56`; `app/config.py:170` |
| G-AI-8 | L | Report narrative uses a crew and then a number check that can fail the run; seo_ml can label clusters with a model | `app/crews/report.py`; `app/ml/train.py:194-237` |

## 7. Stuck-workflow risks

| ID | Sev | Finding | Evidence |
|---|---|---|---|
| G-RUN-1 | M | `FLOW_RETRY_ATTEMPTS` 0 and only discovery and scheduling are retryable; a lost research or drafting run marks the draft `generation_failed` and waits for a person, with no notice | `app/workflows/catalogue.py:207-226`; `app/runs.py:1053-1062`; live: Dec 14 pool-timeout cluster failed five flows |
| G-RUN-2 | M | `recover` skips isolated rows and the execution manager has no queue age limit, so a run stuck in `queued` holds the unique (flow, target) slot forever | `app/runs.py:1002-1028` (re-checked); `app/execution/manager.py:139-145` |
| G-RUN-3 | M | Stuck items are only notified, never recovered, and stuck alerts are off live. Live: 2 items with status drafting at `validation_failed`, 1 approved at `research_failed` | `stuck-alerts.ts:111-145`; live calendar |
| G-RUN-4 | M | State changes are not transactional: `moveTo` and `writeChanges` are separate statements; `scheduleAutomatically` publishes before its compare-and-set | `pipeline.ts:122-148,461-489`; `lifecycle.ts:326-348` |
| G-RUN-5 | M | Long waits inside pods: weekly fan-out parent waits for all children under one clock; add_images polls until the limit; backup waits up to ~30 min; queue drains run up to 1500 s against the pod limit | `app/flows/weekly.py:70,82-93`; `app/flows/queue.py` |
| G-RUN-6 | M | Web loops are guarded per process only. Two worker pods overlap during a rolling update (`maxSurge 1`); steps without a claim (`publishRequestsTick`, `startDueDrafts`, `stuckAlertTick`) can then act twice | `src/lib/scheduler.ts:195-203`; `site:kubernetes/30-jithendar-com.yaml` worker strategy |
| G-RUN-7 | M | An agent outage silently switches to the legacy path: drafts stop starting and publications go inline, with no alert | `src/lib/seo-agent/config.ts:1-19` |
| G-RUN-8 | M | Job relay retries a 900 s `POST /jobs/run` after a read timeout with no idempotency key | `app/flows/jobs.py:125`; `app/webapp.py:349-350`. Web lease behaviour unverified |
| G-RUN-9 | L | No idempotency key on news dispatch, weekly fan-out or custom-flow children; they rely on the target lock | `app/news/dispatch.py:61`; `app/flows/custom.py:547` |
| G-RUN-10 | L | `claimPublication` does not check the claiming run is the dispatched one | `publication.ts:731-760` |
| G-RUN-11 | M | Database pool exhaustion took out five flows at once on Dec 14 (30 s pool timeouts, lost pods) | live run history |

## 8. Missing quality controls and approval gaps

| ID | Sev | Finding | Evidence |
|---|---|---|---|
| G-SEC-1 | H | `posts:draft` key → `pushPostFile` → `enterCalendar` → Git item skips approval (D-223) and is scheduled whatever the policy. Contradicts "API keys publish only what a person approved" | `route.ts:18`; `post-files.ts:118-140`; `pipeline.ts:415-424,584-600`; `eligibility.ts:79-83,253-254` (all re-checked) |
| G-SEC-2 | L | Least privilege is declared for only a few flows; the rest receive every credential; draft_topic and add_images call the Lab without declaring it | `app/workflows/definition.py:90-92`; `app/workflows/catalogue.py` |
| G-QC-1 | H | News topics skip validation, ranking and caps and start research at once | `src/lib/news/callbacks.ts:172-260` (re-checked) |
| G-QC-2 | M | Quality review is off (default and live), so `content_validated` needs only content issues; the human gate is approval, which Git skips | `quality/settings.ts:28`; live |
| G-QC-3 | M | Media keeps the best "safe" image when the reviewer rejects all; image outcomes are never failures | `app/flows/media.py:229-236` |
| G-QC-4 | M | A publish request publishes the content as it is at publish time, so edits after the request skip approval | `publication.ts:517-581` |
| G-QC-5 | M | `approvalFromQualityReview` records an approval without the checks `approvePublication` makes | `publication.ts:179-217` |
| G-QC-6 | M | No claim-to-evidence record: research sources are stored, but claims in the draft are not linked to them; live drafts failed for missing source references | `app/flows/draft_topic.py`; live |

## 9. Missing execution evidence and observability

| ID | Sev | Finding | Evidence |
|---|---|---|---|
| G-EV-1 | H | Outcomes recorded as `succeeded`: `research_insufficient`, `research_failed`, `images_failed`, `images_partial`, `publish_refused`, quality `unverified`, custom `failed_validation` and `stopped`, test `incomplete`, validate `nothing_stored` | `app/runs.py:93` (re-checked) |
| G-EV-2 | M | Triggers misattributed: research started by the web app shows `manual`; news jobs show `flow` with no parent | live; `app/news/dispatch.py:61` |
| G-EV-3 | M | Validation counter never exported; topics gauge misses deleted, archived, trashed | `src/lib/metrics.ts:338,407-409` |
| G-EV-4 | M | Editorial audit actions all default to severity info, and audits are written outside the change's transaction | `src/lib/audit.ts:12-97` |
| G-EV-5 | L | Agent metrics collapse five agent names to `agent`; crew_test cannot replay news or visual crews | `app/metrics.py:238-251`; `app/flows/crew_test.py:95` |
| G-OBS-1 | H | 21 editorial alert rules are generated but not applied; no Alertmanager; no alert for the dispatcher, schedule failures, backups, LLM spend or LiteLLM availability | `docs/seo/alerts-for-minikube-repo.yaml`; `k8s:…/prometheus/files/alerts.yml`; `k8s:…/templates/config.yaml:11` |
| G-OBS-2 | L | Two unapplied rules point at things that do not exist (per-flow CronJobs; `seo_llm_budget_used_ratio`) | `docs/seo/prometheus-alerts.yml:71-103` |
| G-OBS-3 | L | Nothing notifies on failed research, drafting, validation or publishing after 5 attempts | section 5 of the web audit; `publishing.ts:44-67` |

## 10. Performance bottlenecks

| ID | Sev | Finding | Evidence |
|---|---|---|---|
| G-PERF-1 | M | Every calendar GET runs an unscoped reconcile (writes on a read path), then reads up to 1500 rows with per-row subqueries and filters dates in memory | `src/lib/seo-intel/calendar.ts:274-360` |
| G-PERF-2 | M | Discovery starts a pod every hour even when no source is due; live 45 of 50 runs found nothing | live; migration 0082 |
| G-PERF-3 | L | Reverify starts a pod every hour for at most one post; live always `nothing_due` | live |
| G-PERF-4 | L | internal_linking makes about 650 sequential HTTP calls | `app/flows/maintenance.py:75-80` |
| G-PERF-5 | L | Calendar sync reads every item every 5 minutes with no limit; metrics scrape runs about ten unbounded aggregates | `src/lib/calendars/sync.ts:44-56`; `src/lib/metrics.ts:418-489` |
| G-PERF-6 | L | rag_reindex syncs one post at a time; execution manager reads each Job's row every 2 s | `app/execution/manager.py:198-215` |

## 11. Configuration drift

| Setting | Code default | Git / config | Production env | Note |
|---|---|---|---|---|
| Crew token cap per run | 150000 | — | 300000 | admin value may override (unverified) |
| Crew timeout | 600 s | — | 1200 s | |
| Model call timeout | 120 s | LiteLLM server 120 s | 240 s | G-CFG-3 |
| Flow time limit | 1800 s | — | 2700 s | live confirms 2700 |
| Embeddings | onnx, nomic-embed-text | — | ollama, bge-m3 | |
| RAG mode | forced hybrid | — | vector (ignored) | |
| Flow execution | local | — | kubernetes | live confirms |
| Lab pool emulators | — | 15 deployed | 13 used | two unused emulators cost capacity |
| Built-in schedules gsc, ga4, tech-audit, internal-linking, promotion, reindex, seo-ml, weekly-recommendations | enabled built-ins | disabled (run in pipelines) | — | DB rows unverified |
| find-content-topics, reverify | built-in hourly | absent from Git | — | Git cannot remove them |
| crewconfig format | 3 (D-120) | 2; README counts stale | — | |
| LiteLLM image | — | README pins a version | `main-latest` digest | |
| Images | — | — | `:latest` with pull Always for web, worker, agent, dispatcher, Lab | run pods use `sha-*`, so agent and runs can differ |
| Editorial cap | 5 | — | live setting 1 | |
| Timezone | IST hardcoded in about 20 places | `site.json` timeZone | — | |

Over every agent key above, a value saved in the admin wins (`app/admin_settings/store.py:5`); the saved values were
not readable (unverified, no database access and the MCP refuses hyphenated group ids).

**Tenant neutrality:** about 283 lines in `src/` and `seo-agent/` hardcode jithendar.com specifics: domain and
service URLs, prompts naming the site, brand terms, an ad publisher id default, storage key prefixes, cache channel
names, metric name prefixes, Kubernetes secret names in UI copy, image registry owner and IST. This conflicts with the
rule that MOKS-CMS holds no site-specific logic.

## 12. Documentation drift

| Doc | Out of date on |
|---|---|
| `docs/seo/EXECUTION.md` | says a time limit gives `failed` (code: `timed_out`); says no flow retries (two do) |
| `docs/seo/CREWS.md` | "three crews", Anthropic SDK and old model env vars, pgvector, writer tools |
| `docs/seo/COSTS.md` | old budget file and env vars that do not exist |
| `docs/seo/REVIEW_WORKFLOW.md` | Message Batches API and a direct provider key; no calendar approval |
| `docs/seo/EDITORIAL_AUTOMATION.md` | contradicts itself on drafting; no word on the Git approval bypass; old settings paths and a missing function name |
| `docs/CALENDARS.md` | says there is no week or month grid (the Plan page has one) |
| `docs/OBSERVABILITY.md` | omits three metrics; no mention of the unexported validation counter |
| `docs/LLM_GATEWAY.md` | contradicts itself on images; omits the two non-gateway paths |
| `docs/seo/CATALOGUE.md` | claims every crew is listed (Phase 3 agents are not) |
| `site:crewconfig/README.md` | counts disagree with the manifest |

---

## 13. Prioritized backlog

Priority: **P0** fix first, risk of outage, spend or unapproved publishing; **P1** reliability and correctness;
**P2** quality, cost and clarity. Each item names the phase that should own it. Nothing here is implemented in
Phase 01.

| # | Pri | Item | Findings | Phase |
|---|---|---|---|---|
| 1 | P0 | Owner decision: raise the LiteLLM team budget or give it a reset period, and set a cap on the agent key. This is a LiteLLM admin change, not a code change | G-AI-1 | Owner now; alerting in 15 |
| 2 | P0 | Require approval for Git-source items unless a person with publish rights pushed them; refuse `posts:draft` from creating auto-scheduled items | G-SEC-1 | 12 |
| 3 | P0 | Map soft failures to a distinct terminal state (or `failed`) so run history, metrics and events see them | G-EV-1 | 02 |
| 4 | P0 | Sweep isolated runs that stay queued past a bound; release their target | G-RUN-2 | 02 |
| 5 | P1 | Bounded automatic retry for lost or transient research, drafting and image runs; notify on final failure | G-RUN-1, G-OBS-3 | 02 |
| 6 | P1 | Make `moveTo`/`writeChanges` transactional; publish after the compare-and-set | G-RUN-4 | 02 |
| 7 | P1 | Claims for publish requests, drafting start and stuck alerts so overlapping workers cannot double-act | G-RUN-6, G-RUN-10 | 02 |
| 8 | P1 | Alert on agent-down fallback; repair the two calendar items in contradictory states by recovery logic, not hand edits | G-RUN-7, G-RUN-3 | 02 |
| 9 | P1 | Idempotency keys for job relay, news dispatch, fan-out and custom-flow children | G-RUN-8, G-RUN-9 | 02 |
| 10 | P1 | Investigate the database pool exhaustion of Dec 14 (pool sizing per pod versus concurrent runs) | G-RUN-11 | 02 |
| 11 | P1 | Calendar workspace reads without the reconcile-on-GET and with SQL date filtering and pagination | G-PERF-1 | 03 |
| 12 | P1 | One menu item for the Calendar workspace; retire redirect pages and the older calendar API tree | G-DUP-8, G-DUP-9 | 03 |
| 13 | P1 | Per-run discovery funnel accounting (found, merged, deduped, rejected, created) and run discovery only when a source is due | G-PERF-2, G-DUP-2 | 04 |
| 14 | P1 | Configure or disable X discovery; decide whether news ingest belongs inside discovery or in news jobs, not both | G-DUP-2, G-DUP-7 | 04 |
| 15 | P1 | Route news topics through validation and ranking, or give them an explicit audited fast lane with its own cap | G-QC-1 | 05 |
| 16 | P1 | Demand thresholds that actually decide; explainable, configurable scoring | G-CFG-4 | 05 |
| 17 | P1 | Enforce the owner's per-run cap on the web side and keep a per-run total; guard "all" with spend limits | G-CFG-1, G-CFG-2 | 06 |
| 18 | P1 | Add Lab research cost to the run cost and the token cap; route it through LiteLLM; put vision and prompt-review calls under the cap | G-AI-2, G-AI-3, G-AI-4 | 07 |
| 19 | P1 | Claim-to-evidence records in research and drafting | G-QC-6 | 07 and 11 |
| 20 | P2 | Writing quality: focus keyword and source-reference failures seen live become pre-save checks the writer can fix | live draft failures | 08 |
| 21 | P1 | Media: a rejected-every-image result is a failure or a hold, never a silent keep | G-QC-3 | 09 |
| 22 | P2 | Lab: decide on the two unused pool emulators; reverify only when a post is due | G-PERF-3, drift | 10 |
| 23 | P1 | Quality checks on by default for automation; one approval path with the same checks | G-QC-2, G-QC-5 | 11 |
| 24 | P1 | Publish requests approve a content hash and refuse later edits | G-QC-4 | 12 |
| 25 | P2 | One publication system for calendar and optimization drafts | G-DUP-3 | 12 |
| 26 | P2 | Consolidate the five RAG indexing paths into queue plus one full rebuild | G-DUP-1 | 13 |
| 27 | P2 | Remove the dead news crew and its admin skills, dead inputs and test-only code | G-DUP-5, G-DUP-6, G-DUP-9 | 13 |
| 28 | P2 | Schedule or retire `recommendations_flow`; clean FLOW_OWNED_JOBS | G-DUP-4 | 14 |
| 29 | P2 | Bound performance audit deep analysis; batch internal linking GSC calls | G-AI-5, G-PERF-4 | 14 |
| 30 | P1 | Apply the editorial alert rules, fix the two broken rules, add dispatcher, backup and spend alerts, and a delivery route | G-OBS-1, G-OBS-2 | 15 |
| 31 | P2 | Export the validation counter, widen the topics gauge, fix agent metric labels, audit severities | G-EV-3, G-EV-4, G-EV-5 | 15 |
| 32 | P2 | Align timeouts (agent 240 s vs gateway 120 s), RAG mode, crew bounds, MCP rate limits; pin images | G-CFG-3, G-CFG-5..7, drift | 15 |
| 33 | P2 | Move jithendar.com specifics out of moks-cms into site configuration | section 11 | 15 (plan), later phases |
| 34 | P2 | Bring crewconfig to format 3 and add the DB-only schedules to Git; fix the MCP settings regex | drift, G-DEP-2, G-DEP-5 | 15 |
| 35 | P2 | Update the stale docs listed in section 12 as each phase touches the area | section 12 | each phase |

## 14. Unknowns

- Rows of `seo_flow_schedules` and `news_jobs`, including the cron of the renamed `schedule_topic_flow` row and
  whether rows exist for `seo_intel_sync_flow`, `editorial_feedback_flow` and `backup_flow` beyond the Git one. No
  database access.
- Agent settings saved in the admin (`seo_agent_settings`). The MCP rejects the hyphenated group ids.
- LiteLLM's stored model list, keys and budgets beyond what `get_llm_usage` returns.
- Whether production Lab research routes through LiteLLM (`SEO_LAB_RESEARCH_LLM_BASE_URL` is in a Secret).
- The web job lease behaviour behind `/jobs/run` (G-RUN-8).
- Live pod counts, image digests and Secrets. No cluster access by instruction.
- Grafana dashboards (kept in a repository that was not cloned).
