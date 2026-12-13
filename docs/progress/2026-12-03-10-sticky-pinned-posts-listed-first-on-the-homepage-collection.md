## Sticky (pinned) posts: listed first on the homepage, collection and category pages (2026-12-03, owner plan P8, gap 18 part 1, D-128)

- **What changed.** (1) Posts can be **pinned** (migration `0062_sticky_posts.sql`: `post.pinned_at`, null = not
  pinned, and an optional `post.pinned_until`). The editor's Status & publishing panel has **Pin to the top** and
  **Pinned until** (IST); they save through the normal path (version check, revision, audit `pin`). Only admins change
  a pin; authors see it read-only and their saves keep it; saves that do not send the fields keep it; a duplicate is
  not pinned. The REST API writes `pinned`/`pinnedUntil` and reads `pinnedAt`/`pinnedUntil`. (2) **Pinned order** is
  most recently pinned first; a pin in force keeps its time on later saves. (3) A pin whose end has passed counts as
  not pinned at once (UTC, when a page renders): no job. (4) **Listing data layer**: `pinnedFirst()`
  (`src/lib/content/pins.ts`) is applied by `collectionListing`, `categoryListing` and the new `homeListing` (homepage
  Latest and Projects sections) in `src/lib/pages/listings.ts`. It reorders the same list, so pagination on it shows
  each post once and page boundaries are fixed. `getPublishedContent()` stays newest first: feeds, sitemaps, the news
  sitemap, `llms.txt`, search, related reading, tag and author pages keep date order. (5) Appearance → Blog & articles
  → **Pinned posts**: "Pinned posts at the top (at most)" (`blog.listing.maxPinned`, empty = no limit, 0 = date order)
  and "“Pinned” label on cards" (`blog.listing.showPinnedLabel`, off). (6) A pin change on a live post purges
  Cloudflare's copies of its listings, without an IndexNow ping or a moks-rag sync. Posts shows "Pinned", "Pinned
  until …" or "Pin ended …" under the status.
- **Files.** `src/db/migrations/0062_sticky_posts.sql`, `src/db/rollback/0062_sticky_posts.down.sql`,
  `src/db/schema.ts`, `src/lib/content/{pins (new),load,db-source,index}.ts`, `src/lib/pages/listings.ts`,
  `src/components/sections/HomeSections.tsx`, `src/components/{ArticleList,ContentTypeBadge}.tsx`,
  `src/lib/site-config/schema.ts`, `src/app/admin/appearance/{fields,panels}.tsx`, `src/lib/posts.ts`,
  `src/lib/post-form.ts`, `src/app/admin/posts/{PostEditor,BulkPosts,page}.tsx`,
  `src/app/admin/posts/{[id],new}/page.tsx`, `src/app/api/v1/_lib.ts`, `src/lib/user-guide.ts` (Pinned (sticky)
  posts), `src/lib/user-guide-settings.ts`; `tests/sticky-posts.test.tsx` (new). Docs: `docs/seo/DECISIONS.md`
  (D-128), `docs/EDITOR.md`, `docs/APPEARANCE.md`, `docs/CONTENT_MODEL.md`, `docs/settings/admin-ui.md`.
- **Commands.** `vitest run --maxWorkers=2` (whole suite, Node 26, PGlite, rebased on master): 167 files passed, 1
  skipped; 1,860 tests passed, 1 skipped (`tests/sticky-posts.test.tsx`: 16). `npm run lint`: 0 errors (6 old warnings
  in `src/lib/reports/`). `npm run typecheck`: clean. `next build` not run locally (CI's image job builds it).
- **Not covered.** Only RSS feeds exist (no Atom or JSON feed to keep in date order). MDX files cannot pin. No
  "Pinned" filter in Admin → Posts.
- **After release (owner).** Nothing required: the migration runs on start, nothing is pinned and the cap is empty.
  Pin posts in the editor; set Appearance → Blog & articles → Pinned posts if you want a cap or the label, then
  Publish the appearance draft.
