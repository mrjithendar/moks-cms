## Editorial menu with an expandable Settings item, Settings in ten areas (D-211, KAN-60, KAN-62, 2026-12-13)

KAN-60 (subtasks KAN-65 nav third level, KAN-66 menu restructure, KAN-67 wording and docs) and KAN-62 (subtasks
KAN-72–77), in one pull request.

- `src/lib/admin-menu.ts`: part "Editorial"; Calendar entry flat (Calendar, Topics, Pipeline, Results, Review queue,
  Promotion, Settings); `MENU_CHILDREN` (Settings → ten areas); `menuQuery`; `currentOf` and `filterMenu` see
  children; `NavPrefs.group` and `open` in the cookie.
- `src/components/admin/AdminNav.tsx`: expandable item with children, arrow-key navigation, open state in the
  cookie (localStorage carried over once).
- `src/lib/content-settings.ts`: the ten areas, aliases for the old group names, `areaOfQuery`, `LIBRARY_PAGES`,
  audit targets per area.
- `src/app/admin/(growth)/calendar/settings/page.tsx`: one area per page in panels; Calendar & connections with the
  connected calendar and time zone; Library cards; old group/tab names redirect.
- New `components/editorial/SettingsPanels.tsx`, `SettingsAreaFrame.tsx`, `lib/editorial/settings-summaries.ts`;
  `UnsavedChangesScope` in `components/admin/SettingsSections.tsx`. Removed `ContentSettingsWorkspace.tsx`,
  `ContentSettingsNav.tsx`.
- `/admin/calendar/connect` redirects to `?group=calendar`; the OAuth callback returns there.
- Wording "Editorial calendar → …" → "Editorial → …" across src, seo-agent/app and docs.
- Docs: `docs/seo/decisions/D-211-editorial-menu-settings-areas.md`, docs/ADMIN_MENU.md (areas table),
  docs/SETTINGS.md.
- Tests: `tests/admin-nav.test.tsx` (children, cookie group/open, branch opens itself, arrow keys, search finds areas,
  storage carried over), `tests/content-settings.test.ts` (ten areas, every section once, aliases, Library pages),
  `tests/settings-area.test.tsx` (every section in an open panel once, collapsed panels, redirects, connect),
  `tests/editorial-views.test.ts`.
- Run locally (rebased on #397): full vitest at 2 workers 2610 passed, 1 failed (`site-files`, which needs
  SITE_CONFIG_DIR unset: 5/5 pass that way); `tsc` and `eslint` clean; `npm run docs:check` OK. Layout:
  production build + PGlite seed with the SEO agent set up (fake services), the ten areas, `?section=comments` and
  the three Library pages at 1440/1280/1024/768/390/320, plus the menu with Settings expanded at 1440 and in the
  390 drawer: no sideways scroll, nothing past the right edge (89/89). The old connect address, `?group=sources` and
  `/admin/settings/content` land on their new areas.
- No migration, no setting change, no crewconfig change.
