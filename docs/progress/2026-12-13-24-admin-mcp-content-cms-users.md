## Admin MCP: posts, CMS state and accounts under five new scopes (D-210, KAN-37, 2026-12-13)

KAN-37 with its subtasks KAN-42 (scopes), KAN-39 (content), KAN-41 (CMS) and KAN-38 (users), in one pull request.

- **Scopes:** `content:read`, `content:write`, `cms:read`, `cms:write`, `users:read` added to the OAuth server
  (`src/lib/mcp-oauth/oauth.ts`: consent page, metadata, Settings → MCP list) and the agent (`seo-agent/app/mcp/auth.py`).
  The consent page now lists everything a client can never do. Existing grants keep their scopes: a connected client
  must connect again to get the new ones.
- **Tools** (`seo-agent/app/mcp/site_tools.py`, registered in `admin.py`; client methods `mcp_*` in `app/webapp.py`):
  list_posts, get_post, update_post_metadata, mark_draft_flag_fixed, get_backup_status, list_settings_groups,
  get_settings, list_media_jobs, purge_cache, list_users.
- **Web routes** (`src/lib/seo-agent/callbacks-mcp.ts`, ten routes in `internal-server.ts`): each re-checks the grant
  (scope, admin, not banned, not revoked); writes only on posts that are not live and at the version read.
- Docs: `docs/seo/decisions/D-210-admin-mcp-content-cms-users.md`, `docs/seo/MCP.md` (tool table, scopes), the user
  guide's "MCP: servers and connected assistants".
- Tests: `tests/mcp-areas-callbacks.test.ts` (new, 11: grant checks, live posts refused, 409 on a stale version,
  secrets redacted, no emails, purge limits, static imports and pinned routes); `tests/seo-v4-mcp.test.ts` (metadata
  lists the new scopes, an old grant cannot widen on refresh); `seo-agent/tests/test_mcp.py` (8 new: scopes per tool,
  happy paths, live and stale refusals, grant required, switch-off, secrets; the static boundary test now also covers
  deleting, users, settings and every `web.mcp_*` call); `test_contract.py` (the ten calls, and the grant header);
  `test_news_flows.py` (its "no job tool" check lets list_media_jobs through); `tests/seo-intel-cms.test.ts` (the
  file's one updatePost runs after the live/version check and never sends a status).
- Run locally: the four web test files above + user guide, draft flags, privacy, callback tests (80 passed); full
  vitest 2539 passed, 16 failed (15 are the known bundled-content/site-folder failures, same on master; the 16th was
  seo-intel-cms, fixed); `tsc` and `eslint` on the changed files clean. seo-agent: ruff, mypy clean; pytest 1219
  passed, 8 failed (7 LightGBM failures known on master, 1 test_news_flows fixed). Not run: `next build`, the
  agent's Postgres tests (no schema change).
- Owner: connected MCP clients (Claude) must re-authorize to use the new tools. No migration and no crewconfig change.
