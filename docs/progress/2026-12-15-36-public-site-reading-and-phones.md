## Public site: clearer article ending, newsletter higher, search in the phone header (D-333, 2026-12-15)

Phase 2 of the approved UI and UX plan (public site).

- `src/lib/pages/article.tsx`: article ending reordered (sources, corrections, previous/next, Follow and ask, tags,
  Hire me, author, Related reading, comments); pinned "On this page" button (`src/components/TocButton.tsx`).
- `src/components/follow/FollowBox.tsx` (`FollowAndAsk`), `FollowForm.tsx`: one combined box; hidden with nothing to
  offer; no "Or" without an email form. `src/components/ask/*`: inline card only where the corner chat is not shown,
  icon-only corner button on phones, 16px question box, 40px buttons.
- Hire me: `hireMe.articleCta.categories` (schema default, `hireCtaShownFor` in `src/lib/hire-me.ts`), Appearance →
  Hire me field, settings guide row; `/hire-me` shorter with the contact buttons under the headline.
- Home (`HomeSections.tsx`, `ArticleList.tsx`, `TopicGrid.tsx`): box after Latest, tighter phone layout, 4 latest on
  phones, thumbnail rows, card focus ring.
- `PageHeader compact` on listing, About and Search pages; search page `?q=`, suggestions, Ask fallback, phone header
  search button (`NavLinks.tsx`); 404 with recent posts and topics; dark-mode diagrams (`guide/parts.tsx`).
- Tests: `tests/hire-me.test.ts` (category list, empty list, defaults for an old config).
