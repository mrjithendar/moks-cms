# Connected calendar (Google Calendar, Microsoft 365 / Teams, iCal)

Owner request 2026-12-11, decision D-186 (`docs/seo/DECISIONS.md`). The editorial calendar no longer draws its own
month, week and day grid. The admin connects one calendar (Google Calendar, Microsoft 365 / Outlook, which is the
calendar Teams shows, or an iCal calendar over CalDAV) and the dates live there. The items themselves (brief, draft,
pipeline state, history) stay in `seo_editorial_calendar`, because the writing, checking and publishing pipeline runs
on them; `/admin/calendar` keeps the item list, filters, bulk actions and Add an item.

**Status: requires manual configuration** for Google and Microsoft 365 (an OAuth app each, below). CalDAV and .ics
feeds need nothing on the server.

## What the admin sees

- **Editorial calendar** (`/admin/calendar`): a Calendar section that says where the dates live (or that no calendar is
  connected, with a link), the week's counts, then the items as before. The View control and the grid are gone.
- **Administration → Settings → Integrations → Connected calendars** (`/admin/settings/integrations?section=calendars`;
  `/admin/calendar/connect` redirects there). Its sign-ins and app passwords are credentials, so they are kept here
  with the other integrations; Editorial Settings → General shows the calendar in use and links here:
  - **Connect a calendar**: Connect Google Calendar, Connect Microsoft 365 (each says when it is not set up on the
    server), a CalDAV form (server address, user name, app password) and an .ics feed form (read only).
  - **Connected calendars**: each connection with its account and chosen calendar; Pick a calendar / Change calendar,
    Use for the editorial calendar, Stop using, Sync now, last sync result or problem, Disconnect, and the switch
    "Events I add in this calendar become editorial items" (off by default).
  - **Import (switch calendars)**: source (the CMS items, any connected calendar, or an .ics link), destination (a
    connected calendar the CMS can write to), an optional date range (default 30 days back to a year ahead), "Add
    events the CMS did not write as new editorial items", "Then use the destination for the editorial calendar",
    Preview (writes nothing) and Import.

## How sync works (`src/lib/calendars/sync.ts`)

- One connection is active at a time (unique partial index). Others stay connected for imports.
- **Push.** Every item that is not deleted and has a day (its post's scheduled or published time, else its planned
  date, in the site's time zone) is one event: 30 minutes at its time, all day without a time, marked free, with the
  item's id stored on the event (Google: private extended property `moksItemId`; Microsoft: single-value extended
  property `moksItemId`; CalDAV: `X-MOKS-ITEM-ID`, UID `moks-<id>@<host>`). The description says Planned or
  Published and links to the item in the admin. An item that loses its date or is deleted loses its event.
- **When.** Right after a person adds, dates, moves, renames, unschedules or deletes an item on the calendar page
  (best effort; the request does not wait), and every 5 minutes from the worker (`calendarSyncTick` in
  `lib/scheduler.ts`; a conditional update on `last_sync_at` lets one replica claim each round). Dates the automation
  sets, and posts scheduled from the editor, reach the calendar on that round.
- **Pull** (before push). For each linked event, 30 days back to 365 days ahead: if the event's day or time differs from
  what was last written, the item takes the new date (`schedule_origin = 'person'`, so the automation does not re-plan
  it) and an entry is added to its history. If the event was deleted, the item's date is cleared as Unschedule would.
  **Pull never publishes** (AGENTS.md rule 10, D-148, D-181): a post that was scheduled goes back to draft with the
  note "The date was moved … press Schedule to publish it at the new time". If the item also changed in the CMS since
  the last sync, the CMS wins and the event is rewritten. Published items are never changed by pull.
- **New events.** Ignored unless the connection's "become editorial items" switch is on; then each future event the
  CMS did not write becomes an item with that date (fingerprint `calendar:<connection>:<event>`, so once only). Events
  the CMS wrote whose link was lost are linked again, not duplicated.
- **Two replicas.** Before creating an event, the link row is claimed with `pending:<uuid>`; a claim older than ten
  minutes is taken over. So the same item is never created twice in one calendar.

## Import (`src/lib/calendars/import.ts`)

The CMS items stay the record. An event the CMS wrote is written to the destination with the item's current title,
date and time, and linked, so making the destination active afterwards updates those events instead of creating new
ones. Running an import twice changes nothing the second time. A source event whose date differs from the item's is
reported ("the CMS date is used"); Sync now on the old calendar first takes such moves into the CMS. Nothing is deleted
from the source. Each real run is recorded in `calendar_import` (the .ics source is stored by host only).

## Security

- Credentials (OAuth refresh and access tokens, CalDAV app passwords) are sealed with `SETTINGS_ENCRYPTION_KEY`
  (`lib/secrets.ts`) in `calendar_connection.credentials` and never sent to the browser or written to logs or audit
  entries. Backups exclude the three tables (`lib/backup/catalog.ts`); after a restore, connect the calendar again.
- OAuth: authorization code flow on the server; the `state` is HMAC-signed, bound to the admin who started it and
  valid for 10 minutes. Scopes: Google `calendar.calendarlist.readonly` and `calendar.events` (no other Google data);
  Microsoft `Calendars.ReadWrite`, `User.Read` (the account's address) and `offline_access`.
- CalDAV and .ics addresses: https only, no credentials inside the address, private and loopback addresses refused
  (literal and after DNS, the crawler's guard), redirects re-checked hop by hop (at most 3) and the password not sent to
  another host, replies capped at 5 MB. In production the site's NetworkPolicy allows outbound https on port 443 only,
  so a CalDAV server on another port cannot be reached.
- Every route is admin only (`seoRoute`), mutations are same-origin and audit-logged (`seo.calendars.*`).

## Requires manual configuration

The OAuth apps are the owner's to create; the server reads them from the environment (Secret `jithendar-com-env`,
then restart the web pods). Redirect URI for both: `https://jithendar.com/api/admin/calendars/oauth/callback`.

**Google Calendar**
1. Google Cloud console → the project → APIs & Services → Library → enable **Google Calendar API**.
2. OAuth consent screen: add the scopes `.../auth/calendar.calendarlist.readonly` and `.../auth/calendar.events`.
   While the app is in Testing, add the owner's Google account as a test user (refresh tokens of apps in Testing expire
   after 7 days; publish the app, or verify it, for a lasting connection).
3. Credentials → Create OAuth client ID → Web application, with the redirect URI above.
4. Set `GOOGLE_CALENDAR_CLIENT_ID` and `GOOGLE_CALENDAR_CLIENT_SECRET`. (Without them the sign-in client
   `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` is used, if it has this redirect URI too.)

**Microsoft 365 / Outlook / Teams**
1. Microsoft Entra admin center → App registrations → New registration. Supported account types: choose who may
   connect (any work, school or personal account, or only your tenant). Redirect URI: Web, the URI above.
2. API permissions → Microsoft Graph → Delegated: `Calendars.ReadWrite`, `User.Read`, `offline_access`. A work tenant
   may need an admin to grant consent.
3. Certificates & secrets → New client secret (note its expiry date: connecting stops working when it expires).
4. Set `MICROSOFT_CALENDAR_CLIENT_ID`, `MICROSOFT_CALENDAR_CLIENT_SECRET`, and `MICROSOFT_CALENDAR_TENANT` (`common`
   by default; `organizations` or your tenant ID to allow only work accounts).

**iCal (CalDAV)**: nothing on the server. In the account, create an app-specific password (iCloud: appleid.apple.com →
Sign-In and Security → App-Specific Passwords; server `https://caldav.icloud.com`. Fastmail: Settings → Privacy &
Security → App passwords; server `https://caldav.fastmail.com`. Nextcloud: Settings → Security → Devices & sessions;
server `https://<your host>/remote.php/dav`).

## Not verified, and not built

- Not run against real Google, Microsoft or CalDAV accounts in this change; the providers are tested against recorded
  shapes of their replies (`tests/calendars-*.test.ts`). In particular, how Microsoft Graph returns an all-day event
  when asked for UTC (`Prefer: outlook.timezone="UTC"`) is assumed to keep its own date.
- Recurring events: only their first occurrence is read from CalDAV and .ics; the CMS never writes recurring events.
- Teams meetings are not created: the event is a plain calendar entry, shown in Teams' calendar.
- Push from the editor's Schedule button and from the automation waits for the 5-minute round (no hook in `posts.ts`).
- The admin MCP server's calendar tools (`docs/seo/MCP.md`) are unchanged; a tool to connect or sync a calendar is
  possible later, not built here.

## Rollback

Migration `0083_external_calendars.sql` only adds three tables; `src/db/rollback/0083_external_calendars.down.sql`
drops them. The editorial items and their dates are not touched either way, so reverting the code brings the grid
back with every date in place. Events already written stay in the connected calendar.
