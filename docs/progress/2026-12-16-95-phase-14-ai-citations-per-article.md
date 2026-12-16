## Phase 14: AI citations per article in the Calendar (2026-12-16)

D-360. No migration, no new request.

- `src/lib/seo-intel/ai-citations.ts` (new): the stored AI visibility answers' cited URLs matched to articles by path;
  per article the citing answers, assistants, prompts, last day cited and any lost citation (two earlier citations,
  then two answers without it).
- `src/lib/editorial/feedback.ts` (`resultsView.aiCitations`), `ResultsSection.tsx`, the Results CSV export.
- Tests: `tests/editorial-feedback.test.ts` ("AI citations per article").
- Rollback: revert.
