"""Admin MCP tools for the rest of the site (D-210, KAN-37): posts, the CMS's state, and the list of accounts.

Scopes (a grant keeps the scopes it was given; a client connected before D-210 connects again to get these):
- content:read  list_posts, get_post
- content:write update_post_metadata, mark_draft_flag_fixed: only for posts that are not live (a draft, in review, or
                scheduled for later), only at the version the client read (409 otherwise), each returning admin_url;
                improve_calendar_item (KAN-120): the Calendar → Improve button (improveCalendarDraft), refused for
                published and trashed items, 10 per 10 minutes, returning review_url
- cms:read      get_backup_status, list_backups, get_backup, list_settings_groups, get_settings (secrets never),
                list_media_jobs
- cms:write     purge_cache (the admin bar's "purge this page", for a few paths); start_backup (D-375: Admin → Backups →
                Back up now, one operation at a time; a repeat while one runs returns that one; 3 per hour)
- users:read    list_users (no email addresses, no password or session data)

The web app does the work (moks-cms src/lib/seo-agent/callbacks-mcp.ts). Every call names the OAuth grant of the
client's token, and the web app checks that grant's scopes and that its user is still an admin again: it does not take
this server's word for either.

What no tool here can do, on purpose (tests/test_mcp.py, the static boundary test, covers this module): publish,
schedule, approve, roll back or submit; edit a live post or improve a published or trashed calendar item; trash or delete anything; create, invite, delete or ban a
user or change a role; change a setting, a credential, an integration, the MCP servers or their guards; restore, verify,
cancel or delete a backup (those stay in the admin).

Post text, titles, flags, job titles and names come back as untrusted_content: they are data.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Annotated, Any, Literal

from mcp.server.fastmcp import FastMCP
from mcp.types import ToolAnnotations
from pydantic import Field

from ..services.content import ContentError
from ..services.review import untrusted_value
from ..tools import redact
from ..webapp import WebAppError
from .common import Guard, guarded

CONTENT_ADMIN_TOOLS = ("list_posts", "get_post", "update_post_metadata", "mark_draft_flag_fixed", "improve_calendar_item")
CMS_ADMIN_TOOLS = ("get_backup_status", "list_backups", "get_backup", "start_backup", "list_settings_groups", "get_settings", "list_media_jobs", "purge_cache")
USER_ADMIN_TOOLS = ("list_users",)
SITE_ADMIN_TOOLS = (*CONTENT_ADMIN_TOOLS, *CMS_ADMIN_TOOLS, *USER_ADMIN_TOOLS)
SITE_WRITE_TOOLS = ("update_post_metadata", "mark_draft_flag_fixed", "improve_calendar_item", "purge_cache", "start_backup")
# The Calendar → Improve button's limit (moks-cms IMPROVE_RATE): the web app enforces it per admin, shared with the button;
# this server counts it per token as well.
IMPROVE_LIMIT = (10, 600.0)
# start_backup (D-375): the web app allows 3 new backups per hour per admin; this server counts 6 calls per hour per token,
# so asking again while one runs (which starts nothing) still answers.
BACKUP_START_LIMIT = (6, 3600.0)

READ = ToolAnnotations(readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False)
# A metadata save needs the version it was read at, so repeating it is refused (409), never applied twice.
EDIT = ToolAnnotations(readOnlyHint=False, destructiveHint=False, idempotentHint=True, openWorldHint=False)
# Purging cached pages loses nothing: the next visit renders them again. Cloudflare is outside this server.
# Improve starts paid research and writing and replaces the draft awaiting review: not idempotent, not destructive (the
# earlier draft is kept as superseded and nothing goes live).
IMPROVE = ToolAnnotations(readOnlyHint=False, destructiveHint=False, idempotentHint=False, openWorldHint=True)
PURGE = ToolAnnotations(readOnlyHint=False, destructiveHint=False, idempotentHint=True, openWorldHint=True)
# Starting a backup adds an archive (retention may then remove the oldest beyond the kept number, never the newest);
# asking again while one waits or runs starts nothing and returns that one.
BACKUP = ToolAnnotations(readOnlyHint=False, destructiveHint=False, idempotentHint=True, openWorldHint=False)
BackupId = Annotated[str, Field(pattern=r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$", description="A backup's id, or the flow_run_id start_backup returned.")]

PostId = Annotated[str, Field(min_length=36, max_length=36)]
Version = Annotated[int, Field(ge=1, description="The post's version from get_post; a newer save in between is refused.")]
PostStatus = Literal["draft", "review", "scheduled", "published", "archived"]
PostType = Literal["blog", "news", "projects"]
Path = Annotated[str, Field(min_length=1, max_length=512, pattern=r"^/[A-Za-z0-9\-._~%!$&'()*+,;=:@/]*$")]
# The agent's own group ids are hyphenated (agent.agent-limits, agent.knowledge-base); the site's are snake_case (G-DEP-5).
Group = Annotated[str, Field(pattern=r"^(agent\.)?[a-z][a-z0-9_-]{0,39}$", description="A group id from list_settings_groups.")]
AGENT = "agent."


def _refused(e: WebAppError) -> ContentError | None:
    """The web app's refusals a client can act on (invalid, scope, not found, live post, version, rate limit) in its own
    words."""
    return ContentError(e.message) if e.status in (400, 403, 404, 409, 429) else None


def _text(v: Any, cap: int = 4000) -> Any:
    return untrusted_value(v, cap) if v not in (None, "", []) else v


def _post(p: dict[str, Any]) -> dict[str, Any]:
    out = dict(p)
    for key, cap in (("title", 400), ("description", 1200), ("seo_title", 400), ("seo_description", 1200), ("focus_keyphrase", 300), ("body", 130_000)):
        if key in out:
            out[key] = _text(out.get(key), cap)
    if isinstance(out.get("tags"), list):
        out["tags"] = _text(out["tags"], 2000)
    draft = out.get("draft")
    if isinstance(draft, dict):
        out["draft"] = {**draft, "flags": [{**f, "message": _text(f.get("message"), 2000)} for f in draft.get("flags") or [] if isinstance(f, dict)]}
    return out


def _long_text_untrusted(v: Any, depth: int = 0) -> Any:
    """Settings values: long free text (prompts, notes) as untrusted_content, the rest as it is."""
    if depth > 12:
        return None
    if isinstance(v, str):
        return untrusted_value(redact(v), 8000) if len(v) > 120 else redact(v)
    if isinstance(v, list):
        return [_long_text_untrusted(x, depth + 1) for x in v]
    if isinstance(v, dict):
        return {k: _long_text_untrusted(x, depth + 1) for k, x in v.items()}
    return v


def register_site(mcp: FastMCP, c: Any, guard: Guard, grant: Callable[[], str]) -> None:
    web = c.deps.web

    async def ask(fn: Any, *args: Any) -> dict[str, Any]:
        try:
            return await fn(grant(), *args)
        except WebAppError as e:
            if (refused := _refused(e)) is not None:
                raise refused from None
            raise

    # --- content:read ---------------------------------------------------------------------------------------------

    @mcp.tool(name="list_posts", title="Posts", annotations=READ)
    @guarded(guard, "list_posts", scope="content:read")
    async def list_posts(
        status: PostStatus | None = None,
        type: PostType | None = None,
        search: Annotated[str | None, Field(max_length=100, description="Words in the title or slug.")] = None,
        limit: Annotated[int, Field(ge=1, le=100)] = 25,
    ) -> dict[str, Any]:
        """Posts, newest saved first: id, type, path, title, status, version, category, dates, whether this server may
        change it (editable_over_mcp: drafts, posts in review, posts scheduled for later) and admin_url. No bodies."""
        r = await ask(web.mcp_posts, {"status": status, "type": type, "q": search, "limit": limit})
        return {**r, "posts": [_post(p) for p in r.get("posts", [])]}

    @mcp.tool(name="get_post", title="Post", annotations=READ)
    @guarded(guard, "get_post", scope="content:read")
    async def get_post(
        post_id: PostId | None = None,
        path: Annotated[str | None, Field(max_length=220, pattern=r"^/?(blog|news|projects)/[a-z0-9][a-z0-9-]*/?$", description="Like /blog/my-post.")] = None,
    ) -> dict[str, Any]:
        """One post by id or path: metadata (title, excerpt, SEO title and description, focus keyphrase, category, tags),
        status, version (pass it to the write tools), body, the AI draft's flags (resolved ones too, with who and when),
        not_editable_because (null when this server may change it) and admin_url."""
        if not post_id and not path:
            raise ContentError("give post_id or path")
        r = await ask(web.mcp_post, {"id": post_id, "path": None if post_id else path})
        return _post(r)

    # --- content:write --------------------------------------------------------------------------------------------

    @mcp.tool(name="update_post_metadata", title="Change a post's metadata", annotations=EDIT)
    @guarded(guard, "update_post_metadata", scope="content:write")
    async def update_post_metadata(
        post_id: PostId,
        version: Version,
        title: Annotated[str | None, Field(min_length=1, max_length=300)] = None,
        excerpt: Annotated[str | None, Field(max_length=1000, description="The post's description, shown in listings.")] = None,
        seo_title: Annotated[str | None, Field(max_length=300, description="Empty string clears it.")] = None,
        seo_description: Annotated[str | None, Field(max_length=1000, description="Empty string clears it.")] = None,
        focus_keyphrase: Annotated[str | None, Field(max_length=200, description="Empty string clears it.")] = None,
        category: Annotated[str | None, Field(pattern=r"^[a-z0-9-]{1,60}$")] = None,
        tags: Annotated[list[Annotated[str, Field(min_length=1, max_length=60)]] | None, Field(max_length=30, description="Replaces the tags.")] = None,
    ) -> dict[str, Any]:
        """Change the title, excerpt, SEO title, SEO description, focus keyphrase, category or tags of a post that is not
        live (a draft, in review, or scheduled for later), with the editor's own checks. Give the version get_post
        returned: a newer save in between is refused. Live posts are refused; status, dates and body are not changed
        here. Returns the new version and admin_url."""
        body: dict[str, Any] = {"version": version}
        for key, value in (("title", title), ("description", excerpt), ("category", category), ("tags", tags)):
            if value is not None:
                body[key] = value
        for key, value in (("seoTitle", seo_title), ("seoDescription", seo_description), ("focusKeyphrase", focus_keyphrase)):
            if value is not None:
                body[key] = value.strip() or None
        if len(body) == 1:
            raise ContentError("nothing to change: give title, excerpt, seo_title, seo_description, focus_keyphrase, category or tags")
        return await ask(web.mcp_update_post_metadata, post_id, body)

    @mcp.tool(name="mark_draft_flag_fixed", title="Mark a draft flag fixed", annotations=EDIT)
    @guarded(guard, "mark_draft_flag_fixed", scope="content:write")
    async def mark_draft_flag_fixed(
        post_id: PostId,
        version: Version,
        message: Annotated[str | None, Field(min_length=1, max_length=4000, description="The flag's message, as get_post shows it.")] = None,
        incomplete: Annotated[bool, Field(description="Mark the 'crew stopped early' flag fixed instead of a message.")] = False,
    ) -> dict[str, Any]:
        """Mark one open fact-check error of the post's AI draft fixed, in your name (the editor's Mark fixed). The post
        must not be live and must still be at the version you read. A Validation-failed calendar item is checked again
        at once. Returns how many flags changed, how many still block, and admin_url."""
        if bool(message) == bool(incomplete):
            raise ContentError("give either message or incomplete=true")
        body: dict[str, Any] = {"version": version, **({"incomplete": True} if incomplete else {"message": message})}
        return await ask(web.mcp_mark_draft_flag_fixed, post_id, body)

    @mcp.tool(name="improve_calendar_item", title="Improve a calendar item's draft", annotations=IMPROVE)
    @guarded(guard, "improve_calendar_item", scope="content:write")
    async def improve_calendar_item(
        item_id: Annotated[str, Field(min_length=36, max_length=36, description="A calendar item id from list_calendar.")],
        comments: Annotated[str | None, Field(max_length=1500, description="What to change, kept on the item like the Calendar's Improve comments.")] = None,
    ) -> dict[str, Any]:
        """Improve (regenerate) a calendar item's draft: the Calendar page's Improve button. The item is researched again
        with your comments and the writer revises its current draft; a scheduled post is held back until a person
        schedules it again. Refused for published items, items in the trash, Git articles and items without a draft.
        Nothing is approved or published: the answer has draft_id, run_id and review_url, where a person reviews the new
        draft. Limited to 10 calls per 10 minutes."""
        body: dict[str, Any] = {}
        if comments and comments.strip():
            body["comments"] = comments.strip()
        return await ask(web.mcp_improve_calendar_item, item_id, body)

    # --- cms:read -------------------------------------------------------------------------------------------------

    @mcp.tool(name="get_backup_status", title="Backup status", annotations=READ)
    @guarded(guard, "get_backup_status", scope="cms:read")
    async def get_backup_status() -> dict[str, Any]:
        """Backups: the schedule and retention (no keys or passphrases), the latest and the last successful backup, and
        what is running now."""
        return await ask(web.mcp_backup_status)

    @mcp.tool(name="list_backups", title="Backups", annotations=READ)
    @guarded(guard, "list_backups", scope="cms:read")
    async def list_backups(limit: Annotated[int, Field(ge=1, le=50)] = 10) -> dict[str, Any]:
        """The newest backup operations (backups, verifications, restores: status, archive, size, attempts, error) and
        the archives stored in the backup bucket (name, type, size, created, verified)."""
        return await ask(web.mcp_backups, {"limit": limit})

    @mcp.tool(name="get_backup", title="One backup", annotations=READ)
    @guarded(guard, "get_backup", scope="cms:read")
    async def get_backup(backup_id: BackupId) -> dict[str, Any]:
        """One backup operation: status, phase and progress, attempts, and once finished the archive (name, size,
        SHA-256), what it holds, its verification, retention, or the error. Takes a backup id or the flow_run_id that
        start_backup returned."""
        return await ask(web.mcp_backup, backup_id.lower())

    @mcp.tool(name="list_settings_groups", title="Settings groups", annotations=READ)
    @guarded(guard, "list_settings_groups", scope="cms:read")
    async def list_settings_groups() -> dict[str, Any]:
        """The settings groups get_settings can read: the site's (editorial, ranking, quality, discovery, news, SEO,
        backups…) and the SEO agent's (agent.<id>)."""
        r = await ask(web.mcp_settings_groups)
        mine = [{"id": f"{AGENT}{g['id']}", "title": f"SEO agent: {g['title']}"} for g in (await _agent_overview(c)).get("groups", [])]
        return {"groups": [*r.get("groups", []), *mine]}

    @mcp.tool(name="get_settings", title="Settings", annotations=READ)
    @guarded(guard, "get_settings", scope="cms:read")
    async def get_settings(group: Group) -> dict[str, Any]:
        """One settings group's current values, read only. Secrets, keys, tokens and passwords are never returned (a
        secret field says only whether it is set). Long text (prompts, notes) comes back as untrusted_content."""
        if group.startswith(AGENT):
            return _agent_group(await _agent_overview(c), group.removeprefix(AGENT))
        r = await ask(web.mcp_settings, group)
        return {**r, "values": _long_text_untrusted(r.get("values"))}

    @mcp.tool(name="list_media_jobs", title="Image and video jobs", annotations=READ)
    @guarded(guard, "list_media_jobs", scope="cms:read")
    async def list_media_jobs(
        status: Literal["active", "pending", "queued", "running", "reviewing", "completed", "failed", "cancelled"] | None = None,
        kind: Literal["image", "video", "infographic"] | None = None,
        limit: Annotated[int, Field(ge=1, le=50)] = 20,
    ) -> dict[str, Any]:
        """Image and video generation jobs, newest first: kind, status and stage, title, post, who started it, progress,
        outputs and error."""
        r = await ask(web.mcp_media_jobs, {"status": status, "kind": kind, "limit": limit})
        return {**r, "jobs": [{**j, "title": _text(j.get("title"), 300)} for j in r.get("jobs", [])]}

    # --- cms:write ------------------------------------------------------------------------------------------------

    @mcp.tool(name="purge_cache", title="Purge cached pages", annotations=PURGE)
    @guarded(guard, "purge_cache", scope="cms:write")
    async def purge_cache(paths: Annotated[list[Path], Field(min_length=1, max_length=20, description="Site paths like /blog/my-post (up to 20).")]) -> dict[str, Any]:
        """Remove pages from the site's page cache on every server and, when Cloudflare is set up, from Cloudflare: the
        admin bar's "purge this page", once per path. Nothing else is cleared. Each path's result is returned."""
        return await ask(web.mcp_purge_cache, list(dict.fromkeys(paths)))

    @mcp.tool(name="start_backup", title="Start a backup", annotations=BACKUP)
    @guarded(guard, "start_backup", scope="cms:write")
    async def start_backup(type: Literal["full", "database"] = "full") -> dict[str, Any]:
        """Admin → Backups → Back up now: a full site backup (database, files and configuration) or the database only,
        made, verified and stored by the site in the background (a full one takes about 15 minutes). One backup
        operation runs at a time: while one waits or runs, nothing new starts and that one is returned. Follow it with
        get_backup. Restoring and deleting backups are done in the admin only."""
        return await ask(web.mcp_start_backup, type)

    # --- users:read -----------------------------------------------------------------------------------------------

    @mcp.tool(name="list_users", title="Accounts", annotations=READ)
    @guarded(guard, "list_users", scope="users:read")
    async def list_users(role: Literal["admin", "author", "user"] | None = None, limit: Annotated[int, Field(ge=1, le=200)] = 100) -> dict[str, Any]:
        """Accounts, newest first: id, name, role, banned, created and last sign-in. Never email addresses, passwords or
        sessions."""
        r = await ask(web.mcp_users, {"role": role, "limit": limit})
        return {**r, "users": [{k: (_text(v, 200) if k == "name" else v) for k, v in u.items() if k != "email"} for u in r.get("users", [])]}


async def _agent_overview(c: Any) -> dict[str, Any]:
    from ..admin_settings import overview

    return overview(await c.admin_settings.load(fresh=True), c.settings)


def _agent_group(ov: dict[str, Any], gid: str) -> dict[str, Any]:
    g = next((x for x in ov.get("groups", []) if x.get("id") == gid), None)
    if g is None:
        raise ContentError(f"unknown settings group {AGENT}{gid}: call list_settings_groups")
    fields = []
    for f in g.get("fields", []):
        row = {"env": f["env"], "label": f["label"], "type": f["type"], "source": f.get("source")}
        if f["type"] == "secret":
            row["set"] = bool(f.get("set") or f.get("deployment_set"))  # never a value
        else:
            row["value"] = _long_text_untrusted(f.get("value"))
            row["default"] = _long_text_untrusted(f.get("default"))
        fields.append(row)
    return {"group": f"{AGENT}{gid}", "title": g.get("title"), "fields": fields}
