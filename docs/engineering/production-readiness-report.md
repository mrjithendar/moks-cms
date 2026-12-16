# Production readiness report: the 15 editorial phases

Phase 15 review, 2026-12-16. This report checks every merged phase against the owner's specification and the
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
   be swapped. None of these fixes has been read in production yet. #630 also broke master's tests until #644
   (and #639 until #643), both merged by 04:00 UTC. The P0 from the audit (G-SEC-1, a
   `posts:draft` key scheduling a Git item without approval) is fixed on master by #605.
2. The checks that need a real browser (Playwright, the 375 to 1920 px layout checks, screenshots) and the
   recovery rehearsal have never run. Both are blocked here, not failed.
3. Several phases have no production run yet after their code went live: Phase 04 (the topic finder is off by
   the owner's choice), Phase 06 (scheduling runs only after discovery), Phase 07 (no research run since #604).
4. Alerts now email the owner for spend, stopped agents, failed or overdue backups and missed schedules, but the
   Prometheus rules are still not applied in the cluster and there is no Alertmanager.

Reviewed head: moks-cms master `99d46bbc (after #620)`. Readings in production were taken through the site's read-only MCP
tools on 2026-12-16 between 01:50 and 03:00 UTC.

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
| 02 Workflow reliability | Mostly met | Approval bound to a content hash and rechecked in the publish transaction; banned or demoted approvers refused; lost and repeated claims replay safely; post-publication work reconciled; one-replica rounds; idempotency keys; stuck runs end failed and email (#574, #578, #588, #589, #593, #596, #612). 176 + 47 web tests and 274 agent tests pass | Recovery is manual: automatic retries are off by the owner's choice. No test of a provider failing part way through a flow. Concurrency is tested in PGlite (one connection), not against real PostgreSQL lock contention |
| 03 Unified calendar | Met in code, not browser verified | One Calendar entry with no children; old pages merged as panels; seven counts; server-side paging and SQL date filters; one searchable settings page (#580). 137 tests pass | No screenshots or browser checks (blocked). The old `/api/admin/seo/calendar` read still reconciles and filters in memory (G-PERF-1). The old Pipeline address drops its query string. Two planner moves at once can both pass the conflict check (no row lock) |
| 04 Topic discovery | Code met, not measured | Run ledger with every candidate placed or marked unaccounted; manual refresh respects provider limits; release feeds (#575, #579). 219 web and 90 agent tests pass | No after-measurement: the finder is off by the owner's choice. Supply sources for updated docs, declining articles and competitors are deferred. The hourly pod still starts when no source is due (G-PERF-2); news ingest runs twice (G-DUP-2, G-DUP-7) |
| 05 Validation and ranking | Mostly met | Seven-factor score with editable weights; twelve checks; seven outcomes; emerging topics kept; duplicates merged; news uses the same path (#582, #592, #603). Tests pass (100 web, 188 agent across 05 to 07) | The valid, invalid or held verdict still comes from a model, with code rules on top. The scheduler counts a missing factor as 0 (`topic_ranking.py:330`), against the no-data rule. Weights not yet fitted to results (no 28-day data) |
| 06 Scheduling | Met in code, not run in production | Mandatory 7-topic test; `FOR UPDATE SKIP LOCKED` plus an advisory lock; per-run cap enforced on both sides; no duplicate slots; strategies and category spread (#594, #610) | No scheduling run read in production. The web-side limit is read before the lock, so two commits from one run at the same moment could pass it (the agent sends them one at a time) |
| 07 Evidence research | Mostly met | Retrieved text must support a claim (no model decides); source priority, versions and stale sources; generated content never trusted as evidence; Lab and vision calls under the run cap (#583, #597, #604, moks-rag #49) | Evidence records now show in the Calendar row (#620, D-361); retrieval evaluation measures citation support (#628). No production research run since #604. `attribute()` still accepts `verified` from a caller that sends no support field |
| 08 Content writing | Mostly met | Section rewrites, author notes, writing standards (#584). 57 tests pass for 08 and 09 | Human-reviewed scoring of AI drafts needs live drafts. The image planner ignores the writer's image requirements. A `#` comment inside a code fence counts as a heading, so that section fails twice and the draft ends generation_failed (no data loss) |
| 09 Visual generation | Partly met | Content-aware visuals, provenance, duplicate checks (#586) | #632 and #641 merged: plain requests, "stylized", screengrab wordings, written-out commands and the same requests in 11 other languages are refused, and only the five server-built prompts skip the check (`sitePrompt`, not the prompt text). Still open: fixed word lists can miss a phrasing; the server-built prompts embed the article title, which a person can edit. Diagram duplicates compared by bytes only; SVG skipped |
| 10 Lab verification | Partly met | Verification records, reverify, flagship test in CI (#595, #602, #607) | #629 merged: k3s-ro output withheld, the environment line chosen per mode, records checked before a pass; #638 (D-349 addendum) shows a pass only with the lab manager's HMAC signature for that command and mode. Before them, the reader page "How we tested this" could show node names, pod names, public IPs and internal hosts from k3s-ro blocks, and always said the test ran on disposable systems. After #638, records stored before it read "Needs a person to check" until the next lab run; the signature covers the command and exit code, not the output |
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
| No mobile horizontal overflow | Not verified | Only static checks (`mobile-overflow.test.ts`, passes). The browser check is blocked (section 5) |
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
| Playwright end-to-end, screenshots, layout at 375, 390, 768, 1024, 1440 and 1920 px | Blocked | The Chromium download fails: the download host is forced to `http://127.0.0.1:1` (ECONNREFUSED) in this environment and no system Chromium exists. I did not work around it. CI runs no browser job. `playwright.config` covers only 1440 and 375 px |
| Recovery rehearsal (restore into an isolated environment, media checksums) | Blocked | No isolated environment and no R2 or database credentials are available to this review. The specification allows rehearsals only in an authorised isolated environment |
| Full workflow test, discovery to publication | Not run | It would create content and spend model budget in production; the specification forbids changing production data |
| Real multi-connection concurrency for the web app | Not run | Web tests use PGlite (one connection); the CI PostgreSQL service is used only by seo-agent |
| Lab flagship test locally | Blocked | PostgreSQL refuses to run as root in this container. It runs in CI (`LAB_FLAGSHIP_REQUIRED=1`) |
| Two seo-agent tests locally | Skipped | The bge tokenizer and the reranker model are not downloadable here |
| Production verification of phases 04, 06, 07, 08, 09, 10, 11, 14 | Not possible yet | No production run has happened since each change went live (the topic finder is off by the owner's choice) |
| Alert delivery | Not confirmed | Whether the owner's mailbox receives the site's emails is unconfirmed: the owner's Gmail showed no site email in 60 days (Phase 02 check) |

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
- Prometheus rules are generated (29 rules) but not applied in the cluster, and there is no Alertmanager
  (G-OBS-1). Email covers spend, agent down, backups, restores and schedules; it does not cover the other 24 rules.
- Automatic retries are off by the owner's choice (G-RUN-1); recovery of a failed draft is a person's action.
- Editorial audits now have severities and the calendar publication audits commit with their change (G-EV-4, partly
  fixed). Settings, pause and resume audits are still written just after their change commits.
- The scheduler counts missing ranking data as 0 (`topic_ranking.py:330`).
- Old calendar read reconciles and filters in memory (G-PERF-1); two admin API trees for calendar items (G-DUP-8).
- Discovery starts a pod every hour even when nothing is due (G-PERF-2); news ingest runs twice (G-DUP-2, G-DUP-7).
- Release pipeline: master has no branch protection, so PRs merged before their checks finished (#598, #602, #603,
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

**No recovery rehearsal was run.** It is blocked (section 5). What exists:

- Backups run daily at 20:30 UTC (02:00 IST) to R2, encrypted, 30 kept. The last successful backup is
  2026-12-14 20:45 UTC, 280.5 MB.
- The 2026-12-15 backup was interrupted by five releases between 20:30 and 21:07 UTC and stayed "running". Since
  #615 went live it was marked failed at 2026-12-16 02:49 UTC with an actionable reason, and an email went out.
- If no backup succeeds by 2026-12-16 08:45 UTC (36 h after the last one), the overdue email fires. The next
  scheduled backup is 20:30 UTC. Starting one earlier is the owner's call; it is a production action.
- Restore is documented in `docs/BACKUPS.md` and tested in unit tests; restored media are not compared by checksum
  in any test this review found.

To close this: run one restore into a disposable database and bucket, compare row counts and media checksums
against the backup's manifest, and record the result here.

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
1. Add a ruleset on master: require check, test 1 to 4, seo-agent and hygiene, and the branch up to date.
2. Add hygiene to the release gate (the `:latest` ordering is fixed by #624).
3. Avoid releases between 20:30 and 21:00 UTC, while the backup runs.
4. Apply the generated rules in the cluster (k8s-deployments) with a delivery route, or keep email as the only
   route and say so.

## 10. Owner decisions and next steps

Owner decisions open (none is blocking the code):
- Whether to start a backup now, before the overdue email at 08:45 UTC.
- The ruleset and release-gate changes above.
- Whether to apply the Prometheus rules in the cluster and add Alertmanager, or keep email only.
- Turning the topic finder back on (Phase 04 after-measurement and Phase 06 production run need it).
- Automatic retries (off by choice).
- The LiteLLM team budget: $84.82 of $100, no reset period.

Next steps for engineering, in order:
1. Merge the four High fixes, then recheck each against its finding (this review).
2. Run the blocked checks in an environment that allows them: Playwright at the six widths, and one restore
   rehearsal.
3. Close the Phase 15 code items left: settings, pause and resume audits in their transaction (G-EV-4), bounded
   calendar sync and metrics scrape (G-PERF-5).
4. Read one production run of each phase once the finder is on.
