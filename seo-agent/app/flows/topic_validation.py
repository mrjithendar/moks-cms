"""topic_validation_flow (D-162): research each selected topic before it is planned; only valid ones reach the calendar.

    load     (POST /editorial/validation/topics: the topics, scored, with what the planner needs and the owner's
              research minimums; topics no longer open are skipped)
      → context  for each topic, from moks-rag: passages of the site's published articles on it, the published articles
                 that may already cover its keyword (the cannibalization check, D-104), and passages of the author's
                 repositories when the repo index is configured (RAG_REPOS_COLLECTION)
      → review   the Topic validation crew, one topic at a time: premise, substance, verdict, facts and caveats
      → report   code rules turn each review into an outcome (valid, update_existing, rejected, held) and the web app
                 stores it (POST /editorial/validation/result): update_existing becomes a Content audit recommendation
                 on the article, rejected is rejected with the reason, held stays selected for the next run
      → plan     with plan on (a selection run handed the topics over): the valid ones are planned by the Editorial
                 planning crew and added to the calendar, as editorial_selection_flow does

A review that does not finish never lets a topic through: it is held. Nothing is published here.
"""

from __future__ import annotations

import hashlib
import logging
from functools import partial
from typing import Annotated, Any, ClassVar
from urllib.parse import urlsplit

from crewai.flow import listen, persist, start
from pydantic import Field, PrivateAttr

from .. import metrics, site_context
from ..crews.research_gate import independent_sources, minimum
from ..crews.topic_validation import ReviewResult, TopicValidationCrew
from ..llm import BudgetExceeded
from ..narrate import count
from ..runs import INSTANCE_ONLY
from ..state import RunState, _In
from .base import SeoFlow
from .topic_planning import add_to_calendar, on_calendar, plan_topics

log = logging.getLogger("seo_agent.flows.topic_validation")

UUID = r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"
VERDICTS = ("valid", "update_existing", "reject")
SITE_ARTICLES = 5  # passages of the site's articles given to the reviewer per topic (it can search and read more)
REPO_PASSAGES = 6
EXCERPT = 600


class TopicValidationInput(_In):
    candidate_ids: list[Annotated[str, Field(pattern=UUID)]] = Field(min_length=1, max_length=20)
    # True: plan and add the valid topics (a selection run handed them over); False: check only (Topics → Check).
    plan: bool = True
    actor: str | None = Field(default=None, max_length=200)


class TopicValidationState(RunState):
    candidate_ids: list[str] = Field(default_factory=list)
    plan: bool = True
    actor: str | None = None
    topics: list[dict[str, Any]] = Field(default_factory=list)  # one per checked topic: id, title, outcome, reason, status
    children: list[dict[str, Any]] = Field(default_factory=list)  # calendar entries made for the valid ones
    result: dict[str, Any] = Field(default_factory=dict)


def lock_target(i: dict[str, Any]) -> str:
    """One run per set of topics at a time (a Check of one topic and a selection's hand-over may run side by side)."""
    return "topics:" + hashlib.sha256(",".join(sorted(str(x) for x in i.get("candidate_ids") or [])).encode()).hexdigest()[:24]


def _clean(xs: list[str], n: int = 8, size: int = 400) -> list[str]:
    return [" ".join(str(x).split())[:size] for x in xs if str(x).strip()][:n]


def _path(raw: str) -> str:
    """A site path from what the reviewer wrote ("/blog/slug", or a full URL of the site)."""
    p = urlsplit(raw.strip()).path if raw.strip().startswith("http") else raw.strip()
    p = "/" + p.strip("/") if p.strip("/") else ""
    return p if p.count("/") == 2 else ""


def decide(topic: dict[str, Any], res: ReviewResult | None, rules: dict[str, Any], overlaps: list[dict[str, Any]]) -> dict[str, Any]:
    """One topic's outcome from its review (pure). Never lets a topic through without a finished review."""
    if res is None or res.review is None:
        why = (res.reason if res else None) or "the review did not finish"
        return {"outcome": "held", "reason": f"Held: the Topic validation crew gave no review ({why}). It is checked again at the next selection run.", "checks": [{"key": "review", "result": "fail", "detail": why[:600]}]}
    rv = res.review
    verdict, premise, substance = rv.verdict.strip().lower(), rv.premise.strip().lower(), rv.substance.strip().lower()
    facts, caveats = _clean(rv.facts_for_writer), _clean(rv.caveats)
    note = " ".join(rv.premise_note.split())[:600]
    base: dict[str, Any] = {
        "premise": premise if premise in ("true", "false", "unclear") else "unclear",
        "substance": "section" if substance == "section" else "article",
        "facts": facts,
        "caveats": caveats,
        "sources": res.fetched[:20],
    }
    checks = [
        {"key": "premise", "result": {"true": "pass", "false": "fail"}.get(premise, "warning"), "detail": note or f"premise {premise or 'not given'}"},
        {"key": "substance", "result": "pass" if base["substance"] == "article" else "fail", "detail": "needs a full article" if base["substance"] == "article" else "a section of an existing article answers it"},
    ]
    said = " ".join(rv.reason.split())[:1000]
    if verdict not in VERDICTS:
        return {**base, "outcome": "held", "reason": f"Held: the review's verdict “{verdict[:40]}” is not valid, update_existing or reject. It is checked again at the next selection run.", "checks": checks}
    if premise == "false" or verdict == "reject":
        return {**base, "outcome": "rejected", "reason": f"Rejected after research: {said or note or 'the reviewer found nothing worth writing'}", "checks": checks}
    if verdict == "update_existing" or base["substance"] == "section":
        path = _path(rv.existing_path) or next((str(o.get("path")) for o in overlaps if o.get("flagged") and o.get("path")), "")
        if not path:
            return {**base, "outcome": "held", "reason": "Held: the review says an existing article should answer it but names none. A person decides (Topics).", "checks": checks}
        return {**base, "outcome": "update_existing", "reason": f"Not planned: {said or f'{path} should answer it instead'} (Content audit)", "targetPath": path, "sectionHeading": " ".join(rv.section_heading.split())[:200], "checks": checks}
    brief = {"collection": "news" if topic.get("timeSensitive") else "blog", "researchRules": rules, "sources": [s for s in topic.get("sources") or [] if isinstance(s, dict)]}
    need = minimum(brief)
    got = independent_sources(res.fetched, brief)
    checks.append({"key": "sources", "result": "pass" if len(got) >= need else "fail", "detail": f"{count(len(got), 'independent source')} read ({', '.join(got[:6]) or 'none'}); minimum {need}"})
    if len(got) < need:
        return {**base, "outcome": "rejected", "reason": f"Rejected after research: not enough independent sources ({len(got)} read, your minimum is {need}).", "checks": checks}
    if base["premise"] == "unclear":
        base["caveats"] = _clean([f"The premise could not be checked: {note}" if note else "The premise could not be checked.", *caveats])
    return {**base, "outcome": "valid", "reason": f"Validated after research: {said}" if said else "Validated after research.", "checks": checks}


@persist(INSTANCE_ONLY)
class TopicValidationFlow(SeoFlow[TopicValidationState]):
    FLOW: ClassVar[str] = "topic_validation_flow"
    _topics: list[dict[str, Any]] = PrivateAttr(default_factory=list)
    _categories: list[str] = PrivateAttr(default_factory=list)
    _rules: dict[str, Any] = PrivateAttr(default_factory=dict)
    _context: dict[str, dict[str, Any]] = PrivateAttr(default_factory=dict)
    _reviews: dict[str, ReviewResult | None] = PrivateAttr(default_factory=dict)

    @start()
    async def load(self) -> None:
        s = self.state
        async with self.step("load") as rec:
            r = await self.retry(partial(self.deps.web.editorial_validation_topics, {"runId": s.id, "candidateIds": list(s.candidate_ids)}))
            self._topics = [t for t in r.get("topics") or [] if isinstance(t, dict) and t.get("id")]
            self._categories = [str(c) for c in r.get("categories") or []]
            self._rules = dict(r.get("researchRules") or {})
            skipped = r.get("skipped") or []
            rec.detail.update({"topics": len(self._topics), "skipped": len(skipped)})
            if not self._topics:
                s.outcome = "nothing_to_check"
                log.info("Nothing to check: %s", "the topics are no longer open (already decided)" if skipped else "no topic was found", extra={"event": "validation_nothing"})
                return
            log.info(
                "Checking %s before %s: %s",
                count(len(self._topics), "topic"),
                "planning" if s.plan else "anything is planned (check only)",
                "; ".join(f"“{str(t.get('title') or '')[:120]}”" for t in self._topics),
                extra={"event": "validation_load", "topics": len(self._topics)},
            )

    @listen(load)
    async def context(self) -> None:
        s = self.state
        if s.outcome == "nothing_to_check":
            return
        async with self.step("context") as rec:
            rag, st = self.deps.extra.get("rag"), self.deps.settings
            if rag is None:
                rec.detail["rag"] = "not_configured"
                log.info("No site context: the shared knowledge base (moks-rag) is not configured; the reviewer uses the topic and its tools alone", extra={"event": "validation_context_skipped"})
                return
            repos = bool(getattr(rag, "repos_collection", ""))
            for t in self._topics:
                tid, title = str(t["id"]), str(t.get("title") or "")
                kw = next((str(q) for q in [*(m.get("query") for m in t.get("keywordMetrics") or [] if isinstance(m, dict)), *(t.get("keywords") or [])] if q), title)
                ctx: dict[str, Any] = {"keyword": kw}
                try:
                    report = await site_context.cannibalization(rag, keyword=kw, topic=title, site_url=st.site_url, embed=self.deps.extra.get("ml_embed"), min_similarity=st.rag_cannibalization_min_similarity)
                    ctx["overlaps"] = [{"path": m.path, "title": m.title, "flagged": m.flagged, "reasons": m.reasons, "similarity": m.similarity} for m in report.matches]
                    chunks = await rag.query_cms(f"{title}; {kw}", top_k=SITE_ARTICLES * site_context.FETCH_FACTOR)
                    ctx["site_articles"] = [a.brief() for a in site_context.site_articles(chunks, st.site_url, limit=SITE_ARTICLES)]
                    if repos:
                        ctx["repo_facts"] = [
                            {"repo": str(c.metadata.get("repo") or ""), "path": str(c.metadata.get("path") or c.doc_id), "url": str(c.metadata.get("url") or ""), "excerpt": " ".join(c.text.split())[:EXCERPT]}
                            for c in await rag.query_repos(f"{title}; {kw}", top_k=REPO_PASSAGES)
                        ]
                except Exception as e:  # moks-rag down or refused: the reviewer works without it
                    ctx["note"] = f"site context unavailable ({type(e).__name__}: {str(e)[:200]})"
                    log.warning("“%s”: no site context (%s)", title[:120], ctx["note"], extra={"event": "validation_context_failed"})
                self._context[tid] = ctx
                flagged = [o for o in ctx.get("overlaps") or [] if o.get("flagged")]
                log.info(
                    "“%s”: %s, %s may already cover “%s”%s",
                    title[:120],
                    count(len(ctx.get("site_articles") or []), "related site article"),
                    count(len(flagged), "published article"),
                    kw[:120],
                    f", {count(len(ctx.get('repo_facts') or []), 'repository passage')}" if repos else " (repository index not configured)",
                    extra={"event": "validation_context", "flagged": len(flagged)},
                )
            rec.detail.update({"rag": "ok", "repos": repos, "topics": len(self._context)})

    @listen(context)
    async def review(self) -> None:
        s = self.state
        if s.outcome == "nothing_to_check":
            return
        async with self.step("review") as rec:
            d = self.deps
            crew = d.topic_validation_crew() if d.topic_validation_crew else TopicValidationCrew(d.settings, d.llm, d.web, d.retriever)
            for t in self._topics:
                tid = str(t["id"])
                payload = {k: t.get(k) for k in ("id", "title", "summary", "keywords", "queries", "category", "timeSensitive", "intent", "sources", "signals", "siteMatch", "keywordMetrics")}
                try:
                    res: ReviewResult = await crew.review(payload, self._context.get(tid) or {})
                    s.add_cost(res.cost_usd, res.tokens)
                except BudgetExceeded as e:  # the rest are held: checked again next run, never let through
                    self.add_budget_cost(e)
                    s.errors.append(f"budget: {getattr(e, 'detail', str(e))}"[:300])
                    log.warning("The LLM budget stopped the review: the remaining topics are held", extra={"event": "validation_budget"})
                    break
                except Exception as e:
                    res = ReviewResult(None, "failed", f"{type(e).__name__}: {str(e)[:200]}", 0, 0.0)
                    s.errors.append(f"review of {tid}: {res.reason}"[:300])
                self._reviews[tid] = res
                rv = res.review
                log.info(
                    "“%s” reviewed: %s",
                    str(t.get("title") or "")[:120],
                    f"verdict {rv.verdict or '?'}, premise {rv.premise or '?'}, {rv.substance or '?'}, {count(len(res.fetched), 'documentation page')} read" if rv else f"no review ({res.reason or res.status})",
                    extra={"event": "validation_review", "status": res.status},
                )
            rec.detail.update({"reviewed": sum(1 for r in self._reviews.values() if r and r.review)})

    @listen(review)
    async def report(self) -> None:
        s = self.state
        if s.outcome == "nothing_to_check":
            return
        async with self.step("report") as rec:
            for t in self._topics:
                tid = str(t["id"])
                out = decide(t, self._reviews.get(tid), self._rules, (self._context.get(tid) or {}).get("overlaps") or [])
                body = {"runId": s.id, "candidateId": tid, **out}
                try:
                    r = await self.retry(partial(self.deps.web.editorial_validation_result, body))
                    status, rec_id = str(r.get("status") or ""), r.get("recommendationId")
                    reason = str(r.get("reason") or out["reason"])
                    outcome = str(r.get("outcome") or out["outcome"])
                except Exception as e:
                    status, rec_id, outcome = "error", None, out["outcome"]
                    reason = f"not stored: {type(e).__name__}: {str(e)[:200]}"
                    s.errors.append(f"result of {tid}: {reason}"[:300])
                metrics.EDITORIAL_TOPIC_RESEARCH.labels(outcome=outcome if outcome in ("valid", "update_existing", "rejected", "held") else "other").inc()
                s.topics.append({"id": tid, "title": str(t.get("title") or "")[:200], "outcome": outcome, "status": status, "reason": reason[:600], "recommendation_id": rec_id})
                log.log(logging.WARNING if status == "error" else logging.INFO, "“%s”: %s", str(t.get("title") or "")[:120], reason[:600], extra={"event": "validation_outcome", "outcome": outcome})
            counts = {k: sum(1 for x in s.topics if x["outcome"] == k) for k in ("valid", "update_existing", "rejected", "held")}
            s.result = {"checked": len(s.topics), **counts}
            rec.detail.update(s.result)

    @listen(report)
    async def plan(self) -> None:
        s = self.state
        if s.outcome == "nothing_to_check":
            return
        valid_ids = {x["id"] for x in s.topics if x["outcome"] == "valid" and x["status"] == "selected"}
        if not s.plan:
            s.outcome = "checked"
            return
        if not valid_ids:
            s.outcome = "none_valid"
            log.info("No topic was valid: nothing is planned", extra={"event": "validation_none_valid"})
            return
        async with self.step("plan") as rec:
            topics = [t for t in self._topics if str(t["id"]) in valid_ids]
            plans, facts = await plan_topics(self, topics, self._categories)
            s.children = await add_to_calendar(self, topics, plans)
            s.outcome = "planned" if on_calendar(s.children) else "failed"
            s.result.update({"planned_by_crew": len(plans), "on_calendar": on_calendar(s.children)})
            rec.detail.update({**facts, "on_calendar": on_calendar(s.children)})
            log.info("%s planned and added to the editorial calendar", count(on_calendar(s.children), "valid topic"), extra={"event": "validation_planned"})
