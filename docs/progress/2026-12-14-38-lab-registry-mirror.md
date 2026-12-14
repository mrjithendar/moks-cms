## Lab: `docker build` with registry base images (D-267, KAN-100, 2026-12-14)

- Tool cache registry mirror `/v2/...` for docker.io, ghcr.io, quay.io, gcr.io and registry.k8s.io: token dance,
  sha256 checked on every blob and digest manifest, blobs kept on the volume and in R2, tag manifests revalidated with
  a HEAD so cached images cost no Docker Hub pull.
- BuildKit sidecar gets a `buildkitd.toml` naming the cache as each registry's plain-HTTP mirror.
- Switch: `registry` in `LAB_TOOL_CACHE_MIRRORS` (jithendar.com).
