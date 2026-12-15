## D-329 The page cache is shared by every web pod (owner's request, 2026-12-15)

- **Why.** The owner asked to keep the page cache "out of the pod/container" so a restart or a new pod has no cache
  issue. Each web pod kept its rendered pages in its own memory only: a pod that restarted, was added by the autoscaler
  or replaced another in a release rendered the whole site again before it took visitors (about 5 minutes since D-323's
  release, `/api/ready`).
- **What.** `cache-handler.mjs` keeps its in-memory layer and adds a shared one when `PAGE_CACHE_REDIS_URL` is set: a
  small Valkey of the site's own (jithendar.com `kubernetes/31-page-cache.yaml`), not the shared Valkey in namespace
  `redis`, whose 512 MB, disk copies and three replicas serve other applications. A miss in memory reads the shared copy;
  a render is written there in the background (gzip, `v8.serialize`, one day's expiry, Valkey evicts the least used).
  - Keys carry the build id (`.next/BUILD_ID`): a release never serves another build's pages.
  - `jc:page:gen` is the shared generation. The pod where an edit or `revalidatePath` happens bumps it once
    (`clearPageCache`; the cache bus now tells handlers whether a clear came from another replica). Entries carry the
    generation their render started in, so a copy rendered before an edit is never served. The worker, which never
    loads `cache-handler.mjs`, bumps it over a small connection of its own (`page-cache.ts`), for scheduled posts and flows.
  - Every pod reads the generation every 2 s and clears its own memory (and warms up) when it moved, so edits reach
    every pod even without the cache bus. A clear that arrived over the bus within 5 s is not repeated.
  - A pod that was just cleared, or had a path purged, ignores shared copies written before that moment.
  - "Purge this page" also deletes that path's shared copies, on the pod where it was pressed.
  - Down, unset or slower than 150 ms: the pod serves and renders from its own memory, as before. No request waits.
- Health: Admin → System health "Page cache (shared)", Admin → Cache `shared`, and `/api/ready` `sharedCache`.
- No migration. Deployment: jithendar.com adds the Valkey, its Service and NetworkPolicy, `PAGE_CACHE_REDIS_URL` on
  the web and worker pods, and lowers their own `PAGE_CACHE_MAX_MB`.
