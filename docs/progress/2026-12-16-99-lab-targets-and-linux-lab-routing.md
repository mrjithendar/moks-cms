## Lab targets in the CMS, and every Lab Job pinned to linux-lab (D-406, KAN-192, KAN-193, KAN-203, 2026-12-16)

- Settings → AI & SEO → Lab has a new Execution targets part: linux-lab with its health, verified capabilities,
  concurrency and timeout, and Probe, Disable/Enable and Maintenance buttons (admins only, audit-logged). Windows and
  external targets can be recorded for later but never enabled; credential references are never shown.
- Every Lab pod (sandbox, k3s-ro, research, failover retries, the vCluster control plane) gets the linux-lab node
  selector and toleration from code, and a Job without them is refused before it is created. When linux-lab is
  absent, NotReady, cordoned, full, disabled or in maintenance, Lab runs wait in a bounded queue, then do not start;
  they never run on another worker. Alerts: `LabWorkerUnavailable`, `LabRunsQueueExpired`, `LabPlacementRefused`.
- Discovery comes from the Kubernetes API and a probe Lab Job; there is no runner registration or polling credential.
- Migration 0119 (additive table `lab_target`), rollback in `src/db/rollback/`; 0118 is unchanged. Until linux-lab
  joins the cluster, Lab runs queue and drafts keep those commands unverified.
