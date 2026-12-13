## Startup warm-up no longer blocks health probes (2026-12-04)

- **Why.** jithendar.com's deploy run 47258390194 failed its smoke test: one of the two site pods (worker-3) was in
  CrashLoopBackOff, killed by its liveness probe (exit 143) after every start. `warmCaches()` compiled every published
  body in a plain `for … await`; MDX compiling is CPU work chained on promises only, so the server read no socket
  until the last body was done. On Contabo that took 45–60 s per pod, `/api/health` timed out the whole time, and the
  liveness probe (3 × 20 s) killed the container just as the warm-up finished (03:40:12, caches warmed at 03:40:11.9).
  The pod on worker-1 (46 s) survived; the smoke test's port-forward picked the other one.
- **What changed.** `compileBodies()` in `src/lib/warm.ts` gives the event loop a turn (`setImmediate`) after each
  body. Measured locally on jithendar.com's 101 bodies: longest event-loop stall 5312 ms before (the whole warm-up),
  404 ms after (the largest single body); total time about the same. Probes and timeouts are unchanged.
- **Files.** `src/lib/warm.ts`, `tests/page-cache.test.ts`.
- **Commands (local, on master 8076874).** `vitest run tests/page-cache.test.ts`: 48 passed (the new test fails with
  the yield removed); `eslint` on the changed files: clean; `tsc --noEmit`: pass. `next build` not run (worktree with
  linked packages; CI builds).
- **Manual steps.** After the image is pushed, re-run jithendar.com's "deploy to kubernetes" (restart: website) so both
  pods start on it; the worker-3 pod keeps crash-looping on the current image until then.
