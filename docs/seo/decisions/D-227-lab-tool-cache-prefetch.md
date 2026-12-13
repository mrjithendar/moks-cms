## D-227 The lab tool cache downloads every listed tool when it starts (KAN-93, 2026-12-13)

- **Why.** The first live run of KAN-93 (`kustomize version && sops --version`) timed out: the cache served kustomize
  (5 MB) in 0.5 s, but its first download of sops (52 MB) from GitHub took about two minutes, longer than the lab
  run's 45 s. Once cached, the same run passed with both tools served in 35 ms and 131 ms.
- **Decision.** When the cache starts it downloads every `install = "cache"` tool for both architectures in a
  background thread, one at a time, through the same checked path as a request (`ToolCache.prefetch`). A failure is
  logged (`tool_cache_prefetch_failed`) and the next request tries again. `LAB_TOOL_CACHE_PREFETCH=0` turns it off.
  With a volume (jithendar.com: 10Gi local-path) the files survive restarts, so a restart re-checks them and downloads
  nothing new.
- **Not done.** Prefetching only the architecture of the nodes in use.
