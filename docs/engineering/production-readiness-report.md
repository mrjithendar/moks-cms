# Production readiness report: the 15 editorial phases

Phase 15 review, 2026-12-16, refreshed 2026-12-18 (production read again 01:30 to 01:50 UTC; section 0). This report checks every merged phase against the owner's specification and the
acceptance targets, using evidence only: a PR, a commit, a CI run, a test run in this review, or a read-only
production reading. A check that could not be run is listed as blocked, with the exact reason. Nothing in this
review changed production resources, production data or repository settings.

**Recommendation: not ready to call enterprise production ready.** The platform runs in production and the
highest-risk defects found by the Phase 01 audit are fixed and tested (unapproved or stale content can no longer
be published, a lost or repeated callback cannot publish twice, stuck runs now end and notify). It is not ready
for the claim the specification asks for, for four reasons, each detailed below:

1. Fixes for all four High findings from this review are on master (section 6a). Three are closed: the reader-page
   leak (Phase 10, #629 and #638), market mixing (Phase 14, #631, D-364) and the fake-screenshot guard (Phase 09,
   #632 and #641; word lists can still miss a phrasing). One is partly closed: the publishing record for corrections
   (Phase 12 and 13, #630) leaves a best-effort approval record and an audit trigger that lets one email in `detail`
   be swapped. All four went live with the release of #644 (rollout 04:11 UTC); none has been exercised by a
   production run since. #630 also broke master's tests until #644
   (and #639 until #643), both merged by 04:00 UTC. The P0 from the audit (G-SEC-1, a
   `posts:draft` key scheduling a Git item without approval) is fixed on master by #605.
2. Browser checks: the Calendar runs at all six widths in CI (KAN-167, section 5); the other admin pages have no
   browser run at those widths. The recovery rehearsal ran in code (an empty database and bucket, row counts and
   media checksums checked), and three more production backups completed and verified (2026-12-16 06:02, 2026-12-16
   20:48 and 2026-12-17 20:46 UTC), but no real archive has been restored outside production: its key is only in
   the cluster, so that is an owner step (section 8).
3. Several phases have no production run yet after their code went live: Phase 04 (the topic finder is off by
   the owner's choice) and Phase 07 (no research run since #604; editorial automation is paused). Phase 06 has one:
   a manual scheduling run on 2026-12-17 at 03:13 UTC scheduled one topic, held to the owner's cap of one per run.
4. Alerts: Alertmanager is live in the cluster since 2026-12-17 and the cluster's rule file matches all 78
   generated rules (section 0). Its delivery to the site failed until 14:42 UTC that day and has logged no error
   since; whether an alert email reaches the owner's mailbox is still unconfirmed. Master has no required checks
   yet: the ruleset is written out for the owner to import (GitHub refused it from here), and on 2026-12-18 it was
   still not imported.

Reviewed head: moks-cms master `99d46bbc (after #620)`. Readings in production were taken through the site's read-only MCP
tools on 2026-12-16 between 01:50 and 03:00 UTC.

## 0. Refresh, 2026-12-18

Read-only readings through the site's MCP tools and the cluster's read-only MCP, 01:30 to 01:50 UTC, plus one
comparison run in this repository. Nothing was changed.

| Item | Reading | Change since 2026-12-16 |
|---|---|---|
| Alertmanager | Pod `alertmanager` in `monitoring`, Running 2/2, started about 10:30 UTC on 2026-12-17 | Live (was merged, not live) |
| Rules in the cluster copy | `python3 scripts/build-alerts.py --compare` against k8s-deployments master `afd713a`: all 78 generated rules in 8 groups match | Merged in k8s-deployments #136, #139, #163, #164 and #196; the next row shows Prometheus loads them (was: 29 rules not in the cluster) |
| Alerts reaching Alertmanager | Its log shows `SeoFlowStale`, `AgentSloQueueAgeHigh`, `MoksMetricsDown` and `AlertmanagerNotificationsFailing` routed to the `site` receiver, so Prometheus loads generated rules | New |
| Delivery to the site | Failed 14:27 UTC (token file missing), then 404 until 14:42 UTC on 2026-12-17; no delivery error logged after that, to 01:30 UTC on 2026-12-18 | Webhook token now set |
| Alert email to the owner | Not confirmed: no reading here shows that a message arrives | Unchanged |
| Ruleset on master | `GET /repos/mrjithendar/moks-cms/rulesets`: only `protection-rules` (id 26373781); `GET /rules/branches/master`: no rules | Unchanged: not imported |
| Backups | 2026-12-16 20:31 UTC: 305 MB, 175 tables, 131,116 rows, 774 files, signature valid, verified again 2026-12-17 03:31 UTC. 2026-12-17 20:31 UTC: 305 MB, 220 tables, 132,011 rows, 774 files, signature valid, verified | Two more daily backups, both verified |
| Restores | No restore operation among the newest ten backup operations | Unchanged: real archive not restored |
| Phase 06 | `schedule_topic_flow`, 2026-12-17 03:13 UTC (manual): one topic scheduled, capacity limited by the owner's cap of one per run; two `validate_calendar_topic_flow` runs before it | First production run |
| Phase 07 | No research or drafting run in the run history since 2026-12-16 | Unchanged |
| Releases | #777's release (merged 00:39 UTC) built and published, and the site pods restarted about 00:50 UTC (Running 2/2); its `rollout` job failed at 01:08 UTC because `deployment/lab-tool-cache` was not ready within 25 minutes (the cluster's API server also restarted about 01:02 UTC). At 01:45 UTC that Lab pod was still 1 of 2 containers ready. Lab only; none of the 15 phases depends on it | New |
| CI on master | Five Lab test files failed on master after 20:00 UTC on 2026-12-17: their plan fixture's fixed `moks:expires-at` had passed. Fixed with this refresh (the tests set it to now + 6 hours) | New |
| Model budget | $85.16 of $100 at 2026-12-17 03:05 UTC (from that scheduling run's capacity check) | Up from $84.82 |

Later work is reported in the enterprise hardening report ([enterprise-readiness-report.md](enterprise-readiness-report.md),
KAN-158) and its final acceptance runbook and 72-hour plan (KAN-178); this report does not repeat them.

## 1. Architecture

The as-built architecture is in [editorial-architecture.md](editorial-architecture.md) and is unchanged by the 15
phases except for the parts below. The diagram shows the system with what the phases added (bold).

```mermaid
flowchart LR
  subgraph NS["Kubernetes namespace jithendar"]
    WEB["jithendar-com web<br/>KEDA 2..8"]
    WORKER["jithendar-com-worker<br/>ticks, job queue, callbacks<br/><b>backup and schedule health,<br/>spend and agent-down emails</b>"]
    AGENT["seo-agent API<br/>execution manager, schedules, MCP"]
    DISP["CronJob seo-flow-dispatcher"]
    RUN["Flow run Jobs<br/><b>evidence checks, Lab cap</b>"]
    LAB["Lab Jobs and pool"]
  end
  PG[("PostgreSQL<br/><b>approval hash, publish claims,<br/>idempotency keys, evidence records,<br/>discovery ledger</b>")]
  LLM["LiteLLM gateway"]
  RAG["moks-rag + Qdrant"]
  R2[("Cloudflare R2<br/>backups")]
  PROM["Prometheus<br/>(rules generated, <b>not applied</b>)"]
  MAIL["Owner email<br/>(existing notification path)"]
  DISP --> AGENT --> RUN
  RUN -->|callbacks| WORKER
  RUN --> LLM
  RUN --> RAG
  RUN --> LAB
  WEB --> PG
  WORKER --> PG
  WORKER --> R2
  WORKER --> MAIL
  WEB -. metrics .-> PROM
  WORKER -. metrics .-> PROM
  AGENT -. metrics .-> PROM
```

```mermaid
stateDiagram-v2
  [*] --> new: discovery, news or a person
  new --> valid: validation (12 checks, 7 outcomes)
  new --> held: too few sources or no data
  new --> rejected
  valid --> scheduled: deterministic ranking, per-run cap
  scheduled --> research: evidence records, source priority
  research --> drafted
  drafted --> images
  images --> review
  review --> approved: content hash recorded
  approved --> published: claim + recheck in one transaction
  approved --> review: content changed after approval
  published --> reverified
```

## 2. Phase by phase

Status words follow [implementation-progress.md](implementation-progress.md). "Met" means the requirement is in
code on master and a named test covers it; "not verifiable here" means it needs a browser, a cluster or a
production run this review could not do.

| Phase | Status after review | What is met | What is not met or not verifiable here |
|---|---|---|---|
| 01 Architecture audit | Met | Architecture, workflow inventory, gap analysis with 35 backlog rows, reconciliation (#570, #581) | None for the audit itself; its findings are carried by later phases |
| 02 Workflow reliability | Mostly met | Approval bound to a content hash and rechecked in the publish transaction; banned or demoted approvers refused; lost and repeated claims replay safely; post-publication work reconciled; one-replica rounds; idempotency keys; stuck runs end failed and email (#574, #578, #588, #589, #593, #596, #612). 176 + 47 web tests and 274 agent tests pass | Recovery is manual: automatic retries are off by the owner's choice; since KAN-177 (D-391) a failed draft resumes from the failed stage and reuses its research. No test of a provider failing part way through a flow. Concurrency is tested in PGlite (one connection), not against real PostgreSQL lock contention |
| 03 Unified calendar | Met in code, not browser verified | One Calendar entry with no children; old pages merged as panels; seven counts; server-side paging and SQL date filters; one searchable settings page (#580). 137 tests pass | No screenshots or browser checks (blocked). The old `/api/admin/seo/calendar` read still reconciles and filters in memory (G-PERF-1). The old Pipeline address drops its query string. Two planner moves at once can both pass the conflict check (no row lock) |
| 04 Topic discovery | Code met, not measured | Run ledger with every candidate placed or marked unaccounted; manual refresh respects provider limits; release feeds (#575, #579). 219 web and 90 agent tests pass | No after-measurement: the finder is off by the owner's choice. Supply sources for updated docs, declining articles and competitors are deferred. The hourly pod still starts when no source is due (G-PERF-2); news ingest runs twice (G-DUP-2, G-DUP-7) |
| 05 Validation and ranking | Mostly met | Seven-factor score with editable weights; twelve checks; seven outcomes; emerging topics kept; duplicates merged; news uses the same path (#582, #592, #603). Tests pass (100 web, 188 agent across 05 to 07) | The valid, invalid or held verdict still comes from a model, with code rules on top. The scheduler counts a missing factor as 0 (`topic_ranking.py:330`), against the no-data rule. Weights not yet fitted to results (no 28-day data) |
| 06 Scheduling | Met in code, not run in production | Mandatory 7-topic test; `FOR UPDATE SKIP LOCKED` plus an advisory lock; per-run cap enforced on both sides; no duplicate slots; strategies and category spread (#594, #610) | No scheduling run read in production. The web-side limit is read before the lock, so two commits from one run at the same moment could pass it (the agent sends them one at a time) |
| 07 Evidence research | Mostly met | Retrieved text must support a claim (no model decides); source priority, versions and stale sources; generated content never trusted as evidence; Lab and vision calls under the run cap (#583, #597, #604, moks-rag #49) | Evidence records now show in the Calendar row (#620, D-361); retrieval evaluation measures citation support (#628). No production research run since #604. `attribute()` still accepts `verified` from a caller that sends no support field |
| 08 Content writing | Mostly met | Section rewrites, author notes, writing standards (#584). 57 tests pass for 08 and 09 | Human-reviewed scoring of AI drafts needs live drafts. The image planner uses the writer's image requirements since KAN-174 (D-390). A `#` comment inside a code fence counts as a heading, so that section fails twice and the draft ends generation_failed (no data loss) |
| 09 Visual generation | Partly met | Content-aware visuals, provenance, duplicate checks (#586) | #632 and #641 merged: plain requests, "stylized", screengrab wordings, written-out commands and the same requests in 11 other languages are refused, and only the five server-built prompts skip the check (`sitePrompt`, not the prompt text). Still open: fixed word lists can miss a phrasing; the server-built prompts embed the article title, which a person can edit. Diagram duplicates compared by bytes only; SVG skipped |
| 10 Lab verification | Partly met | Verification records, reverify, flagship test in CI (#595, #602, #607) | #629 merged: k3s-ro output withheld, the environment line chosen per mode, records checked before a pass; #638 (D-349 addendum) shows a pass only with the lab manager's HMAC signature for that command and mode. Before them, the reader page "How we tested this" could show node names, pod names, public IPs and internal hosts from k3s-ro blocks, and always said the test ran on disposable systems. After #638, records stored before it read "Needs a person to check" until the next lab run; the signature covers the command and exit code, not the output. KAN-182 (D-382): attestation v2 also signs the output, the runtime facts and the article; the page's isolation wording comes only from those facts, v1 passes show as partial attestation, and an unsigned Git import is stored as Not verified by the Lab |
| 11 Quality and accuracy | Partly met | Claim checks, blockers on both approval paths and automation (#598) | With the quality gate off, missing mandatory evidence is not a critical blocker (`checks.ts:864`). Baseline is thin: 133 of 136 rows share one commit and all 881 claims are needs_review |
| 12 Publishing governance | Mostly met | #605 merged: Git publish rights, text-bound publish requests, append-only publication record (D-354). G-SEC-1 test passes on master and failed on the code before it; 29 tests pass with #613's | Backlog row 25, governed rollback, and the sitemap, internal-link and promotion checks are not done. #630 (migration 0107) records optimization drafts and corrections in the publishing record and requires a person to approve or roll back; the approval record at scheduling time is still best effort. The audit trigger lets an update that mentions "erased user" rewrite detail |
| 13 Self-maintaining content | Partly met | #613 merged (D-356): dependency inventory, statuses, pass, fail, correct, pass test (25 tests pass) | Backlog rows 26 and 27 not done. A correction under test can starve the live article's weekly verification |
| 14 SEO intelligence | Mostly met | Markets storage, mobile ranks, decay, refresh, SERP features with actions (#601, #614, #618). 75 tests pass | #631 merged (D-364): keyword metrics no longer fall back to another market, and the rank readers in `strategy.ts` and `research-briefs.ts` filter by market. No test covers another market's rank in strategy. Topic cluster coverage (#622) and per-article AI citations (#627, D-360) merged. Competitor gaps and competitor backlinks not built |
| 15 Production readiness | In progress | Backup, restore and schedule alerts by email, dead alert rules removed (#615, D-357); validation counter, every crew agent labelled, hyphenated MCP settings groups (#621) | See sections 5, 7 and 10 |

The coordinator has sent each High finding to its phase's thread. This review rechecks each one when its fix merges.

### 6a. High fixes: review status (04:05 UTC)

Read-only review of each fix's diff against its finding, with the targeted tests run locally.

| Finding | PR | State | Closes it? | Left open |
| --- | --- | --- | --- | --- |
| Phase 09 guard bypass | #632, #641 | Merged 03:24 and 03:59 UTC | Yes | #641 replaced the text-prefix exemption with a server-only `sitePrompt` flag (checked: the five callers on master) and added wordings and 11 languages. Fixed word lists can still miss a phrasing; the server-built prompts carry the editable article title. #632: 51 tests pass locally |
| Phase 10 page leak | #629, #638 | Merged 03:28 and 03:40 UTC | Yes | #638 closes the forged-pass gap with a keyed signature (from its description and tests; I did not rerun them). Git import still stores records as sent. #629: 41 web and 44 agent tests pass locally |
| Phase 14 market mixing | #631 | Merged 03:38 UTC (D-364) | Yes | No test for another market's rank in strategy; an unset market setting defaults to 2840. 102 tests pass |
| Phase 12 second publish path | #630 | Merged 03:38 UTC (migration 0107) | Mostly | Approval record at scheduling is best effort; the 0107 trigger lets an update swap one email in `detail` for another; its rollback deletes draft and rolled-back records (export first). 46 tests pass |

## 3. Acceptance targets

| Target | Status | Evidence |
|---|---|---|
| Zero duplicate publications | Met in code; production clean | Unique index plus claim and replay rules (Phase 02, D-340, #593); tests "two publish callbacks at once publish once" and "a retry after a successful publication never publishes twice". Production: the 100 newest published posts have no duplicate addresses. One older pair shares a title (`/blog/crewai-flows-crews-jithendar-com`, Nov 16, and `/blog/crewai-flows-crews-jithendar-com-seo-agent`, Nov 18), from before the phases. The tests run in PGlite, so real multi-connection contention is not tested |
| Zero unapproved revision publications | Met in code, one path rechecking | Edits after approval are refused (content hash, D-340); Git items need publish rights (G-SEC-1 fixed by #605, test passes). Whether #613's corrections pass through D-354 governance is being rechecked |
| Zero unexplained candidate losses | Met in code, not measured | Discovery ledger places or marks every raw candidate (#575). `unaccounted` uses max(0, …), so over-counting is hidden. No production run since the finder was switched off |
| No permanently stuck recoverable workflows | Met for known cases | Soft failures end failed, queued runs without a pod end after 3 h (#578), lost backups and restores end failed (#615; production: the backup stuck since 2026-12-15 20:49 UTC was marked failed at 2026-12-16 02:49 UTC with "Interrupted… start a backup again"). Recovery itself is manual: retries are off by the owner's choice |
| Valid evidence for technical examples | Partly met | Research evidence must be supported by retrieved text (#583, #604). Phase 10 reader pages trust stored outcomes and can state false isolation claims (High, open) |
| Actionable reason for every critical failure | Mostly met | Error text on every refusal; PoolTimeout reason (#596); backup, schedule, spend and agent-down emails name the cause. With the quality gate off, missing mandatory evidence is not a critical blocker (Phase 11) |
| Audit record per publication | Met for publishing | #605 adds an append-only publication record (D-354). Editorial audits now carry warning and notice severities, and calendar publication audits commit with their change; settings, pause and resume audits are written just after theirs (G-EV-4) |
| No horizontal tabs | Met in the editorial area | Guard test `admin-no-new-tabs` passes. Outside the editorial area, `/admin/models/labels` has a tab-like link row (pre-existing) |
| No secondary sidebar | Met in the editorial area | Guard tests pass. `/admin/crewai/runs/[id]` has an in-page sidebar (pre-existing, outside the editorial menu) |
| Exactly one Calendar menu item | Met | `admin-menu.ts:110`; test "one Calendar entry with nothing under it" (#580, D-342) |
| No mobile horizontal overflow | Calendar verified in CI | The Calendar has no sideways scroll at 375 to 1920 px in the browser job (KAN-167). Other pages: static checks only (`mobile-overflow.test.ts`, passes) |
| No mock production metrics | Met for what was checked | Gauges are read from the database; the two Prometheus rules that pointed at a metric nobody emits were removed (#615). The Phase 11 baseline is real but thin (section 6) |
| No unresolved critical release defects | Not met | Partly closed: Phase 12 publish path (#630). Closed: Phase 10 leak (#629, #638), Phase 14 market mixing (#631), Phase 09 guard (#632, #641). None yet verified in production |

## 4. Tests executed and results

All counts below are from runs I or a review agent made, or from CI logs; none is estimated.

| Suite | Where | Result |
|---|---|---|
| Web unit and integration (vitest, 4 shards) | CI on PR #621 at 23bb3e2b (master after #615 plus #621) | 3,317 passed, 1 skipped (`cache-bus-redis`, needs Redis) |
| seo-agent (ruff, mypy, pytest with PostgreSQL and pgvector, contract tests, pip-audit) | Same CI run | 1,985 passed, 4 skipped; ruff, mypy and pip-audit clean |
| Lint and typecheck | Same CI run, and locally on master 1c2bed61 | Pass (0 lint errors, 10 warnings locally) |
| Build | CI `image website` and `image crews`, amd64 and arm64 | Pass (the website image runs `next build`) |
| Prometheus rules | promtool 3.5.0 locally and in CI `repository checks` | 29 rules in 5 groups, SUCCESS |
| Guard tests: navigation, tabs, overflow, duplicates, callback idempotency, publish readiness, API guards | Locally on master | 8 files, 146 passed |
| Phase 02 targeted | Locally on master bfd21097 | vitest 223 passed; pytest 274 passed, 3 skipped (need PostgreSQL) |
| Phases 03 and 04 targeted | Locally | vitest 356 passed; pytest 90 passed |
| Phases 05 to 07 targeted | Locally | vitest 100 passed; pytest 188 passed |
| Phases 08 to 14 targeted | Locally (second reviewer) | 08 and 09: 57; 10 and 11: 76; 14: 75; #605: 87; #613: 25; all passed |
| Phase 15 new tests | Locally and CI | backup health 9, dispatcher alert 7, editorial metrics 2, metric labels and MCP 41; all passed, and each new test fails on the old code |
| Documentation numbering | `npm run docs:check` | OK: 339 decisions, 379 progress entries, 98 migration numbers |

## 5. Blocked checks

| Check | Status | Exact reason |
|---|---|---|
| Playwright end-to-end, screenshots, layout at 375, 390, 768, 1024, 1440 and 1920 px | Calendar: CI verified (KAN-167, D-397) | CI job `e2e` (GitHub-hosted, Chromium) runs the Calendar list, keyboard and approve flows at all six widths against fake services on every pull request and uploads screenshots; run 49747981900 passed 18 of 18 on PR #666 after the first runs found a 34 px overflow at 768 px (fixed). Other admin pages: older specs at 375 and 1440 px, not run in CI. The job does not block a release yet (owner step: required check). Before KAN-167 the sandbox could not download Chromium and no CI job ran a browser |
| Recovery rehearsal (restore into an isolated environment, media checksums) | Partly run | In code: passed (section 8). On the real archive: blocked here, because it is encrypted and signed with a key derived from `SETTINGS_ENCRYPTION_KEY`, which only the cluster holds; this review does not handle that key. Owner procedure: docs/BACKUPS.md, "Recovery rehearsal" |
| Full workflow test, discovery to publication | Isolated test written (KAN-167, D-397 part 2); in production not run | `tests/editorial-workflow-e2e.test.ts` runs discovery to maintenance, the review's failure scenarios and no automatic publication with any failed critical check (28 cases) on PGlite with the agent, storage, Lab and live site stubbed; it runs in CI with the unit tests. In production it would create content and spend model budget, which the specification forbids |
| Real multi-connection concurrency for the web app | Not run | Web tests use PGlite (one connection); the CI PostgreSQL service is used only by seo-agent |
| Lab flagship test locally | Blocked | PostgreSQL refuses to run as root in this container. It runs in CI (`LAB_FLAGSHIP_REQUIRED=1`) |
| Two seo-agent tests locally | Skipped | The bge tokenizer and the reranker model are not downloadable here |
| Production verification of phases 04, 07, 08, 09, 10, 11, 14 | Not possible yet | No production run has happened since each change went live (the topic finder is off by the owner's choice; editorial automation is paused). Phase 06 had one manual run on 2026-12-17 (section 0) |
| Alert delivery | Partly confirmed (2026-12-18) | Alertmanager is live and its log shows no delivery error to the site after 14:42 UTC on 2026-12-17 (section 0). Whether the owner's mailbox receives the site's emails is unconfirmed: the owner's Gmail showed no site email in 60 days (Phase 02 check), and nothing read here shows a sent message |

## 6. Measurements

All figures are readings, with their source and time. None is a benchmark: this review had no load-test environment.

| Measurement | Value | Source |
|---|---|---|
| LiteLLM team spend | $84.82 of a $100 budget with no reset period | `get_llm_usage`, 2026-12-16 about 02:55 UTC |
| Model spend in the last day | About $10.10, 95% of it crew runs on the Sonnet alias | Same reading |
| Discovery yield, manual run 2026-12-16 01:30 UTC | 278 news items fetched, 33 new, 17 topics (9 created, 8 updated), 0 unaccounted | `list_flow_runs`, run ledger (#575 live) |
| Validation of those topics | 10 validated: 2 valid, 5 held, 3 invalid; 131 s, $0.31 | Same |
| Scheduling | 1 topic scheduled of 2 ranked (the live cap is 1 per run by the owner's choice); 3 s | Same. This run predates #594 |
| Full backup | 280.5 MB in 15 min (2026-12-14 20:30 to 20:45 UTC) | `get_backup_status` |
| Hourly reverify run | 0.4 to 3.7 s of work, about 30 s with pod start | `list_flow_runs` |
| CI wall time | Web tests 4 shards, about 3 to 4 min each; seo-agent pytest 193 s | CI run 49703319499 |
| Phase 11 quality baseline | 136 rows, 881 claims, all needs_review; 133 rows share one commit | Phase 11 dataset (second reviewer) |

Not measured: page load and Core Web Vitals, API latency under load, database query plans under production volume.
The Calendar list is paged in SQL with one query a page (test), and the old calendar read is still unbounded
(G-PERF-1).

## 7. Known limitations and technical debt

Open, by severity. Each has an owner phase; "rechecking" means a fix is in its phase's thread.

**High**
- Phase 10 reader page: fixed by #629 and #638 (signed passes). Older records show "Needs a person to check" until re-verified.
- Phase 09 fake-screenshot guard: fixed by #632 and #641; fixed word lists can still miss a phrasing.
- Phase 14 market mixing: fixed by #631 (D-364).
- Phase 12 corrections path: #630 puts drafts and corrections in the publishing record and requires a person; the approval record at scheduling is best effort and the 0107 trigger lets one email in `detail` be swapped.

**Medium**
- Alertmanager and the generated rules are live since 2026-12-17 (section 0; G-OBS-1, D-374); whether its alerts
  reach the owner's mailbox is not confirmed. Its silences and notification log are on an emptyDir.
- Automatic retries are off by the owner's choice (G-RUN-1); recovery of a failed draft is a person's action.
- Editorial audits now have severities and the calendar publication audits commit with their change (G-EV-4, partly
  fixed). Settings, pause and resume audits are still written just after their change commits.
- The scheduler counts missing ranking data as 0 (`topic_ranking.py:330`).
- Old calendar read reconciles and filters in memory (G-PERF-1); two admin API trees for calendar items (G-DUP-8).
- Discovery starts a pod every hour even when nothing is due (G-PERF-2); news ingest runs twice (G-DUP-2, G-DUP-7).
- Release pipeline: master has no branch protection (a ruleset is written out in `master-ruleset.json`; GitHub
  refused it from this environment), so PRs merged before their checks finished (#598, #602, #603,
  #621, merged by another session 48 s before its last check passed, #633, merged 43 s before its last check
  finished, and #640, merged before its checks finished; on #640, test shard 4 then failed because #630 had broken
  master, fixed by #644);
  the release gate does not wait for hygiene. Fixed since by #624 (D-362): only the newest master commit is
  released, and `:latest` never moves back to an older commit. Before it, a release waiting behind another could be
  cancelled (it happened to #615 at 02:37 UTC; the next release, #618, carried it), which is now how a newer merge
  carries an older one by design.
- Dependabot: 189 open alerts (1 critical, 106 high), all in the Lab's CLI tool lockfiles (`seo-agent/lab/npm/vercel`,
  `heroku`, `netlify`, `neonctl`) and in `services/seo-agent/uv.lock`, a path that no longer exists. The web app and
  the agent's production set have none open; pip-audit passes in CI.

**Low**
- Configuration drift owned by Phase 15 and left as report only, because changing it means changing the deployment
  repository: agent 240 s against gateway 120 s timeouts (G-CFG-3), crew bounds (G-CFG-5), `RAG_MODE: vector` with no
  effect (G-CFG-6), Kong and app MCP rate limits (G-CFG-7), LiteLLM aliases missing from the Git model list (G-DEP-1),
  a flow with no crewconfig file (G-DEP-2), the cache-bus Redis tenant (G-DEP-3), Langfuse keys (G-DEP-4), the
  doubled per-run token cap (G-AI-7), crewconfig format 2 against format 3 (row 34), site specifics still in
  moks-cms (row 33).
- Triggers misattributed (G-EV-2); least privilege declared for few flows
  (G-SEC-2); calendar sync and metrics scrape unbounded (G-PERF-5).
- Pre-existing navigation outside the editorial area: a tab-like row at `/admin/models/labels` and an in-page sidebar
  at `/admin/crewai/runs/[id]`.

## 8. Recovery evidence

**Rehearsal in code: passed.** `tests/backup-recovery-rehearsal.test.ts` (2026-12-16) makes a full backup of a small
site through the job handler, then throws away everything but the archive: a new PostgreSQL (PGlite) database with
migrations only, and a bucket holding only the archive and its sidecar. It restores through the same job the admin
page uses and checks the result against the archive itself:
- the archive verifies (structure, signature, every checksum) and the restore completes with no error;
- every table the manifest counted (more than 20) has that many rows again; only the restore's own tables
  (`audit_log`, `backup_run`, `job`) may grow;
- every file under `uploads/` in `checksums/SHA256SUMS` is back in the bucket, its SHA-256 read back from the bucket
  equals the recorded one, and its content type is kept.
The test fails if files are not restored (checked by restoring the database only: it stops on the first missing
file). `tests/backup-lifecycle.test.ts` (13 tests) still covers the damaged-site restore and the refusals.

**Production backups.**
- 2026-12-16: a full backup started through the site's MCP by another task finished at 06:02 UTC:
  `jithendar-com-backup-2026-12-16-054642-full.zip`, about 305 MB, encrypted, 957 files, verified, signature valid
  (170 tables, about 130k rows, 774 uploads, as reported by that task).
- The 2026-12-15 backup was interrupted by releases and was marked failed at 02:49 UTC with an actionable reason
  (#615); #659 (D-375) now lets a release wait for a running backup.
- Daily backups run at 20:30 UTC to R2 (the `website-full-backup` flow schedule), encrypted, 30 kept. The runs of
  2026-12-16 and 2026-12-17 completed with valid signatures and verified (section 0).

**Real archive restored outside production: not yet (owner step).** The archive can be opened only with a key
derived from `SETTINGS_ENCRYPTION_KEY`, which lives in the cluster's Secret; this review neither holds nor asks for
it, and must not restore into production. docs/BACKUPS.md, "Recovery rehearsal", gives the steps: a disposable
namespace with its own empty database and bucket, the archive copied read-only from the production bucket, a restore
from Admin → Backups, then `scripts/restore-rehearsal-report.ts` (KAN-185, D-384), which compares every table's row
count with the manifest and every restored file's SHA-256 with `checksums/SHA256SUMS`, checks the restore job was
signed and verified, records RTO and RPO, and writes report.md and report.json, reading only. The report's code is
tested on fixtures and on the code rehearsal's own restore; it has not yet been run on the real archive. Record the
archive name, the report's summary lines and its result here.

## 9. Deployment and rollback

**How a change reaches production.** A merged PR triggers the `moks-cms` workflow: images for the changed parts
are built from the merge commit, `publish` moves them to `:latest`, and `rollout` restarts the deployments in the
k3s cluster. There is no push trigger and no manual deploy step in this review.

**Rollback.**
- Code: revert the PR on master; the revert's release rolls the previous code out. For an urgent rollback, the
  owner can roll the deployment back to the previous image in the cluster.
- Migrations: every migration since Phase 02 has a `src/db/rollback/NNNN_*.down.sql`, and each new one adds
  columns or tables without dropping data. Run the down file only after the code that uses it is reverted.
  Exception: `0107_publication_audit_drafts.down.sql` (#630) deletes the draft and rolled-back publishing records;
  export them before running it.
- Phase 15 changes: #615 has no migration (revert the PR; the Prometheus rules file is regenerated by
  `scripts/build-alerts.py`). #621 and #633 have no migration (revert the PR); #626 is docs only.

**Recommended before calling it enterprise ready** (owner's actions, I changed none):
1. Import the ruleset in `master-ruleset.json` (required checks: hygiene, pr-changes, check, test 1 to 4,
   seo-agent; pull requests only, no force pushes). The owner approved it on 2026-12-16; GitHub refused the change
   from this environment.
2. Add hygiene to the release gate (the `:latest` ordering is fixed by #624).
3. Avoid releases between 20:30 and 21:00 UTC, while the backup runs.
4. Alertmanager: done on 2026-12-17 (section 0). Confirm one alert email arrives: Settings → Email & notifications
   → Send test alert, then the `amtool alert add MoksCmsDeliveryTest` step in
   [monitoring-owner-actions.md](monitoring-owner-actions.md).
5. Run the real-archive restore rehearsal (section 8).

## 10. Owner decisions and next steps

Owner decisions taken on 2026-12-16 (UTC): Alertmanager rather than email only (04:25); a backup started through
the site's MCP by another task (04:28; it completed at 06:02); "proceed with your recommendations" (05:17), which
covers the master ruleset and the defaults recorded in the tracker's Phase 15 section.

Done since: the Alertmanager token, the Prometheus chart and the rules (2026-12-17, section 0).

Owner steps still open (none blocks the code; the owner has set aside 2026-12-20 for the first two):
- Run the real-archive restore rehearsal (section 8), for example on the newest verified archive.
- Import `master-ruleset.json`.
- Confirm that an alert email arrives.
- The final acceptance in KAN-178: a person's review of 20 drafts and 72 hours of observation (needs the owner's
  go-ahead, because it starts research runs that spend).
- Hygiene in the release gate (asked, no answer).
- Turning the topic finder back on (Phase 04 after-measurement and Phase 06 production run need it).
- Automatic retries (off by choice).
- The LiteLLM team budget: $84.82 of $100 at 03:00 UTC, no reset period.

Next steps for engineering, in order:
1. Recheck each High fix against its finding on the first production run that exercises it.
2. Run Playwright at the six widths where a browser can be downloaded (CI or a workstation); `playwright.config`
   covers only 1440 and 375 px today.
3. Close the Phase 15 code items left: settings, pause and resume audits in their transaction (G-EV-4), bounded
   calendar sync and metrics scrape (G-PERF-5).
4. Read one production run of each phase once the finder is on.
5. When the owner reports the restore, record the archive name, the report's summary lines and its result in
   section 8, and change the recommendation only if every reason above is closed.
