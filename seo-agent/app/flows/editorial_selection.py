"""editorial_selection_flow (D-151): ranked topics → planned editorial calendar entries.

    score  (POST /editorial/ranking/score: the web app scores every open topic with the owner's weights or the
            evaluated topic model and selects by the owner's rules, or takes the topics a person picked; with topic
            validation on, its cheap checks run there first, D-161)
      → research (D-162) with "Research each topic before it is planned" on: the selected topics are handed to
               topic_validation_flow, which researches each one and plans and adds only the valid ones; this run
               ends here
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

from ..runs import INSTANCE_ONLY
from ..state import RunState, _In
from .base import SeoFlow
from .topic_planning import add_to_calendar, on_calendar, plan_topics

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
    _research: bool = PrivateAttr(default=False)

    @start()
    async def score(self) -> None:
        s = self.state
        async with self.step("score") as rec:
            r = await self.retry(partial(self.deps.web.editorial_ranking_score, {"runId": s.id, "candidateIds": list(s.candidate_ids), "actor": s.actor}))
            self._selected = [t for t in r.get("selected") or [] if isinstance(t, dict) and t.get("id")]
            self._categories = [str(c) for c in r.get("categories") or []]
            self._research = bool(r.get("research"))
            rec.detail.update({"ranked": r.get("ranked"), "selected": len(self._selected), "weights_set": r.get("weightsSet")})
            # Topic validation (D-161, web app): what the gate did with the topics the rules would have selected.
            v = r.get("validation")
            if isinstance(v, dict):
                counts = {k: int(v.get(k) or 0) for k in ("valid", "update_existing", "technical", "rejected")}
                rec.detail.update({"validation": counts})
                log.info(
                    "Topic validation: %d valid, %d sent to Content audit (an article already ranks for it), %d to Technical SEO (articles compete), %d rejected",
                    counts["valid"],
                    counts["update_existing"],
                    counts["technical"],
                    counts["rejected"],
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
    async def research(self) -> None:
        """D-162: with research on, topic_validation_flow checks, plans and adds the selected topics; this run stops."""
        s = self.state
        if s.outcome == "nothing_selected" or not self._research:
            return
        async with self.step("research") as rec:
            ids = [str(t["id"]) for t in self._selected]
            try:
                child = await self.deps.runner.kickoff("topic_validation_flow", {"candidate_ids": ids, "plan": True, "actor": s.actor}, triggered_by="flow", actor="editorial_selection_flow")
            except Exception as e:  # e.g. the flow is switched off: nothing is planned unchecked
                s.outcome = "research_not_started"
                s.errors.append(f"topic validation not started: {type(e).__name__}: {str(e)[:200]}")
                rec.detail.update({"topics": len(ids), "error": s.errors[-1]})
                log.warning("Topic validation did not start (%s): the %d selected topics stay selected, unplanned, for the next run", str(e)[:200], len(ids), extra={"event": "selection_research_not_started"})
                return
            s.outcome = "sent_to_validation"
            s.result = {"selected": len(ids), "validation_run": child.get("run_id")}
            rec.detail.update({"topics": len(ids), "validation_run": child.get("run_id")})
            log.info("%d selected topics sent to topic validation (run %s): it researches each one and plans only the valid ones", len(ids), child.get("run_id"), extra={"event": "selection_research"})

    @listen(research)
    async def plan(self) -> None:
        s = self.state
        if s.outcome in ("nothing_selected", "sent_to_validation", "research_not_started"):
            return
        async with self.step("plan") as rec:
            self._plans, facts = await plan_topics(self, self._selected, self._categories)
            rec.detail.update(facts)

    @listen(plan)
    async def calendar(self) -> None:
        s = self.state
        if s.outcome in ("sent_to_validation", "research_not_started"):
            return
        async with self.step("calendar") as rec:
            if s.outcome != "nothing_selected":
                s.children = await add_to_calendar(self, self._selected, self._plans)
                s.outcome = "planned" if on_calendar(s.children) else "failed"
            s.result = {"selected": len(self._selected), "planned_by_crew": len(self._plans), "on_calendar": on_calendar(s.children)}
            rec.detail.update(s.result)
