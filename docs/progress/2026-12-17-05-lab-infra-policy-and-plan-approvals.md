## Lab infrastructure policy, plan approvals and resource limits (D-414, KAN-209, Phase 30, 2026-12-17)

- Policy bundle `src/lib/lab-cloud/policy/lab-infra-v1.json` (version `lab-infra/v1`) and its evaluator
  `src/lib/lab-cloud/infra-policy.ts` for `terraform show -json` plans: AWS only, allowed regions, a minimal Lambda
  resource set with capacity limits, ownership and expiry tags, no provisioners, no unapproved public endpoint, no
  privilege escalation, no production or other account. Canonical plan and source digests and a sanitised diff.
- New table `lab_infra_approval` (migration 0125, rollback `src/db/rollback/0125_lab_infra_approval.down.sql`):
  author and approver must differ, approvals expire within 24 hours, digests, target, policy version and limits bound.
- `approvals.ts` (submit, approve, invalidate, invalidate stale), `apply-gate.ts` (checks again immediately before
  apply, fails closed, audited and counted; provisioning off unless `LAB_CLOUD_PROVISIONING=on`), `ownership.ts`
  (cleanup reads tags only).
- Admin API `/api/admin/lab/cloud/approvals` (GET, POST), `/approvals/:id` (PATCH), `/approvals/invalidate-stale`
  (POST); expandable "Infrastructure plan approvals" list in the Lab settings section.
- Metric `moks_lab_cloud_apply_checks_total`; alerts `LabCloudApplyGateError`, `LabCloudPlanChangedAfterApproval`.
- Tests: `tests/lab-cloud-plans.test.ts` with fixtures in `tests/fixtures/lab-infra`.
- Off by default. Nothing runs Terraform yet; an internal submission route for the Lab is still to build.
