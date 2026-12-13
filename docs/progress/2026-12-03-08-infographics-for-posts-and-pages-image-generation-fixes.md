## Infographics for posts and pages; image generation fixes (2026-12-03, D-141)

- **What changed.** (1) **Infographics**, drawn by the site (next/og: Satori + Resvg) from structured text, never by an
  image model: five layouts (key numbers, process, comparison, timeline, checklist), three shapes, light/dark. In the
  post and page editors: 📊 in the toolbar and Insert → *Infographic* (inline) and *Make an infographic cover*. Optional
  **✨ Draft from the text** (LiteLLM text call, `media_infographic` usage rows); any drafted item with a figure the
  article does not contain is dropped and listed. The author edits every field and previews; saving stores the PNG with
  alt text from the items, the full text equivalent in the description and tags `infographic` + layout (audit
  `media.infographic`). Works without LiteLLM ("Start blank"). (2) **Visual crew:** a label dropped by `checked_labels`
  but still quoted in the prompt is now a prompt problem (one rewrite, then `drop_quoted`). (3) **Media flow:** the
  reviewer's image copy is reused by the librarian. (4) **Generation form:** changing the purpose switches to its default
  look unless the author chose another (`withPurpose`). (5) **Block editor:** Generate from the image picker passes the
  section hint (an illustration, not a cover). (6) **Pages:** the cover prompt includes the page's summary and section
  headings. (7) The image model's "Infographic" purpose points to the exact-text infographic.
- **Files.** New: `src/lib/infographics/{spec,render,draft,service}.ts(x)`,
  `src/components/admin/GenerateInfographicDialog.tsx`, `src/app/api/admin/media-gen/infographics/{route,draft/route,preview/route}.ts`,
  `tests/infographics.test.ts`. Changed: `src/components/admin/{GenerateImageDialog,CoverImagePicker}.tsx`,
  `src/components/admin/editor/BlockEditor.tsx`, `src/components/admin/media-gen/GenerationForm.tsx`,
  `src/app/admin/media/generate/Workspace.tsx`, `src/app/admin/{posts/PostEditor,pages/PageEditor}.tsx`,
  `src/lib/media-gen/{options,catalog}.ts`, `src/lib/user-guide.ts` (Infographics), `seo-agent/app/crews/visual.py`,
  `seo-agent/app/flows/media.py`, `seo-agent/tests/test_media_flow.py`. Docs: MEDIA_GENERATION (Infographics), D-141.
- **Commands (local, sandboxed).** `npm run typecheck`: pass. `eslint .`: 0 errors (6 existing warnings in
  `src/lib/reports/`). `vitest run --maxWorkers=4`: 130 files passed, 33 failed; the same 33 files fail identically on an
  untouched `origin/master` checkout in this sandbox (site files, network, PGlite data dir), so none is from this change;
  `tests/infographics.test.ts` 11/11, `media-generation`, `media-alt-text`, `user-guide` pass. `pytest
  seo-agent/tests/test_media_flow.py`: 26 passed (`test_news_ml.py` has 2 failures that also fail on master).
  `npm run build`: **not run** (the review worktree links `node_modules` from another folder, which Turbopack refuses;
  CI builds the PR).
- **Open issues / next.** Infographics in Media → Generate (editors only for now); a bold font for the renderer (only
  Geist Regular ships with next/og); non-Latin text needs a font fetch at render time. Not changed (owner decision, cost
  or provider compatibility): a default 16:9 image size, `MEDIA_IMAGE_MAX_ATTEMPTS` default.
- **Manual steps.** None. Drafting uses the existing LiteLLM key and budget; infographics need media storage (R2).
