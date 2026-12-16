## D-392 Execution timeline for every Calendar item (KAN-180, 2026-12-16)

- **Why.** Requirement 17 of the enterprise hardening epic (KAN-158). A Calendar item's details showed its workflow
  stages (Execution history, D-342) and, since D-394, what its AI work cost, but not one ordered account of what ran,
  what it took in and gave out, what it cost, what failed and why, and which trace to follow. Finding a failure meant
  reading the item, the CrewAI run pages and the audit log separately. The stage list was built from flow runs and
  pipeline events only; lifecycle changes and admin actions were not in it, and a run reached only by a topic with no
  Calendar item, or started by another run, was missing.
- **Decision.** One read-only module, `src/lib/editorial/timeline.ts`, `timelineOf({calendarId, topicId})`:
  - **Runs.** Every run in the item's D-394 lineage (`lineageRunIdsSql`: the item, its topics, post and drafts, and the
    runs they started, any depth). `lineageRunIdsSql` gained an optional topic id so a topic with no Calendar item
    (a `t:` row) gets the same lineage. Each run shows its stage (`FLOW_STAGE`), status, start, duration, cost under
    the D-394 rule (the same figure as the AI cost section, so the two never disagree), tokens, booked model calls,
    kept transcripts, attempt, a short inputs and outputs summary, its error, its correlation id as the trace id,
    and links to its run page, the run that started it, the run a resumed research step reused, and the draft review.
  - **Cost source.** The ticket names `seo_flow_run_calls` for cost. Those transcripts are pruned by retention
    (D-394 does not use them for cost), so the timeline uses the D-394 rule and shows the transcript count only.
  - **Other entries.** Lifecycle changes (`seo_lifecycle_events`), pipeline states (`seo_calendar_events`) and audited
    admin actions whose target is the item, one of its topics or one of its drafts (`audit_log`).
  - **One paged statement.** The four sources are merged in one SQL statement with the totals (entries, runs, failed
    runs, cost over every page) and one page, oldest first within the page. Without a page it opens on the last page,
    so the newest entries (a recent failure) are on screen; Earlier and Later page through the rest
    (`GET /api/admin/editorial/workspace/timeline?key=&page=&size=`, size at most 100, admins only).
  - **KAN-177 hook.** A resumed run's `outputs.checkpoint` shows as "Resumed: research reused" or "ran again" with the
    reason, and links to the run the research was reused from.
- **What is never shown.** Prompts, model answers and transcripts' text; audit details (an Improve request's
  instructions are a prompt); any input, output or lifecycle-detail field whose name says it may hold text, a prompt,
  a note or a secret (counted as hidden instead); query strings of URLs (they can be signed). Long values and errors
  are cut; an error's text after `prompt:` or `system:` is dropped.
- **Where it shows.** A Calendar item's details gain an expandable "Timeline" section after AI cost. No new page,
  menu item or tab. Everything wraps at 375 px.
- **Migration 0116.** One partial index `audit_log (target, created_at) where target is not null`, for the admin
  actions lookup. Additive; rollback `src/db/rollback/0116_audit_target_index.down.sql`.
- **Tests.** `tests/editorial-timeline.test.tsx`: summaries hide prompts and secrets; every run in the lineage
  appears with its cost and the total equals the AI cost section's; topic runs with no Calendar item and their
  children; the four sources in time order without audit details; paging 60 runs (newest page first, totals over every
  page, a page past the end); the API (admins only, 404, 400); the details section rendered; the migration and its
  rollback; the client component imports types only. `e2e/calendar-responsive.spec.ts` opens the Timeline section at
  every width with no horizontal scroll (CI).
- **Rollback.** Revert the pull request; the 0116 index can stay or be dropped with the rollback file.
