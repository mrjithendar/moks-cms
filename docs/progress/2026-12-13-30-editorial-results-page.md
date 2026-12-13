## Editorial → Results reworked: figures, filters, chart, sortable table, export (D-216, KAN-64, 2026-12-13)

KAN-64 with its subtasks KAN-84 (data), KAN-85 (figures, filters, chart), KAN-86 (table, breakdowns, models) and
KAN-87 (CSV, empty states, layout), in one pull request.

- **Data** (`src/lib/editorial/feedback.ts`): outcome rows now carry `candidateId`, `postId`, `collection`; new
  `parseResultsQuery`, `filterOutcomeRows`, `windowEnd`, `windowStatus`, `metricOf`, `performanceFlags`,
  `sortOutcomeRows`, `agreementLabel`, `resultsKpis`, `resultsView`. `feedbackSummary()` is unchanged otherwise.
- **Page** `src/app/admin/(growth)/calendar/results/page.tsx`: filter bar, six headline figures, sync line, scatter
  (`src/components/editorial/ResultsScatter.tsx`), metric switch, sortable articles table with links and badges,
  breakdowns when there is more than one group, topic models in words (closed), empty states.
- **Export** `src/app/api/admin/editorial/results/export/route.ts` (admins only, CSV of the filtered articles).
- Tests: `tests/editorial-feedback.test.ts` (render test rewritten for the new page; 7 new: address parsing, filters,
  window status, flags, sorting with missing values last, figures and agreement words, the CSV export: auth, filter,
  formula-safe cells).
