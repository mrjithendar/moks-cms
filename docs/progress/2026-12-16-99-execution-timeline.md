## Execution timeline for every Calendar item (D-392, KAN-180, 2026-12-16)

- New read-only module `src/lib/editorial/timeline.ts` and API `GET /api/admin/editorial/workspace/timeline`: every
  run in the item's lineage with its cost (D-394 rule), duration, tokens, calls, inputs and outputs summary, error,
  trace id and links, merged in time order with lifecycle changes, pipeline states and admin actions. One paged
  statement; opens on the newest page.
- Calendar item details: new expandable "Timeline" section. Shows a resumed run's checkpoint (KAN-177 hook).
- `lineageRunIdsSql` (costs.ts) takes an optional topic id, for topics with no Calendar item.
- Migration 0116: partial index on `audit_log (target, created_at)` (rollback file included). User guide updated.
- Tests: `tests/editorial-timeline.test.tsx`; Calendar e2e opens the Timeline section at every width.
- Production check (owner, read-only): open a published item's Timeline in Calendar details.
