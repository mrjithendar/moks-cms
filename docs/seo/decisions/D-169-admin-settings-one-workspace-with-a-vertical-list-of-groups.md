## D-169 Admin settings: one workspace with a vertical list of groups, each group's sections stacked; Integrations a compact directory (2026-12-04)

- **Why.** The owner's brief ("Refactor site-wide Admin Settings: unified vertical navigation & UX modernization"):
  Admin settings should be a dedicated workspace for global configuration with the same navigation and look as
  Editorial calendar → Settings (D-166), no nested horizontal tabs, a clear place for every existing setting, the two
  workspaces strictly separate, and every form, API, store and permission kept.
- **Before.** `/admin/settings` was an overview (pinned sections, collapsible category cards, a search);
  `/admin/settings/<category>?section=<id>` showed one section at a time beside a two-level sidebar (collapsible
  parent groups, quick filter, the open category's sections) and, below `lg`, a category select plus a row of section
  pills; a sticky section header over the form. Integrations: a grid of large cards with filter pills.
- **Decision.**
  - The categories are the groups (lib/settings-areas.ts; their ids, so every address, stay). Eleven, under three
    headings (`SETTINGS_GROUPS`): **Site & people** (General, Users & access, Billing & payments, Appearance & theme),
    **Connections & AI** (Integrations, Email & notifications, AI & SEO, Media & storage), **Security & operations**
    (Security & privacy, System & operations, Python practice). New: `appearance` (its `appearance` section came from
    General & appearance, now "General") and `security` (one read-only section). "Payments & bookings" is "Billing &
    payments". The brief's "Tools & utilities" is the Tools pages listed in System & operations, and its "System &
    infrastructure" is System & operations: the only settings that exist for either.
  - `/admin/settings/<category>` draws all of the category's sections one after the other, as D-166 does
    (`app/admin/settings/stacked.tsx`, shared by both workspaces); `?section=<id>` scrolls to the section and shows a
    saved form's message in it; the navigation lists the open group's sections (AI & SEO under its four headings).
    `/admin/settings` opens General (`?q=` fills the search); an unknown category opens General; old category
    addresses (`CATEGORY_ALIASES`), a section asked under the wrong category and the content categories redirect as
    before. A section the address names is drawn even when it has nothing to do (Move media).
  - One layout for every workspace: `components/editorial/WorkspaceNav.tsx` (D-168's `WorkspaceLayout`, which
    Editorial calendar → Settings and → SEO use): sticky list from `lg` (13 rem, 15.5 rem from `xl`), one `<select>`
    below, the unsaved-changes guard. It gains optional `search`, `footer` and sub-headings, unchanged for the
    calendar's workspaces. Admin settings adds the search over every section (name, group, description, keywords, field names from
    the user guide's settings reference; it replaces the overview's) and a footer pointing to Editorial calendar →
    Settings. The old `#tab-<id>` links still go to their section (`components/admin/OldTabLinks.tsx`).
  - Integrations is one compact list (`IntegrationDirectory.tsx`): a row per integration with its group's icon,
    state, what is missing and Configure / Test; Details (last check, webhook, credentials and access, used by) on
    demand; Find, State and Group filters as a search box and two selects. Configure opens the integration's form
    under its row at `?section=<id>` (only that form is rendered, and the states of the integrations it configures
    are checked fresh); a section that configures several integrations opens under the first; Close goes back. A
    test fails if a section of Integrations has no row.
  - Security & privacy (`sections/security.tsx`) shows what is in effect and links to where each is changed: the
    password rule, email verification, Turnstile, the sign-in rate limits and session lengths (fixed in code: now
    read from `lib/auth-policy.ts`, which `lib/auth.ts` uses too, so the page cannot drift from what is enforced),
    the last 24 hours of sign-ins (`securityOverview`), active API keys, MCP access, privacy requests, and where each
    retention is set. It holds no form.
  - Each section has one heading: `SectionImpl.ownHeading` now also marks the 20 Admin settings renders that draw their own; a group of one
    section whose own heading has the group's name shows it once. Billing & payments and System & operations end
    with their record and tool pages (`lib/settings-pages.ts`).
  - The menu's Settings group lists the eleven groups under the same headings; "All settings" is gone with the
    overview. Removed: `SettingsHub.tsx`, `SettingsDirectory.tsx`, `groupSettingsCategories`, the `pinned` flag.
- **Not changed.** Every form, field, validation, server action, API route, store and value; who may open Settings
  (admins); the Editorial calendar's settings and their workspace; the main menu's parts and groups; the Appearance
  editor (one draft with preview and Publish, its own vertical sections; Appearance & theme links into it); the
  credentials rule of D-154. AI & SEO stays in Admin settings as D-164 left it (whether its SEO intelligence sections
  belong in the calendar is the owner's call).
