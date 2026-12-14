## One source rule; Results leaves out deleted items (D-283, KAN-104, 2026-12-14)

- New `src/lib/editorial/source-sql.ts` (`calendarSourceSql`): `sourceOf` from `seo-intel/calendar.ts` in SQL.
- `src/lib/editorial/feedback.ts`: outcomes are recorded with it; `feedbackSummary` (Results) skips dropped items and
  deleted posts.
- `src/lib/metrics.ts`: outcome gauges skip the same; fallback source `editorial`; calendar sources are label values.
- `src/lib/reports/collect.ts`: "Ideas added by source" uses the rule and the shared labels.
- Migration 0093 rewrites `seo_topic_outcomes.source` (live: 4 null → editorial, 1 ask → ai).
- Tests: `tests/editorial-feedback.test.ts` (two new).
