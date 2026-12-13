## Lab: tool cache prefetch at start (D-227, KAN-93, 2026-12-13)

- `seo-agent/app/tool_cache.py`: `ToolCache.prefetch`, background thread at start (`LAB_TOOL_CACHE_PREFETCH`, on unless "0").
- Tests: `seo-agent/tests/test_lab_tool_cache.py`.
