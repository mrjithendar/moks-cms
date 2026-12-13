## Admin settings as one workspace with a vertical list of groups (D-169, 2026-12-04)

- **Why.** The owner's brief: refactor Admin Settings to the vertical navigation of Editorial calendar → Settings
  (D-166), with no nested horizontal tabs, every setting in a clear group, the two workspaces separate, and every form,
  API, store and permission kept.
- **What changed.**
  - `src/lib/settings-areas.ts`: eleven Admin settings categories under three headings (`SETTINGS_GROUPS`: Site &
    people, Connections & AI, Security & operations); new `appearance` (its section from General, now "General") and
    `security`; "Payments & bookings" is "Billing & payments"; sections in category order; `settingsMenuItems` without
    "All settings"; `DEFAULT_SETTINGS_CATEGORY`, `settingsSectionAnchor`; `pinned` and `groupSettingsCategories`
    removed.
  - The workspaces' navigation (`components/editorial/WorkspaceNav.tsx`, D-168) gains an optional search over every
    section and field name, a footer line and sub-headings under the open item; Admin settings uses it with
    `unsaved`. New `components/admin/OldTabLinks.tsx` (old `#tab-` links) and `AdminSettingsWorkspace.tsx` (heading, list,
    group heading) and `app/admin/settings/stacked.tsx` (stacked sections, shared with the calendar's page).
  - `app/admin/settings/[category]/page.tsx`: all of a group's sections stacked, `?section=` scroll and message in the
    section, AI & SEO under its four headings, record and tool pages at the end of Billing & payments and System &
    operations (`lib/settings-pages.ts`); unknown category → General. `/admin/settings` → General (`?q=` kept).
  - Integrations: `IntegrationDirectory.tsx` is a compact list (row per integration, Details on demand, Find / State /
    Group); Configure opens the form under its row (`IntegrationsDirectory`, `rowOfSection`); only that form loads.
  - New `sections/security.tsx` (read only) and `lib/auth-policy.ts` (session lengths and sign-in rate limits, used by
    `lib/auth.ts` and the section). `ownHeading` on the 20 Admin settings renders that draw their own heading.
  - Removed `components/admin/SettingsHub.tsx` and `SettingsDirectory.tsx`. Menu: the Settings group lists the groups.
  - User guide (Settings, Security & privacy settings, Appearance & theme settings, Connected services, the tour),
    `docs/ADMIN_MENU.md`, `docs/SETTINGS.md` (section 5: every section before and after), D-169.
- **Tests.** `settings-area` (every group drawn with all its sections, each heading once, no duplicate ids, no tab row;
  `?section=` message in its section; AI & SEO headings; Integrations rows and the open form; redirects; the agent
  notice; `/admin/settings`; the two workspaces share no section; Security & privacy reads the enforced limits),
  `integrations-directory` (every Integrations section has a row; the list), `settings-reorg` (headings, the
  workspace nav and its search), `settings-sections` (select, unsaved changes, `#tab-` links, field focus),
  `seo-settings-ui`, `admin-nav`, `user-guide`.
- **Commands.** `npx tsc --noEmit`: pass. `npm run lint`: 0 errors (6 warnings in `src/lib/reports/`, unchanged code).
  vitest (SITE_CONFIG_DIR=tests/fixtures/site, content/ copied): 2128 passed, 1 failed = `tests/site-files.test.ts`,
  which needs SITE_CONFIG_DIR unset and passes alone without it (5/5). `next build`: pass.
- **Checked in Chrome** (production build, `next start`, seeded PGlite, Playwright): 15 pages (every group, an open
  integration, a `?section=` with its message, the calendar's two) × 1440 / 1280 / 1024 / 820 / 390 / 320 px: no
  horizontal scroll, nothing past the right edge, no tab row, the list from 1024 and the select below; `/admin/settings`
  and `?q=` open General with the search filled; group links navigate without a full load, back / forward / refresh
  keep the group; section links land under the sticky header; `?section=` scrolls to the section with its message (the
  last section of a short group as far as the page scrolls); the search finds a section in another group and Enter
  opens it; Configure opens the form under its row without a full load, Close puts it away; the State filter; the list
  stays in view while AI & SEO scrolls; unsaved changes ask before leaving; the phone's select. Found and fixed on the
  way: an open integration scrolled its form to the top and its row (name, state, Close) out of view; it now scrolls
  to the row. The only console errors were 429s from Better Auth's session rate limit during the sweep.
