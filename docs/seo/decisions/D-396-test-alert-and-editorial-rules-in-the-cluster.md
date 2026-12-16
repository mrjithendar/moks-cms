## D-396 An admin test alert goes through the real webhook path, and the editorial rules join the cluster without double emails (KAN-165, 2026-12-16)

- **Why.** Alertmanager and its webhook (D-374) are merged, but nobody could check that an alert actually reaches a
  person short of waiting for a real one, and the 29 editorial rules generated from `docs/seo/prometheus-alerts.yml`
  were never copied into the cluster's `alerts.yml` (G-OBS-1, requirement 21). Seven of those rules describe events
  the web worker already emails itself (D-345, D-357): LiteLLM budget at 80 % and spent, the SEO agent's legacy
  fallback, schedules not dispatched or failing to start, and a backup overdue or failed. Routing them through
  Alertmanager as well would send two emails for one event.
- **Decision.**
  - Settings → Email & notifications → Send a test gets **Send test alert**: it builds a synthetic Alertmanager v4
    payload (`MoksCmsTestAlert`, severity `test`, a fresh fingerprint each time so the duplicate filter never hides
    it) and hands it to the same function the route uses, `handleWebhookRequest`, with the configured
    `ALERTMANAGER_WEBHOOK_TOKEN` as the bearer token. So it exercises the token check, the body parsing, the
    duplicate claim, the recipients and the mail provider, and the answer says which of them failed (webhook off,
    token mismatch, no mail provider, no recipients, send failed). Admin only (403 otherwise), three tests per ten
    minutes across all admins (`hit("alertmanager-test-alert", 3, 600)`), every attempt audited as `alerts.test`
    with the outcome and status only; the token and the recipients' addresses are never logged or audited.
  - It runs in the web process and does not call the cluster: it proves the site half (webhook to email). The
    cluster half (Alertmanager reaching the site) is checked with `amtool alert add` from the Alertmanager pod
    (k8s-deployments Prometheus README, "Test delivery end to end").
  - The seven worker-delivered rules carry the label `delivered_by: web-worker`, and Alertmanager routes that label
    to its `discard` receiver. They still evaluate and show in Prometheus → Alerts; only the second email goes.
  - The generated rules are appended to the cluster's `alerts.yml` (k8s-deployments), with promtool rule tests.
    The cluster copy is a snapshot: a rule added here later (the first was `SeoDiscoveryAccountingError`, D-378) is
    copied there by its own k8s-deployments pull request (`python3 scripts/build-alerts.py`, then paste).
  - `tests/master-ruleset.test.ts` checks that every required check in `docs/engineering/master-ruleset.json` is a
    job some pull-request workflow actually reports, so the ruleset cannot be imported with a name that never comes
    and blocks every merge.
- **Code.** `src/lib/alerts/test-alert.ts` (new), `src/lib/alerts/alertmanager.ts` (`handleWebhookRequest`, the route's
  body moved there unchanged; the no-recipient result says whether the provider or the recipients are missing),
  `src/app/api/alerts/alertmanager/route.ts`, `src/app/admin/settings/sections/AlertTest.tsx`, `email.tsx`,
  `email-actions.ts`, `src/lib/settings-areas.ts`, `src/lib/user-guide-settings.ts`, `docs/seo/prometheus-alerts.yml`
  and the regenerated `docs/seo/alerts-for-minikube-repo.yaml`. No migration, no new table: the rate limit uses the
  existing limiter and the audit the existing log. Nothing site-specific.
- **Tests.** `tests/alertmanager-test-alert.test.ts` (9): sent, a second test not deduplicated, webhook off, token
  mismatch, failed send, no provider and no recipients told apart, the rate limit, non-admin refused without an
  audit, the payload passes the webhook's own schema. `tests/master-ruleset.test.ts` (3). `tests/settings-area.test.tsx`
  shows the button. The existing `tests/alertmanager-webhook.test.ts` (13) still passes. In k8s-deployments,
  `tests/test_moks_cms_editorial_alerts.py`: the 29 rules are present and complete, their jobs are scraped, the
  discard route, `promtool check rules` and `promtool test rules` for five rules.
- **Manual configuration.** Requires manual configuration (owner, not done here): the same token in Secrets
  `monitoring/alertmanager-webhook` and `jithendar/jithendar-com-alertmanager`, `terraform apply` of the
  minikube-infrastructure Prometheus chart (which also applies the editorial rules and the discard route), restart
  the site, then Send test alert and the amtool test; import `docs/engineering/master-ruleset.json` as a ruleset.
  Until then the button answers that the webhook is off, and delivery is not verified in production.
- **Rollback.** Revert the pull requests. The test alert writes nothing but its audit row and a duplicate-claim
  `setting` row that the webhook prunes after a day. Removing the `delivered_by` route in the cluster returns the
  seven rules to email (two emails per event).
