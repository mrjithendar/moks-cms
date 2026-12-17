## D-414 Lab infrastructure policy, plan approvals and resource limits (KAN-209, Phase 30, 2026-12-17)

- **Why.** Phase 30 of the Lab plan (KAN-188): once a sandbox account exists (D-413), a Lab experiment must reach it
  only through an approved, bounded change. A generated Terraform plan could otherwise target production, open a public
  endpoint, grant itself administrator rights, run a local command or create far more than the experiment needs.
- **What existed.** Sandbox account records, the registry in Git and a credential broker that issues an hour of
  credentials narrowed to one experiment's region and role prefix (D-413, migration 0124). The Lab refuses commands
  that need cloud credentials (`seo-agent/app/execution/lab_limits.py`) and emulates clouds. Recipes carry
  `max_budget_usd`.
- **Gaps.** No policy for what infrastructure an experiment may create, no plan review, no record of who approved what,
  no check between approval and apply, and nothing that tells a Lab-owned resource from anyone else's.
- **Decision.**
  1. **Policy bundle in Git** (`src/lib/lab-cloud/policy/lab-infra-v1.json`, version `lab-infra/v1`), read by
     `src/lib/lab-cloud/infra-policy.ts` against `terraform show -json` plan output. It allows only the AWS provider,
     the regions eu-central-1, eu-west-1, eu-north-1 and us-east-1 (narrowed further by the account's own regions),
     at most 8 resources, and a minimal Lambda set: `aws_lambda_function` (memory ≤ 512 MB, timeout ≤ 60 s, reserved
     concurrency 0–2 and required), `aws_iam_role` (trusted only by lambda.amazonaws.com),
     `aws_iam_role_policy_attachment` (only AWSLambdaBasicExecutionRole), `aws_iam_role_policy` (no wildcard action or
     resource, no IAM, Organizations, account or role-assumption action), `aws_cloudwatch_log_group` (retention 1–7
     days, required) and `aws_lambda_function_url` (public only when the approval names it). Every resource must be
     named `moks-lab-<experiment>-…` and carry `moks:owner=moks-lab`, `moks:experiment=<experiment>` and
     `moks:expires-at` (an RFC 3339 time no more than 24 hours ahead). It refuses: a production account or one in the
     plan's provider configuration (`assume_role`, `allowed_account_ids`) other than the target; a region outside the
     list; any other provider or resource type; provisioners; actions other than create, read, update, delete and
     no-op; values unknown until apply where a limit depends on them; capacity above the limits; and administrator,
     power-user or IAM-full-access policies. Each refusal has a code and a message (`Reason`).
  2. **Limits per approval** (`limitsSchema`): maximum resources (default 8), Lambda memory (256 MB), timeout (30 s),
     reserved concurrency (1), invocations (1000), runtime (3600 s) and an optional cost estimate. The policy applies
     the stricter of the bundle and the approval's limits. Invocations, runtime and cost are recorded with the approval
     for the spend controls of D-415.
  3. **Approvals** (`lab_infra_approval`, migration 0125, `src/lib/lab-cloud/approvals.ts`). A submitted plan is
     evaluated at once and recorded as `pending` (allowed) or `denied` (with its reasons). The row binds the account,
     region, experiment, the plan digest (canonical JSON, the plan's own `timestamp` ignored), the source digest, the
     policy version and the limits. The raw plan is not stored: only a sanitised diff, with values Terraform marks
     sensitive shown as `(sensitive)`, values unknown until apply as `(known after apply)`, and credential-like strings
     redacted (`redact.ts`). Approving needs another person than the author (checked in code and by a database CHECK),
     a pending plan, the same policy version, an enabled account and the registry's agreement; it lasts 5 minutes to
     24 hours (default an hour, CHECK at most 24 hours). An approval can be invalidated with a reason;
     `POST /api/admin/lab/cloud/approvals/invalidate-stale` invalidates every approval whose account is no longer
     enabled or whose policy version is not the active one. One open plan per experiment and digest.
  4. **Apply gate** (`src/lib/lab-cloud/apply-gate.ts`, `checkBeforeApply`), called immediately before `terraform
     apply`. It blocks unless provisioning is on (`LAB_CLOUD_PROVISIONING=on`, default off; D-415 adds a kill switch),
     the approval exists, is approved and not expired, the account, region and experiment match, the account is still
     enabled and an approved sandbox, the policy version, source digest and plan digest are the approved ones, and a
     fresh evaluation of the plan still allows it. Any exception (the policy engine or database unavailable) blocks:
     it fails closed. Every check is audited (`lab.cloud.apply.allowed`, `lab.cloud.apply.blocked`) and counted
     (`moks_lab_cloud_apply_checks_total{result,reason}`). An applied approval is marked `applied` and cannot pass the
     gate again.
  5. **Cleanup stays independent** (`src/lib/lab-cloud/ownership.ts`): whether a resource is the Lab's and due for
     deletion is read from its tags alone (`verified`, `partial`, `foreign`), never from the policy engine, an approval
     or a switch, so cleanup works while the gate blocks (D-415).
  6. **Admin.** The Lab settings section gains an expandable "Infrastructure plan approvals" list (no new page or tab):
     experiment, account and region, author, digests, policy version, the sanitised diff, the decision with its reasons,
     the approval state and the actions Approve for 1 hour and Invalidate. Admin-only API:
     `GET/POST /api/admin/lab/cloud/approvals`, `PATCH /api/admin/lab/cloud/approvals/:id`,
     `POST /api/admin/lab/cloud/approvals/invalidate-stale`.
  7. **Alerts** (group `jithendar-com-lab-cloud`): `LabCloudApplyGateError` and `LabCloudPlanChangedAfterApproval`.
- **Tests.** `tests/lab-cloud-plans.test.ts` with Terraform plan fixtures in `tests/fixtures/lab-infra` (minimal Lambda,
  production target, forbidden region, excessive capacity, public URL, provisioner, unknown provider, IAM wildcard,
  missing tags): the policy decisions, the sanitised diff, canonical digests, separation of author and approver, the
  gate (allowed once, plan changed, source changed, target changed, expired, provisioning off, account disabled, other
  policy version, engine down), cleanup by tags, the page and the migration with its rollback.
- **Not wired.** Nothing runs `terraform` yet and no caller invokes the gate in production; provisioning is off by
  default. Plans are submitted through the admin API, which makes the signed-in admin the author: on a site with one
  admin, that person cannot approve their own plan. The intended author is the Lab (an internal submission route with
  the Lab's own token), which is not built yet.
- **Rollback.** Freeze provisioning (`LAB_CLOUD_PROVISIONING` off, or the D-415 kill switch): every apply is blocked,
  cleanup continues. To return to the last approved policy, revert the bundle change in Git (a reviewed pull request),
  deploy, and run "invalidate stale" so approvals made under the other version cannot be applied. The schema rollback
  (`src/db/rollback/0125_lab_infra_approval.down.sql`) drops the approvals table; with no approval the gate blocks
  everything.

### Runbook: apply gate error

`LabCloudApplyGateError` fires when the gate failed closed: the policy engine threw or the database could not be read.
Nothing was applied. Read the `lab.cloud.apply.blocked` audit entries with reason `gate_error` and the web logs for the
error, fix the cause (a malformed policy bundle after a deploy, a database outage), and let the Lab retry. Do not turn
provisioning on to work around it.

### Runbook: plan changed after approval

`LabCloudPlanChangedAfterApproval` fires when an approved plan was blocked at apply because the plan or its source
digest differs from what was approved. Treat it as a tampering signal until explained: invalidate the approval, compare
the new plan with the approved sanitised diff, find what changed it (a provider upgrade, a changed module, an edited
experiment), and submit the new plan for a fresh approval.
