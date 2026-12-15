## Admin redesign clean-up: the site's one time zone in schedules and content flows (Phase 8, 2026-12-15)

- The Phase 1 plan asks for one site time zone, read everywhere else. The site's is changed in Appearance → General →
  Dates (Settings → General and Editorial settings already show it read only), but the schedule dialog (AI & automation
  → Flows → Schedules) and the content flow editor each had a free time zone field, defaulting to Etc/UTC and
  Asia/Kolkata.
- Both forms now show the site's time zone read only with a link to Appearance (`SiteTimeZone`); new schedules and
  content flows start in it. A schedule or flow saved earlier in another zone keeps that zone, so none of its runs
  moves, and shows a "Use the site's time zone" button. The user guide says so.
- The API, the MCP tools and configuration bundles still accept a time zone, unchanged. No migration, no stored value
  changed. Tests: `tests/site-time-zone-home.test.tsx`. Manual step after merge: none.
