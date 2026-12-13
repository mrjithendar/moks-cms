## D-208 Undated calendar items that were never started go back to Topics (2026-12-13, KAN-25)

- **Problem.** Seven calendar items sat since 7 Dec with status `suggested` (one `approved`), no date, no post and
  pipeline state `calendar_created`: nothing gives such an item a date. Preparation-time drafts need a target date,
  the publishing policy acts only on validated drafts, and schedule_topic_flow (D-178, D-189) schedules topics in
  `seo_topic_candidates`, not calendar items. Since D-196 even a person's new item is a topic first; these are left
  over from before, and the weekly automatic ideas, Ask the Blog gaps and Promotion ideas still write undated items to
  the calendar directly.
- **Decision (owner, 2026-12-13: "Let automation plan them").** Such items go back into the topic pipeline, in
  `src/lib/editorial/calendar-leftovers.ts`:
  - **Eligible:** status suggested or approved, no `target_date`, no `post_id`, pipeline state `calendar_created` or
    `topic_selected`, no open draft run (`seo_drafts` generating, ready for review, failed, scheduled, publishing),
    `schedule_origin` not `person`, brief source not `manual` (a person added it, e.g. MCP add_calendar_topic) or
    `git` (D-199), and not a topic's own entry (no topic with `calendar_id` = the item).
  - **What happens:** in one transaction the item is dropped as Delete does (status `dropped`, date and schedule
    cleared, fingerprint kept so the automatic ideas do not add it again) and a topic is inserted, status and
    validation `new`, with the item's title, notes (or brief gap) as summary, target keyword and supporting queries as
    keywords, category, and time-sensitive for news and X items. Its source is `{kind: "calendar", ref: <item
    source>}` (Topics shows "From the calendar"), runs `calendar`; `signals.calendar` keeps the item id, source, kind,
    dates, notes, target keyword, gap, audience, intent and outline. No `manual` marker: it is not a person's choice,
    so it is ranked, capped and category-checked like a discovered topic. Dropping in the same transaction means the
    validator's duplicate check (`takenTitles`) no longer sees the item, so the topic is not invalid against itself.
  - **Record:** the item moves to `cancelled` (history row, actor editorial-automation, note and `{topicId, rule:
    "D-208"}`), and the audit log gets `editorial.calendar.to_topic` with the topic id, title and source.
  - **Topic exists:** a topic with the same fingerprint already exists: the item stays, with a note saying so ("delete
    it, or give it a date"), and that note keeps it out of later runs.
  - When schedule_topic_flow schedules the topic, the new calendar entry takes the item's notes and target keyword
    (`calendarOriginOf` beside `manualOf` in the commit).
- **Where it runs.** Only in the worker's editorial tick (`editorialTick`, every minute), first, at most 20 items a
  tick. No backfill migration: the first tick after release handles the seven leftovers, and the same rule covers
  later ones (the weekly ideas included) without a second copy of it in SQL. No age threshold: an undated idea has
  nothing to wait for, so there is no new owner number.
- **Pause and agent.** Nothing moves while automatic publishing is paused (D-184), with or without "also stop writing
  and images": the topics would be scheduled by schedule_topic_flow, which does not read the pause. They go after
  Resume. Nothing moves without the SEO agent either (orchestrator `legacy`): nothing would validate them.
- **With KAN-24.** The owner set Topic ranking's "at most per run" to All valid topics, so once validated these topics
  are all scheduled by the next ranking run, in the next free publishing slots, and drafted (D-197).
- **Not changed.** Producers that write undated ideas to the calendar keep doing so; their ideas now pass through
  Topics within a minute.
