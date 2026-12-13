## SEO review fixes (D-172, 2026-12-05)

- **Why.** The owner's DataForSEO SEO review of jithendar.com, checked against production on 2026-12-05.
- **What changed.**
  - Duplicate posts (`lib/post-duplicates.ts`, `lib/posts.ts`, `post-files.ts`, the posts API, the editor): going
    live with another live post's title or meta description is refused with the existing address; admins may override
    in the editor; the API and file pushes refuse new drafts too; automation holds the post.
  - Technical audit (`seo-intel/technical.ts`): Cloudflare 403/429/challenges become one `crawler_blocked` warning
    instead of 1,053 errors; the AI crawler check says "can't verify" for refusals seen from the cluster.
  - Stuck drafts (`seo-intel/stuck-drafts.ts`, `internal-server.ts`, `orchestrate.ts`, seo-agent `runs.py`,
    `webapp.py`, `flows/weekly.py`): the agent's minute sweep releases drafts left `generating` with no run (the 21 in
    production on the first sweep after deploy); failed kickoffs and stopped weekly runs release their drafts.
  - GA4 (`seo-intel/jobs.ts`, `queries.ts`, status UI, `health.ts`): an empty sync is flagged `no_data`, naming the GA4
    measurement ID setting when it is empty.
  - SEO titles (`content/import.ts`, `seo-intel/handoff.ts`, `publish.ts`, `seo-agent/callbacks.ts`, the Editorial
    crew's output, `NewArticleReview.tsx`): import and push carry `seoTitle`/`seoDescription`; the crew proposes an
    SEO title that fills an empty one.
  - Sitemaps, feeds and llms.txt (`lib/seo/*`, `config/redirects.ts`) leave out redirected and gone addresses.
  - Admin MCP (`callbacks-v4.ts`, `seo-intel/keywords.ts`, `dataforseo.ts`, seo-agent `seo_data.py`, `mcp/admin.py`):
    `cannibalization` and `gaps` views return their own data with paging, gap rows carry DataForSEO numbers, tracked
    keywords return 10 Google results; MCP limits under 10 no longer turn into 50.
  - Docs: `docs/seo/DECISIONS.md` D-172, `MCP.md`, `OPERATIONS.md`, `FLOWS.md`, `CREWS.md`, `MANUAL_SETUP.md`,
    `ARCHITECTURE.md`, `docs/EDITOR.md`, `CONTENT_MODEL.md`, `SEO_ANALYTICS_ADS.md`; user guide (six lines).
- **Tests.** New: `post-duplicates`, `post-duplicates-ui`, `seo-mcp-keyword-views`, `seo-stuck-drafts`,
  `seo-agent/tests/test_stuck_drafts.py`; extended: technical audit, AI crawlers, sitemap, GA4 sync, importer, push,
  crews, MCP and contract tests. Fixtures that published two posts with one title or description now differ.
- **Commands.** See the pull request for the full runs (tsc, eslint, vitest, pytest, ruff, mypy).
- **Manual steps.**
  - Set the GA4 measurement ID (Admin settings → Integrations → Analytics, ads & consent); GA4 has had no tag since
    about Nov 10.
  - Allow the audit crawler (User-Agent `JithendarSEOAudit`) at Cloudflare, then Scan now.
  - Existing posts keep their missing SEO titles until their `seoTitle`/`seoDescription` are sent (a PATCH of those
    two fields, or Bulk SEO editing); a blanket `--update-live` push would also overwrite body and title of the ~22
    posts where Git and live differ.
  - After deploy, the agent logs `drafts_reconciled` once with about 21.
  - jithendar.com content pushes now fail (409) for a file whose CMS post was renamed or that duplicates a live post.
