## Content calendar over the admin MCP server (2026-12-11, owner request)

The owner's assistant could not sign in to /admin (Cloudflare human check, working as intended) and the admin MCP
server had no calendar tools. Three tools now cover it.

- `seo-agent/app/mcp/calendar_tools.py`: `list_calendar` (seo:read), `add_calendar_topic` and `update_calendar_topic`
  (seo:flows; no new scope, so a connected client needs no new consent). Free text comes back as untrusted_content.
- `src/lib/seo-agent/callbacks-calendar.ts` + three routes in `internal-server.ts` (`GET/POST /mcp-calendar`,
  `POST /mcp-calendar/{id}`): thin wrappers over the admin calendar's own functions; audit actions
  `seo.calendar.create` / `seo.calendar.update` with the MCP client as the actor.
- **A date cannot be set over MCP, on purpose**: a date starts a draft (paid LLM work) and leads to a scheduled post.
  A topic lands under Unscheduled. Also not possible: delete, link a post, change owner, draft, schedule, publish.
- Duplicates are refused: a title that matches a live calendar item or an existing post (case and punctuation
  ignored), and a title that was added over MCP before and then removed.
- The per-tool switch (Settings → AI & SEO → MCP → admin tools switched off) covers the new tools like the others.
- Docs: `docs/seo/MCP.md` tool table; user guide "MCP: servers and connected assistants".
- Tests: `tests/mcp-calendar-callbacks.test.ts` (new, 6), `seo-agent/tests/test_mcp.py` (2 new, read-only list
  updated), `seo-agent/tests/test_contract.py` (3 calls). **Nothing was run** in the session (no node_modules, and
  the agent's test packages are not installed here); `ruff check` passes on the agent files.
- Fix (2026-12-13, master red after #361/#362): `handleCallback` answered 405 at the first path match, so
  `POST /mcp-calendar` hit the `GET` route; it now tries every route for the path and answers 405 only when no method
  matches. `ConnectedAccounts.tsx` sign-in-again links use `<Link>` (lint).
- Not done: setting dates over MCP behind an explicit flag and a daily limit; a "suggested by an assistant" inbox;
  keyword evidence and a cannibalization warning on each item.
