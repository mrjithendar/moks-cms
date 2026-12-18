## Lab run history, evidence reuse and cost links wired into the Lab run lifecycle (KAN-218, KAN-219, D-446, 2026-12-18)

### What changed

- `src/lib/lab/run-lifecycle.ts` (new): one seam for the Lab run lifecycle. `labRunFinished` records a finished run's
  sanitised outcome (`recordOutcome`, KAN-218) and links it for cost (`linkRun`, KAN-219); `reuseBeforeDispatch` asks
  `findReusableEvidence` before a run is dispatched; `recipeRunFinished` maps an accepted signed recipe run from the
  evidence callback. None of them throws: an error is a structured `lab_run_history_skipped` warning.
- `src/lib/lab-experiments/lifecycle/history.ts` (new): pure mapping of a cloud experiment run to an outcome row, a
  cost link and an exact reuse request.
- `src/lib/lab-experiments/lifecycle/lifecycle.ts`: `runExperiment` asks the reuse gate after the apply gate and before
  anything is applied; `cleanup` reports the finished run (completed and cleanup_failed). Reverify and recovery add
  nothing (a run is reported once, idempotently).
- `src/lib/lab/evidence-ingest.ts`: the evidence callback records an accepted recipe run when the post carries the
  runner's document (`recipeEvidence`) whose digest matches the envelope.
- Switches: outcomes are stored while `LAB_LEARNING_SUGGESTIONS`, `LAB_EVIDENCE_REUSE` or `LAB_COST_FORECAST` is on;
  links only with `LAB_COST_FORECAST`; reuse only with `LAB_EVIDENCE_REUSE`. All off: no store call at all.
- No migration, no new table, API or Python change.
- Docs: D-446; D-423 and D-424 "not wired" notes updated; KAN-188 acceptance matrix rows KAN-218/219 and item 10;
  user guide (Lab execution history and cost forecasts).
- Tests: `tests/lab-run-lifecycle.test.ts` (new), `tests/lab-experiments-lifecycle.test.ts` (new block; the plan fixture's
  fixed expiry 2026-12-17T20:00:00Z is replaced with a future time, as it had expired and failed every test there).

### Commands and results

See the pull request for lint, typecheck, vitest and build results.

### Open issues

- Reuse cannot hit for cloud experiment runs yet: they carry no signed v3 evidence, so the gate refuses ("no signed
  evidence") and the run runs. The hook is in place for when they do.
- The seo-agent has no recipe dispatcher and Lab dispatch is paused (D-444), so nothing posts `recipeEvidence` yet.
- Other tests on master use fixtures with the same expired 2026-12-17T20:00:00Z expiry (lab-media, lab-publication,
  lab-benchmark-analysis and others) and fail since that time; not changed here.

### Manual steps

None. Turn the switches on in Settings when wanted; nothing changes while they are off.
