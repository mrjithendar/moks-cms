## D-444 The Ubuntu desktop on worker-4 is the only Lab; the Lab pods are retired (KAN-188, 2026-12-18)

Replaces the execution half of D-405, D-406 and D-440, and retires D-225 (tool cache), D-238 (emulator pool) and
D-302/D-325 (per-run vClusters) in production. Jira: KAN-188 (final acceptance, items 5-9 and 11-19), KAN-191 to
KAN-198.

- **Owner's decision.** 2026-12-18, 00:35 IST: "I wanted to make gui is the only lab no other pods should needed".
  After an impact review (the article flow's Lab code checks stop; the desktop has internet access and the owner's
  own logins; claim verification, KAN-235 to KAN-238, uses no Lab pods), the owner chose "Make the change": pause Lab
  dispatch, retire the Lab pods and namespaces, update the tickets and docs.
- **What changed.**
  - jithendar.com #124: seo-agent runs with `SEO_LAB_DISPATCH_PAUSED=1` (no Lab Job is created; a run that asks for
    one is refused as "paused", D-406), `SEO_LAB_VERIFICATION_ENABLED=false` (the article flow records "Lab
    verification is off" and runs no command) and `SEO_LAB_RESEARCH_CREW=false`. The tool cache, emulator pool,
    browser image DaemonSet, vCluster template and slot namespaces, and the never-applied `moks-lab` isolation group,
    are removed from Git with their tests. The Lab Job templates stay so the Lab page reports the Lab as paused.
  - k8s-deployments #204: "Contabo k3s CI access" no longer applies the vCluster slots.
  - CI never deletes, so the live objects are removed by the owner with the commands in jithendar.com
    `kubernetes/README.md`, "The Lab pods (retired)".
- **Not changed.** No seo-agent or CMS code. The Lab target row `linux-lab` (migration 0141), Lab settings, evidence
  tables and history are kept. The desktop (k8s-deployments `deploy/minikube/ubuntu-desktop`) is unchanged; its doc
  still says untrusted code runs elsewhere, and changing that is a desktop PR for the owner's review. `page-cache` and
  the Python practice sandboxes are not Lab and stay.
- **Effect on KAN-188.** Lab work (the Python vs Go experiment, browser and terminal capture, Claude Code) runs on
  the desktop, by the owner or a session on it. KAN-191 (moks-lab isolation) and the moks-lab half of KAN-193 are no
  longer needed. Defects D2 and D3 no longer apply. D4 (desktop egress reaches worker-4's public address) matters
  more and is raised to P2. Signed evidence, media and Lab badges in drafts (KAN-195, 196, 215, 217) have no producer
  until a path from the desktop into the CMS exists; building one is a follow-up for the owner to ask for, not part
  of the locked plan.
- **Security.** Fewer cluster rights in use: no vCluster RBAC, no shared emulator endpoints, no internet-facing Lab
  browser pod. The accepted trade-off: Lab work now runs where the owner's logins and internet access are, so it is
  for trusted work; untrusted code has no isolated place to run.
- **Rollback.** Revert jithendar.com #124 and k8s-deployments #204, then re-apply the slots
  (`git show dea3d13:kubernetes/flow-runs-20-moks-lab.yaml | kubectl apply -f -`). The tool cache refills on use.
