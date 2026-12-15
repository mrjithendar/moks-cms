## SEO intelligence sub-items (D-318, owner's request, 2026-12-15)

- **What.** SEO intelligence entries have their pages as menu sub-items: Keywords → Rank tracking; Content
  opportunities → Content gaps (`/admin/recommendations/gaps`, was `/admin/keywords?view=gaps`, which redirects);
  Site audit → Content audit, Page insights; Internal links → Broken links, Keyword links, Link suggestions (the long
  page split into four); Reports → Search performance, Visitor analytics, Content analytics; Redirects → Site folder
  rules (split off). The Content opportunities, Site audit and Reports selects and their `page-views.ts` groups are
  gone; the Keywords select of seven query views stays.
- **Files.** `src/lib/admin-menu.ts`, `src/app/admin/layout.tsx`, `src/lib/page-views.ts`, `src/lib/seo-workspace.ts`,
  `src/components/seo/KeywordFilters.tsx` (new, shared filter form), `src/app/admin/(growth)/keywords/page.tsx`,
  `recommendations/gaps/page.tsx` (new), `links/page.tsx` and `links/{broken,keywords,suggestions}/page.tsx` (new),
  `redirects/page.tsx` and `redirects/site-folder/page.tsx` (new), the picker removed from `recommendations`,
  `technical`, `content-audit`, `page-insights`, `reports`, `search`, `analytics`, `content/analytics`; links in
  `AskBlogSettingsCard.tsx`, `PromotionSection.tsx`, `promotion/strategies.ts`; comments in `broken-links.ts`;
  `src/lib/user-guide.ts`; `docs/ADMIN_MENU.md`; `docs/seo/decisions/D-318-seo-intelligence-sub-items.md`; tests
  `admin-submenus-seo.test.tsx` (new), `admin-nav.test.tsx` (shared sub-entry test), `page-views.test.ts`,
  `admin-merged-ai-seo-pages.test.ts`, `editorial-views.test.ts`, `crew-jobs-admin.test.ts`.
- **Checks.** `npx eslint` on the 32 changed TypeScript files: clean. `npm run typecheck`: clean. Full `npx vitest run`
  (Node 22, four workers sharing the machine): 247 files passed, 3 failed with `Test timed out in 30000ms`
  (`faq-custom-jsonld`, `news-desk`, `seo-v4-agent`, none touched here); those three files pass when run alone (79
  tests). `scripts/check-doc-ids.mjs`: numbering OK. `next build` not run here (four workers in parallel; CI builds).
- **Open.** None known. No migration or manual step.
