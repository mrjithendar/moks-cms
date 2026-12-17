## D-439 Content maintenance waits under the emergency control's Drain and Stop (Phase 13 follow-up, 2026-12-17)

- **Why.** The Phase 13 review (D-438) found that content maintenance did not look at the editorial emergency control
  (KAN-162, D-395). With the SEO agent on, the agent already refuses the daily scan's flow under Drain and Stop, but
  Check now (`POST /api/admin/posts/{id}/maintenance`) and the daily scan in the legacy worker still ran: they could
  queue a Lab check and send a tested correction to the review queue (never publish). The owner chose to make them wait
  like the rest of the pipeline.
- **What changed.** `maintenanceHold()` in `src/lib/editorial/maintenance.ts` reads the stored mode. Under Drain or
  Stop, Check now answers 409 with code `held` and a plain reason (the panel shows it), and the `content_maintenance`
  job handler returns `skipped` with that reason. Nothing is scanned, no Lab check is queued, no correction goes to
  review. Normal and Human approval only run as before.
- **Not changed.** No migration, no new setting, no change to the agent, statuses, the Lab, approval or what readers
  see. The stored settings are not touched by the mode, so back on Normal the next scan picks up any dependency change
  (releases are looked up then, not during the hold).
- **Tests.** `tests/editorial-maintenance-hold.test.ts`: Check now under Drain and Stop (409, no rows written), back on
  Human approval only and Normal (runs and queues the Lab check), and the daily job skipped under Stop and run on
  Normal. All four fail on master before this change.
- **Rollback.** Revert the commit.
