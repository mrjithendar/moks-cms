## Readers' sitemap at /sitemap, from the same list as sitemap.xml (2026-12-03, owner plan P1, D-121)

- **What changed.** A public, indexable HTML sitemap at `/sitemap`: Pages (home, Admin → Pages, Hire me), Topics,
  Authors, then Articles, News and Projects with their articles under their category, newest first, and the public
  user manual while it is public. Canonical `/sitemap`, `BreadcrumbList` JSON-LD, ISR like the other public pages.
  `src/lib/seo/sitemap.ts` now builds one list, `sitemapEntries()`, that both `/sitemap.xml` and the page read, and
  decides what is listed in one place (`isListedArticle()`, `isListedPage()`), so the two cannot disagree and a later
  hidden kind of post (P15) is excluded from both at once. Appearance → Footer → **Sitemap link** (off by default)
  adds "Sitemap" next to the policy links and, while on, lists `/sitemap` in `sitemap.xml`. `sitemap` is a reserved
  page slug, an app route for the admin bar, a known internal route for the link checker and a menu destination;
  Cloudflare purges `/sitemap` with `/sitemap.xml` when a post changes, and both when a page is saved, trashed or
  restored.
- **Not as written.** The plan's "members-only-hidden" content does not exist: members-only posts show a public
  preview with paywall markup and were already in `sitemap.xml`; they stay in both (D-121).
- **Files.** `src/lib/seo/sitemap.ts`, `src/lib/seo/html-sitemap.ts` (new), `src/app/sitemap/page.tsx` (new),
  `src/lib/site-config/schema.ts` (`footer.showSitemap`), `src/app/admin/appearance/panels.tsx`,
  `src/app/admin/appearance/menus.tsx`, `src/components/SiteFooter.tsx`, `src/lib/site-pages.ts`,
  `src/lib/admin-bar.ts`, `src/lib/content/links.ts`, `src/lib/cdn-purge.ts`, `src/lib/user-guide.ts`
  (FAQ "Is there a sitemap page for readers?"), `src/lib/user-guide-settings.ts`; `tests/html-sitemap.test.ts` (new).
  Docs: D-121, `docs/SEO_ANALYTICS_ADS.md`, `docs/CONTENT_MODEL.md`, `docs/settings/admin-ui.md`.
- **Verified locally** (2026-12-03): `vitest run --maxWorkers=3` 153 files passed, 1 skipped; 1,684 tests
  passed, 1 skipped; `tests/html-sitemap.test.ts` (9 tests) also passed on its own after its last change;
  `npm run lint` 0 errors (master's 6 warnings); `npm run typecheck` passes. A two-route Next 16.4.6 build
  (`app/sitemap.ts` + `app/sitemap/page.tsx`) listed and served `/sitemap` and `/sitemap.xml` side by side.
  `npm run build` of the app **not run** locally (CI's image job builds it); the page was rendered in a test, not
  looked at in a browser.
- **Manual steps.** None required. To link the page: Admin → Appearance → Footer → Sitemap link, then Publish.
