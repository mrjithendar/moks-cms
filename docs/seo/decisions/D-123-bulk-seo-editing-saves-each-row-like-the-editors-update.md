## D-123 Bulk SEO editing saves each row like the editor's Update (owner plan P3, 2026-12-03)

- **What.** Posts → Bulk SEO editing (`/admin/posts/seo`) is a table of posts with their SEO title, meta description
  and noindex as fields that can be changed in place, filtered by missing SEO title, missing or short meta description,
  noindex, section and category. Save sends the changed rows only.
- **One save path.** `bulkSeoAction` (`src/app/admin/posts/actions.ts`) saves each row through `saveExisting`, the
  same function the editor's Save draft / Update now calls (`updatePost` with the row's loaded version and
  `incompleteDrafts`). So a bulk edit gets the editor's permission check (authors only their own posts), the same
  validation (a published post's SEO title 10–110 characters, meta description 50–160; an incomplete draft is saved
  with what to fix), the optimistic version check, and one transaction with a revision and an audit entry. There is no
  second save path. The patch holds only the three SEO fields, so a row's other fields keep their stored values.
- **Rows fail on their own.** A row that fails (a newer save elsewhere, an invalid value, no permission) is reported
  with its reason; the other rows are still saved. The browser keeps the failed rows' edits. A version conflict offers
  Load latest or Overwrite with mine, as the editor does; overwriting replaces only the SEO fields of the newer version.
  A batch holds at most 200 rows, the same cap as the list's bulk status actions.
- **"Short" is the SEO checks' number.** The editor's counter says 50–160 and validation refuses less than 50 on
  anything but a draft, so on published posts a description under 50 cannot exist. The filter instead uses the
  minimum the SEO checks flag: `DESCRIPTION_CHARS.min` (70) in `src/lib/seo-intel/technical.ts`, the same 70 the
  article audit calls short. "Missing" is a post with no meta description of its own (the summary is used).
- **One set of counters.** The numbers the post editor used inline (SEO title 110; summary and meta description
  50–160) and its counter texts are in `src/lib/seo/field-limits.ts`, read by the editor and the bulk view. The numbers
  did not change. The page editor still has its own copy.
- **Not done.** Post locking (P16) will decide what a locked post does here. The view edits posts only, not pages.
