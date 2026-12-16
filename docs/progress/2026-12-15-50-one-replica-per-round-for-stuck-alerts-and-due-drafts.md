## One replica per round for the stuck-item alert and preparation-time drafts (Phase 02, G-RUN-6, 2026-12-15)

Phase 01 backlog row 7 (P1, owned by Phase 02), checked again on master before the change: #574 had made the
publication path safe across replicas, but `stuckAlertTick` and `startDueDrafts` still ran on every web replica's
worker loop with no claim, so two pods could send the same stuck-item email or start writing the same item twice.

- `src/lib/tick-claim.ts` `claimRound(db, key, everySeconds)`: a conditional upsert of a `setting` row; only one
  replica gets a round, and the next round after the interval. It returns the row's stored value. The LiteLLM spend
  check (D-345) now uses it instead of its own copy.
- `src/lib/editorial/stuck-alerts.ts`: the round is claimed on the row that already keeps the alerted keys
  (`editorial_stuck_alerts_sent`, every 25 seconds; the worker loop runs every 30). A failed email is still sent on a
  later round.
- `src/lib/editorial/pipeline.ts` `startDueDrafts`: claims `editorial_due_drafts_round` (25 seconds) before it looks
  for items whose preparation time has come.
- Tests: `tests/tick-claim.test.ts` (three concurrent claims, one wins; the next round after the interval; the stored
  value is returned), `tests/editorial-publish-readiness.test.ts` (a second pod in the same round sends nothing; a failed
  email goes out on a later round), and the existing preparation-lead test now starts its second tick in a new round.
  The 14 files that run these ticks: 255 passed.
- No migration: two `setting` rows. Rollback: revert; the rows are then unused.
