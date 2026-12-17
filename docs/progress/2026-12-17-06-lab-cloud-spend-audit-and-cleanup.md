## Lab cloud spend control, append-only audit and cleanup of abandoned resources (D-415, KAN-210, Phase 31, 2026-12-17)

- Migration 0126 (rollback `src/db/rollback/0126_lab_cloud_spend.down.sql`, refuses while resources are not cleaned
  up, keeps the audit): `lab_cloud_budget`, `lab_cloud_reservation` (one per experiment), `lab_cloud_charge` (unique
  billing line id), `lab_cloud_resource` (inventory), `lab_cloud_audit` (append-only trigger), quarantine columns on
  `lab_cloud_account`.
- `src/lib/lab-cloud/spend.ts`: budgets, atomic reservations under an advisory lock per tenant, unknown estimates to
  review, hard limits that stop an experiment and revoke it, idempotent charges. `control.ts`: provisioning kill switch
  (default off, unreadable = off). `reconciler.ts`: tags-only cleanup with inventory match, quarantine of incomplete
  tags and of accounts that refuse cleanup, rebuild after lost state, `cloudSideSweep()`. `cloud-audit.ts`.
- Apply gate also requires the switch, an unquarantined account and a reserved budget; the broker refuses a
  quarantined account.
- Admin API: `/api/admin/lab/cloud/control` (GET, PUT), `/budgets` (PUT), `/reservations/:id` (PATCH),
  `/accounts/:id/quarantine` (POST lift). Lab settings: expandable "Cloud spend, resources and cleanup".
- Metrics and alerts `LabCloudResourceQuarantined`, `LabCloudAccountQuarantined`, `LabCloudCleanupOverdue`,
  `LabCloudSpendNeedsReview`, with runbooks and the cloud-side expiry design (example Terraform, documentation only)
  in D-415.
- Tests: `tests/lab-cloud-spend.test.ts`. Not wired: no real inventory adapter, billing reader or scheduled job.
