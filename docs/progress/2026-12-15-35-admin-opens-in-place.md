## Admin: settings and run options open in place, last tabs gone, folding filters, sticky save bar (D-332, 2026-12-15)

UI plan phase 1b, on top of phase 1a (D-331, PR #566). New: `src/components/admin/InlinePanel.tsx`,
`FilterFold.tsx`, `RowActions.tsx`, `SaveBar.tsx`, `tests/admin-in-place.test.tsx`. Changed: `AdminHeader` and new
`Breadcrumbs` in `src/components/admin/ui.tsx`; post and page editors (no overlay, grouped settings); RunFlowButton,
RunActions, ScheduleControls, FlowSchedules, SourcesManager, Popover (open in place); JobEditor, LogViewer,
BlockEditor, Appearance menus, SettingsForm (no tabs); posts, media, audit log and KeywordFilters (FilterFold);
BulkPosts (RowActions); RuntimeSettings and the editorial cards (SaveBar); AppearanceEditor (draft bar); headers of
the CrewAI console, Flows, Backlinks, Internal links and Reports; user guide.

Checks: `npm run docs:check`, `npm run typecheck`, eslint on the changed files, vitest on the related tests. Open:
`tests/admin-nav.test.tsx` has two failures that come from phase 1a's menu label ("Menu · current page"), not from
this change. No migration, no setting.
