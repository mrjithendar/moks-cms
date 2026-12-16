# Monitoring: owner actions (KAN-165)

What is left before alert delivery can be called verified in production, and the exact steps. Nothing here was
done by an agent: each step changes the cluster, a Secret or the GitHub repository settings, and those are the
owner's (the repository never applies infrastructure, decision D-12; enterprise-hardening rules).

Read-only reconciliation, 2026-12-16 (moks-cms master `f53450ec`, k8s-deployments master `b06de75`):

| Check                     | Result                                                                                                                                                                                                                                                                                                                                           |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Generated rules           | `scripts/build-alerts.py --check`: 5 groups, 31 rules, up to date; promtool: 31 rules SUCCESS                                                                                                                                                                                                                                                    |
| Cluster copy              | `build-alerts.py --compare <k8s-deployments>/deploy/minikube/observability/prometheus/files/alerts.yml`: 30 of 31 identical (group, order, every field). Missing: `jithendar-com-seo-agent/EditorialEmergencyModeNotNormal` (added by KAN-162, D-395, after k8s-deployments #139)                                                                |
| Alertmanager config       | `_alertmanager.tpl` rendered with `values.yaml`; `amtool check-config` (0.35.1): SUCCESS                                                                                                                                                                                                                                                         |
| Routing                   | `amtool config routes test` over the labels of all 31 rules: 17 to `site` (the webhook to the site, including `EditorialEmergencyModeNotNormal` and `SeoDiscoveryAccountingError`), 14 to `discard` (7 `severity="info"`, 7 `delivered_by="web-worker"` that the web worker emails itself). Critical inhibits warning for the same alert name    |
| Prometheus → Alertmanager | `alerting` targets `alertmanager.monitoring:9093`; `rule_files` loads `files/alerts.yml`                                                                                                                                                                                                                                                         |
| Site side                 | jithendar.com manifests: web and worker read `ALERTMANAGER_WEBHOOK_TOKEN` from Secret `jithendar/jithendar-com-alertmanager` (key `token`, optional); a NetworkPolicy and the mesh AuthorizationPolicy admit the `monitoring` namespace                                                                                                          |
| Required GitHub checks    | Not enforced. `master` has no branch protection, and the only ruleset (`protection-rules`, id 26373781, active) has an empty branch list, so it applies to no branch; its rules are only "no deletion" and "no force push". `docs/engineering/master-ruleset.json` (8 required checks, `tests/master-ruleset.test.ts` 3/3) has not been imported |
| Not checkable from here   | Live cluster state: whether the Secrets exist, whether `terraform apply` has run, what Prometheus has loaded, whether emails arrive                                                                                                                                                                                                              |

Re-run the comparison at any time (read-only; exit 1 and one line per difference when the copies differ):

```bash
python3 scripts/build-alerts.py --compare ../k8s-deployments/deploy/minikube/observability/prometheus/files/alerts.yml
```

## 1. Add the 31st rule to the cluster copy (k8s-deployments pull request)

In k8s-deployments, `deploy/minikube/observability/prometheus/files/alerts.yml`, group `jithendar-com-seo-agent`:
insert this block right after the `SeoAgentDown` rule and before `SeoFlowRepeatedFailures` (four spaces before
`- alert`, the indentation of the rules around it):

```yaml
- alert: EditorialEmergencyModeNotNormal
  expr: |
    (max(seo_editorial_mode{job="seo-agent", mode!="normal"}) == 1)
    and on ()
    (time() - max(seo_editorial_mode_changed_timestamp_seconds{job="seo-agent"}) > 86400)
  for: 15m
  labels:
    severity: warning
  annotations:
    summary: The editorial emergency control has not been Normal for more than 24 hours (Editorial → Calendar → Emergency control)
    runbook_url: https://github.com/moks-tech/moks-cms/blob/master/docs/seo/decisions/D-395-editorial-emergency-control.md
```

In the same pull request: `tests/test_moks_cms_editorial_alerts.py` (docstring, test name and
`assert len(editorial) == 30`) and the prometheus `README.md` ("(30 rules)") say 31. Checked here on a local copy
only: with the block inserted, `--compare` reports all 31 rules match and `promtool check rules` finds 80 rules,
SUCCESS. The rule needs no `delivered_by` label: the web worker does not email this event, so Alertmanager sends it
to the site.

## 2. Turn on delivery (both Secrets, apply, restart)

The same random token in both Secrets; it is never printed or logged:

```bash
token="$(openssl rand -hex 32)"
kubectl -n monitoring create secret generic alertmanager-webhook --from-literal=token="$token"
kubectl -n jithendar create secret generic jithendar-com-alertmanager --from-literal=token="$token"
unset token
terraform -chdir=minikube-infrastructure apply -var-file=vars/mk4.tfvars   # Alertmanager, rules, discard route
kubectl -n jithendar rollout restart deployment/jithendar-com deployment/jithendar-com-worker
```

If either Secret already exists, `kubectl create` fails; check with `kubectl -n monitoring get secret
alertmanager-webhook` and `kubectl -n jithendar get secret jithendar-com-alertmanager`, and replace both together
(the README's "To rotate").

## 3. Confirm both halves of the path

1. Site half: admin → Settings → Email & notifications → Send a test → **Send test alert**. It names what is missing
   when nothing goes out.
2. Cluster half:

   ```bash
   kubectl -n monitoring exec deploy/alertmanager -- amtool alert add MoksCmsDeliveryTest severity=warning \
     --annotation=summary="Delivery test from Alertmanager; no action needed" --alertmanager.url=http://localhost:9093
   ```

   Expect the email `[FIRING:1] MoksCmsDeliveryTest (warning)`. If none: `kubectl -n monitoring logs
deploy/alertmanager | grep -i notify` (401 = the Secrets differ, 404 = the site has no token or was not
   restarted, 503 = mail provider).

3. Prometheus → Alerts lists the five `jithendar-com-*` groups with 31 rules (`kubectl -n monitoring port-forward
svc/prometheus 9090:9090`, then http://localhost:9090/prometheus/alerts; Prometheus serves under `/prometheus`).

## 4. Enforce the required checks on master

Either import `docs/engineering/master-ruleset.json` (Settings → Rules → Rulesets → New ruleset → Import a ruleset),
or edit the existing ruleset `protection-rules` so it targets the default branch and add the required status checks
from that file: `hygiene`, `pr-changes`, `check`, `test (1/4)` to `test (4/4)`, `seo-agent`. With the API:

```bash
gh api -X POST repos/mrjithendar/moks-cms/rulesets --input docs/engineering/master-ruleset.json
```

Decide separately whether `e2e (Calendar, six widths)` (KAN-167) becomes required once it has been green on master;
it is not in the file.

## 5. Merges under the shared account

k8s-deployments #136 and #139 were merged by the account `jithendard`; which person or tool used it could not be
determined from here. Nothing auto-applies a k8s-deployments merge to the cluster (no push workflow applies it, and
the only Argo CD Application is a test fixture with no automated sync), so a merge changes nothing live until step 2's
`terraform apply`.
