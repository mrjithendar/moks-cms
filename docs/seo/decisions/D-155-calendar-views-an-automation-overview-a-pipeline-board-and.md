## D-155 Calendar views: an automation overview, a pipeline board and the topic discovery history (2026-12-04)

- **Why.** The brief asks for a calendar UI that shows what the automation is doing: calendar and list views, the
  discovery history, selected and rejected topics, each item's state, its run, retry and cancel, previews of the
  article and images, and an overview of the last N days. The data was already written by the pipeline (calendar events,
  topic candidates, flow runs, sync rows, media jobs), but there was nowhere to read it in one place.
- **Decision.**
  - **Three views under Editorial calendar** (`CalendarViews` tabs): Calendar (the existing month view and list),
    Pipeline (`/admin/calendar/pipeline`) and Topics (`/admin/calendar/topics`). Admin only, like the settings.
  - **Automation overview** (`lib/editorial/overview.ts` `automationOverview`, window 7 or 30 days): last and next
    discovery (the agent's schedules; none without the SEO agent), last selection run, topics discovered, selected and
    rejected, articles generated (`article_drafted` events), drafts with images done (`images_generated`), scheduled,
    published, failed jobs (failed editorial flow runs plus failed media jobs of calendar posts and infographics) and
    items at a failed state now. Counts only, read from the pipeline's own rows; nothing is estimated.
  - **Pipeline board** (`pipelineRows`): every open item, plus the last 14 days of published ones, grouped as Needs
    attention (failed states, with the reason), In progress, Ready, Scheduled (time, and whether the automation chose
    it) and Published. Each row shows the cover, the images (added, failed, pending), the topic score, a link to the
    writing run and its last six events. Actions reuse what exists: Generate again (calendar generate), Cancel (the
    CrewAI run's cancel), Preview / edit (the post editor).
  - **Retry images** (`POST /api/admin/editorial/items/{id}` `{action: "retry_images"}`, audited
    `editorial.item.retry_images`): for an item past the image step, a new cover job when the post has none, the
    recorded article images cleared so the next tick asks again for sections still without an image, and the item
    back to `article_drafted`. A cover that cannot be requested (no LiteLLM, no storage, a limit) returns 422 with the
    reason and leaves the item where it was.
  - **Topics** (`discoveryRuns`, candidates by status): discovery runs with each source's counts and errors, Run
    discovery and Run selection, then topics by status (Discovered, Selected, On the calendar, Rejected) with the
    score's explanation, sources and calendar entry. Select, Reject and Restore use the D-151 topic API.
- **Not done.** No new tables or settings; no drag-and-drop rescheduling (the calendar's own editor does that).
