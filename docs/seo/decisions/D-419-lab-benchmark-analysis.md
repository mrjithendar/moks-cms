## D-419 Lab benchmark analysis: immutable raw results, versioned statistics, measured spend apart from estimates (KAN-214, Phase 35, 2026-12-17)

- **Why.** Phase 35 of the Lab plan (KAN-188): compare equivalent Python and Go Lambda handlers without presupposing a
  winner. The figures have to be recomputable from the raw records, say how many samples they rest on and how sure they
  are, refuse to compare handlers that did not return the same output, and claim nothing beyond the configurations
  that were measured.
- **What existed.** The recipe `aws-lambda-python-vs-go@1` fixes the region, arm64, payloads, concurrency 1, memory
  128/256/512/1024 MB and the repeats (3 rounds, 20 cold, 200 warm per cell). Phase 33 (D-417) generates the handlers
  and the harness, and leaves out memory sizes the infrastructure policy forbids (`lab-infra/v1` allows at most
  512 MB, so 1024 MB is excluded with its reason). Phase 34 (D-418) runs the workload; Phase 31 (D-415) records billing
  lines in `lab_cloud_charge`. Nothing stored or analysed the results.
- **Decision.**
  1. **Harness `lab-gen/v2`** (`generator/harness.ts`). Every request is written as one JSON line, also when it fails:
     round, seq, memory, payload, intended cold or warm, runtime, status (`ok | error | throttled | mismatch`), client
     latency, the expected and actual output digests, and the platform REPORT values (duration, billed duration, max
     memory, init duration). A mismatch stops the run.
  2. **Raw results are immutable** (migration `0129_lab_benchmark.sql`, `lab_benchmark_raw`). Stored once per run and
     digest, with the matrix (from the approved spec: region, architecture, concurrency, memory sizes, the excluded
     sizes and why, payloads, runtime versions, repeats) and the build (generator, source digest, build flags, package
     sizes and hashes). The build's source digest must equal the run's. A trigger refuses UPDATE, DELETE and TRUNCATE.
  3. **Analysis is pure and versioned** (`benchmark/analysis.ts`, `lab-bench/v1`; `benchmark/stats.ts`). Cold and
     warm are split by the platform's initialization evidence (init duration present), not by intent; a request meant
     cold that ran warm is counted warm and flagged. Per memory x payload x runtime x start: n, mean with a Student t
     95 % interval, sd, min, max, p50, p95 (n >= 20) and p99 (n >= 100) by linear interpolation (type 7), each with a
     distribution-free 95 % order-statistic interval where one exists. Go minus Python on billed duration by Welch's
     interval, read only for that cell ("in this configuration").
  4. **Rejected, not summarised**, when any handler output differs from the expected output, a record falls outside
     the matrix, a seq repeats, or a payload was checked against two expected outputs: no timing from the run is used.
  5. **Flags**: missing data (fewer samples than planned), insufficient cold starts (fewer than 10), throttling, errors,
     missing REPORT lines, outliers beyond 3 IQR (kept in the figures), intended cold observed warm.
  6. **Cost**: measured spend is the sum of the experiment's billing lines. Per-million figures are estimates, made
     only from a price list the owner supplies with its source, date, region and architecture matching the run; no
     price is built in.
  7. **Summaries** (`lab_benchmark_summary`) keep the analysis version, status (`valid | rejected | invalidated`) and
     the price list used; one current summary per raw set and version.
- **Rollback.** Raw results are kept. Invalidate the affected summaries (with a reason) and regenerate them with the
  last validated analysis version (`regenerate`, `LAST_VALIDATED_ANALYSIS`). The down migration refuses while raw
  results exist; export them first (`GET /api/admin/lab/experiments/:id/benchmark/raw/:rawId`).
- **API** (admin): `GET /api/admin/lab/experiments/:id/benchmark`; `POST` with `action` `record`, `analyse`,
  `invalidate` or `regenerate`; `GET .../benchmark/raw/:rawId` to export.
- **Tests.** `tests/lab-benchmark-analysis.test.ts` with the fixed raw set `tests/fixtures/lab-bench/`; its expected
  figures were computed separately (Python `statistics`, exact binomial), not by the code under test.
- **Open.** No live run has happened: the Terraform runner is not wired and provisioning, spend and the real account
  are owner decisions. 256 MB and 1024 MB: 256 MB is in the recipe; 1024 MB stays excluded until the policy allows it.
