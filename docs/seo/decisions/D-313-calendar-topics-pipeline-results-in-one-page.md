## D-313 Calendar: Topics, Pipeline and Results are part of the one Calendar page (admin redesign phase 4 follow-up, 2026-12-15)

- **Why.** The redesign spec (phase 4) asks for one Calendar page with sections and row details, no tabs and no
  sub-items. After D-306 the Calendar page had the workspace, but Topics, Pipeline and Results were still separate pages
  reached from the view picker.
- **Topics.** The Calendar list already has one row per topic (D-306), so Topics is its status and validation filters.
  `/admin/calendar/topics?status=…` redirects to the list with the matching filter: Not validated → New Topics with
  validation Not validated, Valid → Validated, Invalid → Closed with validation Invalid, Held → New Topics with
  validation Held, Validation error → Failed with validation Validation error, Ready to review → Awaiting Review,
  Validation failed → Failed, Rejected, Sent to update an article, Expired and Archived → Closed, Trash → Trash.
  Search, source and category carry over; Topics' first-seen dates and page number do not (the list's dates are
  publication dates). A topic's actions are in its row details (Topic and validation), as since D-306; the discovery
  runs Topics listed are Discovery activity (D-309) on the same page.
- **Pipeline.** Each calendar item's row details have a Pipeline part: the step and since when, cover and images, the
  five lifecycle fields with "approval out of date", Review or Quality report, Retry images, Cancel writing run and the
  Publication panel (`pipelineRows(db, { id })` reads the one item). `/admin/calendar/pipeline` redirects to the
  Calendar; its old group anchors (`#attention`, `#progress`, `#review`, `#ready`, `#scheduled`, `#published`) open the
  list's matching status filter in the browser (`PIPELINE_GROUP_STATUS`). The quality report page
  (`/admin/calendar/pipeline/{id}`) stays; its breadcrumb goes back to the item's row.
- **Results.** A collapsed section under the list, opened when the address carries one of its own keys (`rperiod`,
  `rsource`, `rcategory`, `rcollection`, `rmetric`, `rsort`, `rdir`: prefixed so the list keeps `source`, `category`
  and `sort`) or `#results`. Its links keep the list's filters. `/admin/calendar/results?…` redirects there with the same
  values. The CSV export route is unchanged.
- **Links.** Needs Attention, Posts, Discovery, the add-topic answers (web and MCP), the stuck-items email and the live
  check message link to the Calendar's filters. The view picker lists Calendar, Topic discovery, Review queue and
  Promotion.
- **No** migration, setting or deployment change.
