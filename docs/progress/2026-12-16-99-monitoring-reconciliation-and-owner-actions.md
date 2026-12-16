## Monitoring reconciliation and owner actions (KAN-165, independent review section 4, 2026-12-16)

- **What.** Read-only reconciliation of the 31 generated editorial alert rules against k8s-deployments, the
  Alertmanager configuration, notification routing and the required GitHub checks. Nothing in the cluster, the
  k8s-deployments repository or the GitHub settings was changed.
- **Change.** `scripts/build-alerts.py --compare <path>`: compares the five generated groups with the same groups in
  the cluster's `alerts.yml` (missing, changed with the field names, extra, order, interval); exit 1 on a difference.
  PyYAML is now imported where it is used, so the script loads under the standard-library-only script tests.
  `scripts/tests/test_build_alerts_compare.py` (7 tests). Owner actions with exact commands:
  `docs/engineering/monitoring-owner-actions.md`; tracker KAN-165 section.
- **Results.** 30 of 31 rules identical in the cluster copy; `EditorialEmergencyModeNotNormal` (KAN-162) missing.
  `amtool check-config` SUCCESS; 17 rules route to the site, 14 to `discard`. Required checks not enforced on master
  (the only ruleset targets no branch).
- **Commands.** `python3 -m unittest discover -s scripts/tests` 34 passed (1 skipped without PyYAML);
  `python3 scripts/build-alerts.py --check` up to date; `--compare` against k8s-deployments `b06de75` exit 1 (one
  difference), against a local copy with the block inserted exit 0, `promtool check rules` on that copy 80 rules SUCCESS.
- **Manual steps.** All of `docs/engineering/monitoring-owner-actions.md`.
