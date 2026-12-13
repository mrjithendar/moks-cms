## Pause also holds back the handoff cover (D-184 fix, 2026-12-06)

- **Why.** Found after #339: a draft handed off while paused with "also stop writing and images" still requested its
  cover, and a cover a person added did not move a drafted item on until Resume.
- **What changed.** `lib/seo-intel/handoff.ts` holds the cover back while halted; `lib/editorial/pipeline.ts`
  `checkImages(…, { start: false })` while halted (no job, places finished images, moves an item with its cover on);
  `policy.ts` `IMAGES_HELD_NOTE`. Docs: `EDITORIAL_AUTOMATION.md`, D-184.
- **Manual steps.** None.
