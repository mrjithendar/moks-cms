## D-239 The lab can build container images with a rootless BuildKit sidecar, off until the owner allows it (KAN-100, 2026-12-14)

- **Why.** Step 9 (optional) of the lab plan: `docker build` lines in a draft could not run, because the lab pod has
  no container daemon.
- **Decision.** A sandbox lab run whose command builds an image (`docker build`, `docker buildx build`, `docker image
  build`, `podman build`, `buildctl build`) gets rootless BuildKit as a native sidecar (`app/execution/lab_build.py`).
  `buildctl` is copied out of the same digest-pinned BuildKit image by an init container, so the lab image carries no
  unchecked download. In the lab image, `docker` and `podman` are a shim (`seo-agent/lab/docker-build`, on PATH only
  in runs with the sidecar) that turns `docker build …` into `buildctl build …`; the image stays in BuildKit's cache,
  nothing is pushed or loaded. Any other docker command says the lab has no container runtime (exit 125).
- **Tested on the cluster (2026-12-13, throwaway pods in `jithendar`, deleted).** Privileged pods are denied by
  Gatekeeper (`disallow-privileged-containers`) and none are used. Rootless BuildKit v0.35.2 as uid 1000 with
  `--oci-worker-no-process-sandbox` builds images, including `RUN` steps, **only with seccomp and AppArmor
  `Unconfined` on its own container**: with the default seccomp profile rootlesskit fails with "fork/exec
  /proc/self/exe: operation not permitted". A unix socket cannot be handed to the lab's uid 10001 from rootlesskit's
  user namespace (chown is refused), so BuildKit listens on `tcp://127.0.0.1:1234`, reachable only inside the pod.
  The lab container keeps RuntimeDefault, no capabilities and a read-only root. A `FROM scratch` build from the lab
  container worked in the real pod shape (Istio native sidecar, lab image, uid 10001).
- **Offline.** The sandbox NetworkPolicy covers the sidecar, so `FROM <registry image>` fails (connection reset)
  until base images are served from a registry mirror in the tool cache (a follow-up to KAN-94).
- **Off by default.** The sidecar is added only when SEO_LAB_BUILD_IMAGE (BuildKit rootless image by digest),
  SEO_LAB_BUILD_MEMORY_LIMIT and SEO_LAB_BUILD_STATE_SIZE are all set; SEO_LAB_BUILD_CPU_LIMIT is optional.
- **Owner decision needed.** Plan decision "privileged pods for the container-build sidecar" becomes: allow
  seccomp and AppArmor `Unconfined` on the BuildKit container only (no privileged), and set its image, memory limit
  and state size. Without that it stays off.
- **Not covered.** `kind`, `sam local` and `docker run` need a container runtime, not a builder: they stay "can't
  verify in the lab".
