## D-375 Backups start over MCP, and a release no longer cuts a running backup (Phase 15 follow-up, 2026-12-16)

- **Why.** The night of 2026-12-15/16 lost its backup: the run started 20:49 UTC failed at 02:49 UTC with
  "Interrupted: the worker running it stopped on every attempt", and the last good backup was 2026-12-14 20:30 UTC.
  The owner asked to start a backup through the admin MCP server, and for backups that survive deployments.
- **Root cause.** A full backup takes about 15 minutes and runs as a `backup` job on the worker's backup loop
  (`jithendar-com-worker`, one replica). Every merged PR rolls that Deployment. Kubernetes stops the old pod with
  SIGTERM and kills it after 30 seconds, and Next.js's own SIGTERM handler exits at once, so the backup was cut. Its
  job lock ran out (5 minutes), another attempt started from the beginning, and three releases that night used up all
  3 attempts; `sweepLostBackups` (D-357) then marked the run failed. Nothing was wrong with the backup itself.
- **What changed.**
  1. `src/lib/drain.ts`: with `NEXT_MANUAL_SIG_HANDLE` set (Next then leaves SIGTERM and SIGINT to the app),
     `instrumentation.ts` installs a graceful stop. On the signal the process claims no new job (`runDueJobs` checks
     `draining()`) and starts no new worker tick (`scheduler.ts` `loop`), waits for the work in flight (each job
     handler and each tick is `track`ed), then exits 143 (130 for SIGINT). The job's lock is still renewed while it
     runs, so the new pod does not take it. The wait is capped by `WORKER_DRAIN_SECONDS` (default 1500); past it the
     process exits and the queue hands the job on, as before. Without the variable nothing changes.
  2. jithendar.com sets `NEXT_MANUAL_SIG_HANDLE` and `terminationGracePeriodSeconds: 1800` on the worker Deployment
     only (its own PR). The rollout does not wait for a terminating pod, so releases are not slower; the old pod drains
     beside the new one.
  3. Admin MCP tools (`seo-agent/app/mcp/site_tools.py` → `src/lib/seo-agent/callbacks-mcp.ts`):
     `start_backup(type)` (cms:write) is Back up now's own `startManualBackup` in the admin's name ("… via MCP"), audit
     `backup.request`. While a backup operation waits or runs it starts nothing and returns that one, without using
     the limit; otherwise 3 new backups an hour per admin (web app) and 6 calls an hour per token (agent).
     `list_backups(limit)` and `get_backup(id or flow_run_id)` (cms:read) follow it. Errors are redacted; no archive
     contents, keys or passphrases are returned.
- **Scope choice.** `start_backup` uses the existing `cms:write` scope (its description now says so) rather than a new
  scope, so connected clients need not reconnect. `cms:write` already allowed purging caches; a backup only adds an
  archive (retention may remove the oldest beyond the kept number, as for every backup).
- **Not changed.** Restoring, verifying, cancelling and deleting backups stay in the admin. No migration, no new
  table, no new infrastructure, no new setting. The web Deployment keeps Next's own handler.
- **Tests.** `tests/drain.test.ts` (the timeout's bounds; installed only with the variable; waits for work in flight,
  exits 143 or 130, stops at the cap; `runDueJobs` finishes the job it holds and claims no other while draining).
  `tests/mcp-backups-callbacks.test.ts` (start in the admin's name via the flow or directly, audit, busy without using
  the limit, the 3-an-hour limit, scope, admin, type and configuration checks, list, get by id or flow run, no secret).
  `tests/mcp-areas-callbacks.test.ts` (routes pinned; still no requestBackup, restore, delete or cancel).
  `seo-agent/tests/test_mcp.py` and `test_contract.py` (scopes, grant, limit, idempotent answer, routes).
- **Rollback.** Revert the commit, and remove the two settings from the worker Deployment (or keep them: without this
  code Node exits on SIGTERM as before).
