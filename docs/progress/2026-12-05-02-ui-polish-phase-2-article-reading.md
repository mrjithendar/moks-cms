## UI polish, phase 2: article reading (2026-12-05)

- **Why.** Phase 2 of the UI/UX review: what a reader sees on an article page.
- **What changed.**
  - AI images: the default Infographic look no longer asks for titles, banners or captions it cannot spell (the
    composition is visual groups joined by arrows, and areas are filled with icons, never with lines standing in for
    text); `lib/media-gen/catalog.ts`. For any look without words, the image reviewer is now told "This look has no
    words", so lettering gets the image turned down (`seo-agent/app/crews/visual.py`). Customised presets keep their
    own text.
  - Dark mode: raster images in articles, and covers (`.dim-in-dark`), are dimmed slightly (brightness 0.86) and
    shown at full brightness on hover or focus; SVGs are left alone (`app/globals.css`, `components/CoverImage.tsx`).
  - Covers: the "AI-generated image" pill on cards is a compact "AI" mark with a spark icon; the full label stays
    for screen readers and as its tooltip.
  - Author photo: an author profile shows its account picture (Better Auth `user.image`, the same rules as
    `UserAvatar`: `/media/…` or Google and GitHub avatars) in the byline, author card, author page and the home
    page's editor card, and in Person JSON-LD (`lib/content/db-source.ts`, `schema.ts`, `seo/jsonld.ts`).
  - Section links: every h2/h3 with an id gets a "#" link (shown on hover or focus, faint on touch screens);
    `lib/mdx/headings.ts` `headingAnchors()`, after the table of contents is collected, so contents stay clean.
  - Reading progress: a 3px bar under the header fills as the article body is read (`components/ReadingProgress.tsx`,
    decorative, hidden in print and from assistive technology, not on previews).
  - Contents on mobile and series next/previous already existed: nothing to add.
- **Tests.** `tests/ui-polish.test.ts`: section links (exact HTML, clean contents, no h4 links), author photo in
  JSON-LD (only allowed hosts, absolute URL). `tests/media-generation.test.ts`: the Infographic avoid list.
  `seo-agent/tests/test_media_flow.py`: the no-words rule only for looks without words.
- **Commands.** `npx tsc --noEmit`: pass. eslint on the changed files: pass. `npm test`: 2139 passed, 1 skipped.
  seo-agent `pytest`: 927 passed, 20 skipped; `ruff check`, `mypy`: pass. `next build`: pass. Screenshots of
  `/blog/e2e-ingress-tls` (light, dark, mobile) and `/authors/e2e-admin` on the seeded database.
