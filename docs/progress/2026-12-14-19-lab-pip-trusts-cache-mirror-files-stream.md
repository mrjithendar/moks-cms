## Lab: pip trusts the tool cache; mirror files stream to disk (D-248, 2026-12-14)

- `seo-agent/app/lab_packages.py`: `--trusted-host` for the cache's host on `pip install`, `PIP_TRUSTED_HOST` in the
  mirror environment. Every Python set failed live without it.
- `seo-agent/app/tool_mirrors.py`, `seo-agent/app/tool_cache.py`: package files stream to disk and are sent from disk.
- Tests: `test_lab_mirrors.py`.
