## D-398 Read-only editorial inventory; calendar reads no longer write (KAN-170, 2026-12-16)

- **Why.** Historical content predates most of the editorial pipeline: posts with no calendar item, Git articles
  imported later, items linked to posts that were trashed, drafts and runs left behind by lost pods. Nobody could
  see how much of this there is, and the only reconciliation ran inside `listCalendar()` and `getItem()`: every GET of
  the Calendar page could UPDATE rows (G-PERF-1), so a read needed write access, took row locks and could race
  another replica's read.
- **Reads are read only.** `listCalendar()` and `getItem()` no longer call `reconcileCalendar()`. The worker tick
  (`src/lib/scheduler.ts` `calendarReconcileTick`, every 30 s, before the editorial tick) runs it instead; write
  paths that need a fresh link (`createDraftFromItem`) still call it. Every UPDATE in it is conditional, so two
  replicas' ticks do the same work twice at worst, never the wrong work. Effect for a person: a change made outside
  the calendar (a post trashed in Posts) shows on the calendar within about 30 seconds instead of on the next load.
  The regression test runs both reads with `default_transaction_read_only = on`; on master it fails with "cannot
  execute UPDATE in a read-only transaction".
- **Inventory.** `src/lib/editorial/inventory.ts`: `readSnapshot` pages five tables by id (keyset, `--page-size`
  rows a query, `--max-rows` per table, a table cut there is named in `truncated`) with SELECTs only; `classify` is a
  pure function over the snapshot and returns 19 kinds with ids; `planFixes` groups them into a dry-run plan with who
  resolves each (`automatic`: the reconcile tick or the stuck-draft sweep; `owner`; `info`). The two known failure
  cases are kinds of their own: a published item whose post is in the trash (`published_item_post_gone`, owner: the
  tick never unpublishes) and a Git item whose post's slug differs from its file (`git_slug_mismatch`).
- **Three ways to read it**, all read only: `npm run inventory:editorial` (postgres.js, one `REPEATABLE READ, READ
  ONLY` transaction, 120 s statement timeout, `--site-dir` adds the repository articles; owner runbook in
  docs/seo/EDITORIAL_AUTOMATION.md, against a copy or a SELECT-only role first); the MCP tool
  `get_editorial_inventory` (seo:read, `GET /mcp-calendar/inventory`, titles wrapped as untrusted, no repository
  files); and `moks_editorial_inventory_findings{category,resolution}` (computed at most every 10 minutes in a
  read-only transaction).
- **No fixes are applied.** The plan says what a fix would be; nothing executes it. Bulk changes (unpublishing,
  relinking, dropping, deleting) stay the owner's decision, per the hardening spec's production-safety rules.
- **Deterministic.** No model is involved: classification is comparisons of ids, statuses and timestamps.
- **No migration, no setting, no admin page.** A read-only database role is documented, not created: creating roles is
  an infrastructure change for the owner.
- **Rollback.** Revert the commit. Reads reconcile again; the script, tool and gauges go away; no data to undo.
- **Tests.** `tests/editorial-inventory.test.ts` (reads never write, the tick does what the read did, every kind on
  fixtures including both known failure cases, paging in a read-only transaction, truncation, the MCP callback, the
  script's file listing); `tests/editorial-metrics.test.ts` (the gauges); `seo-agent/tests/test_mcp.py` (the tool is
  read only, needs seo:read, wraps titles) and `test_contract.py` (the route). Tests that relied on a read
  reconciling now run the tick first (`tests/seo-intel-cms.test.ts`, `tests/editorial-calendar-gaps.test.ts`).
