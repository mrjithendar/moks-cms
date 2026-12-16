## Lab attestation v2: signed output, runtime and article (KAN-182, D-382, 2026-12-16)

- **What changed.** The lab manager signs each run's output digest, runtime facts and the article and draft it ran
  for (attestation v2). The reader's "How we tested this" shows a pass only when the stored output is still what the
  lab signed and the attestation is for this post; v1 passes show as "partial attestation". Where the examples ran
  is worded only from signed runtime facts. A Git article's unsigned pass is stored as "Not verified by the Lab".
  New metric `moks_lab_attestation_failures_total{reason, where}`.
- **Files.** seo-agent: `app/execution/verification_record.py`, `app/execution/lab.py`, `app/main.py`,
  `app/flows/lab_verify.py`, fixtures `verification-record.json` (v2) and `verification-record-v1.json`, tests.
  Web: `src/lib/editorial/verification-summary.ts`, `src/lib/editorial/git-import.ts`, `src/lib/metrics.ts`,
  `src/components/HowWeTested.tsx`, `src/lib/user-guide.ts`, tests.
- **Checks.** See the PR for command output: seo-agent ruff, mypy, pytest; web lint, typecheck, vitest, build.
- **Manual steps.** None. No migration, no setting, no infrastructure change.
