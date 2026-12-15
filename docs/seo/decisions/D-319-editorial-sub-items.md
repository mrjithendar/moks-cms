## D-319 Editorial sub-items: Bulk SEO under Posts, three Media pages, Editorial settings on four pages (owner's request, 2026-12-15)

- **Why.** After D-315 the owner asked for sub-items in every menu group, in the Calendar's style, because long pages
  need a lot of scrolling and drop-downs and tabs switch between whole pages. This is the Editorial group's part. Still
  no horizontal tabs, no empty pages, no new flows, settings or services.
- **Menu.** Calendar is unchanged (D-315). Posts is followed by **Bulk SEO** (`/admin/posts/seo`, before reached only
  from a button on Posts). Media is followed by **Alt text review** (`/admin/media/alt-text`), **Generate**
  (`/admin/media/generate`) and **Generation history** (`/admin/media/generate/history`); authors see these as they
  always could open them. Pages, Categories, Tags, Comments, Messages and Bookings have no sub-items. **Editorial
  settings** is followed by **Discovery**, **Writing** and **Publishing** (`/admin/calendar/settings/<page>`) and by
  the Library's record pages **Content sources**, **Topic categories** and **Writing & image profiles**
  (`/admin/content/*`), which is no longer a top-level entry. The record pages belong to the SEO agent (their
  `ModuleGate`), so while it is not set up they are left out of the menu, and their sub-entries do not show. Their
  `MENU_HOMES` lines are gone; each page marks itself current, a source's own page marks Content sources, and someone
  without the entry still sees Editorial settings marked.
- **Pages.** Generate's Create / History tabs (`role="tablist"`, listed in `tests/admin-no-new-tabs.test.ts` until
  now) are two pages: Generate holds the form and the job it made, Generation history the list of jobs (the same
  `History` component), each job a link to Generate (`?job=`). Editorial settings keeps **General** and **Content
  Types**; **Discovery** holds Content Sources, Topic Discovery, Topic Validation, Ranking and Scheduling; **Writing**
  holds Content Writing, Research, Images, Quality Controls; **Publishing** holds Publishing, Comments, Editorial
  Notifications (`src/lib/editorial-settings-layout.ts`). The four pages are one view
  (`EditorialSettingsView.tsx`) with the same sections and forms; on the sub-pages the sections are drawn open. Each
  page's search ("Search editorial settings…") also looks at the other pages' sections and lists the matches as links
  to their page, so every one of the thirteen sections is found from any page. Breadcrumbs: Editorial → Editorial
  Settings → the page, for the sub-pages and the record pages (`SettingsAreaFrame` no longer names D-211's Library
  area).
- **Old addresses.** `/admin/media/generate?tab=history` redirects to Generation history and `?tab=create` to
  Generate, the other keys (job, reuse, postId) kept (`src/lib/media-gen/legacy-generate-addresses.ts`). On Editorial
  settings and its sub-pages, an address naming another page's section redirects to that page with the whole query:
  `?section=<registry id>` (for the split publishing form, the half `?panel=` names), `?open=<section>`, `?panel=`,
  D-211's `?group=` and the older `?tab=` ids (`OLD_AREAS`), so saved forms (`?ok=` / `?error=`), bookmarks and mail
  links land where the form is. `settingsHref()`, `movedTo()` and `calendarSettingsTarget()` name the sub-page
  directly (`editorialSettingsPagePath` in `src/lib/settings-areas.ts`); `settingsCategoryHref()` of the two content
  categories still opens Editorial settings, which holds Content Types. Anchors (`#editorial-settings-<id>`) cannot be
  redirected on the server: `editorialSettingsHref()` names the page, and the calendar's settings links use
  `settingsHref()`. Texts that name a section's place ("Editorial → Editorial Settings → Images → …") name its page
  too ("… → Writing → Images → …"); the user guide names the new pages.
- **No** migration, setting, flow or deployment change.
