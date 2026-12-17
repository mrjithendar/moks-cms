# Lab production readiness (Phase 25, KAN-198)

Last updated: 2026-12-17 19:15 UTC (2026-12-18 IST), after the owner's decision D-444.
The full per-ticket evidence is in [kan-188-acceptance-matrix.md](kan-188-acceptance-matrix.md); this page is the
Lab summary and must agree with it.

This report keeps five levels apart, as epic KAN-188 asks: implemented, tested, merged, deployed and production
verified. A level is claimed only with the evidence named.

## Decision D-444: the desktop is the only Lab

On 2026-12-18 the owner made the Ubuntu desktop on `worker-4` the only Lab: "I wanted to make gui is the only lab no
other pods should needed", then "Make the change" after the impact review. So:

- **No Lab pod runs in the cluster.** seo-agent runs with `SEO_LAB_DISPATCH_PAUSED=1`, `SEO_LAB_VERIFICATION_ENABLED=false`
  and `SEO_LAB_RESEARCH_CREW=false` (jithendar.com #124). The tool cache, emulator pool, browser image DaemonSet,
  vCluster template and slots, and the never-applied `moks-lab` isolation group are out of Git (jithendar.com #124,
  k8s-deployments #204). The live objects go when the owner runs the delete commands in jithendar.com
  `kubernetes/README.md`, "The Lab pods (retired)".
- **Lab work runs on the desktop.** XFCE with Firefox, VS Code, Claude Code, Python 3, Go, asciinema and ffmpeg, on
  `worker-4` (`ubuntu-desktop-0`, k8s-deployments `deploy/minikube/ubuntu-desktop`). The owner works there directly.
- **What stops.** The article flow's Lab code check: drafts say "Lab verification is off". Signed evidence, media
  and the "Verified by MOKS-Labs" badge have no producer in the cluster; the code stays, unused.
- **What is kept.** The CMS Lab target row, Lab settings, evidence tables and history; the D-440 placement code
  (unused while dispatch is paused); `page-cache` and the Python practice sandboxes, which are not Lab.

## Verdict for the Lab

**Not given yet.** Under D-444 the Lab is the desktop, so the Lab part of KAN-188 is judged on the desktop:

1. **Desktop checks** (brief items 3-4): login, reconnect, restart, password rotation and shutdown. Not verified:
   namespace `ubuntu-desktop` is not readable from here, so the owner checks them.
2. **D4 (P2):** the desktop's egress policy allows the internet minus private ranges but not worker-4's own public
   address. With Lab work on the desktop this matters more. The fix is a desktop PR for the owner's review.
3. **First experiment** (brief item 9): Python vs Go, run on the desktop. Not run.
4. **Retired-object cleanup:** the owner's `kubectl delete` step, then a read-only check that no Lab pod is left.

## Status by phase

| Phase | Ticket | State under D-444 |
|---|---|---|
| 16 Audit and consolidation plan | KAN-189 | Done |
| 17 Join the GUI VPS as a worker | KAN-190 | worker-4 Ready, `moks.io/gui=true`, no taint; desktop applied |
| 18 Isolation and access controls | KAN-191 | moks-lab isolation group retired (never applied); D4 open on the desktop |
| 19 Execution targets | KAN-192 | Target row kept; dispatch paused, so no probe runs |
| 20 Route Lab Jobs to worker-4 | KAN-193 | Placement code live but unused (no Lab Jobs); the moks-lab move is dropped |
| 21 Browsers, GNOME, Claude Code | KAN-194 | On the desktop (XFCE, Firefox, VS Code, Claude Code); not in Lab pods |
| 22 Signed evidence and media | KAN-195 | Code kept; no producer while the Lab is the desktop |
| 23 Lab in CrewAI flows | KAN-196 | Off: drafts record "Lab verification is off" |
| 24 Lab admin, monitoring, alerts | KAN-197 | Lab page shows "paused"; Lab alert rules not applied and not needed for Jobs |
| 25 Validation and acceptance | KAN-198 | This report and the matrix; 72h not run |

## Defects that touch the Lab

- **D1 (P2), fixed.** practice-dispatcher Valkey timeouts (practice-programming #12, live 16:25 UTC 2026-12-17).
- **D2, no longer applies.** Lab Jobs in `jithendar` without the moks-lab labels: there are no Lab Jobs.
- **D3, no longer applies.** In-memory Lab queue: nothing is queued while dispatch is paused.
- **D4 (P2, raised from P3), open.** Desktop egress does not exclude worker-4's public address.

## Rollback

Revert jithendar.com #124 and k8s-deployments #204 and merge; CI applies the agent's settings and the seo-agent
group again. Re-apply the vCluster slots with
`git show dea3d13:kubernetes/flow-runs-20-moks-lab.yaml | kubectl apply -f -` if they were deleted. The tool cache
refills on first use. No database change is involved.

## What stays unchanged

worker-3 is not touched. Published articles, drafts, queued editorial jobs, databases and publishing settings are
kept.
