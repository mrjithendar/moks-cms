"""validate_calendar_topic_flow (D-178): the Editorial Strategist validates new topics. Replaces topic_validation_flow.

    claim    (POST /editorial/topics/validation/claim: up to CLAIM_LIMIT topics, atomically, FOR UPDATE SKIP LOCKED):
             new topics first, then the recoverable ones (failed after a back-off, held after a day, a claim whose run
             died after its lease), each at most three times; with candidate_ids (a person's Validate) just those
      → context  for each topic, from moks-rag: the site's published articles on it and the ones that may already cover
                 its keyword (the cannibalization check); the web app adds what Search Console shows about the site's
                 own pages for its queries. These are the existing-content-overlap evidence
      → review   the Editorial Strategist (Phase 3 agent editorial_intelligence.strategist, model alias cms-primary,
                 skills content-research and seo-content-optimization through the skill registry), PER_CALL topics a call:
                 relevance, freshness, search intent, SEO opportunity, originality, plausibility, overlap
      → store    code rules turn each decision into an outcome (valid, invalid, held, failed: decide()) and the web app
                 stores it with the improved title, description, angle, audience, keywords, score, explanation, evidence
                 and model metadata (POST /editorial/topics/validation/result); the original title and description stay
      → next     the workflow engine starts schedule_topic_flow when valid topics are waiting (an event trigger,
                 app/workflows/catalogue.py; not after a person's single Validate)

KAN-239: find_content_topics_flow now validates the topics it finds in its own run, with the same phases
(app/flows/topic_validation.py). This flow is what a person's Validate / Revalidate starts, and what drains topics a
finder run left waiting (a budget stop, more than its rounds take, a run that died). Nothing is scheduled or written here. A topic is never let through without a decision: a crash or timeout is `failed`
and retried later; a decision the strategist could not make is `held`. Search metrics and sources are never invented:
the strategist judges, the measurements come from the sources, and only URLs it was given or fetched survive as evidence.
"""

from __future__ import annotations

import hashlib
import logging
from typing import Annotated, Any, ClassVar

from crewai.flow import listen, persist, start
from pydantic import Field, PrivateAttr

from ..runs import INSTANCE_ONLY
from ..state import RunState, _In
from . import topic_validation as tv
from .base import SeoFlow

# The shared validation phases and rules (app/flows/topic_validation.py), named here too: older imports keep working.
from .topic_validation import (  # noqa: F401
    AGENT,
    ASSESSMENT_KEYS,
    CLAIM_LIMIT,
    PER_CALL,
    SCORE_KEYS,
    SEARCH_INTENTS,
    SITE_ARTICLES,
    SKILL_TAGS,
    VERDICTS,
    Strategist,
    StrategistRun,
    candidate_of,
    decide,
    default_strategist,
    model_of,
    rag_overlaps,
)

log = logging.getLogger("seo_agent.flows.validate_calendar_topic")

FLOW_NAME = "validate_calendar_topic_flow"
UUID = r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"


class ValidateCalendarTopicInput(_In):
    # A person's Validate (Topics): just these topics, whatever their verdict so far. Empty: the queue.
    candidate_ids: list[Annotated[str, Field(pattern=UUID)]] = Field(default_factory=list, max_length=20)
    actor: str | None = Field(default=None, max_length=200)


class ValidateCalendarTopicState(RunState):
    candidate_ids: list[str] = Field(default_factory=list)
    actor: str | None = None
    topics: list[dict[str, Any]] = Field(default_factory=list)  # one per decided topic: id, title, outcome, stored, reason
    result: dict[str, Any] = Field(default_factory=dict)


def lock_target(i: dict[str, Any]) -> str:
    """The queue: one run at a time. A person's Validate of some topics may run beside it (claims keep them apart)."""
    ids = sorted(str(x) for x in i.get("candidate_ids") or [])
    return "topics:" + hashlib.sha256(",".join(ids).encode()).hexdigest()[:24] if ids else "site"



@persist(INSTANCE_ONLY)
class ValidateCalendarTopicFlow(SeoFlow[ValidateCalendarTopicState]):
    FLOW: ClassVar[str] = FLOW_NAME
    _claimed: tv.Claimed = PrivateAttr(default_factory=lambda: tv.Claimed([], {}))
    _context: dict[str, dict[str, Any]] = PrivateAttr(default_factory=dict)
    _results: list[dict[str, Any]] = PrivateAttr(default_factory=list)

    @start()
    async def claim(self) -> None:
        s = self.state
        async with self.step("claim") as rec:
            self._claimed = await tv.claim(self, s.id, list(s.candidate_ids), CLAIM_LIMIT)
            rec.detail.update({"claimed": len(self._claimed.topics), "exhausted": int(self._claimed.raw.get("exhausted") or 0)})
            if not self._claimed.topics:
                s.outcome = "nothing_to_validate"
                log.info("Nothing to validate: no new topic, and none waiting to be tried again", extra={"event": "validation_nothing"})

    @listen(claim)
    async def context(self) -> None:
        s = self.state
        if s.outcome == "nothing_to_validate":
            return
        async with self.step("context") as rec:
            self._context, detail = await tv.gather_context(self, self._claimed.topics)
            rec.detail.update(detail)

    @listen(context)
    async def review(self) -> None:
        s = self.state
        if s.outcome == "nothing_to_validate":
            return
        async with self.step("review") as rec:
            self._results, _ = await tv.review(self, self._claimed, self._context)
            rec.detail.update({"decided": sum(1 for r in self._results if r["outcome"] != "failed"), "failed": sum(1 for r in self._results if r["outcome"] == "failed")})

    @listen(review)
    async def store(self) -> None:
        s = self.state
        if s.outcome == "nothing_to_validate":
            return
        async with self.step("store") as rec:
            stored = await tv.store(self, s.id, self._claimed, self._results)
            s.topics.extend(stored.topics)
            counts = stored.counts
            s.result = {"validated": len(s.topics), **counts, "valid_waiting": stored.valid_waiting}
            s.outcome = "validated" if any(counts.values()) else "nothing_stored"
            # Scheduling starts when valid topics wait for a date: the workflow engine's event trigger
            # (app/workflows/catalogue.py); a person's single Validate never schedules by itself.
            rec.detail.update(s.result)
            log.info("Validation: %d valid, %d invalid, %d held, %d failed", counts["valid"], counts["invalid"], counts["held"], counts["failed"], extra={"event": "validation_done", **counts})
