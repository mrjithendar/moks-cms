## Admin redesign clean-up: the ⌘K palette lists the menu (Phase 8, 2026-12-15)

- The ⌘K / Ctrl+K palette (`components/seo/SeoShell.tsx`) had its own page list, `SEO_GROUPS` in
  `src/components/seo/sections.ts`, which had fallen behind the menu (it still offered Review queue, Promotion and
  Visitor analytics as pages of their own, and named pages differently from the menu). Removed with `SEO_SECTIONS`
  (exported, read nowhere) and the unused `SeoIcon`.
- The palette now lists the menu this person sees (their role, the modules set up), by the menu's names with the group
  as the hint, then every visible settings section at its one home with its keywords: `src/lib/admin-palette.ts`. The
  admin layout hands the same menu items to the sidebar and, through `components/admin/AdminMenuContext.tsx`, to the
  pages, so the two lists cannot differ. Its six fixed settings shortcuts (some to old `/admin/settings/editorial`
  addresses) are replaced by the settings sections.
- Tests: `tests/admin-palette.test.tsx` (the palette's items equal the menu, no old views, every settings section at
  `settingsHref`, Ctrl+K opens it on a page). `docs/ADMIN_REDESIGN_CLEANUP.md` and `docs/ADMIN_MENU.md` updated; the
  inventory also records what the Calendar workspace (#530) and the calendar connections move (#532) removed.
- No address, setting, database, migration or deployment change. Manual step after merge: none.
