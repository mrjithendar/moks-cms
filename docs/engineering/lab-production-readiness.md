# Lab production readiness (Phase 25, KAN-198)

> **2026-12-17 (D-440).** The Lab worker is now `worker-4` (joined, Ready, label `moks.io/gui=true`, no taint). Lab Jobs
> are pinned to it by name and the GUI label (moks-cms D-440). Items below that say linux-lab has not joined are out of
> date; the KAN-188 acceptance matrix (`docs/engineering/kan-188-acceptance-matrix.md`) holds the current state.

Last updated: 2026-12-16 19:30 UTC. Decision: **NO-GO** for production Lab execution, today.

This report follows epic KAN-188 and decisions D-405 to D-409. It keeps five levels apart, as the epic asks:
implemented, tested, merged, deployed and production verified. A level is claimed only with the evidence named.

## Why NO-GO

1. linux-lab has not joined the cluster. Joining needs the owner's approval for each step (k8s-deployments
   `docs/linux-lab-worker.md`): a Contabo snapshot, `preflight` and `plan`, the private network change and restart, the
   mode change, then `join` and `verify`. Until then every Lab run queues and does not start, by design (D-406).
2. The Phase 18 protections (jithendar.com `kubernetes/lab-*.yaml`) are merged but not applied, and their on-cluster
   checks (`scripts/lab-isolation-verify.sh`, then `--live`) have not run. No Lab Job may be admitted before they pass.
3. moks-cms #735 (Phases 19 to 24) is merged (9050715) but not deployed: no CMS release has run since #733, so migrations 0118, 0119 and
   0120 are not in production.
4. Not built yet: capture redaction (captures stay staff-only), admin pause, resume and cancel for Lab runs, the native
   GNOME helper, the check that personal RDP stays responsive while a GUI job runs, a live Claude Code run through the
   in-cluster LiteLLM, and the synthetic alert-and-recovery test.
5. Owner decisions still open: the DaemonSets that tolerate every taint (binfmt, istio-cni) on linux-lab, the
   capacity numbers measured with RDP active, how the Lab's LLM key reaches a Lab Pod without a Secret, and the
   workload and spend limits for the 72-hour observation.

## Status by phase

| Phase | Ticket | Implemented | Tested | Merged | Deployed | Production verified |
|---|---|---|---|---|---|---|
| 16 Audit and reconciliation | KAN-189 | yes | yes (CI) | moks-cms #732, #734 | no | no |
| 17 / 17.1 Runner reconciled, linux-lab worker mode | KAN-190 | yes | yes (CI, terraform test) | moks-cms #733, #734; k8s-deployments #154, #155 | no: not joined | no |
| 18 Isolation and RBAC | KAN-191 | yes | unit tests only | jithendar.com #119 | no: not applied | no |
| 19 Execution targets | KAN-192 | yes | yes (local, CI) | yes (9050715) | no | no |
| 20 Routing to linux-lab | KAN-193 | yes | yes (local, CI) | yes (9050715) | no | no |
| 21 Recipes, Playwright, Claude Code | KAN-194 | yes, gaps above | yes (GUI image built, probed and run in CI) | yes (9050715) | no | no |
| 22 Signed evidence | KAN-195 | yes, redaction missing | yes (local, CI) | yes (9050715) | no | no |
| 23 CrewAI integration | KAN-196 | yes | yes (local, CI) | yes (9050715) | no | no |
| 24 Lab page and monitoring | KAN-197 | yes, actions missing | yes (local, CI) | yes (9050715) | no | no |

## What must be true for GO

- linux-lab is Ready in the cluster with exactly the labels `moks.io/workload=lab`, `moks.io/gui=true`,
  `moks.io/platform=linux` and the taint `moks.io/dedicated=lab:NoSchedule`; personal SSH, RDP, GNOME, the browser
  desktop and the tunnel still work (the worker playbook's `verify`, plus the owner's own check).
- The Phase 18 manifests are applied and `lab-isolation-verify.sh --live` passes; placement admission is switched from
  Warn to Deny once the DaemonSet decision is made.
- A release of moks-cms carrying #735 is deployed, migrations 0119 and 0120 applied, seo-agent has get/list on nodes
  and its evidence key, and the CMS has its countersigning key.
- A probe Job, one CLI recipe and one GUI recipe run on linux-lab, with signed evidence countersigned by the CMS and
  shown on the Lab page; the alerts fire when linux-lab is cordoned and clear when it is back.
- The owner approves the workload and spend limits; then the 72-hour observation runs and its results are recorded here.

## What stays unchanged

worker-3 and the existing workers, published articles, queued editorial jobs and publishing settings. Editorial
automation stays paused and `find_content_topics_flow` stays off. Nothing is removed in production without parity and
the owner's explicit approval. Windows stays a future external target; EKS is deferred.

## Rollback

`SEO_LAB_DISPATCH_PAUSED=1` stops Lab dispatch and `LAB_EVIDENCE_INGEST=off` stops new evidence writes, without a
release. On the cluster: the worker playbook's `cordon`, then (owner-approved) `rollback`, which reverses the join and
restores linux-lab's configuration; database history is kept.
