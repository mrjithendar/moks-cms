## Improve a calendar item's draft over MCP (D-285, KAN-120, 2026-12-14)

- `src/lib/seo-agent/callbacks-mcp.ts`: `mcpImproveCalendarItem` (grant needs `content:write`; refuses published,
  trashed, dropped and unknown items; the button's rate-limit bucket, 10 per 10 minutes; `improveCalendarDraft`; audit
  `seo.calendar.improve` with `via: "mcp"`; answers with `review_url`). Route
  `POST /mcp-content/calendar/{id}/improve` in `internal-server.ts`.
- `seo-agent/app/mcp/site_tools.py`: tool `improve_calendar_item(item_id, comments?)`, scope `content:write`; 429 from
  the web app comes back as a tool error in its words. `app/mcp/__init__.py`: 10 per 10 minutes per token.
  `app/webapp.py`: `mcp_improve_calendar_item`. Server instructions name the tool.
- Docs: `docs/seo/MCP.md` tool table, the user guide's content:write line.
- Tests: `tests/mcp-areas-callbacks.test.ts` (path, refusals, shared limit, pinned routes), `seo-agent/tests/test_mcp.py`
  (scope, grant, review_url, limit), `test_contract.py`.
- Owner step: re-authorize the claude.ai connector with the content scopes.
