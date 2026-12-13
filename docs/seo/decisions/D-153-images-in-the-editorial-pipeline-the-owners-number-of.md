## D-153 Images in the editorial pipeline: the owner's number of article images and infographics, inserted into the draft (2026-12-04)

- **Why.** The brief asks for a featured image, contextual article images and infographics for every generated article:
  through LiteLLM and the background job infrastructure, placed where they fit, validated, with metadata, alt text and
  job references. Exact text and numbers must come from the deterministic renderer, never an image model.
- **Decision.**
  - **Cover.** As before (D-146, handoff.ts), required before validation.
  - **Choice.** After the handoff, the pipeline's image step (`lib/editorial/images.ts`, called from the editorial tick)
    requests the owner's numbers (setting `editorial_images`, Settings → Editorial calendar → Images in drafts; both
    empty = none). It uses the same job types as the editor's one-click buttons (D-147):
    - article images (image_generation_flow, `inlinePrompt` from one section's own text, 3:2) for the longest headed
      sections without a visual;
    - infographics (`createInfographicJob`: the Visual crew drafts the words from the section; `completeInfographicJob`
      checks figures and names against the text) for the section richest in figures, dates and system terms.

    Never two images in one section. Job ids, targets, status and media ids are kept in `brief.images`.
  - **Insertion.** A finished article image (its kept media, with alt text) is placed at the end of its section in the
    draft (`insertAtSectionEnd`, `updatePost` with the post's version). A finished infographic is drawn by the site
    first (`saveInfographic`, as the automation's admin). Only posts in draft or review are touched; a published post
    never is. A version conflict is retried on the next tick; a section that is gone is noted.
  - **Waiting and validation.** The item waits (`article_drafted`, "Waiting for N image jobs") until every image is
    inserted or failed. The publishing checks then validate every image in the body: alt text, stored locally, exists.
    A failed article image or infographic is noted on the `images_generated` step but never blocks publishing; only a
    missing cover does (`image_generation_failed`).
  - **Metadata.** Unchanged homes: `media` (alt, title, caption, dimensions, `ai_generated`), `image_generation`
    (job, attempt), `media_generation_job` (purpose, post, stages). Generation limits (Image generation) apply to the
    automation's requests.
