## D-172 SEO review fixes: duplicates refused at go-live, edge blocks are one warning, stuck drafts released, empty GA4 syncs flagged (2026-12-05)

- **Why.** The owner's DataForSEO-powered SEO review of jithendar.com (2026-12-05), checked against production, found
  three pairs of live duplicate posts, 1,053 of 1,059 audit errors being Cloudflare 403s seen only by the crawler, 21
  drafts stuck in "generating" since Nov 21–30, GA4 data ending Nov 10 while every sync reported success, 1 of 96 posts
  with an SEO title, and two admin MCP keyword views returning the plain keyword list.
- **Duplicate posts.** A post duplicates another when, after `normalizeText` (case, accents, punctuation, spacing),
  their titles (title or SEO title) or meta descriptions (description or SEO description) are equal, and the other is
  published or scheduled and not in the trash. No similarity score, so no threshold (`src/lib/post-duplicates.ts`).
  - Going live (publish, schedule, create as published) is refused with 409 naming the existing address. An admin may
    publish deliberately from the editor ("… this copy anyway", audited as `duplicateOf`); authors and bulk publish
    cannot. Chosen over limiting the check to automated paths, because an admin publish most likely made the second
    copy live.
  - Machines are refused earlier: the API and file pushes (`POST /api/v1/posts`, `PUT …/by-path`) refuse a new draft
    too, and a push to an address that now redirects to a post answers 409 "moved to …". People's drafts only warn.
  - Editing a live post re-checks only a changed title or description, so existing pairs stay editable.
  - Automated publishing (D-148) holds the post (`validation_failed`) instead; it never overrides.
- **Edge blocks in the technical audit.** A 403, a 429 or a Cloudflare challenge on an internal URL is not a broken
  page: one `crawler_blocked` warning per scan (count, answers, sample) replaces the per-page and per-link errors, and
  links on a challenge page are not followed. 404, 410 and 5xx without a challenge stay errors. The AI crawler check
  reports such a refusal from the cluster as "can't verify" (warning for answer engines, info for training crawlers).
  No retry was added: the crawler has none to reuse.
- **Drafts left generating.** The agent's sweep (`FlowRunner.recover`, every minute) calls `POST /drafts/reconcile`,
  which moves an agent-owned draft from `generating` to `generation_failed` when no queued or running flow run names it
  and it has not changed for `SEO_FLOW_TIMEOUT_SECONDS + ORPHAN_STALE_MARGIN_S` (the bound the run sweep already uses).
  A failed kickoff in `requestDraft` releases its draft; a cancelled or timed-out weekly run releases the drafts whose
  child run never started. Legacy drafts (no thread) are out of scope.
- **Empty GA4 syncs.** A GA4 run that reads no landing-page rows stays `succeeded` (a new property may have none) but
  records `errorCode` `no_data` and a warning naming the GA4 measurement ID setting when it is empty; the integration's
  state becomes `no_data` (dashboard, Connections, Site health: degraded) until a sync reads data.
- **SEO titles.** Frontmatter `seoTitle` / `seoDescription` are applied on import and push only when the file sets
  them, so a file without them never clears the CMS's value. The Editorial crew may propose `seo_title` (≤ 60
  characters); it fills `post.seoTitle` only when the post has none, never replacing an editor's.
- **Crawler-facing lists** (sitemap.xml, /sitemap, the news sitemap, feeds, llms.txt) leave out the site folder's
  redirect sources and gone paths. The home entry already equals the home canonical (`https://jithendar.com`): the
  review's trailing-slash finding did not reproduce.
- **Admin MCP keyword views.** `cannibalization` and `gaps` return the admin page's data with paging; gap rows carry the
  head query's DataForSEO volume, difficulty and intent (the parent topic when it has metrics, else the highest-
  impression query that does; null otherwise), and "Asked on site" questions on the first page as untrusted text.
  `get_tracked_keywords` returns every stored Google result (10, not 5), titles as untrusted text.
