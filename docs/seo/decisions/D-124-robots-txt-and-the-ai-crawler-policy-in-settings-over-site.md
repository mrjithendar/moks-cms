## D-124 Robots.txt and the AI crawler policy in Settings, over site.json (owner plan P4, 2026-12-03)

- **Why.** The AI crawler policy came only from site.json (`aiCrawlers`, read at start-up) and robots.txt had no other
  input, so blocking model training or adding a rule for one crawler meant a commit to the site repository and a
  release. The owner's plan (gap 9) asks for both in the admin, site.json staying the default.
- **Where.** Settings → Search & SEO → Robots.txt & AI crawlers (section `robots`, shown with or without the SEO
  agent). One `setting` row, `robots`: `aiCrawlers` (`search`, `training`: "allow", "block" or empty = site.json's;
  `overrides`: per-crawler decisions by token), `extraRules` (text) and `confirmedBlocking`. No migration: the
  `setting` table is key/value, and backups already hold every row (D-108).
- **One policy function.** `effectiveAiCrawlerPolicy()` (lib/seo/robots-settings.ts) = site.json's policy with the
  admin's choices laid over it (`mergeAiCrawlerPolicy`, pure): per purpose, then per crawler; a crawler's exception
  wins over its purpose. robots.txt, the technical audit and anything later that states the policy (Content-Signal
  lines, P5) read it there.
- **Extra rules are merged, not appended.** Only User-agent, Allow, Disallow and Crawl-delay (any case), comments and
  blank lines; every other line is an error naming its line. A crawler obeys only the group that names it, and Google
  lets `Allow: /` win a tie with `Disallow: /`, so appending the owner's groups after the generated ones would have
  silently cancelled a `Disallow: /` for `*` and left the AI crawlers outside any `*` rule. The file therefore keeps
  one group per crawler: rules for `*` join the `*` group and every allowed crawler's group (they apply to everyone,
  also to a crawler named in the extra rules: a deliberate difference from raw robots.txt, said in the form and visible
  in its preview); rules for an AI crawler join its group, and a blocked AI crawler takes no Allow (the policy wins;
  the form refuses such an Allow); any other crawler gets a group starting from the `*` rules. The generated
  `Allow: /` is dropped from a group that disallows `/`. Comments are not copied (the file is public), and Sitemap
  lines stay the site's (`ROBOTS_SITEMAPS`, the one list a new sitemap is added to).
- **Confirmation.** Rules that keep `*`, or a search engine given its own group (Googlebot, Bingbot, Applebot,
  DuckDuckBot, YandexBot), away from `/` or from a sitemap are judged on the merged groups with Google's matching
  (longest rule, `*`, `$`) and saved only with the confirmation box. The confirmed blocks are stored, so a later save
  that keeps them does not ask again; a new one does. Audit log `seo.robots` (warning while such a block is saved).
- **Preview = served.** The form computes `buildRobotsTxt()` in the browser from the same inputs the route uses
  (site.json's policy, the form's choices, the extra rules, `siteUrl()`), so the preview is the production file; a test
  compares the drawn preview with the route's response. Outside production nothing changes: `User-agent: * / Allow: /`
  and no settings read (noindex comes from the proxy).
- **Takes effect without a release.** A save clears the cached row on every replica (cache bus "integrations") and
  queues a Cloudflare purge of `/robots.txt` under the owner's purge policy (Settings → System → Cloudflare cache; off
  means Cloudflare refreshes within the route's one-hour `max-age`). The route is dynamic. If the database cannot be
  read, robots.txt falls back to site.json's policy with no extra rules (logged), as runtime settings fall back to the
  environment.
- **Audit.** The technical audit checks robots.txt against the effective policy (it used site.json's), names the
  exceptions in its summary, and warns when the robots.txt served is not the one the settings produce (a stale cache
  or a rule in front of the site); lines added around the site's own (Cloudflare's managed robots.txt) are only noted.
