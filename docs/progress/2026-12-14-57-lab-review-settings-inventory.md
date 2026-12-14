## Lab review: settings inventory lists the lab (KAN-121, 2026-12-14)

- KAN-121 lab half: live review of namespace jithendar (lab-tool-cache, lab-pool-*, seo-agent, lab Jobs), settings
  drift between jithendar.com's manifests, the running pods and the owner's values, live sandbox runs (docker shim and
  a multi-arch `docker buildx build`, Keycloak from the pool, the `ml` Python set, Homebrew `--build-from-source`
  refused, no scapy), D-274 logs and traces, the tool cache's R2 copy, GHCR image pulls and pins.
- `docs/settings/seo-agent.md`: new section 12, every lab setting (env key, code default, the owner's value and where
  jithendar.com sets it, the decision), checked against the running pods; counts table updated.
- `seo-agent/app/lab_settings.py`: the Settings → Lab note for SEO_LAB_FAILOVER names all four layers (qemu was missing).
