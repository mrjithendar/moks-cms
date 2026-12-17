## Agent SLOs, candidate evaluations and SLO alerts (D-412, KAN-207 Phase 28, 2026-12-17)

What changed:

- `docs/slo/agent-slos.yml`: five SLIs (flow_success, queue_age, stage_latency_p95, cost_per_published_draft,
  evidence_coverage) with formula, window, exclusions, proposed SLO, owner and version; `src/lib/slo/spec.ts` checks it.
- Generated from it by `npm run slo:rules` (scripts/slo-rules.ts): `docs/slo/prometheus-rules.yml` (22 recording
  rules, 7 alerts: burn-rate for the ratio SLIs, thresholds with `for` for the others, runbook and recovery annotations)
  and `docs/slo/grafana/agent-slos.json` (versioned artefact for the jithendar.com grafana/ folder).
- `scripts/build-alerts.py` reads the SLO rules file too and accepts recording rules; the handoff file
  `docs/seo/alerts-for-minikube-repo.yaml` is regenerated (7 groups, 63 rules).
- Offline evaluator `src/lib/slo/evaluate.ts` (unknown for empty data, attempt dedup, alert simulation),
  candidate/baseline comparison `src/lib/slo/compare.ts` with `docs/slo/eval-thresholds.json` and
  `docs/slo/eval-baseline.json`, report `docs/slo/evaluation/comparison.md` + `results.json` (`npm run slo:eval`),
  test-channel-only delivery `src/lib/slo/delivery.ts`, runbook `docs/slo/RUNBOOK.md`.
- The Alertmanager webhook prints an alert's `recovery` annotation on resolved notices.
- Fixtures: 9 labelled cases added to the quality regression set (7 known factual mismatches, 2 controls, ticket
  KAN-207), 12 human-scored drafts, 4 version fixtures, 5 SLI windows and a timeline (tests/fixtures/agent-evals).

Tests: tests/slo-rules.test.ts, tests/slo-evaluate.test.ts, tests/slo-alert-delivery.test.ts,
tests/agent-eval-compare.test.ts, seo-agent/tests/test_slo_metrics.py, scripts/tests/test_build_alerts_compare.py.

Evaluation comparison (same 219 cases each): baseline vs candidate-regressed FAIL (numerical-38 newly failing,
factual 135/135 vs 134/135, human agreement 11/12 vs 10/12); vs candidate-fixed PASS; vs candidate-slow FAIL (latency
p95 1.6x the baseline).

Not done here (owner): confirm the targets; copy the handoff file into the cluster repository and add the
Alertmanager route (group by alertname, slo; send_resolved); copy the dashboard into the jithendar.com repository.
`promtool check rules` runs in CI (ci-repo.yml), not locally. No migration, no production setting changed.
