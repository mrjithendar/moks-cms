## Editorial sub-items: Bulk SEO, Media's pages, Editorial settings on four pages (D-319, 2026-12-15)

The Editorial group's part of the owner's request for sub-items in every menu group (D-315's style). See
`docs/seo/decisions/D-319-editorial-sub-items.md` and `docs/ADMIN_MENU.md` → "Editorial sub-items (D-319)".

**What changed**
- Menu (`src/lib/admin-menu.ts`, `src/app/admin/layout.tsx`): Posts → Bulk SEO; Media → Alt text review, Generate,
  Generation history; Editorial settings → Discovery, Writing, Publishing, Content sources, Topic categories, Writing &
  image profiles (the last three only while the SEO agent is set up). Content sources is no longer top-level; the
  `MENU_HOMES` lines of Topic categories and Writing & image profiles are gone.
- Media → Generate: the Create / History tabs are gone; Generation history is its own page
  (`src/app/admin/media/generate/history/`), `?tab=` addresses redirect (`src/lib/media-gen/legacy-generate-addresses.ts`).
  `Workspace.tsx` left `BEFORE_THE_REDESIGN` in `tests/admin-no-new-tabs.test.ts`.
- Editorial settings: `src/lib/editorial-settings-layout.ts` (sections and which page draws them, dependency-free so
  `settings-areas.ts` can use it), `EditorialSettingsView.tsx` shared by `/admin/calendar/settings` and its new
  `discovery`, `writing` and `publishing` pages; cross-page redirects for every old address; the search lists the
  other pages' matching sections as links (`EditorialSettingsSections.tsx`); `settingsHref` / `movedTo` /
  `calendarSettingsTarget` name the sub-page; `calendarSettingsHref` uses `settingsHref`; `editorialSettingsHref` names
  the page. Record pages' breadcrumbs: Editorial → Editorial Settings → the page.
- Texts naming a section's place now include its page (86 strings in 58 files, e.g. "Editorial → Editorial Settings →
  Writing → Images → AI alt text"); the user guide describes the four pages, Bulk SEO, Alt text review and Generation
  history (new FAQ).
- Tests: `tests/admin-submenus-editorial.test.tsx` (new); `tests/admin-nav.test.tsx` (shared sub-entry test pasted,
  Editorial order, authors' pages, sub-entry links), `tests/settings-area.test.tsx`, `tests/editorial-settings-page.test.ts`,
  `tests/editorial-views.test.ts`, `tests/integrations-directory.test.tsx`, `tests/crew-jobs-admin.test.ts` (record pages are
  Editorial settings' sub-entries) and `tests/runtime-settings-pages.test.tsx` (Members-only articles saves back to the
  Publishing page) updated; `tests/admin-no-new-tabs.test.ts` no longer lists `Workspace.tsx`.

**Commands run** — `npx eslint` on the 85 changed ts/tsx files: 0 errors, 5 warnings (all in `src/lib/reports/service.ts`
lines 370 and 445, unchanged from master); `npm run typecheck`: passes; full `npx vitest run`: 4 tests timed out at 30 s
under load (seo-v4-agent, editor-workflow, editorial-research, crewai-custom), all 66 tests of those files pass run alone;
the two failures this change caused (crew-jobs-admin, runtime-settings-pages) are fixed and pass.

**Open issues / manual steps** — none; no migration or configuration.
