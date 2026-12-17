# Lab transformation progress: Phases 16 to 25

Where each phase of the Lab consolidation stands (Jira epic KAN-188, decisions D-403 and D-405). The target and the migration
matrix are in [lab-architecture.md](lab-architecture.md). Every status rests on evidence that can be checked: a PR, a
merge commit, a CI run, a workflow run on `linux-lab`, a rollout or a production check. Code being written is not
progress on its own.

**Statuses** (one per phase, in this order): Not started · In progress · Implemented · Tested · Merged · Deployed ·
Production verified · Blocked.

- Implemented: the phase's code is written in an open pull request.
- Tested: its tests and every required CI job passed on that pull request.
- Merged: merged to `master` with CI green on the merged change.
- Deployed: rolled out (release workflow for the CMS, Worker Management or Desktop Management workflow for
  `linux-lab`, a reviewed apply for cluster manifests).
- Production verified: a check in production (node Ready with its taint and labels, Lab Job records, evidence,
  metrics) shows it working.
- A phase with requirements still outstanding stays In progress, whatever its pull requests reached; what they reached
  is written in the fields.

**How to update.** A pull request changes only the section of its phase and the summary row. Keep the field names.
Write "None" rather than leaving a field empty.

**Plan change (2026-12-16, D-405).** The owner rewrote the plan in Jira (KAN-188 and its stories). The phase names
below follow the new tickets. Phase 16 and the Phase 17 work merged under the old plan stay as history; what is kept,
refactored or retired is listed under Phase 17.

Last updated: 2026-12-16 19:30 UTC.

## Summary

| Phase | Name | Jira | Status | PRs |
| --- | --- | --- | --- | --- |
| 16 | Audit the Lab and reconcile the consolidation plan | KAN-189 | Merged | moks-cms #732, #734; k8s-deployments #153 (merged); KAN-189 Done |
| 17 | Reconcile the runner and join linux-lab as a dedicated K3s worker | KAN-190 | In progress | moks-cms #733, #734; k8s-deployments #154 to #158 (merged); cluster applied with linux-lab in the private network; the join waits for the owner |
| 18 | Isolate the GUI worker and enforce Kubernetes access controls | KAN-191 | Merged | jithendar.com #119 (merged, not applied to the cluster) |
| 19 | Execution targets in the CMS | KAN-192 | Merged | moks-cms #735 (9050715) |
| 20 | Route every dynamic Lab Job to linux-lab | KAN-193 | Merged | moks-cms #735 (9050715) |
| 21 | Recipes, Playwright, isolated Claude Code and pinned dependencies | KAN-194 | Merged | moks-cms #735 (9050715) |
| 22 | Signed Lab evidence (attestation v2) | KAN-195 | Merged | moks-cms #735 (9050715) |
| 23 | CrewAI flow integration | KAN-196 | Merged | moks-cms #735 (9050715) |
| 24 | One Lab page and monitoring | KAN-197 | Merged | moks-cms #735 (9050715) |
| 25 | Acceptance and production readiness | KAN-198 | In progress | moks-cms #735 (readiness report: NO-GO for now) |

## Phase 16: Audit the Lab and reconcile the consolidation plan

- Jira: KAN-189 (epic KAN-188).
- Status: Merged.
- KAN-189 Done on 2026-12-17: the acceptance criteria are met.
- Delivered under the old plan (merged, kept as a dated snapshot): `docs/engineering/lab-architecture.md` sections 1 to
  3 (findings F1 to F11, host defects D1 to D7, measured `linux-lab` baseline), decision D-403, this file.
- Reconciliation for the new plan: decision D-405 supersedes D-403 points 1 to 3 and D-404; lab-architecture.md
  sections 4 to 7 rewritten for Lab Jobs on the dedicated worker; migration matrix updated and extended (runner,
  registration API, `lab_runner`, Runner Management workflow, desktop guard, the new agent). No recommendation sends Lab
  work to other workers or needs EKS. KAN-199 to KAN-201 (subtasks of the old Phase 16) were checked and not repeated.
- Pull requests: moks-cms #732 and k8s-deployments #153 (merged 2026-12-16, owner's approval); the reconciliation
  pull request is listed in KAN-189 once opened.
- Evidence: source references in lab-architecture.md; the measured baseline from the "Linux Lab - Desktop Management"
  configure run on 2026-12-16 14:16 UTC. The host check fixes of #153 reach `linux-lab` only on its next configure
  run, which waits for the owner's yes, so they are not deployed.
- Reconciliation merged in moks-cms #734 (2026-12-17).
- Next: none for this phase. The host check fixes reach `linux-lab` with its next configure run (owner's yes).

## Phase 17: Reconcile the runner and join linux-lab as a dedicated K3s worker

- Jira: KAN-190.
- Status: In progress.
- Merged under the old plan (2026-12-16, owner's approval): moks-cms #733 (runner program `lab-runner/`, protocol,
  migration 0118 `lab_runner`, registration API, scope `lab:runner-enroll`, D-404) and k8s-deployments #154 (role
  `moks_lab_runner`, "Linux Lab - Runner Management" workflow). Not deployed: no CMS release has run since #733, so
  migration 0118 is not in production; the runner was never installed on `linux-lab`; no enrolment key was stored.
- Inventory and decision (Phase 17.1, D-405):
  - Keep: migration 0118 and table `lab_runner` as history, reconciled into execution targets in Phase 19; the tests.
  - Refactor: the runner's probes become the reference for functional probes (Phase 19).
  - Retire: the registration API (answers 410 unless `LAB_RUNNER_API_ENABLED=1`); the `lab:runner-enroll` option in
    Admin → API keys; the runner program; the Runner Management workflow (status and uninstall only).
  - New: dedicated-worker mode for `linux-lab` in k8s-deployments, the "Linux Lab - Worker Management" workflow with
    preflight, join, verify, status and leave.
- Pull requests: Phase 17.1 pull requests are listed in KAN-190 once opened.
- Evidence (2026-12-17, owner's approval for each step): the read-only preflight passed (Worker Management run
  49938436624); one restart gave `linux-lab` its private network card (run 49953298713); k8s-deployments #158 keeps it
  in the cluster's private network; the cluster-only apply (create-contabo-k3s run 49963801756) changed only the Ansible
  record and the node firewalls, and its check found every existing node Ready. `linux-lab` is not a K3s node yet.
- Next: open the Phase 17.1 pull requests; with the owner's yes, run preflight, then the join, then verify Ready,
  taint, labels and desktop access before any Lab Job is admitted (that needs Phase 18).

## Phase 18: Isolate the GUI worker and enforce Kubernetes access controls

- Jira: KAN-191.
- Status: Merged.
- Pull requests: jithendar.com #119 (merged).
- Evidence: Not applied. `scripts/manifests.sh lab` renders 31 objects; 33 isolation tests pass in CI. Applying needs the old D-302 `moks-lab` namespace removed, which waits for the owner.
- Note: the standalone runner's job-lease work drafted under the old plan was set aside unused (D-405).

## Phase 19: Execution targets in the CMS

- Jira: KAN-192.
- Status: Merged.
- Pull requests: moks-cms #735 (merged as 9050715, not deployed).
- Evidence: Migration 0119 `lab_target` with rollback; linux-lab is the only target that can be enabled; admin-only, audited API and Settings part; discovery from Kubernetes and a probe Job (D-406). vitest 25 new tests pass.

## Phase 20: Route every dynamic Lab Job to linux-lab

- Jira: KAN-193.
- Status: Merged.
- Pull requests: moks-cms #735 (merged as 9050715, not deployed).
- Evidence: Every Lab object is pinned to linux-lab from code and refused unpinned; bounded queue and alerts, no fallback (D-406). seo-agent 36 new placement tests pass; full suite 2450 passed.

## Phase 21: Recipes, Playwright, isolated Claude Code and pinned dependencies

- Jira: KAN-194.
- Status: Merged.
- Pull requests: moks-cms #735 (merged as 9050715, not deployed).
- Evidence: Recipes `moks.lab.recipe/1`, probes `moks.lab.probes/1` in the Lab images, pinned GUI image built and run locally under Pod restrictions (D-407). Not yet run: a live Claude Code call through LiteLLM, the GNOME helper, the RDP responsiveness check.

## Phase 22: Signed Lab evidence (attestation v2)

- Jira: KAN-195.
- Status: Merged.
- Pull requests: moks-cms #735 (merged as 9050715, not deployed).
- Evidence: Signed evidence v3: per-run keys from `SEO_LAB_EVIDENCE_KEY`, CMS countersigning, migration 0120 (D-408). Capture redaction not built: captures stay staff-only.

## Phase 23: CrewAI flow integration

- Jira: KAN-196.
- Status: Merged.
- Pull requests: moks-cms #735 (merged as 9050715, not deployed).
- Evidence: One Lab planner for the four CrewAI sources, real results back to the writer (D-409). Editorial automation stays paused.
- Note: editorial automation stays paused and `find_content_topics_flow` stays off, as the owner set them.

## Phase 24: One Lab page and monitoring

- Jira: KAN-197.
- Status: Merged.
- Pull requests: moks-cms #735 (merged as 9050715, not deployed).
- Evidence: `/internal/lab/status` and live Lab page sections; alert rules proposed for the cluster (D-409). Pause, resume and cancel actions not built.

## Phase 25: Acceptance and production readiness

- Jira: KAN-198.
- Status: In progress.
- Pull requests: moks-cms #735.
- Evidence: `docs/engineering/lab-production-readiness.md`: NO-GO until linux-lab joins and the checks there pass in production.
- Note: ends with `docs/engineering/lab-production-readiness.md` and a GO or NO-GO recorded in KAN-198. Removal of any
  component needs parity and the owner's explicit approval; the 72-hour observation needs approval of the workload and
  spend first.
