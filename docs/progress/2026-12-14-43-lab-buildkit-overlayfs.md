## Lab: `docker build` on overlayfs (D-271, KAN-100, 2026-12-14)

- BuildKit had fallen back to the `native` snapshotter: the pod's fsGroup gave its state directories a group the user
  namespace does not map, and the kernel refused the overlay mount.
- The sidecar now makes its own state directory (own group, no setgid) and runs with `--oci-worker-snapshotter=overlayfs`.
- Cold `python:3.12-slim` build 66 s → 7 s, `node:22-slim` 119 s → 10 s. Security settings unchanged.
