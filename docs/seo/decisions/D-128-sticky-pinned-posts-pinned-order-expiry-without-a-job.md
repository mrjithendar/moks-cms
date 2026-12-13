## D-128 Sticky (pinned) posts: pinned order, expiry without a job, listings only (owner plan, gap 18 part 1)

- **What.** A post has `pinned_at` (when it was pinned; null = not pinned) and an optional `pinned_until` (migration
  `0062_sticky_posts.sql`). The post editor's Status & publishing panel has **Pin to the top** and **Pinned until**;
  they save through `updatePost`/`createPost` like every field (permission, version check, revision, audit). The API
  writes `pinned`/`pinnedUntil` and reads `pinnedAt`/`pinnedUntil`.
- **Pinned order = most recently pinned first** (`pinned_at` descending, then newest published, then slug). Chosen
  over an explicit order column: no extra UI, and pinning a post puts it on top, which is what pinning usually means.
  A pin in force keeps its time on later saves, so editing a pinned post never moves it; a new pin, or a renewed one
  (after it ended), takes the time of that save.
- **Only admins pin, unpin or change the end** (WordPress likewise needs `edit_others_posts` for sticky): pinned posts
  lead the homepage and listings with everyone's posts. Authors see the pin read-only; their saves send it back
  unchanged and pass; a changed pin from an author is refused (403). Saves that do not send the fields (bulk actions,
  AI drafts, MDX pushes) keep the pin. A duplicate is not pinned.
- **Expiry needs no job.** A pin counts only while `pinned_until` is empty or later than now, compared as UTC instants
  when a listing renders (`pinActive`). The ISR page refresh (300 s) and Cloudflare's copy bound how long an ended pin
  can still show. A new end must be in the future; a stored end that has passed never blocks a save.
- **Listings only, in the data layer.** `pinnedFirst()` (`src/lib/content/pins.ts`) is applied by the listing queries
  (`src/lib/pages/listings.ts`: collection and category listings, `homeListing()` for the homepage's Latest and
  Projects sections, capped per list). It returns a reordering of the same list, so pagination on it shows each post
  exactly once and page boundaries are fixed: pinned posts take the first slots of page 1 and leave the date-ordered
  remainder. `getPublishedContent()` stays newest first, so feeds, sitemaps, the news sitemap, `llms.txt`, search,
  related reading, tag and author pages keep date order. The category "Start here" row is computed from date order.
- **Settings (Appearance → Blog & articles → Pinned posts).** `blog.listing.maxPinned`: empty (null) = every pinned
  post first, the owner's rule for numbers; pinned posts past it stay in their date position; 0 lists everything by
  date without unpinning. `blog.listing.showPinnedLabel`: a "Pinned" label on the cards moved to the top, off by
  default.
- **Cache.** A pin change on a live post queues the usual Cloudflare purge of the post's listings (home, collection,
  category, tag and author pages, every page number) but no IndexNow ping and no moks-rag sync: nothing readers or
  search engines index changed.
- **Not done.** MDX files cannot pin (not frontmatter). No "Pinned" filter in Admin → Posts; the list marks pinned posts
  under their status.
