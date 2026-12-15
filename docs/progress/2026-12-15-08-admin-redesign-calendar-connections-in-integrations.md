## Calendar connections move to Integrations (admin redesign clean-up, 2026-12-15)

Credentials live only in Administration → Settings → Integrations (the redesign spec; D-310's known follow-up).
Editorial Settings still drew the connected calendar's form, including a CalDAV app password.

- New section `calendars` (Integrations → Connected calendars, group "Where topics and stories come from"):
  `src/app/admin/settings/sections/calendars.tsx` draws the existing `ConnectedCalendars` there; a directory row
  (`src/lib/integration-catalogue.ts`, id `calendars`) with its state (`src/lib/integration-health.ts`: none connected,
  connected but none in use, in use, last sync failed). Editorial calendar lists it under Connections used here.
- Editorial Settings → General → Connected calendar now shows the calendar in use (`ConnectedCalendarSummary`) and a
  link to Integrations; its form and the OAuth message handling are removed from the page.
- The OAuth callback returns to `/admin/settings/integrations?section=calendars` with `?ok=` / `?error=`;
  `/admin/calendar/connect` redirects there, keeping its query; the calendar page's summary links there.
- Credentials are unchanged: still sealed in `calendar_connection` and never sent to the browser, so every existing
  connection keeps working with no re-entry.
- User guide (Connected calendar entry), `docs/CALENDARS.md`, `docs/ADMIN_MENU.md` updated.
- Tests: `tests/integrations-directory.test.tsx` (the password exception for Editorial Settings is gone; a saved
  connection still opens, Integrations draws it without the password, health never returns it), `tests/settings-area.test.tsx`,
  `tests/editorial-views.test.ts`.
- No database, migration or deployment change. Manual step after merge: if Google or Microsoft calendar sign-in is
  set up, nothing changes (the OAuth redirect URI is the same callback).
