## Calendar: Topics, Pipeline and Results in the one page (D-313, admin redesign phase 4 follow-up, 2026-12-15)

- **What.** Editorial → Calendar now holds what Topics, Pipeline and Results showed: topics are the list's filters,
  each item's pipeline is a part of its row details, and Results is a collapsed section under the list. The three old
  addresses redirect with their filters.
- **Files.** `src/lib/editorial/legacy-calendar-addresses.ts`, `src/lib/editorial/calendar-address-keys.ts`,
  `src/components/editorial/workspace/ResultsSection.tsx` (moved from the Results page),
  `src/components/editorial/workspace/RecordDetails.tsx` (Pipeline part), `PageHelpers.tsx` (old #group anchors and
  #results), the three pages now redirects, `src/lib/editorial/overview.ts` (`pipelineRows` for one item), links in
  NeedsAttention, Posts, Discovery, the add-topic route, the MCP callback, stuck alerts and publication, the user guide.
- **Tests.** `tests/editorial-views.test.ts` (row pipeline, Closed filter, the three redirects),
  `tests/editorial-feedback.test.ts` (Results section with its keys), `tests/calendar-overview.test.ts`,
  `tests/calendar-views.test.tsx`.
- **Left.** The old page code is gone; the cleanup list can drop the Calendar child pages for Topics, Pipeline and
  Results. Discovery, the review queue and Promotion are still their own pages.
