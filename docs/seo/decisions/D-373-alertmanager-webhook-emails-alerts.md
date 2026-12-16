## D-373 Alertmanager delivers Prometheus alerts to a webhook that emails them (Phase 15, G-OBS-1, 2026-12-16)

- **Why.** The Prometheus rules fire, but nothing delivered them (G-OBS-1): the only alerts that reached anyone were
  the ones the web worker sends itself (D-345, D-357). The owner chose Alertmanager over adding more worker-side
  alerts. Alertmanager is added in the cluster repository (k8s-deployments, the prometheus chart) and needs a
  receiver; the operators want email, and the site already has an email path for alerts with its recipients and
  provider set in the admin.
- **Decision.** Alertmanager's receiver is a webhook on the web app, `POST /api/alerts/alertmanager`, and each
  notification becomes one plain-text email through `sendSeoAlert` (the editorial alert recipients, the
  admin-configured mail provider). Alertmanager keeps grouping, inhibition, silences and `repeat_interval`; the site
  only turns a notification into an email. No SMTP credentials go into the cluster's Alertmanager configuration, and
  recipients are changed in one place (Settings → Email & notifications).
- **Contract** (the cluster side is written against it):
  - `Authorization: Bearer <ALERTMANAGER_WEBHOOK_TOKEN>`; the variable unset or empty turns the route off (404); a
    missing or wrong token is 401 (constant-time compare, never logged).
  - Body: webhook payload version 4, validated with zod; 256 KiB at most (413), at most 1000 alerts; otherwise 400.
  - 200 when sent or a duplicate; 200 with a warning log when there is no recipient or no mail provider; 503 when
    every send failed, so Alertmanager retries.
- **Duplicates without a new table.** Alertmanager retries non-2xx answers, and two web replicas or an HA
  Alertmanager pair can deliver the same notification twice. The notification key (hash of the group key, status and
  each alert's fingerprint with its start and end) is claimed with `claimRound` on a `setting` row
  (`alertmanager_notification:<hash>`), the conditional insert the spend, agent and backup alerts already use to run
  on one replica: a copy within 10 minutes is answered 200 without an email, while `repeat_interval` reminders hours
  later go out. A failed send deletes the claim so the retry sends. Claim rows older than a day are deleted on the
  next notification. No migration.
- **Code.** `src/app/api/alerts/alertmanager/route.ts`, `src/lib/alerts/alertmanager.ts`;
  `src/lib/seo-intel/notify.ts` gains `sendSeoAlertResult` (why nothing was sent; `sendSeoAlert` is unchanged and
  wraps it); `src/lib/metrics.ts` gains `moks_alertmanager_notifications_total{outcome}`. Nothing site-specific.
  `src/proxy.ts` needed no change: `/api/*` passes through without a session, CSRF check or maintenance page.
- **Not changed.** The worker's own email alerts (spend, agent down, failed items, backups, schedules) stay as they
  are; they do not depend on Prometheus. The Prometheus rules themselves live in the cluster repository.
- **Tests.** `tests/alertmanager-webhook.test.ts` (13): 404 with no token, 401, 400 and 413, a firing notification
  sends one email with the expected subject and text, the same notification twice within the window sends once and
  again after it, a resolved notification sends, a failed send answers 503 and the retry sends, no recipient or no
  provider answers 200 without sending, the outcome counter, the 20-alert cap, a one-line subject, key stability and
  pruning.
- **Manual configuration.** Requires manual configuration: a long random `ALERTMANAGER_WEBHOOK_TOKEN` in the site's
  Secret and the same value in Alertmanager's webhook `http_config.authorization`, and Alertmanager itself applied
  by the owner in the cluster repository.
- **Rollback.** Unset `ALERTMANAGER_WEBHOOK_TOKEN` (the route answers 404 again; Alertmanager's retries end), or revert
  the pull request.
