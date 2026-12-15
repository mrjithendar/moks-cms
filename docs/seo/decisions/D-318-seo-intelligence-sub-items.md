## D-318 SEO intelligence sub-items: Rank tracking, Content gaps, Site audit's and Reports' pages, Internal links and Redirects split (owner's request, 2026-12-15)

- **Why.** After D-315 the owner asked for every admin menu group to get sub-items in the Calendar's style: long pages
  that need a lot of scrolling, and drop-downs that switch between whole pages, were the complaint. This does it for
  SEO intelligence. The keyword report's seven query views (all, striking, low CTR, rising, new, lost,
  cannibalization) are filters of one table and stay its select. Still no horizontal tabs.
- **Menu.** Each entry with more than one page has its pages drawn indented under it (`parent` in
  `src/lib/admin-menu.ts`, listed for admins in `src/app/admin/layout.tsx`), always shown: Keywords → Rank tracking;
  Content opportunities → Content gaps; Backlinks; Site audit → Content audit, Page insights; Internal links → Broken
  links, Keyword links, Link suggestions; AI visibility; Reports → Search performance, Visitor analytics, Content
  analytics; Redirects → Site folder rules. Each sub-page marks itself current. Rank tracking was its own top-level
  entry. `MENU_HOMES` loses the Site audit and Reports lines; `/admin/crewai/reports` stays homed on Reports.
- **Pages.** The Content opportunities, Site audit and Reports selects are gone, and with them their groups in
  `src/lib/page-views.ts` (Keywords stays; AI settings is the AI & automation pull request's). Content gaps is
  `/admin/recommendations/gaps`, with the same gap cards and Ask the Blog questions as the keyword view had, and the
  same filter form, saved views and CSV export (moved to `components/seo/KeywordFilters.tsx`, shared with Keywords).
  Internal links (`/admin/links`) keeps the four counts, the link graph (`?sort=`) and the related-article candidates;
  Broken links (`/admin/links/broken`: broken links, Check links now, moved links shown open), Keyword links
  (`/admin/links/keywords`: the `KeywordLinks` editor) and Link suggestions (`/admin/links/suggestions`: pending
  suggestions, orphans, over-linked) are pages of their own with the same components. Redirects keeps its totals, the
  add / edit form and the Database rows; Site folder rules (`/admin/redirects/site-folder`) is the read-only list of
  `config/redirects.json` and `config/gone.json`, with the same kind of search the Database rows have. New folders sit
  under their entry's SEO agent gate (`recommendations/`, `links/`); Redirects has none, as before.
- **Old addresses.** `/admin/keywords?view=gaps` redirects to `/admin/recommendations/gaps` with every other key
  (`contentGapsAddress` in `src/lib/seo-workspace.ts`; `keywordViewHref("gaps")` gives the new page). A saved keyword
  view of another view opened on Content gaps goes to Keywords. Internal links had no anchors or query keys for its
  parts, so nothing else moves; no server action redirects or revalidates `/admin/links` (the buttons refresh their
  own page). Links in the app point to the sub-pages: Ask the Blog settings' open gaps → Content gaps, Promotion's
  "Link new articles" strategy → Link suggestions. The user guide names the new pages.
- **No** migration, setting, flow, service, dependency or deployment change.
