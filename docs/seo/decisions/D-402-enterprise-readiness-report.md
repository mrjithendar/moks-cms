## D-402 An evidence-based enterprise readiness report decides when epic KAN-158 is done (KAN-181, 2026-12-16)

- **Why.** Enterprise hardening requirement 27 (Jira KAN-181, epic KAN-158) and sections 6 to 8 of the independent
  review of 2026-12-16: the epic needs measurable acceptance criteria, a clear split between code that is written,
  verified in CI, deployed and verified in production, exact steps for what only the owner can do, and one list of
  every remaining defect, open ticket, production dependency and owner action. Merged code alone had been read as
  "done".
- **What changed.**
  1. `docs/engineering/enterprise-readiness-report.md` (new): the verdict; the final acceptance criteria (A1 to A9 from
     the review's section 7, B1 to B14 from KAN-181's description), each with its metric, method, current evidence,
     state (Pass, Fail, Open, Blocked) and what is missing; every ticket by its highest evidence stage; acceptance
     criteria per ticket for KAN-185, KAN-165, KAN-167, KAN-170, KAN-178 and KAN-181 and a table for the rest; the
     remaining defects; step-by-step owner actions; production dependencies and limits.
  2. `tests/enterprise-readiness-report.test.ts` (new): fails if the report is missing, if a criterion has an unknown
     state, if a criterion is Pass without a link to its evidence, if the verdict says ready while any of A1 to A9 is
     not Pass, or if a ticket of the epic is missing or listed twice.
  3. The tracker's KAN-181 row and section point to the report.
- **Not done here.** No code path, setting, schedule, budget, alert rule, Kubernetes object or production record was
  changed. The 72-hour observation (KAN-178) and the 20-draft human evaluation were not started: both need the owner.
  KAN-181 stays out of Done while any final acceptance criterion is not Pass.
- **Rollback.** Revert the pull request; nothing else depends on the report.
