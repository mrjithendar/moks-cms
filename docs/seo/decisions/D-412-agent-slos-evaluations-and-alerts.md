## D-412 Agent SLOs, candidate evaluations and deduplicated SLO alerts (KAN-207, 2026-12-17)

- **Why.** Phase 28 of the Lab plan (KAN-188 child KAN-207): catch a reliability or factual-quality regression before
  a model, prompt or skill change reaches readers. Before this, the repository had per-symptom alerts (failed runs in
  6 hours, stale flows, Lab worker down) and a labelled quality regression set (D-400), but no SLI with a written
  formula, window and target, no way to compare two versions on the same cases, and no generated, checked SLO rules.
- **What existed (reused).** Agent metrics in `seo-agent/app/metrics.py` (`seo_flow_runs_total` counted once per run
  end, `seo_flow_retries_total` per retried attempt, `seo_flow_step_duration_seconds`, `seo_llm_cost_usd_total`,
  `seo_lab_evidence_total`); web metrics in `src/lib/metrics.ts` (`moks_editorial_oldest_item_seconds`,
  `moks_editorial_publications_total`); hand-written alert files folded by `scripts/build-alerts.py` into the miniKube
  handoff file; the quality regression dataset and runner (`src/lib/editorial/quality/regression.ts`, D-400) with its
  Python parity test; the Alertmanager webhook with notification dedupe and the admin test alert (D-374, D-396).
  Grafana dashboards live in the jithendar.com repository (D-020).
- **Gaps found.** No SLI definitions or owners; no burn-rate alerts; nothing proved an empty window is not 100 %; no
  candidate/baseline comparison or thresholds; no human-scored drafts; build-alerts accepted alerting rules only; no
  queue-age, cost-per-draft or evidence-coverage SLI; no dashboard artefact for the agent.
- **Decision.**
  1. **One spec.** `docs/slo/agent-slos.yml` (version `2026-12-17.1`, zod-checked by `src/lib/slo/spec.ts`) holds each
     SLI's formula (PromQL with `$window`), window, exclusions, proposed SLO, owner and version. The recording rules and
     alerts (`docs/slo/prometheus-rules.yml`) and the Grafana dashboard (`docs/slo/grafana/agent-slos.json`) are
     generated from it by `npm run slo:rules`; `scripts/build-alerts.py` now also reads the rules file (and accepts
     recording rules), so the miniKube handoff file carries them.
  2. **Unknown is not a number.** Ratio rules divide by `(valid > 0)` and fall back to `vector(0)` for the numerator:
     an empty window has no series (no alert, the dashboard says "unknown (no data)"), a window where everything failed
     reads 0 %. The offline evaluator (`src/lib/slo/evaluate.ts`) returns `unknown` with `value: null` and treats fewer
     than `min_samples` as unknown too.
  3. **Retries do not inflate success.** The flow SLI reads `seo_flow_runs_total`, which counts a run once when it ends;
     the evaluator deduplicates records by run id and judges the last attempt. A pytest drives a run through two
     retries and checks one success, no failure, two retries.
  4. **Deduplicated alerts.** Alerts read only the recording rules (one series per SLO, labels `severity` and `slo`),
     wait their `for`, and the slow burn-rate alert is suppressed (`unless`) while the fast one fires. Alertmanager
     groups by `alertname` and `slo` with `send_resolved` (cluster side, RUNBOOK.md "Routing"); the site's webhook keeps
     its 10-minute copy dedupe and now prints the `recovery` annotation on resolved notices.
  5. **Candidate against baseline.** `src/lib/slo/compare.ts` runs the same cases (the 207 labelled regression cases,
     now including KAN-207's known factual mismatches, and 12 human-scored drafts) for two versions (model, prompt and
     skill identifiers) and judges each metric against `docs/slo/eval-thresholds.json` (versioned); the baseline in
     force is `docs/slo/eval-baseline.json`. Too few samples makes a comparison inconclusive, never a pass. In CI the
     versions are fixtures over the deterministic quality code; no model is called. `npm run slo:eval` writes
     `docs/slo/evaluation/comparison.md` and `results.json` with sample counts.
  6. **Delivery tests reach a test channel only.** `src/lib/slo/delivery.ts` is a dry run unless `ALERT_TEST_CHANNEL`
     is set and the caller passes a sender; there is no default sender. Real delivery stays Alertmanager → webhook.
  7. **Nothing else changes.** No publishing, approval or quality gate is relaxed or tightened; no production setting,
     migration or cluster change. Targets are proposals for the site owner to confirm.
- **SLIs (spec 2026-12-17.1, owner: site owner).**

  | SLI | Formula (short) | Window | Proposed SLO | Exclusions | Alerts |
  | --- | --- | --- | --- | --- | --- |
  | flow_success v1 | succeeded / (succeeded + failed + timed_out) ended runs of the 8 drafting-pipeline flows | 30d | >= 95 % | cancelled, paused_budget, retried attempts, other flows | fast burn 6x (6h, 1h), slow 1x (3d, 6h) |
  | queue_age v1 | max oldest-item age in article_research, article_drafted, images_generated | 5m | <= 6 h | waiting for a person or the policy, failed states, not yet due | over for 30m |
  | stage_latency_p95 v1 | histogram_quantile(0.95) of drafting flows' step durations | 1h | <= 600 s | slot and retry waits, other flows | over for 30m (5 steps min) |
  | cost_per_published_draft v1 | drafting LLM cost / posts published | 7d | <= $1.50 | Ask the Blog and reports; no publication = unknown | over for 1h (3 min), info |
  | evidence_coverage v1 | signed / (signed + rejected) Lab evidence | 30d | >= 90 % | signing off, never-started runs | fast burn 4x, slow 1x |

- **Acceptance.** (1) A seeded failing factual case (`numerical-38` answered "supported" by `candidate-regressed`)
  fails the comparison and passes again in `candidate-fixed`; a seeded latency spike fires
  `AgentSloStageLatencyP95High` after its 30 minutes and resolves, and failing runs fire and resolve the fast burn
  (tests/slo-evaluate.test.ts, tests/agent-eval-compare.test.ts). (2) Empty windows are unknown; retries and a
  duplicated end count once; a notification delivered twice is sent once (tests/slo-evaluate.test.ts,
  tests/slo-alert-delivery.test.ts, seo-agent/tests/test_slo_metrics.py). (3) The committed rules equal the generated
  ones, appear unchanged in the handoff file, and select only metrics the web app or agent exports
  (tests/slo-rules.test.ts, scripts/tests); the comparison report with sample counts is
  `docs/slo/evaluation/comparison.md`.
- **Rollback.** Restore the previous `docs/slo/agent-slos.yml`, `eval-thresholds.json` and `eval-baseline.json` (git
  revert), run `npm run slo:rules` and `python3 scripts/build-alerts.py`, and copy the handoff file to the cluster
  repository as usual; to drop the SLO rules entirely, revert the build-alerts source line too. Evaluation results in
  `docs/slo/evaluation/` and the labelled cases are kept. The publishing and quality gates are not in these files and
  are untouched by a rollback. No migration.
- **Needs (owner).** Confirm or change the proposed targets; copy the regenerated handoff file into the cluster
  repository and add the Alertmanager route (group by alertname, slo; send_resolved); copy the dashboard JSON into the
  jithendar.com repository's grafana/ folder. A real candidate comparison needs recorded runs started by the owner
  under a budget.
