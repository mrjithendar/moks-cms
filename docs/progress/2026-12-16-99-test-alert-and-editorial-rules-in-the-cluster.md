## Test alert and editorial rules in the cluster (D-396, KAN-165, 2026-12-16)

- **What changed.** Settings → Email & notifications → Send a test → **Send test alert**: a synthetic Alertmanager
  notification through the webhook's own code (`handleWebhookRequest`) with the configured token, so the token check,
  duplicate claim, recipients and mail provider are all exercised. Admin only, three per ten minutes across admins,
  audited as `alerts.test` (outcome and status only), token and addresses never logged; the answer names the failure
  (webhook off, token mismatch, no provider, no recipients, send failed). The seven editorial rules the web worker
  already emails are labelled `delivered_by: web-worker` and Alertmanager discards them (k8s-deployments#136, which
  also appends the 29 rules to the cluster's `alerts.yml` with promtool tests). `tests/master-ruleset.test.ts` checks
  that the ruleset's required checks are jobs that pull requests really report.
- **Files.** `src/lib/alerts/test-alert.ts`, `src/lib/alerts/alertmanager.ts`, `src/app/api/alerts/alertmanager/route.ts`,
  `src/app/admin/settings/sections/AlertTest.tsx`, `email.tsx`, `email-actions.ts`, `src/lib/settings-areas.ts`,
  `src/lib/user-guide-settings.ts`, `docs/seo/prometheus-alerts.yml`, `docs/seo/alerts-for-minikube-repo.yaml`,
  `tests/alertmanager-test-alert.test.ts`, `tests/master-ruleset.test.ts`, `tests/settings-area.test.tsx`,
  `docs/OBSERVABILITY.md`, `docs/engineering/enterprise-hardening-progress.md`, D-396.
- **Commands.** `npx vitest run` (Node 22 locally; CI uses `.nvmrc`): 3,506 passed, 1 skipped, exit 0; the new files
  `tests/alertmanager-test-alert.test.ts` 9 and `tests/master-ruleset.test.ts` 3 passed, `tests/alertmanager-webhook.test.ts`
  13 still pass. `npm run -s typecheck` clean; `npm run -s lint` 0 errors (10 warnings, none in files this change
  touches); `npm run -s docs:check` numbering OK; `python3 scripts/build-alerts.py --check` up to date; `promtool check
  rules docs/seo/alerts-for-minikube-repo.yaml` (3.5.0) 29 rules SUCCESS. `npm run build` and Playwright not run here
  (no browser in this environment).
- **Open.** Delivery is not verified in production. Owner steps: the same token in Secrets `monitoring/alertmanager-webhook`
  and `jithendar/jithendar-com-alertmanager`, `terraform apply` of minikube-infrastructure, restart the site, then Send
  test alert and the amtool test (docs/OBSERVABILITY.md, "Testing alert delivery"); import
  `docs/engineering/master-ruleset.json`.
- **Rollback.** Revert the pull request. No migration.
