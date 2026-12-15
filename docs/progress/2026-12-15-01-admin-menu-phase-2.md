## Admin menu: five groups, no sub-items or second sidebars (D-305, admin redesign phase 2, 2026-12-15)

- Menu: `src/lib/admin-menu.ts` (five groups, flat places, homes), `src/components/admin/AdminNav.tsx` (accordion of
  groups), `src/app/admin/layout.tsx` (fewer links, same permissions), `src/lib/modules.ts` (module-owned groups
  `seo` and `ai`).
- Second sidebars replaced by selects: `src/components/editorial/WorkspaceNav.tsx`,
  `src/components/admin/SettingsSections.tsx`.
- New: `src/components/admin/PagePicker.tsx`, `src/lib/calendar-views.ts`,
  `src/components/editorial/CalendarViewPicker.tsx` (drawn by `src/components/seo/SeoShell.tsx`); the Settings area
  select in `src/components/editorial/SettingsAreaFrame.tsx`.
- Docs: `docs/ADMIN_MENU.md`, user guide (`src/lib/user-guide.ts`: tour and menu FAQs), D-305.
- Tests updated as listed in D-305; new `tests/calendar-views.test.tsx`.
- Checks: lint, typecheck, tests and build run in CI on the pull request (not run locally: installing the project's
  packages was left to the owner's yes).
- No address changed, so no redirect yet; legacy Calendar redirects come with the Calendar workspace (phases 3–4).
- No database, migration or deployment change. Manual step after merge: none.
