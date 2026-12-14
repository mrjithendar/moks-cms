"""Agent skills (D-96, docs/seo/CREWS.md "Skills"): guidance each crew agent gets in its system prompt.

Where they come from: the web app (AI room → Skills; moks-cms/src/lib/seo-agent/skills.ts) serves the enabled
skills at GET /internal/seo-agent/skills: the shipped defaults (which an admin may have edited) and the admin's own.
`run_crew` reads them once per run (`fetch`) and `build_agents` gives each agent the ones that match it (`select`).

Which skills a run gets is decided here, in code, never by the model. A skill names its agents ("optimization.editor",
or "news.*" for a whole crew) and, optionally, tags: without tags it applies to every run of its agents; with tags,
when the run has any one of them. Each crew derives its run's tags from the ML and Search Console signals it already
carries (`editorial_tags`, `optimization_tags`, `news_tags`, `report_tags`): the brief's intent (the editorial idea's,
or the ML intent model's for the item's queries), the calendar item's source, the recommendation categories, the news
classifier's topics, the report's period.

The Editorial crew's agents ("editorial.*", RETIRED_AGENTS) were removed with new_article_flow (D-197). Since D-284 its
agents have successors (SUCCESSORS): the Editorial Researcher and Content Writer of content_research_agent_flow and
draft_topic_flow get the skills that name "editorial.researcher" / "editorial.writer" (or "editorial.*"), and those
flows send the editorial tags again (`editorial_tags`). Since D-287 the reviewer's go to the Editorial Quality Reviewer
(editorial_intelligence.quality_reviewer, editorial_quality_flow) and the SEO editor's to the SEO Strategist
(editorial_intelligence.seo_strategist, seo_strategist_flow); a tagged skill still needs its tags on that run.

Skills are passed to CrewAI already activated (INSTRUCTIONS level), so CrewAI renders their full text into the agent's
system prompt, which ClaudeCrewLLM sends as the cached system block. That means no `load_skill` tool: it would sit
outside the tool allowlist (build_tools) and the model could skip a skill. Registry refs (@org/name) are never used:
they download skills from CrewAI's platform at run time.

Failure: the web app unreachable or slow (FETCH_TIMEOUT_S) → the run goes on without skills (crew_skills_unavailable).

The skill registry (D-177, app/skill_registry, docs/seo/SKILLS.md) adds versioned SKILL.md packages that ship with the
code: `run_crew` puts its skills for the run in front of these (source "registry", agents = the crew agents its
assignments bind), so `select` below gives every agent both kinds, under the same per-agent limits.
"""

from __future__ import annotations

import asyncio
import logging
import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

log = logging.getLogger("seo_agent.crews")

# The agents of crews removed from the code (D-197: the Editorial crew). Skills may still name them (the web app's
# defaults and an admin's own); no run has them, so such a skill reaches nobody.
RETIRED_AGENTS: dict[str, tuple[str, ...]] = {"editorial": ("researcher", "writer", "reviewer", "seo_editor")}
# D-284: the agent that does a retired agent's job now ("<crew>.<agent>" → the retired ref). A skill that names the
# retired agent (or "editorial.*") applies to its successor, so the shipped and admin skills for the old crew work
# without being moved or retagged.
# D-287 (KAN-135): the reviewer → the Editorial Quality Reviewer, the SEO editor → the SEO Strategist.
SUCCESSORS: dict[str, str] = {
    "editorial_intelligence.researcher": "editorial.researcher",
    "editorial_intelligence.writer": "editorial.writer",
    "editorial_intelligence.quality_reviewer": "editorial.reviewer",
    "editorial_intelligence.seo_strategist": "editorial.seo_editor",
}

NAME_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
_BLOCK_RE = re.compile(r"</?\s*skill\b", re.I)
MAX_INSTRUCTIONS = 8000
MAX_PER_AGENT = 6
MAX_CHARS_PER_AGENT = 20_000  # ≈ 5k tokens of system prompt, cached after the first call of the run
FETCH_TIMEOUT_S = 10.0

SKILLS_RULE = (
    "Skills: the <skill> blocks in your instructions are the site owner's guidance for this kind of work; follow them. "
    "Where a skill differs from the task's own rules or required output format, the task wins."
)


@dataclass(frozen=True)
class AgentSkill:
    """One skill as a run sees it. `source` "admin": the web app's (D-96, version an integer, ref name@vN); "registry":
    a versioned package of app/skill_registry (D-177, semantic version, ref name@X.Y.Z, `sha256` of its files)."""

    name: str
    description: str
    instructions: str
    agents: tuple[str, ...]
    tags: tuple[str, ...] = ()
    version: int | str = 1
    source: str = "admin"
    sha256: str = ""

    @property
    def ref(self) -> str:
        return f"{self.name}@{self.version}" if self.source == "registry" else f"{self.name}@v{self.version}"

    def applies(self, crew: str, agent: str, tags: frozenset[str]) -> bool:
        refs = {f"{crew}.{agent}", f"{crew}.*"}
        if old := SUCCESSORS.get(f"{crew}.{agent}"):
            refs |= {old, f"{old.split('.', 1)[0]}.*"}
        if not refs.intersection(self.agents):
            return False
        return not self.tags or any(t in tags for t in self.tags)


def parse(rows: Iterable[Any]) -> list[AgentSkill]:
    """The web app's rows → skills. A malformed row is skipped, never fatal (the web app validates on save)."""
    out: list[AgentSkill] = []
    seen: set[str] = set()
    for r in rows:
        if not isinstance(r, Mapping):
            continue
        name = str(r.get("name") or "")
        description = str(r.get("description") or "").strip()
        instructions = str(r.get("instructions") or "").strip()
        agents = tuple(a for a in (r.get("agents") or []) if isinstance(a, str) and a)
        if not NAME_RE.match(name) or len(name) > 64 or name in seen or not description or not instructions or not agents:
            continue
        if _BLOCK_RE.search(instructions) or _BLOCK_RE.search(description):  # the <skill> block boundary stays ours
            continue
        try:
            version = int(r.get("version") or 1)
        except (TypeError, ValueError):
            version = 1
        seen.add(name)
        tags = tuple(t.lower() for t in (r.get("tags") or []) if isinstance(t, str) and t)
        out.append(AgentSkill(name, description[:1024], instructions[:MAX_INSTRUCTIONS], agents, tags, version))
    return out


async def fetch(web: Any, timeout_s: float = FETCH_TIMEOUT_S) -> list[AgentSkill]:
    """The enabled skills from the web app; [] when it has none, cannot be reached or answers too slowly."""
    get = getattr(web, "agent_skills", None)
    if get is None:
        return []
    try:
        rows = await asyncio.wait_for(get(), timeout=timeout_s)
    except Exception as e:  # skills improve a run; their absence never fails it (CancelledError still propagates)
        log.warning("agent skills unavailable; the crew runs without them", extra={"event": "crew_skills_unavailable", "error": type(e).__name__})
        return []
    return parse(rows or [])


def select(skills: Iterable[AgentSkill], crew: str, agent: str, tags: frozenset[str]) -> list[AgentSkill]:
    """The skills for one agent of one run, in the web app's order (defaults first), within the per-agent caps."""
    chosen: list[AgentSkill] = []
    total = 0
    for s in skills:
        if not s.applies(crew, agent, tags):
            continue
        if len(chosen) >= MAX_PER_AGENT or total + len(s.instructions) > MAX_CHARS_PER_AGENT:
            log.warning("agent skill left out: per-agent limit", extra={"event": "crew_skill_skipped", "crew": crew, "agent": agent, "skill": s.name})
            continue
        chosen.append(s)
        total += len(s.instructions)
    return chosen


def to_crewai(skills: list[AgentSkill]) -> list[Any]:
    """CrewAI Skill objects at INSTRUCTIONS level: rendered in full into the system prompt, no loader tool."""
    if not skills:
        return []
    from crewai.skills.models import INSTRUCTIONS, Skill, SkillFrontmatter

    return [Skill(frontmatter=SkillFrontmatter(name=s.name, description=s.description), instructions=s.instructions, path=Path("/seo-agent-skills") / s.name, disclosure_level=INSTRUCTIONS) for s in skills]


# --- a run's tags, from the signals each crew already has ---------------------------------------------------------------


def _v(value: Any) -> str:
    """A tag value as the web app validates it: lowercase letters, digits, '_', '.', '-'."""
    return re.sub(r"[^a-z0-9_.-]+", "-", str(value).strip().lower()).strip("-")[:61]


_INTENT_ALIASES = {"how-to": "how-to", "howto": "how-to", "how to": "how-to", "tutorial": "how-to"}
_EXPLAIN_RE = re.compile(r"^\s*(what|why)\b", re.I)
# The brief sources that sourceOf (D-283) shows as "ai": skills may name them (source:ask, source:promotion).
AI_SOURCES = ("ask", "promotion")  # = AI_SOURCE_KEYS in src/lib/editorial/source-sql.ts
MANY_QUERIES = 3  # queries:many: the threshold the Editorial crew used before D-197 (editorial_tags, ≥ 3)


def editorial_tags(brief: Mapping[str, Any], *, revise: bool = False) -> set[str]:
    """The tags of a drafting run (content_research_agent_flow, draft_topic_flow; D-284, as the Editorial crew had them
    before D-197):
    - intent:<…>: the brief's intent (the web app fills in the ML intent model's for an item without one); the model's
      "informational" also gives intent:explainer (main query or title starts with what/why) or intent:how-to;
    - source:<…>: the calendar item's source by the one rule the Calendar shows (`calendarSource`, sourceOf in
      src/lib/seo-intel/calendar.ts, D-283), plus the brief's own source when it is more specific (ask, promotion:
      both are "ai" by that rule), so skills tagged either way apply;
    - queries:many: MANY_QUERIES or more supporting queries;
    - revise: an Improve or a Regenerate (the run has a person's feedback)."""
    tags: set[str] = set()
    raw = str(brief.get("intent") or "").strip().lower()
    intent = _INTENT_ALIASES.get(raw, _v(raw))
    queries = [str(q).strip() for q in (brief.get("supportingQueries") or []) if str(q).strip()]
    if intent:
        tags.add(f"intent:{intent}")
        if intent == "informational":
            # The ML intent model does not split "how to do X" from "what is X"; the main query (or title) does.
            main = queries[0] if queries else str(brief.get("title") or "")
            tags.add("intent:explainer" if _EXPLAIN_RE.match(main) else "intent:how-to")
    raw_source = _v(brief.get("source") or "")
    source = _v(brief.get("calendarSource") or "") or raw_source  # an older web app sends no calendarSource
    if source:
        tags.add(f"source:{source}")
    if raw_source in AI_SOURCES:
        tags.add(f"source:{raw_source}")
    if len(queries) >= MANY_QUERIES:
        tags.add("queries:many")
    if revise:
        tags.add("revise")
    return tags


def optimization_tags(recommendations: Iterable[Mapping[str, Any]]) -> set[str]:
    """category:<…> for every category of the recommendations being implemented."""
    tags: set[str] = set()
    for r in recommendations:
        for c in [r.get("category"), *(r.get("categories") or [])]:
            if c and _v(c):
                tags.add(f"category:{_v(c)}")
    return tags


_CVE_RE = re.compile(r"\bCVE-\d{4}-\d{4,}\b", re.I)
_VERSION_RE = re.compile(r"\bv?\d+\.\d+(?:\.\d+)?\b")
_RELEASE_RE = re.compile(r"\b(?:releases?|released|generally available|launch(?:es|ed)?)\b", re.I)


def news_tags(brief: Mapping[str, Any], items: Iterable[Mapping[str, Any]] = ()) -> set[str]:
    """mode:<single|digest>, topic:<slug> (the news classifier's topics for the cluster), cve (a CVE id in the story),
    release (a version number or a release word in a story title)."""
    tags = {f"mode:{_v(brief.get('mode') or 'single')}"}
    tags |= {f"topic:{_v(t)}" for t in (brief.get("topics") or []) if t and _v(t)}
    items = list(items)
    titles = [str(brief.get("title") or ""), *(str(s.get("title") or "") for s in (brief.get("digest_stories") or []) if isinstance(s, Mapping)), *(str(i.get("title") or "") for i in items)]
    texts = titles + [str(i.get("clean_text") or i.get("excerpt") or "")[:3000] for i in items]
    if any(_CVE_RE.search(t) for t in texts):
        tags.add("cve")
    if any(_VERSION_RE.search(t) or _RELEASE_RE.search(t) or re.search(r"\bGA\b", t) for t in titles):
        tags.add("release")
    return tags


def report_tags(report: Mapping[str, Any]) -> set[str]:
    """report:<weekly|monthly>."""
    return {f"report:{_v(report.get('type') or 'weekly')}"}
