## Lab: other CPU type under qemu on the same node type (D-264, KAN-110, 2026-12-14)

- Failover layer `qemu` for `SEO_LAB_FAILOVER` (off until the owner names it): the arm64 build of the lab image on an
  amd64 node, reported as "ran under qemu emulation (arm64 on amd64)".
- binfmt DaemonSet in k8s-deployments registers qemu arm64 on every node; binfmt and busybox mirrored to GHCR.
- Time limit for emulated runs: owner setting, unset; emulated runs use the normal lab limits.
