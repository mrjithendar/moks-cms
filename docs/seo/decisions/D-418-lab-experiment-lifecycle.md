## D-418 Lab experiment lifecycle: remote state, trusted apply, workload, destroy and verified cleanup (KAN-213, Phase 34, 2026-12-17)

- **Why.** Phase 34 of the Lab plan (KAN-188): an approved, generated experiment (Phases 32 and 33, D-416 and D-417)
  has to be provisioned, run and torn down by the Lab and nobody else, with its state kept remotely, every step
  rechecked at the moment it happens, and the experiment counted as finished only once the cloud shows nothing of it
  is left. A crash, a lost callback, a duplicate click or a failed destroy must never leave resources nobody tracks.
- **What existed.** Phase 29 (D-413) issues short sandbox sessions (`issueCredentials`, `revokeExperiment`); Phase 30
  (D-414) has the apply gate (`checkBeforeApply`, `markApplied`) and the provisioning switch; Phase 31 (D-415) has
  reservations, hard limits, the resource ledger (`lab_cloud_resource`), the reconciler and account quarantine;
  Phase 33 records the source digest on the `generate` stage. Nothing applied Terraform.
- **Decision.**
  1. **Remote state** (`src/lib/lab-experiments/lifecycle/state.ts`). One S3 bucket per sandbox account,
     `moks-lab-tfstate-<account>` (or `LAB_TF_STATE_BUCKET`), key `experiments/<id>/terraform.tfstate`, encrypted, S3
     native locking (`use_lockfile`), optional KMS key (`LAB_TF_STATE_KMS_KEY`). The broker's session policy now lets a
     session read and write only its own experiment's prefix (`ExperimentStateOnly`, `ExperimentStateList`). State is
     never stored in the CMS or in the source.
  2. **Run ledger** (migration `0128_lab_experiment_run.sql`, table `lab_experiment_run`). One run per (experiment,
     approval), at most one open run per experiment, phases `claimed -> applying -> running -> destroying -> verifying
     -> completed` or `cleanup_failed`; outcome `succeeded | failed | timeout | cancelled | partial_apply | crashed`. A
     run holds a lease (`lease_owner`, `lease_expires_at`, default 300 s); a live lease held by another worker makes a
     second start a duplicate, an expired one is taken over (counted in `takeovers`) and cleaned up as `crashed`.
  3. **`runExperiment`** (`src/lib/lab-experiments/lifecycle/lifecycle.ts`). Refuses with 503 while the Terraform
     runner is not wired (`notWiredRunner`) and 409 while provisioning is off, before anything is claimed. Then checks:
     queued status with an approved digest, deadline, account, a succeeded generate stage, an approved plan for that
     source digest, Lab target ready, and the account not blocked (disabled, quarantined, unresolved
     quarantined/unknown/delete_failed resources, or a run in `cleanup_failed`). An unready Lab or blocked account
     makes the experiment wait (provision stage row, one owner notice per reason per 24 h) instead of failing.
     Inside the run every step is checked again when it happens: a fresh session whose identity must be the
     experiment's account; plan; `checkBeforeApply` with that plan's digest (a changed plan or released reservation
     stops it); the account inventory must hold nothing tagged for the experiment before apply; `markApplied` before
     apply; each created resource is recorded as it appears; the workload runs under the smallest of the run timeout,
     the hard limit and the deadline, while cancel requests are polled and the lease renewed.
  4. **Cleanup always runs** once apply started, whatever happened (failure, timeout, cancel, throw, partial apply):
     destroy with a fresh session (three attempts), then **verify by the cloud inventory**, filtered by the
     `moks:experiment` tag, not by the destroy's exit code. A lost apply callback or a resource Terraform forgot still
     shows up here. Clean: resources marked deleted, reservation released, run `completed` with `verified_at`, session
     revoked. Not clean: the leftovers go to `lab_cloud_resource` as `delete_failed` for the D-415 reconciler, the
     account is quarantined, the run ends `cleanup_failed`, the session is revoked, a critical audit and an owner
     notice go out. `recoverRuns` (admin route) takes over expired runs and re-verifies `cleanup_failed` ones; a run
     whose account is clean again is completed.
  5. **Admin API**: `POST`/`GET /api/admin/lab/experiments/:id/run`, `POST /api/admin/lab/experiments/:id/run/cancel`,
     `POST /api/admin/lab/cloud/runs/recover`. Admin only, same origin, rate limited.
  6. **Metrics and alert**: `moks_lab_experiment_runs{phase}` and `moks_lab_experiment_run_events_total{event}`;
     alert `LabExperimentCleanupFailed` (critical) when any run is in `cleanup_failed`.
  7. **Not wired here**: the real Terraform runner (init with the backend above, plan, apply, workload, destroy inside
     the experiment's Lab Job) and the real cloud inventory adapter. Wiring them, creating the state bucket in a real
     account and turning provisioning on are owner decisions; the defaults refuse.
- **Tested.** `tests/lab-experiments-lifecycle.test.ts` against a fake cloud: remote state backend and session policy;
  happy path; failed, thrown, timed-out and cancelled workloads; partial apply, lost callbacks and forgotten resources
  ending in `cleanup_failed`; failed destroy blocking the account until reconcile, recover and lift; crash takeover;
  racing workers; identity, plan and reservation rechecks; waiting, 503 and 409; routes; migration and rollback.
- **Rollback.** Turn new applies off first (provisioning switch or kill switch). Keep the state bucket, its lock files
  and the ownership records (`lab_cloud_resource`, `lab_experiment_run`) until every run is verified clean. The down
  migration refuses while any run is not `completed`. Never delete state to make a rollback pass.

### Runbook: cleanup failed

`LabExperimentCleanupFailed` (critical) fires when a run ended `cleanup_failed`: destroy did not leave the account
clean. The account is quarantined, so nothing new starts there. Open the Lab page and read the run's notes and the
`delete_failed` resources it handed to the reconciler. Check the cleanup role's permissions and the state lock in the
account (`experiments/<id>/terraform.tfstate.tflock`); fix the cause, let the reconciler delete the leftovers (or
delete them by hand, they carry the Lab tags), then press Recover runs: the run completes once the inventory shows
nothing tagged for the experiment. Lift the account's quarantine (D-415 runbook) with what was fixed. Do not delete the
state file or the run row to clear the alert.
