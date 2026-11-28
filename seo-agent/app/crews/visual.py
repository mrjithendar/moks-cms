"""Visual Crew: images and short videos (docs/MEDIA_GENERATION.md, D-112). Run by image_generation_flow and
video_generation_flow (app/flows/media.py).

Four agents, each editable in the console (Crews → Visual crew), used only where they add something:

- **art_director** (task `brief`) and **prompt_engineer** (task `prompt`): a sequential CrewAI crew that turns the
  request (and the article it is for) into a brief and the prompt for the image or video model. A plain custom request
  with no article skips the art director: there is nothing to plan that the person did not say.
- **reviewer** (task `review`): looks at each generated image and says whether it matches the brief.
- **librarian** (task `metadata`): looks at the finished image and writes filename, title, alt text, caption,
  description and tags.

The reviewer and the librarian are single vision calls through the same LLM (LiteLLM), not CrewAI tasks: CrewAI's LLM
adapter carries text only, and they must look at the actual pixels. Their role, goal, backstory, instructions and
model still come from this crew's configuration. Alt text is written from the image, never from the prompt.

No agent has a tool: none can fetch, publish or write anywhere. The image model is not called here: the web app calls
LiteLLM's media API (moks-cms/src/lib/media-gen) when the flow asks.
"""

from __future__ import annotations

import base64
from dataclasses import dataclass
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from ..config import Settings
from ..llm import CallSpec, InvalidOutput, Llm, Refused
from ..llm_gateway import GatewayError
from ..runs import CURRENT_RUN_ID
from ..tools import ToolContext, data_block
from . import config as crew_config
from .common import UNTRUSTED, AgentDef, CrewRun, build_agents, make_crew, run_crew
from .config import CrewDef, Effective, TaskDef
from .promotion import parse_output

PROMPT_VERSION = "visual-crew-v1"

AGENTS = [
    AgentDef(
        "art_director",
        "Image brief agent",
        "Understand what the image is for and plan it: subject, audience, style, shape, composition and constraints.",
        "You art-direct images for an engineering publication. You plan from what the person asked and what the article actually says, choose one clear subject, and never plan text, logos, brand marks or real people.",
        [],
        2000,
    ),
    AgentDef(
        "prompt_engineer",
        "Prompt engineering agent",
        "Turn the brief into one precise generation prompt for the image or video model, and list what it must avoid.",
        "You write prompts for image and video models. You describe concrete visual things (subject, setting, composition, camera, lighting, colours, medium) in plain sentences, and you never ask for readable text.",
        [],
        2000,
    ),
    AgentDef(
        "reviewer",
        "Image quality review agent",
        "Decide whether a generated image matches the brief well enough to use.",
        "You check generated images strictly but fairly: missing elements, wrong composition, garbled shapes or text, extra limbs or broken objects, logos, and anything unsafe. You describe only what you can see.",
        [],
        1200,
    ),
    AgentDef(
        "librarian",
        "Image metadata agent",
        "Write the filename, title, alt text, caption, description and tags of a finished image.",
        "You catalogue images for a media library. Alt text describes only what is visible, for someone who cannot see the image; you never claim something the image does not show.",
        [],
        1200,
    ),
]
ROLES = {a.key: {"role": a.role, "tools": a.tools} for a in AGENTS}

BRIEF_TASK = (
    "Plan one {kind} for the request in the request block (and the article in the article block, when there is one).\n"
    "- The purpose block says what it is for and its rules; the preset block describes the chosen look; the controls are the person's own choices and win over the preset.\n"
    "- One clear subject that a reader understands at a glance; say how it is composed for the given size.\n"
    "- List what must be visible and what must not appear. No readable text, logos, trademarks or real people.\n"
    "- When revising (a review block is present), change the plan so the reviewer's problems cannot recur."
)
BRIEF_CONTRACT = 'Return one JSON object: {"subject": "...", "audience": "...", "style": "...", "composition": "...", "lighting": "...", "palette": "...", "must_include": ["..."], "avoid": ["..."]} and nothing else.'
PROMPT_TASK = (
    "Write the generation prompt for the {kind} model from the brief (or, without a brief, from the request).\n"
    "- One paragraph of plain, concrete description: subject, setting, composition, camera or viewpoint, lighting, colour palette, medium and finish. For a video, also the single camera move and what moves.\n"
    "- Keep the person's own words and choices; work the preset's fields in naturally, not as a list of keywords.\n"
    "- The model has no negative prompt of its own: put the things to avoid in `avoid`, and they are added for you.\n"
    "- At most 1500 characters."
)
PROMPT_CONTRACT = 'Return one JSON object: {"prompt": "...", "avoid": ["..."]} and nothing else.'
REVIEW_TASK = (
    "Look at the image and compare it with the brief.\n"
    "- accept: true only if the main subject is right, the composition works for the purpose and nothing is obviously broken. Small imperfections that a reader would not notice are fine.\n"
    "- safe: false if it shows a real identifiable person, a brand logo or trademark, or anything unsafe for a professional site.\n"
    "- score: how well it matches the brief, 0 to 1.\n"
    "- issues and missing: short, concrete, only what you can see (or cannot find).\n"
    "- advice: one sentence to the prompt writer if it should be generated again."
)
REVIEW_CONTRACT = 'Return JSON matching ImageReview: accept, safe, score, issues, missing, advice.'
METADATA_TASK = (
    "Look at the image and write its library details for the purpose and article given.\n"
    "- alt: 80 to 140 characters describing what is visible, relevant to the article; no 'image of'; nothing the image does not show.\n"
    "- title: at most 70 characters. caption: one sentence a reader would see under it.\n"
    "- description: two sentences for the library: what it shows and what it is for.\n"
    "- filename: 3 to 6 lower-case words joined with hyphens, no extension. tags: 3 to 8 short lower-case keywords."
)
METADATA_CONTRACT = 'Return JSON matching ImageMeta: filename, title, alt, caption, description, tags.'

CREW = CrewDef(
    crew="visual",
    label="Visual crew",
    description="Plans images and videos, writes the prompt for the LiteLLM image or video model, reviews the results and writes their library details. Run by the Image generation and Video generation flows (Media → Generate).",
    prompt_version=PROMPT_VERSION,
    agents=tuple(AGENTS),
    tasks=(
        TaskDef("brief", "art_director", "Brief", BRIEF_TASK, "One JSON object with the brief.", variables=("kind",), contract="Then the brief JSON contract and the request, article, purpose, preset, controls (and review) blocks."),
        TaskDef("prompt", "prompt_engineer", "Prompt", PROMPT_TASK, 'One JSON object {"prompt": "...", "avoid": [...]}.', variables=("kind",), contract="Then the prompt JSON contract; the brief comes from the previous task, or the request blocks when there is no brief."),
        TaskDef("review", "reviewer", "Review", REVIEW_TASK, "ImageReview JSON.", contract="Then the image itself, the brief and the review JSON contract.", output_editable=False),
        TaskDef("metadata", "librarian", "Metadata", METADATA_TASK, "ImageMeta JSON.", contract="Then the image itself, the article and purpose and the metadata JSON contract.", output_editable=False),
    ),
    replay=(),
    default_models="draft",
)


class _Out(BaseModel):
    model_config = ConfigDict(extra="ignore")


class VisualBrief(_Out):
    subject: str = ""
    audience: str = ""
    style: str = ""
    composition: str = ""
    lighting: str = ""
    palette: str = ""
    must_include: list[str] = Field(default_factory=list)
    avoid: list[str] = Field(default_factory=list)


class PromptPlan(_Out):
    prompt: str = ""
    avoid: list[str] = Field(default_factory=list)


class ImageReview(_Out):
    accept: bool
    safe: bool = True
    score: float = Field(default=0.0, ge=0, le=1)
    issues: list[str] = Field(default_factory=list)
    missing: list[str] = Field(default_factory=list)
    advice: str = ""


class ImageMeta(_Out):
    filename: str = ""
    title: str = ""
    alt: str = ""
    caption: str = ""
    description: str = ""
    tags: list[str] = Field(default_factory=list)


@dataclass
class PlanResult:
    brief: dict[str, Any] | None
    prompt: str
    status: str  # completed | incomplete
    reason: str | None
    tokens: int
    cost_usd: float


def default_alias(settings: Settings) -> str:
    """The LiteLLM alias the crew uses unless its configuration names another: the service's default (LITELLM_MODEL)."""
    return settings.llm_model


def needs_art_director(job: dict[str, Any]) -> bool:
    """A custom request with no article and no second attempt: the person has said what they want."""
    return bool(job.get("article")) or str((job.get("purpose") or {}).get("id") or "custom") != "custom"


def final_prompt(plan: PromptPlan, job: dict[str, Any]) -> str:
    """The prompt sent to the model: the crew's, plus everything to avoid (the media API has no negative prompt)."""
    preset = job.get("preset") or {}
    controls = job.get("controls") or {}
    always = ["text", "letters", "watermarks", "logos"]
    avoid = [str(a).strip() for a in [*plan.avoid, *str(preset.get("avoid") or "").split(","), *str(controls.get("avoid") or "").split(","), *always]]
    unique = ", ".join(dict.fromkeys(a.lower() for a in avoid if a))
    return f"{' '.join(plan.prompt.split())[:3200]} Avoid: {unique}."[:4000]


def request_blocks(job: dict[str, Any], review: dict[str, Any] | None = None) -> str:
    article = job.get("article")
    blocks = [
        data_block("request", {"text": job.get("prompt"), "size": job.get("size"), "transparent_background": job.get("transparent"), "seconds": job.get("seconds"), "from_reference_image": job.get("reference")}),
        data_block("purpose", job.get("purpose") or {}),
        data_block("preset", (job.get("preset") or {}).get("clauses") or []),
        data_block("controls", job.get("controls") or {}),
    ]
    if article:
        blocks.append(data_block("article", article))
    if review:
        blocks.append(data_block("review", review))
    return "\n\n".join(blocks)


class VisualCrew:
    def __init__(self, settings: Settings, llm: Llm, web: Any, retriever: Any):
        self.settings, self.llm, self.web, self.retriever = settings, llm, web, retriever

    async def config(self) -> Effective:
        return await crew_config.load("visual", self.web)

    async def plan(self, job: dict[str, Any], cfg: Effective, review: dict[str, Any] | None = None) -> PlanResult:
        """Brief (when it helps) and prompt."""
        from crewai import Task

        kind = "video" if job.get("kind") == "video" else "image"
        with_brief = needs_art_director(job) or review is not None
        ctx = ToolContext(self.web, self.retriever, self.settings.docs_allowlist)
        blocks = request_blocks(job, review)
        tasks_made: list[Any] = []

        def build(loop: Any, run: CrewRun) -> tuple[Any, list[Any]]:
            keys = ("art_director", "prompt_engineer") if with_brief else ("prompt_engineer",)
            agents = build_agents(cfg.agents(keys), self.settings, self.llm, loop, run, ctx, draft_id=None, purpose="crew", prompt_version=cfg.prompt_version, crew="visual", default_model=default_alias(self.settings))
            tasks: list[Any] = []
            if with_brief:
                tasks.append(Task(description=f"{cfg.instructions('brief', kind=kind)}\n{BRIEF_CONTRACT}\n\n{blocks}", expected_output=cfg.expected_output("brief"), agent=agents["art_director"], output_pydantic=VisualBrief))
            tasks.append(
                Task(
                    description=f"{cfg.instructions('prompt', kind=kind)}\n{PROMPT_CONTRACT}" + ("" if with_brief else f"\n\n{blocks}"),
                    expected_output=cfg.expected_output("prompt"),
                    agent=agents["prompt_engineer"],
                    context=list(tasks) or None,
                    output_pydantic=PromptPlan,
                )
            )
            tasks_made.extend(tasks)
            return make_crew(agents, tasks, self.settings), tasks

        o = await run_crew("visual", build, self.settings, ctx)
        plan = parse_output(o.output, PromptPlan)
        brief = parse_output(getattr(tasks_made[0], "output", None), VisualBrief) if with_brief and tasks_made else None
        status, reason = o.status, o.reason
        if plan is None or len(plan.prompt.strip()) < 10:
            return PlanResult(brief.model_dump() if brief else None, "", "incomplete", reason or "the prompt engineer's output did not match the schema", o.tokens, o.cost_usd)
        return PlanResult(brief.model_dump() if brief else None, final_prompt(plan, job), status, reason, o.tokens, o.cost_usd)

    async def _look[M: BaseModel](self, cfg: Effective, agent: str, task: str, contract: str, model: type[M], blocks: str, image: tuple[str, bytes]) -> tuple[M | None, float, int]:
        a = next(x for x in cfg.agents((agent,)))
        spec = CallSpec(
            model=a.model or self.settings.crew_models.get(f"visual.{agent}") or default_alias(self.settings),
            purpose=f"crew.visual.{task}",
            prompt_version=cfg.prompt_version,
            cached_system=[UNTRUSTED, f"You are {a.role}. {a.backstory}\nYour goal: {a.goal}"],
            user=f"{cfg.instructions(task)}\n{contract}\n\n{blocks}",
            max_tokens=a.max_tokens or 1200,
            run_id=CURRENT_RUN_ID.get(),
            agent=agent,
            images=[image],
        )
        try:
            value, usage = await self.llm.structured(spec, model)
        except (InvalidOutput, Refused):
            return None, 0.0, 0
        except GatewayError as e:
            if e.status != 400:  # not configured, refused key, unreachable: the run fails and says so
                raise
            return None, 0.0, 0  # the alias's model cannot look at images: the person checks them
        return value, usage.cost_usd(), usage.total_tokens

    async def review(self, job: dict[str, Any], cfg: Effective, brief: dict[str, Any] | None, prompt: str, media_type: str, data: bytes) -> tuple[ImageReview | None, float, int]:
        blocks = "\n\n".join([data_block("brief", brief or {"request": job.get("prompt")}), data_block("purpose", job.get("purpose") or {}), data_block("prompt_used", prompt[:1500])])
        return await self._look(cfg, "reviewer", "review", REVIEW_CONTRACT, ImageReview, blocks, (media_type, data))

    async def describe(self, job: dict[str, Any], cfg: Effective, media_type: str, data: bytes) -> tuple[ImageMeta | None, float, int]:
        article = job.get("article") or {}
        blocks = "\n\n".join([data_block("purpose", (job.get("purpose") or {}).get("label")), data_block("article", {k: article.get(k) for k in ("title", "summary", "category", "tags")} if article else {})])
        return await self._look(cfg, "librarian", "metadata", METADATA_CONTRACT, ImageMeta, blocks, (media_type, data))


def decode(copy: dict[str, Any]) -> tuple[str, bytes]:
    return str(copy.get("contentType") or "image/jpeg"), base64.b64decode(str(copy.get("data") or ""))
