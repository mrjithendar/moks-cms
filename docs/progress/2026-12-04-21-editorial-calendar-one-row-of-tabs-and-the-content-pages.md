## Editorial calendar: one row of tabs, and the content pages under its Settings tab (D-159, 2026-12-04)

- **Why.** The owner asked for the calendar's tabs as "scheduled unscheduled published all pipeline topics results",
  then a Settings tab after Results with the content pages below it, deleted from AI & SEO. The page had two rows:
  Calendar · Pipeline · Topics · Results (pills, D-155/D-156), then All · Unscheduled · Scheduled · Published.
- **Tabs.** One row: Scheduled, Unscheduled, Published and All filter the calendar's list (with their counts and the
  current filters), a divider, then Pipeline, Topics, Results and Settings. The row never wraps: where it is too wide
  (a phone, or beside the sidebar at 768 px) it scrolls sideways and brings the current tab into view. The calendar
  opens on **Scheduled** (no `?phase=`); All is `?phase=all`, and the filter form keeps it. The Unscheduled tab has no
  month or week grid (its items have no date). Links to an item (`#item-<id>` from Pipeline, Topics, the topic ranking
  card, and the "SEO agent is writing" banner when the item is on another tab) open it under All. Links that already
  chose a phase ("Show them", "drafts ready to schedule") go to `?phase=all`; System status's `?due=past` lands on
  Scheduled, where past-due items are (they have a date). Each phase tab says what an empty list means.
- **Settings.** A second row: Content settings, Content sources, Content topics, Profiles & playground, Content
  analytics, Keywords, Recommendations, Content audit, Internal linking. Content settings (`/admin/calendar/settings`,
  was a redirect) is tabbed all the way down ("inside settings everything should be tabbed"): a tab per group of
  Settings → Editorial calendar plus Content & publishing, then a tab per section with its form (Settings' own section
  renders, so a setting still has one implementation, D-106). `?section=<id>` opens that section's tab; a section of
  another category redirects to Settings. The calendar's settings links (header button, policy banner, Topics,
  Results) open these tabs. Shared `TabRow` (`src/components/editorial/TabRow.tsx`): one row, scrolls sideways where
  it does not fit, current tab scrolled into view. The eight pages draw both rows under their own
  header. They are no longer in the menu: removed from `app/admin/layout.tsx` and `lib/admin-menu.ts`, and
  `MENU_HOMES` marks Editorial calendar as current on them. "Topics" is labelled Content topics in the row so it is
  not confused with the Topics tab (topic discovery).
- **Phone width (found while checking, older than this change).** At 320–390 px the page scrolled sideways: the
  Category filter's select took the width of its longest category name, and a collapsed item's buttons (Generate,
  Open draft, Delete) kept one line. The select is capped at the column width and the buttons wrap.
- **Docs.** DECISIONS D-159; user guide (Editorial calendar, the menu overview, content flows, Newsroom FAQ);
  `docs/news/SOURCES.md`, `docs/news/ML.md` (where the pages are).
- **Files.** `src/components/editorial/{CalendarViews,TabRow}.tsx`,
  `src/app/admin/(growth)/calendar/{page,pipeline/page,topics/page,results/page,settings/page}.tsx`,
  `src/app/admin/(growth)/{content/sources,content/topics,content/profiles,content/analytics,keywords,recommendations,content-audit,links}/page.tsx`,
  `src/app/admin/layout.tsx`, `src/lib/admin-menu.ts`, `src/components/editorial/TopicRankingCard.tsx`,
  `src/components/seo/{CalendarWritingPoller,CalendarItemCard}.tsx`, `src/lib/user-guide.ts`,
  `tests/{editorial-views,crew-jobs-admin}.test.ts`, `tests/admin-nav.test.tsx` (its AI & SEO sample page is now
  Backlinks).
- **Checks.** `tsc --noEmit` clean; eslint clean on the changed files; full vitest suite passes except
  `site-files.test.ts`, which fails locally whenever `SITE_CONFIG_DIR` is set (CI unsets it). Local `next dev` (PGlite,
  `SEO_AGENT_URL` set so the agent's pages render) + Playwright: every tab, the eight pages and every settings group
  and section at 1440/768/390/320 px: right tab current and in view, no page overflow, no page errors.
- **Known.** At 1440 px the second row is ~40 px wider than the column and scrolls (fits from ~1480 px).
- **Manual steps.** None.
