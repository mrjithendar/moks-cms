## The page cache is shared by every web pod (perf, D-329, 2026-12-15)

The owner asked to keep the page cache outside the pods, so a restart or a new pod does not start cold.

- `cache-handler.mjs`: a second, shared layer in the site's own Valkey (`PAGE_CACHE_REDIS_URL`), keyed by build id,
  with a shared generation that edits bump; each pod polls it and clears its memory when it moves. Falls back to the
  pod's memory when the Valkey is unset, down or slow.
- `src/lib/cache-bus.ts`: handlers learn whether a clear came from another replica, so only the origin bumps.
- `src/lib/page-cache.ts`: bumps the shared generation and deletes a purged path's shared copies where the change
  happened; stats include the shared layer (Admin → Cache, System health, `/api/ready`).
- Tests: `tests/page-cache-shared.test.ts`; `tests/cache-bus.test.ts` and `tests/health.test.ts` updated.
