# Lab transformation progress: Phases 16 to 25

Where each phase of the Lab consolidation stands (Jira epic KAN-188, decision D-403). The target and the migration
matrix are in [lab-architecture.md](lab-architecture.md). Every status rests on evidence that can be checked: a PR, a
merge commit, a CI run, a workflow run on `linux-lab`, a rollout or a production check. Code being written is not
progress on its own.

**Statuses** (one per phase, in this order): Not started · In progress · Implemented · Tested · Merged · Deployed ·
Production verified · Blocked.

- Implemented: the phase's code is written in an open pull request.
- Tested: its tests and every required CI job passed on that pull request.
- Merged: merged to `master` with CI green on the merged change.
- Deployed: rolled out (release workflow for the CMS, Runner Management workflow for `linux-lab`).
- Production verified: a check in production (runner heartbeat, job records, evidence, metrics) shows it working.
- A phase with requirements still outstanding stays In progress, whatever its pull requests reached; what they reached
  is written in the fields.

**How to update.** A pull request changes only the section of its phase and the summary row. Keep the field names.
Write "None" rather than leaving a field empty.

Last updated: 2026-12-16 15:00 UTC.

## Summary

| Phase | Name | Jira | Status | PRs |
| --- | --- | --- | --- | --- |
| 16 | Existing Lab audit and consolidation plan | KAN-189 | In progress | None |
| 17 | MOKS Linux Lab runner, Ansible role, Runner Management workflow | KAN-190 | Not started | None |
| 18 | Runner communication and job management | KAN-191 | Not started | None |
| 19 | Isolated execution environments | KAN-192 | Not started | None |
| 20 | Browser and GUI automation | KAN-193 | Not started | None |
| 21 | Execution recipes and routing | KAN-194 | Not started | None |
| 22 | Evidence collection and verification | KAN-195 | Not started | None |
| 23 | CrewAI editorial integration | KAN-196 | Not started | None |
| 24 | Unified Lab administration and monitoring | KAN-197 | Not started | None |
| 25 | Controlled migration, cleanup and production acceptance | KAN-198 | Not started | None |

## Phase 16: Existing Lab audit and consolidation plan

- Jira: KAN-189 (epic KAN-188).
- Status: In progress.
- Delivered: `docs/engineering/lab-architecture.md` (current state, findings F1 to F11, host defects D1 to D7, measured
  `linux-lab` baseline, target, migration matrix, capacity plan); this file; decision D-403.
- Pull requests: moks-cms #732 (this documentation); k8s-deployments #153 (host check fixes D2 to D6). Jira subtasks KAN-199, KAN-200, KAN-201.
- Evidence: source references in lab-architecture.md; the measured baseline from the "Linux Lab - Desktop Management"
  configure run on 2026-12-16 14:16 UTC.
- Not done: D1 and D7 and findings F4 to F10 are tracked for later phases; nothing was changed on any host or cluster.
- Next: merge both pull requests with the owner's approval, then Phase 17.

## Phase 17: MOKS Linux Lab runner

- Jira: KAN-190.
- Status: Not started.
- Pull requests: None.
- Evidence: None.
- Next: runner package in `moks-cms`, role `moks_lab_runner` and the "Linux Lab - Runner Management" workflow in
  `k8s-deployments`. Any install on `linux-lab` waits for the owner's yes for that run.

## Phase 18: Runner communication and job management

- Jira: KAN-191.
- Status: Not started.
- Pull requests: None.
- Evidence: None.

## Phase 19: Isolated execution environments

- Jira: KAN-192.
- Status: Not started.
- Pull requests: None.
- Evidence: None.

## Phase 20: Browser and GUI automation

- Jira: KAN-193.
- Status: Not started.
- Pull requests: None.
- Evidence: None.

## Phase 21: Execution recipes and routing

- Jira: KAN-194.
- Status: Not started.
- Pull requests: None.
- Evidence: None.

## Phase 22: Evidence collection and verification

- Jira: KAN-195.
- Status: Not started.
- Pull requests: None.
- Evidence: None.

## Phase 23: CrewAI editorial integration

- Jira: KAN-196.
- Status: Not started.
- Pull requests: None.
- Evidence: None.

## Phase 24: Unified Lab administration and monitoring

- Jira: KAN-197.
- Status: Not started.
- Pull requests: None.
- Evidence: None.

## Phase 25: Controlled migration, cleanup and production acceptance

- Jira: KAN-198.
- Status: Not started.
- Pull requests: None.
- Evidence: None.
- Note: ends with `docs/engineering/lab-production-readiness.md` and a GO or NO-GO. Removal of any component and the
  72-hour observation need the owner's explicit approval first.
