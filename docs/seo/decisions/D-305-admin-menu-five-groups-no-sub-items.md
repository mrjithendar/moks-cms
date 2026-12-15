## D-305 Admin menu: five groups of direct links, no sub-items or second sidebars (admin redesign phase 2, 2026-12-15)

- **Why.** The owner's spec "MOKS-CMS — Admin Navigation and Editorial Workspace Redesign" (approved as the plan on
  2026-12-15; phase 1 plan and mapping in the Claude Doc "MOKS-CMS admin redesign: Phase 1 plan") asks for a simple
  navigation: five groups, exactly one Calendar menu item with no children, no horizontal tabs, no secondary
  sidebars, no nested submenus beyond the groups, no broken navigation and no placeholder features, with existing
  permissions preserved. Phase 2 is the navigation only; the unified Calendar workspace is phases 3–4.
- **What it was.** Two parts (Editorial, Admin settings), entries that each opened a submenu, a third level under
  Editorial → Calendar → Settings ▸ (`MENU_CHILDREN`), sub-headings, menu links with queries (`?view=`, `?section=`),
  and side lists beside pages: Admin settings and the SEO pages (`WorkspaceNav`, from `lg`) and the Appearance editor
  and other sectioned settings forms (`SettingsSections`).
- **Change.**
  - Menu (`lib/admin-menu.ts`): `MENU_GROUPS` is Overview, Editorial, SEO intelligence, AI & automation,
    Administration; `MENU_PLACES` gives every page its group and order, no headings, no children, no queries. The
    sidebar (`AdminNav.tsx`) is an accordion of those groups (one open at a time, kept in the `admin_nav` cookie as
    `group`), with the filter and pins as before. `MENU_HOMES` makes the review queue and promotion mark Calendar, the
    Library's record pages mark Editorial settings and `/admin/settings` mark Settings.
  - Permissions: unchanged. `app/admin/layout.tsx` still decides which links a person gets; authors get the same
    pages as before (Dashboard, User manual, Posts, Pages, Media, Categories, Tags, Comments, Profile, API keys,
    Python practice). The SEO agent module still hides SEO intelligence and AI & automation (`modules.ts`).
  - Links that left the menu stay reachable: Add new post / page and Generate media from their list pages; keyword
    views from Keywords' select; Appearance's sections from its select; the Admin settings groups that are not menu
    links (`SETTINGS_IN_MENU` keeps Settings, Integrations, Notifications, Security and AI settings) from the settings
    page's select; the Calendar's views from a **Calendar view** select above those pages (`lib/calendar-views.ts`,
    `CalendarViewPicker`, drawn by `SeoShell`); Editorial settings' ten areas from a **Settings area** select
    (`SettingsAreaFrame`). Both use `components/admin/PagePicker.tsx`.
  - Second sidebars: `WorkspaceNav` and `SettingsSections` draw one select (and a Section select for the open
    group's sections, by heading) above the content at every width. Their options carry `data-href`.
  - Owner's answers applied (recorded in the plan doc as "Decisions (Dec 15)"): Messages and Bookings in Editorial
    after Comments; Payments, Invoices and Python practice in Administration; Redirects in SEO intelligence; the user
    manual in Overview; unbuilt pages (SEO overview, Competitors, Tools, Lab, License) stay out of the menu.
- **Addresses.** None changes in this phase, so no redirect is added. The legacy Calendar addresses (topics,
  discovery, pipeline, results, review, promotion) redirect, keeping the query string, when the unified Calendar
  workspace replaces them (spec phases 3–4 and 8).
- **Not done here.** The Calendar workspace, Editorial settings as one page of expandable sections, the site time zone
  move and news review in Calendar are later phases. No database, migration or deployment change.
- **Tests.** `tests/admin-nav.test.tsx` (five groups, one Calendar link and no children, no queries or headings,
  author permissions, homes, filter, cookie), `tests/calendar-views.test.tsx`, `tests/settings-sections.test.tsx`,
  `tests/settings-reorg.test.tsx`, `tests/editorial-views.test.ts`, `tests/settings-area.test.tsx`,
  `tests/seo-settings-ui.test.tsx`, `tests/integrations-directory.test.tsx`, `tests/crew-jobs-admin.test.ts`,
  `tests/crewai-catalog-ui.test.tsx`.
