## Official sites must mention the name; Kubernetes SIG docs allowed (2026-12-14)

- KWOK research (calendar 11692404) failed three times: 1 independent source of 2. `official_site("KWOK")` confirmed
  store.american-pinball.com ("News – American Pinball"), and KWOK's docs (kwok.sigs.k8s.io) were not on the
  documentation allowlist.
- `src/lib/editorial/web-research.ts`: `officialFromBoth` takes only results whose title, description or address
  contains the name's first word (`mentions`).
- `sigs.k8s.io` added to the built-in documentation allowlist (`seo-agent/app/config.py`, `src/lib/seo-agent/config.ts`):
  kwok, kind, cluster-api, kustomize, gateway-api.
- Test: `tests/editorial-web-research.test.ts`. After release: regenerate the KWOK item.
