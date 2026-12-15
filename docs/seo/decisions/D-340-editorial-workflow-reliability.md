## D-340 Editorial workflow reliability (Phase 02, 2026-12-15)

- **Why.** The owner's Phase 02 asked to recheck twelve reported workflow faults against the current code and fix the
  ones that still exist, with deterministic tests and no UI redesign. Nine existed in full and three in part.
- **What, by finding.**
  1. *Content changed after approval.* A web-app publish (`calendarPublishGate`) now locks the calendar row and checks
     `APPROVAL_CURRENT_SQL` inside the save's transaction, so a change saved between the check and the publish makes the
     approval stale and refuses the publish (`approval_stale`). An admin's own publish records the approval inside the
     same transaction, on exactly the content saved. The flow's publish (`publishClaimed`) re-checks approval, the
     item's state and its post with the calendar row locked, inside the transaction that publishes.
  2. *Eligibility and revision races.* As above: eligibility, approval and the publish are one transaction over a
     locked row; a cancel or drop that commits first wins and the attempt ends `cancelled` / `ineligible` with the
     reason, never published.
  3. *Disabled or banned approvers.* An approval counts only while its approver is an admin who is not banned
     (`APPROVAL_CURRENT_SQL`); a publish request from a banned account is withdrawn.
  4. *Lost claim responses.* The flow sends its run id with the claim and the publish. A claim repeated by the same
     run while its lease holds is answered again (`replayed`) and extends the lease; another run, or the same run after
     the lease expired, is refused. The publish refuses a run that does not hold the claim.
  5. *Post-publication work after retries.* `seo_publications.after_publish_at/_error/_attempts` record the work that
     follows a publication (calendar item, caches, search engines, moks-rag, announcement). A replayed publish runs it
     when it never ran; the editorial tick reconciles published attempts whose work is missing (up to five tries,
     two-minute grace), and keeps the last error in words.
  6. *Manual discovery ignored forced refresh.* `find_content_topics_flow` passes `force` to both the due-source check
     and the ingest, so Run now reads every content source whatever its interval.
  7. *Cursor advanced during concurrent ingestion.* The flow reports when it read news (`readAt`, two minutes before
     the read). `discoveryFinish` stores that time, never later than now, and only moves `last_success_at` forward
     (`greatest`), so items written while a run was reading are read again by the next run.
  8. *Valid topics left unscheduled.* A topic whose scheduling fails gets `schedule_failures`, `schedule_error` and a
     back-off (`schedule_retry_at`, 15 minutes doubling to a day); its claim is released in the same statement and the
     other valid topics are scheduled meanwhile. Success clears all three.
  9. *Failed workflows stuck.* A job whose worker dies on every attempt now ends `failed` with the reason once its
     attempts are used up, instead of being queued again forever (`lib/jobs.ts`).
  10. *Duplicate execution.* A flow run moves from queued to running only while it is still queued (`store.claim`, also
      in local mode), so a run cancelled while it waited for its lock or slot never starts. Concurrent publish
      callbacks publish once (tested).
  11. *Concurrent DataForSEO budget.* `dataforseo_budget_holds` plus an advisory lock: each metered client reserves
      its next request's estimate against the monthly cap minus recorded spend minus every other live hold, then keeps
      only what it spent until its job row exists (`DfsBudgetLedger`). Holds of a process that died expire after 30
      minutes. Used by the scheduled DataForSEO jobs, topic discovery's keyword ideas and the researcher's web search.
  12. *Conflicting state transitions.* A flow run's end is written only while the run is still going
      (`RunStore.finish`): a run cancelled or ended by another agent keeps that end, and the late end is logged
      (`flow_end_superseded`). Automated calendar moves (draft hand-off, images, validation, publish failure) pass
      `from: OPEN_STATES`, so they never move a published or cancelled item back.
- **Not changed.** No UI, menu or settings change. No new service. Existing approvals, publications and runs keep
  their meaning; the backfill marks earlier published attempts' after-publish work as done.
- **Migration.** `0099_workflow_reliability.sql`, additive (`IF NOT EXISTS` columns with defaults, one index, one
  table). Rollback: `src/db/rollback/0099_workflow_reliability.down.sql`. Code from before this decision ignores the
  new columns and table, so rolling the application back first is safe.
- **Tests.** `tests/editorial-publication.test.ts` ("workflow reliability (D-340)"), `tests/editorial-discovery.test.ts`,
  `tests/editorial-topic-flows.test.ts`, `tests/seo-dataforseo.test.ts`, `tests/job-queue.test.ts`,
  `tests/editorial-automation.test.ts`; seo-agent `tests/test_flows.py`, `tests/test_find_content_topics.py`,
  `tests/test_workflows.py`, `tests/test_contract.py`.
