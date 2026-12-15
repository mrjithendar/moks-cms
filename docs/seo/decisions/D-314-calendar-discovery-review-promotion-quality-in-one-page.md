## D-314 Calendar: Discovery funnel, review queue, Promotion and the quality report are part of the one Calendar page (admin redesign phase 4 follow-up, 2026-12-15)

- **Why.** The redesign spec merges Topics, Discovery, Pipeline, Results, Review Queue and Promotion into the Calendar
  workspace (section 4), makes Discovery an expandable section (section 6), puts quality checks and approval history in
  the row details (section 5), redirects the legacy Review Queue and Promotion addresses into the Calendar (section 14)
  and has no tabs anywhere (section 2). D-313 folded Topics, Pipeline and Results; this folds the rest.
- **Discovery funnel.** A collapsed section under Discovery activity (D-309) with the same funnel, outcomes, reasons,
  runs, one run's details and stages. Its keys are `ddays` and `drun`. `/admin/calendar/discovery?days&run` redirects
  there (`#run` when a run is named), keeping `activity`, `activityFrom` and `activityTo`.
- **Review queue.** The Review section (`#review-queue`; `#review` already opens Pipeline's old Awaiting Review group,
  D-313). Its tabs became a Show filter (articles, news, not reviewed, published); its filters are `vq`, `vstatus`,
  `vkind`, `vtype`, `vpriority`, `vage`, `vsort`. `/admin/review?tab&…` redirects there with the same values.
  **`/admin/review/{draftId}`, one draft's review and approval page, stays its own page**: the spec allows a focused
  page or dialog for one operation, and the MCP `review_url`, notifications and emails point to it.
- **Promotion.** A collapsed section (`#promotion`); its tabs became a Show filter (`pshow`: strategies, drafts,
  opportunities, posted, ideas), with `pstatus` and `pideas`. `/admin/promotion?tab&status&show` redirects there; its old
  Settings tab still goes to Editorial Settings → Promotion.
- **Quality report.** The row details of a calendar item with a post in a checked state have Quality checks and
  approval (the same `QualityPanel`: gates, visual audit, Approve, Check again), open while it waits for review. The
  Pipeline part's Review / Quality report button jumps to it. `/admin/calendar/pipeline/{id}` redirects to that row.
- **Picker.** With every view on one page, the Calendar view picker above the page and `lib/calendar-views.ts` are gone.
- **Links.** The admin bar, Settings overview, Drafts for review, Calendar actions (Promote, Review / optimize), the
  diff review's Back to queue, the SEO overview, news and SEO notifications and the user guide link to the sections.
- **No** migration, setting or deployment change.
