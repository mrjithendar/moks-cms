## Lab: Groups B/E in the tool cache, skipping failing downloads, CI check of cache tools (D-229, KAN-93, 2026-12-13)

- `seo-agent/app/data/lab_tools.toml`: DevOps and cloud CLI tools as `install = "cache"`, `arch_names` where a project
  names architectures differently.
- `seo-agent/app/execution/lab_tools.py`: `arch_names`, `check --cache-tools <arch>`, `CacheSkipped` on a 503.
- `seo-agent/app/tool_cache.py`: `LAB_TOOL_CACHE_SKIP_SECONDS`, 503 while skipped, `GET /skipped`.
- `seo-agent/app/lab_runner.py`: a skipped tool goes straight to its fallbacks.
- `.github/workflows/ci-moks-cms.yml`: "Check the tool cache's tools" in the PR lab image job; timeout 25 min.
- Tests: `seo-agent/tests/test_lab_tool_cache.py`.
