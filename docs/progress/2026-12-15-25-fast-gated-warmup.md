## Warm flat out at start while the readiness probe keeps visitors away (fix, 2026-12-15)

Follows 24 (gentle warm-up, /api/ready). Once the site's readiness probe points at /api/ready (jithendar.com
`kubernetes/30-jithendar-com.yaml`, with `PAGE_WARMUP_READY_GATE=true` on the web container), a starting pod gets no
visitors until its warm-up ends, so the gentle pace only lengthens each rolling release.

- `src/lib/warm.ts`: with `PAGE_WARMUP_READY_GATE=true` the start-up pass runs 2 pages at a time with no rest; passes
  after a cache clear (pod in service) stay gentle. Without the variable nothing changes.
- CI rollout: `rollout-update.py --timeout` 5m → 25m and the job 20 → 60 minutes, because each web pod now joins only
  once warm (KEDA keeps 2-8; maxSurge 1, maxUnavailable 0).
- Tests: `tests/page-cache.test.ts` (2 at a time; the switch).
