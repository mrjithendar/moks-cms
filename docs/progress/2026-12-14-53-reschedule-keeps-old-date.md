## A reschedule that cannot move the post keeps the old date (D-282, KAN-104, 2026-12-14)

- `src/lib/seo-intel/calendar-schedule.ts` `scheduleItem`: for a post that is already scheduled, a fact-check error,
  a `PostError` or any other error puts the item's old date, time and schedule origin back, and the note says the
  post stays scheduled for its old time. A queued reschedule (D-192) takes the post back to draft so it is not
  published at the old time.
- Live DB on 2026-12-14: no scheduled post whose time differs from its item's date, so no data fix is needed.
- Test: `tests/editorial-publish-readiness.test.ts` (one new).
