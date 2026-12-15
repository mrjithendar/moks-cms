## Visitor analytics folds into Search & traffic (D-341, 2026-12-15)

- Visitor analytics left the menu; `/admin/analytics` redirects (308) to `/admin/traffic#visitors` with its query kept.
- Search & traffic → Visitors gained the page, category, device and country filters, the organic sessions trend and
  every landing page with engagement time and views (top ten shown, the rest folded).
- Files: `src/app/admin/(growth)/analytics/page.tsx` (redirect), `src/app/admin/traffic/page.tsx`,
  `src/components/seo/merged/TrafficSections.tsx`, `src/components/seo/ui.tsx` (FilterBar `keep`, `action`, `label`),
  `src/lib/{admin-menu,legacy-ai-addresses,user-guide}.ts`, `src/app/admin/layout.tsx`, docs and tests.
