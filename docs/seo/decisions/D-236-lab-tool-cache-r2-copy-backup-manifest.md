## D-236 The lab tool cache keeps a second copy in R2, and site backups hold its manifest (KAN-107, 2026-12-14)

- **Why.** The owner asked for site backups to cover the tool cache, and chose (2026-12-14) an R2 copy plus a manifest
  over putting the files in every backup: the cache holds about 3.4 GB (both architectures) of public downloads pinned
  by sha256, which would multiply the size of every nightly zip, while an R2 copy still survives a project deleting a
  release. It is also the plan's "second copy in the cache" fallback layer.
- **Decision.** The cache (`app/tool_cache_r2.py`, standard library S3 Signature V4) writes each good file once to the
  site's media bucket at `lab-tool-cache/sha256/<sha256>` (never overwritten) and, after each prefetch, the manifest
  `lab-tool-cache/manifest.json`: tool, version, architecture, sha256, original URL, R2 key, in R2, on the volume. The
  cache tries its volume, then R2, then the original site, and checks the sha256 of whatever it gets. R2 being down or a
  damaged copy means the original site. `GET /manifest` shows the same JSON.
- **Backups.** A full or database backup copies `lab-tool-cache/manifest.json` into `deployment/lab-tool-cache.json`
  when it exists (a site without the lab has none, and gets no warning). The copies sit outside `jithendar/`, so a
  backup never holds the tools, and a restore leaves them in place: the cache refills its volume from R2.
- **Credentials.** `LAB_TOOL_CACHE_R2_BUCKET`, `LAB_TOOL_CACHE_R2_ENDPOINT` (or `R2_ACCOUNT_ID`),
  `LAB_TOOL_CACHE_R2_ACCESS_KEY_ID`, `LAB_TOOL_CACHE_R2_SECRET_ACCESS_KEY` on the lab-tool-cache Deployment, from its
  own optional Secret. Unset: no second copy, the cache works as before. The lab pod never gets them. R2 API tokens are
  scoped per bucket, not per prefix, so the owner creates a token for the media bucket with Object Read & Write.
