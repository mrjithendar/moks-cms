"""schedule_topic_flow (D-178): the best valid topics get editorial calendar dates. Replaces editorial_selection_flow.

    load    (POST /editorial/topics/schedule/candidates: every valid topic not on the calendar yet, with the validator's
             scores, the sources' signals, keyword metrics, its category and the owner's priority for it)
      → rank    deterministic Python (app/topic_ranking.py): six factors with fixed weights, normalisation against the
                batch, freshness decay, duplicate penalties, an explanation for every topic; no model
      → commit  (POST /editorial/topics/schedule/commit) every topic's score and explanation are stored; the best ones
                in allowed categories, at most five (the owner may set fewer), are claimed atomically and each gets the
                earliest publication slot the publishing settings allow and a calendar entry. A topic another run or a
                person is scheduling at the same moment is skipped, never scheduled twice; one with no slot stays valid.
                With Topic ranking → At most per run → All valid topics (D-189) every allowed valid topic is selected
                and committed five at a time (the web app's per-request cap), best first; the publishing settings
                (times, per day, per week, minimum gap) still decide which of them get a slot

Phase 06 (D-350): each topic is given an editorial strategy (breaking news, content refresh, product announcement,
technical tutorial, topic cluster completion, evergreen), the ranking's SEO opportunity includes the Phase 05
opportunity score, "spread categories" also spreads the run's selection, and every topic left waiting says why.

Unselected valid topics remain eligible for the next run. Nothing is written or published here: the calendar entry is
where the editorial pipeline takes over (drafting at its preparation time, D-148).
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from functools import partial
from typing import Annotated, Any, ClassVar

from crewai.flow import listen, persist, start
from pydantic import Field, PrivateAttr

from .. import metrics, topic_ranking
from ..narrate import count
from ..runs import INSTANCE_ONLY
from ..state import RunState, _In
from .base import SeoFlow

log = logging.getLogger("seo_agent.flows.schedule_topic")

FLOW_NAME = "schedule_topic_flow"
UUID = r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"


class ScheduleTopicInput(_In):
    # A person's Schedule (Topics): just these valid topics. Empty: every valid topic.
    candidate_ids: list[Annotated[str, Field(pattern=UUID)]] = Field(default_factory=list, max_length=20)
    actor: str | None = Field(default=None, max_length=200)
    slot: str | None = Field(default=None, max_length=80, pattern=r"^[0-9A-Za-z:_.+-]+$")


class ScheduleTopicState(RunState):
    candidate_ids: list[str] = Field(default_factory=list)
    actor: str | None = None
    slot: str | None = None
    scheduled: list[dict[str, Any]] = Field(default_factory=list)
    # The calendar entries this run made (the next flows, e.g. drafting, start from them).
    calendar_ids: list[str] = Field(default_factory=list)
    topic_ids: list[str] = Field(default_factory=list)
    result: dict[str, Any] = Field(default_factory=dict)


def _now(s: str | None) -> datetime:
    try:
        return datetime.fromisoformat(str(s).replace("Z", "+00:00")) if s else datetime.now(UTC)
    except ValueError:
        return datetime.now(UTC)


def _capacity_summary(raw: Any) -> dict[str, Any]:
    """KAN-166: the run summary's capacity: the effective cap, what set it, why, and the inputs it read."""
    d = raw if isinstance(raw, dict) else {}
    return {
        "effective_cap": d.get("cap"),
        "limited_by": d.get("limitedBy"),
        "reason": str(d.get("reason") or "")[:600],
        "inputs": d.get("inputs") if isinstance(d.get("inputs"), dict) else {},
    }


@persist(INSTANCE_ONLY)
class ScheduleTopicFlow(SeoFlow[ScheduleTopicState]):
    FLOW: ClassVar[str] = FLOW_NAME
    _data: dict[str, Any] = PrivateAttr(default_factory=dict)
    _ranked: list[topic_ranking.Ranked] = PrivateAttr(default_factory=list)
    _selected: list[topic_ranking.Ranked] = PrivateAttr(default_factory=list)
    _capacity: topic_ranking.Capacity | None = PrivateAttr(default=None)

    @start()
    async def load(self) -> None:
        s = self.state
        async with self.step("load") as rec:
            self._data = await self.retry(partial(self.deps.web.editorial_schedule_candidates, {"runId": s.id, "candidateIds": list(s.candidate_ids)}))
            topics = [t for t in self._data.get("topics") or [] if isinstance(t, dict) and t.get("id")]
            self._data["topics"] = topics
            rec.detail.update({"valid": len(topics), "max_per_run": self._data.get("maxPerRun")})
            # KAN-166 (D-387): the run's capacity and every input it read go in the run summary.
            self._capacity = topic_ranking.capacity_of(self._data.get("capacity"))
            if self._capacity is not None:
                s.result["capacity"] = _capacity_summary(self._data.get("capacity"))
                rec.detail["capacity"] = s.result["capacity"]
            if not topics:
                s.outcome = "nothing_valid"
                log.info("Nothing to schedule: no valid topic is waiting for a date", extra={"event": "schedule_nothing"})

    @listen(load)
    async def rank(self) -> None:
        s = self.state
        if s.outcome == "nothing_valid":
            return
        async with self.step("rank") as rec:
            d = self._data
            self._ranked = topic_ranking.rank(d["topics"], now=_now(d.get("now")), priorities=d.get("priorities") or {}, existing_titles=[str(x) for x in d.get("existingTitles") or []])
            spread = d.get("spreadCategories") is True
            self._selected = topic_ranking.select(self._ranked, d.get("maxPerRun"), spread=spread, capacity=self._capacity)
            # Phase 06: every topic left waiting says why, with its ranking (the web app stores the explanation).
            why = topic_ranking.waiting(self._ranked, self._selected, d.get("maxPerRun"), spread=spread, capacity=self._capacity)
            for x in self._ranked:
                if x.id in why:
                    x.explanation = f"{x.explanation} {why[x.id]}"
            strategies: dict[str, int] = {}
            for x in self._selected:
                strategies[x.strategy] = strategies.get(x.strategy, 0) + 1
            rec.detail["strategies"] = strategies
            rec.detail.update({"ranked": len(self._ranked), "selected": len(self._selected), "top": [{"title": r.title[:80], "score": round(r.score, 3)} for r in self._ranked[:5]]})
            for r in self._ranked[:10]:
                log.info("“%s”: %s", r.title[:120], r.explanation[:600], extra={"event": "schedule_rank"})
            if not self._selected and self._capacity is not None and self._capacity.cap == 0 and any(x.allowed for x in self._ranked):
                log.info("No topic is scheduled in this run: %s", self._capacity.reason[:600], extra={"event": "schedule_no_capacity"})
            elif not self._selected:
                log.info("No topic can be scheduled: %s", "every valid topic is in a category you do not allow" if self._ranked else "none ranked", extra={"event": "schedule_none_allowed"})

    @listen(rank)
    async def commit(self) -> None:
        s = self.state
        if s.outcome == "nothing_valid":
            return
        async with self.step("commit") as rec:
            # Five a request (the web app's cap per commit), best first; every topic's ranking goes with the first one.
            # Later requests carry the ranking of their own topics: the web app takes a calendar entry's score and
            # explanation from `ranked`, so without it topics six and on would be scheduled with score 0.
            ids = [r.id for r in self._selected]
            batches = [ids[i : i + topic_ranking.MAX_PER_RUN] for i in range(0, len(ids), topic_ranking.MAX_PER_RUN)] or [[]]
            r: dict[str, Any] = {}
            for n, batch in enumerate(batches):
                mine = set(batch)
                ranked = self._ranked[:500] if n == 0 else [x for x in self._ranked if x.id in mine]
                body = {"runId": s.id, "method": topic_ranking.METHOD, "ranked": [x.payload() for x in ranked], "selected": batch}
                got = await self.retry(partial(self.deps.web.editorial_schedule_commit, body))
                if got.get("capacity") is not None:
                    r["capacity"] = got.get("capacity")
                for key in ("scheduled", "noSlot", "skipped", "drafting"):
                    r[key] = [*(r.get(key) or []), *(got.get(key) or [])]
            titles = {x.id: x.title for x in self._ranked}
            s.scheduled = [dict(x) for x in r.get("scheduled") or []]
            s.calendar_ids = [str(x["calendarId"]) for x in s.scheduled if x.get("calendarId")]
            s.topic_ids = [str(x["candidateId"]) for x in s.scheduled if x.get("candidateId")]
            for x in s.scheduled:
                metrics.EDITORIAL_PLANNED.labels(planned_by="ranking", outcome="scheduled").inc()
                log.info("“%s” scheduled for %s %s (calendar entry %s)", titles.get(str(x.get("candidateId")), "")[:120], x.get("targetDate"), x.get("targetTime"), x.get("calendarId"), extra={"event": "schedule_scheduled"})
            for key, outcome in (("noSlot", "no_slot"), ("skipped", "skipped")):
                for x in r.get(key) or []:
                    metrics.EDITORIAL_PLANNED.labels(planned_by="ranking", outcome=outcome).inc()
                    log.info("“%s” not scheduled: %s", titles.get(str(x.get("candidateId")), "")[:120], str(x.get("reason") or "")[:300], extra={"event": f"schedule_{outcome}"})
            # D-179, D-197: the web app starts drafting each scheduled entry (research → draft → images).
            drafting = [dict(x) for x in r.get("drafting") or []]
            for x in drafting:
                if x.get("started"):
                    log.info("Drafting started for calendar entry %s: research first, then the draft and its images", x.get("calendarId"), extra={"event": "schedule_drafting"})
                else:
                    log.info("Calendar entry %s not drafted now: %s", x.get("calendarId"), str(x.get("error") or "it is written at its preparation time, or after Resume")[:300], extra={"event": "schedule_not_drafted"})
            summary = s.result.get("capacity")
            s.result = {"ranked": len(self._ranked), "selected": len(self._selected), "scheduled": len(s.scheduled), "no_slot": len(r.get("noSlot") or []), "skipped": len(r.get("skipped") or [])}
            # KAN-166: the commit's own capacity reading (under the schedule lock) is the last word; else the load's.
            final = r.get("capacity")
            if topic_ranking.capacity_of(final) is not None:
                s.result["capacity"] = _capacity_summary(final)
            elif summary is not None:
                s.result["capacity"] = summary
            if drafting:
                s.result["drafting"] = sum(1 for x in drafting if x.get("started"))
            s.outcome = "scheduled" if s.scheduled else "none_scheduled"
            rec.detail.update(s.result)
            log.info("%s of %s scheduled; the rest stay valid for the next run", count(len(s.scheduled), "topic"), count(len(self._ranked), "valid topic"), extra={"event": "schedule_done"})
