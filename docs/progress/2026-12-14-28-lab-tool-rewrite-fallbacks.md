## Lab: tool fallbacks with compat = rewrite (D-257, 2026-12-14)

- `seo-agent/app/execution/lab_tools.py`: `COMPATS` adds `rewrite`; `LabTool.rewrite_args`; load checks;
  `use_fallback()` links a drop-in or writes a rewrite script and returns the report line.
- `seo-agent/app/lab_runner.py`: `Installer.need` calls `use_fallback()` (one line in place of the link code).
- `seo-agent/app/data/lab_tools.toml`: header comment explains `compat` and `rewrite_args`. No new entries (no
  fallback with published sha256 checksums qualifies yet; see D-257).
- Tests: `test_lab_tool_cache.py`. `uv run pytest tests/test_lab_tools.py tests/test_lab_tool_cache*.py -q` and
  `ruff check` pass.
- Manual steps: none.
