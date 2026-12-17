## D-441 Lab cloud sessions are scoped to the experiment's own resources, and destroy gets a delete-only session (KAN-188 WS4, 2026-12-17)

- **Why.** The KAN-188 review of the AWS sandbox (items 21, 26) found two gaps in the credential broker
  (`src/lib/lab-cloud/broker.ts`, KAN-208):
  1. The experiment session allowed `lambda:*` and the log-group writes on `"*"` in its region, while the
     `lab-sandbox-aws` module in k8s-deployments (PR #195) now scopes the broker role to `moks-lab-*` functions and
     log groups. STS intersects the two, so the session was wider than it needed to be.
  2. Destroy asked for an ordinary experiment session. After a hard-limit stop revoked the experiment, or a failed
     cleanup quarantined the account (D-415), the broker refused that session, so nothing could remove what the
     experiment had left: the run stayed `cleanup_failed` until the hourly sweeper or a person removed it.
- **What changed.**
  - The experiment session allows Lambda and its log groups only on `moks-lab-<experiment>-*` (and their versions and
    streams), reads that cannot name one resource (`READ_ONLY_ACCOUNT_WIDE`) on `"*"`, and denies the three creates in
    `TAGGED_CREATES` unless the call carries `moks:owner=moks-lab`. Roles also get the list and untag calls destroy needs.
  - `IssueRequest.purpose: "cleanup"`: a session issued even when the experiment is revoked or the account is
    quarantined or no longer enabled. It is still refused for a revoked account, a production account, a wrong tenant
    or region and an invalid token. Its session policy (`cleanupSessionPolicy`) reads, and deletes only the experiment's
    own functions, log groups, roles and Terraform state; it denies every create, update, invoke, attach and pass, and
    `sts:AssumeRole`. The audit entry and the `seo_lab_cloud_sessions_issued_total` metric carry the purpose.
  - The lifecycle's destroy step (`src/lib/lab-experiments/lifecycle/lifecycle.ts`) asks for the cleanup session.
- **Not changed.** No migration, no setting, nothing on by default: `LAB_CLOUD_CREDENTIALS` is still off in
  production and no account is connected. The infrastructure policy `lab-infra/v1` still allows
  `aws_iam_role_policy`, which both sessions and the module's boundary deny; an approved plan with an inline role
  policy fails at apply. Removing it is a new policy version (approvals are bound to the version), left to the owner.
- **Tests.** `tests/lab-cloud-accounts.test.ts`: the experiment session's resources, account-wide reads and the
  tag-on-create deny; a cleanup session after a revocation and a quarantine (delete-only, no create, audited as
  cleanup) and refused for a revoked account. `tests/lab-experiments-lifecycle.test.ts`: apply on an experiment
  session, destroy on a cleanup session.
- **Rollback.** Revert the commit. Nothing is stored differently.
