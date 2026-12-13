## A wait is not a failure: publish requests, readiness checklist, stuck items (D-192, 2026-12-13)

- Publish / Publish now / Schedule / Approve & publish whose only reasons are self-clearing waits record a publish
  request ("Will publish when the 1 image finishes"); the editorial tick publishes it through `publicationEligibility`
  when the waits clear, or withdraws it with the reason. Bulk summaries: done / queued (waiting) / failed.
- Readiness checklist (seven requirements, OK / Waiting / Blocked) in the editor, the review queue and Pipeline →
  Publication; Publish disabled only on a hold or refusal.
- Settings (all off by default): **Fail a stuck image job after** (`MEDIA_JOB_STALL_TIMEOUT_MS`, 5–1,440 minutes);
  **Stuck items** → Stuck after (hours) (`editorial_stuck_alerts.afterHours`, 1–720) and Also email the editorial alert
  recipients (`email`).
- Research failures over 7 days by cause in the pipeline overview.
- Migration 0086: `publish_request_*` columns; one-off re-check of publisher-only `validation_failed` and
  researcher-truncated `research_failed` / `generation_failed` items, logged in `seo_calendar_events`.
- Files: `lib/editorial/eligibility.ts`, `publication.ts`, `pipeline.ts`, `overview.ts`, `stuck-policy.ts` (new),
  `stuck-alerts.ts` (new), `lib/posts.ts`, `lib/bulk-summary.ts` (new), `lib/seo-intel/calendar-schedule.ts`,
  `publish.ts`, `lib/media-gen/jobs.ts`, `capabilities.ts`, `runtime-settings.ts`, readiness and stuck-alerts API
  routes (new), `ReadinessChecklist.tsx`, `StuckItemsBanner.tsx`, `StuckAlertsCard.tsx` (new), `PublicationPanel.tsx`,
  `NewArticleReview.tsx`, `PostEditor.tsx`, `AutomationOverview.tsx`, calendar pages, settings section; agent
  `app/flows/publish.py`. Docs: EDITORIAL_AUTOMATION.md, D-192, user guide, PRIVACY.md.
- Tests: `tests/editorial-publish-readiness.test.ts` (new, 19), `settings-area.test.tsx`; agent `test_flows.py` (+1).
- Manual after release: retry the NeptuneMemory item once its image finishes (or press Publish now: it waits);
  set the two thresholds if wanted.
