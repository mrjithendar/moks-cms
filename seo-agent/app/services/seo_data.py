"""Dashboard read models for the admin MCP: thin wrappers over the web app's own TypeScript query functions (the same
ones the admin's search and analytics pages render), reached through the internal callback API `/data/*`.

Nothing here computes metrics; it validates arguments (enums, slugs, bounded limits) and trims payloads.
"""

from __future__ import annotations

import re
from typing import Any

from .content import ContentError, check_slug, clamp_limit, decode_cursor, encode_cursor, untrusted

PERIODS = ("7d", "28d", "90d", "16m")
KEYWORD_VIEWS = ("striking", "low_ctr", "rising", "lost", "cannibalization", "gaps")
SEVERITIES = ("error", "warning", "notice")


def check_period(p: str | None, default: str = "28d") -> str:
    p = p or default
    if p not in PERIODS:
        raise ContentError(f"period must be one of {', '.join(PERIODS)}")
    return p


async def overview(web: Any, period: str | None) -> dict[str, Any]:
    return await web.data("overview", {"period": check_period(period)})


async def explain_traffic_change(web: Any, page_or_query: str, period: str | None) -> dict[str, Any]:
    v = (page_or_query or "").strip()
    if not 2 <= len(v) <= 200:
        raise ContentError("give a page path (/blog/slug) or a search query (2–200 characters)")
    if v.startswith("/"):  # a page path (/blog/slug); anything else is a search query
        slug = check_slug(v)
        col = v.strip("/").split("/")[0] if "/" in v.strip("/") else "blog"
        return await web.data("traffic-change", {"page": f"/{col}/{slug}", "period": check_period(period)})
    return await web.data("traffic-change", {"query": v, "period": check_period(period)})


async def keyword_opportunities(web: Any, view: str | None, filters: dict[str, Any] | None, limit: int | None, cursor: str | None) -> dict[str, Any]:
    v = view or "striking"
    if v not in KEYWORD_VIEWS:
        raise ContentError(f"view must be one of {', '.join(KEYWORD_VIEWS)}")
    f = filters or {}
    allowed: dict[str, str] = {k: str(f[k])[:100] for k in ("q", "brand", "intent", "min_impressions") if k in f and f[k] is not None}
    lim = clamp_limit(limit, 25)
    off = int(decode_cursor(cursor).get("o", 0))
    r = await web.data("keywords", {"view": v, **allowed, "limit": lim, "offset": max(0, off)})
    rows = r.get("rows") or []
    out = {**{k: r.get(k) for k in ("view", "source", "period", "total", "notes")}, "rows": rows[:lim], "next_cursor": encode_cursor({"o": off + lim}) if (r.get("total") or 0) > off + lim else None}
    if "askedOnSite" in r:  # gaps, first page: Ask the Blog questions are visitor text
        out["askedOnSite"] = _asked_on_site(r["askedOnSite"])
    return out


def _asked_on_site(a: dict[str, Any] | None) -> dict[str, Any] | None:
    """The "Asked on site" clusters (gaps view): what readers typed into Ask the Blog, so each label and question is
    returned as untrusted_content, like article text."""
    if not a:
        return None
    clusters = [
        {
            **{k: c.get(k) for k in ("clusterId", "asked", "lastSeen", "status", "onCalendar")},
            "label": untrusted(str(c.get("label") or "")[:200]) if c.get("label") else None,
            "questions": [{"id": x.get("id"), "asked": x.get("asked"), "question": untrusted(str(x.get("question") or "")[:300])} for x in (c.get("questions") or [])[:10]],
        }
        for c in (a.get("clusters") or [])[:30]
    ]
    return {"source": a.get("source"), "clusters": clusters}


async def page_report(web: Any, slug: str) -> dict[str, Any]:
    s = check_slug(slug)
    col = slug.strip("/").split("/")[0] if "/" in slug.strip("/") else "blog"
    return await web.data("page-report", {"path": f"/{col}/{s}"})


async def audit_issues(web: Any, severity: str | None, issue_type: str | None, limit: int | None, cursor: str | None) -> dict[str, Any]:
    if severity and severity not in SEVERITIES:
        raise ContentError(f"severity must be one of {', '.join(SEVERITIES)}")
    if issue_type and not issue_type.replace("_", "").isalnum():
        raise ContentError("invalid issue type")
    lim = clamp_limit(limit, 25)
    off = int(decode_cursor(cursor).get("o", 0))
    r = await web.data("audit-issues", {"severity": severity, "check": issue_type, "limit": lim, "offset": max(0, off)})
    return {**r, "next_cursor": encode_cursor({"o": off + lim}) if (r.get("total") or 0) > off + lim else None}


async def llm_usage(web: Any, gateway: Any, period: str | None) -> dict[str, Any]:
    """The web app's usage rows for the period, and LiteLLM's view of the budgets (D-110): spend, budget and reset of
    the agent's keys and their team. No key is ever in it."""
    from ..llm_gateway import gateway_status

    p = period or "month"
    if p not in ("day", "week", "month"):
        raise ContentError("period must be day, week or month")
    r = await web.data("llm-usage", {"period": p})
    st = await gateway_status(gateway) if gateway is not None else None
    budgets = {k: st[k] for k in ("configured", "healthy", "keys", "team", "errors")} if st else None
    return {**r, "budgets": budgets, "budgets_note": "LiteLLM holds and enforces every LLM budget (https://jithendar.com/llm/ui)."}


# --- AI visibility, rankings, backlinks ----------------------------------------------------------------------------

_UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


async def ai_visibility(web: Any) -> dict[str, Any]:
    """Cited share per assistant, competing domains and the prompt grid. Prompt text comes from the admin or from
    Search Console queries (outside wording), so each prompt is returned as untrusted_content."""
    r = await web.data("ai-visibility", {})
    prompts = [{**p, "prompt": untrusted(str(p.get("prompt", ""))[:300])} for p in (r.get("prompts") or [])[:200]]
    return {**{k: r.get(k) for k in ("source", "host", "spentUsdThisMonth", "byProvider", "competitors")}, "prompts": prompts}


async def ai_prompt_answers(web: Any, prompt_id: str) -> dict[str, Any]:
    """Stored answers for one prompt. Answers and source titles are third-party text: untrusted_content."""
    pid = (prompt_id or "").strip().lower()
    if not _UUID.match(pid):
        raise ContentError("invalid prompt_id")
    r = await web.data("ai-prompt", {"id": pid})
    p = r.get("prompt") or {}
    answers = [
        {
            **{k: a.get(k) for k in ("provider", "model", "run_on", "cited", "mentioned", "cited_rank", "cost_usd", "error")},
            "answer": untrusted(str(a.get("answer") or "")[:4000]) if a.get("answer") else None,
            "sources": [{"url": x.get("url"), "domain": x.get("domain"), "title": untrusted(str(x.get("title") or "")[:300]) if x.get("title") else None} for x in (a.get("sources") or [])[:20]],
        }
        for a in (r.get("answers") or [])[:20]
    ]
    return {"prompt": {**{k: p.get(k) for k in ("id", "source", "active", "added_at")}, "text": untrusted(str(p.get("prompt", ""))[:300])}, "answers": answers}


async def backlinks(web: Any) -> dict[str, Any]:
    return await web.data("backlinks", {})


async def tracked_keywords(web: Any) -> dict[str, Any]:
    """Tracked keywords with, from DataForSEO, the latest live check's top results (all stored, up to 10). Result titles
    are third-party page text: untrusted_content."""
    r = await web.data("tracked-keywords", {})

    def row(x: dict[str, Any]) -> dict[str, Any]:
        g = x.get("google")
        if not isinstance(g, dict):
            return x
        top = [{**t, "title": untrusted(str(t["title"])[:300])} if t.get("title") else t for t in (g.get("top") or [])[:10]]
        return {**x, "google": {**g, "top": top}}

    return {"source": r.get("source"), "rows": [row(x) for x in (r.get("rows") or [])[:200]]}
