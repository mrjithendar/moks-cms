## Metric gaps and MCP settings group ids (Phase 15 rows 31 and 34, 2026-12-16)

- **What changed.** `moks_editorial_topic_validation_total` is now exported (it was counted but never rendered);
  `moks_editorial_topics` counts deleted, archived and trashed topics too (G-EV-3). The agent's crew metrics no longer
  count the report crew's `site_analyst`, the visual crew's `prompt_engineer`, `diagram_writer` and
  `infographic_writer`, and the news crew's `librarian` as `agent` (G-EV-5). The MCP `get_settings` tool accepts the
  agent's hyphenated group ids (`agent.agent-limits`, `agent.knowledge-base`, `agent.crew-prompts`) that
  `list_settings_groups` returns (G-DEP-5).
- **Files.** `src/lib/metrics.ts`, `tests/editorial-metrics.test.ts`, `seo-agent/app/metrics.py`,
  `seo-agent/tests/test_metric_labels.py`, `seo-agent/app/mcp/site_tools.py`, `seo-agent/tests/test_mcp.py`.
- **Commands.** `npx vitest run tests/editorial-metrics.test.ts` (2 passed); `pytest tests/test_metric_labels.py
  tests/test_mcp.py` (41 passed; the new label tests and the hyphenated group test fail on the old code); ruff and
  mypy clean; typecheck clean.
- **Not done here.** G-EV-4 (audit severities, audits outside the change's transaction) touches every audited action
  and is left for its own change; listed in the Phase 15 report.
