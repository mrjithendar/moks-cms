## D-271 Lab: BuildKit uses overlayfs, in a state directory it owns (KAN-100, 2026-12-14)

- **Why.** After D-267, `FROM python:3.12-slim` builds took 47-66 s and could pass the 50 s command limit; layers came
  from the tool cache in under 0.2 s, but each one took seconds to unpack. BuildKit's log said why:
  `auto snapshotter: overlayfs is not available ... failed to mount overlay: permission denied`, then fuse-overlayfs
  (`/dev/fuse not found`), then `using native`, which copies every layer.
- **Cause.** Not the kernel: every node runs Ubuntu 24.04 with 6.8, and an overlay mount inside rootlesskit's user
  namespace works on tmpfs and on the node's ext4. The sandbox pod's `fsGroup: 10001` makes the `build-state`
  emptyDir setgid with group 10001, so every directory BuildKit made there had group 10001. rootlesskit maps only uid/gid
  1000 and 100000+, so 10001 shows as `nobody`, and the kernel refuses overlay on directories with an unmapped owner.
  The same mount on a directory with gid 1000 and no setgid succeeds.
- **Change.** `seo-agent/app/execution/lab_build.py`: the `buildkitd` container runs
  `mkdir -p <state>/state && chgrp $(id -g) && chmod g-s && exec rootlesskit buildkitd --root <state>/state ...`
  and names `--oci-worker-snapshotter=overlayfs`. Named, not auto: native cannot fit the limit anyway (node:22-slim
  119 s), so a broken overlay should stop the sidecar with an error instead of quietly timing out.
- **Security.** Unchanged: same uid 1000, SETUID/SETGID only, privilege escalation allowed, seccomp/AppArmor
  `Unconfined` on the sidecar only, never privileged. No /dev/fuse, no hostPath. The pod's fsGroup stays.
- **Measured** in a throwaway pod with the live pod's settings and the tool cache mirror (worker-1):

  | build | native (before) | overlayfs (after) |
  | --- | --- | --- |
  | `FROM python:3.12-slim` + COPY, cold | 66 s | 7 s |
  | same, warm | 1 s | 1 s |
  | `FROM node:22-slim` + `RUN node -v`, cold | 119 s | 10 s |
  | same, warm | - | 0 s |
