"""Performance intelligence tasks for two Phase 3 agents (D-182, docs/seo/PERFORMANCE_INTELLIGENCE.md).

The agents are the ones in the catalogue: the SEO Strategist (editorial_intelligence.seo_strategist) and the Content
Performance Analyst (performance_intelligence.performance_analyst). They keep their identity (role, goal, backstory,
responsibilities, skill key, SEO_CREW_MODELS entry, timeouts, metrics); a task variant changes only the job they are
given, its input and output, its tools and its model tier:

    SEO_STRATEGY   the SEO Strategist on the site as a whole (seo_strategist_flow), cms-primary
    CLASSIFY       the Content Performance Analyst sorting a batch of articles into labels (content_performance_audit_flow),
                   cms-fast, no tools
    DEEP_AUDIT     the Content Performance Analyst on one article in depth, cms-primary, with its tools

Agents only read and judge. Everything they say is checked here before a flow stores it, with deterministic code:

- a strategy item must cite at least one fact it was given, point only at a path the site has, and use only numbers
  from the facts it cites (otherwise it is left out, with the reason);
- a label must agree with the article's numbers (a "declining" article has a measured value below its previous one);
  labels the data signals on its own (the thresholds in SEO settings) are kept even when the model leaves them out;
- a finding or recommendation of the in-depth audit may use only numbers from that article's input.

Every number given to an agent says what it is: actual (measured), estimate (DataForSEO volume and difficulty, intent
labels, the CTR yardstick) or missing (no data for the period; the value is empty, never 0).
"""

from __future__ import annotations

import math
import re
from collections.abc import Sequence
from dataclasses import replace
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

from ..crews.report import check_numbers
from .aliases import ModelAlias
from .catalogue import AgentSpec, get_agent, norm
from .schemas import _In, _one_of, _Out

LABELS = (
    "high_performing",
    "low_performing",
    "growing",
    "declining",
    "high_impressions_low_ctr",
    "content_decay",
    "outdated_references",
    "intent_mismatch",
    "insufficient_data",
)
REC_KINDS = ("new_topic", "refresh", "metadata", "content_expansion", "internal_linking", "cannibalization", "intent_alignment")
ARTICLE_KINDS = frozenset(REC_KINDS) - {"new_topic"}
# Labels that send an article to the in-depth audit (with the model's own "deep_analysis" flag).
ATTENTION = frozenset({"low_performing", "declining", "high_impressions_low_ctr", "content_decay", "outdated_references", "intent_mismatch"})
# The deterministic signals (web app, thresholds in SEO settings) and the label each one is.
SIGNAL_LABEL = {"high_impressions_low_ctr": "high_impressions_low_ctr", "decay": "content_decay", "outdated_references": "outdated_references"}


# --- shared input parts ----------------------------------------------------------------------------------------------


class MetricFact(_In):
    name: str = Field(min_length=1, max_length=160)
    value: float | None = None
    previous: float | None = None
    change_pct: float | None = None  # (value − previous) / previous × 100, when both are measured and previous > 0
    unit: str = ""
    basis: Literal["actual", "estimate", "missing"] = "actual"
    source: str = ""
    period: str = ""
    note: str = ""


class QueryLine(_In):
    query: str = Field(min_length=1, max_length=300)
    clicks: float = 0
    impressions: float = 0
    ctr: float | None = None
    position: float | None = None
    intent: str = ""  # an estimate (classifier or DataForSEO label)
    search_volume: float | None = None  # DataForSEO, an estimate


def _labels(v: Any) -> list[str]:
    out: list[str] = []
    for x in v if isinstance(v, list) else []:
        s = str(x or "").strip().lower()
        if s in LABELS and s not in out:
            out.append(s)
    return out


# --- CLASSIFY: a batch of articles into labels (cms-fast) -------------------------------------------------------------


class ClassifyArticle(_In):
    article_id: str = Field(min_length=1)
    path: str = Field(min_length=1)
    title: str = ""
    published_at: str = ""
    metrics: list[MetricFact] = Field(default_factory=list)
    signals: list[str] = Field(default_factory=list)  # what the thresholds in SEO settings flagged, in words
    queries: list[QueryLine] = Field(default_factory=list)


class ClassifyInput(_In):
    window_days: int
    periods: str = ""
    site: list[MetricFact] = Field(default_factory=list)
    distribution: list[MetricFact] = Field(default_factory=list)  # p25 / median / p75 across published articles
    labels: list[str] = Field(default_factory=lambda: list(LABELS))
    articles: list[ClassifyArticle] = Field(default_factory=list)


class ArticleLabels(_Out):
    article_id: str = ""
    labels: list[str] = Field(default_factory=list)
    deep_analysis: bool = False
    reason: str = ""

    @field_validator("labels", mode="before")
    @classmethod
    def _l(cls, v: Any) -> list[str]:
        return _labels(v)


class ClassifyOutput(_Out):
    articles: list[ArticleLabels] = Field(default_factory=list)


# --- DEEP_AUDIT: one article in depth (cms-primary) -------------------------------------------------------------------


class ArticleAuditInput(_In):
    article_id: str = ""  # fixes gsc_queries_for_page to this article
    path: str = Field(min_length=1)
    title: str = ""
    seo_title: str = ""
    description: str = ""
    published_at: str = ""
    window_days: int
    periods: str = ""
    labels: list[str] = Field(default_factory=list)
    signals: list[str] = Field(default_factory=list)
    metrics: list[MetricFact] = Field(default_factory=list)
    queries: list[QueryLine] = Field(default_factory=list)
    freshness: list[str] = Field(default_factory=list)


class AuditFinding(_Out):
    metric: str = ""
    observation: str = ""
    evidence: str = ""  # the numbers it rests on, copied from the input
    basis: Literal["actual", "estimate", "missing"] = "actual"

    @field_validator("basis", mode="before")
    @classmethod
    def _b(cls, v: Any) -> str:
        return _one_of(v, ("actual", "estimate", "missing"), "actual")


class AuditRecommendation(_Out):
    kind: str = ""
    problem: str = ""
    action: str = ""
    reason: str = ""
    expected_impact: str = ""
    priority: Literal["high", "medium", "low"] = "medium"

    @field_validator("kind", mode="before")
    @classmethod
    def _k(cls, v: Any) -> str:
        return _one_of(v, tuple(ARTICLE_KINDS), "")

    @field_validator("priority", mode="before")
    @classmethod
    def _p(cls, v: Any) -> str:
        return _one_of(v, ("high", "medium", "low"), "medium")


class ArticleAuditOutput(_Out):
    health: Literal["growing", "stable", "declining", "unknown"] = "unknown"
    findings: list[AuditFinding] = Field(default_factory=list)
    recommendations: list[AuditRecommendation] = Field(default_factory=list)
    refresh_needed: bool = False
    outdated_references: list[str] = Field(default_factory=list)
    intent_mismatch: bool = False
    summary: str = ""

    @field_validator("health", mode="before")
    @classmethod
    def _h(cls, v: Any) -> str:
        return _one_of(v, ("growing", "stable", "declining", "unknown"), "unknown")


# --- SEO_STRATEGY: the site as a whole (cms-primary) ------------------------------------------------------------------


class Fact(_In):
    id: str = Field(min_length=1, max_length=20)
    kind: str = ""
    subject: str = ""
    text: str = ""
    path: str | None = None
    query: str | None = None
    article_id: str | None = None
    metrics: list[MetricFact] = Field(default_factory=list)


class SiteStrategyInput(_In):
    as_of: str = ""
    periods: str = ""
    freshness: list[str] = Field(default_factory=list)
    facts: list[Fact] = Field(default_factory=list)
    site_paths: list[str] = Field(default_factory=list)  # every published article; targets must be one of these


class StrategyItem(_Out):
    kind: str = ""
    target_path: str = ""  # the article it concerns (empty for a new topic)
    query: str = ""
    title: str = ""  # a working title, for a new topic
    problem: str = ""
    action: str = ""
    rationale: str = ""
    expected_impact: str = ""
    priority: Literal["high", "medium", "low"] = "medium"
    evidence_ids: list[str] = Field(default_factory=list)
    search_intent: str = ""

    @field_validator("kind", mode="before")
    @classmethod
    def _k(cls, v: Any) -> str:
        return _one_of(v, REC_KINDS, "")

    @field_validator("priority", mode="before")
    @classmethod
    def _p(cls, v: Any) -> str:
        return _one_of(v, ("high", "medium", "low"), "medium")

    @field_validator("evidence_ids", mode="before")
    @classmethod
    def _ids(cls, v: Any) -> list[str]:
        return [str(x).strip() for x in v if str(x).strip()] if isinstance(v, list) else []


class SiteStrategyOutput(_Out):
    summary: str = ""
    recommendations: list[StrategyItem] = Field(default_factory=list)
    data_gaps: list[str] = Field(default_factory=list)


# --- the task variants ------------------------------------------------------------------------------------------------

_BASIS_RULE = (
    "Every number in the input has a basis: actual (measured by Search Console, GA4, DataForSEO's live rank check or the "
    "CMS), estimate (search volume, keyword difficulty, CPC, intent labels, the CTR yardstick) or missing (no data for the "
    "period: the value is empty, which is not zero). Say which kind of number you rely on, never present an estimate as a "
    "measurement, and never treat missing data as zero. Use only numbers from the input, written as they appear there "
    "(you may round). Do not forecast traffic or promise rankings."
)

SEO_STRATEGY: AgentSpec = replace(
    get_agent("seo_strategist"),
    tier=ModelAlias.PRIMARY,
    input_model=SiteStrategyInput,
    output_model=SiteStrategyOutput,
    instructions=(
        "Work out the site's SEO strategy from the facts in the input block: search impressions, clicks, CTR and rankings; "
        "keyword opportunities and search intent; content gaps and clusters; cannibalization (several articles competing "
        "for one query); declining visibility; internal linking and metadata opportunities. Check the freshness lines "
        "first and say in data_gaps what is stale, partial or missing. Recommend new topics (kind new_topic, with a working "
        "title and the query or cluster it serves) and changes to existing articles (kinds refresh, metadata, "
        "content_expansion, internal_linking, cannibalization, intent_alignment, with target_path set to one of site_paths). "
        "Each recommendation cites the ids of the facts it rests on in evidence_ids. You may use vector_search to find "
        "related site articles and gsc_queries_for_topic for a topic's real queries. You recommend only: you never change "
        "an article, its metadata, its canonical URL or its dates. " + _BASIS_RULE
    ),
    expected_output="One JSON object: summary, recommendations (each with kind, target_path, query, title, problem, action, rationale, expected_impact, priority, evidence_ids, search_intent), data_gaps.",
    long_output=True,
    postprocess=None,
    prompt_version="seo-strategy-v1",
)

CLASSIFY: AgentSpec = replace(
    get_agent("performance_analyst"),
    tier=ModelAlias.FAST,
    tools=(),
    input_model=ClassifyInput,
    output_model=ClassifyOutput,
    instructions=(
        "Classify every article in the input block for its window: give each the labels that apply from the input's "
        "labels list. high_performing and low_performing are relative to the site (use the distribution); growing and "
        "declining compare a measured value with its previous one and need a change that is more than noise; "
        "high_impressions_low_ctr, content_decay and outdated_references follow the signals; intent_mismatch means the "
        "queries ask for something the title does not promise; insufficient_data when the numbers are missing or too few to "
        "judge. Set deep_analysis to true for an article that needs a closer look, and say why in one sentence. Return one "
        "entry per article, by article_id. " + _BASIS_RULE
    ),
    expected_output="One JSON object: articles (one per input article: article_id, labels, deep_analysis, reason).",
    postprocess=None,
    prompt_version="performance-classify-v1",
)

DEEP_AUDIT: AgentSpec = replace(
    get_agent("performance_analyst"),
    tier=ModelAlias.PRIMARY,
    input_model=ArticleAuditInput,
    output_model=ArticleAuditOutput,
    instructions=(
        "Audit the published article in the input block for its window against the window before: traffic, impressions, "
        "clicks, CTR, rankings and engagement; content decay; whether it still matches the intent of the queries it gets; "
        "outdated references (read it with read_article, and use gsc_queries_for_page for more of its queries). Each "
        "finding names the metric, what you observe, the numbers it rests on (copied) and their basis. Recommend concrete "
        "changes (kinds refresh, metadata, content_expansion, internal_linking, cannibalization, intent_alignment) with a "
        "priority; a person decides whether to make them, so describe the change, do not write it. " + _BASIS_RULE
    ),
    expected_output="One JSON object: health, findings, recommendations, refresh_needed, outdated_references, intent_mismatch, summary.",
    postprocess=None,
    prompt_version="performance-audit-v1",
)

TASKS: dict[str, AgentSpec] = {"seo_strategy": SEO_STRATEGY, "classify": CLASSIFY, "deep_audit": DEEP_AUDIT}


# --- building inputs from the web app's data --------------------------------------------------------------------------


def change_pct(value: float | None, previous: float | None) -> float | None:
    if value is None or previous is None or previous <= 0:
        return None
    return round((value - previous) / previous * 100, 1)


def metric_fact(name: str, m: dict[str, Any], period: str = "") -> MetricFact:
    """A web app metric ({value, previous, basis, source, unit, note}) as the agent sees it."""
    v = m.get("value")
    p = m.get("previous")
    value = float(v) if isinstance(v, (int, float)) and math.isfinite(v) else None
    previous = float(p) if isinstance(p, (int, float)) and math.isfinite(p) else None
    basis = str(m.get("basis") or "actual")
    if basis not in ("actual", "estimate", "missing"):
        basis = "actual"
    return MetricFact(
        name=name[:160],
        value=value,
        previous=previous,
        change_pct=change_pct(value, previous) if basis == "actual" else None,
        unit=str(m.get("unit") or "")[:40],
        basis=basis,
        source=str(m.get("source") or "")[:20],
        period=str(m.get("period") or period)[:60],
        note=str(m.get("note") or "")[:300],
    )


# --- checks -----------------------------------------------------------------------------------------------------------


def number_facts(metrics: list[MetricFact], extra: list[Any] | tuple[Any, ...] = ()) -> list[dict[str, str]]:
    """The numbers an agent may write: each value, previous value and change, ratios also as percentages, plus `extra`
    (the window length). Dates are not numbers here (their month and day would let any small number through): they are
    matched whole, by `_numbers_ok`."""
    out: list[dict[str, str]] = [{"value": str(x)} for x in extra]
    for m in metrics:
        for v in (m.value, m.previous):
            if v is None:
                continue
            out.append({"value": f"{v}"})
            if m.unit == "ratio":
                out.append({"value": f"{round(v * 100, 4)}%"})
        if m.change_pct is not None:
            out.append({"value": f"{m.change_pct}%"})
    return out


_DATE = re.compile(r"\b\d{4}-\d{2}-\d{2}\b")


def _numbers_ok(texts: list[str], facts: list[dict[str, str]], names: list[str], dates: list[str] | tuple[str, ...] = ()) -> tuple[bool, list[str]]:
    """Every number in `texts` is one of `facts` at the precision it is written; every ISO date is one of `dates`."""
    body = " \n ".join(t for t in texts if t)
    for name in sorted(names, key=len, reverse=True):  # a name's dates are part of the name
        body = re.sub(re.escape(name), " ", body, flags=re.IGNORECASE)
    bad = [d for d in _DATE.findall(body) if d not in dates]
    r = check_numbers(_DATE.sub(" ", body), facts, [])
    bad += list(r.get("mismatches") or [])
    return not bad, bad


def check_labels(article: ClassifyArticle, out: ArticleLabels | None, signal_keys: list[str]) -> tuple[list[str], bool, list[dict[str, str]]]:
    """The labels an article keeps: the model's, where its numbers agree, plus the labels its signals give on their own.
    Returns (labels, deep_analysis, removed)."""
    by = {m.name: m for m in article.metrics}
    measured = [by[k] for k in ("clicks", "impressions", "sessions") if k in by and by[k].basis == "actual" and by[k].value is not None and by[k].previous is not None]
    removed: list[dict[str, str]] = []
    keep: list[str] = []
    for label in out.labels if out else []:
        ok = True
        if label == "declining":
            ok = any(m.value < m.previous for m in measured)  # type: ignore[operator]
        elif label == "growing":
            ok = any(m.value > m.previous for m in measured)  # type: ignore[operator]
        elif label in ("high_performing", "low_performing"):
            ok = any(m.basis == "actual" and m.value is not None for m in article.metrics if m.name in ("clicks", "impressions", "sessions"))
        elif label == "high_impressions_low_ctr":
            ctr, exp = by.get("ctr"), by.get("expected_ctr")
            ok = "high_impressions_low_ctr" in signal_keys or bool(ctr and exp and ctr.value is not None and exp.value is not None and ctr.value < exp.value)
        elif label == "content_decay":
            ok = "decay" in signal_keys or any(m.value < m.previous for m in measured)  # type: ignore[operator]
        elif label == "outdated_references":
            ok = "outdated_references" in signal_keys
        elif label == "intent_mismatch":
            ok = bool(article.queries)
        if ok:
            keep.append(label)
        else:
            removed.append({"article": article.path, "label": label, "reason": "the article's numbers do not show it"})
    for key in signal_keys:
        given = SIGNAL_LABEL.get(key)
        if given and given not in keep:
            keep.append(given)
    if not out and not keep and not measured:
        keep.append("insufficient_data")
    deep = bool(out and out.deep_analysis) or any(label in ATTENTION for label in keep)
    return keep, deep, removed


def check_audit(inp: ArticleAuditInput, out: ArticleAuditOutput) -> tuple[ArticleAuditOutput, list[dict[str, Any]]]:
    """Findings and recommendations whose numbers are all in the article's input; the rest are left out."""
    facts = number_facts(inp.metrics, [inp.window_days])
    dates = re_dates(inp.periods) + re_dates(inp.published_at)
    for q in inp.queries:
        facts += [{"value": str(x)} for x in (q.clicks, q.impressions, q.ctr, q.position, q.search_volume) if x is not None]
        if q.ctr is not None:
            facts.append({"value": f"{round(q.ctr * 100, 4)}%"})
    names = sorted({n for n in [inp.path, inp.title, inp.seo_title, *(q.query for q in inp.queries)] if n and any(c.isdigit() for c in n)}, key=len, reverse=True)
    removed: list[dict[str, Any]] = []
    findings = []
    for f in out.findings:
        ok, bad = _numbers_ok([f.observation, f.evidence], facts, names, dates)
        if ok:
            findings.append(f)
        else:
            removed.append({"article": inp.path, "item": "finding", "metric": f.metric, "reason": f"numbers not in the input: {', '.join(bad[:5])}"})
    recs = []
    for r in out.recommendations:
        if not r.kind or not r.action.strip():
            removed.append({"article": inp.path, "item": "recommendation", "reason": "no kind or no action"})
            continue
        ok, bad = _numbers_ok([r.problem, r.action, r.reason, r.expected_impact], facts, names, dates)
        if ok:
            recs.append(r)
        else:
            removed.append({"article": inp.path, "item": "recommendation", "kind": r.kind, "reason": f"numbers not in the input: {', '.join(bad[:5])}"})
    ok, _bad = _numbers_ok([out.summary], facts, names, dates)
    return out.model_copy(update={"findings": findings, "recommendations": recs, "summary": out.summary if ok else ""}), removed


def re_dates(text: str) -> list[str]:
    return re.findall(r"\d{4}-\d{2}-\d{2}", text or "")


def check_strategy(inp: SiteStrategyInput, out: SiteStrategyOutput) -> tuple[list[StrategyItem], list[dict[str, Any]]]:
    """A strategy item is kept only when it cites facts it was given, targets a path the site has (an article change)
    and uses only numbers from the facts it cites."""
    facts = {f.id: f for f in inp.facts}
    paths = {norm(p) for p in inp.site_paths}
    dates = re_dates(inp.periods) + ([inp.as_of] if inp.as_of else [])
    kept: list[StrategyItem] = []
    removed: list[dict[str, Any]] = []
    seen: set[tuple[str, str, str]] = set()
    for it in out.recommendations:
        why = None
        cited = [facts[i] for i in it.evidence_ids if i in facts]
        if not it.kind:
            why = "unknown kind"
        elif not cited:
            why = "cites no fact it was given"
        elif it.kind in ARTICLE_KINDS and norm(it.target_path) not in paths:
            why = f"target {it.target_path or '(none)'} is not a published article"
        elif it.kind == "new_topic" and not (it.title.strip() or it.query.strip()):
            why = "a new topic without a title or query"
        if why is None:
            nums = number_facts([m for f in cited for m in f.metrics])
            names = sorted({n for f in cited for n in (f.subject, f.path or "", f.query or "", f.text) if n and any(c.isdigit() for c in n)} | {n for n in (it.target_path, it.query, it.title) if n and any(c.isdigit() for c in n)}, key=len, reverse=True)
            ok, bad = _numbers_ok([it.problem, it.action, it.rationale, it.expected_impact], nums, names, dates)
            if not ok:
                why = f"numbers not in the facts it cites: {', '.join(bad[:5])}"
        key = (it.kind, norm(it.target_path), (it.query or it.title).strip().lower())
        if why is None and key in seen:
            why = "duplicate"
        if why:
            removed.append({"kind": it.kind or "?", "target": it.target_path or it.query or it.title, "reason": why})
            continue
        seen.add(key)
        it.evidence_ids = [i for i in it.evidence_ids if i in facts]
        kept.append(it)
    return kept, removed


def evidence_rows(metrics: list[MetricFact], *, fact_id: str | None = None, limit: int = 12) -> list[dict[str, Any]]:
    """The web app's evidence rows (seo_recommendation_evidence) for the numbers a recommendation rests on."""
    out: list[dict[str, Any]] = []
    for m in metrics[:limit]:
        src = m.source if m.source in ("gsc", "ga4", "cms", "dataforseo") else ("rule" if m.basis == "estimate" else "cms")
        row: dict[str, Any] = {"metric": m.name[:160], "period": (m.period or "")[:60], "value": m.value, "source": src, "basis": m.basis}
        detail: dict[str, Any] = {}
        if m.previous is not None:
            detail["previous"] = m.previous
        if m.change_pct is not None:
            detail["change_pct"] = m.change_pct
        if fact_id:
            detail["fact"] = fact_id
        if m.note:
            row["valueText"] = m.note[:300]
        if detail:
            row["detail"] = detail
        out.append(row)
    return out


def as_dicts(items: Sequence[BaseModel]) -> list[dict[str, Any]]:
    return [i.model_dump(mode="json") for i in items]
