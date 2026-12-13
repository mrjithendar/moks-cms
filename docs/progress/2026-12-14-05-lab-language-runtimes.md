## Lab: language runtimes from the tool cache (D-234, KAN-101, 2026-12-14)

- `seo-agent/app/data/lab_tools.toml`: python3.12/3.13/3.14, java, deno, bun, uv, zig, dart, pwsh.
- `seo-agent/app/execution/lab_tools.py`: `bin` (folder runtimes), `.tar.xz`, `Catalogue.tool` by provided command,
  streamed cache downloads.
- `seo-agent/app/tool_cache.py`: files checked and sent from disk in pieces.
- `seo-agent/app/lab_runner.py`: a runtime is installed once per run, whichever of its commands asked.
- Tests: `seo-agent/tests/test_lab_tool_cache.py`, `seo-agent/tests/test_lab_tools.py`.
