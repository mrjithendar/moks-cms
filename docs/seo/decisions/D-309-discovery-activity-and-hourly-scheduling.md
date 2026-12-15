## D-309 Discovery Activity, and valid topics reconsidered every hour (admin redesign phase 5, 2026-12-15)

- **Why.** The owner's approved "MOKS-CMS Admin Navigation and Editorial Workspace Redesign" spec, sections 6
  (Discovery Monitoring) and 7 (Editorial Workflow Reliability). Production records of 2026-12-13 to 2026-12-15
  showed 41 of 50 discovery runs adding nothing with no reason on any page, because a run with no source due leaves
  no `seo_sync_jobs` row; and valid topics waiting hours for a date, because schedule_topic_flow started only after a
  validation run, which starts only after a discovery run that left topics to validate.
- **Discovery Activity.** `src/lib/editorial/discovery-activity-policy.ts` (pure: periods incl. a custom range of
  UTC days capped at 92, how a run counts, the one-line reason a run added topics or nothing, per-run counts, totals,
  next eligible run) and `discovery-activity.ts` (records: every `find_content_topics_flow` row of `seo_flow_runs` in
  the period, its sync row by `correlation_id`, its topics by `first_run_id`, the period's `schedule_topic_flow`
  `result.scheduled`, each source's next due time from `sourceDue`). A sync row with no flow row is listed from the
  row alone. Nothing is estimated: a run from before D-304 shows only what it recorded.
- **Component.** `src/components/editorial/DiscoveryActivity.tsx` is self-contained: it reads only the query keys
  `activity`, `activityFrom`, `activityTo`, keeps every other key in its links, and takes `basePath` and `timeZone`.
  Mounted on Editorial → Discovery for now; the Calendar workspace (phases 3–4) mounts it with
  `<DiscoveryActivity query={await searchParams} basePath="/admin/calendar" timeZone={editorialTimeZone()} />`.
- **Scheduling.** No new flow. `/editorial/discovery/finish` also returns `validWaiting` (`scheduleWaiting` in
  topic-flows.ts: valid, unscheduled, unclaimed topics; 0 while a schedule run holds live claims, and 0 when topics
  wait for validation, since scheduling then follows that run). find_content_topics_flow puts it in
  `result.valid_waiting`, and schedule_topic_flow gets a second event trigger (`schedule_after_discovery`) after a
  succeeded discovery run with nothing to validate. So the backlog is looked at every hour. Idempotency is unchanged:
  event starts are keyed per ended run, the engine keeps one active run per flow and target, claims use FOR UPDATE
  SKIP LOCKED and calendar entries carry the `topic:<id>` fingerprint. Duplicate and quality checks are unchanged.
  A run with discovery switched off starts no scheduling, as it starts no validation.
- **Not changed.** The per-run cap stays the owner's setting (Topic ranking → at most per run; production has 1). No
  setting, migration or flow name changes.
