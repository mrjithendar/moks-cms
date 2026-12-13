## D-246 Only the tool cache's own 503 skips a tool (2026-12-14)

- **Why.** The lab runner treated every HTTP 503 from the tool cache as "skipped by the tool cache" (D-229) and went
  straight to the tool's fallbacks. When the lab-tool-cache pod is being replaced, the Istio mesh answers 503 "no
  healthy upstream" itself, so a short gap during a rollout made runs give up on tools the cache could serve.
- **Change.** `tool_cache.py` sends `X-Lab-Tool-Cache: skipped` with its own skip 503. `lab_tools.py` raises
  `CacheSkipped` only when that header is there. Any other 503 is an ordinary failure: the runner retries it
  (`install_attempts`, `install_wait_s`) and only then tries the fallbacks.
- **Tests.** `test_lab_tool_cache.py`: the cache's own 503 counts as skipped; a mesh 503 without the header is
  retried and the tool installs on the third try.
