## AI-suggested SEO title and meta description in the post and page editors (2026-12-03, owner plan P11, D-131)

- **First check.** The editors (`PostEditor.tsx`, `PageEditor.tsx`, `EditorChrome.tsx` and their actions) had no way
  to generate either field; the nearest was the post's Search insights page, whose "Generate proposals" can store up
  to three LLM search titles and one meta description for an admin to accept into the working copy. Pages had nothing.
- **What changed.** ✨ Suggest title / ✨ Suggest description under the two fields (sidebar → Search appearance) of both
  editors. A model suggests up to three options from the title, summary and body in the editor (unsaved edits
  included), the field's current text and, once saved, the page's top Search Console queries (28 days), following the
  SEO agent's style guide (`seo-intel/style-guide.ts`). Five candidates come back as structured output; options outside
  the editor's limits (`seo/field-limits.ts`), repeats, or with a number or year the article does not state
  (`figuresMissing`, the infographics' rule) are dropped; when none survive the model is asked once more with the
  reasons. **Use** fills the field; nothing is saved until Save/Update. One call through `modelJson` on the site's key
  and the fast alias (`seo_llm_usage` purpose `seo_meta_suggest`, log line, metric); the key's and team's budget is
  read from `/key/info` first and `budget_exceeded` is treated the same. The buttons are disabled with the reason when
  LiteLLM is not configured or the budget is used up. Same permission as editing; 30 suggestions per person per 10
  minutes. No migration, no new setting.
- **Files.** `src/lib/seo/meta-suggest.ts`, `src/lib/seo/meta-suggest-rules.ts`, `src/app/admin/_actions/seo-suggest.ts`,
  `src/components/admin/editor/SeoSuggest.tsx` (new); `src/app/admin/posts/PostEditor.tsx`,
  `src/app/admin/pages/PageEditor.tsx`, `src/lib/seo-intel/drafts.ts` (`topQueriesFor` exported),
  `src/lib/infographics/spec.ts` (`figuresMissing`), `src/lib/user-guide.ts` (entry "Suggest an SEO title or meta
  description"); `tests/seo-meta-suggest.test.ts`, `tests/seo-meta-suggest-ui.test.tsx` (new). Docs: D-131,
  `docs/EDITOR.md`, `docs/LLM_GATEWAY.md`.
- **Verified locally** (2026-12-03): `vitest run --maxWorkers=2` 170 files passed, 1 skipped; 1,894 tests passed,
  1 skipped (new: `tests/seo-meta-suggest.test.ts` 15, `tests/seo-meta-suggest-ui.test.tsx` 5); `npm run lint` 0
  errors (master's 6 warnings); `npm run typecheck` passes. `npm run build` **not run** locally (CI's image job
  builds it); no real model was called (a LiteLLM stand-in in the tests) and the buttons were not looked at in a browser.
- **Manual steps.** None. The buttons work once LiteLLM is configured and the fast alias is allowed for the site's key.
