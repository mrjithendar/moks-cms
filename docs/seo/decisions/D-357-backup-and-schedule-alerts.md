## D-357 Backup and flow schedule alerts through the existing email (Phase 15, 2026-12-16)

- **Why.** Phase 01 found that no alert reaches anyone (G-OBS-1): the Prometheus rules are not applied and no
  Alertmanager exists. On 2026-12-16 the production check showed the 2026-12-15 daily backup still "running" six hours
  after it started, with "The previous attempt was interrupted (its pod stopped); starting again." Five releases
  between 20:30 and 21:07 UTC restarted the worker during the 15-minute backup; the job used its 3 attempts and the
  job queue marked the job failed (D-340), but nothing told the `backup_run` row, so it stayed "running" forever and
  nobody was told. The last completed backup was 2026-12-14. A missed flow schedule (the dispatcher CronJob suspended
  or failing) would be just as silent. `SeoLlmBudget80`/`SeoLlmBudgetReached` watch a metric nothing emits (G-OBS-2)
  and `SeoFlowStale` points at per-flow CronJobs that no longer exist.
- **What.** Two checks in the web worker, on the pattern of the spend alert (D-345) and the agent-down alert:
  - `src/lib/backup/health.ts`, every minute from the backup loop (before its job, so a running backup does not
    delay it): marks failed each pending or running backup run whose job is gone (a restore's message says the
    database transaction rolled back), emails each failed run of the last 48 hours once, and emails once when no
    backup has completed within 36 hours (daily) or 180 hours (weekly), `BACKUP_ALERT_MAX_AGE_HOURS` to override;
    armed again by the next success. Nothing while backups are not scheduled.
  - `src/lib/seo-agent/dispatcher-alert.ts`, every 5 minutes, only while the SEO agent is in use: a due time after
    `armed_at` not started within 15 minutes is missed; two rounds in a row are emailed once, and once again when
    they start; each failed start (`last_status` failed) is emailed once.
  - One replica per round (`claimRound`), state in one `setting` row each (`backup_health`,
    `schedule_dispatch_health`), exported by every replica as `moks_backup_*` and `moks_schedule_*` gauges with rules
    `BackupOverdue`, `BackupFailedRecently`, `SchedulesNotDispatched`, `ScheduleStartFailed`,
    `ScheduleDispatchCheckStale`. `SeoLlmBudget80`/`SeoLlmBudgetReached` removed; `SeoFlowStale` points at the
    dispatcher.
- **Not done.** Applying the rules in the cluster repository and an Alertmanager route (a production change for the
  owner). Making releases wait for a running backup: the docs ask to avoid the 20:30 UTC window instead.
- **Rollback.** Revert; the two `setting` rows are ignored. No migration. A run marked failed stays failed, which is
  what it was.
