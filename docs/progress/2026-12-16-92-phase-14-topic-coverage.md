## Phase 14: topic cluster coverage in the Calendar (2026-12-16)

D-359. No migration.

- `src/lib/seo-intel/topic-coverage.ts` (new): per query cluster, the share of Search Console impressions on page one,
  pages and articles serving it, open Calendar items for it, and the suggested action. Clusters below the content-gap
  minimum or with fewer than three queries are left out. Paged in SQL.
- `src/components/editorial/workspace/TopicCoverageCard.tsx` (new), `ResultsSection.tsx`, `calendar-address-keys.ts`:
  Calendar → Results → Topic coverage, with an "Add topic" action through the existing validated add-by-hand route and
  its own pager key `tcpage`.
- Tests: `tests/seo-topic-coverage.test.ts`.
- Rollback: revert.
