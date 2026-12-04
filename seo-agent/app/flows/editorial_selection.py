"""editorial_selection_flow (D-151): ranked topics → planned editorial calendar entries.

    score  (POST /editorial/ranking/score: the web app scores every open topic with the owner's weights or the
            evaluated topic model and selects by the owner's rules, or takes the topics a person picked)
      → plan   the Editorial planning crew proposes each selected topic's title, keywords, intent, outline, gap and
               SEO opportunity from the topic's own evidence; a topic the crew does not plan gets the deterministic
               fallback plan (its own words, marked as such)
      → calendar (POST /editorial/ranking/plan per topic: calendar entry with a proposed publication time; its writing
               starts as the preparation lead says)

What happens to an entry after its draft is written is the owner's publishing policy (D-148). Nothing is published here.
"""

from __future__ import annotations

import logging
from functools import partial
from typing import Any, ClassVar

from crewai.flow import listen, persist, start
from pydantic import Field, PrivateAttr

from .. import metrics
from ..crews.planning import PlanningCrew, fallback_plan
from ..runs import INSTANCE_ONLY
from ..state import RunState, _In
from ..webapp import WebAppError
from .base import SeoFlow

log = logging.getLogger("seo_agent.flows.editorial_selection")

UUID = r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"


class EditorialSelectionInput(_In):
    candidate_ids: list[str] = Field(default_factory=list, max_length=50)
    actor: str | None = Field(default=None, max_length=200)
    slot: str | None = Field(default=None, max_length=80, pattern=r"^[0-9A-Za-z:_.+-]+$")


class EditorialSelectionState(RunState):
    candidate_ids: list[str] = Field(default_factory=list)
    actor: str | None = None
    slot: str | None = None
    children: list[dict[str, Any]] = Field(default_factory=list)
    result: dict[str, Any] = Field(default_factory=dict)


@persist(INSTANCE_ONLY)
class EditorialSelectionFlow(SeoFlow[EditorialSelectionState]):
    FLOW: ClassVar[str] = "editorial_selection_flow"
    _selected: list[dict[str, Any]] = PrivateAttr(default_factory=list)
    _categories: list[str] = PrivateAttr(default_factory=list)
    _plans: dict[str, dict[str, Any]] = PrivateAttr(default_factory=dict)

    @start()
    async def score(self) -> None:
        s = self.state
        async with self.step("score") as rec:
            r = await self.retry(partial(self.deps.web.editorial_ranking_score, {"runId": s.id, "candidateIds": list(s.candidate_ids), "actor": s.actor}))
            self._selected = [t for t in r.get("selected") or [] if isinstance(t, dict) and t.get("id")]
            self._categories = [str(c) for c in r.get("categories") or []]
            rec.detail.update({"ranked": r.get("ranked"), "selected": len(self._selected), "weights_set": r.get("weightsSet")})
            # Topic validation (D-161, web app): what the gate did with the topics the rules would have selected.
            v = r.get("validation")
            if isinstance(v, dict):
                counts = {k: int(v.get(k) or 0) for k in ("valid", "update_existing", "technical", "rejected")}
                rec.detail.update({"validation": counts})
                log.info(
                    "Topic validation: %d valid, %d sent to Content audit (an article already ranks for it), %d to Technical SEO (articles compete), %d rejected",
                    counts["valid"], counts["update_existing"], counts["technical"], counts["rejected"],
                    extra={"event": "selection_validation", **counts},
                )
                for t in v.get("topics") or []:
                    if isinstance(t, dict) and t.get("outcome") != "valid":
                        log.info("“%s”: %s", str(t.get("title") or "")[:200], str(t.get("reason") or "")[:500], extra={"event": "selection_validation_topic", "outcome": str(t.get("outcome") or "")})
            if not self._selected:
                s.outcome = "nothing_selected"
                why = "no topic reached your minimum score" if r.get("weightsSet") else "no weights are set, so topics are only ranked"
                if isinstance(v, dict) and any(int(v.get(k) or 0) for k in ("update_existing", "technical", "rejected")):
                    why = "topic validation sent every topic that passed your rules elsewhere or rejected it"
                log.info("No topic selected (%s)", why, extra={"event": "selection_none"})

    @listen(score)
    async def plan(self) -> None:
        s = self.state
        if s.outcome == "nothing_selected":
            return
        async with self.step("plan") as rec:
            crew = self.deps.planning_crew() if self.deps.planning_crew else PlanningCrew(self.deps.settings, self.deps.llm, self.deps.web, self.deps.retriever)
            try:
                res = await crew.plan(self._selected, self._categories)
                self._plans = res.plans
                s.add_cost(res.cost_usd, res.tokens)
                rec.detail.update({"status": res.status, "planned": len(res.plans), "reason": res.reason})
                if res.status != "completed":
                    s.errors.append(f"planning crew: {res.reason or res.status}"[:300])
            except Exception as e:  # the crew failing never loses the selection: every topic gets the fallback plan
                s.errors.append(f"planning crew: {type(e).__name__}: {str(e)[:300]}")
                log.warning("The planning crew failed: %s", e, extra={"event": "selection_crew_failed"})

    @listen(plan)
    async def calendar(self) -> None:
        s = self.state
        async with self.step("calendar") as rec:
            if s.outcome != "nothing_selected":
                for t in self._selected:
                    tid = str(t["id"])
                    plan = self._plans.get(tid)
                    body = {"runId": s.id, "candidateId": tid, "plan": plan or fallback_plan(t), "fallback": plan is None}
                    try:
                        r = await self.retry(partial(self.deps.web.editorial_ranking_plan, body))
                        s.children.append({"candidate_id": tid, "title": body["plan"]["title"], "calendar_id": r.get("calendarId"), "target": f"{r.get('targetDate') or ''} {r.get('targetTime') or ''}".strip() or None, "drafting": bool(r.get("drafting")), "fallback": plan is None, "outcome": "existing" if r.get("existing") else "scheduled"})
                    except WebAppError as e:
                        s.errors.append(f"topic {tid}: {e.message}"[:300])
                        s.children.append({"candidate_id": tid, "title": body["plan"]["title"], "fallback": plan is None, "outcome": "failed", "error": e.message[:300]})
                for c in s.children:
                    metrics.EDITORIAL_PLANNED.labels(planned_by="fallback" if c.get("fallback") else "crew", outcome=str(c.get("outcome"))).inc()
                done = sum(1 for c in s.children if c.get("outcome") in ("scheduled", "existing"))
                s.outcome = "planned" if done else "failed"
            s.result = {"selected": len(self._selected), "planned_by_crew": len(self._plans), "on_calendar": sum(1 for c in s.children if c.get("outcome") in ("scheduled", "existing"))}
            rec.detail.update(s.result)
