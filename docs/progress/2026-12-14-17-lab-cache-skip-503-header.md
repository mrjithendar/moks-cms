## Lab: only the tool cache's own 503 skips a tool (D-246, 2026-12-14)

- `seo-agent/app/tool_cache.py`: the skip 503 carries `X-Lab-Tool-Cache: skipped`.
- `seo-agent/app/execution/lab_tools.py`: `CacheSkipped` only for a 503 with that header; a mesh 503 is retried.
- Tests: `test_lab_tool_cache.py` (cache's own 503 skipped, mesh 503 retried).
