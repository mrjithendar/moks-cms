## D-321 Sub-items open and fold in the menu (owner's request, 2026-12-15)

- **Why.** With sub-items in every group (D-315 to D-320) the menu grew long, and the Calendar's sub-items could not be
  folded. The owner asked: "Add submenus expand and collapse now the calender is sticky cannot collapse."
- **What.** Every entry with sub-items gets an arrow button beside it that shows or hides them (`aria-expanded`), and
  the right and left arrow keys on the entry do the same. The choice is kept per entry in the menu cookie (`subs` in
  `NavPrefs`, at most 40, only plain `/admin` paths kept when read back).
- **Default.** An entry nobody touched shows its sub-items while it is the current page, and folds them elsewhere.
  While one of its sub-items is the current page they are always shown, whatever was saved, so the current page is
  never hidden (`subsShown`).
- Still one level, no horizontal tabs, no new page. No migration, setting or deployment change.
