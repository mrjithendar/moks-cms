## Generate is one prompt box again, 16:9, as the covers of November (2026-12-04, D-146)

- **Why.** The owner was not satisfied with recent images and wanted no bunch of options. Same model as in November;
  the difference was the prompt (section headings and a labelled look since 12-01) and the 3:2 size.
- **What changed.** The editors' Generate dialog is one prompt box (title + summary + plain style line, as before D-112)
  and Generate; one 16:9 image, as written, no preset or review. The automatic cover of a calendar draft sends the same.
  Gemini aliases get LiteLLM's exact 16:9 size (1376x768). The Featured image panel no longer offers an infographic
  cover. Media → Generate keeps every option.
- **Files.** `src/lib/media-gen/simple.ts` (new), `GenerateImageDialog.tsx`, `CoverImagePicker.tsx`,
  `src/lib/media-gen/capabilities.ts`, `src/lib/seo-intel/handoff.ts`; tests in `tests/image-plans.test.ts`,
  `tests/infographics.test.ts`, `tests/unified-news-calendar.test.ts`; docs MEDIA_GENERATION, user guide.
