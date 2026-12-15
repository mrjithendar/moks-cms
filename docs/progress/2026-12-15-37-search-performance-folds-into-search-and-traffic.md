## Search performance folds into Search & traffic, with a Visitors section (D-334, 2026-12-15)

UI plan phase 4: one place for clicks, positions and visitors.

- `src/app/admin/traffic/page.tsx` and new `src/components/seo/merged/TrafficSections.tsx`: Search & traffic adds
  "Where search clicks come from" (device, country), "Pages gaining and losing clicks" and "Visitors" (GA4, the same
  loader as Visitor analytics); "Not measured yet" before a sync, dashes for missing figures.
- `src/app/admin/(growth)/search/` removed; `src/app/admin/search/page.tsx` redirects permanently to `/admin/traffic`
  with the query kept (`src/lib/legacy-ai-addresses.ts`). `src/lib/seo-intel/old-urls.ts` sends `/admin/seo/search`
  straight there.
- Menu: Search performance left `src/lib/admin-menu.ts` and `src/app/admin/layout.tsx`.
- `src/lib/seo-intel/rules.ts`: the content-decay advice points at Keywords → Lost / declining instead.
- User guide (`src/lib/user-guide.ts`), `docs/ADMIN_MENU.md`, `docs/seo/OPERATIONS.md` updated.
- Tests: `tests/admin-merged-ai-seo-pages.test.ts` (redirect, menu), `tests/seo-intel-ui.test.tsx` (sections, Not
  measured yet), `tests/admin-submenus-seo.test.tsx`, `tests/seo-old-urls.test.ts`, `tests/crewai-catalog-ui.test.tsx`.
- Checks: `npm run docs:check`, `npm run typecheck`, eslint on changed files, vitest on the related files (all pass).
- No migration, no setting change.
