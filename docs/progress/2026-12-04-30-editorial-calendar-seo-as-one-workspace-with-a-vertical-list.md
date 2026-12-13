## Editorial calendar → SEO as one workspace with a vertical list (D-168, 2026-12-04)

- **Why.** The owner's brief: no nested horizontal tabs on Keywords, Recommendations and the other SEO pages under the
  Editorial calendar; a vertical secondary navigation instead, filters as a filter bar.
- **What changed.**
  - New `src/lib/seo-workspace.ts` (the list: 8 keyword views + Tracked keywords; Recommendations, Content audit,
    Internal linking, Content analytics), `src/components/editorial/SeoWorkspace.tsx`,
    `src/components/editorial/WorkspaceNav.tsx` (D-166's navigation made generic; `ContentSettingsNav.tsx` now wraps
    it) and `src/components/seo/FilterBar.tsx`.
  - Keywords, Tracked keywords, Recommendations, Content audit, Internal linking and Content analytics pages drawn in
    the workspace; Keywords' view row and `CalendarViews`' SEO row removed; Recommendations' status/category and
    Content audit's Articles/News as filter chips.
  - `KeywordTable`: the Query column keeps a readable width beside the list (found in the browser check).
  - User guide (calendar, keywords, recommendations, content audit), `docs/ADMIN_MENU.md`, D-168.
- **Tests.** New `tests/seo-workspace.test.ts`; `tests/editorial-views.test.ts` (no tab rows on any SEO page, the list
  in order with the current entry, view links keep filters, every Keywords filter and button, the phone select,
  Recommendations' and Content audit's filter bars, the other pages in the workspace).
- **Commands.** `npx tsc --noEmit`: pass. `npm run lint`: 0 errors (6 warnings in `src/lib/reports/`, unchanged code).
  vitest (SITE_CONFIG_DIR=tests/fixtures/site): 2123 passed, 1 failed = `tests/site-files.test.ts` (needs
  SITE_CONFIG_DIR unset; passes alone). `next build`: pass.
- **Checked in Chrome** (production build, `next start`, seeded PGlite, Playwright): Keywords opens on All queries
  with no tab rows; a Contains filter survives switching to Rising, client-side; the view heads the page; Recommendations'
  Status and Category chips combine and are marked, Generate now kept; Content audit's News chip; Content settings
  still lists its groups and sections; 7 SEO pages × 1440, 1280, 1024, 820 and 390 px without horizontal scroll (list
  from 1024, select below); the phone select opens an entry; no console errors. The seeded pages are too short to
  scroll, so stickiness was checked in D-166 on the same component.
