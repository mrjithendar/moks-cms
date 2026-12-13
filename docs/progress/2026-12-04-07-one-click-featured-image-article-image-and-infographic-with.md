## One-click featured image, article image and infographic, with stages, metrics and one trace per job (2026-12-04, D-147)

- **What changed.** Featured image: one click (✨ Generate featured image), 16:9, title + summary + topics. Editor
  toolbar: one **✨ AI image** → Article image (one click, 3:2, the section at the cursor, inserted where the cursor was)
  or Infographic (drafts at once). A status card with real stages, elapsed time, Cancel / Try again / Regenerate /
  Dismiss and approval. Removed from the editor: the Generate image and video dialogs, the separate generate buttons
  and Plan images. Job types and stages on every job; structured job log lines; `moks_media_*` metrics; the agent
  continues the kickoff's trace in the run's pod.
- **Files.** `src/lib/media-gen/{job-types,job-log}.ts` (new), `simple.ts`, `plan.ts`, `jobs.ts`, `service.ts`,
  `litellm.ts`, `options.ts`; `src/lib/{metrics,tracing-config}.ts`, `src/lib/seo-agent/client.ts`,
  `src/lib/infographics/{jobs,service}.ts`; `src/components/admin/media-gen/{MediaJobCard,generate-options}.tsx|ts` (new),
  `CoverImagePicker.tsx`, `editor/BlockEditor.tsx`, `GenerateInfographicDialog.tsx`; route
  `api/admin/media-gen/outputs/[id]/used`; seo-agent `app/{tracing,runs,main}.py`; tests `tests/image-plans.test.ts`,
  `tests/tracing-config.test.ts`, `seo-agent/tests/test_observability.py`.
- **Elsewhere.** mrjithendar/monitoring: dashboard `jithendar-com-ai-media`. k8s-deployments: alerts `moks-cms-media`.
- **After deploy.** Both images (website and crews) change; no migration.
