## Lab: tool cache streams downloads, release checks cache tools (D-240, KAN-93, 2026-12-14)

- `seo-agent/app/execution/lab_tools.py`: `_download_to`, `download_file`, `_copy_binary`; `install_tool` streams.
- `seo-agent/app/tool_cache.py`: upstream download and R2 copy stream to and from disk.
- `seo-agent/app/tool_cache_r2.py`: `put_file`, `get_to`.
- `.github/workflows/ci-moks-cms.yml`: job `check-cache-tools` after `release-lab`.
- Tests: `seo-agent/tests/test_lab_tool_cache.py`, `seo-agent/tests/test_lab_tools.py`.
