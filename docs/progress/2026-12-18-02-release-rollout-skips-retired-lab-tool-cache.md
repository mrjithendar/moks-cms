## Release rollout no longer rolls the retired Lab tool cache (D-444, KAN-188, 2026-12-18)

### Problem

The last moks-cms releases showed `rollout` as failed. The release pinned the lab image (`moks-cms-lab`) and rolled
`deploy/lab-tool-cache`, its only workload in namespace `jithendar`. Under D-444 the tool cache is retired:
jithendar.com #124 removed its manifest and took `lab-tool-cache` out of NetworkPolicy `istio-sidecars`. The live
Deployment stays until the owner runs the delete block in jithendar.com `kubernetes/README.md`, and its own
NetworkPolicy allows only DNS and public 80/443 egress. A new cache pod's Istio sidecar therefore cannot reach istiod
(`istiod.istio-system.svc:15012`, "connection refused" in the sidecar log), never gets a certificate, never becomes
ready, and the rollout waited its 25 minutes and failed. Other pods on the same node reach istiod normally.

### What changed

- `.github/workflows/ci-moks-cms.yml`, job `rollout`: pins and rolls only the web app and the crews image. The lab
  image is still built and published; nothing in the cluster rolls it.
- `tests/release-rollout-images.test.ts` (new): the rollout job names the web app and crews images, in that order, and
  not the lab image.

### Not changed

- The live `lab-tool-cache` Deployment, its pod and its NetworkPolicies: removing them is the owner's step (README
  delete block). No cluster or k8s-deployments change.

### Rollback

Revert this commit; the next release rolls the lab image again (and fails again on the tool cache until it is deleted
or its istiod egress is restored).
