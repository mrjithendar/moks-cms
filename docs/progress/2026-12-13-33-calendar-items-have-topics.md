## Every calendar item has a topic (D-217, KAN-104, 2026-12-13)

- `src/lib/editorial/calendar-topics.ts` `linkCalendarTopics`, called first in `editorialTick` (`pipeline.ts`).
- Tests: `tests/editorial-calendar-topics.test.ts` (linking with stages and counts, publication still sees "not
  validated", Published and Removed follow the item, D-208 leftovers / dropped / already linked left alone, idempotent,
  fingerprint fallback, runs in the tick while paused). The calendar, editorial and topic suites pass (Node 26).
