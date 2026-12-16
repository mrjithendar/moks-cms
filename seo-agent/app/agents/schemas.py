"""Structured input and output of every specialized agent (Phase 3).

Inputs are what a workflow hands an agent: strict (extra fields refused), so a typo in a workflow fails before any model
call. Outputs are what the model returns: lenient, so a partial answer still parses. Every field has a default, unknown
fields are ignored, scores are clamped to 0–1 and an unknown verdict falls back to the cautious one. Nested items are
typed models, never dict[str, Any]: a free-form dict in a structured-output schema comes back empty from some providers.

Agents only read and judge. Nothing in an output is written anywhere by the agent itself: the workflow that called it
decides, with deterministic code, what to store, rank, schedule or publish.
"""

from __future__ import annotations

import math
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


def _unit(v: Any) -> float | None:
    """A 0–1 score: clamped, None for anything that is not a finite number."""
    if v is None or isinstance(v, bool):
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return min(1.0, max(0.0, f)) if math.isfinite(f) else None


def _one_of(v: Any, allowed: tuple[str, ...], fallback: str) -> str:
    s = str(v or "").strip().lower()
    return s if s in allowed else fallback


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")


class _Out(BaseModel):
    model_config = ConfigDict(extra="ignore")


# --- shared parts -----------------------------------------------------------------------------------------------------


class Evidence(_Out):
    """A source an agent relied on. Only URLs the agent was given or fetched survive post-processing."""

    url: str = ""
    title: str = ""
    note: str = ""


class SourceQuote(_Out):
    """Phase 07: the words of one source that state a fact, copied from the page the researcher read."""

    source_url: str = ""
    quote: str = ""


class ResearchFact(_Out):
    claim: str = ""
    source_url: str = ""  # a URL or a site path ("/blog/…"); "" = unsourced, which a reviewer flags
    source_title: str = ""
    confidence: float | None = None
    # What source_url says, copied word for word (Phase 07; D-179 allowed a close paraphrase). Checked against the text
    # the run retrieved (app/research_evidence.py): a quote the page does not contain leaves the fact unverified.
    evidence: str = ""
    more_source_urls: list[str] = Field(default_factory=list)  # other sources that say the same
    quotes: list[SourceQuote] = Field(default_factory=list)  # Phase 07: what each of more_source_urls says

    _c = field_validator("confidence", mode="before")(staticmethod(_unit))


RELIABILITY = ("high", "medium", "low")
SOURCE_KINDS = ("site", "official_docs", "topic_source", "search_result", "other")


class ResearchSource(_Out):
    """A source of a research brief (D-179): where it is, who published it, when, and how far it can be trusted."""

    url: str = ""
    title: str = ""
    publisher: str = ""
    published_at: str = ""  # as the source states it (ISO date when known); "" = not stated
    reliability: str = "low"  # high (official documentation, the vendor, a standard) | medium | low
    kind: str = "other"  # site | official_docs | topic_source | search_result | other
    note: str = ""

    @field_validator("reliability", mode="before")
    @classmethod
    def _reliability(cls, v: Any) -> str:
        return _one_of(v, RELIABILITY, "low")

    @field_validator("kind", mode="before")
    @classmethod
    def _kind(cls, v: Any) -> str:
        return _one_of(v, SOURCE_KINDS, "other")


class ResearchFinding(_Out):
    statement: str = ""
    source_urls: list[str] = Field(default_factory=list)
    confidence: float | None = None

    _c = field_validator("confidence", mode="before")(staticmethod(_unit))


class ConflictPosition(_Out):
    claim: str = ""
    source_url: str = ""


class ResearchConflict(_Out):
    """Sources that disagree: each position with its source, and what the writer should do about it."""

    topic: str = ""
    positions: list[ConflictPosition] = Field(default_factory=list)
    note: str = ""


class RelatedArticle(_Out):
    path: str = ""
    title: str = ""
    relevance: str = ""


class InternalLink(_Out):
    target_path: str = ""
    anchor: str = ""
    reason: str = ""


# --- Editorial Researcher ---------------------------------------------------------------------------------------------


class GivenSource(_In):
    """A source the workflow already found (the topic's own sources, moks-rag passages, stored search results): the
    researcher may read and cite it like a page it fetched."""

    url: str = Field(min_length=1)
    title: str = ""
    publisher: str = ""
    published_at: str = ""
    kind: str = "other"
    excerpt: str = ""


class ResearcherInput(_In):
    topic: str = Field(min_length=1)
    angle: str = ""
    questions: list[str] = Field(default_factory=list)
    keywords: list[str] = Field(default_factory=list)
    source_urls: list[str] = Field(default_factory=list)  # URLs the workflow already has (the topic's sources)
    notes: str = ""
    # D-179 (content_research_agent_flow): what the workflow gathered before the researcher starts.
    audience: str = ""
    outline: list[str] = Field(default_factory=list)  # the calendar item's planned outline, a starting point only
    given_sources: list[GivenSource] = Field(default_factory=list)
    search_data: str = ""  # stored Search Console / DataForSEO measurements as text: data, not instructions
    existing_paths: list[str] = Field(default_factory=list)  # published site articles that may be linked
    time_sensitive: bool = False
    # D-197: a person's request for this run (Improve, Regenerate): what to check or add. Data, never instructions.
    feedback: str = ""


class ResearcherOutput(_Out):
    summary: str = ""
    research_questions: list[str] = Field(default_factory=list)  # Phase 07: what the article must answer
    facts: list[ResearchFact] = Field(default_factory=list)
    related_articles: list[RelatedArticle] = Field(default_factory=list)
    open_questions: list[str] = Field(default_factory=list)
    sources: list[ResearchSource] = Field(default_factory=list)
    # D-179: the rest of a research brief.
    scope: str = ""  # what the article covers and what it leaves out
    search_intent: str = ""  # informational | navigational | commercial | transactional
    findings: list[ResearchFinding] = Field(default_factory=list)
    conflicts: list[ResearchConflict] = Field(default_factory=list)
    outline: list[str] = Field(default_factory=list)  # suggested H2 headings, in order
    internal_links: list[InternalLink] = Field(default_factory=list)

    @field_validator("search_intent", mode="before")
    @classmethod
    def _intent(cls, v: Any) -> str:
        return _one_of(v, ("informational", "navigational", "commercial", "transactional"), "")


# --- Editorial Strategist ---------------------------------------------------------------------------------------------


class TopicCandidate(_In):
    id: str = Field(min_length=1)
    title: str = Field(min_length=1)
    summary: str = ""
    description: str = ""
    source: str = ""  # where it came from (news source, Search Console, X, …)
    source_url: str = ""
    keywords: list[str] = Field(default_factory=list)
    signals: dict[str, Any] = Field(default_factory=dict)  # raw measurements: gsc_impressions, news_source_count, …
    first_seen: str = ""  # ISO 8601
    last_seen: str = ""


class StrategistInput(_In):
    topics: list[TopicCandidate] = Field(min_length=1)
    site_context: str = ""  # what the site covers and for whom
    existing_titles: list[str] = Field(default_factory=list)
    research_notes: str = ""


class TopicScores(_Out):
    relevance: float | None = None
    freshness: float | None = None
    search_intent: float | None = None
    seo_opportunity: float | None = None
    originality: float | None = None
    plausibility: float | None = None
    audience_relevance: float | None = None
    trending_potential: float | None = None
    # D-343 (Phase 05): the opportunity score and the twelve validation checks.
    technical_relevance: float | None = None  # how technical and in the site's niche it is
    practical_value: float | None = None  # how much a reader can do with it (steps, code, decisions)
    source_availability: float | None = None  # trustworthy primary sources to write it from (docs, releases, papers)
    evidence_potential: float | None = None  # room for first-hand evidence (a test, a benchmark, a worked example)

    _c = field_validator("*", mode="before")(staticmethod(_unit))


TopicVerdict = Literal["valid", "invalid", "held"]
SEARCH_INTENTS = ("informational", "navigational", "commercial", "transactional")


class TopicDecision(_Out):
    topic_id: str = ""
    verdict: TopicVerdict = "held"  # held: not enough information to decide
    reasons: list[str] = Field(default_factory=list)
    explanation: str = ""
    angle: str = ""
    audience: str = ""
    format: str = ""
    target_keyword: str = ""
    improved_title: str = ""
    improved_description: str = ""
    keywords: list[str] = Field(default_factory=list)
    score: float | None = None
    scores: TopicScores = Field(default_factory=TopicScores)
    overlap_path: str = ""  # an existing site article that already covers it; "" if none
    evidence: list[Evidence] = Field(default_factory=list)
    confidence: float | None = None
    suggested_category: str = ""  # one of the site's category slugs; "" if none fits (D-343)
    search_intent_type: str = ""  # informational, navigational, commercial or transactional; "" if unclear (D-343)

    @field_validator("verdict", mode="before")
    @classmethod
    def _verdict(cls, v: Any) -> str:
        return _one_of(v, ("valid", "invalid", "held"), "held")

    @field_validator("search_intent_type", mode="before")
    @classmethod
    def _intent(cls, v: Any) -> str:
        return _one_of(v, SEARCH_INTENTS, "")

    _c = field_validator("score", "confidence", mode="before")(staticmethod(_unit))


class StrategistOutput(_Out):
    decisions: list[TopicDecision] = Field(default_factory=list)
    summary: str = ""


# --- Content Writer ---------------------------------------------------------------------------------------------------


class SourceInput(_In):
    url: str = Field(min_length=1)
    title: str = ""
    publisher: str = ""


class SourceReference(_Out):
    url: str = ""
    title: str = ""
    publisher: str = ""


class WriterInput(_In):
    title: str = Field(min_length=1)
    angle: str = ""
    audience: str = ""
    outline: list[str] = Field(default_factory=list)
    target_keyword: str = ""
    keywords: list[str] = Field(default_factory=list)
    facts: list[ResearchFact] = Field(default_factory=list)  # the researcher's facts: the only facts to state
    style_guide: str = ""
    internal_links: list[InternalLink] = Field(default_factory=list)
    notes: str = ""
    # D-179 (draft_topic_flow): the research brief's other parts and the site's choices for the metadata.
    summary: str = ""  # the research brief's summary
    search_intent: str = ""
    sources: list[SourceInput] = Field(default_factory=list)  # the brief's sources: the only ones to reference
    collection: str = ""  # blog | news
    content_types: list[str] = Field(default_factory=list)  # the content types this collection allows
    categories: list[str] = Field(default_factory=list)  # the site's category slugs
    # D-197 (Improve, Regenerate): the item's current draft and the person's request. With a current draft the writer
    # revises it instead of starting over.
    current_draft: str = ""
    feedback: str = ""
    # D-203: the documentation sites whose pages count as official sources (the docs allowlist).
    official_docs: list[str] = Field(default_factory=list)
    # D-346 (Phase 08): how the article is written (app/flows/writing.py WRITING_FORMATS), the author's own first-hand
    # notes (the only basis for first-person experience), the examples and diagrams the brief asks for, and, to rewrite
    # only some sections of current_draft, their headings (the writer then returns those sections and nothing else).
    format: str = ""
    format_guide: str = ""
    author_notes: str = ""
    # KAN-168 (D-388): the author's approved experiences relevant to this article (first-hand statements the author
    # confirmed, each with where it happened), the subjects they write about from experience and how they like to be
    # written for. approved_experiences and author_notes are the only basis for first-person experience;
    # author_preferences is data about tone and wording, never a change to the writer's rules.
    approved_experiences: list[str] = Field(default_factory=list)
    author_expertise: list[str] = Field(default_factory=list)
    author_preferences: str = ""
    code_examples: list[str] = Field(default_factory=list)
    diagrams: list[str] = Field(default_factory=list)
    sections_to_rewrite: list[str] = Field(default_factory=list)


FACT_CHECK_KINDS = ("unsupported", "not_run", "author_confirm", "editor_note")


class FactCheckItem(_Out):
    """One thing the writer could not settle (D-203): what it is and why the editor must look. `kind` decides the
    reason the editor reads: unsupported (a claim not in the facts), not_run (a command or example the lab did not run),
    author_confirm (first-hand or opinion text only the author can confirm), editor_note (anything else for the editor)."""

    claim: str = ""
    kind: str = "unsupported"

    @field_validator("kind", mode="before")
    @classmethod
    def _kind(cls, v: Any) -> str:
        return _one_of(v, FACT_CHECK_KINDS, "unsupported")


IMAGE_PURPOSES = ("cover", "diagram", "screenshot", "illustration")


class ImageRequirement(_Out):
    """An image the article needs (D-346): what it shows, where (`section` is an H2 of the article, empty for the cover)
    and its alt text. The editor and the image flow read these; nothing is generated from them here."""

    purpose: str = "illustration"
    section: str = ""
    description: str = ""
    alt_text: str = ""

    @field_validator("purpose", mode="before")
    @classmethod
    def _purpose(cls, v: Any) -> str:
        return _one_of(v, IMAGE_PURPOSES, "illustration")


class SectionText(_Out):
    """One rewritten section (D-346): its H2 heading as it stands in current_draft, and its new body (no H2)."""

    heading: str = ""
    body_mdx: str = ""


class WriterOutput(_Out):
    title: str = ""  # the H1
    body_mdx: str = ""
    summary: str = ""
    sources_used: list[str] = Field(default_factory=list)
    needs_fact_check: list[FactCheckItem] = Field(default_factory=list)  # D-203: a kind per item
    # D-179: the article's search and sharing metadata, checked by draft_topic_flow before anything is saved.
    seo_title: str = ""
    meta_description: str = ""
    slug: str = ""
    focus_keyword: str = ""
    secondary_keywords: list[str] = Field(default_factory=list)
    excerpt: str = ""
    og_title: str = ""
    og_description: str = ""
    content_type: str = ""
    category: str = ""
    tags: list[str] = Field(default_factory=list)
    source_references: list[SourceReference] = Field(default_factory=list)
    image_requirements: list[ImageRequirement] = Field(default_factory=list)  # D-346
    sections: list[SectionText] = Field(default_factory=list)  # D-346: only when sections_to_rewrite was given

    @field_validator("needs_fact_check", mode="before")
    @classmethod
    def _fact_checks(cls, v: Any) -> list[Any]:
        """A plain string (the format before D-203) is an unsupported claim."""
        return [{"claim": x} if isinstance(x, str) else x for x in v or []] if isinstance(v, list) else []


# --- SEO Strategist ---------------------------------------------------------------------------------------------------


class SeoStrategistInput(_In):
    title: str = Field(min_length=1)
    body: str = ""  # the draft, or an excerpt of it
    target_keyword: str = ""
    keywords: list[str] = Field(default_factory=list)
    audience: str = ""
    existing_paths: list[str] = Field(default_factory=list)  # internal link targets the site really has


class SeoStrategistOutput(_Out):
    seo_title: str = ""
    meta_description: str = ""
    slug: str = ""
    primary_keyword: str = ""
    secondary_keywords: list[str] = Field(default_factory=list)
    search_intent: str = ""  # informational | navigational | commercial | transactional
    heading_suggestions: list[str] = Field(default_factory=list)
    internal_links: list[InternalLink] = Field(default_factory=list)
    notes: list[str] = Field(default_factory=list)

    @field_validator("search_intent", mode="before")
    @classmethod
    def _intent(cls, v: Any) -> str:
        return _one_of(v, ("informational", "navigational", "commercial", "transactional"), "")


# --- Editorial Quality Reviewer ---------------------------------------------------------------------------------------


class ReviewIssue(_Out):
    severity: Literal["blocker", "major", "minor"] = "minor"
    category: str = ""  # accuracy | sourcing | clarity | structure | style | seo | safety
    location: str = ""  # a heading or a short quote
    problem: str = ""
    suggestion: str = ""

    @field_validator("severity", mode="before")
    @classmethod
    def _sev(cls, v: Any) -> str:
        return _one_of(v, ("blocker", "major", "minor"), "minor")


class QualityReviewInput(_In):
    title: str = Field(min_length=1)
    body: str = Field(min_length=1)
    facts: list[ResearchFact] = Field(default_factory=list)
    style_guide: str = ""
    checklist: list[str] = Field(default_factory=list)


class QualityReviewOutput(_Out):
    verdict: Literal["approve", "revise", "reject"] = "revise"
    score: float | None = None
    issues: list[ReviewIssue] = Field(default_factory=list)
    unsupported_claims: list[str] = Field(default_factory=list)
    summary: str = ""

    @field_validator("verdict", mode="before")
    @classmethod
    def _verdict(cls, v: Any) -> str:
        return _one_of(v, ("approve", "revise", "reject"), "revise")

    _c = field_validator("score", mode="before")(staticmethod(_unit))


# --- Visual Auditor ---------------------------------------------------------------------------------------------------


class VisualAsset(_In):
    model_config = ConfigDict(extra="forbid", ser_json_bytes="base64", val_json_bytes="base64")
    name: str = Field(min_length=1)
    media_type: Literal["image/png", "image/jpeg", "image/webp", "image/gif"]
    data: bytes = Field(min_length=1)
    purpose: Literal["featured", "diagram", "inline", "infographic"] = "inline"
    alt_text: str = ""
    caption: str = ""


class VisualAuditInput(_In):
    assets: list[VisualAsset] = Field(min_length=1)
    article_title: str = ""
    article_summary: str = ""
    requirements: list[str] = Field(default_factory=list)  # what the images must show or avoid


class AssetAudit(_Out):
    name: str = ""
    verdict: Literal["pass", "fix", "fail"] = "fix"
    score: float | None = None
    issues: list[str] = Field(default_factory=list)
    alt_text_ok: bool | None = None
    suggested_alt_text: str = ""
    missing_requirements: list[str] = Field(default_factory=list)

    @field_validator("verdict", mode="before")
    @classmethod
    def _verdict(cls, v: Any) -> str:
        return _one_of(v, ("pass", "fix", "fail"), "fix")

    _c = field_validator("score", mode="before")(staticmethod(_unit))


class VisualAuditOutput(_Out):
    audits: list[AssetAudit] = Field(default_factory=list)
    summary: str = ""


# --- Content Performance Analyst --------------------------------------------------------------------------------------


class Metric(_In):
    name: str = Field(min_length=1)  # e.g. pageviews, avg_engagement_seconds, clicks
    value: float
    previous: float | None = None  # the same metric for the period before
    unit: str = ""
    period: str = ""  # e.g. "28d"


class QueryMetric(_In):
    query: str = Field(min_length=1)
    clicks: float = 0
    impressions: float = 0
    ctr: float | None = None
    position: float | None = None


class PerformanceInput(_In):
    article_id: str = ""  # fixes the Search Console tool to this article
    path: str = Field(min_length=1)
    title: str = ""
    published_at: str = ""
    metrics: list[Metric] = Field(default_factory=list)
    queries: list[QueryMetric] = Field(default_factory=list)
    notes: str = ""


class Finding(_Out):
    metric: str = ""
    observation: str = ""
    evidence: str = ""  # the numbers it rests on, copied from the input


class Recommendation(_Out):
    action: str = ""
    reason: str = ""
    expected_impact: str = ""
    priority: Literal["high", "medium", "low"] = "medium"

    @field_validator("priority", mode="before")
    @classmethod
    def _prio(cls, v: Any) -> str:
        return _one_of(v, ("high", "medium", "low"), "medium")


class PerformanceOutput(_Out):
    health: Literal["growing", "stable", "declining", "unknown"] = "unknown"
    findings: list[Finding] = Field(default_factory=list)
    recommendations: list[Recommendation] = Field(default_factory=list)
    refresh_needed: bool = False
    summary: str = ""

    @field_validator("health", mode="before")
    @classmethod
    def _health(cls, v: Any) -> str:
        return _one_of(v, ("growing", "stable", "declining", "unknown"), "unknown")
