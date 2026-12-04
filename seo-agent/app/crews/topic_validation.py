"""Topic validation crew (D-162): checks one topic before it is planned for the editorial calendar.

One agent, the **topic reviewer**, reads the topic's evidence and the context topic_validation_flow gathered for it
(passages of the site's published articles, the articles that may already cover its keyword, and, when the repo index
is configured, passages of the author's own repositories) and decides:

- premise: are the things the topic names real, and does it describe them correctly? A claim about the author's own
  systems must match the repositories (they are the source of truth when an article says otherwise);
- substance: does it need a full article, or a section of an existing one?
- verdict: valid (a new article), update_existing (an existing article should answer it: which one, which section) or
  reject.

Its tools are read-only: the site's search and articles, and allowlisted official documentation. It writes nothing: the
flow turns the review into an outcome with code rules (app/flows/topic_validation.py) and the web app stores it.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from ..config import Settings
from ..llm import Llm
from ..tools import ToolContext, data_block
from . import config as crew_config
from .common import AgentDef, CrewRun, build_agents, make_crew, run_crew
from .config import CrewDef, TaskDef
from .promotion import parse_output

PROMPT_VERSION = "topic-validation-crew-v1"
OUTPUT_TOKENS = 4000  # one JSON review

AGENTS = [
    AgentDef(
        "reviewer",
        "Topic reviewer",
        "Decide whether a topic deserves a new article on this site, an update of an existing article, or nothing, and check that its premise is true.",
        "You are the editor who stops weak articles before anyone writes them, for a one-person engineering publication (DevOps, cloud, Kubernetes, platform and AI engineering). You check that what a topic names exists and is what it says, that a claim about the author's own systems matches the author's repositories, and that the site does not already answer it. You never invent a fact, a version, a quote or a source.",
        ["vector_search", "read_article", "fetch_allowlisted_docs"],
        OUTPUT_TOKENS,
    ),
]

REVIEW_TASK = (
    "Review the topic in the topic block before it is planned. The context block has: site_articles (passages of this "
    "site's published articles on the topic, with their paths), overlaps (published articles that may already cover its "
    "keyword, and why) and repo_facts (passages of the author's own repositories: how the author's systems run today; "
    "empty when not available).\n"
    "Decide:\n"
    "- premise: true when the things the topic names exist and it describes them correctly; false when a claim in it is "
    "wrong; unclear when you could not check. Two things that are not alternatives compared with each other is not false: "
    "say so in the reason and let the article explain it. A claim about the author's own setup must match repo_facts; "
    "when repo_facts contradict a site article, the repositories are right and the article is out of date.\n"
    "- substance: article when the topic needs a full article; section when a paragraph or a section answers it.\n"
    "- verdict: valid (a new article is worth writing), update_existing (an existing article of this site should answer "
    "it instead: give its path from site_articles or overlaps, and the heading of the section to add or change), or "
    "reject (the premise is false, or nothing worth writing is left).\n"
    "Use read_article before you say an article already answers the topic. Use fetch_allowlisted_docs to check a product, "
    "version or feature the topic names against its official documentation or release notes.\n"
    "- facts_for_writer: up to 8 short facts you confirmed, each ending with its source (a URL, a site path or a "
    "repository path). caveats: up to 8 things the writer must not claim, or must check first.\n"
    "- reason: one or two plain sentences for the site owner."
)
REVIEW_CONTRACT = (
    'Return one JSON object: {"verdict": "valid" | "update_existing" | "reject", "premise": "true" | "false" | "unclear", '
    '"premise_note": "...", "substance": "article" | "section", "existing_path": "/blog/..." or "", "section_heading": "..." or "", '
    '"reason": "...", "facts_for_writer": ["..."], "caveats": ["..."]} and nothing else.'
)

CREW = CrewDef(
    crew="topic_validation",
    label="Topic validation crew",
    description="One reviewer: checks a selected topic before it is planned (is its premise true, does it need a new article, or should an existing article answer it) from the site's articles, the author's repositories and official documentation.",
    prompt_version=PROMPT_VERSION,
    agents=tuple(AGENTS),
    tasks=(TaskDef("review", "reviewer", "Review a topic", REVIEW_TASK, "One JSON object with the verdict, premise, substance, reason, facts and caveats.", contract="Then the review JSON contract, the topic block and the context block."),),
    replay=(),
    default_models="draft",
)


class TopicReview(BaseModel):
    """The reviewer's answer. Plain strings, checked by the flow's rules: an unknown verdict holds the topic."""

    model_config = ConfigDict(extra="ignore")
    verdict: str = ""
    premise: str = "unclear"
    premise_note: str = ""
    substance: str = "article"
    existing_path: str = ""
    section_heading: str = ""
    reason: str = ""
    facts_for_writer: list[str] = Field(default_factory=list)
    caveats: list[str] = Field(default_factory=list)


@dataclass
class ReviewResult:
    review: TopicReview | None
    status: str
    reason: str | None
    tokens: int
    cost_usd: float
    fetched: list[str] = field(default_factory=list)  # documentation pages the reviewer read (fetched, not refused)


class TopicValidationCrew:
    def __init__(self, settings: Settings, llm: Llm, web: Any, retriever: Any):
        self.settings, self.llm, self.web, self.retriever = settings, llm, web, retriever

    async def review(self, topic: dict[str, Any], context: dict[str, Any]) -> ReviewResult:
        """`topic`: the web app's topic (POST /editorial/validation/topics); `context`: what the flow gathered for it."""
        from crewai import Task

        fetched: list[str] = []
        ctx = ToolContext(self.web, self.retriever, self.settings.docs_allowlist, on_source=lambda url, _title: fetched.append(url))
        cfg = await crew_config.load("topic_validation", self.web)

        def build(loop: asyncio.AbstractEventLoop, run: CrewRun) -> tuple[Any, list[Any]]:
            agents = build_agents(cfg.agents(("reviewer",)), self.settings, self.llm, loop, run, ctx, draft_id=None, purpose="crew", prompt_version=cfg.prompt_version, crew="topic_validation")
            blocks = "\n\n".join([data_block("topic", topic), data_block("context", context)])
            task = Task(description=f"{cfg.instructions('review')}\n{REVIEW_CONTRACT}\n\n{blocks}", expected_output=cfg.expected_output("review"), agent=agents["reviewer"], output_pydantic=TopicReview)
            return make_crew(agents, [task], self.settings), [task]

        o = await run_crew("topic_validation", build, self.settings, ctx)
        parsed = parse_output(o.output, TopicReview)
        status, reason = o.status, o.reason
        if parsed is None and status == "completed":
            status, reason = "incomplete", "the reviewer's output did not match the schema"
        return ReviewResult(parsed, status, reason, o.tokens, o.cost_usd, list(dict.fromkeys(fetched)))
