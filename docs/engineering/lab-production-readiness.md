# Lab production readiness (Phase 25, KAN-198)

Last updated: 2026-12-17 18:40 UTC, from the KAN-188 final brief (workstreams 2, 3 and 7).
Decision: **NO-GO** for production Lab execution, today. The full per-ticket evidence is in
[kan-188-acceptance-matrix.md](kan-188-acceptance-matrix.md); this page is the Lab summary and must agree with it.

This report keeps five levels apart, as epic KAN-188 asks: implemented, tested, merged, deployed and production
verified. A level is claimed only with the evidence named.

## Node contract (D-440)

The final brief replaced the earlier dedicated-node design (D-405 to D-409). Today:

- `worker-4` (the former linux-lab VPS) is an ordinary K3s worker: Ready, label `moks.io/gui=true`, **no taint**
  (k8s-deployments #174, #175; read-only cluster check 2026-12-17). Normal workloads run on it, including the
  practice dispatcher and seo-agent.
- Every dynamic Lab Job is placed by `kubernetes.io/hostname=worker-4` plus `moks.io/gui=true`. seo-agent checks the
  node's name, refuses a tainted node and never falls back to worker-1, worker-2 or worker-3. When worker-4 is not
  available the run waits in the queue (moks-cms #765, migration 0141). The Lab alert rules for that case are in the
  repository but not applied, so no alert fires yet.
- No separate Lab server, no second cluster. Windows GUI stays a future target. EKS is out of scope.

## Why NO-GO

1. **The Lab admission and isolation rules are not on the cluster.** jithendar.com `kubernetes/lab-*.yaml` (RBAC,
   NetworkPolicy, quotas, LimitRange, Pod Security `restricted`, the D-440 admission rule from #122) are merged but CI
   does not apply the lab group. The owner applies it:
   delete `moks-lab-placement` and its binding, `scripts/manifests.sh lab | kubectl apply -f -`, then
   `scripts/lab-isolation-verify.sh --live`.
2. **No Lab Job has run.** So there is no probe result, no signed evidence, no media and no Lab page data from
   production. The first run (Python vs Go in the Lab sandbox, brief item 9) waits on item 1.
3. **Lab Jobs do not yet meet the moks-lab rules** (defect D2, P2): they are created in namespace `jithendar`
   without `priorityClassName` or `moks.io/lab-role`. Moving them into `moks-lab` (KAN-193) follows item 1.
4. **Not built or not configured:** a live Claude Code run through the in-cluster LiteLLM (no key path into a Lab
   pod), the GNOME helper, the check that personal RDP stays responsive while a GUI job runs, admin pause, resume and
   cancel for Lab runs, the evidence key `SEO_LAB_EVIDENCE_KEY`, the Lab GitHub token and access to `moks-lab`.
5. **Not verified:** desktop login, reconnect, restart and password rotation (namespace `ubuntu-desktop` is not
   readable from here), capacity with RDP active, an isolated restore rehearsal on a real backup, and the real
   72-hour observation.

## Status by phase

| Phase | Ticket | Implemented | Tested | Merged | Deployed | Production verified |
|---|---|---|---|---|---|---|
| 16 Audit and consolidation plan | KAN-189 | yes | yes (CI) | moks-cms #732, #734 | docs only | yes (Done) |
| 17 Join the GUI VPS as a worker | KAN-190 | yes (as worker-4, D-440) | yes (CI, terraform test) | k8s-deployments #154-#158, #173-#175 | yes: worker-4 Ready | node and label checked on the cluster; no Lab Job yet |
| 18 Isolation and access controls | KAN-191 | yes | yes (183 tests with #122) | jithendar.com #119, #122 | **no: lab group not applied** | no |
| 19 Execution targets | KAN-192 | yes | yes (CI) | #735, #765 | yes (49884342713, 50077362937) | no: no probe has run |
| 20 Route Lab Jobs to worker-4 | KAN-193 | placement yes; namespace move open (D2) | yes (test_lab_placement) | #735, #765, jithendar.com #122 | placement yes; admission no | no: no Lab Job has run |
| 21 Browsers, GNOME, Claude Code | KAN-194 | partly (gaps in item 4 above) | yes (CI) | #735, #755, k8s #176 | yes | no |
| 22 Signed evidence and media | KAN-195 | yes; evidence key not set | yes (CI) | #735, #753 | yes | no: no signed evidence exists |
| 23 Lab in CrewAI flows | KAN-196 | yes | yes (CI) | #735 | yes | no |
| 24 Lab admin, monitoring, alerts | KAN-197 | partly (no pause, resume, cancel) | yes (CI) | #735, #754, #760 | yes; Lab alert rules not applied | no |
| 25 Validation and acceptance | KAN-198 | this report and the matrix | n/a | #736, #764-#770 | docs | no: 72h not run |

## Defects that touch the Lab

From the matrix (brief item 46):

- **D1 (P2), fixed.** practice-dispatcher restarted on Valkey read timeouts, including on worker-4. Fixed in
  practice-programming #12 (47c0783, rolled out 16:25 UTC). Both new pods, on worker-4 and worker-3, had 0 restarts
  at 18:30 UTC (about 1 hour 50 minutes). Confirm in the 72-hour observation.
- **D2 (P2), open.** Lab Jobs in namespace `jithendar`, see item 3 above.
- **D3 (P3), open.** The Lab wait queue is in memory, so a seo-agent restart drops queued runs.
- **D4 (P3), open.** The desktop's egress policy does not exclude worker-4's own public address.

## What must be true for GO

- The lab group is applied and `lab-isolation-verify.sh --live` passes; admission moves from Warn to Deny.
- Lab Jobs run in `moks-lab` with the required priority class and role label (D2 closed).
- A probe Job, one CLI recipe and one GUI recipe run on worker-4 with signed evidence that the CMS countersigns and
  shows on the Lab page; the "MOKS-Labs" watermark appears on the media; cleanup leaves no pods behind.
- The Lab alerts fire when worker-4 is cordoned and clear when it is back, and runs queue instead of moving to
  another worker.
- Personal RDP stays usable during a GUI run, and the desktop checks pass.
- The owner approves the workload and spend limits; the real 72-hour observation runs with no open P0 or P1.

## What stays unchanged

worker-3 is not touched. Published articles, drafts, queued editorial jobs, databases and publishing settings are
kept. Nothing is removed in production without parity and the owner's explicit approval.

## Rollback

`SEO_LAB_DISPATCH_PAUSED=1` stops Lab dispatch and `LAB_EVIDENCE_INGEST=off` stops new evidence writes, without a
release. The lab group can be removed with `scripts/manifests.sh lab | kubectl delete -f -` (owner step). Placement
can be reverted by reverting moks-cms #765; migration 0141 only renames the `linux-lab` target row and sets its
selector, and `src/db/rollback/0141_lab_target_worker_4.down.sql` puts back the old values.
Database history is kept.
