## UI polish, phase 5: shorter settings pages (2026-12-05)

- **Why.** Phase 5 of the UI/UX review: the long settings pages showed every row and every rarely changed block at
  full length, so what needs attention was below the fold.
- **What changed.**
  - Integrations directory (`components/admin/IntegrationDirectory.tsx`): with some services set up and others not,
    it lists those that are connected or need attention, says "Only those are listed below.", and ends with "N not set
    up and M not available are hidden. Show all". The other rows stay in the markup (`hidden`), so every
    `#integration-…` and group address still has its target: such an address shows all and scrolls to it. Filtering
    or searching always covers everything; with nothing set up, everything is listed as before.
  - AI & SEO → Robots.txt & AI crawlers (`RobotsSettings.tsx`): the 12-row table is "Per-crawler exceptions (none
    set)", folded until one is set (then open, "(2 set)"); the robots.txt preview is "Preview robots.txt", folded.
    Folded fields are still in the form, so saving keeps them.
  - Editorial calendar → Settings → Article generation: on Image & video generation, "Adding or changing a model"
    and "Style presets (N offered, M off)" are folded. Generation limits (`RuntimeSettings` `fold`, only for that
    group) shows "Show the N settings (all at their defaults)" while every limit is at its default; once one is set
    the form is always open, so a value in effect is never hidden.
- **Not changed.** The other sections of Article generation (research checks, AI & drafts, images in drafts, labels,
  alt text): short, or changed often enough to stay open.
