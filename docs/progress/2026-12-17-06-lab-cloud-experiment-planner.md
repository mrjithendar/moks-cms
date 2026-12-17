## Cloud experiment planner: recipes, prerequisite probes, waiting reasons and resume once (D-416, KAN-211, Phase 32, 2026-12-17)

- Versioned recipe `src/lib/lab-experiments/recipes/aws-lambda-python-vs-go.v1.json` and the specification compiler
  `src/lib/lab-experiments/spec.ts` (canonical digest; unsupported providers and emulators refused).
- Read-only prerequisite probes `prerequisites.ts` and `probes-live.ts` with one reason code and remedy per missing
  prerequisite; Phase 21 tool catalogue snapshot `lab-tools.snapshot.json` (regenerate with
  `python3 scripts/lab-tools-snapshot.py`).
- Planner `planner.ts`: draft, waiting for prerequisites, ready for approval, approved, queued; owner mailed once per
  new set of reasons; resume rechecks drift and prerequisites and queues the generate stage once.
- New tables `lab_experiment`, `lab_experiment_stage` (migration 0127, rollback
  `src/db/rollback/0127_lab_experiment.down.sql`).
- Admin API `/api/admin/lab/experiments` (GET, POST), `/:id` (GET, PATCH), `/:id/probe`, `/:id/approve`,
  `/:id/resume`, `/:id/cancel` (POST).
- Gauge `moks_lab_experiments{status}`, alert `LabExperimentWaiting`; `LAB_CLOUD_PLANNING` in `.env.example`.
- Tests: `tests/lab-experiments-plan.test.ts`, `seo-agent/tests/test_lab_experiment_tools_snapshot.py`.
- Budget probe reads Phase 31's budget and usage (read-only). Open: live quota and IAM boundary readers (until then
  real experiments wait with `*_unverified`); the session
  policy has no `logs:FilterLogEvents`. Nothing provisions; Phase 33 consumes the queued job.
