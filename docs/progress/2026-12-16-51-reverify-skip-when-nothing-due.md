## Phase 10: Re-verify starts no pod when nothing is due (G-PERF-3, 2026-12-16)

- **Problem.** The hourly `reverify_published_flow` schedule started a run pod every hour, and in production every one
  of those runs ended `nothing_due` (Phase 01 gap G-PERF-3, row 22).
- **Root cause.** The dispatcher had no way to ask whether a post was due before starting the flow; the claim on
  `/editorial/reverify/next` only happens inside the run.
- **What changed.** `/editorial/reverify/next` takes `peek: true`: it reports whether a post is due without claiming
  one or releasing stale claims (a claim held by a run that is no longer active counts as free). The seo-agent
  dispatcher asks it first for that one flow; when nothing is due and nobody pressed Re-verify, the slot is recorded
  `skipped` with the reason and no pod starts. A peek that fails, or an older web app that answers without `due`,
  starts the flow exactly as before. Flows → Schedules shows "skipped, nothing to do".
- **Migration.** `0102_schedule_skipped.sql` adds `skipped` to `seo_flow_schedules.last_status`'s check. Rollback:
  `src/db/rollback/0102_schedule_skipped.down.sql` (turns `skipped` rows back to NULL and restores the old check), after
  deploying code from before it. Until the migration runs, recording `skipped` fails, is logged, and the slot reads
  `starting` until the next hour; nothing starts either way.
- **Files.** `src/lib/editorial/reverify.ts`, `seo-agent/app/{schedules,main}.py`, `src/components/crewai/FlowSchedules.tsx`,
  `src/lib/user-guide.ts`, `seo-agent/tests/test_console.py`, `tests/editorial-reverify.test.ts`,
  `src/db/migrations/0102_schedule_skipped.sql`, `src/db/rollback/0102_schedule_skipped.down.sql`,
  `docs/engineering/implementation-progress.md`.
- **Not changed.** The weekly spread, the claim logic, manual Re-verify, and every other schedule.
