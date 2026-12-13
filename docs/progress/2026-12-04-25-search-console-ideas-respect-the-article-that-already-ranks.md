## Search Console ideas respect the article that already ranks (D-163, 2026-12-04)

- **Why.** The source of the "Next.js vs Traefik" idea: content ideas took every page-two Search Console query as
  new-article demand without looking at which page ranks; the content-gap rule judged "loosely about" from an
  article's title and tags only. PR 3 of the topic validation plan.
- **What changed.** `articleCoversQuery` in `rules.ts`. Content ideas leave out a page-two query whose ranking page is an
  article that already answers it. The content-gap rule no longer calls such a query a gap.
- **Files.** `src/lib/seo-intel/rules.ts`, `src/lib/seo-intel/promotion/store.ts`, `tests/seo-intel-recs.test.ts`,
  `tests/seo-promotion.test.ts`, `docs/seo/DECISIONS.md`.
- **Manual steps.** None.
