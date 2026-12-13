## Redirect manager: Admin → AI & SEO → Redirects, 410 rows, hits (2026-12-03, plan P2, D-122)

- **What changed.** A page to list, search, sort, add, edit and delete the `redirect` table, with the site folder's
  `config/redirects.json` and `config/gone.json` shown read-only and labelled with their file. A save is checked in
  `src/lib/redirect-manager.ts`: no redirect from a live address (`src/lib/live-paths.ts`: published post, page,
  category, tag with posts, author, app route, public file), none where the site folder has a rule, internal paths
  only unless "External target" is ticked, no loops, no chains (the target is followed to its end; rows that ended at
  the source are re-pointed, as `recordRedirect` does). A row can answer **410 Gone** instead. Every change is in the
  audit log (`redirect.create|update|delete`, notice). The proxy now answers database rows itself (308 or 410), after
  the site folder's rules and only while nothing is live at the path, from a per-process copy of the table (30 s,
  cleared by the new `redirects` cache-bus kind and by `content`); hits are counted in memory and written every 10 s.
  `?from=` / `?to=` prefill the add form, and `redirectCovering()` / `pathsCoveredByRedirects()` /
  `redirectManagerHref()` are there for the 404 log (P9). Migration 0049 adds `gone`, `hits`, `last_hit_at`,
  `updated_at`, `created_by`.
- **Files.** `src/db/migrations/0049_redirect_manager.sql`, `src/db/rollback/0049_redirect_manager.down.sql`,
  `src/db/schema.ts`, `src/lib/redirects.ts` (proxy copy, hit buffer, 410 rows skipped by `findRedirect`),
  `src/lib/redirect-manager.ts` (new), `src/lib/live-paths.ts` (new), `src/proxy.ts`, `src/lib/cache-bus.ts` (kind
  `redirects`), `src/app/admin/(growth)/redirects/page.tsx` (new), `src/app/admin/layout.tsx`, `src/lib/admin-menu.ts`,
  `src/components/seo/sections.ts`, `src/lib/audit.ts`, `src/lib/audit-query.ts`, `src/lib/seo-intel/broken-links.ts`
  and `urls.ts` (410 rows are not redirects), `src/lib/backup/service.ts` (comment), `src/lib/user-guide.ts`;
  `tests/redirect-manager.test.tsx` (new). Docs: `docs/seo/DECISIONS.md` (D-122), `docs/SEO_ANALYTICS_ADS.md`,
  `docs/ADMIN_MENU.md`, `docs/OBSERVABILITY.md`, `docs/BACKUPS.md`, `sites/README.md`.
- **Commands.** Full suite (`vitest run --maxWorkers=3`, Node 26, PGlite): 153 files passed, 1 skipped; 1700 tests
  passed, 1 skipped. `tests/redirect-manager.test.tsx`: 25 passed. `npm run lint`: 0 errors (6 warnings, all in files
  this change does not touch). `npm run typecheck`: clean. `next build` not run locally (CI's image job builds it).
- **Not covered.** No bulk import/export of redirects and no regex or wildcard rules (exact paths only, as before). The
  menu entry is in AI & SEO, so it is hidden while the SEO agent module is not set up (the page itself works without it).
- **Manual steps.** None: migration 0049 runs at start. Rows recorded by slug changes keep working unchanged.
