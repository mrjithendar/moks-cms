## D-267 Lab: base images for `docker build` through a registry mirror in the tool cache (KAN-100, 2026-12-14)

- **Why.** D-239/D-262 gave sandbox builds a rootless BuildKit sidecar, but the pod has no internet: `FROM scratch`
  worked, `FROM alpine:3.20` failed with "connection reset to registry-1.docker.io".
- **Decision.** A pull-through mirror in the tool cache (option A, `seo-agent/app/tool_mirrors_registry.py`), not the
  CNCF `distribution` registry per upstream (option B): one small standard-library module beside the other mirrors,
  same volume and R2 copy, no new workloads.
  - Speaks the registry API v2 at `/v2/...`; BuildKit names the original registry in `?ns=`. Upstreams: docker.io
    (registry-1.docker.io), ghcr.io, quay.io, gcr.io, registry.k8s.io. Anything else is a 404.
  - Anonymous pulls with each registry's bearer-token dance (realm, service and scope from the 401). The Authorization
    header is not sent on to redirects (CDN, buckets).
  - Blobs: fetched by sha256 only, streamed to disk while hashing, refused unless the sha256 is the digest, kept on the
    volume and copied to R2 by sha256 (as D-256).
  - Manifests by digest: refused unless the body's sha256 is the digest. Manifests by tag: a HEAD asks the upstream
    digest first (Docker Hub does not count HEADs against its anonymous pull limit); a manifest the cache already holds
    for that digest is served with no GET. When the upstream is down, a tag seen before is served stale.
  - The cache answers HEAD for registry paths (BuildKit resolves a tag with HEAD).
- **BuildKit.** When the run has a tool cache, the sidecar's init container writes `/lab-build/bin/buildkitd.toml`
  naming the cache (host:port of `SEO_LAB_TOOL_CACHE_URL`) as the mirror of each upstream, with `http = true` for the
  cache, and `buildkitd` starts with `--config` on it. Short names (`alpine`) are `docker.io/library/alpine`.
- **Switch.** `registry` in `LAB_TOOL_CACHE_MIRRORS` (jithendar.com `kubernetes/seo-agent-45-lab-tool-cache.yaml`).
- **GHCR rule.** Base images pulled inside a lab build are build inputs, not workloads; images that run as pods still
  come only from GHCR.
