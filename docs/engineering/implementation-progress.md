# Implementation progress: the 15 editorial phases

The record of where each of the 15 MOKS-CMS editorial phases stands, kept up to date after every pull request. Every
status rests on evidence that can be checked: a PR number, a merge commit, a CI run, a rollout result or a production
check. Functionality that existed before a phase is not counted as that phase's progress.

**How to update.** Each phase has its own section; a PR changes only the section of its phase (and, for a Phase 01
finding it closes, its row in [phase-01-reconciliation.md](phase-01-reconciliation.md)). Keep the field names and
the status words exactly as below. Write "None" rather than leaving a field empty.

**Statuses** (one per phase): Not started · In progress · Implemented · CI verified · Deployed · Production verified ·
Blocked.

- Implemented: the phase's code is merged, CI not yet recorded here.
- CI verified: merged and every required CI job passed on the merged change.
- Deployed: the release workflow rolled the merged change out to production.
- Production verified: a check in production (run records, live pages or metrics) shows it working.
- A phase with requirements still outstanding stays In progress, whatever its merged PRs reached; their deployment
  is recorded in the fields.

**Where the evidence comes from.** CI and release: the `moks-cms` GitHub Actions workflow; its run on a merged PR
builds images, publishes and rolls out to the k3s cluster (jobs `publish` and `rollout`). Production checks: the
read-only MCP tools (`list_flow_runs`, `get_flow_run`, `get_llm_usage`, `get_settings`).

Last updated: 2026-12-18 02:20 UTC.

## Summary

| Phase | Name | Status | PRs |
| --- | --- | --- | --- |
| 01 | Editorial architecture audit | CI verified | #570 |
| 02 | Editorial workflow reliability | Deployed | #574, #577, #578, #581, #585, #588, #589, #591, #593, #596, #612, #624 |
| 03 | Unified editorial calendar | Deployed | #580 |
| 04 | Intelligent topic discovery | In progress | #575, #579 |
| 05 | Topic validation and ranking | Deployed | #582, #592, #603 |
| 06 | Intelligent editorial scheduling | Not started | None |
| 07 | Evidence-driven content research | In progress | #583, #597, #604, #620, #628; moks-rag #49, #50 |
| 08 | Engineering-grade content writing | In progress | #584 |
| 09 | Content-aware visual generation | In progress | #586 |
| 10 | Engineering Lab verification | Deployed | #595, #602, #607, #629, #638 |
| 11 | Content quality and factual accuracy | In progress | #598 |
| 12 | Enterprise publishing governance | CI verified | #605, #630, #648, #654, #656, #663, this PR |
| 13 | Self-maintaining technical content | Not started | None |
| 14 | SEO intelligence and continuous improvement | Deployed | #601, #609, #614, #618, #622, #627, #631, #647, #651 |
| 15 | Enterprise production readiness | In progress | #615, #621 |

## Phase 01: Editorial architecture audit

- **Phase name:** Editorial architecture audit
- **Status:** CI verified
- **Original requirements:** Audit the editorial system end to end before any change: architecture, workflow
  inventory, gaps by severity, duplicated features, deployment and configuration drift, AI and LiteLLM usage, and a
  prioritised backlog that assigns each finding to a phase. Documentation only.
- **Completed requirements:** [editorial-architecture.md](editorial-architecture.md),
  [editorial-workflow-inventory.md](editorial-workflow-inventory.md) and
  [editorial-gap-analysis.md](editorial-gap-analysis.md) with 35 backlog rows (4 P0); reconciliation of every finding
  against the PRs since: [phase-01-reconciliation.md](phase-01-reconciliation.md).
- **Outstanding requirements:** None for the audit itself. Its findings are carried by the phases that own them
  (see the reconciliation).
- **Related PR numbers:** #570
- **Commit SHA:** 080497a4
- **Tests executed:** Documentation checks (`npm run docs:check`); no code changed.
- **CI status:** Passed (release run 49572439025: `scope` passed; no image, publish or rollout needed).
- **Deployment status:** Not applicable (documentation only).
- **Production verification:** Not applicable. The audit's live readings are dated in the audit itself.
- **Remaining risks:** The audit's live readings age; the LiteLLM budget reading was refreshed on 2026-12-15 (see
  Phase 02 and the reconciliation).
- **Owner decisions required:** LiteLLM team budget and reset period (backlog row 1, P0). See the LiteLLM record
  under Phase 02.

## Phase 02: Editorial workflow reliability

- **Phase name:** Editorial workflow reliability
- **Status:** Deployed (every Phase 02 PR rolled out; automatic retries kept off on the owner's call)
- **Original requirements:** Revalidate and fix twelve reported workflow faults (approval and edit races, banned
  approvers, lost claim answers, after-publish work, forced refresh, discovery cursor, unscheduled valid topics, stuck
  and duplicate workflows, shared DataForSEO budget, state transitions), with deterministic regression tests; then
  the Phase 01 P0 and P1 rows owned by Phase 02 (backlog rows 3 to 10); keep the implementation tracker; read the
  LiteLLM budget without changing it; fix the Lab tool-cache test that failed locally.
- **Completed requirements:**
  - The twelve faults, each with a test that fails on the old code (#574, D-340, migration 0099).
  - Lab tool-cache download test: root cause was the shell's proxy variables sending urllib through its proxy
    tunnel; the test now clears them and a new test pins the proxy path (#577; test only).
  - Backlog rows 3 and 4 (P0, G-EV-1 and G-RUN-2): soft failures end `failed`, and pod runs left queued past
    `FLOW_QUEUE_MAX_WAIT_SECONDS` (3 h) are failed and free their target (#578). Custom-flow `stopped` still ends
    `succeeded`.
  - G-RUN-10: a claim checks that the claiming run is the dispatched one (#574).
  - This tracker and the Phase 01 reconciliation (#581, docs only).
  - LiteLLM spend alert, read only (#585, D-345): every 15 minutes the worker reads the budgets and emails the
    editorial alert recipients at 80, 90, 95 and 100% of a maximum; `moks_llm_budget_*` gauges and three rules.
  - Backlog row 6 (G-RUN-4): a state move and its history row, and each lifecycle change and its event row, commit
    together; an item closed while the automation schedules it gets its post put back to a draft (#588).
  - Backlog row 7 (G-RUN-6): the stuck-item alert and the preparation-time drafts run on one replica per round
    (`claimRound`), so two pods never send the same alert or start the same draft twice (#589). #589 also fixed
    `latestXCounts`, which used the database date and broke its test from 2026-12-16 on every branch.
  - Backlog row 8 (G-RUN-7): an email when the agent stays unreachable and the site falls back to the legacy path,
    agent health gauges and two rules (#591). G-RUN-3 re-checked live: stuck items match D-188.
  - Backlog row 9 (G-RUN-8, G-RUN-9): the job relay, news dispatch, weekly fan-out and custom-flow children carry
    idempotency keys, so a retried call reuses the first run instead of starting a second one (#593).
  - Backlog row 10 (G-RUN-11): the 2026-12-14 database connection run-out investigated (8 runs failed with
    `PoolTimeout`, 3 pods exited before recording a result); a run that fails this way now records which setting
    holds runs back, and the agent logs once when the pod limit is 0 (#596).
  - G-OBS-3: one email as soon as items enter a failed step, on by default, can be turned off under Stuck items
    (#612).
  - Release workflow (from the Phase 15 review): only the newest `master` commit is released, one release at a time,
    and `:latest` never moves to an older commit (#624, D-362).
- **Outstanding requirements:**
  - Backlog row 5, G-RUN-1 (automatic retries): kept off on the owner's call on 2026-12-16, since retries spend model
    budget. Only discovery and scheduling are retryable and `FLOW_RETRY_ATTEMPTS` defaults to 0.
  - "Flow pods at once" left unchanged on the owner's call (2026-12-16); 2 or 3 is the estimated range that fits.
  - G-RUN-3: stuck items are notified, never recovered automatically. The 2026-12-18 item at `research_failed`
    needs a new research run, which spends model budget; not rerun, on the owner's call (2026-12-16).
- **Related PR numbers:** #574, #577, #578, #581, #585, #588, #589, #591, #593, #596, #612, #624
- **Commit SHA:** 043be1b7 (#574), 320d92bc (#577), a0d3d47a (#578), 3c691039 (#581), 4ffec5ef (#585), 03a0ff2d (#588), 3d047271 (#589), cb3c0d67 (#591), 0f2e3455 (#593), 5b8f0a00 (#596), 001fae32 (#612), e1b93caa (#624)
- **Tests executed:** #574: vitest full suite (3120 passed; 2 failures in `tests/admin-nav.test.tsx` that failed on
  master too and passed after rebase), `tsc`, eslint, `docs:check`, `next build`; seo-agent ruff, mypy, pytest (1809
  passed, 25 skipped, 1 failed: the Lab tool-cache test, fixed in #577). #577: the Lab test file, 52 passed with and
  without a proxy set. #578: seo-agent ruff and mypy clean, pytest 1824 passed, 25 skipped; the 7 new or changed
  tests fail on the old code. #585: `tests/llm-spend-alert.test.ts` 13 passed, `tsc`, eslint, `docs:check`,
  `build-alerts.py --check`. #588: three new tests that fail on the old code; 367 passed in the 26 files that touch
  moves and lifecycles.
  Postgres-backed tests run only in CI (no pgvector locally).
- **CI status:** #574 passed (run 49580757308). #577 passed (run 49632900316). #578 passed (runs 49632975858 and
  49632975987 on the PR). #581 passed. #585 passed (runs 49639936989, 49639936979 on the PR). #588 passed on the PR. #589 passed on the PR (test 1-4, seo-agent, check, website images). #591 passed on the PR
  (run 49688065241). #593 passed on the PR. #596 passed on the PR. #612 passed on the PR (run 49699683925). #624 passed on the PR
  (run 49706650469; `scripts/tests` 27 passed locally, actionlint clean).
- **Deployment status:** #574 deployed (run 49580757308: `publish` and `rollout` succeeded). #577 changed only a
  test: nothing to deploy. #578 deployed (run 49634604797: `publish` and `rollout` succeeded, rollout finished
  20:14 UTC). #585 deployed (run 49640966612: `publish` and `rollout` succeeded, rollout finished 20:42 UTC). #588 deployed (run 49645583181, rollout
  finished 21:07 UTC). #589 deployed (run 49687849575: `publish` and `rollout` succeeded, rollout finished
  2026-12-16 01:08 UTC). #591 deployed (run 49690137706, rollout finished 01:18 UTC). #593 deployed
  (run 49691715216, rollout finished 01:24 UTC). #596 deployed (run 49692731012, rollout finished 01:29 UTC). #612 deployed (run 49700512047, rollout finished
  02:30 UTC). #624 deployed (run 49707349286: `scope` found its commit the newest, `publish` moved
  every `:latest` forward, rollout finished 03:19 UTC); it is the first release under its own rules (D-362).
- **Production verification:** Not done beyond the rollouts. On 2026-12-15 around 19:55 UTC `list_flow_runs` showed
  no run in `queued`; at 20:20 UTC no run had started on the #578 build yet. #585: no alert email had reached the owner's Gmail by
  20:50 UTC, and no email from the site (weekly SEO reports included) reached it in the previous 60 days, so the
  report recipient is another address or the site's email is not set up; the site's logs and metrics port are not
  readable from here, so whether the check ran is unconfirmed.
- **Remaining risks:** A DataForSEO budget hold of a dead holder can keep part of the budget for about 5 minutes
  (stops early, never overspends). Row 5 and G-RUN-3 above, and the database connection limit for run pods until "Flow pods at once" is set (#596). The LiteLLM budget below.
- **Owner decisions required:** LiteLLM budget and reset period (below). Automatic retries for research, drafting
  and images (row 5) spend model budget, so their bound needs the owner's agreement while the budget is nearly spent.
  "Flow pods at once" (`FLOW_MAX_CONCURRENT`) is a production setting; 2 or 3 is the estimated range that fits the
  database connections (progress 2026-12-16-03).

### LiteLLM budget record (read only, 2026-12-15 about 19:55 UTC)

Read with `get_llm_usage`; nothing was changed.

| Item | Value |
| --- | --- |
| Team `jithendar.com` | $84.51 spent of a $100 maximum; budget period none; reset none (Phase 01 read $84.32) |
| Key `jithendar-agent` | $70.98 spent; no maximum, no period, no TPM or RPM limit |
| Key `jithendar-ask` | $0 spent; no maximum |
| Spend this month by use | crew (Sonnet) $63.98, crew (Opus) $10.90, draft (Sonnet) $8.82, prompt review $1.44, visual metadata $1.26, smaller uses below $1 |
| Spend this week | about $54 (crew Sonnet $51.69 over 1619 calls) |
| Health | healthy, no errors reported |
| Alerting | Before #585: none applied. `docs/seo/prometheus-alerts.yml` refers to `seo_llm_budget_used_ratio`, which nothing emits; the cluster's applied rules (k8s-deployments `prometheus/files/alerts.yml`) have only an image request error-ratio rule for LiteLLM; Prometheus has no Alertmanager configured |

At about $54 a week of crew spend, the remaining $15.49 lasts roughly two days of normal crew activity (inferred
from the weekly figure, not a forecast). When the team maximum is reached, every model call fails.

## Phase 03: Unified editorial calendar

- **Phase name:** Unified editorial calendar
- **Status:** Deployed
- **Original requirements:** One Calendar entry in the admin menu (`/admin/calendar`) with no child navigation; Plan,
  Discovery, Review, Results and Promotion merged into the Calendar workspace (header, summary, needs attention,
  planner, unified list, expandable details, discovery activity, performance); Editorial Settings as a full-width
  page; redirects from old addresses; no tabs, no secondary sidebar, no nested Calendar navigation; screenshots from
  375 to 1920 px.
- **Completed requirements:** #580 (merged 20:21 UTC): one Calendar entry with nothing under it; Review queue,
  Discovery activity, Performance and Promotion as panels that open in place on the Calendar page; the planner and
  the unified list on that page; Editorial settings as one page of expandable sections; redirects from the old
  addresses, with their query (from the PR description; not yet checked in production).
- **Outstanding requirements:** A person has not yet looked at the screenshots, and no live page has been checked.
  The six-width browser run itself now exists: KAN-167 (#666) added `e2e/calendar-responsive.spec.ts` and the CI job
  `e2e (Calendar, six widths)`, which runs on pull requests at 375, 390, 768, 1024, 1440 and 1920 px, checks for
  sideways scroll and one Calendar menu entry with nothing under it, and uploads full-page screenshots as the artifact
  `e2e-calendar-<PR>-<attempt>` (for example run 50030111967, artifact `e2e-calendar-760-1`, passed 2026-12-17). The
  phase 03 review on 2026-12-18 found that run covered only the Calendar list, a row's details and approval;
  #781 adds the open panels, the old sub-page addresses and Editorial settings (with its search and old sub-pages)
  at every width. The job is non-blocking and runs on pull requests only.
- **Related PR numbers:** #580; #666 (KAN-167, six-width browser run); #781 (Phase 03 width checks)
- **Commit SHA:** 7f480909
- **Tests executed:** Recorded in #580: full Vitest run after rebasing on a0d3d47 (3155 passed, 1 skipped, 0 failed),
  `tests/calendar-panels.test.ts` 16/16, typecheck, ESLint (0 errors), build.
- **CI status:** #580's PR checks passed (runs 49636470106, 49636469828).
- **Deployment status:** Released: run 49638410344 on the merge passed release website (amd64, arm64), publish and
  rollout (rollout passed 20:30 UTC).
- **Production verification:** None
- **Remaining risks:** The six-width run is non-blocking, so a layout regression shows as a failed check but does not
  stop a merge; no live page has been checked after the release.
- **Owner decisions required:** None recorded

## Phase 04: Intelligent topic discovery

- **Phase name:** Intelligent topic discovery
- **Status:** In progress
- **Original requirements:** A run ledger for every discovery execution (sources enabled, due, asked and skipped with
  reasons, cost, failures, unaccounted candidates); manual refresh that respects provider limits; better sources;
  a before-and-after yield comparison over an equivalent production window; production readiness of X searches and
  trend locations, DataForSEO seed diversity, GitHub release source alternatives, content idea supply, the
  scheduling cap and empty Search Console gaps, keeping provider limits and robots compliance.
- **Completed requirements:** Run ledger, provider-aware Run now, new technology versions as new topics, a
  rate-limited robots.txt read as a temporary refusal, and the yield analysis
  [topic-discovery-yield.md](topic-discovery-yield.md) (#575); release feeds skip pre-releases and project release
  feeds for starters (#579); the owner chose every recommendation of the readiness review, applied by migration
  0109 (D-372: project feeds on and the GitHub sources they replace off, four new seed keywords, two X searches once
  a day, 10 X spike topics).
- **Outstanding requirements:** The after-window measurement, which needs the finder running; switching it back on is
  the owner's call.
- **Related PR numbers:** #575, #579, #653
- **Commit SHA:** b63ed8f4 (#575), 67d47a02 (#579), 17081009 (#653)
- **Tests executed:** #575: seo-agent ruff, mypy, pytest (1813 passed, 25 skipped; the one failure was the Lab
  tool-cache test fixed in #577); `npm run lint`, typecheck, build; vitest 3119 passed, 1 skipped.
- **CI status:** #575 passed (run 49583509396). #579 passed on the PR (run 49633440900). #653 passed on the PR
  (run 49720860231).
- **Deployment status:** #575 deployed (run 49583509396: `publish` and `rollout` succeeded). #579 deployed (run
  49634379249: `publish` and `rollout` succeeded, rollout finished 20:10 UTC); its starter sources are imported
  disabled. #653 deployed (run 49721770000: `publish` and `rollout` succeeded, rollout finished 05:01 UTC on
  2026-12-16).
- **Production verification:** After #653, the live discovery settings show the nine seed keywords, the two X
  searches, an X interval of 1440 minutes, and 10 X spike topics in the SEO settings (read through the admin MCP
  at 05:05 UTC on 2026-12-16). The news source list is not readable through the MCP, so the feed switch is not yet
  checked in production. No yield window exists: the owner stopped `find_content_topics_flow` on 2026-12-15.
- **Remaining risks:** Yield is unmeasured until the finder runs again.
- **Owner decisions required:** Whether to turn the finder back on. The eight readiness decisions are answered
  (2026-12-15: all recommendations).

## Phase 05: Topic validation and ranking

- **Phase name:** Topic validation and ranking
- **Status:** Deployed (the weight evaluation and the news path in production wait for data)
- **Original requirements:** Weighted, explainable and configurable topic scoring; validation outcomes that decide
  (demand thresholds); owner overrides; news topics through validation and ranking or an audited fast lane with its
  own cap (Phase 01 rows 15 and 16).
- **Completed requirements:** #582 (D-343): a seven-factor opportunity score (search demand, topical relevance,
  content gap, ranking opportunity, trending signals, business value, original evidence potential) whose factors say
  measured, judged or no data, with no data left out of the score instead of counted as 0, and coverage shown;
  weights editable in Editorial Settings → Topic ranking (defaults 20/20/20/15/10/10/5, must add up to 100); seven
  outcomes (New, Valid, Invalid, Held for review, Failed, Merged with existing topic, Existing article refresh
  recommended); a topic record and twelve validation checks stored per topic and shown in the Calendar record's
  details; valid near-duplicates of an older open topic merged into it; too few trustworthy sources held for review;
  emerging topics not rejected for missing search history; Reject and Add anyway need a reason, stored with the
  previous decision and audited with before and after. The Editorial Strategist (`agents-v2`, LiteLLM `cms-primary`)
  adds four judgements, search intent and a suggested category. No migration. #603 (D-353, the owner's choice "Same
  path" on 2026-12-16): a story a news job picks becomes a topic like a discovered one
  (`src/lib/editorial/news-topics.ts`), is validated by `validate_calendar_topic_flow`, and is ranked and dated by `schedule_topic_flow` under the same
  per-run cap; it no longer gets a calendar entry or a draft of its own. A story matching an existing topic joins it;
  one repeating the calendar or a recent article is kept invalid. No migration.
- **Outstanding requirements:** The weights were not fitted to outcomes: no published topic has 28 days of Search
  Console data yet, so the evaluation is to be repeated after that window. Demand thresholds exist as settings but none is set live (G-CFG-4).
- **Related PR numbers:** #582, #592 (tracker), #603
- **Commit SHA:** 26a0434ebd52f292cfa10cb822ebf68aaf79ee23 (#582); 71a5ecc9780c0d0e0adcffcb989f1e9d6db32fed (#603)
- **Tests executed:** On the PR: `npx tsc --noEmit`, `npm run lint` (0 errors), `npx vitest run` (3154 passed, 1
  skipped, including 16 new tests in `tests/editorial-opportunity.test.ts`), `npm run build`, seo-agent `ruff check`,
  `mypy app`, `pytest` (1822 passed, 25 skipped). Before merging, the merge with master at 03a0ff2d was tested
  locally: 3218 passed; the two `tests/x-topics.test.tsx` failures there were a date-dependent test also failing on
  master and fixed by #589. #603: locally `npx tsc --noEmit`, `npm run lint` (0 errors), `npx vitest run` (3243
  passed, 1 skipped, including 8 new tests in `tests/news-topics.test.ts` and the rewritten end-to-end test in
  `tests/unified-news-calendar.test.ts`), `npm run build`, seo-agent `pytest` (1887 passed, 25 skipped), `mypy app`,
  `ruff check`.
- **CI status:** Every required job passed on the PR head 216002a4 (test shards 1 to 4, check, seo-agent, hygiene,
  image website and crews amd64 and arm64). An earlier head had one intermittent failure in
  `tests/queue-flows.test.ts` (two jobs queued in the same millisecond are claimed in no fixed order); it is not
  from this PR and passed on the next run. #603: every job passed on head a9b025d7 (run 49694157138) and on the
  final head 7a2557a1 (run 49695313061, only the decision number changed and master merged in). The merged-PR run
  49695681515 failed `tests/db.test.ts` and `tests/migration-0102.test.ts` because master then held two migrations
  numbered 0102 (#601 and #602), not because of #603; #607 fixed the numbering.
- **Deployment status:** Deployed: run 49687795376 on the merge released website and crews images, `publish` passed
  00:59 UTC and `rollout` passed 01:03 UTC on 2026-12-16. #603 went out in the release of #607 (merge 25e71b3f,
  which contains 71a5ecc9): run 49699393426, `publish` passed 02:17 UTC and `rollout` passed 02:24 UTC.
- **Production verification:** #582: `validate_calendar_topic_flow` run 4a274964 (2026-12-16 01:33 to 01:35 UTC,
  build 5b8f0a00, which contains #582) succeeded: 10 topics validated, 2 valid, 3 invalid, 5 held for review, 0
  failed, $0.31. #603: none yet; no `news_job_flow` run has selected a story since 2026-11-24 (its last runs selected
  0), so no news topic has gone through the new path in production.
- **Remaining risks:** The queue claim's arbitrary order on equal `run_at` (see CI status) can make that test fail
  now and then. The strategist's new judgements are model estimates; the UI marks them "judged".
- **Owner decisions required:** Whether to set demand thresholds (minimum impressions or search volume) for
  validation. Settled on 2026-12-16: news topics go through validation and ranking ("Same path", #603).
- **Follow-ups for Phase 06 (D-353):** a news topic's calendar entry is labelled `discovery`, not `news`, in the
  Source filter; the news job's author is not used as the draft owner.

## Phase 06: Intelligent editorial scheduling

- **Phase name:** Intelligent editorial scheduling
- **Status:** Deployed
- **Original requirements:** Scheduling that respects the owner's per-run cap on the web side as well as the agent
  (code default 5, live setting 1), a per-run total, a spend guard for "all valid topics", and the 7-topic test
  (Phase 01 row 17). The owner's Phase 06 brief adds editorial strategies, category diversity and a reason for every
  topic scheduled or left waiting.
- **Completed requirements:** Editorial strategies by fixed rules; Phase 05 opportunity score in SEO opportunity
  (weights-v2); one topic per category first with Spread categories on; a waiting reason on every unselected topic and
  on one with no slot; the owner's limit enforced by the web commit across a run's requests (G-CFG-1); at most five
  drafts started at once per run, the rest to the editorial tick (G-CFG-2); the mandatory 7-topic, 5-limit test and
  tests for concurrent workers, active and expired claims, unavailable slots and per-day limits (D-350).
- **Outstanding requirements:** None in code. With the topic finder off in production the hourly reconsideration of
  the valid backlog does not run (validation and manual runs still schedule).
- **Related PR numbers:** #594 (merged 2026-12-16 01:44 UTC); #610 (follow-up: a news job's story shows as News desk on the
  Calendar, owned by the job's author; merged 2026-12-16 02:34 UTC)
- **Commit SHA:** 0c150034 (#594 squash merge); 0e372757 (#610)
- **Tests executed:** vitest editorial-topic-flows (41), research-drafting, calendar-leftovers, topic-lifecycle;
  seo-agent pytest; typecheck; eslint.
- **CI status:** #594: every check passed on its last head (cfdbe551, runs 49693895827 and 49693895773). #610: every
  check passed on its last head (69a0b134, run 49701291056 and repository checks 49701291021).
- **Deployment status:** #594's own release run (49695385669) was cancelled when the next merges queued theirs. It
  went out with the next release: run 49695499592 for #598 built merge commit 8a95ac70 (which contains 0c150034) and
  passed release website (amd64, arm64), release crews, publish and rollout (rollout finished 01:59 UTC). #610 deployed:
  run 49702723805 passed release website (amd64, arm64), publish and rollout (rollout finished 02:48 UTC).
- **Production verification:** Release run only; no scheduling run has been read in production since (the topic
  finder is off, so scheduling runs only after validation or by hand).
- **Remaining risks:** `weights-v2` scores differ from v1 for topics with a Phase 05 opportunity score (they rank
  higher when it is high). Strategy rules are keyword-based and can misname a topic; they only label it and do not
  change its score.
- **Owner decisions required:** The live cap of 1 per run stays as set unless the owner changes it. Whether scheduling
  should also run on its own schedule while the topic finder is off.

## Phase 07: Evidence-driven content research

- **Phase name:** Evidence-driven content research
- **Status:** In progress
- **Original requirements:** Research grounded in retrieved, inspectable evidence: source priority (official docs,
  release notes, original research, publications, internal knowledge, site articles, other); a structured brief (topic,
  research questions, intent, audience, claims, source URL and title, retrieved excerpt, version, publication date,
  retrieval time, evidence id, contradictions, open questions, outline); a known URL is not evidence; citations kept
  through rewriting and publishing; stale docs and version mismatches detected; MOKS-RAG evaluation (recall@K, citation
  support, relevance, no-answer accuracy, reranking, latency, duplicate evidence); customer collections isolated;
  generated content not trusted evidence before review; tests on Kubernetes, AWS, Terraform, Python and AI topics; no
  new vector database. From Phase 01: Lab research cost counted in the run cost and token cap and routed through
  LiteLLM; vision and prompt-review calls under the cap (row 18); claim-to-evidence records (row 19).
- **Completed requirements:** moks-rag #49 (merged 2026-12-15 20:09 UTC, 9e8749f5): evaluation reports precision@K,
  nDCG@K, citation support@K, no-answer accuracy and false abstentions, duplicate evidence rate and reranking deltas
  beside recall@K, MRR and latency; draft technical fixture. #583 (merged 2026-12-16 01:12 UTC, 159b8e35): deterministic claim support check against
  the text the researcher retrieved (a URL alone stays unverified), source tiers, versions, staleness and version
  mismatches, structured brief details with evidence records (migration 0100), supported-only gap facts, draft
  sources kept through a revision, unpublished moks-rag passages never evidence (D-347). #604 (merged 2026-12-16 01:47
  UTC, 1c2bed61, D-352): Lab
  research cost and tokens in the run's cost and token cap, the research model URL must be on the LiteLLM host, and
  image review, alt text and visual audit calls stop at the run's token cap (Phase 01 row 18). #620 (merged
  2026-12-16 02:58 UTC, 99d46bbc, D-361): the Calendar row's Research part shows the brief's claims with their support
  status, source tier, excerpt, version and retrieval time, filtered by support and paged by an admin-only API. #628
  (merged 2026-12-16 03:18 UTC, 5cfd18a9): evidence phrases on 30 of the 95 retrieval evaluation questions, each
  checked against the article it names, so citation support@K has questions to count. moks-rag #50 (merged
  2026-12-16, e76318b9): the bundled `cms_content` set the weekly evaluation runs is now that same file.
- **Outstanding requirements:** Production verification of #604, #620 and #628 (rolled out, not yet checked in a
  live run). A real MOKS-RAG evaluation run against the live collection: the weekly `rag-eval` job (Sunday 2026-12-20 05:17 UTC) is the
  first run with evidence phrases; no metric has been measured yet and none is reported here.
- **Related PR numbers:** #583, #597 (tracker), #604, #620, #628; moks-rag #49, #50
- **Commit SHA:** moks-rag 9e8749f5 (#49), e76318b9 (#50); moks-cms 159b8e35 (#583), 1c2bed61 (#604), 99d46bbc
  (#620), 5cfd18a9 (#628)
- **Tests executed:** #583: seo-agent ruff, mypy (185 files), pytest 1884 passed and 25 skipped; web lint,
  typecheck, Vitest 3207 passed, build; migration 0100 apply and rollback test. #604: seo-agent ruff, mypy (185
  files), pytest 1937 passed and 28 skipped after rebasing on master; new tests fail without the fix. moks-rag #49: ruff check and format, pytest (rag-api CI job).
  #620: 7 new tests, including a client bundle boundary test that fails if the client view imports server code; full
  Vitest on master 99d46bbc: 3365 passed, 1 skipped; numbering check passed. #628: 4 new seo-agent tests (each phrase
  is in the article its question names; a changed phrase fails). moks-rag #50: ruff check and format, pytest
  `test_eval_evidence.py` and `test_eval_draft.py` (12 passed); the full suite's one failure,
  `test_playground.py::test_the_config_says_what_is_on`, fails the same way on `main` in the sandbox.
- **CI status:** moks-rag #49: Lint and Test rag-api and both image builds passed. #583: test (4 shards), seo-agent, check,
  hygiene, pr-changes and all six image builds passed on the final head 805852ed. Two tests that failed on master
  were fixed in #583 (a same-millisecond queue order in `tests/queue-flows.test.ts`; the X counts window now follows
  the caller's clock, as master's own fix also does). #604: check, hygiene, pr-changes, seo-agent, test (4 shards) and
  the crews and lab image builds passed on 2af82b41. #620 was merged from outside this thread at 02:58 UTC before
  hygiene and test (1/4) had run on its head; master was checked afterwards (numbering and full Vitest passed). #628:
  check, hygiene, pr-changes, seo-agent, test (4 shards) and the crews image builds passed on 725e194c. moks-rag #50:
  Lint and Test rag-api and both image builds passed on 96c8800b.
- **Deployment status:** moks-rag #49: main release workflow (image and kustomize tag); evaluation code only, the
  query path is unchanged. #583: released on merge (website, crews and lab images published 01:18 UTC; `rollout` finished 01:24 UTC).
  Migration 0100 adds one column with a default, so older pods keep working. #604: its release run (49695777826)
  pushed the crews and lab images, but both `release website` jobs were cancelled while queued behind other merges'
  releases, so `publish` and `rollout` were skipped. Production runs build 8a95ac70 (#598) at 02:01 UTC, so #602, #603
  and #604 are not live yet; the next merged PR's release (built from the merge commit) or a manual release
  (`workflow_dispatch`, images `changed`) carries them. #620's release run was cancelled while queued. #628's release
  (49708884188, built from 5cfd18a9) released the website and crews images, published them and finished `rollout` at
  03:33 UTC, so #604's crews code, #620 and #628 are rolled out. The lab image with #604's `lab_runner.py` change was
  published by the 02:12 and 03:07 UTC releases, both built from master after #604. moks-rag #50's main workflow run
  (image and kustomize tag) passed; it changes only the bundled evaluation set.
- **Production verification:** None yet: the rollout job passed, but no research run has been checked since. The
  next research runs should show support statuses in their stored briefs.
- **Remaining risks:** Briefs that leaned on URL-only citations now fail the source minimum more often, so those
  calendar items stop at Research failed; watch the research failure counts after release. Evidence phrases are
  checked against the article text as written; when an article is edited, its phrase can stop matching and
  citation support drops for that question until the set is updated (the moks-cms test catches it against the frozen
  corpus, not against live edits).
- **Owner decisions required:** None recorded

## Phase 08: Engineering-grade content writing

- **Phase name:** Engineering-grade content writing
- **Status:** In progress
- **Original requirements:** Writing that meets engineering standards for a global technical audience; ten
  configurable content formats; reusable writing skills; no generic intros, filler, keyword stuffing, invented
  first-hand experience, unsourced numbers or production claims; metadata and image requirements generated and
  validated; editors can regenerate chosen sections without losing manual edits; writing preferences and skills in
  one place; evaluation on a representative sample with human-reviewed criteria. Focus keyword and source-reference
  failures seen live become pre-save checks the writer can fix (Phase 01 row 20).
- **Completed requirements:** In #584 (D-346): ten writing formats (`seo-agent/app/flows/writing.py`), chosen in the
  Calendar item's Brief or inferred; deterministic writing checks before save (evidence, SEO and style issues; serious
  ones go back to the writer once); skills `technical-accuracy` and `technical-formats` added and `editorial-writing`
  2.0.0, `seo-content-optimization` 1.1.0 updated, assigned to the writer and reviewer; image requirements in the
  writer output; Calendar "Rewrite sections" (up to five sections, base-hash conflict check, the rest of the post
  untouched, no image run); eval of the checks on the 136 published articles (1 flagged, $0). The focus keyword and
  source-reference pre-save checks already existed in `draft_topic_flow` before this phase and are not counted here.
- **Outstanding requirements:** Human-reviewed scoring of AI-written drafts (needs live runs that spend LiteLLM
  budget; checklist in `docs/engineering/content-writing.md`). The image planner uses the writer's image requirements
  since KAN-174 (D-390).
- **Related PR numbers:** #584
- **Commit SHA:** 9eeb7f589aee6945873a9d15787755c0ae66f462 (#584, squash-merged 2026-12-15 20:39 UTC)
- **Tests executed:** seo-agent ruff, mypy (184 files), pytest 1864 passed / 25 skipped, skill registry validate
  (12 skills); web lint, typecheck, vitest 3148 passed / 1 skipped, build. New: `seo-agent/tests/test_writing.py`,
  `seo-agent/tests/test_section_rewrite.py`, `tests/editorial-sections.test.ts`.
- **CI status:** Every required job passed on the PR head 63c90e01 (test 1-4/4, seo-agent, check, hygiene, pr-changes,
  image builds); the merge run `moks-cms` 49642142179 passed
- **Deployment status:** Deployed: run 49642142179 released website and crews images, `publish` and `rollout`
  succeeded at 2026-12-15 20:47 UTC
- **Production verification:** None yet: no `draft_topic_flow` run has started since the rollout (last run 14:04 UTC,
  read with `list_flow_runs`)
- **Remaining risks:** The writer is at the six-skill limit, so an admin-added skill for it is skipped (logged as
  `crew_skill_skipped`); first-person checks flag articles without author notes (59 of 136 published ones would).
- **Owner decisions required:** Whether to spend LiteLLM budget on scoring the first ten AI-written drafts.

## Phase 09: Content-aware visual generation

- **Phase name:** Content-aware visual generation
- **Status:** In progress
- **Original requirements:** Featured images, illustrations, infographics, architecture and workflow diagrams,
  Mermaid and editable draw.io diagrams and genuine Lab screenshots, based on the actual article and placed only where
  they help; LiteLLM for AI images, deterministic diagrams where practical, existing background jobs; no duplicate
  visuals across articles; accurate captions and alt text; editable diagram sources kept; existing media storage,
  optimized formats, no layout shift; generation history, cost and duration; regenerate a chosen visual, keep a
  person's choice, stale jobs never overwrite newer ones; screenshots only from genuine execution; provenance and AI
  disclosure; tests for retries, concurrent generation, provider failures and superseded images. A result where
  every image is rejected is a failure or a hold, never a silent keep (Phase 01 row 21).
- **Completed requirements:** In #586 (D-348): sections scored from their own text (diagram, illustration or none,
  with the reason kept); prompts for fake screenshots, terminal output, logs or dashboards refused; a Mermaid source
  stored beside each draw.io diagram (Copy Mermaid on the review page); illustrations and diagrams already used by
  another article left out (checksum and image fingerprint); images the reviewer accepted none of held and the draft
  flagged; Regenerate for one visual with up to ten earlier versions, one job at a time, refused on an approved
  draft; a job that was superseded never overwrites the newer request, and a person's cover or image is kept;
  provenance, AI label, cost, attempts and duration recorded per draft image; review images carry width and height.
  Already in place before this phase and not counted here: LiteLLM image jobs, the Visual crew, the draft image plan
  and placement, draw.io diagrams (D-209), infographics, alt text from the image, the AI label, media storage and
  format optimization, and Lab captures. Follow-ups to the Phase 15 review's guard finding: #632 refuses plain
  requests (a terminal, prompt or monitor within 60 characters of commands, logs or metrics) and no longer lets a
  style word such as "stylized" exempt them; #641 lets only server-built prompts skip the guard (server flag
  `JobDeps.sitePrompt`, never matched from the text) and refuses other wordings (screengrab, print screen,
  written-out commands, a chart of a measure) and the same requests in ten more languages.
- **Outstanding requirements:** (The image planner uses the writer's image requirements since KAN-174, D-390.)
  Mermaid only for draw.io diagrams and architecture specs (no Mermaid for other infographic layouts); the
  duplicate check reads the newest 5000 draft images and skips SVG; the fake-evidence guard uses fixed word lists in
  English and ten more languages, so other phrasings or languages can still get through;
  layout-shift protection is added on the review page only (published pages unchanged); the review page's image
  panel has not yet run on a live pipeline draft (see Production verification).
- **Related PR numbers:** #586, #632, #641
- **Commit SHA:** 08cbbeaaf8d07b0e11761aead9b5be77721187b9 (#586, squash of e9b08e52); 344425df (#632, head 099ea909);
  da3e45c8 (#641, head 30847bcb)
- **Tests executed:** Web typecheck, eslint on the changed folders, `scripts/check-doc-ids.mjs`, build; vitest full
  suite 3178 passed / 1 skipped / 0 failed (after rebasing on Phase 03), and 144 passed in the seven affected files
  after the final rebase. New: `tests/content-aware-visuals.test.ts` (12) and a D-348 block in
  `tests/editorial-research-drafting.test.ts` (10: regenerate, concurrent regenerate, superseded job, provider
  failure then retry, a person's cover kept, reviewer hold, duplicate across articles, cost and duration, approved
  draft refused, fake-evidence prompt refused). No migration. #632: three new guard tests (fail on the old guard), full
  suite 3354 passed / 1 skipped / 0 failed. #641: four new guard tests (two fail on the #632 guard), `createJob`
  refuses a typed template-like prompt, full suite 3374 passed / 1 skipped / 0 failed; after the merge the three
  changed test files pass on master da3e45c8.
- **CI status:** #586: every required job passed on head e9b08e52. #632: every job passed on head 099ea909. #641: on
  head 30847bcb, test shards 2 and 4 failed on two master tests left by #639 (`editorial-git-import`,
  `seo-v2-drafts`), red on master too and outside this PR's files; every other job passed. Another session merged
  #641 at 03:59 UTC before those were fixed; master was fixed by #643 and #644.
- **Deployment status:** #586 released by run 49644106515 (publish 20:54, rollout 20:58 UTC, 2026-12-15). #632 and
  #641's own release runs were cancelled because newer master commits replace them (D-362); #632 went out with run
  49710325564 and #641 with run 49714564699 (release commit 666e96f1, publish 04:07, rollout passed 04:11 UTC,
  2026-12-16).
- **Production verification:** Partial. On 2026-12-18 the owner pressed Generate featured image in the editor for
  the draft "Linux Disk Full Inodes or Blocks?" (post fa236b58): image job a36e7f29 ran through LiteLLM from 02:07:36
  to 02:08:35 UTC and completed with one output and no error (read with `list_media_jobs`). This shows the
  server-built cover prompt passes the #641 guard in production. Not yet seen live: the review page's Images and
  diagrams panel (Regenerate, history, provenance, AI label, cost, duration), because that draft's images were made
  by hand on 2026-12-15, before #586, and editorial automation has been paused since 2026-12-15 16:28 UTC, so no
  pipeline draft has been written since.
- **Remaining risks:** Sections that are short now get no illustration (by design), so some drafts carry fewer
  images than before; the duplicate check could hold a draft whose diagram legitimately matches one in another
  article.
- **Owner decisions required:** None now. The panel check waits for the first pipeline draft after editorial
  automation is resumed (the owner's call).

## Phase 10: Engineering Lab verification

- **Phase name:** Engineering Lab verification
- **Status:** Deployed (owner decisions open, no-change defaults kept)
- **Original requirements:** Lab-verified articles with a PostgreSQL backup and restore flagship demo and a "How we
  tested this" section; decide on the two unused pool emulators; reverify only when a post is due (Phase 01 row 22).
- **Completed requirements:** Verification records per tested block with seven collector-decided outcomes, checksum,
  evidence expiry and second sanitization (D-349); Job cleanup and image digest in lab results; reader "How we tested
  this" section without an article-wide claim unless every runnable example passed; PostgreSQL backup and recovery
  flagship fixture, local demo and CI regression tests (#595). Re-verify starts no pod when nothing is due: peek on
  `/editorial/reverify/next`, slot recorded `skipped`, migration 0103 (G-PERF-3, D-349 addendum, #602, renumbered from 0102).
  Phase 15 review fixes (#629, D-349 addendum): the reader section removes node, pod and host names and IP
  addresses, shows no output for `k3s-ro` examples and says when examples read a live cluster; a stored pass counts
  only from a trusted collector with a matching checksum; the whole command must still be in the article.
  Follow-up (#638): a pass needs the lab manager's signature (HMAC keyed from SEO_AGENT_TOKEN, which flow pods do not
  hold) over the command and its exit code; older records show "Needs a person to check" until their next lab run.
- **Outstanding requirements:** None in code. Owner decisions below.
- **Related PR numbers:** #595, #602 (G-PERF-3), #607 (migration renumbered 0102 to 0103), #629 (Phase 15 review fixes), #638 (lab-signed passes)
- **Commit SHA:** 08dc8030bdf8a3905968c80cbe0709ab1ea48496 (#595), 100129f6b6a3ebb44998d3ca351f0b5132e4e948 (#602),
  25e71b3f536eedeb61d00a3374c4ce73c4ad6d00 (#607)
- **Tests executed:** #595: seo-agent ruff, mypy, full pytest 1906 passed 28 skipped, `tests/test_lab_flagship.py` 6
  passed as a non-root user with PostgreSQL 16.15, web typecheck, lint, vitest 3215 passed, build. G-PERF-3: seo-agent
  ruff, mypy, `tests/test_console.py` and `tests/test_tools_api.py` passed, schedule test against PostgreSQL 16 with
  migration 0103 passed; `tests/editorial-reverify.test.ts` 14 passed.
- **CI status:** #595, #602 and #607 green on every check (seo-agent with `LAB_FLAGSHIP_REQUIRED=1`, tests 1-4/4,
  images, hygiene, numbering).
- **Deployment status:** #595 rolled out 2026-12-16 01:40 UTC (run 49693146835). #602 with #607 rolled out
  2026-12-16 02:24 UTC (run 49699393426: website, crews and lab images published, rollout succeeded).
- **Production verification:** None yet. Records start with the next lab run of each draft.
- **Remaining risks:** The production lab image has no PostgreSQL programs, so the flagship runs in CI, not in the
  production lab. `k3s-ro` blocks run read-only against the site's own cluster, not a disposable one (existing D-202
  behaviour); readers are told so and see none of their output. Posts verified before #595 show no "How we tested this" section until their next lab run.
- **Owner decisions required:** Open, with the no-change default in place until the owner decides (coordinator,
  2026-12-16): PostgreSQL client and server stay out of the lab image, so the flagship runs in CI only; the two unused
  pool emulators stay (Phase 01 row 22).

## Phase 11: Content quality and factual accuracy

- **Phase name:** Content quality and factual accuracy
- **Status:** In progress
- **Original requirements:** Claim-to-evidence checks, blocking issues, a 30-revision evaluation dataset; quality
  checks on by default for automation; one approval path with the same checks (Phase 01 rows 19 and 23).
- **Completed requirements:** #598 (merged 2026-12-16 01:45 UTC, 8a95ac70; D-355): every material factual claim of a
  draft is recorded with its evidence, source, version, verdict (supported, contradicted, unsupported, outdated,
  opinion, needs review) and a person's decision (migration 0101); verdicts come only from stored evidence (Lab
  results, research excerpts, author notes), never from a model's opinion. Seven new rule checks: claim evidence,
  citation validity, execution evidence, software versions, broken references, accessibility, freshness. Critical
  blockers (unsupported or contradicted claims in an AI draft, invented citations or execution output, failed required
  Lab checks, missing required evidence) hold approval, publishing and automation even with Quality review off; the
  score is shown beside them and never overrides them. Both approval paths (`approvePublication`,
  `approvalFromQualityReview`) refuse while a critical blocker stands. Calendar record: Claims and evidence card with a
  filter, server paging, Accept, Reject (with a note), Clear and Rewrite section; post editor: one quality box.
  Baseline over 136 real jithendar.com revisions with the rule checks only (`docs/quality/baseline/`).
- **Outstanding requirements:** Model-based checks in the baseline (not run: LiteLLM budget at about $84.51 of $100,
  left untouched on the owner's word). Screenshots at 375 to 1920 px (no browser in the workspace). Production
  verification on a live draft. Turning the full quality gate on for automation (only the rule-based critical blockers
  hold with the switch off; forcing model checks for every automated item broke 8 tests and adds spend).
- **Related PR numbers:** #598; #607 (moved the decision record from D-350 to D-355 after a numbering clash)
- **Commit SHA:** 8a95ac70
- **Tests executed:** #598: web lint (0 errors), typecheck, Vitest 3253 passed and 1 skipped (19 new claim tests,
  migration 0101 apply and rollback test), production build; seo-agent ruff, mypy and pytest on the shared claim
  pattern fixture.
- **CI status:** On head 0e5405d7: test (4 shards), check, seo-agent, pr-changes and both website image builds passed.
  `hygiene` failed: D-350 was also taken by Phase 06 (#594), merged about a minute earlier. The PR was merged at 01:45:12
  UTC, before that check finished. #607 fixed the numbering on master (D-355); the numbering check passes on 25e71b3.
- **Deployment status:** Released on merge (run 49695499592: release website and crews, `publish` and `rollout`
  passed; rollout finished 01:59 UTC). Migration 0101 only adds two tables, so older pods keep working.
- **Production verification:** None yet: the rollout passed, but no quality run has been checked in production since.
- **Remaining risks:** Drafts by the crew with claims the evidence does not cover now stop at critical blockers; the
  baseline found 881 such claims in 122 of 136 published revisions, so expect more items to wait for review until the
  writer attaches evidence or a person accepts the claims.
- **Owner decisions required:** Whether to spend LiteLLM budget on the model-based baseline.

## Phase 12: Enterprise publishing governance

- **Phase name:** Enterprise publishing governance
- **Status:** CI verified (the code before this PR is deployed; the panel view ships with this PR's release)
- **Original requirements:** Governed publishing: Git-source items need approval unless a person with publish rights
  pushed them (Phase 01 row 2, P0, G-SEC-1); publish requests approve a content hash; one publication system for
  calendar and optimization drafts (rows 24 and 25).
- **Completed requirements:** G-SEC-1 (row 2): a Git push skips the approval only with an admin's `posts:write` key,
  set again on every push. Row 24 (G-QC-4): a queued publish request is bound to the post's text hash, checked by the
  tick and again inside the publishing transaction. Append-only publication audit (`seo_publication_audit`, migration
  0104) with revision and content hash, written in the same transaction as approvals and publications. Governance
  status (ten statuses) derived from the existing lifecycle and returned by the publication API. A personal-data
  erasure may only replace who acted in those records. D-354.
  Required citations and Lab evidence come through Phase 11's critical blockers (D-355) in `publicationEligibility`,
  which every calendar publishing path uses.
- **Row 25 (follow-up PR):** optimization drafts, rule-made links drafts and Phase 13 maintenance corrections leave
  the same append-only records (`draft_id`, migration 0107): approved, published and rolled back inside the post's
  update transaction, verified after; approving and rolling back a draft take a person. The audit trigger now allows
  only an erasure that replaces who acted.
- **Checks after publication (follow-up PR, no migration):** the live check adds the published revision, the
  follow-up (caches, article index, search engine submission; retried without publishing again), sitemap inclusion
  (left out on purpose by the sitemaps' own rule passes with the reason), internal links in the article to
  unpublished posts, and the promotion hand-off (reported). D-354.
- **Governed rollback (follow-up PR, no migration):** an admin rolls a published calendar post back to a version this
  item published, with a reason and the version they saw; the restored content hash must equal the published one,
  and the approval and a `rolled_back` record commit with it. D-354.
- **Resilience tests (follow-up PR, tests only):** time zone boundaries (the scheduled instant to the millisecond,
  an IST time on the previous UTC day, daylight-saving gaps and repeats), changed schedules, unreachable live pages
  and failing follow-ups, duplicate callbacks and rollbacks, and interruptions inside a rollback or a live check.
- **Record order (follow-up fix, no migration):** a governance record's time is the statement's clock time, at least
  1 µs after the item's or post's newest record, so an approval and a publication written in one transaction keep
  their order (a test failed now and then on CI because of it; #660, docs only, was merged by another session while
  that test was red on it). D-354.
- **Statuses in the panel (follow-up PR, no migration):** Pipeline → Publication shows the governance status in
  words first and the immutable publishing record last (newest 20, read-only). D-354.
- **Outstanding requirements:** none. Phase 12 code is complete; Jira KAN-154 is tracked separately.
- **Related PR numbers:** #605 (merged), #630 (merged), #648 (merged, checks after publication), #654 (merged,
  governed rollback), #656 (merged, resilience tests), #660 (merged, tracker), #663 (merged 2026-12-16 05:45 UTC,
  record order), statuses in the panel (this PR)
- **Commit SHA:** #605 b2e09699; #630 f2886342 (squash of head 171f66b7); #648 98166cb5 (squash of head c949c87a); #654 b9d6c0eb (squash of head 58fb3d9d);
  #656 4da7a4fc (squash of head 2d8f2e4e); #663 66bdf718
- **Tests executed:** #605: full local run 274 files, 3242 passed, 1 skipped; typecheck clean; lint 0 errors;
  `npm run build` passes. #630: full local run 3373 passed, 1 skipped, typecheck, lint, build. #648: editorial
  publication tests 49 passed; full local run 3425 passed, 1 skipped, 2 failed in files it does not touch (the same
  two failed on master then); typecheck, lint, `npm run build` pass. #654: full local run 3442 passed, 1 skipped;
  typecheck, lint, build. #656: `tests/editorial-publication.test.ts` 67 passed; typecheck, lint; the full suite ran
  in CI.
- **CI status:** #605 green (both workflows) before merge; release run 49704869304 passed. #630 was merged at
  171f66b7 while `test (4/4)` was red: the 0107 rollback keeps its archive table, which
  `tests/seo-v2-drafts.test.ts` ("migration 0012 … touching only its own tables") does not expect; the Phase 15
  thread owns that test fix. #648 green (both workflows, run 49716278754: test 1-4, check, seo-agent) before
  merge. #654 green on 58fb3d9d (test 1-4, check, seo-agent, hygiene) before merge. #656 green on 2d8f2e4e (run
  49722927610 and repository checks 49722927774) before merge.
- **Deployment status:** #605 deployed (release run 49704869304: `publish` and `rollout` succeeded, 03:02 UTC).
  #630: its release run 49711627884 was cancelled (D-362: only the newest master commit is released), so it rolls out
  with the next master release. #648's release run 49716689326 was cancelled the same way. #630, #648 and #654 are
  deployed: release run 49722722181 (master b9d6c0eb) built the website images, `publish` and `rollout` succeeded at
  05:10 UTC. #656 changes tests and docs only; its release run 49723664951 was cancelled for a newer master commit
  and there is nothing of it to deploy.
- **Production verification:** None
- **Remaining risks:** Existing Git items without a confirmable `posts:write` push now need one approval; scheduled
  ones wait at their time instead of publishing. A queued publish request publishes images that finished while it
  waited (intended: the request approves the text; D-354).
- **Owner decisions required:** None recorded

## Phase 13: Self-maintaining technical content

- **Phase name:** Self-maintaining technical content
- **Status:** Deployed
- **Original requirements:** Content that keeps itself current; consolidate the five RAG indexing paths; remove the
  dead news crew, its admin skills and dead inputs (Phase 01 rows 26 and 27).
- **Completed requirements:** Dependency inventory per published article (technologies, versions, docs, commands,
  Kubernetes APIs); detection of outdated versions, deprecated or removed APIs, moved docs, broken references, new
  GitHub releases, obsolete config, failed commands, changed output, overdue verification and search decline; eight
  statuses; on a dependency change: affected articles, relevance, isolated lab re-verification against the golden
  outputs, impact record, a mechanical correction tested in the lab first and submitted for editorial review (never
  applied to a live post without approval; human edits set a stale correction aside); shown in the post editor, the
  Calendar's Details and Needs attention, and to readers (tested versions, last verification); minimal audit records
  (D-356, migration 0105).
- **Outstanding requirements:** Row 26 (five RAG indexing paths) is done in D-363: the change queue plus one full
  rebuild. Row 27: the dead news crew and its admin skills are removed in D-365 (#637);
  `listTopics`/`queryTopics` used only in tests, the news cover regenerate path and the news quality gates are removed
  in D-367. Refresh of search-decline and best-practice findings is recommended only;
  no model writes it.
- **Related PR numbers:** #613 (merged 2026-12-16 02:49 UTC)
- **Commit SHA:** 2dac5b05 (squash of head cfdfb704)
- **Tests executed:** tests/editorial-maintenance.test.ts (pass, break after a simulated dependency change, correction,
  pass again), tests/migration-0105.test.ts, the full vitest suite, typecheck, lint, build.
- **CI status:** Green on cfdfb704: check, test 1 to 4, seo-agent, hygiene, pr-changes, images (the first run's
  seo-agent failure was a job-flow count in `seo-agent/tests/test_flows.py`, updated to 15).
- **Deployment status:** Release run 49704770381: website and crews images released and published, rollout
  succeeded 2026-12-16 02:57 UTC (lab image unchanged, not released).
- **Production verification:** Rollout job only; no production data read. The first daily `content_maintenance` run
  is due after 05:00 UTC.
- **Remaining risks:** Registry lookups depend on the release registries' availability (failures are skipped and
  retried after 20 hours). Only mechanical fixes (pinned versions, removed Kubernetes APIs, docker-compose) are
  proposed automatically.
- **Owner decisions required:** None recorded

## Phase 14: SEO intelligence and continuous improvement

- **Phase name:** SEO intelligence and continuous improvement
- **Status:** Deployed (owner reviewed on 2026-12-18 and kept paid competitor data, extra markets and mobile
  ranks off)
- **Original requirements:** SEO feedback into planning; schedule or retire `recommendations_flow`; bound the
  performance audit's deep analysis and batch internal-linking calls (Phase 01 rows 28 and 29). Phase 14 brief:
  competitor keyword gap, topic cluster coverage, content decay, multi-country keyword metrics, mobile and desktop
  rank tracking, search intent, cannibalization, SERP features, competitor backlinks, AI citation monitoring,
  content ROI and refresh opportunities, each tied to an editorial action; 7, 28 and 90-day results; learning only
  from enough samples with human-approved strategy changes.
- **Completed requirements:**
  - D-351 (#601): keyword metrics keyed by query, location and language; rank history carries a device, mobile ranks
    when ticked (off by default); Results add a 90-day window, ranking queries and AI cost per article, and one
    suggested editorial action per article from fixed rules with minimum thresholds; CSV export.
  - #614 (Phase 01 rows 28 and 29): the performance audit's deep analysis is bounded (`SEO_PERFORMANCE_DEEP_MAX`,
    default 10); internal linking batches its Search Console reads; each owned job names its schedule.
    `recommendations_flow` stays on demand under the weekly recommendations flow.
  - D-358 (#618, migration 0106): SERP features beyond the AI Overview, which ones link to the site, and an action
    for each one another site holds; shown on Tracked keywords and given to research.
  - D-359 (#622): topic cluster coverage in the Calendar's Results, with planned items and an Add topic action.
  - D-360 (#627): AI citations per article in Results (cited answers, providers, last cited, lost citations).
  - D-364 (#631): every keyword-metric and rank reader reads one market only, with no fallback (Phase 15 review
    finding 3).
  - D-368 (#647): learned changes wait for a person's sign-off. Query clusters and intent no longer switch
    themselves on; ML models opens with "Waiting for your approval" (models to review, a pending weights proposal);
    a sign-off names the version reviewed; the topic model needs 50 measured articles.
  - D-370 (#651): a Calendar item shows its article's report (7, 28, 56 and 90-day windows and the suggested next
    step, with a link to where to act), and the Results suggestion opens that Calendar item.
- **Outstanding requirements:** None to build. On 2026-12-18 the owner reviewed the deferred items and chose to keep
  them off: competitor keyword gap, competitor backlinks and referring domains per article. Each needs DataForSEO's
  billed Backlinks or competitor APIs (Backlinks has its own monthly minimum and is off by default), so nothing is
  bought and nothing is built on data the site does not have. Extra markets and mobile ranks stay off (2840/en only).
- **Related PR numbers:** moks-cms #601, #609, #614, #618, #622, #627, #631, #647, #651, and this PR
- **Commit SHA:** #601 54c5a6eec7a4e9e60b7cf457f07344e547ea17ff; #614 680e8de8; #618
  bfd210970085414aa67c6ddf579e6994b0705ca0; #622 8a257c70d23912a91430ba039f7ec4063291794a; #627
  35a10e1741e02b7727ca162243242699dab82419; #631 7d26fe49bdad838578698a10f2f3bcf20326b6cc; #647
  3205fba19211f5243e953c475b133debc73b68a3; #651 be8a54b1bb03a12334c86aec0c4ae62745f6ac42
- **Tests executed:** Per PR, locally: `tsc --noEmit` clean, eslint clean, check-doc-ids OK, targeted vitest (#618 80
  passed, #622 42 passed, #627 68 passed, D-364 125 passed, #647 42 vitest and 33 pytest, #651 77 vitest and 271 in
  the workspace and layout files); seo-agent pytest for #618 and #647; `next build` for #647 and #651. CI ran the full
  suite.
- **CI status:** #614, #618, #622, #627, #631, #647 and #651: test shards 1 to 4, seo-agent, check, hygiene and website images all
  passed on the merged head. #622 first failed `tests/mobile-overflow.test.ts` (table cells without a minimum width),
  fixed before merge. #647 was marked ready and merged at 04:11 UTC before its test run finished; that run (49715965412)
  then passed at 04:14 UTC.
- **Deployment status:** #601 rolled out 2026-12-16 01:51 UTC (migration 0102 applied). #618 rolled out 02:52 UTC
  (migration 0106). #622 rolled out 03:12 UTC. #627 rolled out 03:43 UTC. #631's own release was cancelled by a newer one; it went out with #647's
  release, rolled out 04:21 UTC (website and crews images). #651 rolled out 04:39 UTC. Rollbacks:
  `src/db/rollback/0102_seo_markets_outcomes.down.sql`, `src/db/rollback/0106_serp_owned_features.down.sql`; the
  others are revert-only.
- **Production verification:** Rollouts only. The live market is 2840/en (read-only settings check), so D-364 keeps
  the live reports' data.
- **Remaining risks:** Mobile ranks off until ticked. Suggested actions need 28 days of data before most rules fire.
  SERP owned features fill in from the next weekly rank check. A market change now shows no keyword figures until
  the jobs buy them for the new market.
- **Owner decisions required:** For review later, defaults kept: signing off a query-cluster or intent model on ML models once one beats its rule
  (D-368; until then the site uses the rules). Whether to tick Mobile rank tracking (doubles rank-check cost); whether to pay for
  competitor keyword gap and backlink data; whether to track extra markets.

## Phase 15: Enterprise production readiness

- **Phase name:** Enterprise production readiness
- **Status:** In progress
- **Original requirements:** Production readiness: apply the editorial alert rules with a delivery route and add
  dispatcher, backup and spend alerts; metrics and audit fixes; aligned timeouts and bounds; site specifics out of
  moks-cms; crewconfig and settings drift (Phase 01 rows 30 to 34). End-to-end review of every phase against its
  specification and the acceptance targets, with a final readiness report.
- **Completed requirements:** Backup, restore and schedule alerts by email and as metrics; two rules that pointed at
  nothing removed; 29 rules regenerated and checked with promtool (#615, D-357). Validation counter exported, topics
  gauge complete, every crew agent labelled, hyphenated MCP settings groups accepted (#621). End-to-end review and
  the final report: [production-readiness-report.md](production-readiness-report.md) (#626). Settings saves under a
  lock (G-CFG-8); editorial audit severities and transactional calendar audits (G-EV-4, partly; #633). Alertmanager
  webhook receiver that emails each notification through `sendSeoAlert`, off until `ALERTMANAGER_WEBHOOK_TOKEN` is set
  (D-374, G-OBS-1 web side; #655). Alertmanager in the existing Prometheus chart, routing critical and warning alerts
  to that webhook, with `AlertmanagerNotificationsFailing` and `AlertmanagerDown` (mrjithendar/k8s-deployments#132);
  the site's token env and a NetworkPolicy rule admitting it (mrjithendar/jithendar.com#116). Recovery rehearsal in
  code: a full backup restored into an empty database and an empty bucket, every table's row count checked against
  the manifest and every restored file's SHA-256 against `checksums/SHA256SUMS`
  (`tests/backup-recovery-rehearsal.test.ts`), and the owner's procedure for the real archive in an isolated
  namespace (docs/BACKUPS.md, "Recovery rehearsal"). The 2026-12-16 production backup completed and verified
  (`jithendar-com-backup-2026-12-16-054642-full.zip`, finished 06:02 UTC).
- **Outstanding requirements:** Alertmanager and the generated rules are live since 2026-12-17 (report section 0,
  read 2026-12-18: all 78 generated rules match the cluster copy; no delivery error to the site after 14:42 UTC);
  an alert email reaching the owner is unconfirmed; a required-checks ruleset on master (approved, not applied: see Owner decisions);
  settings, pause and resume audits in the same transaction (G-EV-4, rest); configuration drift (rows 32 to 34, report only); Playwright (blocked,
  see the report); a restore of the real archive in an isolated namespace (owner step: the archive's key is only in
  the cluster); recheck of the four High findings in production.
- **Related PR numbers:** #615, #621, #626, #633, #640, #655; k8s-deployments #132, #133; jithendar.com #116, #117
- **Commit SHA:** 3232ebd3 (#615), 817b115b (#621), 97ec3d4e (#626), 350d4b32 (#633), e9300ffa (#655);
  k8s-deployments b0471d27 (#132); jithendar.com 0fc6df5b (#116)
- **Tests executed:** CI on #621: web 3,317 passed, 1 skipped; seo-agent 1,985 passed, 4 skipped; ruff, mypy,
  pip-audit, lint, typecheck, images built. New tests: backup health 9, dispatcher alert 7, editorial metrics 2,
  metric labels and MCP 41. promtool 3.5.0: 29 rules SUCCESS. Alertmanager: webhook tests 13 (#655, CI green);
  k8s-deployments pytest 257 passed with helm 3.19.0, `amtool check-config` 0.35.1 SUCCESS on the rendered config,
  `promtool check rules` 49 rules SUCCESS (#132, CI green); jithendar.com `scripts/tests` 150 passed (#116, CI green).
- **CI status:** Passed on #615, #621, #626 and #633 (#621 and #633 were merged by another session shortly before their last check finished; those checks then passed).
- **Deployment status:** #615 deployed with the #618 release (rollout 2026-12-16 about 02:50 UTC; #615's own
  release was cancelled while waiting behind another). #621 and #633: their own release runs were cancelled by newer
  merges, as D-362 intends; #633 went live with the release of #644 (rollout 2026-12-16 04:11 UTC). #655 ships with
  its own or the next website release. jithendar.com #116 was applied by its CI on 2026-12-16 (deploy run for 0fc6df5b
  succeeded); the env is optional and the Secret does not exist yet, so the route answers 404 until the owner sets it.
  k8s-deployments #132 is not live until the owner's `terraform apply`.
- **Production verification:** #615: the backup stuck "running" since 2026-12-15 20:49 UTC was marked failed at
  2026-12-16 02:49:09 UTC with "Interrupted… start a backup again" (`get_backup_status`).
- **Remaining risks:** See the report: all four High fixes merged; Phase 12 (#630) only partly closes its finding; no browser checks; the real archive not yet restored outside production;
  alert email to the owner unconfirmed; no branch protection on master. Alertmanager keeps silences and its notification log
  on an emptyDir (lost on restart; the site drops a repeat within 10 minutes).
- **Owner decisions taken:** Alertmanager over email only (2026-12-16 04:25 UTC). Backup started through the site's
  MCP by another task, not here (04:28 UTC). "Proceed with your recommendations" (05:17 UTC) covers the master
  ruleset: required checks `hygiene`, `pr-changes`, `check`, `test (1/4)` to `test (4/4)`, `seo-agent`; pull requests
  only, no reviewers, no force pushes or deletion. GitHub refused the change from this environment ("Write access to
  this GitHub API path is not permitted"), so it is written out in [master-ruleset.json](master-ruleset.json) for the
  owner to import (Settings → Rules → Rulesets → New ruleset → Import a ruleset). No pull request in the last 21 days
  touched only `sites/`, `.claude/` or `.github/` (paths `ci-moks-cms.yml` skips), so none would have waited on a check
  that never runs.
- **Defaults taken (no change, no spend; owner may revisit):** the ruleset does not require branches to be up to date
  before merging (each thread already merges master in first); Alertmanager sends critical and warning alerts, keeps
  info alerts in Prometheus only, groups by alert name and severity (30 s, 5 min, 12 h repeat); a critical alert hides
  the warning of the same name; one replica, no persistent volume.
- **Owner steps still open (refreshed 2026-12-18):** import the ruleset (still not imported); confirm an alert email
  arrives (the Alertmanager token and chart were done on 2026-12-17); hygiene in the release gate (asked, no answer); run the real-archive restore rehearsal in a disposable namespace
  (docs/BACKUPS.md, "Recovery rehearsal") and record the result in the report.
