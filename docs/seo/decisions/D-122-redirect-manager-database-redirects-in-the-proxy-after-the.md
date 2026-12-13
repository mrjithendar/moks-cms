## D-122 Redirect manager: database redirects in the proxy, after the site folder's rules, live content first (plan P2, 2026-12-03)

- **Why.** The `redirect` table only held slug changes (`recordRedirect`), with no admin screen: an old address from
  another site, or a page removed for good, needed a database insert or a change in the site repository. The owner's
  plan (gap 1) asked for a page to list, search, add, edit and delete redirects, show the file-based ones read-only,
  validate saves, count hits, offer 410 Gone per row and audit every change.
- **Where requests are answered.** Before this, database redirects were looked up only by three pages after they found
  no content (`/[page]`, `/<collection>/<slug>`, `/category/<slug>`), so an arbitrary old path could not redirect and a
  page cannot answer 410 at all. The proxy (`src/proxy.ts`) now answers database rows too, from a per-process copy of
  the table (`src/lib/redirects.ts`: one small query, kept 30 s and refreshed in the background like the maintenance
  switch; dropped at once on a `redirects` or `content` cache-bus message, so every replica follows a change within
  about a second). The pages' own lookup stays as a fallback.
- **Precedence (today's order kept).** 1. `config/gone.json` (410), 2. `config/redirects.json` (308), 3. a database row
  (308, or 410 for a Gone row), 4. the trailing-slash rule, 5. the app. A database row applies only while nothing is
  live at its path (`src/lib/live-paths.ts`: a published post, a page, a category, a tag with posts, an author, a route
  of the app, a file in public/), which is exactly what happened before, when only a page with no content looked the
  row up. A staff member with the preview cookie is left to the pages, as before. `/admin`, `/api` and `/_next` are
  never looked up.
- **Validation** (`src/lib/redirect-manager.ts`, so a later REST API reuses it): the source is a path of this site
  (an absolute address of this site is turned into its path), without query string; no redirect from a live address;
  none where the site folder already has a rule (it would never answer); the target is a path unless "External target"
  is ticked (then http(s) only, no credentials); no loops; no chains: a target that already redirects (in the table or
  the site folder) is followed to its end, and rows that pointed at the source are re-pointed to the new target, as
  `recordRedirect` does. A Gone row has no target (`to_path` is ''), no redirect may end at one, and marking a path
  Gone while others redirect to it is refused.
- **Hits.** Counted in memory by the proxy and written every 10 s as one `hits = hits + n` per row; a failed write is
  logged and the counts dropped. The redirect response never waits for the database.
- **Audit.** `redirect.create`, `redirect.update` (with `previousFrom` when the source changed, and the re-pointed
  rows), `redirect.delete`, severity notice, in the same transaction as the change; they are in the audit log's
  "Posts, pages & comments" filter.
- **Menu.** AI & SEO → Authority & health → Redirects (`/admin/redirects`), admin-only like its neighbours. The page
  itself does not need the SEO agent; its menu entry follows the module like the rest of the group.
- **Migration 0049** adds `gone`, `hits`, `last_hit_at`, `updated_at`, `created_by` (constant defaults, no rewrite).
  `to_path` stays NOT NULL so a replica still running the previous release reads a Gone row as "no redirect".
