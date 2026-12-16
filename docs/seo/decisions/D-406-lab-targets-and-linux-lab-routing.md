## D-406 Lab execution targets live in the CMS, and every Lab Job is pinned to linux-lab with no fallback (KAN-192, KAN-193, KAN-203, 2026-12-16)

- **Why.** D-405 makes `linux-lab` a dedicated, tainted K3s worker for the Lab. Phases 19 and 20 (KAN-192, KAN-193)
  need two things the code did not have: a record of execution targets that admins can see and control, and a Lab
  Manager that cannot place a Lab pod anywhere else. Migration 0118 (`lab_runner`, merged, never deployed) assumed a
  runner that registers and polls; KAN-203 replaces that with discovery from trusted Kubernetes state.
- **Decision.**
  1. **Targets in the CMS** (migration 0119, table `lab_target`; `src/lib/lab-targets/`). A target has an id, name,
     OS, connection type, node selector or hostname, an opaque credential reference, verified capabilities,
     concurrency, timeout, health, enabled and maintenance. `linux-lab` (a Linux Kubernetes node target with exactly
     the three Lab labels) is seeded enabled and is the only target that can be enabled: the model refuses anything
     else, and a database CHECK refuses it too. Windows and external targets can be recorded for later; they are
     stored disabled, report `unsupported`, and a probe of them calls nothing. Edits, enable, disable, maintenance and
     probes are admin-only (`/api/admin/lab/targets`, Settings → AI & SEO → Lab → Execution targets) and audit-logged
     (`lab.target.*`). The credential reference (`secret:<name>` or `vault:<path>`, never a secret) is never returned
     by the API, drawn on a page, written to an audit row or a log, or given to a Job.
  2. **Placement is code, not data.** `seo-agent/app/execution/lab_placement.py` applies, to every pod spec the Lab
     Manager makes (sandbox, k3s-ro and research Jobs, failover retries, the vCluster control plane's Deployment), the
     nodeSelector `moks.io/workload=lab, moks.io/gui=true, moks.io/platform=linux` and exactly one toleration
     `moks.io/dedicated=lab:NoSchedule`; `nodeName` and wildcard tolerations are removed. The CMS row's selector is
     shown and validated against the same constants, but the Lab Manager never reads it. Right before each create,
     `placement_problems()` refuses an object with a toleration alone, a missing or different label, `nodeName`, a
     required affinity that widens a Lab label, or a toleration that matches every taint
     (`seo_lab_placement_refused_total{where="create"}`). Once the pod is placed, its node is read from the API: a
     node without the Lab labels and taint stops the run (`where="node"`).
  3. **No fallback, a queue instead.** Before creating a Lab Job the Lab Manager waits (queues) while dispatch is
     paused (`SEO_LAB_DISPATCH_PAUSED`), the target is disabled or in maintenance, the worker is absent, NotReady,
     cordoned or misconfigured (from `GET /api/v1/nodes?labelSelector=…`), or the target's concurrency is in use; a
     full Lab quota and a pod the scheduler cannot place wait the same way. The wait is bounded by
     `SEO_LAB_QUEUE_WAIT_SECONDS` (default: the pod start time). A run that is still waiting then does not start: it
     returns a not-started result with `queued: <reason>`, which the verify step records as not verified on the
     durable flow record. The node and CPU-type failover layers of D-233 are skipped (they would move the run to
     another worker); the qemu and previous-image layers still run, on linux-lab, and no retry avoids the failed node.
     `seo_lab_worker_available` (1, 0, or -1 when the nodes cannot be read), `seo_lab_runs_queued_total{reason}`,
     `seo_lab_runs_queue_expired_total{reason}` and `seo_lab_runs_waiting` feed the alerts `LabWorkerUnavailable`,
     `LabRunsQueueExpired` and `LabPlacementRefused`.
  4. **Reconciliation after restarts.** While a started run waits for its callback, its pod is watched: a pod that
     failed, or whose node went NotReady, for `lost_grace_s` ends the wait with an `interrupted` result (no rerun, the
     Job deleted). The leftover sweep (D-247, D-250) also deletes another replica's Lab Jobs that are not pinned
     (made by a version before this one). A duplicate callback cannot change a result: the first answer wins and a
     closed run accepts none. After a seo-agent restart the new process cannot receive the old Jobs' callbacks
     (D-247), so the startup sweep deletes them and the flow's durable run record (D-176) keeps each block not
     verified, as before.
  5. **Discovery, not registration (KAN-203).** `GET /internal/lab/targets` (agent token) reports the nodes with the
     Lab labels, their readiness, taint and capacity (no addresses), the CMS's switches as the agent reads them, and
     the replica's queue. `POST /internal/lab/targets/linux-lab/probe` runs one short sandbox Lab Job (`uname -s;
     uname -m; id -u`) through the normal path, without waiting in the queue, and reports capabilities proved by the
     API or the probe (`k8s.node`, `k8s.placement`, `linux.cli`, `gui` by label until Phase 21, `windows`
     unsupported). The agent reads `lab_target` with column grants on `id, enabled, maintenance, concurrency,
     timeout_seconds` only. No runner credential, enrolment key, heartbeat or second queue is created.
  6. **0118 is not rewritten.** `lab_runner` keeps its rows, credential hashes and backup exclusion. 0119 links a
     runner named `linux-lab`, if one was ever registered, as `legacy_runner_id` (no foreign key), and does not copy
     its self-reported capabilities.
- **The retired runner endpoints.** `POST /api/v1/lab/runners/register`, `POST /api/v1/lab/runner/heartbeat`,
  `GET /api/v1/lab/runner/self` and `POST /api/v1/lab/runner/unregister` answer 410 (D-405). Their only callers are
  the retired `lab-runner/` program (never installed on linux-lab), `tests/lab-runner.test.ts` (which turns them back on
  with `LAB_RUNNER_API_ENABLED=1`) and an admin who creates a `lab:runner-enroll` key in Admin → API keys. Safe removal,
  in order, each its own pull request: (1) remove the `lab:runner-enroll` option and revoke any key that has it
  (Admin → API keys; none was issued); (2) delete the routes, `src/lib/lab-runner/` and their test, leaving 410 in a
  catch-all for one release; (3) delete `lab-runner/` and the "Linux Lab - Runner Management" workflow in
  `k8s-deployments` once the owner confirms nothing is installed; (4) a later migration may drop `lab_runner` only
  after the owner approves it, with a backup taken first. Until then nothing depends on them.
- **What changed.** `src/db/migrations/0119_lab_target.sql` and `src/db/rollback/0119_lab_target.down.sql`;
  `src/db/schema.ts`; `src/lib/lab-targets/` (model, store); `src/app/api/admin/lab/targets/` (list, create, read,
  edit, probe); Settings → AI & SEO → Lab (`sections/lab.tsx`, `LabTargetActions.tsx`); `src/lib/seo-agent/client.ts`;
  privacy inventory and `docs/PRIVACY.md`. In seo-agent: `execution/lab_placement.py`, `execution/lab_targets.py`,
  `execution/lab.py` (placement, queue, node check, watched wait, leftovers, probe), `execution/lab_vcluster.py`,
  `execution/kube.py` (`list_nodes`, `get_node`), `metrics.py`, `config.py`, `lab_settings.py`, `main.py`,
  `scripts/db-role.sql`. Alerts in `docs/seo/prometheus-alerts.yml`. Tests: `tests/lab-targets.test.ts`,
  `seo-agent/tests/test_lab_placement.py`, and the failover tests rewritten for this decision.
- **Needed outside this repository.** In `k8s-deployments`: a ClusterRole with `get` and `list` on `nodes` for the
  seo-agent service account (without it the worker state is "unknown" and the selector alone keeps pods on the worker);
  the Phase 18 admission policy (KAN-191) that refuses a Lab-namespace pod without the selector and toleration; the
  vCluster chart's sync settings so pods synced from a run's vCluster carry the same selector and toleration; the
  shared emulator pool's placement; `seo-agent-config` keys `SEO_LAB_QUEUE_WAIT_SECONDS` and
  `SEO_LAB_DISPATCH_PAUSED`; and the three alert rules in the cluster's Prometheus (from
  `docs/seo/alerts-for-minikube-repo.yaml`).
- **Operations.** linux-lab not joined yet: every Lab run queues, then does not start, and `LabWorkerUnavailable`
  fires after 10 minutes. That is intended; drafts keep those commands unverified. To stop new Lab Jobs: disable
  linux-lab or put it in maintenance in Settings → AI & SEO → Lab (applies within 15 seconds), or set
  `SEO_LAB_DISPATCH_PAUSED=true`. Running Jobs finish or are cleaned up as before.
- **Rollback.** Pause dispatch (`SEO_LAB_DISPATCH_PAUSED=true`) or disable the target: pending flow records stay, active
  Jobs are reconciled by the watch and the leftover sweep. Restore only a Lab Manager version that still pins Lab pods
  to linux-lab. The schema change is additive; `0119_lab_target.down.sql` drops only `lab_target`, and the agent then
  dispatches as if linux-lab were enabled, still only to the dedicated worker.
