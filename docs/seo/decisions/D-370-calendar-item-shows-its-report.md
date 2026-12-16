## D-370 A Calendar item shows its article's report and suggested next step (Phase 14 follow-up, 2026-12-16)

- **Why.** Phase 14 asks that reports and actions belong inside the Calendar. The Phase 15 review of Phases 08 to 14
  found that the Calendar's report links went to the post editor, not the Calendar item. The suggested editorial
  action on Results (D-351) linked straight to `/admin/posts/{id}`, the keyword overlaps or the link suggestions, and
  the Calendar item itself showed only clicks since publish: its 7, 28, 56 and 90-day windows and its suggestion were
  visible only on the Results table.
- **Root cause.** `resultsView` worked out the windows and the suggestion for the whole Results table only; nothing
  could do it for one Calendar item, so the item's drawer had nothing to show and the Results link skipped it.
- **What changed.**
  1. `feedback.ts`: the outcome rows query is one reader (`readOutcomeRows`), used by `feedbackSummary` and by the new
     `outcomeForItem(calendarId)`, which applies the same overlap rule and `suggestOutcomeAction` to one item. The item
     and its Results row cannot disagree.
  2. The Calendar item's Publishing and performance part (`RecordDetails.tsx`, `ItemResults`) lists each window as
     Results counts it (or when it will be measured), then the suggested next step and its reason, with a link to where
     to act: "Open in the editor", "Open the overlapping queries" or "Open link suggestions" (`actionPlace`). The part
     opens by itself when there is a suggestion, and its title names it.
  3. Results: the suggestion's link is "Act on it in the Calendar item" (`calendarItemHref`), not a page outside the
     Calendar. The row's Calendar item and Edit links stay.
- **Not changed.** The rules and thresholds of D-351, what a suggestion does (nothing until a person acts), and every
  other link to the post editor. No migration, no new table, no paid call, no new tab or sidebar.
- **Tests.** `tests/editorial-feedback.test.ts`: the Results suggestion links to the Calendar item; `outcomeForItem`
  equals the item's Results row and suggestion, and is null for an item with no outcome; the item's report shows the
  windows, the suggestion and its act link, or says there is none; each action names where it is taken.
- **Rollback.** Revert the commit.
