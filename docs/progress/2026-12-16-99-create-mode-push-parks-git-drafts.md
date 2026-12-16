## A create-mode push parks Git drafts with no calendar item (D-369, 2026-12-16)

- Production check after D-366 (#639, #643) went live: Source = GitHub shows 5 active items. Migration 0108 parked the
  3 drafts in the content ledger; 32 drafts pushed through the API have files in jithendar.com's `content/` but no
  ledger row, so they are still outside the calendar.
- `pushPostFile` in create mode now parks such a draft (no AI spend, post unchanged). After release, one manual run of
  the site's content workflow in create mode backfills them.
- Tests: `tests/editorial-git-parked.test.ts` (parks once, post unchanged, nothing started; crew drafts and published
  posts left alone).
