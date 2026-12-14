## D-285 Improve a calendar item's draft from the admin MCP server (KAN-120, 2026-12-14)

- **Context.** On 2026-12-14 the owner asked Claude, over the admin MCP server (`/mcp/admin`, D-210), to regenerate the
  BuildKit and Keycloak drafts. It could not: `kickoff_flow` refuses drafts awaiting review by design
  (`check_mcp_draft`), and Improve existed only behind the signed-in Calendar → Improve button
  (`POST /api/admin/seo/calendar/{id}/improve` → `improveCalendarDraft`).
- **Decision (owner): a new tool `improve_calendar_item(item_id, comments?)`, scope `content:write`.** It is the
  button, not a second path: the agent (`seo-agent/app/mcp/site_tools.py`) calls the web app's
  `POST /mcp-content/calendar/{id}/improve` (`callbacks-mcp.ts` `mcpImproveCalendarItem`), which checks the grant's
  scope and admin again (D-210) and runs `improveCalendarDraft`, so the new draft is reserved and recorded exactly as
  the button does: comments kept on the item's brief, a scheduled post held back, research then the writer.
- **Same actor, audit entry and rate limit.** The actor is the admin behind the grant, labelled "… via MCP (client)"
  like every D-210 write. The audit action is the button's `seo.calendar.improve` with the same detail plus
  `via: "mcp"`. The limit is the button's, 10 per 10 minutes, in the same bucket (`seo:calendar-improve:<admin id>`), so
  the button and the assistant share it; the agent also counts 10 per 10 minutes per token.
- **Refused:** published items, items in the trash, dropped or unknown items (404), and whatever
  `improveCalendarDraft` already refuses (Git articles, no draft yet, a draft being written, an approved draft waiting
  to publish, a draft longer than the writer reads).
- **Never approves or publishes.** The answer is data only: `draft_id`, `run_id`, `flow`, `unscheduled`, `review_url`
  (`/admin/review/{draft}`) and `calendar_url`. A person reviews and schedules the new draft on the site.
- **Re-authorize.** A claude.ai connector authorized before D-210 has no content scopes; the owner connects it again and
  allows `content:read` and `content:write` before this tool (and `update_post_metadata`) can run.
