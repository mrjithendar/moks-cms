## UI polish, phase 3: homepage and navigation (2026-12-05)

- **Why.** Phase 3 of the UI/UX review: the homepage's first screen, topics and footer.
- **What changed.**
  - Introduction buttons (`components/sections/HomeSections.tsx`): one filled main button; the second is an outlined
    button from `sm` and a text link on phones; the third is always a text link. A phone's first screen now reaches
    "Latest writing" (it was three stacked full-width buttons).
  - "Start here" (`hero.startHere`, schema default `[]`, so saved configurations parse unchanged): up to four
    hand-picked articles beside a left-aligned, text-only introduction from `lg`, where the right half was empty.
    Picked in Appearance → Homepage → Introduction (the hand-picked articles picker, now with a limit and label).
    Unpublished picks drop out; with none, nothing changes. Hidden on phones, where it would push the articles down.
  - Topic cards: fewer than three articles say "New topic" rather than "1 article" (`lib/topic-count.ts`).
  - Footer: a column with more than six links (every topic) takes two grid tracks from `lg`, so its two inner
    columns are no longer squeezed into one track (`components/SiteFooter.tsx`); only while the row fits in four.
- **Not changed.**
  - Email subscription: the CMS has no newsletter service (Appearance → Homepage says so); subscribers, double
    opt-in, unsubscribe and sending are a feature of their own, not polish.
  - Cover styles: each image purpose already has its default look (covers: explainer); mixed looks are per-article
    choices, so the fix is content: one look for covers, and regenerate the ones that differ.
- **Also.** `seo-agent/tests/test_console.py`: the schedules SQL test leaves out the D-170 job flows (master's CI was
  red since #323; separate PR, merged into this branch).
- **Tests.** `tests/ui-polish.test.ts`: topic count labels; `startHere` default for older configurations, at most
  four article paths, no external URLs.
- **Commands.** `npx tsc --noEmit`, eslint on the changed files: pass. `npm test`: 192 files, 2150 passed, 1 skipped. `next build`: pass.
  Screenshots of `/` (desktop 1440, phone 390) with and without "Start here" picks on the seeded database.
