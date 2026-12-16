## Alertmanager webhook receiver (D-373, Phase 15 G-OBS-1, 2026-12-16)

- **What changed.** New route `POST /api/alerts/alertmanager`: Alertmanager's webhook notifications (payload version 4)
  are validated and each becomes one plain-text email to the editorial alert recipients through `sendSeoAlert`.
  Bearer token `ALERTMANAGER_WEBHOOK_TOKEN` (unset = 404); duplicates within 10 minutes are suppressed with a
  `claimRound` claim on a `setting` row, safe across replicas; 503 on a failed send so Alertmanager retries. Counter
  `moks_alertmanager_notifications_total{outcome}` and one log line per notification.
- **Files.** `src/app/api/alerts/alertmanager/route.ts`, `src/lib/alerts/alertmanager.ts`,
  `src/lib/seo-intel/notify.ts` (`sendSeoAlertResult`), `src/lib/metrics.ts`, `src/lib/user-guide-settings.ts`,
  `tests/alertmanager-webhook.test.ts`, `.env.example`, `docs/OBSERVABILITY.md`, `docs/settings/environment.md`,
  `docs/engineering/implementation-progress.md`, `docs/engineering/phase-01-reconciliation.md`, D-373.
- **Commands.** `npx vitest run tests/alertmanager-webhook.test.ts` 13 passed; with `tests/user-guide.test.ts`,
  `observability`, `llm-spend-alert`, `backup-health`, `agent-down-alert` and `dispatcher-alert`: 7 files, 71 passed;
  the whole suite (`npx vitest run`): 293 files passed, 1 skipped, 3,450 tests passed, 1 skipped. `npm run -s lint`
  0 errors (10 warnings, all in files this change does not touch); `npm run -s typecheck` clean; `npm run -s
  docs:check` "Numbering OK: 356 decisions, 405 progress entries, 103 migration numbers" (after merging master). `npm run build` not run.
- **Open.** Alertmanager itself is added in the cluster repository (k8s-deployments, prometheus chart) by another
  change and must be applied by the owner; until then the route receives nothing.
- **Manual steps.** Requires manual configuration: set `ALERTMANAGER_WEBHOOK_TOKEN` (a long random value) in the
  site's Secret and the same value in Alertmanager's webhook authorization; restart the web pods. Rollback: unset the
  variable or revert the pull request. No migration.
