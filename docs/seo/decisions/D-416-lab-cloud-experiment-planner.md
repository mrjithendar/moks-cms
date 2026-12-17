## D-416 Cloud experiment planner: recipes, prerequisite probes, waiting reasons and resume once (KAN-211, Phase 32, 2026-12-17)

- **Why.** Phase 32 of the Lab plan (KAN-188): an editorial question ("is Go faster than Python on Lambda?") has to
  become a reproducible experiment plan with a clear readiness decision before anything touches a cloud account. When
  something is missing, the plan must wait with a specific remedy and pick up again once it is fixed, without starting
  twice and without the Lab widening its own permissions.
- **What existed.** The Lab planner (D-409, `seo-agent/app/flows/lab_plan.py`) plans in-cluster checks only. Phase 21
  (D-407) pins the Lab's tools in `seo-agent/app/data/lab_tools.toml`. Phase 29 (D-413) records sandbox accounts and
  issues narrowed sessions; Phase 30 (D-414) approves Terraform plans and gates apply. Phase 31 (D-415, spend and
  cleanup) is not merged yet.
- **Gaps.** No experiment record for a real cloud, no recipe with a hypothesis, controls, matrix and repeats, no
  readiness check of tools, quotas, roles or budget, and no way to wait and resume. The Python planner does not refer
  to cloud experiments yet; Phase 38 connects the two through the evidence pack.
- **Decision.**
  1. **Versioned recipes in Git** (`src/lib/lab-experiments/recipes/*.json`, schema `moks.lab.experiment-recipe/1`):
     the first is `aws-lambda-python-vs-go` version 1. It records the research question, a two-sided hypothesis, the
     controls, the test matrix (runtimes, architecture, memory sizes, payloads, concurrency), repeat counts, required
     tools, cloud capabilities, service quotas, identity (workload identity with the `moks-lab-boundary` permissions
     boundary), default region, budget and deadline, and the evidence to collect. A changed recipe is a new version.
  2. **Specification** (`spec.ts`). Recipe + input (experiment id, account, region, budget, deadline, teardown owner,
     calendar item) compiles to `moks.lab.experiment/1` with a digest of its canonical JSON. A real-cloud experiment is
     AWS only: another provider (`unsupported_provider`) or anything naming an emulator or a local endpoint
     (`endpoint`, `AWS_ENDPOINT_URL`, localstack, moto, `localhost`, `:4566`…) is refused before it is stored, and the
     table's CHECK refuses a stored specification whose target is not `real-cloud`/`aws`. Emulator runs stay
     in-cluster Lab checks and are never cloud results.
  3. **Prerequisite probes** (`prerequisites.ts`, `probes-live.ts`), read only: the teardown owner, the deadline (at
     least 24 hours away), each required tool against the Phase 21 catalogue (`lab-tools.snapshot.json`, kept equal to
     the TOML by a seo-agent test), linux-lab's state from the Lab status, the account (enabled, connection test ok,
     region allowed), each capability (broker on with its federation settings; the Phase 29 session policy allows the
     actions), each service quota, the execution role's permissions boundary, and the tenant's budget. A probe that
     cannot tell is a reason too (`*_unverified`), never a pass. Each missing prerequisite is a reason with its own
     code and remedy (`tool_missing`, `quota_insufficient`, `execution_role_missing`, `budget_insufficient`, …). Tools
     come only through Phase 21: a tool outside the catalogue needs a reviewed catalogue change; nothing is installed
     here. No remedy is applied automatically and no permission is ever widened: the probe interface has no method that
     creates or changes anything.
  4. **Planner** (`planner.ts`, tables `lab_experiment` and `lab_experiment_stage`, migration 0127): draft → probe →
     `waiting_for_prerequisites` or `ready_for_approval` → the owner approves the digest they reviewed (only after a
     clean probe in the last 6 hours) → resume. The owner is mailed the reasons with remedies once per new set of
     reasons (`sendSeoAlert`). Resume checks drift first (the stored specification still matches its digest and the
     approved one; the recipe in Git still has the planned digest) and every prerequisite again: drift goes back for
     approval, a new gap goes back to waiting. Only then is one `generate` stage job queued with the unique key
     `<experiment>:<digest>:generate`; resuming again, or two resumes at once, return the same job. A revised input is a
     new specification and needs a new probe and approval. Phase 33 takes the queued job.
  5. **Admin API** (admins only, audit-logged `lab.experiment.*`): `GET/POST /api/admin/lab/experiments`,
     `GET/PATCH /api/admin/lab/experiments/:id`, `POST …/:id/probe`, `…/:id/approve` (`{digest}`), `…/:id/resume`,
     `…/:id/cancel`. No admin page changes in this phase.
  6. **Monitoring.** Gauge `moks_lab_experiments{status}`; alert `LabExperimentWaiting` (group
     `jithendar-com-lab-cloud`) when an experiment has waited a day.
- **In this build** the budget is read live from Phase 31 (D-415): `lab_cloud_budget` for the tenant and its usage
  of the day and month (`tenantUsage`), without reserving anything, so an experiment whose cap does not fit what is
  left waits with `budget_missing` or `budget_insufficient`; the reservation itself still happens before apply
  (Phase 34) and can still be refused. The live readers for service quotas and the IAM boundary do not exist yet (they
  need a read-only call through the broker), so a real experiment waits with `quota_unverified` and
  `execution_role_unverified` until they are wired. The Phase 29 session policy does not allow
  `logs:FilterLogEvents`, so `logs.read` is reported missing with a remedy (a reviewed policy change), not widened.
- **Tests.** `tests/lab-experiments-plan.test.ts`: the recipe's fields and digest; distinct reasons and remedies for a
  missing tool, quota, execution role and budget; unverifiable probes as reasons; read-only probe interface; owner told
  once per set; approval of the current digest only; resume once after approval with drift (revision, recipe changed
  in Git) and prerequisite rechecks and no duplicate job under concurrent resumes; unsupported provider and emulator
  refused by the compiler, the planner and the database; planning off; routes; migration and rollback; alert.
  `seo-agent/tests/test_lab_experiment_tools_snapshot.py`: the snapshot equals `lab_tools.toml`.
- **Rollback.** `LAB_CLOUD_PLANNING=off`: drafts, plans and waiting reasons stay readable and editable; probe, approve
  and resume start nothing and say planning is off. Nothing was provisioned by this phase, so nothing needs tearing
  down. The schema rollback (`src/db/rollback/0127_lab_experiment.down.sql`) drops the two tables.

### Runbook: experiment waiting

`LabExperimentWaiting` fires when a cloud experiment has been waiting for prerequisites for a day. Open
`GET /api/admin/lab/experiments/<id>`: each reason names what is missing and what to do (raise a quota in Service
Quotas, create the `moks-lab-boundary` policy in the sandbox account, set a budget, add a tool to the Lab catalogue in a
reviewed pull request, bring linux-lab back). Fix them, then `POST …/<id>/resume`: everything is checked again first.
If the experiment is no longer wanted, cancel it; nothing exists in any account to tear down.
