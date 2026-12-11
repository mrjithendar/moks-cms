## Connected calendar replaces the calendar grid (2026-12-11, owner request)

The owner asked to remove the editorial calendar's own grid and use Google Calendar, iCal or Teams instead, chosen by
an admin, with an import (source and destination) for switching later. D-186, `docs/CALENDARS.md`.

- `src/lib/calendars/`: providers for Google Calendar, Microsoft Graph, CalDAV and read-only .ics feeds; OAuth with a
  signed, user-bound state; sealed credentials; two-way sync (`sync.ts`, push on calendar-page changes and every 5
  minutes from the worker, pull never publishes); import with preview (`import.ts`).
- Admin: Editorial calendar → Connected calendar (`/admin/calendar/connect`); the calendar page shows where dates live
  instead of the grid (`CalendarGridControls` removed). API under `/api/admin/calendars`.
- Migration `0083_external_calendars.sql` (+ rollback): three new tables, nothing existing changed. Backups exclude
  them. `.env.example`: `GOOGLE_CALENDAR_*`, `MICROSOFT_CALENDAR_*`.
- **Requires manual configuration**: a Google OAuth client and a Microsoft Entra app (steps in `docs/CALENDARS.md`).
- Tests: `tests/calendars-*.test.ts` (new); `tests/editorial-views.test.ts` grid checks replaced. **Nothing was run in
  the session** (dependencies not installed here); CI on the pull request is the first run. Not tried against real
  Google, Microsoft or CalDAV accounts.
