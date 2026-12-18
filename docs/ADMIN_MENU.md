# The admin menu

Status: reorganised 2026-11-15; regrouped and changed to submenus on 2026-11-18 (owner request: "every menu should
have a submenu; no expand on desktop or tablet; expand and collapse on mobile"). Checked in Chrome on 2026-11-18 at
1440, 820 and 390 px against a local build. **WordPress order since 2026-11-21** (owner: "reorganize all the menus in
wordpress style"; moks-cms #179): Dashboard; the content menus; the plugin-like menus; then Appearance, Users, Tools
and Settings, with a line between the three parts. There is no Newsroom since the same day: news is one kind of
content a content flow writes, under AI & SEO (no jobs since 2026-11-23: flows and crews only). **One Settings area
since 2026-11-26** (D-106): every setting is under Settings, by category; no other group lists a settings page. Since 2026-12-04 (D-149) the AI & models, SEO agent, Assistants, Search & SEO and Content & publishing categories
are one category, **Editorial calendar** (nine headings inside it); their old addresses redirect.

**Editorial since 2026-12-13 (D-211, KAN-60/KAN-62):** the part is called **Editorial**; its Calendar entry lists
Calendar, Topics, Pipeline, Results, Review queue, Promotion and **Settings ▸**, which expands in the sidebar to the ten
areas of Editorial → Settings (a third level). Connected calendar is no longer an entry: it is a panel of Settings →
Calendar & connections. Wording across the admin and the agent's log lines is "Editorial → …".

**Two parts since 2026-12-04 (D-164)** (owner brief: "content planning and SEO live together; admin configuration
stays separate"): **Editorial calendar** (called **Editorial** since D-211; open) and **Admin settings** (closed until opened). Every content page and
every content setting is in the first; nothing in the second creates or edits content or queries search data. AI & SEO
was split: its SEO pages are the calendar's Keywords and SEO tools, and its flows and crews are AI & automation.

## Editorial sub-items back (D-446, the owner's "bring them back", 2026-12-18)

Phase 03 (below) left Editorial with no sub-entries; the owner asked for them back. Editorial is the same eight entries
plus their own pages drawn under them, with the open-and-fold button of D-321:

| Entry | Sub-items |
| --- | --- |
| Calendar | Planner, Discovery, Review queue, Results, Promotion: links to the one Calendar page with only that panel open (`/admin/calendar?panels=<panel>`, `CALENDAR_MENU_PANELS` in `src/lib/admin-views.ts`) |
| Posts | Bulk SEO (`/admin/posts/seo`) |
| Media | Alt text review (`/admin/media/alt-text`), Generate (`/admin/media/generate`), Generation history (`/admin/media/generate/history`) |
| Editorial settings | Discovery, Writing, Publishing: the one settings page with that section open (`/admin/calendar/settings?open=<section>`, `EDITORIAL_SETTINGS_MENU_SECTIONS`); Content sources, Topic categories, Writing & image profiles (SEO agent only) |

The Calendar stays one page (D-342) and its old sub-page addresses still redirect to it. One draft's review page
(`/admin/review/<id>`) marks the Review queue sub-item. Authors see Bulk SEO and Media's three sub-items, as they could
open those pages before.

## Editorial since Phase 03 (D-342, the owner's spec "Unified Editorial Calendar")

Editorial was **nine direct entries with no sub-entries** (sub-entries back since D-446, above): Calendar, Posts, Pages, Media, Categories, Tags, Comments,
Content sources (only while the SEO agent is set up) and Editorial settings. This replaces the Editorial parts of
D-315, D-319 and D-322 below; the other groups keep their sub-entries.

- **Calendar is exactly one entry** (`/admin/calendar`). Plan, Discovery, Review, Results and Promotion (and
  Promotion's five views) are no longer menu entries: they are **panels of the Calendar page** that open and close in
  place (`components/editorial/workspace/CalendarPanel.tsx`; the open set is the `panels` query, and a panel's own
  query keys open it, `src/lib/editorial/calendar-address-keys.ts`). They are not tabs and not a second list.
- **Old addresses redirect with their query**: `/admin/calendar/planner`, `/discovery`, `/results`, `/admin/review`
  and `/admin/promotion` go to the Calendar with the same filters, the selected run or row, and the panel open
  (`src/lib/editorial/legacy-calendar-addresses.ts`). One draft's review page (`/admin/review/<id>`) is unchanged.
- **Posts', Pages', Media's and Comments' views** (statuses, trash, Bulk SEO, alt text, Generate, History) are chosen
  with the page's **Show** picker (`components/admin/PagePicker.tsx`, `src/lib/admin-views.ts`); their addresses are
  unchanged.
- **Messages and Bookings** moved to Administration with their filters.
- **Editorial settings is one page** (`/admin/calendar/settings`): thirteen expandable sections with one search box,
  no sub-entries. `/admin/calendar/settings/discovery`, `/writing` and `/publishing` redirect to it with their section
  (`legacyEditorialSettingsAddress` in `src/lib/editorial-settings.ts`).

## The menu since 2026-12-15 (D-305, admin redesign phase 2)

The owner's spec "MOKS-CMS — Admin Navigation and Editorial Workspace Redesign" (approved 2026-12-15) replaces the two
parts, the entries with submenus, the third level and every second sidebar with **five groups of direct links**. The
sections further down describe the menu before D-305 and are kept as history.

- **One level.** A group heading opens and closes its links (one group open at a time; the group holding the current
  page opens itself). An entry's own pages are drawn indented under it, one level deep: Calendar's (D-315) and every
  group's (D-316 to D-320, below). No page has a row of tabs, and no page has a second list beside it.
- **Opening and folding sub-items (D-321, the owner's request: "Add submenus expand and collapse").** Every entry with
  sub-items has an arrow button beside it (`data-nav-fold`) that shows or hides them; right and left arrow keys on the
  entry do the same, and left on a sub-item goes to its entry. The choice is remembered per entry in the menu cookie
  (`admin_nav`, `subs`). An entry nobody touched shows its sub-items while it is the current page; while one of its
  sub-items is the current page they are always shown, so the current page is never hidden (`subsShown` in
  `src/lib/admin-menu.ts`). Before D-321 sub-items were always shown.
- **Views are sub-items too (D-322, the owner's round-2 request: "Remove tabs … add as submenus").** Posts lists
  Published, Drafts, All, In review, Scheduled, Archived, Trash and Bulk SEO; Pages lists Trash; Comments, Messages
  and Bookings list their views; Media → History lists Images and Videos; Calendar → Promotion lists its five views.
  A view is a menu entry whose address carries a query (`src/lib/admin-views.ts`); an entry can sit two levels down
  (`ancestors` and `depth` in `arrangeMenu`), and every level above the current page stays open. No list page has a
  row of tabs. Renamed in the same change: Review queue → Review, Generation history → History, Editorial settings →
  Settings, Content sources → Sources, Topic categories → Categories, and Writing & image profiles became Writing
  profiles and Image profiles.
- **Calendar and its sub-items (D-315).** Calendar (the content list) is followed by Plan (named Planner before D-330), Discovery, Review queue,
  Results and Promotion, drawn indented under it and always shown (`parent` in `src/lib/admin-menu.ts`). The review
  badge is on Review queue. (Until D-315 Calendar was one link: first with a Calendar view select, D-305, then one long
  page, D-313/D-314.)
- **The ⌘K / Ctrl+K palette lists the menu.** Its pages are the menu this person sees, by the menu's names and groups,
  and its settings are every settings section at its one home (`src/lib/admin-palette.ts`, fed by the admin layout through
  `components/admin/AdminMenuContext.tsx`); it has no page list of its own (`SEO_GROUPS` removed in the Phase 8 clean-up).
- **Editorial settings** is pages of expandable sections with a search box (D-310, below): since D-319 itself and three
  sub-items (Discovery, Writing, Publishing); until D-310 its ten areas were a **Settings area** select above the area.
- **Where a page's own sections were a side list** (Admin settings' groups and their sections, the SEO pages' views,
  the Appearance editor and the other sectioned settings forms) they are now one or two selects above the content, at
  every width (`components/editorial/WorkspaceNav.tsx`, `components/admin/SettingsSections.tsx`). Every option carries
  its address (`data-href`).
- **Views of one entry have no menu entry of their own** (D-312, `src/lib/page-views.ts`): only the Keywords views are
  left, a select on the Keywords page. Site audit's, Reports' and AI settings' views are sub-entries since D-317 and
  D-318 (below). CrewAI reports was merged: `/admin/crewai/reports` redirects to Reports and marks it, query kept
  (`src/lib/legacy-ai-addresses.ts`).
- **Unbuilt pages stay out of the menu** (SEO overview, Competitors, Tools, Lab, License): no empty pages or
  placeholder entries.
- **Permissions are unchanged**: the layout decides what a person may see exactly as before (`src/app/admin/layout.tsx`
  `items`); authors see Dashboard, User manual (with FAQs), Posts (with Bulk SEO), Pages, Media (with Alt text review,
  Generate and Generation history), Categories, Tags, Comments, Profile, API keys and Python practice (with Problems and
  Roles & topics), and Administration is called **Your account** for them.

| Group | Links (in order) |
|---|---|
| Overview | Dashboard (with Search & traffic under it), User manual (with FAQs and Settings reference under it) |
| Editorial | Calendar, Posts, Pages, Media, Categories, Tags, Comments, Messages, Bookings, Editorial settings (sub-items: D-315, D-319) |
| SEO intelligence (SEO agent module) | Keywords (▸ Rank tracking), Content opportunities (▸ Content gaps), Backlinks, Site audit (▸ Content audit, Page insights), Internal links (▸ Broken links, Keyword links, Link suggestions), AI visibility, Reports (▸ Content analytics), Redirects (▸ Site folder rules) |
| AI & automation (SEO agent module) | Overview (CrewAI console), Flows, Crews, Agents, Skills, Executions, AI settings; sub-items below (D-317) |
| Administration | Appearance; Users & access (Profile, API keys, Privacy under it); Payments (Invoices); Backup & restore (Export & import); System health (Audit logs, Cache, Sync, Database); Python practice (Problems, Roles & topics); Settings (Integrations, Notifications, Security) |

Pages that left the menu and where they are now: New post and New page from their list pages (Generate media is a
sub-item of Media again since D-319); the
keyword views from the Keywords page's select; the Appearance sections (Menus, Homepage, Typography & colours, Hire me
page) from the Appearance editor's select; the other Admin settings groups from the settings page's select; the
Calendar views and Editorial settings areas as above. Messages and Bookings are in Editorial after Comments, Python
practice in Administration, Payments and Invoices in Administration, Redirects in SEO intelligence, the user manual in
Overview (owner's answers, 2026-12-15).

### Administration sub-items (D-316)

- **Users & access → Profile, API keys, Privacy; Payments → Invoices; Backup & restore → Export & import; System
  health → Audit logs, Cache, Sync, Database; Settings → Integrations, Notifications, Security.** The same pages as
  before, regrouped under the entry they belong to; no page moved and no address changed. Appearance has no sub-items:
  its sections stay the editor's select.
- **Python practice → Problems** (`/admin/practice/problems`) **and Roles & topics** (`/admin/practice/catalog`). Both
  pages already existed and were reached only from links on Python practice; they are now menu entries for admins and
  authors (the pages' own role check), in `src/app/admin/layout.tsx`.
- An author sees Profile and API keys on their own (they cannot see Users & access) and Python practice with its two
  pages under it; Administration is still called **Your account** for them.
- Tests: `tests/admin-nav.test.tsx` (every parent exists, is in the same group and is one level deep; sub-entries
  follow their parent directly).

### Overview sub-items (D-320)

- **Dashboard → Search & traffic** (`/admin/traffic`, admins). The Search Console / GA4 block that closed the Dashboard
  is a page of its own with the same parts (`components/seo/merged/SeoOverview.tsx`): the period / compare / property /
  sync bar (`?range`, `?start`, `?end`, `?compare`), source banners, setup checklist, health score, review queue and
  top movers, Key metrics and Trends. The Dashboard keeps its welcome header, widgets, security card and panels. Like
  the block, the page needs no module. `/admin?range=…` (any of those four keys, an admin's Dashboard) and the old SEO
  overview `/admin/seo` redirect to it, query kept.
- **User manual → FAQs** (`/admin/user-manual/faq`, every staff role) **and Settings reference**
  (`/admin/user-manual/settings-reference`, admins). The manual's home shows the guides only; each page searches and
  filters by category its own kind (`GuideBrowser`'s `only`), with no Guides / FAQ / Settings chips. The home's old
  `?kind=faq` and `?kind=settings` redirect there with `q` and `area` (an author's `?kind=settings` stays on the home);
  `?kind=guide` and `?kind=all` stay on the home. `faq` and `settings-reference` are reserved guide ids
  (`GUIDE_RESERVED_IDS`), like `print`. The public manual (`/user-manual`) is unchanged: one page with the chips.
- Addresses: `src/lib/overview-addresses.ts`. Tests: `tests/admin-submenus-overview.test.tsx`.

### AI & automation sub-items (D-317)

Each entry of AI & automation that had a long page or a page picker now has its parts as sub-items, drawn indented
under it and always shown (`parent` in `src/lib/admin-menu.ts`); each is a page of its own that marks itself current.

| Entry | Sub-items (in order) |
|---|---|
| Overview (`/admin/crewai`) | Configuration (`/admin/crewai/config`: Git, import & export, sync history) |
| Flows (`/admin/crewai/flows`, the "All flows" catalog only) | Editorial workflows (`/admin/crewai/workflows`, the workflow board), Schedules (`/admin/crewai/schedules`) |
| Crews (`/admin/crewai/crews`) | Categories (`/admin/crewai/categories`) |
| Agents | none |
| Skills (`/admin/automation/skills`, the versioned skills) | Your skills (`/admin/automation/skills/custom`, the skills you edit and add) |
| Executions | none |
| AI settings (`/admin/settings/ai-seo`, the AI configuration: agent limits, run history, Ask the Blog, MCP, Lab) | SEO rules (`/admin/settings/ai-seo/seo-rules`), Search engines (`…/search-engines`), ML & retrieval (`…/ml-retrieval`), ML models (`/admin/models`), Article index (`/admin/article-index`) |

- The **AI settings page picker is gone** (`src/lib/page-views.ts` has no `ai-settings` group): Categories,
  Configuration, ML models and Article index are sub-items, and none of them is homed on AI settings in `MENU_HOMES`
  any more.
- AI & SEO's other headings are **pages of their own inside the settings category** (`SETTINGS_PARTS` in
  `src/lib/settings-areas.ts`, drawn by `src/app/admin/settings/[category]/[part]/page.tsx` with the category page's
  view, `src/app/admin/settings/category-view.tsx`). `settingsHref()` gives each section its page;
  `/admin/settings/ai-seo?section=<id>` for a section on another page redirects there with the rest of the query
  (`ok`, `error`, `q`). The settings search and the category's Section select list every section of AI & SEO, under
  the name of its page. Each page counts its own settings that wait for the SEO agent.
- **Without the SEO agent** the AI & automation group is not drawn, so Robots.txt, verification, IndexNow and Hybrid
  RAG are reached from Settings → AI & SEO: its Section select and a "More AI & SEO settings" list on its page.
- **Old addresses**: `/admin/crewai/workflows` is a page again (it redirected to Flows' `#editorial-workflows` since
  D-312); a bookmark of that anchor is sent on in the browser (`components/crewai/OldWorkflowsAnchor.tsx`), since a
  fragment never reaches the server. Old settings addresses (`movedTo`, `CATEGORY_ALIASES`) open the section's page.

### SEO intelligence sub-items (D-318)

Each SEO intelligence entry with more than one page has its pages as sub-entries, drawn indented under it and always
shown, like the Calendar's (`parent` in `src/lib/admin-menu.ts`; every one is a real path, `src/app/admin/layout.tsx`
lists them for admins). Each sub-page marks itself current.

| Entry | Sub-entries |
|---|---|
| Keywords (`/admin/keywords`; its seven query views stay a select on the page) | Rank tracking (`/admin/keywords/tracked`) |
| Content opportunities (`/admin/recommendations`) | Content gaps (`/admin/recommendations/gaps`) |
| Backlinks | — |
| Site audit (`/admin/technical`) | Content audit (`/admin/content-audit`), Page insights (`/admin/page-insights`) |
| Internal links (`/admin/links`: counts, link graph, related-article candidates) | Broken links (`/admin/links/broken`), Keyword links (`/admin/links/keywords`), Link suggestions (`/admin/links/suggestions`: pending suggestions, orphans, over-linked) |
| AI visibility | — |
| Reports (`/admin/reports`) | Content analytics (`/admin/content/analytics`). Search performance (`/admin/search`) is part of Search & traffic since D-334 and Visitor analytics (`/admin/analytics`) since D-341; both redirect there (308) |
| Redirects (`/admin/redirects`: totals, add / edit, the database rows) | Site folder rules (`/admin/redirects/site-folder`: config/redirects.json and config/gone.json, read-only) |

- The Content opportunities, Site audit and Reports selects are gone (`src/lib/page-views.ts` keeps only Keywords,
  since AI settings' select went with D-317). `/admin/crewai/reports` still redirects to Reports and marks it.
- `/admin/keywords?view=gaps` redirects to `/admin/recommendations/gaps` with its other keys; Content gaps keeps the
  keyword filters, saved views and CSV export, and a saved view of another keyword view opened there goes to Keywords.
- Links in the app point to the sub-pages (Ask the Blog settings → open gaps, Promotion → Link suggestions).

### Editorial sub-items (D-319)

The owner's request for sub-items in every group (2026-12-15), for the Editorial group. Sub-items are drawn indented
under their entry and always shown (`parent` in `src/lib/admin-menu.ts`), like the Calendar's (D-315).

| Entry | Sub-items (in order) |
|---|---|
| Calendar | Planner, Discovery, Review queue, Results, Promotion (D-315, unchanged) |
| Posts | Bulk SEO (`/admin/posts/seo`; before, only a button on Posts) |
| Media | Alt text review (`/admin/media/alt-text`), Generate (`/admin/media/generate`), Generation history (`/admin/media/generate/history`) |
| Editorial settings | Discovery (`/admin/calendar/settings/discovery`), Writing (`…/writing`), Publishing (`…/publishing`), Content sources (`/admin/content/sources`), Topic categories (`/admin/content/topics`), Writing & image profiles (`/admin/content/profiles`) |

- **Who sees them.** Bulk SEO, Alt text review, Generate and Generation history are open to authors as their pages
  always were (`requireRole("admin", "author")`). Editorial settings and its sub-items are an admin's. Content sources,
  Topic categories and Writing & image profiles belong to the SEO agent (their layout's `ModuleGate`): while it is not
  set up they are not in the menu at all (before D-319 Content sources was a top-level entry that opened the set-up
  notice). They are no longer `MENU_HOMES` of Editorial settings; someone who opens one without the entry still sees
  Editorial settings marked (`libraryPageOf` in `currentOf`).
- **Generate without tabs.** Generate's Create and History tabs (the last `role="tablist"` of Media) are two pages:
  Generate holds the form and the job it made; Generation history lists every job and opens one on Generate
  (`?job=`). `?tab=history` redirects to Generation history and `?tab=create` to Generate, other keys (job, reuse,
  postId) kept (`src/lib/media-gen/legacy-generate-addresses.ts`).
- **Editorial settings on four pages.** Editorial settings keeps General and Content Types; Discovery holds Content
  Sources, Topic Discovery, Topic Validation and Ranking and Scheduling; Writing holds Content Writing, Research, Images
  and Quality Controls; Publishing holds Publishing, Comments and Editorial Notifications
  (`src/lib/editorial-settings-layout.ts`). The sub-pages draw their sections open, with the same components. Each
  page's search box also finds the sections of the other three and lists them as links to their page. Every old
  address lands on the page holding its section: `settingsHref()` (every form's saved message), `movedTo()` and the
  category redirect name the sub-page, and an address of one page naming another page's section (`?section=`,
  `?open=`, `?panel=`, D-211's `?group=` and the older `?tab=`) redirects there with its query. Links that used a
  section's anchor (`#editorial-settings-<id>`, which a server cannot redirect) now name its page
  (`editorialSettingsHref`).
- Breadcrumbs: a sub-page of Editorial settings, and each record page, reads Editorial → Editorial Settings → the page.

## Before D-305: what a person saw (history)

Two part headings, each opening and closing the groups under it. A person's choice is kept in the preferences cookie
(`admin_nav`, `sections`), so the server draws the menu as it was left; the part holding the current page is always
open while they are there (closing it there is allowed and remembered). A closed part shows the total of its badges.
In the narrow menu (icons only) both parts are open, their headings for screen readers only, with a line between them.

Inside a part, one entry per area of work, each with an icon, and **every entry opens a submenu**, even one with a
single page.

- **Tablet and desktop (768 px and wider; the sidebar is beside the page):** pointing at an entry, or clicking it,
  opens its pages in a panel beside the sidebar, one entry at a time. Nothing expands inside the sidebar. The panel
  stays open for 200 ms after the pointer leaves, so it can be reached across the gap; Escape, a click elsewhere or
  scrolling the sidebar closes it. The entry holding the current page is highlighted.
- **Phone:** the Menu button opens the list; parts and entries expand and collapse in place, the current page's entry
  is open, and the browser remembers which entries were opened.

| Part | Entry | Pages |
|---|---|---|
| Editorial | Calendar | Calendar, Topics, Pipeline, Results, Review queue, Promotion, **Settings ▸** (D-211: expands to its ten areas, `/admin/calendar/settings?group=<area>`; the only home of every content setting, and of Content sources, Topic categories and Writing & image profiles under Library) |
| | Posts | All posts, Add new post, Categories, Tags |
| | Keywords (SEO agent module) | Keyword opportunities, Striking distance (`?view=striking`), Content gaps (`?view=gaps`), Cannibalization (`?view=cannibalization`), Tracked keywords |
| | Media | Library, Generate |
| | Pages | All pages, Add new page, Hire me page |
| | Comments | All comments, Messages, Bookings |
| | SEO tools (SEO agent module) | **Content:** Recommendations, Content audit, Internal linking, Content analytics. **Traffic:** Search performance, Visitor analytics, Page insights, SEO-AI reports. **Authority & health:** Technical health, Backlinks, AI visibility, Redirects (`/admin/redirects`, D-122; the page works without the agent, only its menu entry follows the module) |
| Admin settings | Dashboard | Home |
| | Users | All users, Privacy requests (personal-data exports and erasures, D-139), Profile, API keys ("Your account" for someone without the Users page) |
| | Billing | Invoices, Payments |
| | Appearance | Customise, Menus, Homepage, Typography & colours |
| | Tools | Site health (was System status), Cache, Backups, Export & import, Data sync, Database, Audit log |
| | AI & automation (SEO agent module, D-100; "AI & SEO" until D-164) | **Flows & crews:** CrewAI console, Flows (every flow in one list; Schedules from there), Runs, Crews (every crew in one list), CrewAI reports, Categories, Skills, Configuration (crewconfig/ in Git, import / export, history; D-101). **Models & data:** ML models, Article index (replaced LanceDB 2026-11-26, D-103; `/admin/lancedb` redirects) |
| | Settings | The groups of Admin settings under their headings (D-169): Site & people (General, Users & access, Billing & payments, Appearance & theme), Connections & AI (Integrations, Email & notifications, AI & SEO, Media & storage), Security & operations (Security & privacy, System & operations, Python practice). Editorial calendar and Content & publishing are the calendar's (D-164) |
| | Practice | Python practice |

The calendar page's own tabs follow the same split: `Scheduled · Unscheduled · Published · All | Pipeline · Topics ·
Results · SEO · Settings`, and no tab has a second row: Settings (D-166) and SEO (D-168) are workspaces with a vertical
list beside the page (below).
`src/components/editorial/CalendarViews.tsx`.

Settings (`/admin/settings`, D-106) is the one home of every setting of how the site and the admin are run. Since
D-169 it is one workspace like the calendar's (below): its categories are a vertical list of groups under three
headings, and a group's page (`/admin/settings/<category>`) draws all of its sections one after the other;
`?section=<id>` scrolls to one. Integrations is a compact list whose rows open their form in place. The categories,
headings, icons and sections are `src/lib/settings-areas.ts`; the menu's Settings group is generated from it
(`settingsMenuItems`). Pages that hold records or tools (Users, Cache, Payments, Bookings, Backups, Practice,
Promotion, Content sources, Configuration) link to their settings. Appearance keeps the sectioned layout of its own
editor (`components/admin/SettingsSections.tsx`).

**Crew jobs (2026-11-21).** The Newsroom's pages moved under AI & SEO and old `/admin/news/*` addresses redirect
(`src/lib/news/old-addresses.ts`): Jobs → `/admin/crewai/jobs`, Run history → Job runs, Sources / Topics / Profiles &
playground / Analytics → `/admin/content/*`. The news settings page is gone; each value is on the page that owns it
(`src/lib/news/settings-fields.ts`). The CrewAI console's Schedules page is the System jobs tab of Jobs.

**Flows and crews only (2026-11-23, D-99).** There are no jobs: a crew job is a content flow on AI & SEO → Flows
(editor `/admin/crewai/flows/content/<id>`), its runs are flow runs on Runs (`?content=<id>` for one content flow), and
the system jobs are Flows → Schedules (`/admin/crewai/schedules`). Every `/admin/crewai/jobs/*` address redirects
(`crewJobsTarget` in `src/lib/news/old-addresses.ts`), and the old Newsroom addresses go straight to the new pages.

Below the entries: **Help** (the user manual) and **Collapse menu**.

**AI & SEO (2026-11-21).** "AI room" and "SEO & insights" became one entry. Only the menu moved: every page kept its
address, so bookmarks and links still work. What moved where:

| Before | Now |
|---|---|
| AI room → CrewAI console, Flow runs, Flows, Schedules, Crews, CrewAI import / export, Skills | AI & SEO → Agent (Configuration, formerly Import / export, is the last one) |
| AI room → ML models, LanceDB | AI & SEO → Models & data |
| AI room → Automation & AI | Settings (AI & models, SEO agent, Assistants, Search & SEO) since 2026-11-26 |
| AI room → MCP access | Settings → Editorial calendar → MCP (one section with the servers since 2026-11-23) |
| SEO & insights → Traffic, Content, Authority & health | AI & SEO → the same three headings |

A sub-heading is drawn above the first page a person can see under it (`arrangeMenu`), so a heading is not lost when
the page that declares it is hidden from them. Posts (Editorial) has a sub-heading too.

## The admin bar (2026-11-20)

A dark toolbar fixed at the top of every page for staff, on the public site and in the admin, like WordPress's
(`src/components/admin-bar/AdminBar.tsx`, `src/lib/admin-bar.ts`). Left to right: Dashboard (on the site; its arrow
opens a short admin menu) or Visit site (in the admin), **New** (post, page, media; invoice and user for admins), the
page's own link (Edit post / Edit page / Customize homepage / Edit categories… on the site, View post or View page in
the editor once it is live), the Comments, Messages and Review queue counts, **Cache** (admins), and the person's menu
(profile, account, Hide/Show toolbar on the site, Sign out). 44 px high on phones (icons only), 32 px from 768 px.

- **Never in cached HTML.** Public pages are cached for everyone (the ISR page cache and any CDN in front, which keys
  on the URL only), so the bar is drawn in the browser after the session says the reader is staff, with its data from
  `GET /api/admin/bar?path=…` (no-store; authors get only their own Edit links).
- **No layout jump.** A hint cookie, `moks-adminbar` (`on` / `off`, readable by scripts, grants nothing), lets a
  head script add `html.has-adminbar` before the first paint; the bar's height is `--adminbar-h` (0 for readers) and
  every sticky element offsets by `--spacing-chrome` (header + bar). The cookie is set by the bar API on a staff
  member's first page and removed when the session ends; `off` is kept (the person hid the bar on the site).
- **Not shown** in `/preview/*`, inside frames (the device previews), in the editor's focus mode, or in print.

- **One address is new:** Email moved out of Storage & email to `/admin/email`. Every other page is where it was.
  Menus, Homepage, Typography & colours and General are sections of Appearance & settings
  (`/admin/appearance?section=…`); the editor now follows such a link when it is already open.
- **Filter menu** finds a page by name across all entries (every word typed must appear in the page's name, its short
  name, its sub-heading or its entry). Enter opens the first match, Escape clears.
- **Pins:** the star beside a page pins it; pinned pages are listed first under "Pinned" (at most 8), directly in the
  sidebar on a tablet or desktop.
- **Collapse menu** narrows the sidebar to icons on a tablet or desktop; an icon opens its panel the same way. On a
  phone the setting changes nothing.
- An entry shows the total of its badges while its pages are not shown; in the narrow menu a dot marks an entry with
  something waiting.
- Authors see only what they may open: under Editorial, Posts, Media, Pages and Comments; under Admin
  settings, Dashboard, Your account and Practice.

## How it is built

| Concern | File |
|---|---|
| Which pages a person may see, and the badge counts | `src/app/admin/layout.tsx` (the `items` list) |
| Where each page sits: group, order, short name | `src/lib/admin-menu.ts` (`MENU_GROUPS`, `MENU_PLACES`, `SETTINGS_IN_MENU`, `arrangeMenu`) |
| Content settings live in the calendar | `src/lib/settings-areas.ts` (`CALENDAR_SETTINGS_CATEGORIES`, `settingsHref`, `calendarSettingsTarget`) |
| Current page (and pages that count as another link's, `MENU_HOMES`), filter, preferences cookie | `src/lib/admin-menu.ts` (`currentOf`, `filterMenu`, `readNavPrefs`) |
| The Calendar's views and the Editorial settings areas | `src/lib/calendar-views.ts`, `src/components/admin/PagePicker.tsx` |
| The sidebar | `src/components/admin/AdminNav.tsx` (`AdminSidebar`), icons in `menu-icons.tsx` |
| Tests | `tests/admin-nav.test.tsx`, `tests/calendar-views.test.tsx` |

**Adding a page:** add it to `items` in the layout (role, badge) and give it a place in `MENU_PLACES` (its group says
which of the five it is in). A page without a place is not lost: it shows in a group named after its `section`, at
the end of the menu, and
`tests/admin-nav.test.tsx` fails until it has a place. `tests/user-guide.test.ts` still requires a guide entry for it.

**What is remembered, and where:**

- The narrow menu, the pins and the open group: one cookie, `admin_nav`, path `/admin`, one year, `SameSite=Lax`, set by the browser
  when a person changes them. The layout reads it, so the sidebar is drawn the way it was left (a preference kept
  only in `localStorage` would make the sidebar jump after every page load). It holds
  `{"rail":true,"pins":["/admin/posts"],"group":"editorial"}` and nothing about the person; `readNavPrefs` drops anything unexpected.
  It is not sent to `/api/*` or to public pages.

The current page is the menu link with the longest matching path (no menu link has a query since D-305); a page listed
in `MENU_HOMES` (the review queue, promotion, the Library's record pages, `/admin/settings`) marks the link it belongs to.

**One catalogue, and AI & SEO as a module (2026-11-24, D-100).** Flows and Crews are one list each (search, categories,
tags, on/off, last run, sort, pages), with the same filter bar and the same actions for every row. AI & SEO is drawn
only while the SEO agent module is set up (`lib/modules.ts`, `menuForModules` in `app/admin/layout.tsx`); its pages
show a set-up notice otherwise, and the agent is set up under Settings → Editorial calendar → Connection.

## Editorial → Editorial settings (D-310, admin redesign phase 6; replacing D-211's ten areas)

One full-width page at `/admin/calendar/settings` (the menu's **Editorial settings** link), with every content
setting in the sections of the owner's redesign brief, vertically stacked and expandable, and one search box. (Since
D-319 the sections are on that page and its three sub-pages Discovery, Writing and Publishing: see "Editorial
sub-items" above.) No
tabs, no select of areas, no second list (D-211's ten areas and D-305's Settings area select are gone).

- **Sections** (`src/lib/editorial-settings.ts`, `EDITORIAL_SETTINGS_SECTIONS`, the one list): each holds entries,
  either a registry section (`lib/settings-areas.ts`, categories `editorial` and `content`, drawn by its render in
  `app/admin/settings/sections`) or a panel drawn by the page (time zone, the calendar in use with a link to
  Integrations → Connected calendars, the publishing form's
  two halves, links to the record pages). A test fails if a content setting has no place or two.
- **Page** (`app/admin/(growth)/calendar/settings/EditorialSettingsView.tsx` for all four pages, `components/editorial/EditorialSettingsSections.tsx`):
  a header with "Last changed by X on date" (audit log), the service status, then the sections, all closed unless the
  address names one. Under each form its name, description and "Now:" summary; a form being edited shows "Unsaved
  changes" (and its section's header too) with **Cancel changes**; each form saves with its own button and its
  message shows under it. The search shows only matching sections and forms, matching forms outlined.
- **Publishing form split:** Publishing holds the policy, approval and pause; Ranking and Scheduling holds the slots,
  limits and preparation lead (`EditorialPublishingCard` `part`). Each half reads the saved document just before it
  saves and replaces only its own fields.
- **Addresses:** `?open=<section>` opens a section; `?section=<registry id>` (what `settingsHref()` and every form's
  redirect use) opens the section holding it, scrolls to it and shows the saved message there; D-211's `?group=<area>`
  and older `?group=` / `?tab=` ids open the section the area's settings are in now (`OLD_AREAS`).
  `/admin/settings/editorial|content` still redirect here. Calendar connections (and the OAuth callback and
  `/admin/calendar/connect`) are in Integrations → Connected calendars, which holds their credentials.
- **Record pages:** Content sources, Topic categories and Writing & image profiles keep their addresses; they are
  linked from Content Sources, Content Types and Content Writing and drawn in `SettingsAreaFrame` under Editorial
  settings.

| Section | Entries (registry ids, or panels) | Was in (D-211 area) |
|---|---|---|
| General | panel time zone, panel connected calendar, `editorial-history` | Calendar & connections; Reports & history |
| Content Types | `content-structure`, link Topic categories | Content defaults; Library |
| Content Sources | link Content sources, `content-fetching` | Library; Topic discovery |
| Topic Discovery | `topic-discovery`, `x-topic-spikes`, `topics` | Topic discovery; Validation & planning |
| Topic Validation | `topic-validation` | Validation & planning |
| Ranking and Scheduling | `topic-ranking`, panel publication slots and limits | Validation & planning; Publishing & approval |
| Content Writing | `ai`, link Writing & image profiles | Research & writing; Library |
| Research | `research-checks` | Research & writing |
| Images | `media-generation`, `draft-images`, `media-limits`, `media-ai-label`, `media-alt-text` | Images & media |
| Quality Controls | `quality-review` | Research & writing |
| Publishing | panel publishing policy and approval, `members`, `title-templates`, `promotion` | Publishing & approval; Content defaults; Promotion |
| Comments | `comments` | Content defaults |
| Editorial Notifications | `stuck-alerts`, `reports` | Publishing & approval; Reports & history |

The SEO agent's sections are listed only while the agent is set up, as before, with one notice when some are hidden.
The brief's Diagrams and Lab Verification sections have no setting yet and are not drawn (no placeholders); see D-310
for the settings still to build.

## Editorial → SEO (D-168)

The keyword views and the content SEO tools in one workspace, like Settings: the calendar's tabs (SEO open), a vertical
list on the left (`src/lib/seo-workspace.ts`, drawn by `components/editorial/SeoWorkspace.tsx`), the open page on the
right. Before D-168 the SEO tab had a second row of tabs (Keywords · Recommendations · Content audit · Internal
linking · Content analytics) and Keywords a third (its eight views); Recommendations' status and category and Content
audit's Articles / News were rows of links or tabs too.

| Heading | Entry | Address |
|---|---|---|
| Keywords | All queries, Striking distance, Low CTR, Rising, New, Lost / declining, Cannibalization, Content gaps | `/admin/keywords?view=<view>` (All queries: no view); switching keeps the filters, drops page and sort |
| | Tracked keywords | `/admin/keywords/tracked` |
| Content | Recommendations | `/admin/recommendations` |
| | Content audit | `/admin/content-audit` (`?tab=news` for news) |
| | Internal linking | `/admin/links` |
| | Content analytics | `/admin/content/analytics` |

- Every page keeps its header, filters and lists. The open keyword view heads the content column with what it shows.
- Filters that narrow a list are a filter bar of chips above it (`components/seo/FilterBar.tsx`): Recommendations'
  Status (with counts) and Category, Content audit's Collection (Articles / News). Never another row of tabs.
- The list and the phone `<select>` are the same component as Settings' (`components/editorial/WorkspaceNav.tsx`,
  `WorkspaceLayout`), sticky from `lg`.
- The header buttons "Tracked keywords" (Keywords) and "All keywords" (Tracked keywords) are gone: both are entries of
  the list.

## Admin settings → Settings (D-169)

The same kind of workspace as Editorial → Settings, for everything that is not content: the page heading,
a vertical list of groups on the left, the open group on the right with all its sections one after the other. Before
D-169: an overview page (`/admin/settings`: pinned sections, collapsible category cards, a search), then one section
at a time per category page beside a two-level sidebar with collapsible parent groups, a quick filter and a sticky
section header, and below `lg` a category select plus a row of section pills.

- **Groups** are the categories of `src/lib/settings-areas.ts`, under `SETTINGS_GROUPS`. Their ids, and so every
  address, are those of D-154; new are Appearance & theme (`appearance`) and Security & privacy (`security`).
- **Addresses:** `/admin/settings/<category>` opens a group; `?section=<id>` (every settings link and every form's
  redirect) scrolls to that section and shows a saved form's message in it. `/admin/settings` and any unknown category
  open General; `?q=` fills the search. Old category names, a section under the wrong category and the content
  categories redirect as before. Since D-317 a group can have pages of their own (`/admin/settings/<category>/<page>`,
  AI & SEO's three); a section asked on the wrong page of its group is sent to its page, the query kept.
- **Layout** (`components/editorial/WorkspaceNav.tsx`, the calendar's workspaces' too): from `lg` a sticky list that
  scrolls on its own, the open group's sections under it as links (AI & SEO's under its four headings), a search box
  above it, and a line pointing to Editorial → Settings below it; below `lg` the search and one `<select>`.
  Leaving a group with unsaved changes asks first. No rows of tabs or pills.
- **Integrations:** one row per integration (state, what is missing, Configure, Test; Details on demand), filtered by
  name, state or group; Configure opens that integration's form under its row and only that form is loaded; the list
  on the left jumps to a group.
- **Record and tool pages** are listed at the end of their group: Billing & payments (Invoices, Payments), System &
  operations (Site health, Cache, Backups, Export & import, Data sync, Database, Audit log). They keep their menu
  entries and addresses.

| Group (id) | Sections | Before D-169 |
|---|---|---|
| General (`general`) | `site` | General & appearance → Site identity |
| Users & access (`access`) | `sign-in`, `avatars` | Users & access → 2 sections, one at a time |
| Billing & payments (`payments`) | `invoices`, then Invoices and Payments pages | Payments & bookings → Invoices |
| Appearance & theme (`appearance`) | `appearance` (links into the Appearance editor) | General & appearance → Appearance |
| Integrations (`integrations`) | the directory; 19 sections opened under their rows | Integrations → 20 sections, one at a time; a card grid |
| Email & notifications (`email`) | `email-sender`, `email-test` | Email & notifications → 2 sections |
| AI & SEO (`ai-seo`) | 13 sections: AI configuration on the group's page; SEO rules, Search engines, ML & retrieval on pages of their own since D-317 (`/admin/settings/ai-seo/<page>`) | AI & SEO → 13 sections, one at a time |
| Media & storage (`storage`) | `video-destinations`, `move-media` | Media & storage → 2 sections |
| Security & privacy (`security`) | `security` (read only) | — (new) |
| System & operations (`system`) | `backups`, `cloudflare-purge`, `data`, then the Tools pages | System & operations → 3 sections |
| Python practice (`practice`) | `practice` | Python practice |

## D-330: Calendar open items in one box, and Plan (Dec 15, 2026)

- **Open items in one box.** On Calendar, the filters, the bulk actions and the list share one bordered box. The
  select-all checkbox is the first cell of the table's header row, before Title; the bulk-action strip shows inside the
  box only while rows are ticked or a result is on screen.
- **Planner is now Plan** (menu item and page title; the address stays /admin/calendar/planner). A day's header is one
  line: the date, a "Today" label that never wraps, and the count. The "+" add-topic buttons and the Add Topic panel are
  gone from Plan; topics are added from the Calendar page.
- **Plan dashboard.** Under the plan, "This week/month at a glance" counts the dated items on show (Dated, Published,
  Still to come, Past their date), each day's published and planned items, the items by status, category and source,
  and the days from today on with nothing planned. Real counts of the same items the plan draws; no estimates.
- **Discovery runs expand in place.** A run's details (sources asked, before/after validation, reasons) open inside
  its own row of the Runs list (Details / Close), not in a panel above it. The Runs list is one row per run with its
  counts on a wrapping line instead of a 12-column table. Empty sections read as one quiet line; Discovery stages folds.
- **Review as vertical cards.** Each draft is one card: title and address, then kind, status, priority, changes and
  updated in one row, then the note (clamped, Show more), then its options. No table, no sideways scrolling.
