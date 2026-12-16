## Phase 12: checks after publication (sitemap, internal links, promotion)

- **What:** the live check of a calendar publication (`verifyPublication`) also checks the site around the page:
  the published revision is the live one, the follow-up after publishing finished (caches, CDN purge, article index,
  search engine submission), the page is listed in `/sitemap.xml` (or left out on purpose by the sitemaps' own rule:
  noindex, canonical elsewhere, redirected or gone, publication time still ahead), the article's links to other
  articles lead to published posts, and whether promotion picks it up. New module
  `src/lib/editorial/after-publish-checks.ts`; D-354 has the rules.
- **Retries:** a follow-up that has not finished fails the check; `publicationSweep` retries the follow-up without
  publishing again, and the next check passes. "Check live page" re-runs every check without publishing again.
- **No migration, no change to what is published.** Nothing is posted, linked or submitted by these checks.
- **Tracker:** Phase 12 entry corrected: #630 merged (f2886342), #605 deployed, #630 rolls out with the next release.
- **Tests:** `tests/editorial-publication.test.ts` (new describe: pass, unpublished link, noindex, unfinished
  follow-up retried without a second publication, edited since, publication time ahead, link parsing). The file now
  reads content from the database, as production does, so the sitemap check sees the published post.
