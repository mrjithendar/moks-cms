## D-320 Overview sub-items: Search & traffic under Dashboard, FAQs and Settings reference under User manual (owner's request, 2026-12-15)

- **Why.** The owner found long pages that need a lot of scrolling, and filters that switch between whole pages, hard
  to use, and approved sub-items for every menu group in the style of the Calendar's (D-315). In Overview the Dashboard
  ended with the whole Search & traffic block, and the User manual switched between Guides, FAQ and Settings with
  chips on one page. Still no horizontal tabs, no new pages without content.
- **Menu.** Overview is Dashboard, with **Search & traffic** (`/admin/traffic`, admins) drawn indented under it, then
  User manual (the guides), with **FAQs** (`/admin/user-manual/faq`, every staff role) and **Settings reference**
  (`/admin/user-manual/settings-reference`, admins) under it (`parent` in `src/lib/admin-menu.ts`, items in
  `src/app/admin/layout.tsx`). Each marks itself current; a guide's or question's own page and the printable manual
  mark User manual. Who sees what is unchanged: the block and the settings reference were admin-only before.
- **Pages.** Search & traffic is the block that closed the Dashboard, with the same component (`SeoOverview`) and its
  view controls (`SeoViewControls`: `?range`, `?start`, `?end`, `?compare`); its heading moved into the page header.
  Like the block, it is drawn without the SEO agent module. The Dashboard keeps its welcome header, widgets, security
  card and panels. The manual's home shows the guides only; FAQs and Settings reference use the same `GuideBrowser`
  with one kind (`only`), so each page's search and category chips cover its own kind, and the Guides / FAQ / Settings
  chips are gone from the admin. The settings reference's sections are shown open. The printable manual is unchanged
  (everything, on one page), and so is the public manual (`/user-manual`, one page with the chips).
- **Old addresses.** An admin's `/admin?range=…` (any of the four view keys) redirects to `/admin/traffic` with the
  query; the old SEO overview `/admin/seo` now lands there too (it went to the Dashboard). `/admin/user-manual?kind=faq`
  and `?kind=settings` redirect to the sub-pages keeping `q` and `area` (an author's `?kind=settings`, which listed
  nothing, stays on the home); `?kind=guide` and `?kind=all` stay on the home. `faq` and `settings-reference` are
  reserved guide ids (`GUIDE_RESERVED_IDS`), so no guide or question can be hidden behind a sub-page
  (`src/lib/overview-addresses.ts`, `tests/admin-submenus-overview.test.tsx`).
- **No** migration, setting, module or deployment change.
