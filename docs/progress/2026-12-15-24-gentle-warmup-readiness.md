## Gentler page warm-up after a release, and /api/ready for a warm-first rolling release (fix, 2026-12-15)

**Before:** each new web pod rendered the whole site into its page cache two pages at a time with no pause. Admin →
System → Request load showed the pod at 106-107% CPU in its first minute, an event-loop delay of 2.1-2.6 s (worst
14.7-16.2 s) and 60-85% CPU for about four minutes, on both pods at once, after every release. Admin pages waited
behind the renders: Flows took 28 s, the dashboard 3.9 s, Review and Media 3.3 s, against 0.4-2 s once the warm-up
was over. There were 28 releases on 2026-12-15, so the admin felt slow all day.

**After:** the warm-up (lib/warm.ts) renders one page at a time and rests as long as that render took (0.1-2 s), so
it uses at most about half of the pod's one JavaScript thread and clicks no longer queue behind it. A new readiness
endpoint, `/api/ready`, answers 503 until the start-up warm-up has finished (or failed, or 10 minutes have passed, or
`PAGE_WARMUP=false`), then 200. Pointing the web Deployment's readiness probe at `/api/ready` (liveness stays on
`/api/health`) lets a rolling release keep traffic on the old, warm pods until the new ones are warm; that probe
change lives in the cluster manifests (mrjithendar/k8s-deployments). `/api/ready` is not traced or logged, like
`/api/health`.
