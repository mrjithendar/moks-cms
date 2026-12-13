## Editorial calendar → Settings as one workspace with a vertical list of groups (D-166, 2026-12-04)

- **Why.** The owner's brief: replace the nested rows of tabs on `/admin/calendar/settings` with a vertical secondary
  navigation, keeping every setting and behaviour.
- **What changed.**
  - New `src/lib/content-settings.ts` (the groups: six editorial headings, Content & publishing, Content sources,
    Content topics, Profiles & playground), `src/components/editorial/ContentSettingsNav.tsx` (sticky list from `lg`,
    select below, unsaved-changes guard, scroll to `?section=`), `ContentSettingsWorkspace.tsx` (header, calendar tabs,
    navigation, group heading).
  - `calendar/settings/page.tsx`: one group at a time, all its sections stacked, `?group=` / `?tab=` / `?section=`;
    flash shown in the saved section. `CalendarViews`: no Settings row. `settingsCategoryHref("content")` →
    `?group=content`.
  - Content sources / topics / profiles pages drawn in the workspace (same addresses). `ProfileStudio` takes a `kind`:
    writing then image profiles, no tabs; heading ids from `useId`.
  - Removed `components/news/ContentNav.tsx` (a Newsroom-era tab strip above every /admin/content/* page, found in the
    browser check); Content flows is a button on Content sources. `SettingsForm` with `only`: `pb-2` instead of
    `pb-24` (gap between stacked sections).
  - `SectionImpl.ownHeading` for the 12 sections whose render draws its own heading. Icons search, send, megaphone,
    history, rss, tag, profile in `menu-icons.tsx`.
  - User guide (calendar, tour, FAQ, content flows), `docs/ADMIN_MENU.md` (inventory table: every old tab → its group),
    `docs/SETTINGS.md`, D-166.
- **Tests.** New `tests/content-settings.test.ts`; `editorial-views` (workspace, no tab rows, groups in order, select,
  `?tab=`, `?section=` flash, headings once, no duplicate ids, the three pages, profiles without tabs); `settings-area`
  (every content section through the page: one heading, its anchor, no duplicate ids, `?group=sources` redirect);
  `editorial-settings`.
- **Commands.** `npx tsc --noEmit`: pass. `npm run lint`: 0 errors (6 warnings in `src/lib/reports/`, unchanged code).
  vitest (SITE_CONFIG_DIR=tests/fixtures/site, content/ copied): 2121 passed, 1 failed = `tests/site-files.test.ts`,
  which needs SITE_CONFIG_DIR unset and passes alone without it (5/5). `next build`: pass.
- **Checked in Chrome** (production build, `next start`, seeded PGlite, Playwright): hydration; `?section=` scrolls to
  the section with the message in it; group links navigate without a full load, highlight, back / forward / refresh
  keep the group; section links land under the sticky header; the list stays in view; unsaved changes ask before
  leaving; the three pages in the workspace, no old tab strip; profiles without tabs; the phone select; 7 pages × 1440,
  1280, 1024, 820 and 390 px without horizontal scroll (list from 1024, select below). Found and fixed on the way:
  ContentNav, the SettingsForm gap, and a doubled anchor offset (the admin-wide `scroll-margin-top` meant for the
  Settings area's sticky section header; the sections set 1 rem inline). `next dev` reload-looped on every admin page
  in that worktree (HMR "rebuilding" on each load), so the checks ran on the production build.
