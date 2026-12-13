## Images in the editorial pipeline: article images and infographics in calendar drafts (2026-12-04, D-153)

- **What changed.**
  - Besides the cover, a calendar draft gets the owner's number of article images (from a section's own text, 3:2)
    and infographics (Visual crew draft, drawn by the site), placed at the end of their sections in the draft.
  - The pipeline waits for them, then validates every image with the publishing checks. A failed one is noted but
    never blocks; only a missing cover does.
  - New section Settings → Editorial calendar → Images in drafts.
- **Files.**
  - Library: `src/lib/editorial/{images,pipeline}.ts`.
  - API: `src/app/api/admin/editorial/images/route.ts`.
  - Settings UI: `src/app/admin/settings/sections/draft-images.tsx`, `src/components/editorial/DraftImagesCard.tsx`,
    `src/lib/settings-areas.ts`.
  - Guide: `src/lib/user-guide{,-settings}.ts`.
  - Tests: `tests/editorial-images.test.ts`.
- **Manual steps.** Set the numbers in Images in drafts if wanted (both empty = none).
