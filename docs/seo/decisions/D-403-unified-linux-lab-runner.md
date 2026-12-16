## D-403 One Lab Manager and one outbound Linux runner on the existing linux-lab VPS (KAN-189, 2026-12-16)

- **Why.** Phase 16 of epic KAN-188. All Lab execution runs on the k3s cluster: sandbox Jobs, a 15-Deployment pool
  of emulators and a browser, vCluster slots and a permanent tool-cache pod. It cannot test real GUI software, its
  pending runs live in process memory, and its caps are per replica. A standalone Linux GUI VPS (`linux-lab`, Ubuntu
  24.04, GNOME, managed by Ansible in `k8s-deployments`) already exists for the owner's desktop. The owner asked for one
  Lab Manager, one registered Linux runner with detected capabilities, and no new cluster, VPS, broker or agent.
- **Decision.**
  1. The existing Lab Manager in seo-agent stays the only scheduler. Jobs, attempts, leases and runner records move into
     the existing PostgreSQL (Phase 18). No RabbitMQ, Kafka or Redis.
  2. A lightweight Python runner (`moks-lab-runner`, code in this repository) runs as a systemd service on `linux-lab`
     under its own non-root account and slice. It connects outbound over HTTPS with a per-runner credential; nothing in
     the cluster connects to the VM, and no Kubernetes agent or GitHub Actions runner is installed there.
  3. A new Ansible role and a separate manual workflow, "Linux Lab - Runner Management", in `k8s-deployments` install
     and operate it. The desktop workflow and roles are not changed except for check fixes.
  4. The runner advertises only the capabilities its probes prove. It never signs trusted records: the CMS validates
     lease, attempt, nonce and checksums and writes the record with its own key (Phase 22, with KAN-182).
  5. The personal desktop and automation are separated by account, display, home directory, browser profile and cgroup.
     Only approved, versioned recipes run on the host; article code runs only in disposable rootless containers.
  6. Kubernetes stays for what needs it: read-only cluster commands, vCluster tutorials and the sandbox where stronger
     isolation is needed. Components are removed only after acceptance and the owner's explicit approval (Phase 25).
- **What changed.** `docs/engineering/lab-architecture.md` (new: current state, findings F1 to F11, host defects D1 to
  D7, measured baseline, target, migration matrix, capacity plan); `docs/engineering/lab-transformation-progress.md`
  (new: status of Phases 16 to 25); `tests/lab-transformation-progress.test.ts` (new). No code, setting, schedule,
  Kubernetes object or host was changed.
- **Rollback.** Revert the pull request; nothing depends on these documents.
- **Partly superseded** by D-405 on 2026-12-16: points 1 to 3 and the outbound-only runner are replaced by Kubernetes
  Jobs on `linux-lab` joined as a dedicated tainted worker. Points 4 to 6 still hold.
