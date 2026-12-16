## The Lab plan moves to Kubernetes Jobs on a dedicated linux-lab worker (D-405, KAN-189, KAN-190, 2026-12-16)

- The owner rewrote the Lab plan in Jira (KAN-188). D-405 supersedes the standalone runner of D-403 and D-404:
  `linux-lab` will join the K3s cluster as a dedicated, tainted worker and every Lab Job will run there, with no
  fallback to production workers.
- Retired, not deleted: the runner registration routes now answer 410 (`LAB_RUNNER_API_ENABLED=1` turns them back on,
  for tests); the `lab:runner-enroll` option left Admin → API keys; `lab-runner/RETIRED.md` explains the program's status.
  Migration 0118 stays as history; no migration in this change.
- `docs/engineering/lab-architecture.md` (target, matrix, capacity, security) and `lab-transformation-progress.md`
  (phase names and statuses from the new tickets) are updated. Nothing was changed on any host or cluster.
