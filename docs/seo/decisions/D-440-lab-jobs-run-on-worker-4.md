## D-440 Lab Jobs run only on worker-4, chosen by name and the GUI label, with no Lab taint (KAN-188, 2026-12-17)

Replaces the placement half of D-405 and D-406 (the dedicated, tainted `linux-lab` worker). Jira: KAN-188 (final
acceptance, worker-4 items 1 to 10), KAN-190, KAN-192, KAN-193, KAN-203.

- **Problem.** No Lab run could start. The Lab Manager put every Lab pod on nodes with three labels
  (`moks.io/workload=lab`, `moks.io/gui=true`, `moks.io/platform=linux`) and gave it the toleration
  `moks.io/dedicated=lab:NoSchedule`. The Lab VM rejoined the cluster as `worker-4` (k8s-deployments #174, #175), an
  ordinary worker with only the label `moks.io/gui=true` and no taint. No node matched, so every Lab Job waited in the
  queue until its start timeout.
- **Root cause.** The policy was written for a dedicated, tainted worker that no longer exists. The owner's KAN-188
  brief sets the new architecture: worker-4 stays an ordinary K3s worker that also runs normal workloads, carries the
  GUI capability label, and is the only node that runs Linux Lab executions, chosen by verified node identity and
  capability, with no dedicated taint and no fallback to worker-1, worker-2 or worker-3.
- **What changed.**
  - `seo-agent/app/execution/lab_placement.py`: every Lab pod gets the node selector
    `kubernetes.io/hostname=worker-4` and `moks.io/gui=true`, no Lab toleration (key-less wildcard tolerations are
    still removed and refused), and no `nodeName`. A node counts as the Lab worker only when its object name is
    `worker-4` and its hostname label agrees, because a kubelet can set its own labels but not another node's name.
    A NoSchedule or NoExecute taint on worker-4 (other than the API server's own `node.kubernetes.io/*` taints)
    blocks Lab runs: they wait in the queue and the Lab alert fires; nothing moves them elsewhere. Discovery lists
    nodes by `moks.io/gui=true` and reports any other node with that label as misconfigured, never as a target.
  - `lab.py`, `lab_targets.py`, `lab_status.py`, `main.py`: the same identity check after a pod is placed, in the
    probe, the live status and the discovery policy; messages name worker-4.
  - CMS: `src/lib/lab-targets/model.ts` and the Lab settings page show the new selector and no toleration; the live
    status shows whether the node is worker-4 with the GUI label and any blocking taint.
  - Migration `0141_lab_target_worker_4.sql`: the `linux-lab` row (its id is kept, so runs, evidence and settings
    still point at it) gets the name "worker-4 (K3s worker, Linux GUI Lab)" and the new selector, only while it still
    holds 0119's values.
- **Not changed.** The target id `linux-lab`, the queue, the start timeout, no fallback, the failover layers that
  stay on the same worker (previous good image, qemu), evidence signing, and every switch. Windows stays a future
  external target. No cluster object is changed by this PR: the jithendar.com admission policy
  (`kubernetes/lab-30-admission.yaml`) is updated in its own PR and applied by the owner.
- **Security.** Lab pods still cannot be widened by a template, a record or an admin (selector refused, wildcard
  tolerations dropped, `nodeName` dropped). Without a Lab taint, normal pods may share worker-4; Lab pods keep their
  own isolation (namespace `moks-lab`, NetworkPolicy, no service account token, run-scoped credentials).
- **Tests.** `seo-agent/tests/test_lab_placement.py` (policy, refusal list, identity check against a spoofed hostname
  label, blocking and transient taints), `test_lab_status.py`, `test_drafting_and_lab.py`, `test_lab_qemu.py`,
  `test_lab_logs.py`; `tests/lab-targets.test.ts`, `tests/lab-status.test.tsx`.
- **Deploy.** Merging rolls out the CMS and seo-agent through CI as usual; the migration runs on start. Lab runs
  start once worker-4 is Ready and the admission policy allows the new selector.
- **Rollback.** Revert the commit and run `src/db/rollback/0141_lab_target_worker_4.down.sql`. Lab runs then queue
  again, as before this change.
