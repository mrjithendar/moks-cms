## D-210 The admin MCP server reaches posts, the CMS's state and the accounts, under five new scopes (2026-12-13, KAN-37)

- **Problem.** The admin MCP server (D-60) covered SEO data, flows, drafts and, since 2026-12-11, the content calendar.
  An assistant connected to it could not read a post, fix a draft's title or SEO description, see whether backups ran
  or purge a stale page: the owner had to sign in to /admin for each (KAN-40 audit). KAN-37 asks for posts (KAN-39),
  the CMS (KAN-41) and users (KAN-38), behind their own scopes (KAN-42).
- **Decision.**
  - **Five scopes**, beside `seo:read`, `seo:flows`, `seo:review:reject`, in the OAuth server
    (`src/lib/mcp-oauth/oauth.ts` SCOPES: consent page, RFC 8414 and RFC 9728 metadata) and the agent
    (`app/mcp/auth.py` SCOPES; a test compares the two lists):
    `content:read` (list_posts, get_post), `content:write` (update_post_metadata, mark_draft_flag_fixed),
    `cms:read` (get_backup_status, list_settings_groups, get_settings, list_media_jobs), `cms:write` (purge_cache),
    `users:read` (list_users). A grant keeps exactly the scopes it was given and a refresh never widens it: a client
    connected before D-210 connects again (consent) to get the new ones. A token without a tool's scope gets
    `insufficient_scope`.
  - **Tools** in `seo-agent/app/mcp/site_tools.py`, each through `guarded(..., scope=...)` (rate limit, audit row
    `seo.mcp.<tool>`, the admin's per-tool switch `MCP_ADMIN_TOOLS_OFF`), with ToolAnnotations: reads read-only;
    the two content writes and purge_cache not read-only, never destructive. Post text, titles, flags, job titles and
    names come back as untrusted_content.
  - **The web app re-checks, it does not trust the agent.** The agent calls internal routes on the callback server
    (`src/lib/seo-agent/callbacks-mcp.ts`, `/mcp-content/*`, `/mcp-cms/*`, `/mcp-users`, callback token) and names the
    OAuth grant of the client's token (`X-MCP-Grant`, from the token's claims). Every route looks the grant up and
    needs: not revoked, its user an admin and not banned, the route's scope among the grant's scopes. The actor of a
    write is that admin, labelled "<name> via MCP (<client>)": the post's revision, the `post.update` audit entry and a
    resolved flag name the person who connected the assistant.
  - **Content writes only on posts that are not live**: a draft, in review, or scheduled with its time still ahead.
    Published, archived, trashed and scheduled-and-due posts are refused (409 `live`). Each write needs the post's
    `version` from get_post (409 `version_conflict` otherwise, like the editor's output actions, D-206).
    update_post_metadata changes title, excerpt (description), SEO title and description, focus keyphrase, category
    and tags through `updatePost` (the editor's validation, duplicate check, revision and audit); never status, dates,
    slug or body. mark_draft_flag_fixed is D-198's Mark fixed (`resolveDraftFlag`) in the admin's name.
  - **CMS:** backup status = the backup settings without secrets (`backupSummary`) plus the latest, last successful
    and running operation. Settings: 11 site groups (editorial, ranking, discovery, validation, research, images,
    quality, stuck_alerts, news, seo, backups) and the SEO agent's own groups (`agent.<id>`, from its settings
    registry; a secret field says only whether it is set). Values of secret-looking keys (secret, password,
    passphrase, credential, api key, token, webhook…) and sealed values are `[redacted]`, credential-looking text and
    email addresses in text too. Read only. purge_cache = the admin bar's "purge this page" (`runCacheAction
    "purge-page"`) for up to 20 paths (a fixed safety cap); admin and API paths are refused there as in the admin.
  - **Users:** id, name, role, banned, created, last sign-in (the latest `auth.login` audit entry). No email address
    (a name that is one is masked), password, session or ban reason.
- **Never over MCP** (static tests: `seo-agent/tests/test_mcp.py` checks tool names and every `web.*` call of the MCP
  modules; `tests/mcp-areas-callbacks.test.ts` checks the web file's imports and pins its routes): publish, schedule,
  approve, roll back, search-engine submission, trashing or deleting posts, creating, inviting or deleting users,
  role changes, ban or unban, password, credential or integration changes, changing MCP or guard settings, saving any
  setting, starting, cancelling or restoring a backup, purging everything, and editing a live post.
- **Not needed:** a migration (the grants table holds any scope), a release-specific step beyond the normal one, or a
  crewconfig change.
