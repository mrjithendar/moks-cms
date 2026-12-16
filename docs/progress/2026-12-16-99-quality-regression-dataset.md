## A labelled quality regression dataset runs in CI (D-400, KAN-176, 2026-12-16)

- 115 labelled cases (contradictions, numbers with units, first-person claims, versions, duplicate topics, invalid
  citations, incorrect commands, writing quality, fabricated images, approvals and blockers) run against the
  deterministic quality code on every change. A case that stops giving its expected outcome fails CI.
- First run: 112 pass, 3 known failures linked to tickets (KAN-175, KAN-171, a KAN-160 follow-up), 0 regressions.
- `npm run quality:regression` writes the report and the run history to `docs/quality/regression/`.
- No model, no spend, no migration. Rollback: revert the PR.
