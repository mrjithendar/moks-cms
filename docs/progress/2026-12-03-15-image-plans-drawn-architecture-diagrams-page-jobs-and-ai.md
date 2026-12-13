## Image plans, drawn architecture diagrams, page jobs and AI labels (2026-12-03, D-143)

- **Why.** Owner brief "Complete image generation review & implementation". The review (docs/MEDIA_GENERATION.md,
  "Review 2026-12-03") found the LiteLLM-only pipeline, Visual crew jobs, review, storage and drawn infographics already
  in place; the gaps were content-aware suggestions, exact technical diagrams, page jobs, telling readers which images
  are AI-made, news images that must not pass for photographs, and metrics.
- **What changed.** 🧭 **Plan images** in the post and page editors (`src/lib/media-gen/plan.ts`, pure, no model):
  suggestions per section with the reason, the skipped sections with theirs, each made in the usual dialog and inserted
  at the end of its section. Infographic layout **Architecture or flow** (stages of named components joined by arrows,
  `checkNames` drops components the article does not name). Jobs for **static pages** (`page_slug`, the crew reads the
  page's text). Purpose **News illustration** (editorial; photographic looks refused). `media.ai_generated` (migration
  `0067_media_ai_generated.sql`, backfilled) and an **“AI-generated” label** on inline images and listing cards
  (Settings → AI & models → AI image labels, `MEDIA_AI_LABEL_OFF`). **Metrics**: `jithendar_media_backend_*` per pod,
  `jithendar_media_job*` / `jithendar_media_ai_generated_*` from the database (docs/OBSERVABILITY.md).
- **Files.** `src/lib/media-gen/{plan,labels}.ts` (new), `jobs.ts`, `callbacks.ts`, `catalog.ts`, `litellm.ts`,
  `service.ts`; `src/lib/infographics/{spec,draft,render}`; `src/components/admin/media-gen/ImagePlanDialog.tsx` (new),
  `editor/BlockEditor.tsx`, `GenerateImageDialog.tsx`, `GenerateInfographicDialog.tsx`, `media-gen/GenerationForm.tsx`;
  `ContentImage.tsx`, `CoverImage.tsx`, `src/lib/content/{db-source,index,load}.ts`, `src/lib/media.ts`,
  `src/lib/metrics.ts`, `src/lib/news/callbacks.ts`, settings (`runtime-settings.ts`, `settings-areas.ts`); tests in
  `tests/image-plans.test.ts`.
- **No agent change.** The crew reads layouts and purposes from the job, so the new layout and purpose need no crew or
  crewconfig change. Migration 0067 runs on deploy (both images unchanged otherwise).
