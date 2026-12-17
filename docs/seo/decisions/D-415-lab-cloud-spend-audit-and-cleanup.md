## D-415 Lab cloud spend control, append-only audit and recovery of abandoned resources (KAN-210, Phase 31, 2026-12-17)

- **Why.** Phase 31 of the Lab plan (KAN-188): once experiments can reach a sandbox account (D-413) through approved
  plans (D-414), money can be spent and resources can be left behind: an experiment can cost more than intended, two
  experiments can claim the same budget, billing arrives a day late, the CMS can lose its state or K3s can be down
  when a resource expires, and a cleanup role can lose its permissions.
- **What existed.** Sandbox accounts, short-lived credentials and revocation (D-413); the policy bundle, approvals with
  limits (resources, invocations, runtime, optional estimate) and the apply gate, with provisioning off unless
  `LAB_CLOUD_PROVISIONING=on` (D-414); ownership read from tags alone (`ownership.ts`). Elsewhere, the DataForSEO
  budget holds (`dataforseo_budget_holds`, D-340) reserve spend atomically under an advisory lock.
- **Gaps.** No budget, no reservation, no hard limit, no record of charges, no runtime kill switch, no audit trail
  that cannot be edited, no inventory of what the Lab created and nothing that removes abandoned resources.
- **Decision.**
  1. **Budgets** (`lab_cloud_budget`, migration 0126): per tenant, a limit per experiment, per day and per month (each
     no larger than the next). No row: nothing can be reserved, so nothing is applied. Set on the Lab page or with
     `PUT /api/admin/lab/cloud/budgets`.
  2. **Reservations** (`lab_cloud_reservation`, unique per experiment, `src/lib/lab-cloud/spend.ts`): before apply the
     experiment reserves its estimated cost in one transaction under `pg_advisory_xact_lock` for its tenant, the
     pattern of D-340, so two experiments racing for the same dollars cannot both get them. Usage for the day and the
     month counts, per reservation, the larger of its estimate and what billing has charged so far (the estimate holds
     the place until late charges exceed it), plus charges no reservation claims. A reservation is refused (audited,
     not stored, so the experiment can try again) when the account is not enabled or is quarantined, a limit is above
     the hard limits, the tenant has no budget or a limit would be exceeded. **An unknown estimate** is stored as
     `needs_review`; an admin sets the estimate (`PATCH /api/admin/lab/cloud/reservations/:id`), and the same budget
     check reserves or refuses it. The apply gate (D-414) now also requires a `reserved` reservation on the same
     account (`no_reservation` otherwise).
  3. **Hard limits** (`HARD_LIMITS`: 8 resources, 10 000 invocations, 4 hours of runtime per experiment) apply whatever
     billing says. A reservation above them is refused; usage the Lab observes (`recordUsage`) past the reservation's
     own limits stops the experiment: the reservation reads `stopped`, the experiment is revoked (`lab_cloud_revocation`,
     so the broker refuses new credentials) and the reconciler treats its resources as due at once.
  4. **Charges** (`lab_cloud_charge`, primary key the provider's billing line id): a delayed, repeated or replayed line
     is stored once; an experiment's charged amount is recomputed from its stored lines, never incremented, so
     nothing is counted twice.
  5. **Kill switch** (`src/lib/lab-cloud/control.ts`, setting `lab_cloud.provisioning`, default **off**). Provisioning
     needs both the switch and `LAB_CLOUD_PROVISIONING=on`; a switch that cannot be read counts as off. The apply gate
     checks it; cleanup never reads it. `GET/PUT /api/admin/lab/cloud/control`.
  6. **Append-only audit** (`lab_cloud_audit`, `cloud-audit.ts`): every budget, reservation, review, charge import,
     switch change, apply-gate decision, quarantine and cleanup decision. A trigger refuses UPDATE, DELETE and
     TRUNCATE; the one update allowed is a personal-data erasure replacing the actor with "erased user", as for
     `seo_publication_audit` (D-383). Details pass through `redact()` and name accounts and resources by id.
  7. **Inventory and reconciler** (`lab_cloud_resource`, `src/lib/lab-cloud/reconciler.ts`). The Lab records what it
     applied (`recordApplied`, source `apply`). The reconciler lists the account through an adapter and decides by
     tags alone, never by the policy engine, an approval or the switch:
     - no Lab tag: not the Lab's; never recorded or touched;
     - incomplete Lab tags: `quarantined`, alerted, never deleted;
     - complete tags but an experiment the CMS cannot tie to this account (no recorded resource, approval or
       reservation): `unknown`, alerted, kept;
     - complete tags, in the inventory and expired (or its experiment stopped): deleted;
     - the cloud refuses a delete or the listing (permission denied): `delete_failed`, the **account is quarantined**
       (`quarantined_at`, `quarantine_reason`): no new session, reservation or apply until an admin lifts it
       (`POST /api/admin/lab/cloud/accounts/:id/quarantine`); no further delete in that run;
     - **lost CMS state** (no inventory rows for the account): the inventory is rebuilt from tags (source `rebuilt`);
       only experiments the CMS can still prove it ran (approvals, reservations) are deleted; the rest stay `unknown`;
     - recorded resources the cloud no longer lists become `gone`.
  8. **Cloud-side expiry** (design only, below): a function in each sandbox account deletes verified, expired Lab
     resources on a schedule, so expiry does not depend on K3s or the CMS. `cloudSideSweep()` is the same rule in
     code and is what the tests run with no database.
  9. **Admin.** The Lab settings section gains "Cloud spend, resources and cleanup" (expandable, no new page or tab):
     the switch with Turn provisioning on/off, the environment flag, each tenant's budget with today's and this month's
     use and a form to set it, reservations with Set estimate for those waiting, quarantined accounts with Lift
     quarantine, and the inventory with each resource's state and note. Admin-only.
  10. **Metrics and alerts.** `moks_lab_cloud_reservations_total{outcome}`, `moks_lab_cloud_cleanup_total{outcome}`,
      `moks_lab_cloud_quarantined_accounts`, `moks_lab_cloud_resources{state}`, `moks_lab_cloud_overdue_resources`,
      `moks_lab_cloud_reservations_needing_review`. Alerts in group `jithendar-com-lab-cloud`:
      `LabCloudResourceQuarantined`, `LabCloudAccountQuarantined` (critical), `LabCloudCleanupOverdue`,
      `LabCloudSpendNeedsReview`.
- **Not wired (requires manual configuration and the owner's approval).** No real inventory adapter
  (`notWiredInventory` refuses to list), no billing export reader and no scheduled reconciler job exist; nothing here
  calls a cloud. The cloud-side function is a design. Budgets start empty and the switch starts off.
- **Tests.** `tests/lab-cloud-spend.test.ts`: race on one budget, per-experiment / daily / monthly limits, no budget,
  hard limits, unknown estimate and review, delayed and repeated charges, a hard-limit stop (revocation, early
  cleanup), the kill switch (default off, unreadable, apply blocked while cleanup deletes), apply without or with a
  waiting reservation, the reconciler (only verified, expired, inventoried resources deleted; incomplete tags
  quarantined; unrelated resources untouched; unknown experiments kept), refused cleanup and listing (account
  quarantined, broker and reservations refused, lifted), lost CMS state, the cloud-side sweep with no database, the
  append-only audit, the page and an admin-only route, and migration 0126 with its rollback.
- **Rollback.** Turn the switch off (or unset `LAB_CLOUD_PROVISIONING`): nothing new is applied; cleanup continues.
  The schema rollback (`src/db/rollback/0126_lab_cloud_spend.down.sql`) refuses while the inventory lists resources not
  cleaned up, drops budgets, reservations, charges, the inventory and the quarantine columns, and **keeps
  `lab_cloud_audit`** and its trigger: the audit trail outlives the feature. Drop it by hand only after exporting it.
  Roll back 0126 before 0125 and 0124 (later tables refer to earlier ones).

### Cloud-side expiry (design)

Each sandbox account runs its own sweeper, independent of K3s and the CMS: an EventBridge schedule every 15 minutes
invokes a small Lambda that lists resources tagged `moks:owner=moks-lab` (Resource Groups Tagging API), and deletes
those whose `moks:expires-at` is in the past and whose `moks:experiment` is well-formed. Its role may delete only
resources carrying the owner tag (`aws:ResourceTag/moks:owner`), so a bug cannot reach anything else. Resources with
incomplete tags are left for the CMS reconciler to quarantine. It is created once per sandbox account by the owner,
after review; this repository does not apply it. Example (Terraform, for documentation only, not applied):

```hcl
resource "aws_iam_role" "lab_sweeper" {
  name               = "moks-lab-sweeper"
  assume_role_policy = jsonencode({ Version = "2012-10-17", Statement = [{ Effect = "Allow", Principal = { Service = "lambda.amazonaws.com" }, Action = "sts:AssumeRole" }] })
}

resource "aws_iam_role_policy" "lab_sweeper" {
  role = aws_iam_role.lab_sweeper.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["tag:GetResources"], Resource = "*" },
      {
        Effect    = "Allow"
        Action    = ["lambda:DeleteFunction", "lambda:DeleteFunctionUrlConfig", "logs:DeleteLogGroup", "iam:DeleteRole", "iam:DetachRolePolicy", "iam:DeleteRolePolicy"]
        Resource  = "*"
        Condition = { StringEquals = { "aws:ResourceTag/moks:owner" = "moks-lab" } }
      },
    ]
  })
}

resource "aws_scheduler_schedule" "lab_sweeper" {
  name                = "moks-lab-sweeper"
  schedule_expression = "rate(15 minutes)"
  flexible_time_window { mode = "OFF" }
  target {
    arn      = aws_lambda_function.lab_sweeper.arn # the sweeper's code mirrors cloudSideSweep() in reconciler.ts
    role_arn = aws_iam_role.lab_sweeper_scheduler.arn
  }
}
```

The sweeper's own resources carry no `moks:owner` tag, so it never deletes itself. Its logs show what it removed; the
CMS reconciler then marks those resources `gone`.

### Runbook: resource quarantined

`LabCloudResourceQuarantined` fires when the inventory holds resources with incomplete Lab tags (`quarantined`) or
with Lab tags for an experiment the CMS does not know (`unknown`) for 30 minutes. Open the Lab page, section "Cloud
spend, resources and cleanup", and read each resource's note. Find who created it (CloudTrail in the sandbox account).
If it is the Lab's, fix its tags (all three: owner, experiment, expiry) and let the reconciler delete it when it
expires; if not, remove its stray Lab tag or delete it by hand. Never widen the reconciler to delete on partial tags.

### Runbook: account quarantined

`LabCloudAccountQuarantined` (critical) fires when an account is quarantined: the cloud refused a delete or the
listing. No new session, reservation or apply happens for it. Check the cleanup role's permissions in the account
(the reconciler's and the cloud-side sweeper's), fix them, then press Lift quarantine with what was fixed. The next
reconciler run retries the deletes.

### Runbook: cleanup overdue

`LabCloudCleanupOverdue` fires when resources are more than an hour past their expiry and still present. Check that
the reconciler runs and that its adapter can reach the account; check the cloud-side sweeper's schedule and logs in
the account. If both are down, delete the listed resources by hand (they carry all Lab tags) and record why.

### Runbook: spend needs review

`LabCloudSpendNeedsReview` fires when a reservation has waited for an estimate for more than an hour. Open the
reservation on the Lab page, estimate the experiment's cost from its approved plan (resources, invocations,
runtime), and press Set estimate. If it does not fit the budget it is refused; raise the budget only with the owner's
approval.
