## Phase 14 follow-up: a Calendar item shows its article's report and suggested next step (D-370, 2026-12-16)

No migration. From the Phase 15 review of Phases 08 to 14 (Calendar links went to the post editor, not the Calendar item).

- `src/lib/editorial/feedback.ts`: `readOutcomeRows` (shared by `feedbackSummary`), `outcomeForItem`, `ItemOutcome`.
- `src/lib/editorial/outcome-actions.ts`: `actionPlace`, `calendarItemHref`.
- `src/components/editorial/workspace/RecordDetails.tsx`: `ItemResults` in the Publishing and performance part.
- `src/components/editorial/workspace/ResultsSection.tsx`: the suggestion opens the Calendar item.
- `src/lib/user-guide.ts`: the Results entry.
- Tests: `tests/editorial-feedback.test.ts`.
- Rollback: revert the commit.
