## Unpublishing a calendar article sends it back to Validated (D-291, KAN-128, 2026-12-14)

- `src/lib/posts.ts`: `updatePost` calls `afterPostUnpublished` when a save takes a published post off the site.
- `src/lib/editorial/publication.ts`: `afterPostUnpublished` (content_validated, in review, publication cancelled,
  attempts marked `unpublished`, audit `seo.calendar.unpublished`); the live-check sweep skips unpublished attempts.
- `src/lib/editorial/eligibility.ts`: "already published" ignores unpublished attempts.
- `src/lib/editorial/lifecycle.ts`: topic completed → in progress, publication published → cancelled allowed.
- `src/lib/editorial/feedback.ts`, `src/lib/metrics.ts`: Results and outcome metrics count only published posts.
- Migration `0094_unpublished_back_to_validated.sql` (+ rollback): `error_type` check, index, item 3985513c.
- Docs: EDITORIAL_AUTOMATION.md, user guide. Tests: `tests/editorial-publication.test.ts` (unpublish, republish,
  migration 0094), `tests/editorial-feedback.test.ts` (Results).
