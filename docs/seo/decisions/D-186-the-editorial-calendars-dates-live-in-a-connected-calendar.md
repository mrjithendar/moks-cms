## D-186 The editorial calendar's dates live in a connected calendar (Google, Microsoft 365, CalDAV), with an import between calendars (2026-12-11, owner request)

- **Decision.** The month, week and day grid on `/admin/calendar` is removed. An admin connects one calendar on
  Editorial calendar → Connected calendar: Google Calendar (OAuth), Microsoft 365 / Outlook, the calendar Teams shows
  (OAuth, Graph), or any CalDAV server (iCloud, Fastmail, Nextcloud; app password). An .ics link can be added as a
  read-only source for imports. One connection is active at a time. Design and setup: `docs/CALENDARS.md`.
- **The items stay in the CMS.** `seo_editorial_calendar` keeps the brief, draft, pipeline state, history and date,
  because the pipeline, the date-set draft trigger, publish_flow and the MCP calendar tools read it. The connected
  calendar mirrors the dates: each dated item is one event carrying the item's id. Migration 0083 only adds three
  tables; reverting brings the grid back with every date in place.
- **Pull never publishes** (AGENTS.md rule 10, D-148, D-181). An event moved in the calendar moves the item's date
  (`schedule_origin = 'person'`); a scheduled post is held back to draft with a note to press Schedule again. A deleted
  event clears the date as Unschedule does. When both sides changed since the last sync, the CMS wins. New events
  become items only when the connection's switch is on.
- **Switching calendars.** Import takes a source (the CMS items, a connected calendar or an .ics link) and a
  destination (a writable connected calendar), previews by default, is idempotent, deletes nothing, and can make the
  destination active when it finishes. CMS dates are the record; a different date on the source is reported.
- **Why not keep the grid as well.** The owner asked to remove it; two places to move a date would disagree.
- **Not in this decision.** Teams meetings, recurring events, a push hook in the post editor's Schedule (the 5-minute
  worker round covers it), and MCP tools to connect or sync a calendar.
