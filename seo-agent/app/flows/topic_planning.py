"""Planning selected topics and adding them to the editorial calendar (D-151), shared by editorial_selection_flow and
topic_validation_flow (D-162): the Editorial planning crew proposes each topic's plan, a topic it does not plan gets the
deterministic fallback plan, and the web app turns each plan into a calendar entry (POST /editorial/ranking/plan)."""

from __future__ import annotations

import logging
from functools import partial
from typing import Any

from .. import metrics
from ..crews.planning import PlanningCrew, fallback_plan
from ..webapp import WebAppError
from .base import SeoFlow

log = logging.getLogger("seo_agent.flows.topic_planning")


async def plan_topics(flow: SeoFlow[Any], topics: list[dict[str, Any]], categories: list[str]) -> tuple[dict[str, dict[str, Any]], dict[str, Any]]:
    """The planning crew's plans by topic id, and facts for the step. The crew failing never loses a topic: every topic
    it did not plan gets the fallback plan in add_to_calendar."""
    s, d = flow.state, flow.deps
    crew = d.planning_crew() if d.planning_crew else PlanningCrew(d.settings, d.llm, d.web, d.retriever)
    try:
        res = await crew.plan(topics, categories)
    except Exception as e:
        s.errors.append(f"planning crew: {type(e).__name__}: {str(e)[:300]}")
        log.warning("The planning crew failed: %s", e, extra={"event": "selection_crew_failed"})
        return {}, {"status": "failed"}
    s.add_cost(res.cost_usd, res.tokens)
    if res.status != "completed":
        s.errors.append(f"planning crew: {res.reason or res.status}"[:300])
    return res.plans, {"status": res.status, "planned": len(res.plans), "reason": res.reason}


async def add_to_calendar(flow: SeoFlow[Any], topics: list[dict[str, Any]], plans: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    """Each topic's plan (or its fallback plan) → a calendar entry. One topic failing on the web side does not stop the
    others. Returns one child record per topic (outcome scheduled, existing or failed)."""
    run_id = str(flow.state.id)
    children: list[dict[str, Any]] = []
    for t in topics:
        tid = str(t["id"])
        plan = plans.get(tid)
        chosen: dict[str, Any] = plan or fallback_plan(t)
        body: dict[str, Any] = {"runId": run_id, "candidateId": tid, "plan": chosen, "fallback": plan is None}
        try:
            r = await flow.retry(partial(flow.deps.web.editorial_ranking_plan, body))
            target = f"{r.get('targetDate') or ''} {r.get('targetTime') or ''}".strip() or None
            children.append({"candidate_id": tid, "title": chosen["title"], "calendar_id": r.get("calendarId"), "target": target, "drafting": bool(r.get("drafting")), "fallback": plan is None, "outcome": "existing" if r.get("existing") else "scheduled"})
        except WebAppError as e:
            flow.state.errors.append(f"topic {tid}: {e.message}"[:300])
            children.append({"candidate_id": tid, "title": chosen["title"], "fallback": plan is None, "outcome": "failed", "error": e.message[:300]})
    for c in children:
        metrics.EDITORIAL_PLANNED.labels(planned_by="fallback" if c.get("fallback") else "crew", outcome=str(c.get("outcome"))).inc()
    return children


def on_calendar(children: list[dict[str, Any]]) -> int:
    return sum(1 for c in children if c.get("outcome") in ("scheduled", "existing"))
