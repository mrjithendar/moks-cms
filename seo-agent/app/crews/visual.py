"""Visual Crew: images, short videos and the words of infographics (docs/MEDIA_GENERATION.md, D-112, D-142). Run by
image_generation_flow and video_generation_flow (app/flows/media.py).

Five agents, each editable in the console (Crews → Visual crew), used only where they add something:

- **art_director** (task `brief`) and **prompt_engineer** (task `prompt`): a sequential CrewAI crew that turns the
  request (and the article it is for) into a brief and the prompt for the image or video model. A plain custom request
  with no article skips the art director: there is nothing to plan that the person did not say.
- **reviewer** (task `review`): looks at each generated image and says whether it matches the brief.
- **librarian** (task `metadata`): looks at the finished image and writes filename, title, alt text, caption,
  description and tags.
- **infographic_writer** (task `infographic`, D-142): drafts the words of an infographic (layout, title, items) from the
  article being edited. No image model is called: the web app draws the infographic from these words, drops any item
  whose figures the article does not contain (checkFigures) and the author edits every word before it is kept.
- **diagram_writer** (task `drawio`, D-209): writes a draft's technical diagram as one draw.io file (mxfile XML) from
  its section's own words, in the subset the web app draws (the rules come with the job: moks-cms
  src/lib/diagrams/drawio.ts DRAWIO_RULES). `parse_drawio` checks the answer's structure here; the web app checks it
  again (safety, the subset, every label in the article), keeps it as a .drawio file and draws the image from it. A file
  either refuses falls back to the infographic writer's spec, and the draft says so.

The reviewer and the librarian are single vision calls through the same LLM (LiteLLM), not CrewAI tasks: CrewAI's LLM
adapter carries text only, and they must look at the actual pixels. Their role, goal, backstory, instructions and
model still come from this crew's configuration. Alt text is written from the image, never from the prompt.

No agent has a tool: none can fetch, publish or write anywhere. The image model is not called here: the web app calls
LiteLLM's media API (moks-cms/src/lib/media-gen) when the flow asks.

A look with labels (preset `labels`, the web app's "Labelled diagram", an article cover's default since 2026-12-01)
lifts the no-text rule for its labels only. The rules for it are code, after each task's editable text: the art director
lists 4–10 labels copied from the article, a label the article does not contain is dropped (`checked_labels`), the
prompt quotes each one, and the reviewer reads every word (a missing, misspelled or extra word is not accepted).
"""

from __future__ import annotations

import base64
import json
import logging
import re
from dataclasses import dataclass, field
from typing import Any
from xml.etree import ElementTree

from pydantic import BaseModel, ConfigDict, Field

from ..config import Settings
from ..fake_evidence import fake_evidence
from ..llm import CallSpec, InvalidOutput, Llm, Refused
from ..llm_gateway import GatewayError
from ..metrics import record_fake_evidence_refusal
from ..runs import CURRENT_RUN_ID
from ..tools import ToolContext, data_block
from . import config as crew_config
from .common import UNTRUSTED, AgentDef, CrewRun, build_agents, make_crew, run_crew
from .config import CrewDef, Effective, TaskDef
from .promotion import parse_output

log = logging.getLogger("seo_agent.crews.visual")

PROMPT_VERSION = "visual-crew-v6"  # v6: diagram_writer and its drawio task (D-209)

AGENTS = [
    AgentDef(
        "art_director",
        "Image brief agent",
        "Understand what the image is for and plan it: subject, audience, style, shape, composition and constraints.",
        "You art-direct images for an engineering publication. You plan from what the person asked and what the article actually says, choose one clear subject, and never plan logos, brand marks or real people. You plan no text, except the labels of a look that has them, copied from the article.",
        [],
        2000,
    ),
    AgentDef(
        "prompt_engineer",
        "Prompt engineering agent",
        "Turn the brief into one precise generation prompt for the image or video model, and list what it must avoid.",
        "You write prompts for image and video models. You describe concrete visual things (subject, setting, composition, camera, lighting, colours, medium) in plain sentences, and you never ask for readable text other than the labels a brief lists.",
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
    AgentDef(
        "infographic_writer",
        "Infographic writing agent",
        "Turn an article into the words of one infographic: choose the layout, then select and condense what the article says.",
        "You edit infographics for an engineering publication. You only select and shorten what the article says: every name, figure and unit is copied exactly as the article writes it, and you never invent, round, convert or combine numbers. The site draws the infographic from your words, so short plain words matter more than covering everything.",
        [],
        # 2026-12-03: the web app's single call stopped at 1,200 output tokens mid-JSON (Sonnet, a long article) and the
        # draft was lost. The answer is a few hundred tokens when it keeps to the limits; this leaves room when it does not.
        4000,
    ),
    AgentDef(
        "diagram_writer",
        "Diagram writing agent",
        "Turn one section of an article into one clear technical diagram, written as a draw.io file the site can draw and a person can edit in diagrams.net.",
        "You draw architecture and flow diagrams for an engineering publication. You show only the components, steps and connections the section describes, named exactly as it names them, with arrows that point the way requests or data flow. You keep diagrams small and readable, and you write draw.io XML by hand, using only the shapes and styles you are given.",
        [],
        # A dozen boxes and arrows in mxfile XML is a few thousand tokens; this leaves room without cutting the file.
        8000,
    ),
]
ROLES = {a.key: {"role": a.role, "tools": a.tools} for a in AGENTS}

BRIEF_TASK = (
    "Plan one {kind} for the request in the request block (and the article in the article block, when there is one).\n"
    "- The purpose block says what it is for and its rules; the preset block describes the chosen look; the controls are the person's own choices and win over the preset.\n"
    "- One scene a reader understands at a glance, with at most 4 main elements; say how it is composed for the given size.\n"
    "- Show what the article actually describes (its systems, steps, places). Use at most one metaphor, and only when the look asks for one; never combine several.\n"
    "- must_include: at most 4 short items. avoid: at most 6 items of 1 to 4 plain words; never name a brand, logo, mascot or character there (write \"logos\").\n"
    "- No logos, trademarks or real people, and no readable text unless the look has labels (then only those).\n"
    "- When revising (a review block is present), change the plan so the reviewer's problems cannot recur."
)
BRIEF_CONTRACT = 'Return one JSON object: {"subject": "...", "audience": "...", "style": "...", "composition": "...", "lighting": "...", "palette": "...", "must_include": ["..."], "avoid": ["..."]} and nothing else.'
PROMPT_TASK = (
    "Write the generation prompt for the {kind} model from the brief (or, without a brief, from the request).\n"
    "- One short paragraph of plain, literal description: the subject and its few elements, where they sit, the viewpoint, light, colours and medium. For a video, also the single camera move and what moves.\n"
    "- Describe only what the brief holds: no new objects, symbols or metaphors.\n"
    "- Keep the person's own words and choices; work the preset's fields in naturally, not as a list of keywords.\n"
    "- The model has no negative prompt of its own: put the things to avoid in `avoid` (a few plain words each), and they are added for you. Never mention them in the prompt.\n"
    "- At most 900 characters."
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
INFOGRAPHIC_TASK = (
    "Write the content of one infographic from the article in the article block.\n"
    "- Use only facts, names and numbers that are in the article. Copy every number exactly as written, with its unit. Never invent, round, convert, estimate or combine figures.\n"
    "- When a focus block is given, build the infographic around that part of the article.\n"
    "- Plain words, no markdown, no emoji. Keep every field within its limit: the site cuts what is longer."
)
# The layouts, their item fields and the length limits come from the web app with the job (moks-cms
# src/lib/infographics/draft.ts INFOGRAPHIC_RULES): the site draws what they describe, so they are not editable here.
INFOGRAPHIC_CONTRACT = 'Return one JSON object: {"layout": "...", "title": "...", "subtitle": "...", "headers": ["", ""], "items": [{"label": "...", "value": "...", "detail": "..."}], "source": "..."} and nothing else.'

DRAWIO_TASK = (
    "Draw one technical diagram of the part of the article in the focus block (the whole article block when there is none).\n"
    "- Show the components, steps and connections that part describes, and nothing it does not: no extra services, clouds, users or icons.\n"
    "- Every label uses the article's own words for that thing, spelled and capitalised as it writes them. Arrows point the way requests or data flow; label an arrow only when the article names what passes along it.\n"
    "- One idea per diagram; group parts in a container only when the article puts them together (a cluster, a namespace, a network, an account)."
)
# The subset the site draws and its limits come from the web app with the job (moks-cms src/lib/diagrams/drawio.ts
# DRAWIO_RULES), so they are not editable here; this contract is the answer's form.
DRAWIO_CONTRACT = "Answer with the draw.io file only: <mxfile>…</mxfile>, uncompressed, no markdown fence, nothing before or after it."
# Code-checked before the web app sees it (it checks again, and more): the same caps as drawio.ts DRAWIO_LIMITS.
DRAWIO_MAX_BYTES = 300_000
DRAWIO_MAX_CELLS = 400

# A look with labels (code, not editable: after each task's own text). The words must be the article's, never invented.
LABELS_BRIEF_CONTRACT = 'Return one JSON object: {"subject": "...", "audience": "...", "style": "...", "composition": "...", "lighting": "...", "palette": "...", "labels": ["..."], "must_include": ["..."], "avoid": ["..."]} and nothing else.'
LABELS_BRIEF = (
    "This look has labels: the image shows the system, parts or steps the article describes, with short labels and no other words.\n"
    "- labels: 4 to 10, each 1 to 4 words copied exactly from the article block (the names of the tools, services, components, steps or places it describes), spelled and capitalised as the article writes them. A label the article does not contain is dropped.\n"
    "- In composition, say where each label sits: on which box, band or arrow. No title, sentence, number, code or any other text.\n"
    "- Do not put text, letters or labels under avoid. Logos, brand marks and real people stay out."
)
LABELS_PROMPT = (
    "This look has labels: write every label from the brief's labels in double quotes, exactly as written there, and say where it sits "
    "(which box, band or arrow). Ask for large, clean sans-serif lettering and no other words, numbers or titles. Do not put text, letters or labels under avoid."
)
# A look without labels (every look but Labelled diagram) has no words at all: its brief has no labels field (VisualBrief),
# and both tasks are told so, after their editable text. 2026-12-01 run #13: an Editorial brief planned four labels while
# the prompt still ended "Avoid: … text, letters", and Gemini got both.
NO_WORDS = "This look has no words: plan and describe no labels, captions, titles, signs or any other text in the image."
# Code-enforced, whatever the editable text says (the instructions ask for 900): a prompt that asks for text in a look
# without words goes back to the prompt writer once (`tidy`), then is cut; one only longer than PROMPT_MAX is cut at a
# sentence without a call (run #14: the rewrite of a 1,023-character prompt ran into its token limit, cost $0.022 and
# 15 s, and the cut that followed lost the palette sentence; a hard limit above the instruction keeps such prompts whole).
PROMPT_MAX = 1200
TIDY_MAX_TOKENS = 800
_ASKS_FOR_TEXT = re.compile(r"\blabel(?:l?ed|s)?\b|\bcaptions?\b|[\"“][^\"”\n]{1,40}[\"”]", re.I)
TIDY_TASK = (
    "Rewrite this {kind} prompt so that {problems}. Keep its subject, layout, viewpoint, light and colours; plain sentences; "
    "add nothing new and mention nothing to avoid."
)
# An avoid item that bans all text would contradict the labels: dropped for a labelled look (a qualified one stays).
_TEXT_BAN = re.compile(r"^(?:any|all|no)?\s*(?:readable|visible|legible)?\s*(?:text|letters|lettering|labels?|words|typography|captions?)\b", re.I)
_TEXT_BAN_KEEP = re.compile(r"gibberish|misspel|garbled|other than|except|extra|long|small|tiny", re.I)
LABELLED_AVOID = ["any words other than the quoted labels", "misspelled or invented words", "watermarks", "logos"]

CREW = CrewDef(
    crew="visual",
    label="Visual crew",
    description="Plans images and videos, writes the prompt for the LiteLLM image or video model, reviews the results and writes their library details; drafts the words of infographics and writes technical diagrams as draw.io files, which the site draws. Run by the Image generation and Video generation flows (Media → Generate, the editors and the images of calendar drafts).",
    prompt_version=PROMPT_VERSION,
    agents=tuple(AGENTS),
    tasks=(
        TaskDef("brief", "art_director", "Brief", BRIEF_TASK, "One JSON object with the brief.", variables=("kind",), contract="Then the brief JSON contract and the request, article, purpose, preset, controls (and review) blocks."),
        TaskDef("prompt", "prompt_engineer", "Prompt", PROMPT_TASK, 'One JSON object {"prompt": "...", "avoid": [...]}.', variables=("kind",), contract="Then the prompt JSON contract; the brief comes from the previous task, or the request blocks when there is no brief."),
        TaskDef("review", "reviewer", "Review", REVIEW_TASK, "ImageReview JSON.", contract="Then the image itself, the brief and the review JSON contract.", output_editable=False),
        TaskDef("metadata", "librarian", "Metadata", METADATA_TASK, "ImageMeta JSON.", contract="Then the image itself, the article and purpose and the metadata JSON contract.", output_editable=False),
        TaskDef("infographic", "infographic_writer", "Infographic", INFOGRAPHIC_TASK, "One JSON object with the infographic's layout, title, subtitle, headers, items and source.", contract="Then the web app's layouts, item fields and length limits, the layout to use (or: choose one), the infographic JSON contract, and the focus and article blocks.", output_editable=False),
        TaskDef("drawio", "diagram_writer", "draw.io diagram", DRAWIO_TASK, "One draw.io file: <mxfile>…</mxfile>.", contract="Then the web app's draw.io rules (the shapes, styles and limits it draws), the answer's form, and the focus and article blocks.", output_editable=False),
    ),
    replay=(),
    default_models="draft",
)


class _Out(BaseModel):
    model_config = ConfigDict(extra="ignore")


class VisualBrief(_Out):
    """A look without words: no labels field, so the art director is not invited to plan any (run #13)."""

    subject: str = ""
    audience: str = ""
    style: str = ""
    composition: str = ""
    lighting: str = ""
    palette: str = ""
    must_include: list[str] = Field(default_factory=list)
    avoid: list[str] = Field(default_factory=list)


class LabelledBrief(VisualBrief):
    """A look with labels (Labelled diagram): the labels, checked against the article (checked_labels)."""

    labels: list[str] = Field(default_factory=list)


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


class InfographicItem(_Out):
    label: str = ""
    value: str = ""
    detail: str = ""


class InfographicDraft(_Out):
    """The words of an infographic, as the web app's normaliseSpec reads them (moks-cms src/lib/infographics/spec.ts).
    Items are typed: an untyped dict in a structured-output schema comes back empty."""

    layout: str = ""
    title: str = ""
    subtitle: str = ""
    headers: list[str] = Field(default_factory=list)
    items: list[InfographicItem] = Field(default_factory=list)
    source: str = ""


@dataclass
class InfographicResult:
    draft: InfographicDraft | None
    status: str  # completed | incomplete
    reason: str | None
    tokens: int
    cost_usd: float


@dataclass
class DrawioParse:
    """The diagram writer's answer, checked here: the file (None when refused), its page name and the problems."""

    xml: str | None
    title: str = ""
    cells: int = 0
    problems: list[str] = field(default_factory=list)


@dataclass
class DrawioResult:
    xml: str | None
    title: str
    problems: list[str]
    status: str  # completed | incomplete
    reason: str | None
    tokens: int
    cost_usd: float


_MXFILE = re.compile(r"<mxfile\b[\s\S]*</mxfile\s*>", re.I)


def parse_drawio(raw: str) -> DrawioParse:
    """The diagram writer's answer as a draw.io file: the first <mxfile>…</mxfile> in it (a markdown fence around it is
    tolerated), refused without parsing when it declares a DTD or entities or carries a script, then checked for the
    structure the web app reads (mxfile > one diagram > mxGraphModel > root with cells 0 and 1; vertex and edge cells
    with geometry; known parents, sources and targets). The web app checks it again, with the shapes and labels."""
    if re.search(r"<!\s*(DOCTYPE|ENTITY)", raw or "", re.I):
        return DrawioParse(None, problems=["DOCTYPE, entity declarations and CDATA are not allowed"])
    m = _MXFILE.search(raw or "")
    if not m:
        return DrawioParse(None, problems=["the answer has no <mxfile>…</mxfile>"])
    xml = m.group(0).strip()
    if len(xml.encode("utf-8")) > DRAWIO_MAX_BYTES:
        return DrawioParse(None, problems=[f"the file is larger than {DRAWIO_MAX_BYTES:,} bytes"])
    if re.search(r"<!\s*(DOCTYPE|ENTITY)|<!\[CDATA\[", xml, re.I):
        return DrawioParse(None, problems=["DOCTYPE, entity declarations and CDATA are not allowed"])
    if re.search(r"<\s*script\b|(?:javascript|vbscript)\s*:", xml, re.I):
        return DrawioParse(None, problems=["the file contains a script"])
    try:
        # No DTD or entity can be in it (refused above), so the standard parser expands nothing.
        root = ElementTree.fromstring(xml)  # noqa: S314
    except ElementTree.ParseError as e:
        return DrawioParse(None, problems=[f"the file is not valid XML ({e})"])
    if root.tag != "mxfile":
        return DrawioParse(None, problems=["the file must start with <mxfile>"])
    pages = root.findall("diagram")
    if len(pages) != 1:
        return DrawioParse(None, problems=[f"the file must have one <diagram> page (it has {len(pages)})"])
    page = pages[0]
    model = page.find("mxGraphModel")
    cells_root = model.find("root") if model is not None else None
    if cells_root is None:
        return DrawioParse(None, problems=["the page must hold <mxGraphModel><root>…</root></mxGraphModel>, uncompressed"])
    cells = list(cells_root)
    problems: list[str] = []
    if len(cells) > DRAWIO_MAX_CELLS:
        problems.append(f"the diagram has {len(cells)} cells; at most {DRAWIO_MAX_CELLS}")
    ids = [c.get("id") for c in cells]
    known = {i for i in ids if i}
    if len(known) != len(ids):
        problems.append("every cell needs its own id")
    by_id = {c.get("id"): c for c in cells}
    if "0" not in by_id or by_id["0"].get("parent") is not None:
        problems.append('the root must start with <mxCell id="0"/>')
    if "1" not in by_id or by_id["1"].get("parent") != "0":
        problems.append('the root must have <mxCell id="1" parent="0"/>')
    boxes = 0
    for c in cells:
        cid = c.get("id") or "?"
        if c.tag != "mxCell":
            problems.append(f"<root> may only hold <mxCell> (found <{c.tag}>)")
            continue
        if cid in ("0", "1"):
            continue
        vertex, edge = c.get("vertex") == "1", c.get("edge") == "1"
        if not (vertex or edge):
            if c.get("parent") != "0":
                problems.append(f"cell {cid} is neither a vertex nor an edge")
            continue
        if c.get("parent") not in known or c.get("parent") == "0":
            problems.append(f"cell {cid}: its parent {c.get('parent')!r} is not in the file")
        geo = c.find("mxGeometry")
        if geo is None or geo.get("as") != "geometry":
            problems.append(f'cell {cid} needs <mxGeometry as="geometry">')
            continue
        if vertex:
            boxes += 1
            try:
                if float(geo.get("width") or 0) <= 0 or float(geo.get("height") or 0) <= 0:
                    problems.append(f"cell {cid} needs a width and a height above 0")
            except ValueError:
                problems.append(f"cell {cid}: its width and height must be numbers")
        for end in ("source", "target"):
            ref = c.get(end)
            if edge and ref is not None and (ref not in by_id or by_id[ref].get("vertex") != "1"):
                problems.append(f"cell {cid}: its {end} {ref!r} is not a vertex in the file")
    if not boxes:
        problems.append("the diagram has no boxes")
    title = " ".join(str(page.get("name") or "").split())[:120]
    if problems:
        return DrawioParse(None, title, len(cells), list(dict.fromkeys(problems))[:20])
    return DrawioParse(xml, title, len(cells))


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


def labelled(job: dict[str, Any]) -> bool:
    """The chosen look has labels (the web app's preset `labels`, e.g. Labelled diagram)."""
    return bool((job.get("preset") or {}).get("labels"))


def needs_art_director(job: dict[str, Any]) -> bool:
    """A custom request with no article and no second attempt: the person has said what they want. A labelled look
    always gets a brief: its labels are planned there."""
    return bool(job.get("article")) or labelled(job) or str((job.get("purpose") or {}).get("id") or "custom") != "custom"


def _squash(text: str) -> str:
    return " ".join(re.sub(r"[“”\"'‘’`]", " ", text).lower().split())


def checked_labels(labels: list[str], job: dict[str, Any]) -> tuple[list[str], list[str]]:
    """(kept, dropped): a label is kept only if the article (title, summary, text) or the request contains it, ignoring
    case, quotes and spacing. At most 10, each at most 40 characters, no duplicates."""
    article = job.get("article") or {}
    source = _squash(" ".join(str(article.get(k) or "") for k in ("title", "summary", "content")) + " " + str(job.get("prompt") or ""))
    kept: list[str] = []
    dropped: list[str] = []
    for raw in labels:
        label = " ".join(str(raw).split()).strip(" .,:;\"'“”")
        if not label or label.lower() in (k.lower() for k in kept):
            continue
        if len(label) <= 40 and _squash(label) and _squash(label) in source and len(kept) < 10:
            kept.append(label)
        else:
            dropped.append(label)
    return kept, dropped


def final_prompt(plan: PromptPlan, job: dict[str, Any]) -> str:
    """The prompt sent to the model: the crew's, plus everything to avoid (the media API has no negative prompt). A
    labelled look keeps its quoted labels: nothing that bans all text is added, only words other than the labels."""
    preset = job.get("preset") or {}
    controls = job.get("controls") or {}
    words = labelled(job)
    always = LABELLED_AVOID if words else ["text", "letters", "watermarks", "logos"]
    crew = [a for a in short_avoid(plan.avoid) if words or not _COVERED.search(a)]
    avoid = [str(a).strip() for a in [*crew, *str(preset.get("avoid") or "").split(","), *str(controls.get("avoid") or "").split(","), *always]]
    if words:
        avoid = [a for a in avoid if a in always or not (_TEXT_BAN.match(a) and not _TEXT_BAN_KEEP.search(a))]
    unique = ", ".join(dict.fromkeys(a.lower() for a in avoid if a))
    return f"{' '.join(plan.prompt.split())[:3200]} Avoid: {unique}."[:4000]


def short_avoid(items: list[str]) -> list[str]:
    """The crew's avoid list as a few plain words: no "(e.g. …)" asides, nothing longer than 40 characters, at most 6.
    Image models tend to draw what a prompt names, even after "avoid" (run #13 named the octocat and hooded figures).
    The person's own Leave out and the preset's avoid are not touched."""
    out: list[str] = []
    for raw in items:
        item = " ".join(re.sub(r"\s*\([^)]*\)", "", str(raw)).split()).strip(" .;:")
        if item and len(item) <= 40 and item.lower() not in (o.lower() for o in out):
            out.append(item)
    return out[:6]


# Covered by the fixed avoid list of a look without words (text, letters, watermarks, logos): the crew's own item is
# dropped instead of saying it twice (run #14: "any text or letters, …, text, letters").
_COVERED = re.compile(r"\b(?:text|letters?|lettering|logos?|watermarks?)\b", re.I)

# The reviewer's checks of what a reader notices first, in either mode (run #15: a crowded scene with "THE ML PLATFORM"
# twice). Code, after the editable task text.
QUALITY_REVIEW = (
    "Also set accept: false when the scene is crowded (too many things to read as a small thumbnail), when any word in it "
    "is hard to read or misspelled, or when the same title or word appears twice. Say which in issues."
)
# A look without words (every look but those with labels): the image must have none. 2026-12-05: an Infographic cover
# went out with misspelled section titles and grey bars standing in for text; QUALITY_REVIEW only caught words it could
# call misspelled. Not applied to a prompt the person wrote themselves (they may ask for words).
NO_WORDS_REVIEW = (
    "This look has no words: set accept: false when the image shows any title, heading, banner, caption, label, letters "
    "or numbers, or rows of grey lines or bars standing in for text. Say which in issues."
)
# "Improve my prompt with AI" off: there is no brief, and the purpose's and look's rules are not the person's request (run
# #15 was turned down for not being "a simpler labelled diagram", a look the person had not chosen).
AS_WRITTEN_REVIEW = (
    "There is no brief: the person wrote the prompt in the prompt_used block, and the image model got it as written. Judge "
    "the image only against that prompt and the checks here, not against any purpose or style rules."
)


def prompt_problems(prompt: str, words: bool, labels: list[str] | None = None) -> list[str]:
    """What is wrong with a written prompt, in words the prompt writer can act on; empty when nothing is. `labels` (a
    labelled look) are the brief's labels after checked_labels: a quoted word that is not one of them is a problem."""
    problems = []
    if len(prompt) > PROMPT_MAX:
        problems.append(f"it is at most {PROMPT_MAX} characters (it is {len(prompt)})")
    if not words and _ASKS_FOR_TEXT.search(prompt):
        problems.append("it asks for no labels, captions or other text: this look has no words")
    if words and labels is not None:
        stray = stray_labels(prompt, labels)
        if stray:
            problems.append(f"it quotes only these labels, exactly: {json.dumps(labels, ensure_ascii=False)} (remove {', '.join(stray)})")
    fake = fake_evidence(prompt)
    if fake is not None:
        problems.append(f"{FAKE_EVIDENCE_PROBLEM} (it asks for \"{fake.shown[:80]}\")")
    return problems


# KAN-179 (D-381): a prompt that asks the image model to draw tool output or a verification artefact goes back to the
# prompt writer with this, and is refused before the image call if the rewrite still asks for it (VisualCrew.plan).
FAKE_EVIDENCE_PROBLEM = (
    "it draws no screenshot, terminal or console output, log, dashboard, metric chart, CI or coverage badge, test count or "
    "benchmark figure: an image model would invent them, so show the idea as an illustration instead"
)


_QUOTED = re.compile(r"[\"“]([^\"”\n]{1,40})[\"”]")


def stray_labels(prompt: str, labels: list[str]) -> list[str]:
    """Quoted words in a labelled prompt that are not among the checked labels. The prompt writer works from the brief
    before checked_labels drops the labels the article does not contain, so a dropped label can still be quoted in the
    prompt: the image model then draws it and the reviewer turns the image down for an extra word."""
    allowed = {_squash(x) for x in labels}
    out: list[str] = []
    for m in _QUOTED.finditer(prompt):
        word = m.group(1).strip()
        if word and _squash(word) not in allowed and word not in out:
            out.append(word)
    return out


def drop_quoted(prompt: str, words: list[str]) -> str:
    """The last resort for stray labels: each quoted occurrence goes, with a comma or \"and\" left dangling by it."""
    out = prompt
    for w in words:
        out = re.sub(rf"\s*[\"“]{re.escape(w)}[\"”]", "", out)
    out = re.sub(r"\s+([,.;:])", r"\1", out)
    out = re.sub(r",?\s*\b(?:and|or|then|to|with|labelled|labeled)\b,?\s*(?=[.;:])", "", out)
    out = re.sub(r",\s*(?=[,.;:])", "", out)
    return " ".join(out.split())


def cut_prompt(prompt: str, words: bool) -> str:
    """The last resort after one rewrite: sentences asking for text go (a look without words), then the prompt ends at the
    last full sentence within PROMPT_MAX (a word boundary when there is none)."""
    sentences = re.split(r"(?<=[.!?])\s+", " ".join(prompt.split()))
    if not words:
        sentences = [s for s in sentences if not _ASKS_FOR_TEXT.search(s)] or sentences[:1]
    out = ""
    for s in sentences:
        if len(out) + len(s) + 1 > PROMPT_MAX:
            break
        out = f"{out} {s}".strip()
    if not out:
        out = " ".join(prompt.split())[:PROMPT_MAX].rsplit(" ", 1)[0]
    return out


def labels_review(labels: list[str]) -> str:
    """The reviewer's rule for a labelled image: these words and no others, each spelled exactly."""
    return (
        f"This image has labels. The only words allowed are these labels: {json.dumps(labels, ensure_ascii=False)}.\n"
        "- Read every word in the image. accept: false if a label is missing or misspelled, or if any other word, letter or number appears.\n"
        "- Put each wrong or extra word in issues, as you read it, and each missing label in missing."
    )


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
        words = kind == "image" and labelled(job)
        with_brief = needs_art_director(job) or review is not None
        ctx = ToolContext(self.web, self.retriever, self.settings.docs_allowlist)
        blocks = request_blocks(job, review)
        tasks_made: list[Any] = []

        def build(loop: Any, run: CrewRun) -> tuple[Any, list[Any]]:
            keys = ("art_director", "prompt_engineer") if with_brief else ("prompt_engineer",)
            agents = build_agents(cfg.agents(keys), self.settings, self.llm, loop, run, ctx, draft_id=None, purpose="crew", prompt_version=cfg.prompt_version, crew="visual", default_model=default_alias(self.settings))
            tasks: list[Any] = []
            if with_brief:
                contract = f"{LABELS_BRIEF_CONTRACT}\n{LABELS_BRIEF}" if words else f"{BRIEF_CONTRACT}\n{NO_WORDS}" if kind == "image" else BRIEF_CONTRACT
                tasks.append(Task(description=f"{cfg.instructions('brief', kind=kind)}\n{contract}\n\n{blocks}", expected_output=cfg.expected_output("brief"), agent=agents["art_director"], output_pydantic=LabelledBrief if words else VisualBrief))
            rule = LABELS_PROMPT if words else NO_WORDS if kind == "image" else ""
            tasks.append(
                Task(
                    description=f"{cfg.instructions('prompt', kind=kind)}\n{PROMPT_CONTRACT}" + (f"\n{rule}" if rule else "") + ("" if with_brief else f"\n\n{blocks}"),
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
        brief: VisualBrief | None = parse_output(getattr(tasks_made[0], "output", None), LabelledBrief if words else VisualBrief) if with_brief and tasks_made else None
        if brief is not None:
            brief.must_include, brief.avoid = brief.must_include[:4], short_avoid(brief.avoid)
        status, reason = o.status, o.reason
        if words and isinstance(brief, LabelledBrief):
            brief.labels, dropped = checked_labels(brief.labels, job)
            if dropped:
                log.warning(f"Labels not found in the article, left out: {', '.join(dropped)[:300]}", extra={"event": "visual_labels_dropped", "dropped": len(dropped), "kept": len(brief.labels)})
            if brief.labels:
                log.info(f"Labels from the article: {', '.join(brief.labels)[:300]}", extra={"event": "visual_labels", "kept": len(brief.labels)})
        if plan is None or len(plan.prompt.strip()) < 10:
            return PlanResult(brief.model_dump() if brief else None, "", "incomplete", reason or "the prompt engineer's output did not match the schema", o.tokens, o.cost_usd)
        plan, cost, tokens = await self.tidy(cfg, plan, kind, words, brief.labels if words and isinstance(brief, LabelledBrief) else None)
        fake = fake_evidence(plan.prompt)
        if fake is not None:  # KAN-179: the rewrite still asks for invented evidence; no image call is made
            record_fake_evidence_refusal(fake.rule, "crew")
            log.warning(f"Prompt refused before the image call: {fake.rule}", extra={"event": "visual_fake_evidence_refused", "rule": fake.rule, "source": "crew", "prompt": plan.prompt[:200]})
            return PlanResult(brief.model_dump() if brief else None, "", "incomplete", fake.reason, o.tokens + tokens, o.cost_usd + cost)
        return PlanResult(brief.model_dump() if brief else None, final_prompt(plan, job), status, reason, o.tokens + tokens, o.cost_usd + cost)

    async def infographic(self, job: dict[str, Any], cfg: Effective) -> InfographicResult:
        """The words of an infographic (D-142): one task for the infographic writer, with the web app's layouts, fields
        and limits after its editable instructions. The article is data; nothing here checks figures, the web app does."""
        from crewai import Task

        ig = job.get("infographic") or {}
        layout = str(ig.get("layout") or "").strip()
        rules = "\n".join(str(r) for r in ig.get("rules") or [])
        choose = f"Use the {layout} layout." if layout else "Choose the layout that fits the article best."
        focus = " ".join(str(ig.get("focus") or "").split())[:600]
        blocks = "\n\n".join([*([data_block("focus", focus)] if focus else []), data_block("article", ig.get("article") or {})])
        ctx = ToolContext(self.web, self.retriever, self.settings.docs_allowlist)

        def build(loop: Any, run: CrewRun) -> tuple[Any, list[Any]]:
            agents = build_agents(cfg.agents(("infographic_writer",)), self.settings, self.llm, loop, run, ctx, draft_id=None, purpose="crew", prompt_version=cfg.prompt_version, crew="visual", default_model=default_alias(self.settings))
            task = Task(
                description=f"{cfg.instructions('infographic')}\n{rules}\n{choose}\n{INFOGRAPHIC_CONTRACT}\n\n{blocks}",
                expected_output=cfg.expected_output("infographic"),
                agent=agents["infographic_writer"],
                output_pydantic=InfographicDraft,
            )
            return make_crew(agents, [task], self.settings), [task]

        o = await run_crew("visual", build, self.settings, ctx)
        draft = parse_output(o.output, InfographicDraft)
        if draft is None or not (draft.title.strip() or draft.items):
            return InfographicResult(None, "incomplete", o.reason or "the infographic writer's answer did not match the schema", o.tokens, o.cost_usd)
        if layout:
            draft.layout = layout
        return InfographicResult(draft, o.status, o.reason, o.tokens, o.cost_usd)

    async def drawio(self, job: dict[str, Any], cfg: Effective) -> DrawioResult:
        """A draft's technical diagram as a draw.io file (D-209): one task for the diagram writer, with the web app's
        draw.io rules after its editable instructions, run as a `diagram` task (so the skill registry gives it
        technical-diagram-review). The answer is checked here (parse_drawio); the web app checks it again."""
        from crewai import Task

        ig = job.get("infographic") or {}
        rules = "\n".join(str(r) for r in ig.get("drawioRules") or [])
        focus = " ".join(str(ig.get("focus") or "").split())[:600]
        blocks = "\n\n".join([*([data_block("focus", focus)] if focus else []), data_block("article", ig.get("article") or {})])
        ctx = ToolContext(self.web, self.retriever, self.settings.docs_allowlist)

        def build(loop: Any, run: CrewRun) -> tuple[Any, list[Any]]:
            agents = build_agents(cfg.agents(("diagram_writer",)), self.settings, self.llm, loop, run, ctx, draft_id=None, purpose="crew", prompt_version=cfg.prompt_version, crew="visual", default_model=default_alias(self.settings))
            task = Task(
                description=f"{cfg.instructions('drawio')}\n{rules}\n{DRAWIO_CONTRACT}\n\n{blocks}",
                expected_output=cfg.expected_output("drawio"),
                agent=agents["diagram_writer"],
            )
            return make_crew(agents, [task], self.settings), [task]

        o = await run_crew("visual", build, self.settings, ctx, tags=("task:diagram",))
        raw = str(getattr(o.output, "raw", "") or "") if o.output is not None else ""
        parsed = parse_drawio(raw)
        if parsed.xml is None and not raw:
            return DrawioResult(None, "", [o.reason or "the diagram writer gave no answer"], "incomplete", o.reason, o.tokens, o.cost_usd)
        return DrawioResult(parsed.xml, parsed.title, parsed.problems, o.status, o.reason, o.tokens, o.cost_usd)

    async def tidy(self, cfg: Effective, plan: PromptPlan, kind: str, words: bool, labels: list[str] | None = None) -> tuple[PromptPlan, float, int]:
        """A prompt too long, asking for text in a look without words, asking for invented evidence (KAN-179), or quoting a label checked_labels dropped goes
        back to the prompt writer once (a plain model call as that agent); if the rewrite still fails, cut_prompt (and
        drop_quoted for stray labels). Never fails the run."""
        text = " ".join(plan.prompt.split())
        problems = prompt_problems(text, words, labels)
        if not problems:
            return plan, 0.0, 0
        stray = stray_labels(text, labels) if words and labels is not None else []
        if not stray and (words or not _ASKS_FOR_TEXT.search(text)) and fake_evidence(text) is None:  # only too long: a sentence cut keeps it whole up to PROMPT_MAX
            cut = cut_prompt(plan.prompt, words)
            log.info(f"Prompt cut at a sentence ({'; '.join(problems)}): {len(text):,} → {len(cut):,} characters", extra={"event": "visual_prompt_cut"})
            return PromptPlan(prompt=cut, avoid=plan.avoid), 0.0, 0
        a = next(x for x in cfg.agents(("prompt_engineer",)))
        spec = CallSpec(
            model=a.model or self.settings.crew_models.get("visual.prompt_engineer") or default_alias(self.settings),
            purpose="crew.visual.tidy",
            prompt_version=cfg.prompt_version,
            cached_system=[UNTRUSTED, f"You are {a.role}. {a.backstory}\nYour goal: {a.goal}"],
            user=f"{TIDY_TASK.format(kind=kind, problems=' and '.join(problems))}\n{PROMPT_CONTRACT}\n\n{data_block('prompt', plan.prompt)}",
            max_tokens=TIDY_MAX_TOKENS,
            run_id=CURRENT_RUN_ID.get(),
            agent="prompt_engineer",
        )
        cost, tokens = 0.0, 0
        try:
            value, usage = await self.llm.structured(spec, PromptPlan)
            cost, tokens = usage.cost_usd(), usage.total_tokens
            if len(value.prompt.strip()) >= 10 and not prompt_problems(" ".join(value.prompt.split()), words, labels):
                log.info(f"Prompt rewritten ({'; '.join(problems)}): {len(plan.prompt):,} → {len(value.prompt):,} characters", extra={"event": "visual_prompt_tidied"})
                return PromptPlan(prompt=value.prompt, avoid=value.avoid or plan.avoid), cost, tokens
        except (InvalidOutput, Refused, GatewayError) as e:
            log.warning(f"Prompt rewrite failed ({type(e).__name__}); the prompt is cut instead", extra={"event": "visual_prompt_tidy_failed"})
        cut = cut_prompt(drop_quoted(plan.prompt, stray) if stray else plan.prompt, words)
        log.warning(f"Prompt cut ({'; '.join(problems)}): {len(plan.prompt):,} → {len(cut):,} characters", extra={"event": "visual_prompt_cut"})
        return PromptPlan(prompt=cut, avoid=plan.avoid), cost, tokens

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
        if job.get("enhance") is False:
            blocks = data_block("prompt_used", prompt[:4000])
            rules = [AS_WRITTEN_REVIEW, QUALITY_REVIEW]
        else:
            blocks = "\n\n".join([data_block("brief", brief or {"request": job.get("prompt")}), data_block("purpose", job.get("purpose") or {}), data_block("prompt_used", prompt[:1500])])
            rules = [QUALITY_REVIEW]
        labels = [str(x) for x in (brief or {}).get("labels") or []] if labelled(job) else []
        if labels:
            rules.append(labels_review(labels))
        elif not labelled(job) and job.get("enhance") is not False:
            rules.append(NO_WORDS_REVIEW)
        contract = "\n".join([REVIEW_CONTRACT, *rules])
        return await self._look(cfg, "reviewer", "review", contract, ImageReview, blocks, (media_type, data))

    async def describe(self, job: dict[str, Any], cfg: Effective, media_type: str, data: bytes) -> tuple[ImageMeta | None, float, int]:
        article = job.get("article") or {}
        blocks = "\n\n".join([data_block("purpose", (job.get("purpose") or {}).get("label")), data_block("article", {k: article.get(k) for k in ("title", "summary", "category", "tags")} if article else {})])
        return await self._look(cfg, "librarian", "metadata", METADATA_CONTRACT, ImageMeta, blocks, (media_type, data))


def decode(copy: dict[str, Any]) -> tuple[str, bytes]:
    return str(copy.get("contentType") or "image/jpeg"), base64.b64decode(str(copy.get("data") or ""))
