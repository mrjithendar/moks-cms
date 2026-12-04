"""Editorial planning crew (D-151): plans the topics the ranking selected, for the editorial calendar.

One tool-less agent, the **planner**: for each selected topic it proposes the article's title, primary and secondary
keywords, search intent, audience, angle, outline, a content-gap note and why it is an SEO opportunity, from the
topic's own evidence only (its sources, measurements, keyword metrics and the closest article on the site). It cannot
fetch, search or write anywhere; the web app checks the answer against its schema and creates the calendar entries.
Research and writing are the Editorial crew's (new_article_flow), later.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from ..config import Settings
from ..llm import Llm
from ..tools import ToolContext, data_block
from . import config as crew_config
from .common import AgentDef, CrewRun, build_agents, make_crew, run_crew
from .config import CrewDef, TaskDef
from .promotion import parse_output

PROMPT_VERSION = "editorial-planning-crew-v1"
OUTPUT_TOKENS = 6000  # one JSON object with up to ten short plans

AGENTS = [
    AgentDef(
        "planner",
        "Editorial planner",
        "Turn each selected topic into a precise, honest article plan a reader searching for it would want, backed only by the topic's evidence.",
        "You plan articles for a one-person engineering publication (DevOps, cloud, Kubernetes, platform and AI engineering). You pick the angle a practitioner needs, you never promise what the evidence does not support, and you never invent a statistic, a version, a quote or a source.",
        [],
        OUTPUT_TOKENS,
    ),
]

PLAN_TASK = (
    "Plan one article for EACH topic in the topics block.\n"
    "Rules:\n"
    "- Use only the topic's own data: its title, summary, sources, signals, keyword_metrics and site_match. Never invent a fact, number, version or quote.\n"
    "- title: at most 70 characters, specific, no clickbait. For time-sensitive news say what happened; for evergreen topics say what the reader will be able to do.\n"
    "- primary_keyword: the query the article should rank for (prefer one from keyword_metrics or the topic's keywords). secondary_keywords: up to 8 close variants or sub-questions.\n"
    "- intent: one of how-to, explainer, comparison, troubleshooting, reference, news.\n"
    "- outline: 4 to 8 section headings in reading order. For news include what changed, why it matters, who is affected and what to do now, and say which claims still need confirmation.\n"
    "- gap_analysis: one or two sentences on what existing coverage misses (use site_match: when the site already has a close article, say how this one differs or that it should update it).\n"
    "- seo_opportunity: one or two sentences on why this is worth publishing now, citing the measurements given (search volume, difficulty, trend growth, engagement, news sources).\n"
    "- category: one of the category slugs in the categories block, or null."
)
PLAN_CONTRACT = (
    'Return one JSON object: {"plans": [{"id": "<topic id>", "title": "...", "primary_keyword": "...", "secondary_keywords": ["..."], '
    '"intent": "...", "audience": "...", "angle": "...", "outline": ["..."], "gap_analysis": "...", "seo_opportunity": "...", "category": "..." or null}]} and nothing else.'
)

CREW = CrewDef(
    crew="planning",
    label="Editorial planning crew",
    description="One tool-less planner: turns each topic the ranking selected into an article plan (title, keywords, intent, outline, gap and SEO opportunity) from the topic's own evidence.",
    prompt_version=PROMPT_VERSION,
    agents=tuple(AGENTS),
    tasks=(TaskDef("plan", "planner", "Plan selected topics", PLAN_TASK, 'One JSON object {"plans": [...]} with one plan per topic.', contract="Then the plans JSON contract, the topics block and the categories block."),),
    replay=("editorial_selection_flow",),
    default_models="draft",
)


class TopicPlan(BaseModel):
    model_config = ConfigDict(extra="ignore")
    id: str
    title: str
    primary_keyword: str = ""
    secondary_keywords: list[str] = Field(default_factory=list)
    intent: str = ""
    audience: str = ""
    angle: str = ""
    outline: list[str] = Field(default_factory=list)
    gap_analysis: str = ""
    seo_opportunity: str = ""
    category: str | None = None


class TopicPlans(BaseModel):
    model_config = ConfigDict(extra="ignore")
    plans: list[TopicPlan] = Field(default_factory=list)


@dataclass
class PlanningResult:
    plans: dict[str, dict[str, Any]]
    status: str
    reason: str | None
    tokens: int
    cost_usd: float


def _clean(p: TopicPlan, categories: set[str]) -> dict[str, Any]:
    return {
        "title": p.title.strip()[:200],
        "primaryKeyword": p.primary_keyword.strip()[:120],
        "secondaryKeywords": [k.strip()[:120] for k in p.secondary_keywords if k.strip()][:15],
        "intent": p.intent.strip()[:40],
        "audience": p.audience.strip()[:300],
        "angle": p.angle.strip()[:1000],
        "outline": [h.strip()[:200] for h in p.outline if h.strip()][:20],
        "gapAnalysis": p.gap_analysis.strip()[:1500],
        "seoOpportunity": p.seo_opportunity.strip()[:1500],
        "category": p.category if p.category in categories else None,
    }


class PlanningCrew:
    def __init__(self, settings: Settings, llm: Llm, web: Any, retriever: Any):
        self.settings, self.llm, self.web, self.retriever = settings, llm, web, retriever

    async def plan(self, topics: list[dict[str, Any]], categories: list[str]) -> PlanningResult:
        """`topics`: the web app's selected topics (POST /editorial/ranking/score). Returns plans by topic id."""
        from crewai import Task

        if not topics:
            return PlanningResult({}, "completed", "nothing to plan", 0, 0.0)
        ctx = ToolContext(self.web, self.retriever, self.settings.docs_allowlist)
        cfg = await crew_config.load("planning", self.web)

        def build(loop: asyncio.AbstractEventLoop, run: CrewRun) -> tuple[Any, list[Any]]:
            agents = build_agents(cfg.agents(("planner",)), self.settings, self.llm, loop, run, ctx, draft_id=None, purpose="crew", prompt_version=cfg.prompt_version, crew="planning")
            blocks = "\n\n".join([data_block("topics", topics), data_block("categories", categories)])
            task = Task(description=f"{cfg.instructions('plan')}\n{PLAN_CONTRACT}\n\n{blocks}", expected_output=cfg.expected_output("plan"), agent=agents["planner"], output_pydantic=TopicPlans)
            return make_crew(agents, [task], self.settings), [task]

        o = await run_crew("planning", build, self.settings, ctx)
        parsed = parse_output(o.output, TopicPlans)
        wanted = {str(t.get("id")) for t in topics}
        cats = set(categories)
        plans = {p.id: _clean(p, cats) for p in (parsed.plans if parsed else []) if p.id in wanted and len(p.title.strip()) >= 5}
        status, reason = o.status, o.reason
        if parsed is None and status == "completed":
            status, reason = "incomplete", "the planner's output did not match the schema"
        return PlanningResult(plans, status, reason, o.tokens, o.cost_usd)


def fallback_plan(topic: dict[str, Any]) -> dict[str, Any]:
    """A plan without the crew (it failed or returned nothing for this topic): the topic's own words, marked as such."""
    keywords = [str(k) for k in topic.get("keywords") or [] if k][:9]
    metrics = sorted(topic.get("keywordMetrics") or [], key=lambda m: -(m.get("searchVolume") or -1))
    primary = str(metrics[0]["query"]) if metrics else (keywords[0] if keywords else "")
    title = str(topic.get("title") or "").replace("#", "").strip()
    return {
        "title": (title if len(title) >= 5 else f"Topic: {title}")[:200],
        "primaryKeyword": primary[:120],
        "secondaryKeywords": [k for k in keywords if k != primary][:8],
        "intent": str(topic.get("intent") or ""),
        "outline": [],
        "gapAnalysis": "",
        "seoOpportunity": str(topic.get("explanation") or "")[:1500],
        "category": topic.get("category"),
    }
