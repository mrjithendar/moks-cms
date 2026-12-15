## D-342 One Editorial Calendar entry; its sub-pages become panels of the Calendar (Phase 03, 2026-12-15)

**Asked.** The owner's spec "Phase 03 — Unified Editorial Calendar": Editorial is Calendar, Posts, Pages, Media,
Categories, Tags, Comments, Content Sources and Editorial Settings; Calendar is exactly one direct entry at
`/admin/calendar` with no child entries (Plan, Topics, Discovery, Pipeline, Review, Results, Promotion and Calendar
Settings are removed and their functionality merged in), with no tabs or secondary navigation in their place; Editorial
Settings is one full-width page with searchable, expandable sections; legacy addresses redirect with their query and
selected records. A later message repeated it: "Calendar must have exactly ONE sidebar entry … No tabs. No secondary
sidebar. No nested Calendar navigation."

**Done.**

- **Menu.** Editorial is nine direct entries with no sub-entries (`src/lib/admin-menu.ts`). Messages and Bookings,
  which were in Editorial, moved to Administration with their filters. Posts', Pages', Media's and Comments' views,
  which were sub-entries since D-322, are chosen with a Show picker on the page (`components/admin/PagePicker.tsx`,
  `src/lib/admin-views.ts`); their addresses did not change. Other groups keep their sub-entries (out of scope).
- **The Calendar page** (`app/admin/(growth)/calendar/page.tsx`), top to bottom: header (Editorial Calendar, Add
  Topic, Run Automation, Editorial Settings); a compact summary of seven counts (New, Valid, In Progress, Awaiting
  Review, Scheduled, Published, Failed; `SUMMARY_LABEL`), informational only, no longer links; Needs Attention, only
  when something is actionable; the Calendar planner; the unified list (one row per topic, columns Title, Type,
  Category, Source, Validation, Workflow stage, Priority, Scheduled date, Actions, with the filters, search, bulk
  actions, sorting and server-side pagination it already had); and panels for the Review queue, Discovery activity,
  the Performance summary (Results) and Promotion.
- **Panels, not tabs.** Each panel is a section of the page with a heading button that opens or closes it in place
  (`components/editorial/workspace/CalendarPanel.tsx`). Which are open is the `panels` query; a panel's own query keys
  (a selected run, a review filter, a Promotion view…) open it, so no old link hides its filter
  (`openPanelsOf`, `withPanels`, `panelToggleHref`, `calendarSectionHref` in
  `src/lib/editorial/calendar-address-keys.ts`). The planner alone is open by default and then `panels` is left out.
  The sections themselves are the existing ones (ReviewSection, DiscoveryActivity, ResultsSection, PromotionSection),
  reused, with their forms and links pointing at the Calendar.
- **Row details** (`RecordDetails.tsx`) group the existing parts under the spec's names: Discovery evidence,
  validation and ranking; Research; Brief and SEO; Drafts and images; Fact-check; Quality checks and approval; Lab
  verification; Publishing and performance; Execution history. Priority is a band of the existing ranking score
  (`priorityOf`: 0.7 and up High, 0.4 and up Medium, else Low; none without a score).
- **Legacy addresses.** `/admin/calendar/planner`, `/admin/calendar/discovery`, `/admin/calendar/results`,
  `/admin/review` and `/admin/promotion` redirect to the Calendar with the whole query and the panel open
  (`src/lib/editorial/legacy-calendar-addresses.ts`); the older Topics and Pipeline addresses already went there. `/admin/review/<id>`
  (one draft) is unchanged.
- **Editorial settings** is one page (`main`) of thirteen expandable sections and one search box
  (`src/lib/editorial-settings-layout.ts`); `/admin/calendar/settings/discovery`, `/writing` and `/publishing`
  redirect to it at their section (`legacyEditorialSettingsAddress`). The Library's record pages stay linked from
  their sections.

**Not changed.** No migration, no new table, API or flow; permissions, approvals and audit go through the same
actions as before. The finder flow stays off (owner, 2026-12-15).

**Tests.** `tests/calendar-panels.test.ts` (new: open set, default omission, toggles, section and legacy addresses,
summary labels, priority bands), `tests/admin-submenus-editorial.test.tsx`, `tests/calendar-overview.test.ts`,
`tests/editorial-views.test.ts`, `tests/editorial-legacy-calendar-addresses.test.ts`,
`tests/promotion-planner-views.test.ts`, `tests/settings-area.test.tsx`, `tests/editorial-settings-page.test.ts`,
`tests/discovery-period-scope.test.ts` and others updated to the new structure.
