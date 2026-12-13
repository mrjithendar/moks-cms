## Lab: research mode with the Claude Code CLI (D-232, KAN-97, 2026-12-14)

- `seo-agent/app/lab_research.py`: research MCP server + token gate, prompt rules, `shape_result`, `call_lab_research`.
- `seo-agent/app/execution/lab.py`: `LabJobMode` `research`, `LabManager.research`, `research_job`, `extra_env`.
- `seo-agent/app/lab_runner.py`: `run_research` (the locked-down `claude -p` call).
- `seo-agent/app/main.py`: `POST /internal/lab/research`, mount `/internal/lab/research-mcp`.
- `seo-agent/app/config.py`: `SEO_LAB_RESEARCH_*` settings, `lab_research_missing`.
- `seo-agent/app/tools/__init__.py`, `seo-agent/app/flows/content_research.py`: the researcher's `lab_research` tool
  (only with `SEO_LAB_RESEARCH_CREW`).
- `seo-agent/app/data/lab_tools.toml`: `claude` 2.1.346 in the image.
- Tests: `seo-agent/tests/test_lab_research.py`, `seo-agent/tests/test_tools_api.py`.
