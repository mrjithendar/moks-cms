## Live SEO and readability analysis in the post editor (2026-12-03, owner plan P14, D-134)

- **What changed.** (1) The content audit's checks are now pure rule functions in `src/lib/seo-intel/article-rules.ts`
  (no server-only imports), run by the post-publish audit (`audit-article.ts`, unchanged output: tested against a
  frozen copy of the old code) and by the editor. (2) The post editor has a **SEO & readability** panel: an optional
  **focus keyphrase** (new column `post.focus_keyphrase`, migration 0057; checked in the title, SEO title, meta
  description, slug, first paragraph and a subheading; no density) and a live checklist: the audit's own checks (title
  and description length, one H1, heading order, alt text, internal links, cover image), external links, and
  readability on the prose only (sentences over 20 words, paragraphs over 150 words, 300 words without a subheading,
  passive voice share, Flesch reading ease). Debounced 500 ms and run in an idle callback; the module loads lazily.
  (3) **Publish / Schedule** open a pre-publish checklist dialog; it only warns (*Publish anyway* always proceeds) and
  replaces the browser confirm before scheduling. Update on a published post is unchanged.
- **Files.** New: `src/lib/seo-intel/{article-rules,prose,live-analysis}.ts`,
  `src/components/admin/editor/{SeoAnalysis.tsx,useLiveAnalysis.ts}`, `src/db/migrations/0057_post_focus_keyphrase.sql`,
  `src/db/rollback/0057_post_focus_keyphrase.down.sql`, `docs/seo/LIVE_ANALYSIS.md`,
  `tests/live-seo-analysis.test.ts`, `tests/live-seo-analysis-ui.test.tsx`,
  `tests/fixtures/audit/audit-article-before-d134.ts`. Changed: `src/lib/seo-intel/audit-article.ts`,
  `src/app/admin/posts/PostEditor.tsx`, `src/db/schema.ts`, `src/lib/{posts,post-form}.ts`,
  `src/lib/seo/field-limits.ts`, `src/app/api/v1/_lib.ts`, `src/lib/user-guide.ts` (guide + FAQ). Docs: EDITOR,
  seo/ARCHITECTURE, seo/LIVE_ANALYSIS, D-134.
- **Commands (local, Node 26).** `vitest run --maxWorkers=2` (full suite, after rebasing on master 9dc2dc4): 170 files
  passed, 1 skipped; 1899 tests passed, 1 skipped. New: `tests/live-seo-analysis.test.ts` (19) and
  `tests/live-seo-analysis-ui.test.tsx` (6). `npm run typecheck`: pass. `npm run lint`: 0 errors (6 existing warnings in
  `src/lib/reports/`). `npm run build`: not run locally (CI builds the image).
- **Open issues / next.** The page editor has no panel (the plan names the post editor). The server audit could show
  the editor rules as unscored notes later.
- **Manual steps.** None. Migration 0057 is additive (nullable column) and runs on deploy.
