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
