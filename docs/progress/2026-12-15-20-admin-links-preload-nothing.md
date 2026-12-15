## Admin links preload nothing, Discovery lists the newest 24 runs (fix, 2026-12-15)

**Before:** admin pages still felt slow after #545. Every admin page preloaded each visible link: about 16 sidebar
entries on every page, and 168 run links on Discovery's funnel table. next/link renders each preload of a dynamic page on
the server down to its loading screen, so every one ran the admin layout (session, menu badges, module states) against a
database pool of five connections, in front of the page the editor clicked. Discovery also drew every run of the period
with its full details (about 320 KB of page for 7 days), and sent all of it again on each period click.

**After:** admin links go through `src/components/admin/AdminLink.tsx`, which turns preloading off unless a caller asks
for it. Discovery's activity list and run table show the newest 24 runs, with a "Show all N runs" link (`activityAll=1`,
`dall=1`).

**How:** the 153 admin files that imported `next/link` import the admin link instead; tests/admin-speed.test.ts checks no
admin file imports next/link directly and that both Discovery lists are capped.
