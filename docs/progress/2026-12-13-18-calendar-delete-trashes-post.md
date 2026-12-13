## Deleting a calendar item trashes its post and closes its drafts (D-204, KAN-56, 2026-12-13)

- `src/lib/editorial/calendar-delete.ts`: `deleteCalendarItem` drops the item, rejects its open drafts and trashes
  its post unless the post is or was live (`wasLive`). The calendar DELETE route
  (`src/app/api/admin/seo/calendar/[id]/route.ts`) calls it after `holdScheduledPost`, and returns and audits what it
  removed.
- Confirm texts in `CalendarActions.tsx`, `CalendarItemCard.tsx` and `CalendarBulkBar.tsx`; user guide (Editorial
  calendar).
- Tests: `tests/seo-intel-cms.test.ts` (scheduled draft trashed and restorable, running draft refused on save,
  published post kept, publishing draft untouched, guard on the module).
- Manual steps: none.
