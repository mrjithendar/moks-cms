## One title per topic on Topics, Calendar and the post (D-280, KAN-118, 2026-12-14)

- `src/lib/editorial/titles.ts`: `TITLE_MAX` 110, `titleField` (message "Titles can be at most 110 characters (you have
  N)"), `fitTitle` (at a word), `personsTopic`, `topicTitle`, `suggestedTitle`, `personsCalendarTitle`.
- Topics shows one title (`shownTitle`: the calendar item's once scheduled, else a person's as written or the improved
  one); "Suggested title" under Details. Settings → topic ranking and bulk messages use the same rule.
- Drafting: calendar brief `titleFixed`; `draft_topic_flow` keeps a person's title and notes the writer's as a
  suggestion; `handOffToCms` enforces the same and fits a crew title at a word. `createDraftFromItem` no longer slices.
- `updatePost` keeps the calendar item's title equal to the post's; a calendar item with an article refuses a title
  change.
- 110 characters on Calendar → Add an item, Topics → Edit, the item's title field, the APIs and the MCP tools, with a
  character count in the forms.
- Migration 0092 restores the BuildKit post's title. Tests: `tests/one-title-kan118.test.ts`,
  `tests/editorial-research-drafting.test.ts` (four new), `seo-agent/tests/test_research_drafting.py` (one new).
