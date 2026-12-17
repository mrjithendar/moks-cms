## Lab experiment lifecycle: remote state, trusted apply, workload, destroy and verified cleanup (D-418, KAN-213, Phase 34, 2026-12-17)

- Remote state per sandbox account (`moks-lab-tfstate-<account>`, key `experiments/<id>/terraform.tfstate`, encrypted,
  S3 locking); broker sessions may touch only their experiment's state prefix.
- Migration 0128 `lab_experiment_run`: one run per experiment and approval, one open run per experiment, leases with
  takeover, phases to `completed` or `cleanup_failed`.
- `runExperiment`: refuses while the runner is not wired or provisioning is off; rechecks identity, plan digest,
  approval, reservation and leftovers at each step; records resources as they appear; workload timeout and cancel.
- Cleanup always runs once apply started and is verified against the cloud inventory, not the destroy result;
  leftovers go to the D-415 reconciler, the account is quarantined and the owner is told. `recoverRuns` takes over
  crashed runs and re-verifies failed cleanups.
- Admin API for run, cancel and recover; metric `moks_lab_experiment_runs{phase}`; alert
  `LabExperimentCleanupFailed` with runbook.
- Tests: `tests/lab-experiments-lifecycle.test.ts` (fake cloud, no real calls).
- Open: real Terraform runner and inventory adapter, the state bucket in a real account, and provisioning on are owner
  decisions; nothing is applied anywhere yet.
