## Linked topics no longer fail the quality check (D-217 follow-up, KAN-104, 2026-12-13)

#405 (D-217) gave every calendar item a linked topic with validation `new`. The quality check's "validated topic"
(`quality/facts.ts` `loadTopic`) read it and failed the item (`new`, not valid) instead of the warning an item without a
topic gets, so every editorial idea, person's item, Git article and news item would have stopped at Validation failed.
`tests/article-quality.test.ts` failed after the merge; the release did not run, so it never reached the site.

Linked topics carry `selected_by = 'calendar'` (`LINKED_BY`); `loadTopic` skips them. Full suite 2646 passed (Node 26).
