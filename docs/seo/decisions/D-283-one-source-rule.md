## D-283 One source rule for Calendar, Results, metrics and reports; Results leaves out deleted items (KAN-104 E, 2026-12-14)

- **Context.** An item with no brief source was "Editorial idea" (or "Search Console" for a measured item) on the
  Calendar, "Unknown" in Results, `manual` in the metrics and its kind (`editorial_idea`) in the reports. Brief
  sources `ask` and `promotion` were "AI" on the Calendar and raw elsewhere. Results (and the outcome metrics) also kept
  counting articles whose calendar item was deleted or trashed, or whose post was deleted. Live on 2026-12-14: 4 of 20
  recorded outcomes had no source and 1 had `ask`.
- **Decision (default; the owner had not decided, KAN-104 option E).** The Calendar's rule (`sourceOf`) is the one
  rule. `lib/editorial/source-sql.ts` states it in SQL for the outcome capture, the metrics and the reports, and a test
  keeps the two equal. Migration 0093 rewrites the recorded outcomes with it. Results and the outcome metrics count
  only articles whose item is not dropped and whose post is not deleted; the recorded rows stay, so a restore from the
  trash (D-220) brings them back. The topic model's training rows are unchanged (a deleted article's measurements are
  still real).
