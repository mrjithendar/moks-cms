## D-192 A wait is not a failure: publish requests, readiness checklist, stuck items (2026-12-13)

- **Found live.** Approve & publish on a calendar post whose cover job was still running answered "0 done, 1 failed …
  Waiting for 1 image job." The person had to come back and press it again once the image finished; the request was
  lost. Elsewhere, an image job whose runner stopped answering stayed "generating" for hours, items sat at a failed step
  with nobody told, five items stayed at `validation_failed` only because of `sources.N.publisher: Too small` (fixed by
  D-188 for new saves) and some at `research_failed` / `generation_failed` because the researcher was cut off at its
  output limit (an owner setting since D-189).
- **Decision 1: a person's publish request waits.** Publish, Publish now, Schedule (one post or bulk, the calendar,
  the review queue's Approve & publish, bulk actions) whose only unmet reasons are self-clearing waits
  (`images_pending`, `quality_pending`, `visual_audit_pending`, `article_incomplete`, `not_due`) is recorded on the item
  (`publish_request_*`, audit `seo.calendar.publish_requested`) and answered "Will publish when …". The editorial tick
  (`publishRequestsTick`, before the publication sweep) runs `publicationEligibility` in the requested mode with the
  person as approver: eligible → `publishPost` in the person's name (schedule: their time, or now plus the minimum
  lead); still only waiting → the note is updated; a hold or refusal, the person no longer an admin, or a publish error
  → the request is withdrawn with the reason in the item's history. Holds and refusals still fail at once. The person's
  own act is their approval of the post as it is then (`approval_missing` satisfied, as before); a change readers see
  makes the approval stale and the tick withdraws the request. No code path publishes without passing
  `publicationEligibility`. Bulk summaries say "X done, Y queued (waiting), Z failed." Withdraw request in Pipeline →
  Publication; Cancel and Reject clear it. A queued review-queue draft is `scheduled` without a time and becomes
  `published` (or `superseded`) when the tick settles it; publish_flow ends such a run as `publish_queued`.
- **Decision 2: readiness checklist.** `readinessChecklist(eligibility, mode)` turns the seven requirements into
  OK / Waiting / Blocked with the reason; `GET /api/admin/editorial/readiness`. Shown in the post editor (unpublished
  calendar posts), the review queue and Pipeline → Publication. Publish buttons are disabled only when a requirement is
  blocked (hold or refusal), with the reason as the hint; a person may still fix content issues they can edit.
- **Decision 3: stuck media jobs.** Setting **Fail a stuck image job after** (`MEDIA_JOB_STALL_TIMEOUT_MS`,
  Generation limits, 5–1,440 minutes, empty = off). With it set, an image or infographic job whose heartbeat (or last
  update) is older than that is restarted once in place (`error_code` "stalled"), and a second stall fails it with
  `error_code` "stalled"; the draft image row and the calendar `asset_state` follow through the existing failure path.
  Unset keeps today's rule (a runner silent for 10 minutes is restarted up to 3 times). The existing 10-minute constant
  is not reused as a default because the new rule ends in a failure, which changes behaviour.
- **Decision 4: stuck items.** Setting **Stuck items** (`editorial_stuck_alerts`: `afterHours` 1–720, empty = off;
  `email`, off). With it set, the calendar and the pipeline show a banner of items at a failed step, waiting in a step,
  with a publish request, or due but not published for longer than that; the overview counts them; with email on, each
  stuck item is sent once (per item, step and since) to the editorial alert recipients.
- **Decision 5: research failures by cause.** The pipeline overview counts `research_failed` (and truncated
  `generation_failed`) over the last 7 days as too few sources / cut off at the output limit / other, from
  `seo_calendar_events`. No new service.
- **Migration 0086** (`0086_publish_requests.sql`) adds the `publish_request_*` columns and runs a one-off re-check:
  `validation_failed` items whose note is only `sources.N.publisher: Too small` go back to `images_generated` (the
  content checks run again); `research_failed` / `generation_failed` items whose note is `researcher truncated: output
  cut off at max_tokens`, with a date, no written post and no draft being generated, go back to `calendar_created`
  (`brief.writingDeferred`, written again by the tick). Only those exact causes; rejected items are left alone; each
  move is a `seo_calendar_events` row. Rollback (`src/db/rollback/0086_publish_requests.down.sql`) drops the columns;
  the re-checked states are not restored.
- **Not in this decision.** Requests from API keys or the automation (they cannot approve); video jobs (they keep their
  own time limit); a researcher limit change (owner setting).
