## Backup and flow schedule alerts (Phase 15 row 30, D-357, 2026-12-16)

- **What changed.** The web worker now emails the editorial alert recipients when a backup fails, when no backup
  completed within its allowed age, and when flow schedules miss their start or fail to start; backup runs whose job
  ended without finishing are marked failed instead of staying "running". Gauges and Prometheus rules for each.
  Removed the two LLM budget rules on a metric nothing emits; `SeoFlowStale` points at the dispatcher.
- **Files.** `src/lib/backup/health.ts`, `src/lib/backup/service.ts`, `src/lib/seo-agent/dispatcher-alert.ts`,
  `src/lib/scheduler.ts`, `src/lib/metrics.ts`, `tests/backup-health.test.ts`, `tests/dispatcher-alert.test.ts`,
  `docs/seo/prometheus-alerts.yml`, `docs/seo/alerts-for-minikube-repo.yaml`, `docs/BACKUPS.md`, `docs/seo/FLOWS.md`,
  `docs/OBSERVABILITY.md`, `docs/settings/environment.md`, D-357.
- **Commands.** `npx vitest run tests/backup-health.test.ts tests/dispatcher-alert.test.ts` (16 passed);
  `python3 scripts/build-alerts.py --check` and `promtool check rules` 3.5.0 (29 rules, success); typecheck clean.
- **Open.** The rules still need applying in the cluster repository and an Alertmanager route (owner). The
  2026-12-15 backup row in production will be marked failed by the first round after release, which sends one email.
- **Manual steps.** None. `BACKUP_ALERT_MAX_AGE_HOURS` is optional.
