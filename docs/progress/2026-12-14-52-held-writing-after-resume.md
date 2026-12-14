## Held writing starts after Resume, with or without a date (D-281, KAN-104, 2026-12-14)

- `src/lib/editorial/pipeline.ts` `startDueDrafts`: an item with `brief.writingDeferred` is written whether or not it
  has a date; the preparation lead still applies only to dated items.
- `src/lib/editorial/calendar-leftovers.ts` (D-208) and `calendar-topics.ts` (D-217): a held item is not returned to
  Topics; it gets a linked topic.
- Live DB on 2026-12-14: no item is held right now, so no data fix is needed.
- Test: `tests/editorial-calendar-leftovers.test.ts` (one new).
