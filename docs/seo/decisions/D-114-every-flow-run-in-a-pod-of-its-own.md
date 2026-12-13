## D-114 Every flow run in a pod of its own (owner brief 2026-11-29)

- **What.** With `FLOW_EXECUTION=kubernetes` the agent service only records runs. An execution manager in that service
  creates one Kubernetes Job per run; its pod (`python -m app.runner`) runs the flow and exits. The web app's background
  work and the agent's callbacks can move to a worker pod (`WEB_ROLE`). Guide: [EXECUTION.md](../EXECUTION.md).
- **The database is the queue.** A kickoff inserts a row; only the manager talks to Kubernetes. Run pods have no
  Kubernetes rights, so a flow that starts flows only records them.
- **Names** (owner request 2026-11-29): Job `<flow>-<run number>` (`backup-flow-12`), the number the admin shows.
  Kubernetes names take no underscore.
- **Not KEDA ScaledJob** (installed on mk4): the brief asks for a manager that tracks the Job lifecycle, and lost pods,
  cancels and reasons need one either way. **Not Jobs created by the web app**: the internet-facing process would hold
  Kubernetes rights.
- **A second image.** `moks-cms-runner` (Ubuntu 26.04 LTS) is the manager and the run pods. This changes D-105 ("one
  Dockerfile, one image") at the owner's request. The `moks-cms` image keeps the agent for `local` execution.
- **Local stays the default**, so a release changes nothing until a site's manifests switch it on.
- **Release order:** this release (migration 0048 runs when the web app starts; make the new
  `moks-cms-runner` package public), then the cluster parts (runs namespace, its Secrets, the mesh allow lists), then
  the site's manifests.
- **With D-115.** In `kubernetes` mode a kickoff succeeds as soon as the run is recorded, so Back up now's direct
  fallback covers only a refused kickoff (agent unreachable, flow switched off). A run whose pod cannot start fails
  later and queues no backup, and one held back by the pod limit waits. The built-in backup schedule does not use pods.
- **Open.** The brief arrived cut off inside its section 6 ("Web Application Responsibilities"); only sections 1–5 are
  implemented. The `moks-cms` image still contains the agent's Python: removing it is a later change, after the switch.
