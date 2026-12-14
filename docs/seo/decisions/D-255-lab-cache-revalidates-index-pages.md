## D-255 Lab tool cache revalidates index pages; releases roll it out (2026-12-14)

- **Why.** The cache's package mirrors (D-235) fetched every PyPI simple page and npm package document whole from the
  site on every request. Some are about 4 MB (boto3's PyPI page), so a Python set install fetched megabytes per
  package each time and `import boto3` timed out live (KAN-94). And `deploy/lab-tool-cache` ran `:latest`, so cache
  fixes went live only when someone restarted it by hand.
- **Change: conditional GETs.** `Mirrors._document` keeps the site's copy with its `ETag` and `Last-Modified`
  (`<page>.upstream`: one JSON line of validators, then the body, replaced in one step) and asks the site on every
  request with `If-None-Match` / `If-Modified-Since`. A 304 serves the kept copy (`X-Cache: revalidated`,
  `X-Upstream: 304`); a 200 replaces it. The link rewrite runs on the way out, so one kept npm document serves any
  Host name. No freshness time (owner: no preset numbers): every request still asks the site; only the body is
  saved. A site that sends no validators is fetched whole, as before. Site down: the kept copy is served
  (`X-Cache: stale`), else the rewritten copy kept before this change. A 304 to a request that named no copy is a
  failure. Package files (wheels, tarballs, zips, bottles) are unchanged: kept forever, hash-checked.
- **Logs.** `tool_cache_mirror` now has `upstream` (the site's status: 200 or 304) and `ms`.
- **Change: rollout.** The release's `rollout` job (D-167) resolves `ghcr.io/mrjithendar/moks-cms-lab:latest` to a
  digest too and passes it to `scripts/rollout-update.py`, last after the web app and the crews image. The only
  workload running the lab image is `deploy/lab-tool-cache` (lab run pods are made per run; the ConfigMap Job
  templates are not workloads), so it is pinned to the new digest with `kubectl set image` (its strategy is
  Recreate: one pod, ReadWriteOnce volume). Same ServiceAccount and SSH tunnel; no new permission.
- **Tests.** `test_lab_mirror_revalidation.py`: the second request is conditional and a 304 serves the kept copy;
  Last-Modified alone revalidates; a changed page replaces the copy; no validators means a whole fetch; stale copy
  when the site is down, including the pre-change copy; 304 to an unconditional request is a 502; npm documents are
  rewritten per Host from one copy; `_fetch` turns urllib's 304 error into a 304 answer (local HTTP server).
