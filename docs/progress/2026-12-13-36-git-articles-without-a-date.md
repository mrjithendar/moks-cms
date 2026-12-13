## Git articles without a date in Needs attention (D-219, 2026-12-13)

- `src/components/editorial/NeedsAttention.tsx`: `gitUndated` row (info), before "ready for your review".
- `src/app/admin/(growth)/calendar/page.tsx`: undated Git items (`source === "git"`, phase unscheduled), link
  `?phase=unscheduled&source=git#item-<id>`; the row is hidden on that view.
- Tests: `tests/calendar-overview.test.ts`.
