# Phase 01 findings reconciled against later PRs

Every finding of the Phase 01 audit ([editorial-gap-analysis.md](editorial-gap-analysis.md)) checked against the
pull requests merged after it (#571 onward). Read with [implementation-progress.md](implementation-progress.md).

Checked on 2026-12-15 against master at a0d3d47a (#578). A finding counts as fixed only where a merged PR changed the
behaviour it describes; "Verified open" means the code was re-read on that date and still shows it; "Open" means no
later PR touched it and it was not re-read.

**PRs since the audit.** #571, #572, #573 and #576 changed admin page layout only (phone polish, Visitor analytics
folded into Search & traffic) and touch no finding. #574 (Phase 02, D-340), #575 (Phase 04), #577 (test only), #578
(Phase 02) and #579 (Phase 04) are mapped below.

Statuses: Fixed · Partly fixed · Verified open · Open · Owner decision.

## Highest severity

| Finding | Status | Evidence | Owner phase |
| --- | --- | --- | --- |
| G-AI-1 LiteLLM team budget nearly spent, no reset period | Owner decision | Re-read 2026-12-15 19:55 UTC: $84.51 of $100, no period, no reset; key `jithendar-agent` $70.98, no maximum. Nothing changed (owner: leave budget for now). Owner asked for a spend alert: #585 (D-345) emails at 80/90/95/100% | Owner now; alerting 15 |
| G-SEC-1 `posts:draft` key can create an auto-scheduled Git item | Open | No later PR touched Git-source approval | 12 |
| G-EV-1 Failed outcomes recorded as `succeeded` | Partly fixed | #578: `research_failed`, `research_insufficient`, `images_failed`, `failed_validation`, quality `unverified`, test `incomplete` now end `failed` (error type `outcome`). Kept `succeeded` on purpose, with the reason in `app/runs.py`: `images_partial`, `publish_refused`, `nothing_stored`. Custom-flow `stopped` (a condition step that stops the flow by design) still ends `succeeded` | 02 |
| G-QC-1 News topics skip validation, ranking and caps | Fixed | #603 (D-353, deployed 2026-12-16 02:24 UTC): a news story becomes a topic, validated by `validate_calendar_topic_flow` and ranked and capped by `schedule_topic_flow`; not yet seen in production (no news run has selected a story since 2026-11-24) | 05 |
| G-OBS-1 No editorial alert applied, no Alertmanager | Partly fixed | Email through the site's notification path now covers spend (#585), stopped agents, failed and overdue backups and restores, and missed schedules (#615). The web app has an Alertmanager webhook receiver that emails each notification through the same path (D-374). Alertmanager itself and the 29 Prometheus rules still need the cluster repository change applied by the owner | 15 |

## Runs and state (Phase 02 backlog rows 3 to 10)

| Finding | Status | Evidence | Owner phase |
| --- | --- | --- | --- |
| G-RUN-1 Almost no automatic retry, no notice | Notice fixed with G-OBS-3; retries still open: kept off on the owner's call (2026-12-16), they spend model budget | `catalogue.py`: only `find_content_topics_flow` and `schedule_topic_flow` are retryable; `FLOW_RETRY_ATTEMPTS` defaults to 0 | 02 |
| G-RUN-2 Isolated runs stuck in `queued` never swept | Fixed | #578: `recover` fails a pod run still queued after `FLOW_QUEUE_MAX_WAIT_SECONDS` (default 3 h) and frees its target; a run a pod claimed meanwhile is never touched | 02 |
| G-RUN-3 Stuck items notified, never recovered | Re-assessed: the three live items match the D-188 status table; failed checks re-run after an edit; a failed research run needs a new run (model spend), held with row 5 | progress 2026-12-16-01 | 02 |
| G-RUN-4 State changes not transactional | Fixed | #588: `moveTo` and the lifecycle `writeChanges` write the move and its history row in one statement; `scheduleAutomatically` writes the planned time only while the item is open and puts the post back to a draft when the item closed meanwhile. The publication path itself is transactional since #574 | 02 |
| G-RUN-5 Long waits inside pods | Open | — | 02 (not in backlog rows) |
| G-RUN-6 Web loops guarded per process only | Fixed | #574: publish claims carry the run id, approval, eligibility and publish run in one transaction over the locked row, concurrent publish callbacks publish once. Row 7 PR: `stuckAlertTick` and `startDueDrafts` claim one round per replica (`claimRound`) | 02 |
| G-RUN-7 Agent outage switches to legacy path with no alert | Fixed: email after 10 minutes down and on recovery, metrics and rule `SeoAgentLegacyFallback` | #591 | 02 |
| G-RUN-8 Job relay retries without idempotency key | Fixed: `run_job` goes through `once()` and carries a key per run | #593 | 02 |
| G-RUN-9 No idempotency key on news dispatch, fan-out, custom children | Fixed: all three pass `idempotency_key` to `kickoff` | #593 | 02 |
| G-RUN-10 `claimPublication` does not check the claiming run | Fixed | #574: claims and publishes carry the run id; another run cannot take an active claim | 02 |
| G-RUN-11 Database pool exhaustion on Dec 14 | Investigated: a burst of hand-started runs and their children ran out of database connections (8 PoolTimeout, 3 lost); runs now say which setting to lower; setting the pod limit is the owner's call | #596 | 02 |

## AI and LiteLLM

| Finding | Status | Evidence | Owner phase |
| --- | --- | --- | --- |
| G-AI-2 Two paths can bypass LiteLLM | Partly fixed | #604 (D-352): Lab research refuses a model URL off the LiteLLM host; production already used LiteLLM. Embeddings mode `api` (off; production uses in-cluster Ollama) unchanged | 07 |
| G-AI-3 Lab research cost not in run cost or token cap | Fixed | #604 (D-352) | 07 |
| G-AI-4 Prompt review, vision and auditor calls bypass the token cap | Fixed | #604 (D-352): image review, alt text and visual audit calls stop at the cap; prompt review already counted (`run.add`) | 07 |
| G-AI-5 Performance audit deep-analyses every flagged article | Fixed | PR "Phase 14: bound the performance audit and batch internal linking's Search Console calls": a run with no `deep_max` analyses at most `SEO_PERFORMANCE_DEEP_MAX` (default 10) flagged articles, most-seen first | 14 |
| G-AI-6 A retried discovery run can buy news labels again | Open | — | 04 |
| G-AI-7 Per-run token cap doubled in production | Open | — | 15 |
| G-AI-8 Report narrative and seo_ml model use | Open | — | 14 |

## Security and quality

| Finding | Status | Evidence | Owner phase |
| --- | --- | --- | --- |
| G-SEC-2 Least privilege declared for few flows | Open | — | 15 |
| G-QC-2 Quality review off | Partly fixed | #598 (D-355): with Quality review off, the rule-based critical blockers still hold approval, publishing and automation; model checks still follow the switch | 11 |
| G-QC-3 Media keeps the best "safe" image when all are rejected | Partly fixed | #578: an `images_failed` run now ends `failed`. Keeping the best image when the reviewer rejects all is unchanged | 09 |
| G-QC-4 Edits after a publish request skip approval | Partly fixed | #574: approval is checked inside the publishing transaction, and an admin's own publish approves exactly what it saves. Approving a content hash (backlog row 24) is not done | 12 |
| G-QC-5 `approvalFromQualityReview` skips `approvePublication`'s checks | Fixed | #598 (D-355): both approval paths refuse while a critical quality blocker stands. KAN-184 (D-383): the quality review's approval is `approvePublication`, with its state checks too (test) | 11 |
| G-QC-6 No claim-to-evidence record | Fixed | #583 (D-347): each research claim keeps its support status and evidence records (source, retrieved excerpt, version, time); the draft's own claims are recorded with evidence, verdict and a person's decision in #598 (D-355) | 07, 11 |

## Events, metrics and observability

| Finding | Status | Evidence | Owner phase |
| --- | --- | --- | --- |
| G-EV-2 Triggers misattributed | Open | — | 15 |
| G-EV-3 Validation counter not exported; topics gauge incomplete | Fixed | #621: `moks_editorial_topic_validation_total` exported; deleted, archived and trashed topics counted | 15 |
| G-EV-4 Audit severities all info; audits outside the transaction | Fixed (KAN-184, merged 88fa371) | Editorial warnings and notices mapped (test); the 13 calendar publication audits commit with the caller's transaction (test). KAN-184 (D-383): settings, pause and resume audits commit in the settings transaction, with severities for `editorial.*` (test) | 15 |
| G-EV-5 Agent metric names collapsed; crew_test gaps | Fixed | #621: every agent of every crew has its own label (test). D-450: a crew with nothing to replay says it has no Test run; the visual crew has none on purpose (it would spend the image budget), the news crew is retired | 15 |
| G-OBS-2 Two rules point at things that do not exist | Fixed | #615 removed the two `seo_llm_budget_used_ratio` rules (LiteLLM budgets are covered by #585) and pointed SeoFlowStale at the schedule settings and the dispatcher | 15 |
| G-OBS-3 No notice after a final failure | Fixed: one email as soon as items enter a failed step (on by default, can be turned off under Stuck items) | #612 | 02 |

## Duplication

| Finding | Status | Evidence | Owner phase |
| --- | --- | --- | --- |
| G-DUP-1 Five RAG indexing paths | Fixed | D-363 (Phase 13 follow-up): two paths remain, the web app's change queue (drained by `rag_sync_flow`) and one full rebuild that `rag_reindex_flow` and `reindex_flow` both run; publish_flow's reindex step and the agent's queue-every-post path removed | 13 |
| G-DUP-2 Seven topic entry points; news ingest twice | Reviewed, kept (D-450) | #575 records a run ledger but keeps every entry point; both triggers call one ingest that fetches a source only when its interval has passed, one ingest at a time | 04 |
| G-DUP-3 Two publication systems | Reviewed, kept (D-450) | Calendar publishing reuses the optimization path's live checks and alert; the two state machines publish different things | 12 |
| G-DUP-4 `recommendations_flow` unscheduled | Fixed | Same PR: `recommendations` and `drafts_weekly` are covered by the weekly recommendations schedule (its prepare step refreshes the rules), the two reports by `report_flow`; `FLOW_OWNED_JOB_SCHEDULES` names the schedule for each and a test checks each exists. `recommendations_flow` stays the on-demand run | 14 |
| G-DUP-5 News crew has no live caller | Fixed | D-365 | 13 |
| G-DUP-6 Six admin skills target the dead news crew | Fixed | D-365 | 13 |
| G-DUP-7 News runs recorded twice | Reviewed, kept (D-450) | `news_runs` holds the desk's counters, `seo_flow_runs` the flow ledger | 04 |
| G-DUP-8 Two admin API trees for calendar items | Reviewed, kept (D-450) | The two trees expose different actions; none is duplicated | 03 |
| G-DUP-9 Dead code and redirect-only calendar pages | Fixed or kept: test-only `listTopics`/`queryTopics` removed (D-367); redirect pages kept for old links, reindex inputs documented as no-ops (D-450) | D-367, D-450 | 03, 13 |

## Configuration and deployment

| Finding | Status | Evidence | Owner phase |
| --- | --- | --- | --- |
| G-CFG-1 Per-run cap clamped and not enforced on the web side | Open | Live setting still 1 per run | 06 |
| G-CFG-2 "All valid topics" starts every item at once | Open | — | 06 |
| G-CFG-3 Agent 240 s vs gateway 120 s timeouts | Open | — | 15 |
| G-CFG-4 Demand never rejects | Partly fixed | #582 (D-343): explainable, configurable opportunity scoring; demand thresholds remain settings with none set live, and no demand data still passes (emerging topics are never rejected for it) | 05 |
| G-CFG-5 Crew bounds differ | Open | — | 15 |
| G-CFG-6 `RAG_MODE: vector` has no effect | Open | — | 15 |
| G-CFG-7 Kong and app MCP rate limits differ | Open | — | 15 |
| G-CFG-8 Settings saves without a lock | Fixed | Settings saves, pause and resume run under a transaction-scoped advisory lock; a concurrent pause and save keep both (test, fails on the old code) | 15 |
| G-DEP-1 LiteLLM aliases not in the Git model list | Open | — | 15 |
| G-DEP-2 `seo_intel_sync_flow` has no crewconfig file | Open | — | 15 |
| G-DEP-3 Cache bus Redis tenant not provisioned | Open | — | 15 |
| G-DEP-4 Langfuse tracing cannot work as deployed | Open | — | 15 |
| G-DEP-5 MCP `get_settings` rejects hyphenated group ids | Fixed | #621, test over every `agent.*` group | 15 |

## Performance

| Finding | Status | Evidence | Owner phase |
| --- | --- | --- | --- |
| G-PERF-1 Calendar GET reconciles and reads up to 1500 rows | Open | — | 03 |
| G-PERF-2 Discovery starts a pod every hour | Open | #575 records why each run asked or skipped each source; the hourly pod is unchanged. The owner stopped the finder on 2026-12-15 | 04 |
| G-PERF-3 Reverify starts a pod every hour | Open | — | 10 |
| G-PERF-4 internal_linking's sequential calls | Fixed | Same PR: `internal_linking_flow` fetches each article's queries once per run, in one batched call per source article (`POST /gsc/queries/articles`), with per-article calls only against an older web app | 14 |
| G-PERF-5 Calendar sync and metrics scrape unbounded | Open | — | 15 |
| G-PERF-6 rag_reindex one by one; manager polls every 2 s | Open | — | 13 |

## Backlog rows owned by Phase 02

| Row | Priority | Status |
| --- | --- | --- |
| 3 Soft failures to a terminal failed state (G-EV-1) | P0 | Partly fixed (#578; custom `stopped` left) |
| 4 Sweep isolated runs stuck in `queued` (G-RUN-2) | P0 | Fixed (#578) |
| 5 Bounded retry for research, drafting and images; notice on final failure | P1 | Verified open |
| 6 Transactional `moveTo` and `writeChanges`; publish after the compare-and-set | P1 | Verified open |
| 7 Claims for publish requests, drafting start and stuck alerts | P1 | Partly fixed (#574) |
| 8 Agent-down alert; repair contradictory items by recovery logic | P1 | Open |
| 9 Idempotency keys for relay, dispatch, fan-out, custom children | P1 | Open |
| 10 Database pool exhaustion | P1 | Open |

## Follow-up batches (2026-12-18)

The owner asked on 2026-12-18 to fix what the 2026-12-17 review left open or partly fixed.

| Row | Finding | Batch 1 (D-447) |
| --- | --- | --- |
| 6 | G-RUN-4 publish before the compare-and-set | Reviewed, kept: a scheduled post is set for a future slot and the take-back undoes it |
| 7 | G-RUN-6 publish requests per process | Fixed: each request claimed by one worker, re-read, released |
| 11 | G-PERF-1 Calendar reconcile on draft | Partly fixed: a new draft reconciles only its item; list paging later |
| 13 | G-PERF-2 discovery pod every hour | Partly fixed: no pod when discovery is off or no source is due; funnel counts unchanged |
| 20 | Focus keyword and source failures | Fixed: limits told to the writer upfront; linked research sources count |

| Row | Finding | Batch 2 (D-449) |
| --- | --- | --- |
| 32 | Timeouts, RAG mode and agent bounds | Partly fixed: a crew waits for a model call as long as the gateway may retry it, then cancels it; RAG mode already documented; bound mismatch left to the owner |
| 35 | Out-of-date docs | Fixed: EXECUTION, CREWS, REVIEW_WORKFLOW, OBSERVABILITY, settings reference |

| Row | Finding | Batch 3 (D-450) |
| --- | --- | --- |
| 12 | G-DUP-8/9 calendar API trees, menu, redirect pages | Reviewed, kept: no action in both trees; menu owned by D-448; redirects keep old links |
| 14 | G-DUP-2/7 news ingest twice, two run ledgers | Reviewed, kept: one guarded ingest, per-source intervals; X discovery is the owner's setting |
| 25 | G-DUP-3 two publication systems | Reviewed, kept: shared checks and alert, two different state machines |
| 31 | G-EV-3/4/5 metrics, audits, crew_test | Fixed: crew Test run text for a crew with nothing to replay |
| 33 | Site specifics in code | Not started: planned for a later phase |
