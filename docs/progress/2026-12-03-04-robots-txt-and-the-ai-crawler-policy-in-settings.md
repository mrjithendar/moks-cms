## Robots.txt and the AI crawler policy in Settings (2026-12-03, owner plan P4, D-124)

- **What changed.** New section **Settings → Search & SEO → Robots.txt & AI crawlers** (`robots`, shown with or
  without the SEO agent): allow or block AI answer engines and model training (empty = site.json's `aiCrawlers`, which
  stays the default), per-crawler exceptions, and extra robots.txt rules (User-agent, Allow, Disallow, Crawl-delay,
  comments, blank lines; every other line is an error naming its line). Rules that keep every crawler or a search
  engine (Googlebot, Bingbot, Applebot, DuckDuckBot, YandexBot) from `/` or a sitemap are saved only with a
  confirmation box, once. A live preview under the form is the production file (the same pure builder the route
  uses). A save applies on every replica at once (cache bus) and queues a Cloudflare purge of `/robots.txt`. Outside
  production robots.txt is unchanged (`User-agent: * / Allow: /`, no settings read). The extra rules are merged so
  every crawler keeps one group (rules for `*` reach every allowed crawler; a blocked AI crawler takes no Allow; the
  generated `Allow: /` is dropped where a group disallows `/`), see D-124. With nothing saved the file is byte for
  byte as before. The technical audit checks robots.txt against the effective policy (it read site.json only), names
  exceptions, and warns when the served robots.txt is not the one the settings produce (stale cache).
- **For siblings.** `effectiveAiCrawlerPolicy()` (`src/lib/seo/robots-settings.ts`) is the one effective policy (P5:
  Content-Signal lines); `ROBOTS_SITEMAPS` in `src/lib/seo/robots.ts` is the one list of advertised sitemaps (P13:
  `/video-sitemap.xml`), which the confirmation check also uses.
- **Files.** `src/lib/seo/ai-crawlers.ts` (overrides, `mergeAiCrawlerPolicy`, `aiCrawlerByToken`,
  `aiCrawlerExceptions`), `src/lib/seo/robots-rules.ts` (new: line-by-line parser, Google-style matching),
  `src/lib/seo/robots.ts` (pure builder `buildRobotsTxt`, merge, `checkRobotsSettings`, `ROBOTS_SITEMAPS`),
  `src/lib/seo/robots-settings.ts` (new: `setting` row `robots`, effective policy, save, purge, audit `seo.robots`),
  `src/app/robots.txt/route.ts`, `src/lib/seo-intel/technical.ts` (`checkServedRobots`, effective policy),
  `src/lib/settings-areas.ts`, `src/app/admin/settings/sections/{index.ts,robots.tsx,RobotsSettings.tsx,robots-actions.ts}`,
  `src/app/admin/(growth)/technical/page.tsx` (link to the section), `src/lib/user-guide.ts` (new entry
  `robots-txt`, Settings and Technical health), `src/lib/user-guide-settings.ts`; tests `tests/robots-settings.test.tsx`
  (new), `tests/settings-area.test.tsx`, `tests/user-guide.test.ts`. Docs: D-124, `docs/seo/OPERATIONS.md`,
  `docs/seo/DISCOVERY.md`, `docs/SETTINGS.md`, `sites/README.md`.
- **Commands (2026-12-03, local).** `vitest run --maxWorkers=3`: 153 files passed, 1 skipped; 1,692 tests passed, 1
  skipped. Afterwards (one test added) the 8 affected files: 146 passed. `npm run lint`: 0 errors (master's 6
  warnings). `npm run typecheck`: passes. `next build` not run locally (CI's image job builds it).
- **No migration** (the `setting` table is key/value; reserved 0062 not used).
- **Manual steps.** None required. With Cloudflare purging off (Settings → System → Cloudflare cache), a change
  reaches readers of Cloudflare's copy within the route's one-hour `max-age`.
