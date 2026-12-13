## D-121 A readers' sitemap at /sitemap, made from the same list as sitemap.xml (owner plan P1, 2026-12-03)

- **What the plan asked.** A public HTML sitemap at `/sitemap` listing published, indexable content grouped by
  collection and category plus the static pages; the same data source as `src/lib/seo/sitemap.ts` so the XML and
  HTML sitemaps never disagree; noindex, members-only-hidden and trashed content left out; an Appearance toggle for a
  footer link; a canonical URL and `BreadcrumbList` JSON-LD.
- **One list, two outputs.** `sitemapEntries()` in `src/lib/seo/sitemap.ts` returns every canonical, indexable URL
  with its kind, title and (for articles) collection and category. `buildSitemap()` maps it to `/sitemap.xml`;
  `src/lib/seo/html-sitemap.ts` groups the same entries for the page and adds nothing. Which articles and pages are
  listed is decided in one place, `isListedArticle()` / `isListedPage()`: a hidden kind of post added later (P15's
  private and password-protected posts) is excluded there and both sitemaps follow. `tests/html-sitemap.test.ts`
  proves the two sets of URLs are equal, on the file fixtures and on Postgres content with noindex, trashed,
  externally canonical, draft, members-only and noindex/trashed pages.
- **"Members-only-hidden" does not exist.** Members-only articles have a public preview and carry the paywall markup
  (`isAccessibleForFree: false`); they were already in `sitemap.xml` and stay in both. There is no option that hides a
  members-only post, so there was nothing to exclude. Trashed posts and pages never reach the sitemaps (the content
  loader drops `deleted_at` rows).
- **The page.** `src/app/sitemap/page.tsx`, ISR like the other public pages: Pages (home, Admin → Pages, Hire me),
  Topics (indexable category pages), Authors, then each section (Articles, News, Projects) with its articles under
  their category, newest first, and the public user manual while it is public. A thin category (not in sitemap.xml)
  is a plain heading. Canonical `/sitemap`, `BreadcrumbList` (Home → Sitemap), indexable. It does not link to itself.
- **No route clash.** `src/app/sitemap.ts` is served at `/sitemap.xml` and `src/app/sitemap/page.tsx` at `/sitemap`
  (checked with a two-route `next build` and `next start`). No other workload's path prefix, redirect
  (`config/redirects.json`) or gone URL covers `/sitemap`. `sitemap` is now a reserved page slug and an app route
  for the admin bar; a page from Admin → Pages with that slug would be shadowed by the new route.
- **Footer link: off by default.** Appearance → Footer → Sitemap link (`footer.showSitemap`, draft and Publish like
  every Appearance field) adds "Sitemap" next to the policy links. Off by default, so publishing this changes no
  live footer until the owner turns it on. While it is on, `sitemap.xml` also lists `/sitemap`; while it is off the
  page is served but not listed, because a listed page linked from nowhere is an orphan in the technical audit.
- **Technical audit.** Nothing changed in the audit: with the footer link on, every page links to `/sitemap`, which
  links to every listed URL, so the audit crawls it and its orphan and click-depth checks see those links.
- **Caching.** Publishing or changing a post purges `/sitemap` at Cloudflare with `/sitemap.xml`; saving, trashing or
  restoring a page now purges both sitemaps too (it purged neither before).
- **Open.** One page, no pagination: fine at today's size; split it (like `generateSitemaps()` for the XML) if the site
  ever holds thousands of articles.
