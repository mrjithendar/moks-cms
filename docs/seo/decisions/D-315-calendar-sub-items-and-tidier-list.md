## D-315 Calendar sub-items: Planner, Discovery, Review queue, Results and Promotion as pages of their own; list table tidied (owner's request, 2026-12-15)

- **Why.** After D-314 the owner found the one long Calendar page hard to use ("long scrollings irritates") and the
  list untidy, and asked for Calendar submenus and the Calendar view filter gone. This replaces the spec's "one Calendar
  menu item with zero children" rule for the Calendar only. Still no horizontal tabs anywhere, and the planner keeps its
  Week / Month switch (owner, same day).
- **Menu.** Calendar is followed by five sub-entries drawn indented under it (`parent` in `src/lib/admin-menu.ts`,
  `data-nav-sub` in `AdminNav`), always shown: Planner (`/admin/calendar/planner`), Discovery
  (`/admin/calendar/discovery`), Review queue (`/admin/review`, which now carries the review badge), Results
  (`/admin/calendar/results`) and Promotion (`/admin/promotion`). Each sub-page marks itself current; one draft's review
  (`/admin/review/{id}`) marks Review queue. The review queue and Promotion are no longer homed on Calendar.
- **Pages.** Calendar itself is the content list: header actions, the count line, Needs Attention, the list and Add
  Topic. Each sub-page shows only its own part with the same components as before (`DiscoverySection` with Discovery
  activity, `ReviewSection`, `ResultsSection`, `PromotionSection`, `WeeklyPlanner`), now as plain sections instead of
  collapsed ones. The planner no longer folds away; its items open their row on the list; + on a day opens Add Topic on
  the planner page.
- **Old addresses.** A Calendar address with a section's keys (`r*`, `ddays`/`drun`/`activity*`, `v*`, `p*`, links
  from D-313/D-314) redirects to that sub-page with only those keys; `?week`/`?view` alone go to the planner. The
  addresses from before D-313 (`/admin/review?tab…`, `/admin/promotion?tab…`, `/admin/calendar/discovery?days&run`,
  `/admin/calendar/results?metric…`) move to the sub-page's own keys. Links in the app, mail and the user guide point to
  the sub-pages.
- **List.** Type, category and source are one small line under the title; status and workflow stage share a column;
  Score and Scheduled are drawn only when a row on the page has a value; compact rows in a bordered table. Validation,
  source, workflow stage, author, scheduled dates and page size fold under More filters (open when one is set).
- **Width.** The admin content area is `max-w-screen-2xl` instead of `max-w-6xl`, so wide screens are used.
- **No** migration, setting or deployment change.
