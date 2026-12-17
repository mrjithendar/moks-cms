## Lab benchmark analysis: Python versus Go on Lambda with reproducible statistics (D-419, KAN-214, Phase 35, 2026-12-17)

- Harness `lab-gen/v2` writes every request, failures included, with output digests and REPORT values.
- Migration 0129: immutable `lab_benchmark_raw` (append-only trigger) and versioned `lab_benchmark_summary`.
- Analysis `lab-bench/v1`: cold and warm split by init evidence; mean with t interval, p50/p95/p99 only with enough
  samples, distribution-free percentile intervals, Welch difference per cell; rejects unequal output; flags missing
  data, too few cold starts, throttling, errors, outliers.
- Measured spend from billing lines kept apart from per-million estimates, which need an owner-supplied dated price
  list.
- Admin API to record, analyse, invalidate, regenerate and export.
- Tests: `tests/lab-benchmark-analysis.test.ts` against a fixed raw set with independently computed figures.
- Open: no live run; runner, provisioning, spend and the real account are owner decisions.
