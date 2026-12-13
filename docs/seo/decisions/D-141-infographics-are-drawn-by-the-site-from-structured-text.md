## D-141 Infographics are drawn by the site from structured text, never by an image model (2026-12-03)

- **What.** Posts and pages can get infographics, inline (editor: 📊 in the toolbar, or Insert → *Infographic*) or as
  the cover (*Make an infographic cover*). Five layouts (key numbers, process, comparison, timeline, checklist), three
  shapes (16:9, 4:5, 1:1), light or dark. Code: `src/lib/infographics/` (spec, render, draft, service),
  `src/components/admin/GenerateInfographicDialog.tsx`, `/api/admin/media-gen/infographics{,/draft,/preview}`.
- **Why not the image model.** A technology research publication's infographic is its numbers and names. Diffusion
  models misspell labels and invent figures (the reviewer's "labels" checks in the Visual crew exist because of it), so
  the text is never theirs: the web app draws the spec with next/og (Satori + Resvg), the renderer the social cards
  already use. No new dependency, no network call, deterministic output.
- **AI drafts, the author decides.** "Draft from the text" is one LiteLLM text call (`media_infographic`, logged in
  `seo_llm_usage`, counted against the site key's budget, 20 per author per 10 minutes). The model only selects and
  condenses; every figure in an item must appear in the article (`checkFigures`, thousands separators ignored, a number
  inside a longer one not counted) or the item is dropped and the author is told. The author edits every word and
  previews before anything is stored. Without LiteLLM the author starts blank: the feature then needs storage only.
- **Accessibility.** The alt text is written from the items (`altFor`, ≤300 characters); the whole content is kept as a
  text equivalent in the media item's description, which also says it was drawn by the site, not AI-drawn.
- **Limits.** Only the default font (Geist Regular, bundled with next/og); hierarchy is size and colour, not weight.
  Non-Latin characters or emoji in the text make next/og fetch a font at render time; without egress they render blank.
