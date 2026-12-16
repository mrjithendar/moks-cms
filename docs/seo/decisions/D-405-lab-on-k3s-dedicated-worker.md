## D-405 The Lab runs as Kubernetes Jobs on linux-lab, joined to K3s as a dedicated tainted worker (KAN-188, KAN-190, 2026-12-16)

- **Why.** The owner rewrote the plan in Jira on 2026-12-16 (epic KAN-188, stories KAN-189 to KAN-198). The existing
  Lab Manager in seo-agent already creates a Kubernetes Job per run, holds the callback path and sits next to
  PostgreSQL, R2, LiteLLM and monitoring. A second execution path (a systemd runner on the VM that polls the site, with
  its own registration, heartbeats, leases and queue) would duplicate all of that. Joining the existing GNOME VPS
  `linux-lab` to the Contabo K3s cluster as a worker that only Lab Jobs may use keeps one scheduler and one queue.
- **Decision.**
  1. `linux-lab` joins the existing K3s cluster as a k3s agent, registered with the labels `moks.io/workload=lab`,
     `moks.io/gui=true`, `moks.io/platform=linux` and the taint `moks.io/dedicated=lab:NoSchedule`. It is not taken
     over or reinstalled by the cluster's Terraform; it is named explicitly (dedicated-worker mode in
     `k8s-deployments`). Its public address does not change, and no other worker is modified. The live join needs the
     owner's recorded approval.
  2. Every Lab execution (CLI, browser, GUI, benchmark and verification Jobs, their retries and helpers) is scheduled
     there through the existing Lab Manager (Phase 20, KAN-193). Placement is enforced by admission as well as by
     selectors, so a toleration alone never places a Pod. If `linux-lab` is unavailable or full, work queues and an
     alert fires; it never falls back to production workers. Management (the CMS, seo-agent, the database) stays on
     the other nodes.
  3. Kubernetes controls replace the runner's trust model (Phase 18, KAN-191): separate reader, operator and tokenless
     executor identities; no Lab access to Secrets or ConfigMaps; no privileged Pods, host namespaces, host paths or
     runtime sockets; network policies, quotas and kubelet reservations that keep the owner's desktop responsive.
  4. Superseded: D-403 points 1 (the job tables for a runner), 2 (systemd runner on the VM), 3 (Runner Management
     workflow) and the "outbound only, no Kubernetes agent on the VM" part of the target; D-404 (registration and
     heartbeat API). D-403 points 4 to 6 (proven capabilities, separation of desktop and automation, Kubernetes kept
     where needed, no removal without acceptance and approval) still hold, now implemented with Kubernetes controls.
  5. Retired, not deleted: the runner program `lab-runner/`, the registration routes (they answer 410 unless
     `LAB_RUNNER_API_ENABLED=1`, which only the tests set), the `lab:runner-enroll` option in Admin → API keys, the
     "Linux Lab - Runner Management" workflow in `k8s-deployments` (reduced to status and uninstall). Migration 0118
     and table `lab_runner` stay as merged history; Phase 19 (KAN-192) reconciles them into execution targets without
     a destructive reversal. The runner's probes are kept as a reference for the functional probes of Phase 19.
     Nothing of the runner was ever installed on `linux-lab`, and no enrolment key was stored.
- **What changed.** This decision; `docs/engineering/lab-architecture.md` (target, matrix, capacity and security
  sections rewritten; the Phase 16 audit kept as a dated snapshot); `docs/engineering/lab-transformation-progress.md`
  (phase names and statuses from the new tickets); retirement notes in `lab-runner-protocol.md` and `lab-runner/`;
  `src/lib/lab-runner/http.ts` and the register route (410 switch); `src/app/admin/api-keys/CreateKeyForm.tsx`.
- **Rollback.** Revert the pull request: the runner routes answer again and the scope option returns. No data or
  migration is touched.
