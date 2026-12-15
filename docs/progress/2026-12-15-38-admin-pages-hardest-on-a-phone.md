## Admin pages that were hardest on a phone: posts, Bulk SEO, runs, reports, users, audit (D-335, 2026-12-15)

UI plan phase 3, on top of phase 1b (D-332, PR #569). New: `src/components/admin/PhoneSort.tsx`,
`src/app/admin/users/AddUserPanels.tsx`, `tests/phone-worst-pages.test.tsx`. Changed: `globals.css` (`data-phone-hide`,
`data-phone-lead`, `data-stack="grid"`, `data-phone-wide`, `--admin-menu-bar`), `Table` in `components/admin/ui.tsx`
(`stack="grid"`), posts list and BulkPosts, Bulk SEO, PostEditor, PageEditor, EditorChrome (`useBarHeight`,
`useWideEditor`, phone-width preview), BlockEditor (sticky toolbar on phones), the post edit page (notes passed to the
editor), Pages list row actions, DiscoverySection, ResultsSection, Page insights, Data sync, Reports, Users, Audit log,
System load, Practice roles and topics, AppearanceEditor, SettingsSections (sticky header under the phone Menu bar),
user guide (Reports, Users, Audit log, Appearance, post editor, filters).

Checks: `npm run docs:check`, `npm run typecheck`, eslint on the changed files, vitest on the related tests (35 files,
539 tests, all passing). No migration, no setting.
