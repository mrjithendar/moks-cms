## D-264 Lab: a failover layer that runs the other CPU type under qemu on the same node type (KAN-110, 2026-12-14)

- **Why.** D-233's `arch` layer needs a node of the other CPU type. Every Contabo node is amd64, so an arm64 run has
  nowhere to go. The owner approved (2026-12-14) qemu user emulation registered through binfmt_misc, with a privileged
  DaemonSet and a Gatekeeper exception for it.
- **Cluster.** k8s-deployments DaemonSet `binfmt` (namespace `binfmt`): a privileged init container
  (`tonistiigi/binfmt:qemu-v10.2.3`, GHCR copy by digest) runs `--install arm64` once at pod start; the pod then
  sleeps in busybox's **arm64** build, so it runs only when the node really runs arm64 under qemu. The registration
  lasts until reboot; after a reboot the pod restarts and registers again. The Gatekeeper exception is that one image
  in that one namespace (k8s-deployments PR).
- **Decision.** A fourth layer for `SEO_LAB_FAILOVER`: `qemu`. Off unless the owner names it; the order stays the
  owner's (today `SEO_LAB_FAILOVER` is unset: no failover). The layer takes the failed node's CPU type (learned from
  earlier runs, as `arch`), finds the other type's build in the lab image's index (`<image>@sha256:…` of that
  platform's manifest, anonymous registry pull; the lab image is public on GHCR) and runs the Job with it, kept on
  nodes of the host type (`kubernetes.io/arch NotIn [guest]`; the failed node too). Skipped, and said, when the node's
  type is not known yet or the registry has no such build.
- **Report.** The result's `failover` is "the other CPU type under qemu (arm64 on amd64)" and `emulation` is "ran under
  qemu emulation (arm64 on amd64)"; lab_verify's failover warning carries both. Metrics label the layer `qemu`. A run
  under qemu does not teach the manager its node's CPU type (the runner sees the guest's) nor the "previous good image".
- **Time limit.** Emulated runs are slower; they use the same limits as every run (`SEO_LAB_JOB_TIMEOUT_SECONDS`, the
  start time, the install time). The time limit for emulated runs is an owner setting, left unset (not built).
