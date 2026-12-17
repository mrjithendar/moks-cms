"""Topic validation (D-178, KAN-239): the Editorial Strategist's check of new topics, shared by the two flows that run it.

    claim    (POST /editorial/topics/validation/claim: up to CLAIM_LIMIT topics, atomically, FOR UPDATE SKIP LOCKED):
             new topics first, then the recoverable ones (failed after a back-off, held after a day, a claim whose run
             died after its lease), each at most three times; with candidate_ids (a person's Validate) just those
      → context  for each topic, from moks-rag: the site's published articles on it and the ones that may already cover
                 its keyword (the cannibalization check); the web app adds what Search Console shows about the site's
                 own pages for its queries. These are the existing-content-overlap evidence
      → review   the Editorial Strategist (Phase 3 agent editorial_intelligence.strategist, model alias cms-primary,
                 skills content-research and seo-content-optimization through the skill registry), PER_CALL topics a call
      → store    code rules turn each decision into an outcome (valid, invalid, held, failed: decide()) and the web app
                 stores it (POST /editorial/topics/validation/result); the original title and description stay

KAN-239: find_content_topics_flow validates the topics it found in the same run (its `validate` step: one or more
rounds of claim → context → review → store), so only checked topics reach the Calendar's main list.
validate_calendar_topic_flow runs the same phases for a person's Revalidate and for whatever a finder run left (a
budget stop, more topics than its rounds take, a run that died). Both use these functions, so a topic is judged the same
way whichever flow takes it. Search metrics and sources are never invented: the strategist judges, the measurements come
from the sources, and only URLs it was given or fetched survive as evidence.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from functools import partial
from typing import TYPE_CHECKING, Any

from .. import metrics, site_context
from ..intent import overlap_hint, signature_dict
from ..llm import BudgetExceeded
from ..narrate import count
from .base import Deps

if TYPE_CHECKING:
    from .base import SeoFlow

log = logging.getLogger("seo_agent.flows.validate_calendar_topic")

CLAIM_LIMIT = 10  # topics one run takes; the rest wait for the next run (the queue drains run by run)
PER_CALL = 5  # topics per strategist call, so one answer stays short enough to finish
SITE_ARTICLES = 4
SCORE_KEYS = ("relevance", "freshness", "search_intent", "seo_opportunity", "originality", "plausibility", "audience_relevance", "trending_potential")
# D-343: further judgements, sent apart from `scores` (an older web app takes only the eight keys above in `scores`).
ASSESSMENT_KEYS = ("technical_relevance", "practical_value", "source_availability", "evidence_potential")
SEARCH_INTENTS = ("informational", "navigational", "commercial", "transactional")
VERDICTS = ("valid", "invalid", "held")
AGENT = "strategist"  # editorial_intelligence.strategist (app/agents/catalogue.py)
SKILL_TAGS: tuple[str, ...] = ()  # no task: tags, so the strategist gets every assigned skill (content-research, seo-content-optimization)


@dataclass
class StrategistRun:
    """One strategist call: its decisions (one per topic, as dicts of TopicDecision) or why it failed."""

    status: str  # completed | failed
    decisions: list[dict[str, Any]] = field(default_factory=list)
    error_code: str | None = None
    error: str | None = None
    metadata: dict[str, Any] = field(default_factory=dict)
    cost_usd: float = 0.0
    tokens: int = 0


Strategist = Callable[[list[dict[str, Any]], str, list[str], str], Awaitable[StrategistRun]]


def default_strategist(deps: Deps) -> Strategist:
    """The Phase 3 Editorial Strategist through run_agent (moks-cms #334): alias cms-primary unless overridden."""

    async def call(topics: list[dict[str, Any]], site: str, existing: list[str], notes: str) -> StrategistRun:
        from ..agents import AgentDeps, run_agent
        from ..agents.schemas import StrategistInput, TopicCandidate

        payload = StrategistInput(topics=[TopicCandidate(**t) for t in topics], site_context=site, existing_titles=existing[:200], research_notes=notes)
        res = await run_agent(AGENT, payload, AgentDeps(settings=deps.settings, llm=deps.llm, web=deps.web, retriever=deps.retriever), tags=SKILL_TAGS)
        meta = res.metadata.model_dump() if hasattr(res.metadata, "model_dump") else dict(res.metadata or {})
        cost, tokens = float(meta.get("cost_usd") or 0.0), int(meta.get("total_tokens") or 0)
        if res.status != "completed" or res.output is None:
            err = res.error
            return StrategistRun("failed", [], getattr(err, "code", None) or "failed", getattr(err, "message", None) or "the strategist gave no answer", meta, cost, tokens)
        return StrategistRun("completed", [d.model_dump() for d in res.output.decisions], None, None, meta, cost, tokens)

    return call


def _clip(s: Any, n: int) -> str:
    return " ".join(str(s or "").split())[:n]


def _unit(v: Any) -> float | None:
    return min(1.0, max(0.0, float(v))) if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def model_of(meta: dict[str, Any]) -> dict[str, Any]:
    """What is stored about who decided (validation_model): never prompts or answers."""
    keep = ("execution_id", "run_id", "crew", "agent", "agent_ref", "model_alias", "models", "prompt_version", "attempts", "duration_ms", "llm_calls", "input_tokens", "output_tokens", "total_tokens", "cost_usd", "skills", "trace_id")
    return {k: meta[k] for k in keep if k in meta and meta[k] not in (None, "", [])}


def decide(topic: dict[str, Any], decision: dict[str, Any] | None, run: StrategistRun) -> dict[str, Any]:
    """One topic's outcome from the strategist's decision (pure). valid / invalid / held as decided; failed when the call
    failed or gave nothing for the topic. Only http(s) evidence survives; the improved words are clipped, never made up."""
    base = {"candidateId": str(topic["id"]), "model": model_of(run.metadata)}
    if run.status != "completed" or decision is None:
        why = f"{run.error_code or 'failed'}: {run.error or 'no decision for this topic'}" if run.status != "completed" else "the strategist returned no decision for this topic"
        return {**base, "outcome": "failed", "explanation": f"Validation failed: {why}"[:2000], "error": why[:600]}
    verdict = str(decision.get("verdict") or "held").strip().lower()
    if verdict not in VERDICTS:
        verdict = "held"
    reasons = [_clip(r, 600) for r in decision.get("reasons") or [] if _clip(r, 600)][:10]
    explanation = _clip(decision.get("explanation"), 2000) or "; ".join(reasons)[:2000]
    if not explanation:
        explanation = {"valid": "The Editorial Strategist found it worth an article.", "invalid": "The Editorial Strategist found it not worth an article.", "held": "The Editorial Strategist could not decide with what it had."}[verdict]
    scores_in = decision.get("scores") or {}
    scores = {k: _unit(scores_in.get(k)) for k in SCORE_KEYS if _unit(scores_in.get(k)) is not None}
    assessment = {k: _unit(scores_in.get(k)) for k in ASSESSMENT_KEYS if _unit(scores_in.get(k)) is not None}
    intent = str(decision.get("search_intent_type") or "").strip().lower()
    category = _clip(decision.get("suggested_category"), 60).lower()
    evidence: list[dict[str, str]] = []
    for e in decision.get("evidence") or []:
        url = str((e or {}).get("url") or "").strip()
        if url.startswith(("https://", "http://")) and len(url) <= 2000 and url not in {x["url"] for x in evidence}:
            evidence.append({"url": url, "title": _clip(e.get("title"), 300), "note": _clip(e.get("note"), 600)})
    keywords = []
    for k in decision.get("keywords") or []:
        k2 = _clip(k, 120).lower()
        if k2 and k2 not in keywords:
            keywords.append(k2)
    checks = [{"key": "plausibility", "result": "pass" if (scores.get("plausibility") or 0) >= 0.5 else "warning", "detail": f"plausibility {scores['plausibility']:.2f}"}] if "plausibility" in scores else []
    return {
        **base,
        "outcome": verdict,
        "improvedTitle": _clip(decision.get("improved_title"), 200),
        "improvedDescription": _clip(decision.get("improved_description"), 2000),
        "angle": _clip(decision.get("angle"), 1000),
        "audience": _clip(decision.get("audience"), 500),
        "format": _clip(decision.get("format"), 60),
        "targetKeyword": _clip(decision.get("target_keyword"), 120),
        "keywords": keywords[:20],
        "score": _unit(decision.get("score")),
        "confidence": _unit(decision.get("confidence")),
        "scores": scores,
        "explanation": explanation,
        "reasons": reasons,
        "evidence": evidence[:20],
        "overlapPath": _clip(decision.get("overlap_path"), 300),
        "checks": checks,
        "suggestedCategory": category if re.fullmatch(r"[a-z0-9][a-z0-9-]{0,59}", category) else "",
        "searchIntent": intent if intent in SEARCH_INTENTS else "",
        "assessment": assessment,
    }


def rag_overlaps(ctx: dict[str, Any]) -> list[dict[str, Any]]:
    """KAN-160 (D-385): the site's articles moks-rag found close to a topic, as the web app's intent-overlap check weighs
    them (path and similarity 0-1). Only site paths ("/blog/slug"); a similarity outside 0-1 is dropped, not guessed."""
    out: list[dict[str, Any]] = []
    for o in ctx.get("overlaps") or []:
        path = str((o or {}).get("path") or "").strip()
        if not re.fullmatch(r"/[a-z0-9][a-z0-9-]{0,60}/[a-z0-9][a-z0-9-]{0,200}/?", path) or any(x["path"] == path.rstrip("/") for x in out):
            continue
        sim = (o or {}).get("similarity")
        ok = isinstance(sim, (int, float)) and not isinstance(sim, bool) and 0 <= sim <= 1
        out.append({"path": path.rstrip("/"), "similarity": round(float(sim), 4) if ok and sim is not None else None})
    return out[:20]


def candidate_of(t: dict[str, Any], ctx: dict[str, Any]) -> dict[str, Any]:
    """The strategist's view of one topic: its own words and measurements, plus the overlap evidence in its signals."""
    signals = {k: v for k, v in (t.get("signals") or {}).items() if k not in ("history", "runId")}
    if t.get("keywordMetrics"):
        signals["keyword_metrics"] = t["keywordMetrics"]
    if t.get("searchConsole"):
        signals["search_console"] = t["searchConsole"]
    title = str(t.get("title") or "")
    # KAN-160 (D-385): the topic's search intent and, for each close article, whether it asks the same (deterministic).
    signals["intent"] = signature_dict(title)
    if ctx.get("overlaps"):
        signals["site_overlaps"] = [
            {**o, "intent_overlap": overlap_hint(title, str(o.get("title") or ""), {"rag": o.get("similarity")})} for o in ctx["overlaps"][:5] if isinstance(o, dict)
        ]
    if ctx.get("site_articles"):
        signals["site_articles"] = ctx["site_articles"][:SITE_ARTICLES]
    if t.get("category"):
        signals["category"] = t["category"]
    signals["time_sensitive"] = bool(t.get("timeSensitive"))
    kinds = sorted({str(s.get("kind")) for s in t.get("sources") or [] if isinstance(s, dict) and s.get("kind")})
    return {
        "id": str(t["id"]),
        "title": str(t.get("title") or "")[:300] or "untitled",
        "summary": str(t.get("summary") or "")[:2000],
        "source": ", ".join(kinds),
        "source_url": str(t.get("sourceUrl") or ""),
        "keywords": [str(k) for k in t.get("keywords") or []][:20],
        "signals": signals,
        "first_seen": str(t.get("firstSeenAt") or ""),
        "last_seen": str(t.get("lastSeenAt") or ""),
    }


OUTCOMES = ("valid", "invalid", "held", "failed")


@dataclass
class Claimed:
    """What one claim took: the topics with their evidence, and what the web app sent with them."""

    topics: list[dict[str, Any]]
    raw: dict[str, Any]


async def claim(flow: SeoFlow[Any], run_id: str, candidate_ids: list[str], limit: int = CLAIM_LIMIT) -> Claimed:
    """Takes up to `limit` topics for this run (the queue, or just `candidate_ids`); logs what it took."""
    raw = await flow.retry(partial(flow.deps.web.editorial_validation_claim, {"runId": run_id, "candidateIds": list(candidate_ids), "limit": limit}))
    topics = [t for t in raw.get("topics") or [] if isinstance(t, dict) and t.get("id")]
    if raw.get("exhausted"):
        log.warning("%s ran out of attempts without a verdict and are now failed", count(int(raw["exhausted"]), "topic"), extra={"event": "validation_exhausted"})
    if topics:
        log.info("Validating %s: %s", count(len(topics), "topic"), "; ".join(f"“{str(t.get('title') or '')[:100]}”" for t in topics), extra={"event": "validation_claimed", "topics": len(topics)})
    return Claimed(topics, raw)


async def gather_context(flow: SeoFlow[Any], topics: list[dict[str, Any]]) -> tuple[dict[str, dict[str, Any]], dict[str, Any]]:
    """Each topic's overlap evidence from moks-rag (empty without it); with the step detail to record."""
    out: dict[str, dict[str, Any]] = {}
    rag, st = flow.deps.extra.get("rag"), flow.deps.settings
    if rag is None:
        log.info("No site articles for the overlap check: the shared knowledge base (moks-rag) is not configured; Search Console's facts are used alone", extra={"event": "validation_context_skipped"})
        return out, {"rag": "not_configured"}
    for t in topics:
        tid, title = str(t["id"]), str(t.get("title") or "")
        kw = next((str(q) for q in [*(m.get("query") for m in t.get("keywordMetrics") or [] if isinstance(m, dict)), *(t.get("keywords") or [])] if q), title)
        ctx: dict[str, Any] = {}
        try:
            report = await site_context.cannibalization(rag, keyword=kw, topic=title, site_url=st.site_url, embed=flow.deps.extra.get("ml_embed"), min_similarity=st.rag_cannibalization_min_similarity)
            ctx["overlaps"] = [{"path": m.path, "title": m.title, "flagged": m.flagged, "reasons": m.reasons, "similarity": m.similarity} for m in report.matches]
            chunks = await rag.query_cms(f"{title}; {kw}", top_k=SITE_ARTICLES * site_context.FETCH_FACTOR)
            ctx["site_articles"] = [a.brief() for a in site_context.site_articles(chunks, st.site_url, limit=SITE_ARTICLES)]
        except Exception as e:  # moks-rag down or refused: the strategist works without it
            log.warning("“%s”: no site articles (%s: %s)", title[:120], type(e).__name__, str(e)[:200], extra={"event": "validation_context_failed"})
        out[tid] = ctx
    return out, {"rag": "ok", "topics": len(out), "flagged": sum(1 for c in out.values() for o in c.get("overlaps") or [] if o.get("flagged"))}


async def review(flow: SeoFlow[Any], claimed: Claimed, contexts: dict[str, dict[str, Any]]) -> tuple[list[dict[str, Any]], str | None]:
    """The strategist's decisions, PER_CALL topics a call, turned into outcomes; and why the LLM budget stopped it, if it
    did (the topics it did not reach are failed for now and tried again later, never let through)."""
    s = flow.state
    strategist: Strategist = flow.deps.extra.get("strategist") or default_strategist(flow.deps)
    categories = [str(c) for c in claimed.raw.get("categories") or []]
    site = (
        f"{flow.deps.settings.site_url}: a specialist technology publication. Categories: {', '.join(categories) or 'none set'}. "
        "Each topic's signals hold its measured evidence: keyword_metrics (DataForSEO), search_console (what the site's own pages already rank for), "
        "site_overlaps and site_articles (published articles that may already cover it). Judge overlap from those; never invent metrics or sources."
    )
    existing = [str(x) for x in claimed.raw.get("existingTitles") or []]
    results: list[dict[str, Any]] = []
    budget_hit: str | None = None
    for i in range(0, len(claimed.topics), PER_CALL):
        batch = claimed.topics[i : i + PER_CALL]
        if budget_hit:
            run = StrategistRun("failed", [], "budget", budget_hit)
        else:
            try:
                run = await strategist([candidate_of(t, contexts.get(str(t["id"])) or {}) for t in batch], site, existing, "")
                s.add_cost(run.cost_usd, run.tokens)
            except BudgetExceeded as e:  # the rest fail for now and are tried again later, never let through
                flow.add_budget_cost(e)
                budget_hit = f"the LLM budget is used up: {getattr(e, 'detail', str(e))}"[:400]
                s.errors.append(budget_hit[:300])
                log.warning("The LLM budget stopped validation: the remaining topics are failed for now and tried again later", extra={"event": "validation_budget"})
                run = StrategistRun("failed", [], "budget", budget_hit)
            except Exception as e:  # a crash fails this batch only
                run = StrategistRun("failed", [], "internal", f"{type(e).__name__}: {str(e)[:300]}")
                s.errors.append(f"strategist: {run.error}"[:300])
        by_id = {str(d.get("topic_id")): d for d in run.decisions if isinstance(d, dict)}
        for t in batch:
            result = decide(t, by_id.get(str(t["id"])), run)
            overlaps = rag_overlaps(contexts.get(str(t["id"])) or {})
            if overlaps and result["outcome"] != "failed":
                result["overlaps"] = overlaps
            results.append(result)
    return results, budget_hit


@dataclass
class Stored:
    """What the web app stored: one row per topic (id, title, outcome, status, stored, reason), the stored outcomes'
    counts, and how many valid topics now wait for a calendar date."""

    topics: list[dict[str, Any]] = field(default_factory=list)
    counts: dict[str, int] = field(default_factory=lambda: dict.fromkeys(OUTCOMES, 0))
    valid_waiting: int = 0


async def store(flow: SeoFlow[Any], run_id: str, claimed: Claimed, results: list[dict[str, Any]]) -> Stored:
    """Stores every outcome (POST /editorial/topics/validation/result) and logs each one."""
    titles = {str(t["id"]): str(t.get("title") or "") for t in claimed.topics}
    r = await flow.retry(partial(flow.deps.web.editorial_validation_store, {"runId": run_id, "results": results}))
    out = Stored(valid_waiting=int(r.get("validUnscheduled") or 0))
    for x in r.get("results") or []:
        outcome = str(x.get("outcome") or "")
        if x.get("stored"):
            metrics.EDITORIAL_TOPIC_RESEARCH.labels(outcome=outcome if outcome in OUTCOMES else "other").inc()
        out.topics.append({"id": x.get("candidateId"), "title": titles.get(str(x.get("candidateId")), "")[:200], "outcome": outcome, "status": x.get("status"), "stored": bool(x.get("stored")), "reason": str(x.get("reason") or "")[:600]})
        log.log(
            logging.INFO if x.get("stored") else logging.WARNING,
            "“%s”: %s%s",
            titles.get(str(x.get("candidateId")), "")[:120],
            {"valid": "valid", "invalid": "invalid", "held": "held", "failed": "failed"}.get(outcome, outcome),
            f" ({x.get('status')}): {str(x.get('reason') or '')[:400]}" if x.get("stored") else f": not stored, {str(x.get('reason') or '')[:300]}",
            extra={"event": "validation_outcome", "outcome": outcome},
        )
    out.counts = {k: sum(1 for x in out.topics if x["outcome"] == k and x["stored"]) for k in OUTCOMES}
    return out
