## /api/ready sees the warm-up end, so a new pod joins in minutes, not 10 (fix, 2026-12-15)

**Before:** after jithendar.com #110 pointed the web pods' readiness probe at /api/ready, every new pod stayed out of
the Service for 10 minutes (pod `jithendar-com-54445d6dc-crld9`: 1/2 ready at 9m35s), and the jithendar.com deploy
timed out at 25 minutes. The warm-up runs in instrumentation.ts, which is its own bundle with its own copy of
`src/lib/warm.ts`; /api/ready read the route bundle's copy, whose `warmedUp` never turned true, so only the 10-minute
cap let the pod in (the same reason `src/lib/page-cache.ts` keeps its state on globalThis).

**After:** the ready flag and boot time live on `globalThis[Symbol.for("jithendar.warmup")]`, shared by both copies.
A pod joins as soon as its start-up warm-up ends.

- `src/lib/warm.ts`: `warmState()`.
- `tests/health.test.ts`: /api/ready turns 200 when another copy marks the warm-up done.
