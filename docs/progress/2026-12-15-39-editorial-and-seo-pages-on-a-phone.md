## Editorial and SEO pages on a phone (D-336, 2026-12-15)

UI plan phase 5a: page-by-page polish of the Editorial and SEO intelligence pages.

- New `src/components/admin/StatStrip.tsx`, `FoldSection.tsx`, `Notices.tsx` and `src/components/seo/FilterSelect.tsx`
  (used by `FilterBar` for groups of more than five values on a phone).
- Editorial: Dashboard (`src/app/admin/page.tsx`, sign-ins merged), Post insights (strip, folded sections), Media
  (`UploadFold.tsx`, one-line notices, compact `AltTextBulk`, list as cards), Generate (scroll to the job),
  Categories, Messages, Bookings, Comments (one box of rows), Tags, Editorial settings (sub-page sections fold on a
  phone, `EditorialSettingsSections.tsx`), Content analytics, Promotion (`PromotionSection.tsx`), Article index,
  Review (`DiffReview.tsx`, `ReviewQueue.tsx` stick below the header).
- SEO intelligence: Content opportunities (problem, action, Details with plain figures), Site audit (filter bar),
  Internal links (strip, sort select), AI visibility (one table, one trend), Redirects (form opens in place),
  Backlinks (Connect DataForSEO), charts (`Charts.tsx`, `SyncedCharts.tsx`, `TrendChart.tsx`: 12px HTML axis labels).
- User guide (`src/lib/user-guide.ts`): Media upload and alt text, Redirects, AI visibility, Recommendations.
- Tests: `tests/seo-performance-intelligence.test.ts` (evidence basis in the new list), `tests/admin-submenus-seo.test.tsx`
  (sort drop-down).
- Checks: `npm run docs:check`, `npm run typecheck`, eslint on changed files, vitest on the related files (all pass).
- No migration, no setting change.
