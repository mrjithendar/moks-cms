## Bulk SEO editing in Posts (2026-12-03, owner plan P3, D-123)

- **What changed.** Posts → **Bulk SEO editing** (`/admin/posts/seo`, a link next to New post) is a table of posts
  with their SEO title, meta description and noindex as fields, with the editor's counters, and filters for missing
  SEO title, missing or short meta description (under 70, the SEO checks' minimum), noindex, section and category.
  Authors see their own posts. Save sends the changed rows only to `bulkSeoAction`, which saves each through
  `saveExisting`, the function the editor's Save draft / Update now calls too (`updatePost` with the row's loaded
  version and `incompleteDrafts`): same permission, validation, version check, revision and audit entry. A row that
  fails is reported with its reason (conflict, validation, permission) and keeps its edit in the browser; the others
  are saved. A conflict offers Load latest or Overwrite with mine. The editor's inline limits (SEO title 110; summary
  and meta description 50–160) and counter texts moved to `src/lib/seo/field-limits.ts`; the numbers are unchanged.
- **Files.** `src/app/admin/posts/actions.ts` (`saveExisting`, `bulkSeoAction`), `src/app/admin/posts/seo/page.tsx`
  and `BulkSeo.tsx` (new), `src/app/admin/posts/page.tsx` (link), `src/app/admin/posts/PostEditor.tsx` (counters
  from the shared module), `src/lib/seo/field-limits.ts` (new), `src/lib/user-guide.ts` (Bulk SEO editing),
  `tests/bulk-seo.test.ts` (new), `docs/EDITOR.md`, `docs/seo/DECISIONS.md` (D-123).
- **Tests.** `tests/bulk-seo.test.ts`: a batch with one stale-version row saves the others and reports the stale one
  (revisions and audit entries per saved row, overwrite on the newer version keeps its other fields); a published
  post's too-short SEO title is refused while an incomplete draft saves with warnings; an author cannot edit another
  author's post; no session, a demo account, malformed rows and more than 200 rows refuse the batch; the filters and
  author scoping against PGlite; the rendered page shows the editor's limits and counters.
- **No migration, no setting.** Nothing to do after release.
- **Not covered.** Pages have no bulk SEO view, and the page editor keeps its own copy of the same numbers. Locked posts
  (P16) are not considered yet.
