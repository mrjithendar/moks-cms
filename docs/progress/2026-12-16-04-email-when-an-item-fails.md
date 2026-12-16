## An email as soon as a calendar item fails (Phase 02, G-OBS-3, 2026-12-16)

Phase 01 backlog row 5 asked for bounded automatic retries and a notice on final failure (G-RUN-1, G-OBS-3). Retries
spend model budget, and the owner chose on 2026-12-16 to keep them off for now, so this entry covers the notice only.

### Before

When research, drafting, images, validation or publishing (after its last attempt) failed, the item moved to a failed
step and nothing told anyone. The stuck-item alert (D-192) can email about such items, but only after its threshold,
and both its threshold and its email are off by default. Live on 2026-12-16 (`get_settings` stuck_alerts):
`afterHours` null, `email` false.

### After

- `failedAlertTick` (`src/lib/editorial/stuck-alerts.ts`), run by the editorial tick after the stuck-item alert:
  one email listing the items that entered a failed step since the last round, each with its step, its reason and a
  link, to the editorial alert recipients (`sendSeoAlert`, the same as the other editorial alerts).
- New setting `failedEmail` in Stuck items (Editorial → Editorial Settings → Publishing → Editorial Notifications),
  on by default. Stored settings without it read as on; turning it off stops the email.
- One replica per round (`claimRound` on its own row, `editorial_failed_alerts_sent`), each failure once (keyed by
  item, step and time), a 10-minute overlap so a slow commit is not missed, and a failed email tried again next round.
- The first round after deployment only records the time, so failures from before it are not emailed.
- Nothing is retried or started; the item stays where it is for a person.

### Tests

`tests/editorial-publish-readiness.test.ts`: two new tests (emails once without the threshold and not for earlier
failures; a failed email is tried again, one replica per round, off when turned off). 23 passed in that file and 222
in the 14 other editorial files; `tsc` and eslint clean. No migration. Rollback: revert (the `setting` row it writes is
ignored by older code).

### Still open

- G-RUN-1 automatic retries: off, on the owner's call.
- Email delivery is unconfirmed: no site email reached the owner's Gmail in the 60 days before 2026-12-15
  (see the spend alert entry); check Settings → Email & notifications.
