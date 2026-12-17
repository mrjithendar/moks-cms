## Content maintenance waits under Drain and Stop (D-439, 2026-12-17)

- Owner's choice after the Phase 13 review (D-438): Check now and the daily content maintenance scan wait under the
  editorial emergency control's Drain and Stop, like the rest of the pipeline.
- `maintenanceHold()` in `src/lib/editorial/maintenance.ts`; Check now route answers 409 `held`; the
  `content_maintenance` job handler is skipped with the reason.
- Test: `tests/editorial-maintenance-hold.test.ts` (4 cases, all fail on master, pass now).
