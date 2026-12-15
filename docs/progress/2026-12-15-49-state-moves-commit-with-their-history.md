## State moves commit with their history; a closed item never keeps a schedule (Phase 02, G-RUN-4, 2026-12-15)

Phase 01 backlog row 6 (P1, owned by Phase 02), checked again on master `9eeb7f5` before the change: it still existed.

- `src/lib/editorial/pipeline.ts` `moveTo`: the compare-and-set move and its `seo_calendar_events` row are one statement
  (`with moved as (update … returning id) insert … select … from moved`), so they commit together. Before, a failed
  history insert left the item moved with no history row.
- `src/lib/editorial/lifecycle.ts` `writeChanges`: the same for each of the five lifecycle fields and its
  `seo_lifecycle_events` row.
- `scheduleAutomatically`: the planned time is written only while the item is open, and when the item is cancelled,
  dropped or published between the eligibility check and the move to `scheduled`, the post the tick just scheduled is
  put back to a draft (only while it is still scheduled at the time the tick gave it) and audited as
  `seo.calendar.auto_schedule_undone`. Before, the post stayed scheduled under a closed item.
- Tests: `tests/editorial-automation.test.ts`, three new tests that fail on the old code (a refused history row, a
  refused lifecycle event, a cancel landing while the post is scheduled). The 26 test files that touch moves and
  lifecycles: 367 passed.
- No migration, no new table, API or flow. Rollback: revert.
