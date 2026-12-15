## D-306 Calendar workspace: one record per topic, count links, weekly planner, one list (admin redesign phases 3–4, 2026-12-15)

- **Why.** The owner's approved spec "MOKS-CMS — Admin Navigation and Editorial Workspace Redesign" (phases 3 and 4)
  asks for one Calendar workspace: a unified read model of topics, calendar items, drafts, posts and workflow runs
  (one record per topic), server-side filters and pages kept in the address, counts that are filters, a weekly
  planner, a unified list with lazily loaded row details and bulk actions, without tabs, cards for counts,
  placeholders or fake metrics. Settled on Dec 15: the counts are one line of filter links; stages with no records are
  hidden; dragging only changes the date and never starts drafting; one site time zone.
- **Read model** (`lib/editorial/workspace.ts`). One SQL statement (a CTE) gives every record: a calendar record
  (`c:<id>`) for each live or trashed calendar item, with its linked topic (the scheduled one first, else the newest
  seen, so a topic seen twice is still one row), and a topic record (`t:<id>`) for each topic without a live calendar
  item. Its stage is `lifecycle.stageOf`'s in SQL (a test keeps them equal), plus `unscheduled` for a calendar item
  with no date. Buckets: New Topics, Validated, In Progress, Awaiting Review, Scheduled, Published, Failed, then Closed
  and Trash (not in the count line). The default list is every open item (not closed, not trashed). A page is one
  query (`count(*) over ()`), the counts one more; a page past the end asks once more for the total. No N+1: row
  details (flow runs by calendar id, topic id or draft, and pipeline events) load only for the row in `?open=`.
- **Planner.** `POST /api/admin/seo/calendar/{id}/date` (`lib/editorial/move-date.ts`) changes only `target_date`
  (schedule origin `person`), records an event and an audit entry, and pushes the connected calendar. It refuses a
  past day, a published or trashed item, an item whose post is scheduled (Reschedule, which keeps its approval
  checks), and a day or week the publishing limits (Editorial Settings: per day, per week, minimum gap) would break,
  counting the other dated items and the scheduled or live posts. It never schedules, approves or drafts.
- **Actions.** Run Automation calls the existing discovery, validation and scheduling run routes after a
  confirmation. Retry Eligible Failed Workflows and the bulk actions call, item by item, the route each row's own
  button uses (draft again for research or writing failures, images again, validate again; the topics' bulk route;
  the calendar item's PATCH; a published topic's archive), stopping at a rate limit, so no check is skipped.
- **Addresses.** `?open=c:<id>` replaces `#item-<id>` (alerts, the post files, Topics, This week, the ranking card);
  an old `#item-<id>` link and the old filters (`phase`, `draft=ready`, `due=past`) still open the same items.
  `?keyword=` still opens Add Topic with the keyword.
- **Discovery Activity.** Phase 5's section (D-309) sits between Needs Attention and the planner and reads only its
  own query keys, so the planner's and the list's filters are kept. The other calendar views (Topics, Pipeline, Results, the review queue, Promotion) are
  unchanged and still in the view picker; folding them in and their redirects are later phases.
- **No** migration, setting or deployment change.
