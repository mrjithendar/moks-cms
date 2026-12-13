## D-143 Image plans from the text, drawn architecture diagrams, page jobs and "AI-generated" labels (2026-12-03)

- **Why.** Owner brief "MOKS-CMS – Complete image generation review & implementation". The review found LiteLLM already
  the only image gateway (D-110/D-112), jobs on the Visual crew with review and alt text from the image, the media
  library on R2 with usage tracking, and drawn infographics (D-141/D-142). Missing: content-aware suggestions of where
  images help, exact technical diagrams, jobs for static pages, a reader-facing distinction of AI images (news
  especially), and metrics for the generation queue.
- **Plan images = analysis in code, generation in the existing dialogs.** `src/lib/media-gen/plan.ts` reads the
  Markdown's top-level sections and suggests at most one visual per section, from structure the text has: system
  terms + an architecture heading (or many terms) → a drawn **architecture** diagram; numbered steps → process;
  a comparing heading → comparison; dates/versions → timeline; figures → key numbers; a long plain section → one AI
  illustration (News illustration for news). It skips short sections, sections with a visual or a table, a second
  drawing of the same layout, adjacent illustrations, and more than about one visual per 350 words (existing visuals
  count). A cover is suggested only when there is none: nothing replaces an image the author chose. No model is called
  for the plan: it is free, instant, testable and explains every skip; the prompt work stays the Visual crew's when a
  suggestion is generated. Chosen over a crew "planner" agent, which would cost a run per opening, change the crew
  (crewconfig drift) and still need these rules to stop it suggesting filler.
- **Placement.** A result goes at the end of its section, found by heading text and level (the n-th such heading),
  else by position, in the visual editor (top-level blocks) and in Markdown mode (`insertAtSectionEnd`). Nothing
  changes until the author accepts the image (alt text included) and saves.
- **Architecture diagrams are drawn, not generated** (D-141's renderer): layout `architecture`, items = stages, value =
  components (comma-separated, ≤ 4 boxes), detail = a note; arrows between stages (inline SVG). A drafted diagram keeps
  only components the article names (`checkNames`), like the labelled cover's `checked_labels`. Mermaid/SVG export
  was not added: Mermaid needs a browser to lay out, and the spec is already the editable source.
- **Pages.** `media_generation_job.page_slug` (no foreign key, so a renamed page keeps its history); the crew's article
  is the page's title, description and text. A job is for a post or a page, never both.
- **News.** Purpose `news` ("News illustration", Editorial look, guidance: never a photograph of a real event or
  person). The Photorealistic and Cinematic looks are refused for it.
- **Labels.** `media.ai_generated` (migration `0067`, backfilled from `image_generation` and the "AI-generated image (…)"
  description line both writers use) is set when a generation is kept or the news desk stores an AI cover. Readers see
  a small "AI-generated" label on such images inline (`ContentImage`) and on listing cards (`Article.coverAiLabel`);
  drawn infographics and uploads are never labelled. On by default (a reader's cue, not a watermark); Settings → AI &
  models → AI image labels (`MEDIA_AI_LABEL_OFF`) switches it off.
- **Metrics.** Per pod: `jithendar_media_backend_requests_total{endpoint,outcome}` and
  `…_request_duration_seconds{endpoint}` around every LiteLLM media call. From the database: active jobs, the last 24
  hours by status, failures by code, queue wait and run time (avg/max), restarts, extra attempts, LiteLLM's cost, and
  the AI-generated files and bytes kept. No prompt, key, user or job id in a label.
- **Already in place, unchanged.** Every generation is a background job run as its own flow-run pod (D-114) from the
  crews image, which is already on Ubuntu 26.04 (`seo-agent/Dockerfile`); CPU and memory come from the deployment's pod
  template, concurrency from `FLOW_MAX_CONCURRENT` and the media limits, with cancel, restart-on-silence, dedupe and
  attempts as before (D-112).
- **Not done, on purpose.** Generating several suggestions in one go: the owner's rule is one image at a time, and the
  per-author concurrency limit applies. Mermaid rendering and SVG export (above).
