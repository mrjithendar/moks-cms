## D-185 Topic discovery runs once an hour, and a source is due a little early (2026-12-06)

- **Decision.** The built-in schedule `find-content-topics` fires at minute 0 of every hour (`0 * * * *`), not every
  minute. Migration `0082_find_topics_hourly.sql` changes only the seeded row of 0075: cron, default cron, description
  and `armed_at` move only where they still hold the seeded values, so a schedule the owner edited (another cron,
  disabled) keeps its settings. Rollback restores `* * * * *` only where the cron is still `0 * * * *`.
- **Why.** Every run starts a pod (about 16 s) even when the outcome is `nothing_due`, which was the open issue of the
  D-178 fix; the shortest default interval is 60 minutes (news and ideas), so 59 of 60 runs did nothing.
- **A source is due up to five minutes early.** An hourly run starts a few seconds into the hour, and a source asked at
  13:00:03 is 59m57s old at 14:00:00: with a 60-minute interval it would wait until 15:00 and the real cadence would be
  two hours. `sourceDue()` now treats a source as due when it is within `DUE_GRACE_MINUTES` (5) of its next time, never
  more than a tenth of its wait (a 10-minute interval is early by one minute at most, a 1-minute one by six seconds). Default
  intervals, ranking weights and the five-a-run scheduling limit are unchanged.
- **Recovery is slower, not broken.** `validate_calendar_topic_flow` starts only from a successful discovery run with
  `pending_validation > 0` (also a `nothing_due` run: `pendingValidation()` counts new, expired-lease, failed-after-back-off
  and held-for-a-day topics). With hourly discovery a topic whose validation failed (retry 15 min × 2^(attempts − 1)),
  one whose claim lease (30 minutes) expired because a run died, and any topic that arrives while a validation run holds
  claims (reported as 0 pending) waits for the next hour's discovery run instead of the next minute's: up to an hour of
  extra wait. A person's Validate is unaffected. Smallest fix if that matters: a second built-in schedule row for
  `validate_calendar_topic_flow` (for example `30 * * * *`) whose run claims nothing when nothing is claimable; it
  needs the flow in the schedulable lists of the agent's tests. Not built here.
- **Not in this decision.** The discovery review (coverage, dedupe, back-off, cost, observability) is in the pull
  request description; nothing in it is implemented.
