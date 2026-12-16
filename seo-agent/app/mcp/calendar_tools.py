"""Admin MCP tools for the content calendar: see what is planned, add a topic, fix a topic's text.

The calendar belongs to the web app; these tools call its internal API (moks-cms src/lib/seo-agent/callbacks-calendar.ts),
which applies the admin calendar's own validation and writes the audit log with the MCP client as the actor.

What these tools cannot do, on purpose:
- **Set or change a date.** A date starts a draft (paid LLM work) and leads to a scheduled post. A topic added here
  is validated first, as one added on the Calendar page (KAN-115, D-196): valid, it goes on the calendar at the next
  free slot and is drafted; not valid, it waits under Topics → Invalid for a person.
- Delete an item, generate or schedule a draft, or put anything live. The static boundary test (tests/test_mcp.py)
  covers this module like every other one in app/mcp.
- Add a topic twice: the web app refuses a title that matches a live calendar item or an existing post.

Titles and notes come back wrapped as untrusted_content: they are data (some were written by models or clients).
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

from mcp.server.fastmcp import FastMCP
from mcp.types import ToolAnnotations
from pydantic import Field

from ..services.content import ContentError
from ..services.review import untrusted_value
from ..webapp import WebAppError
from .common import Guard, guarded

CALENDAR_ADMIN_TOOLS = ("list_calendar", "get_editorial_inventory", "add_calendar_topic", "update_calendar_topic")
READ = ToolAnnotations(readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False)
ADD = ToolAnnotations(readOnlyHint=False, destructiveHint=False, idempotentHint=False, openWorldHint=False)
EDIT = ToolAnnotations(readOnlyHint=False, destructiveHint=False, idempotentHint=True, openWorldHint=False)

Day = Annotated[str, Field(pattern=r"^\d{4}-\d{2}-\d{2}$")]
CalStatus = Literal["suggested", "approved", "drafting", "in_review", "published", "dropped"]
# KAN-170 (D-398): the editorial inventory's categories (moks-cms src/lib/editorial/inventory.ts CATEGORIES).
InventoryCategory = Literal[
    "item_post_deleted",
    "published_item_post_gone",
    "published_item_post_unpublished",
    "item_behind_published_post",
    "in_progress_without_post",
    "status_mismatch",
    "post_in_several_items",
    "post_without_item",
    "scheduled_overdue",
    "failed_item_idle",
    "draft_post_missing",
    "draft_item_missing",
    "draft_generating_without_run",
    "stale_active_run",
    "topic_item_missing",
    "git_item_without_post",
    "git_slug_mismatch",
    "git_file_not_linked",
    "git_item_without_file",
]
# D-280 (KAN-118): a topic's title becomes the post's, so it takes the post's limit (110); the web app answers a longer
# one with "Titles can be at most 110 characters (you have N)".
Title = Annotated[str, Field(min_length=5, max_length=110, description="The article title as it will be published: 5 to 110 characters.")]
Category = Annotated[str, Field(pattern=r"^[a-z0-9-]{1,60}$")]
Keyword = Annotated[str, Field(max_length=120)]
Notes = Annotated[str, Field(max_length=2000)]


def _item(x: dict[str, Any]) -> dict[str, Any]:
    """One calendar item for an MCP client: free text is wrapped as untrusted_content."""
    out = dict(x)
    for key, cap in (("title", 300), ("notes", 2000), ("primary_keyword", 200), ("post_title", 300)):
        if key in out:
            out[key] = untrusted_value(out.get(key), cap)
    # KAN-163 (D-386): the content decision's reason quotes article titles, so it is wrapped too (when there is one).
    if out.get("content_decision_reason") is not None:
        out["content_decision_reason"] = untrusted_value(out.get("content_decision_reason"), 600)
    return out


def _topic(x: dict[str, Any]) -> dict[str, Any]:
    """A topic added or edited here (not on the calendar yet): free text is wrapped as untrusted_content."""
    out = dict(x)
    for key, cap in (("title", 300), ("notes", 2000), ("primary_keyword", 200), ("reason", 600)):
        if key in out and out[key] is not None:
            out[key] = untrusted_value(out.get(key), cap)
    return out


def _wrap(r: dict[str, Any]) -> dict[str, Any]:
    """The web app's answer with an item (on the calendar) or a topic (being validated) made safe to show."""
    return {**r, **({"item": _item(r["item"])} if r.get("item") else {}), **({"topic": _topic(r["topic"])} if r.get("topic") else {})}


def _refused(e: WebAppError) -> ContentError | None:
    """The web app's refusals an MCP client can act on (not found, duplicate, invalid) as a tool error with its words."""
    return ContentError(e.message) if e.status in (400, 404, 409) else None


def register_calendar(mcp: FastMCP, web: Any, guard: Guard, caller: Any) -> None:
    @mcp.tool(name="list_calendar", title="Content calendar", annotations=READ)
    @guarded(guard, "list_calendar", scope="seo:read")
    async def list_calendar(
        date_from: Day | None = None,
        date_to: Day | None = None,
        status: CalStatus | None = None,
        limit: Annotated[int, Field(ge=1, le=200)] = 100,
    ) -> dict[str, Any]:
        """The content calendar: items planned between two dates (YYYY-MM-DD, site time) plus the unscheduled topics, or
        every item with one status. Each item has its title, status, planned date, primary keyword, notes, where its
        draft stands and its post, if any, and its content decision (create, update, merge, expand, refresh or retire)
        with the reason and whether it was proposed or confirmed."""
        try:
            r = await web.calendar_list({"from": date_from, "to": date_to, "status": status, "limit": limit})
        except WebAppError as e:
            if (refused := _refused(e)) is not None:
                raise refused from None
            raise
        return {**r, "items": [_item(x) for x in r.get("items", [])]}

    @mcp.tool(name="get_editorial_inventory", title="Editorial inventory (read only)", annotations=READ)
    @guarded(guard, "get_editorial_inventory", scope="seo:read")
    async def get_editorial_inventory(category: InventoryCategory | None = None, limit: Annotated[int, Field(ge=1, le=100)] = 20) -> dict[str, Any]:
        """Where historical content and the calendar disagree, read only: for each category (for example a published
        item whose post is in the trash, an article with no calendar item, a draft generating with no run) its count,
        who resolves it (automatic: the worker's next reconcile; owner: a person decides; info: nothing to fix) and
        the dry-run plan, with up to `limit` findings each. Nothing is changed by this tool or by anyone acting on its
        plan here; a fix is the owner's call in the admin."""
        try:
            r = await web.calendar_inventory({"category": category, "limit": limit})
        except WebAppError as e:
            if (refused := _refused(e)) is not None:
                raise refused from None
            raise
        cats = [
            {**c, "findings": [{**f, "title": untrusted_value(f.get("title"), 300) if f.get("title") is not None else None} for f in c.get("findings", [])]}
            for c in r.get("categories", [])
        ]
        return {**r, "categories": cats}

    @mcp.tool(name="add_calendar_topic", title="Add a topic to validate for the calendar", annotations=ADD)
    @guarded(guard, "add_calendar_topic", scope="seo:flows")
    async def add_calendar_topic(title: Title, primary_keyword: Keyword | None = None, category: Category | None = None, notes: Notes | None = None) -> dict[str, Any]:
        """Add a topic for the content calendar, without a date. It is validated first, as a topic added on the
        Calendar page: valid, it goes on the calendar at the next free slot and its draft starts; not valid, it is under
        Topics → Invalid with the reason, for a person. The answer is the topic (its id, validation, reason) and the
        validation run's id. category is a category slug. Refused when a calendar item or a post with the same title
        already exists (call list_calendar first)."""
        key, _, _ = caller()
        body = {"title": title.strip(), "actor": f"mcp:{key}"}
        if primary_keyword and primary_keyword.strip():
            body["primaryKeyword"] = primary_keyword.strip()
        if category:
            body["category"] = category
        if notes and notes.strip():
            body["notes"] = notes.strip()
        try:
            r = await web.calendar_add(body)
        except WebAppError as e:
            if (refused := _refused(e)) is not None:
                raise refused from None
            raise
        return _wrap(r)

    @mcp.tool(name="update_calendar_topic", title="Edit a calendar topic", annotations=EDIT)
    @guarded(guard, "update_calendar_topic", scope="seo:flows")
    async def update_calendar_topic(
        item_id: Annotated[str, Field(min_length=36, max_length=36)],
        title: Title | None = None,
        primary_keyword: Keyword | None = None,
        category: Category | None = None,
        notes: Notes | None = None,
    ) -> dict[str, Any]:
        """Change the title, primary keyword, category or notes of a calendar item that is not published, or of a
        topic add_calendar_topic added that is not on the calendar yet (give its topic id). Its date, draft and post
        are not changed here: those are set on the calendar page."""
        key, _, _ = caller()
        body: dict[str, Any] = {"actor": f"mcp:{key}"}
        for name, value in (("title", title), ("primaryKeyword", primary_keyword), ("category", category), ("notes", notes)):
            if value is not None:
                body[name] = value.strip()
        if len(body) == 1:
            raise ContentError("nothing to change: give a title, primary_keyword, category or notes")
        try:
            r = await web.calendar_update(item_id, body)
        except WebAppError as e:
            if (refused := _refused(e)) is not None:
                raise refused from None
            raise
        return _wrap(r)
