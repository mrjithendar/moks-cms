## Calendar: Discovery funnel, review queue, Promotion and quality report in the one page (D-314, admin redesign phase 4 follow-up, 2026-12-15)

- **What.** Editorial → Calendar now holds the Discovery funnel, the review queue and Promotion as collapsed sections
  with dropdown filters instead of tabs, and each item's quality report in its row details. Their old addresses
  redirect there with their filters. The Calendar view picker is gone.
- **Stays.** `/admin/review/{draftId}`, one draft's review and approval page (linked from notifications and the MCP).
- **Checks.** Type check, lint, the full test suite and the build.
