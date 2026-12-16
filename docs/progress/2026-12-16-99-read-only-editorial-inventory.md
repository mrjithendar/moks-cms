## Read-only editorial inventory; calendar reads no longer write (KAN-170, D-398, 2026-12-16)

- Calendar GET no longer writes: `listCalendar()` and `getItem()` stopped calling `reconcileCalendar()`; the worker
  tick does (`calendarReconcileTick` in `src/lib/scheduler.ts`). Regression test fails on master ("cannot execute
  UPDATE in a read-only transaction") and passes here.
- New `src/lib/editorial/inventory.ts` (19 kinds with ids, dry-run plan, keyset-paged SELECTs) and
  `scripts/editorial-inventory.ts` (`npm run inventory:editorial`, writes `report.json` and `report.md`).
- MCP `get_editorial_inventory` (seo:read) through `GET /mcp-calendar/inventory`; gauges
  `moks_editorial_inventory_*`; user guide line; runbook in docs/seo/EDITORIAL_AUTOMATION.md; docs/seo/MCP.md and
  docs/OBSERVABILITY.md.
- Checks run locally: vitest (full suite, see the PR), typecheck, lint (no new warnings), seo-agent ruff, mypy and
  pytest (2069 passed, 28 skipped). The script was also run against a real PostgreSQL 16 through a SELECT-only role,
  page size 2: it listed the expected kinds with ids and wrote both files.
- No migration, no setting, no admin page, no production change. Owner step still open: run the inventory read-only
  against production (or a restored copy) and decide on the owner kinds; no bulk change without that decision.
