## Calendar overdue flag compares the planned time (KAN-170, 2026-12-16)

What changed: a Calendar item is overdue once its planned slot has passed, not only from the day after. The slot is the
planned date and, when the item has one, its time, both in the editorial time zone. An item with no time is overdue
from the next day, as before; a scheduled or published post never is. Found in the KAN-170 second reconciliation
pass: at 18:25 IST on 2026-12-16, items planned for 09:00, 12:00, 15:00 and 18:00 that day were still waiting for
review and were not flagged.

Files touched:

- `src/lib/seo-intel/calendar.ts`: `istNow()` (date and time in the editorial time zone) and `pastPlannedSlot()`;
  `shape()` uses it for `overdue`.
- `src/lib/user-guide.ts`: the Calendar guide says the slot, not only the date.
- `tests/seo-intel-cms.test.ts`: regression test (the slot boundaries, the time zone, and two stored items).
- `docs/engineering/enterprise-hardening-progress.md`: KAN-170 section.

No migration, no setting, no production change. The plan dashboard, the report and the inventory keep their own
date-based counts (the inventory's `scheduled_overdue` waits two days on purpose).

Commands run and results: see the pull request.

Open issues: none. Manual steps: none.
