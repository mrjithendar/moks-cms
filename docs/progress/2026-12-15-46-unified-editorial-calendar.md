## One Editorial Calendar entry; Plan, Discovery, Review, Results and Promotion become Calendar panels (Phase 03, D-342, 2026-12-15)

- Menu: Editorial is nine direct entries (Calendar, Posts, Pages, Media, Categories, Tags, Comments, Content sources,
  Editorial settings) with no sub-entries; Messages and Bookings moved to Administration; Posts', Pages', Media's and
  Comments' views are a Show picker on the page.
- Calendar page: header, informational summary (New, Valid, In Progress, Awaiting Review, Scheduled, Published,
  Failed), Needs Attention when actionable, planner, the unified list with the spec's columns (Validation and Priority
  added), and panels for Review queue, Discovery activity, Performance summary and Promotion that open in place; the
  address keeps which are open.
- Old sub-page and settings addresses redirect with their query (`src/lib/editorial/legacy-calendar-addresses.ts`,
  `legacyEditorialSettingsAddress`).
- Editorial settings: one page, thirteen sections, one search box.
- Docs: `docs/seo/decisions/D-342-unified-editorial-calendar.md`, `docs/ADMIN_MENU.md`, the user guide.
- Tests: new `tests/calendar-panels.test.ts`; menu, Calendar, settings, legacy address and view tests updated.
