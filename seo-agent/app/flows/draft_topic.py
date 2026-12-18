"""draft_topic_flow (D-179): write a calendar article from its research brief.

    load (brief + research) → write (Content Writer) ─┬─ budget → paused
                  ▲                                  ├─ unsupported claims, first time → gap_research ─┐ (D-205)
                  ├── new facts: write again ──────────────────────────────────────────────────────────┘
                  │                                  └─ check (structured output + web app) ─┬─ ok → save (draft_ready)
                  └── problems, first attempt ───────────────────────────────────────────────┤
                                                                                             └─ problems again → failed

Gap research (D-205, app/flows/gap_research.py): once per run, the claims the writer marked unsupported go back to the
Editorial Researcher, who checks them against official documentation; its sourced facts are added to the brief, stored
as a new brief of the item, and the writer writes again from it. That rewrite is not one of the MAX_ATTEMPTS.

Follows a complete content_research_agent_flow brief (app/workflows/catalogue.py); add_images_to_draft_flow follows a
saved draft. The writer is the Phase 3 Content Writer (app/agents, model tier cms-primary) with the editorial-writing,
seo-content-optimization, internal-linking and image-seo skills (run tags task:writing, task:seo, task:internal-linking,
task:image, plus the brief's editorial tags: intent, source, queries:many and revise, D-284). It is given only the brief's verified claims and its sources: the agent's post-processing drops any
reference to a source it was not given, and `check` drops any the brief does not have.

`check` validates the structured output deterministically (lengths the CMS takes, the slug's form, the focus keyword, a
content type the collection allows, sources for news), fills what can be derived (canonical URL from the site address
and slug, schema.org type from the content type, Open Graph text from the SEO title and description), then asks the web
app to validate the article as it validates every new article (MDX, no H1, internal links to published articles, no
duplicate title). Errors get one more attempt with the errors in the writer's notes; then the draft fails.

Revision (D-197): Improve in the calendar and the review queue's Regenerate start content_research_agent_flow with the
person's `feedback`, which comes on to this flow. With feedback, the writer also gets the item's current draft (the
post body as the editor left it, at most CURRENT_DRAFT_CHARS) and revises it instead of starting over.

The topic as planned (`topic.original`) and as written (`topic.improved`) are both kept in the draft's document. The
draft goes into the item's CMS draft post (src/lib/seo-intel/handoff.ts); nothing is approved, scheduled or published
here: the owner's publishing policy decides that later.
"""

from __future__ import annotations

import logging
import re
import unicodedata
from typing import Any, ClassVar

from crewai.flow import listen, or_, persist, router, start

from ..agents import AgentBudgetExceeded, AgentDeps, run_agent
from ..agents import schemas as a
from ..execution.evidence import EVIDENCE_SINK, LAB_CAPTURE, output_provenance
from ..logs import RUN_ONLY
from ..narrate import count
from ..research_evidence import RETRIEVAL_SINK
from ..runs import INSTANCE_ONLY
from ..state import DraftTopicState
from ..webapp import WebAppError
from ..workflows.stages import DRAFT_EFFECT, checkpointed, draft_key
from . import experiment_evidence as xe
from .base import SeoFlow, log_validation
from .claim_verification import claim_revision, describe, pilot_text, report_after_save, verify_claims
from .content_research import RESEARCH_TAGS, evidence_assessment, researcher_spec, run_tags, seed_retrievals
from .gap_research import gap_researcher_input, merge_gap_facts, unsupported_claims
from .lab_plan import writer_feedback
from .lab_verify import LabVerification, lab_tag_note
from .shingles import source_texts
from .writing import WRITING_FORMATS, content_types_for, format_guide, format_tags, infer_format, issue_flags, support_text, writing_issues

log = logging.getLogger("seo_agent.flows.draft_topic")

WRITER_TAGS = ("task:writing", "task:seo", "task:internal-linking", "task:image")
CURRENT_DRAFT_CHARS = 60_000  # = CURRENT_DRAFT_CHARS in moks-cms src/lib/seo-agent/callbacks.ts (what the brief sends)
MAX_ATTEMPTS = 2
# = src/config/taxonomy.ts allowedTypes and typesRequiringSources; schema.org types as src/lib/seo/jsonld.ts derives them.
ALLOWED_TYPES = {"blog": ("analysis", "tutorial", "opinion", "curated"), "news": ("news", "analysis")}
NEEDS_SOURCES = ("news", "curated")
SCHEMA_TYPE = {"news": "NewsArticle", "analysis": "NewsArticle"}
# = src/lib/seo/field-limits.ts and the content schema.
TITLE = (10, 110)
DESCRIPTION = (50, 160)
SEO_TITLE_MAX = 110
FOCUS_MAX = 100
SLUG_MAX = 80
SLUG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
H2_RE = re.compile(r"^##\s+(.+?)\s*$", re.MULTILINE)
TOP_HEADING_RE = re.compile(r"^#{1,2}\s", re.MULTILINE)
ALT_MAX = 125


def one_line(v: Any, limit: int | None = None) -> str:
    t = " ".join(str(v or "").split())
    return t[:limit] if limit else t


def slugify(title: str) -> str:
    """Lower-case words joined by hyphens, at most SLUG_MAX characters, cut at a word (= slugFromTitle in handoff.ts)."""
    plain = "".join(ch for ch in unicodedata.normalize("NFKD", title.lower()) if not unicodedata.combining(ch))
    out = ""
    for w in re.sub(r"[^a-z0-9]+", " ", plain).split():
        if len(out) + (1 if out else 0) + len(w) > SLUG_MAX:
            break
        out = f"{out}-{w}" if out else w
    return out


def writer_input(
    brief: dict[str, Any],
    research: dict[str, Any],
    problems: list[str],
    *,
    lab: bool = False,
    feedback: str | None = None,
    current_draft: str = "",
    style_guide: str = "",
    official_docs: tuple[str, ...] | list[str] = (),
    sections: tuple[str, ...] | list[str] = (),
    experiment: dict[str, Any] | None = None,
) -> a.WriterInput:
    """The Content Writer's input: the calendar brief's plan and only the research brief's verified claims and sources;
    for a revision (D-197) the person's feedback and the current draft; the site's style guide and the documentation
    sites that count as official (D-203); the article's format, the author's notes and the examples and diagrams the
    brief asks for, and for a section rewrite the headings of the sections to rewrite (D-346); the author's approved
    experiences, expertise and writing preferences (KAN-168); for a Calendar item linked to a Lab experiment, its
    measured facts first and the instructions that go with them (Phase 38, D-434)."""
    if experiment:
        research = xe.with_experiment_source(research, experiment)
    sources = [x for x in research.get("sources") or [] if isinstance(x, dict) and x.get("url")]
    by_id = {str(x.get("id")): x for x in sources}
    facts: list[a.ResearchFact] = []
    for c in research.get("claims") or []:
        if not isinstance(c, dict) or not c.get("verified"):
            continue
        refs = [by_id[i] for i in c.get("sourceIds") or [] if i in by_id]
        if not refs:
            continue
        facts.append(a.ResearchFact(claim=one_line(c.get("claim"), 1000), evidence=one_line(c.get("evidence"), 1500), source_url=str(refs[0]["url"]), source_title=one_line(refs[0].get("title"), 300), more_source_urls=[str(r["url"]) for r in refs[1:]], confidence=c.get("confidence")))
    notes: list[str] = []
    if experiment:
        facts = [*xe.experiment_facts(experiment), *facts]
        notes.append(xe.experiment_notes(experiment))
    if brief.get("titleFixed"):
        # D-280: a person's title is kept as written; check_document enforces it whatever the writer returns.
        notes.append(f"The title is the author's own and is kept exactly as written: “{one_line(brief.get('title'), 300)}”. Return it unchanged as the title. If you would suggest a different one, add it as an editor_note in needs_fact_check.")
        target = one_line(brief.get("targetKeyword") or brief.get("primaryKeyword"), 100)
        if target and target.lower() not in one_line(brief.get("title")).lower():
            # The title cannot carry the keyword, so the article must: the draft check wants it word for word in one or the other.
            notes.append(f"The target keyword “{target}” is not in the title, which cannot change, so write it word for word (same words, same order) in the article's first paragraph.")
    if not sections:
        notes.append(draft_requirements(brief))
    if brief.get("notes"):
        notes.append(one_line(brief["notes"], 1500))
    conflicts = [c for c in research.get("conflicts") or [] if isinstance(c, dict)]
    found = [c for c in conflicts if c.get("origin") == "deterministic"]
    reported = [c for c in conflicts if c.get("origin") != "deterministic"]
    if found:
        # KAN-175: the sources the research read disagree; the quality check holds any sentence stating either side.
        notes.append(
            "Must resolve: the sources disagree on these points, so state neither side as fact; say that the sources differ and "
            "which source (and which version) says what, or leave the point out: "
            + "; ".join(
                f"{one_line(c.get('topic'), 200)}: " + " vs ".join(f"“{one_line(p.get('claim'), 200)}”" for p in c.get("positions") or [] if isinstance(p, dict))
                for c in found[:8]
            )
        )
    if reported:
        notes.append("Where the sources disagree (say so in the article, do not pick a side without a source): " + "; ".join(f"{one_line(c.get('topic'), 200)} ({one_line(c.get('note'), 200)})" for c in reported[:8]))
    gaps = [one_line(g, 300) for g in research.get("gaps") or [] if g]
    if gaps:
        notes.append("Not confirmed by the research (do not state as fact): " + "; ".join(gaps[:10]))
    if problems:
        notes.append("Fix these problems from your last attempt:\n- " + "\n- ".join(problems[:20]))
    if lab:
        # The same lab instructions as the Editorial crew's writer: marked commands run in the lab before the draft is saved.
        notes.append(lab_tag_note().strip())
    collection = str(brief.get("collection") or ("news" if brief.get("kind") == "news" else "blog"))
    links = [a.InternalLink(target_path=str(x.get("path")), anchor=one_line(x.get("anchor"), 120), reason=one_line(x.get("reason"), 300)) for x in research.get("internalLinks") or [] if isinstance(x, dict) and str(x.get("path") or "").startswith("/")]
    outline = [one_line(h, 200) for h in (research.get("outline") or brief.get("outline") or []) if isinstance(h, str) and h.strip()]
    keywords = [one_line(k, 100) for k in (brief.get("secondaryKeywords") or brief.get("supportingQueries") or []) if isinstance(k, str) and k.strip()]
    fmt = WRITING_FORMATS[infer_format(brief)[0]]
    revising = bool(feedback) or bool(sections)
    return a.WriterInput(
        title=one_line(brief.get("title"), 300) or "untitled",
        angle=one_line(research.get("scope") or brief.get("angle") or brief.get("gap"), 1000),
        audience=one_line(brief.get("audience"), 300),
        outline=outline[:20],
        target_keyword=one_line(brief.get("targetKeyword") or brief.get("primaryKeyword"), 100),
        keywords=keywords[:10],
        facts=facts[:80],
        internal_links=links[:20],
        notes="\n\n".join(notes)[:6000],
        summary=one_line(research.get("summary"), 3000),
        search_intent=one_line(research.get("searchIntent") or brief.get("intent"), 40),
        sources=[a.SourceInput(url=str(x["url"]), title=one_line(x.get("title"), 300), publisher=one_line(x.get("publisher"), 200)) for x in sources[:60]],
        collection=collection,
        content_types=content_types_for(fmt, ALLOWED_TYPES.get(collection, ALLOWED_TYPES["blog"])),
        categories=[str(brief["category"])] if brief.get("category") else [],
        current_draft=current_draft[:CURRENT_DRAFT_CHARS] if revising else "",
        feedback=str(feedback or "").strip()[:2000],
        style_guide=style_guide,
        official_docs=list(dict.fromkeys(str(h).strip().lower() for h in official_docs if str(h).strip())),
        format=fmt.key,
        format_guide=format_guide(fmt),
        author_notes=str(brief.get("authorNotes") or "").strip()[:6000],
        approved_experiences=approved_experiences(brief),
        author_expertise=[one_line(x, 100) for x in (author_profile(brief).get("expertise") or []) if isinstance(x, str) and x.strip()][:20],
        author_preferences=str(author_profile(brief).get("writingPreferences") or "").strip()[:2000],
        code_examples=[one_line(x, 300) for x in brief.get("codeExamples") or [] if isinstance(x, str) and x.strip()][:20],
        diagrams=[one_line(x, 300) for x in brief.get("diagrams") or [] if isinstance(x, str) and x.strip()][:20],
        sections_to_rewrite=[one_line(h, 200) for h in sections if str(h).strip()][:5],
    )


def draft_requirements(brief: dict[str, Any]) -> str:
    """Phase 01 follow-up (backlog 20): what check_document refuses, told to the writer before its first attempt, so a draft
    is not lost to a check it could have met (the audit found drafts refused for the focus keyword and for missing source
    references). The same limits check_document uses, never stricter."""
    target = one_line(brief.get("targetKeyword") or brief.get("primaryKeyword"), 100)
    keyword = f"the focus keyword (“{target}” unless you choose a better one)" if target else "the focus keyword you choose"
    title = "" if brief.get("titleFixed") else f"title {TITLE[0]}-{TITLE[1]} characters; "
    return (
        "Before you return the draft, check it against what the CMS requires, or the draft is refused: "
        f"{title}meta_description {DESCRIPTION[0]}-{DESCRIPTION[1]} characters; seo_title at most {SEO_TITLE_MAX} characters; "
        f"{keyword} written word for word (same words, same order) in the title or the article; "
        f"a {' or '.join(NEEDS_SOURCES)} article lists in source_references at least one of the sources given here, with its URL exactly as given."
    )


def author_profile(brief: dict[str, Any]) -> dict[str, Any]:
    """KAN-168: the author's expertise and writing preferences the CMS put in the brief (absent from older CMS versions)."""
    p = brief.get("authorProfile")
    return p if isinstance(p, dict) else {}


def approved_experiences(brief: dict[str, Any]) -> list[str]:
    """KAN-168 (D-388): the author's approved experiences relevant to this item, as the writer reads them: the statement
    and, when given, where it happened. The CMS picked the active, relevant ones; at most 12."""
    out: list[str] = []
    for e in brief.get("approvedExperiences") or []:
        if not isinstance(e, dict):
            continue
        statement = one_line(e.get("statement"), 1000)
        if not statement:
            continue
        scope = one_line(e.get("scope"), 300)
        out.append(f"{statement} (where: {scope})" if scope else statement)
    return out[:12]


def first_hand_basis(brief: dict[str, Any]) -> str:
    """The author's own first-hand material for the writing check: their notes and their approved experiences."""
    return "\n".join(x for x in [str(brief.get("authorNotes") or "").strip(), *approved_experiences(brief)] if x)


def writer_tags(brief: dict[str, Any], feedback: str | None) -> tuple[str, ...]:
    """The writer's skill tags (D-284), with its format's task kinds and `format:<key>` (D-346)."""
    extra = format_tags(infer_format(brief)[0])
    base = (*WRITER_TAGS, *(t for t in extra if t.startswith("task:") and t not in WRITER_TAGS))
    return (*run_tags(base, brief, feedback), *(t for t in extra if not t.startswith("task:")))


def _heading_key(h: str) -> str:
    return " ".join(str(h or "").lower().split())


def image_requirements(out: a.WriterOutput, body: str, focus: str) -> list[dict[str, str]]:
    """The writer's image requirements, kept only where they fit the article (D-346): an image belongs under one of its
    H2s (or is the cover), alt text is at most ALT_MAX characters, cut at a word, and never a list of the keyword."""
    h2 = {_heading_key(h): one_line(h, 200) for h in H2_RE.findall(body)}
    out_list: list[dict[str, str]] = []
    for r in out.image_requirements:
        section = h2.get(_heading_key(r.section), "") if r.section.strip() else ""
        if r.section.strip() and not section:
            continue  # a section the article does not have
        if r.purpose == "cover":
            section = ""
        alt = one_line(r.alt_text)
        if len(alt) > ALT_MAX:
            alt = alt[: alt.rfind(" ", 0, ALT_MAX)].rstrip(",;:") if " " in alt[:ALT_MAX] else alt[:ALT_MAX]
        if focus and alt.lower().count(focus.lower()) > 1:
            alt = ""  # keyword stuffing: the image flow writes alt text from the finished image instead
        out_list.append({"purpose": r.purpose, "section": section, "description": one_line(r.description, 500), "alt_text": alt})
    return out_list[:12]


def source_refs(out: a.WriterOutput, research: dict[str, Any], site_url: str) -> list[dict[str, str]]:
    """References only to the brief's own sources (the agent was given only those; this also catches an edited brief).
    The site's own articles reach the brief as paths ("/blog/x"); an article's sources must be full http(s) URLs, or the
    CMS refuses the whole draft ("sources.0.url: Invalid URL"), so a path becomes this site's URL."""
    known = {str(x.get("url")).rstrip("/") for x in research.get("sources") or [] if isinstance(x, dict) and x.get("url")}

    def absolute(url: str) -> str:
        return f"{site_url.rstrip('/')}{url}" if url.startswith("/") and not url.startswith("//") else url

    return [{"title": one_line(r.title, 300) or r.url, "url": absolute(r.url), "publisher": one_line(r.publisher, 200)} for r in out.source_references if r.url.rstrip("/") in known]


MD_LINK_RE = re.compile(r"\]\((https?://[^)\s]+|/[^)\s]*)\)")


def linked_sources(body: str, research: dict[str, Any], site_url: str) -> list[dict[str, str]]:
    """The research brief's sources the article body links to (Markdown links), in the order they first appear, with the
    title and publisher the research recorded. Used only when the writer listed no source reference."""
    by_url = {str(x.get("url")).rstrip("/"): x for x in research.get("sources") or [] if isinstance(x, dict) and x.get("url")}
    out: list[dict[str, str]] = []
    seen: set[str] = set()
    for url in MD_LINK_RE.findall(body or ""):
        key = url.rstrip("/")
        src = by_url.get(key)
        if src is None or key in seen:
            continue
        seen.add(key)
        absolute = f"{site_url.rstrip('/')}{url}" if url.startswith("/") and not url.startswith("//") else url
        out.append({"title": one_line(src.get("title"), 300) or absolute, "url": absolute, "publisher": one_line(src.get("publisher"), 200)})
    return out


def format_of(brief: dict[str, Any]) -> dict[str, str]:
    key, source = infer_format(brief)
    return {"key": key, "label": WRITING_FORMATS[key].label, "source": source}


def check_sections(out: a.WriterOutput, targets: list[dict[str, Any]], brief: dict[str, Any], research: dict[str, Any], *, site_url: str, research_id: str | None) -> tuple[dict[str, Any], list[str]]:
    """D-346: the rewritten sections' document and the problems that block it. Every section asked for must come back,
    non-empty and without an H1 or H2 of its own (the web app splices each one under its heading)."""
    got = {_heading_key(x.heading): x for x in out.sections}
    problems: list[str] = []
    sections: list[dict[str, str]] = []
    for t in targets:
        heading = str(t.get("heading") or "")
        x = got.get(_heading_key(heading))
        body = str(x.body_mdx if x else "").strip()
        if not body:
            problems.append(f"sections: “{heading}” was not returned; return it in sections with its heading exactly as given")
            continue
        if TOP_HEADING_RE.search(body):
            problems.append(f"sections: “{heading}” contains an H1 or H2; a section's sub-headings are H3")
            continue
        sections.append({"heading": heading, "base_hash": str(t.get("base_hash") or ""), "body_mdx": body})
    refs = source_refs(out, research, site_url)
    joined = "\n\n".join(f"## {x['heading']}\n\n{x['body_mdx']}" for x in sections)
    focus = one_line(brief.get("targetKeyword") or brief.get("primaryKeyword"))
    doc: dict[str, Any] = {
        "flow": "draft_topic_flow",
        "mode": "sections",
        "research_id": research_id,
        "format": format_of(brief),
        "sections": sections,
        "body_mdx": joined,  # what the lab, the link check and the output check read
        "source_references": refs,
        "sources": refs,
        "image_requirements": image_requirements(out, joined, focus),
        "fact_check_flags": fact_check_flags(out.needs_fact_check),
        "summary": one_line(out.summary, 2000),
    }
    return doc, problems


# D-203: what the editor reads for each kind of item the writer could not settle.
FACT_CHECK_REASONS = {
    "unsupported": "Not among the research brief's verified facts: check it against an official source, or remove it.",
    "not_run": "Not run in the lab: run it and copy the recorded output, or keep the article's note that it was not run.",
    "author_confirm": "Only the author can confirm this (first-hand experience or opinion): confirm it, or remove it.",
    "editor_note": "A note from the writer for the editor.",
}
FACT_CHECK_FLAGS_MAX = 20


FACT_CHECK_CLAIM_SENT = 1000  # what the document keeps of a claim; the review shows 300 of it (callbacks.ts)


def fact_check_flags(items: list[a.FactCheckItem]) -> list[dict[str, str]]:
    """The writer's needs_fact_check items as draft flags, each with the reason its kind gives (D-203)."""
    out = []
    for it in items:
        # The web app cuts the claim it shows at FACT_CHECK_CLAIM_MAX (300) characters at a word, with "…" (KAN-59):
        # cut here at 300 too, a long claim reached it already cut mid-word ("sensitive v") with nothing left to mark.
        claim = one_line(it.claim, FACT_CHECK_CLAIM_SENT)
        if claim:
            out.append({"claim": claim, "kind": it.kind, "reason": FACT_CHECK_REASONS.get(it.kind, FACT_CHECK_REASONS["unsupported"]), "severity": "warning"})
    return out[:FACT_CHECK_FLAGS_MAX]


def suggested_title_flag(title: str) -> dict[str, str]:
    """D-280: the writer's title for a person's topic, kept only as a note for the editor (an editor_note asks nothing)."""
    return {"claim": f"Suggested title: {one_line(title, 300)}", "kind": "editor_note", "reason": FACT_CHECK_REASONS["editor_note"], "severity": "warning"}


def keyword_in(keyword: str, title: str, body: str) -> bool:
    """Whether a keyword appears word for word (case ignored) in the title or the article."""
    k = keyword.lower()
    return k in title.lower() or k in body.lower()


def switched_keyword_flag(chosen: str, used: str) -> dict[str, str]:
    """The writer's focus keyword was not in the title or the article, so another keyword of the brief that is became it."""
    return {"claim": f"Focus keyword: “{one_line(chosen, 100)}” is not in the title or the article, so “{one_line(used, 100)}” (also a keyword of this topic, and in the text) is used instead", "kind": "editor_note", "reason": FACT_CHECK_REASONS["editor_note"], "severity": "warning"}


def check_document(out: a.WriterOutput, brief: dict[str, Any], research: dict[str, Any], *, site_url: str, research_id: str | None) -> tuple[dict[str, Any], list[str]]:
    """The draft's document from the writer's structured output, and the problems that block it (deterministic).

    Fills only what is derived, never invented: the slug from the title when the writer's is malformed, Open Graph
    text from the SEO title and meta description, the excerpt from the meta description, the canonical URL from the site
    address, and the schema.org type from the content type."""
    problems: list[str] = []
    switched = ""
    collection = str(brief.get("collection") or ("news" if brief.get("kind") == "news" else "blog"))
    title = one_line(out.title)
    # D-280 (KAN-118): a person's title (brief.titleFixed) is never reworded: the article keeps it as written and the
    # writer's own title is only a suggestion in the draft's notes. The writer cannot fix its length, so that is no problem.
    fixed = one_line(brief.get("title")) if brief.get("titleFixed") else ""
    suggested = title if fixed and title and title != fixed else ""
    if fixed:
        title = fixed
    elif not TITLE[0] <= len(title) <= TITLE[1]:
        problems.append(f"title: {len(title)} characters; it must be {TITLE[0]}-{TITLE[1]}")
    meta = one_line(out.meta_description)
    if not DESCRIPTION[0] <= len(meta) <= DESCRIPTION[1]:
        problems.append(f"meta_description: {len(meta)} characters; it must be {DESCRIPTION[0]}-{DESCRIPTION[1]}")
    seo_title = one_line(out.seo_title) or title
    if len(seo_title) > SEO_TITLE_MAX:
        problems.append(f"seo_title: {len(seo_title)} characters; at most {SEO_TITLE_MAX}")
    slug = one_line(out.slug).lower()
    if fixed or not (slug and len(slug) <= SLUG_MAX and SLUG_RE.match(slug)):
        slug = slugify(title)
    if not slug:
        problems.append("slug: none could be made from the title")
    focus = one_line(out.focus_keyword) or one_line(brief.get("targetKeyword") or brief.get("primaryKeyword"))
    if not focus:
        problems.append("focus_keyword: missing")
    elif len(focus) > FOCUS_MAX:
        problems.append(f"focus_keyword: {len(focus)} characters; at most {FOCUS_MAX}")
    body = str(out.body_mdx or "").strip()
    if not body:
        problems.append("body_mdx: empty")
    elif focus and not keyword_in(focus, title, body):
        # A brief's other keyword the article does use is kept as the focus keyword (noted for the editor) rather than
        # failing the draft: with a person's title (D-280) the title can no longer be changed to carry the writer's choice.
        others = [one_line(k, 100) for k in [brief.get("targetKeyword"), brief.get("primaryKeyword"), *(brief.get("secondaryKeywords") or [])] if isinstance(k, str) and k.strip()]
        found = next((k for k in others if len(k) <= FOCUS_MAX and keyword_in(k, title, body)), "")
        if found:
            switched = focus
            focus = found
        else:
            problems.append(f"focus_keyword: “{focus}” appears in neither the title nor the article")
    excerpt = one_line(out.excerpt)
    if not DESCRIPTION[0] <= len(excerpt) <= DESCRIPTION[1]:
        excerpt = meta
    allowed = ALLOWED_TYPES.get(collection, ALLOWED_TYPES["blog"])
    content_type = out.content_type if out.content_type in allowed else ""
    if not content_type:
        problems.append(f"content_type: “{out.content_type}” is not one of {', '.join(allowed)}")
    refs = source_refs(out, research, site_url)
    if content_type in NEEDS_SOURCES and not refs:
        # Phase 01 follow-up (backlog 20): the brief's own sources the article links to are its references, as given in
        # the research (never a source the writer was not given).
        refs = linked_sources(body, research, site_url)
    if content_type in NEEDS_SOURCES and not refs:
        problems.append(f"source_references: a {content_type} article needs at least one source from the research")
    og_title = one_line(out.og_title) or seo_title
    og_description = one_line(out.og_description) or meta
    secondary = list(dict.fromkeys(one_line(k, 100) for k in out.secondary_keywords if k and one_line(k).lower() != focus.lower()))[:10]
    original = {k: brief.get(k) for k in ("title", "angle", "audience", "intent", "outline", "targetKeyword", "secondaryKeywords", "category", "collection", "tags", "notes") if brief.get(k) not in (None, "", [])}
    doc: dict[str, Any] = {
        "flow": "draft_topic_flow",
        "research_id": research_id,
        "title": title,
        "seo_title": seo_title if seo_title != title else "",
        "meta_description": meta,
        "slug": slug,
        "focus_keyword": focus,
        "secondary_keywords": secondary,
        "excerpt": excerpt,
        "body_mdx": body,
        "summary": one_line(out.summary, 2000),
        "og_title": og_title,
        "og_description": og_description,
        "canonical_url": f"{site_url.rstrip('/')}/{collection}/{slug}" if slug else "",
        "schema_type": SCHEMA_TYPE.get(content_type, "BlogPosting"),
        "content_type": content_type,
        "category": out.category,
        "tags": out.tags,
        "source_references": refs,
        "sources": refs,  # the web app's validator: an external link not among these is flagged
        "format": format_of(brief),  # D-346
        "image_requirements": image_requirements(out, body, focus),  # D-346
        "fact_check_flags": ([suggested_title_flag(suggested)] if suggested else []) + ([switched_keyword_flag(switched, focus)] if switched else []) + fact_check_flags(out.needs_fact_check),
        "topic": {
            "original": original,
            "improved": {
                "title": title,
                "seo_title": seo_title,
                "focus_keyword": focus,
                "secondary_keywords": secondary,
                "outline": [one_line(h, 200) for h in H2_RE.findall(body)][:30],
                "scope": one_line(research.get("scope"), 1000),
                "search_intent": one_line(research.get("searchIntent"), 40),
                "content_type": content_type,
                "category": out.category,
            },
        },
    }
    return doc, problems


@persist(INSTANCE_ONLY)
class DraftTopicFlow(LabVerification, SeoFlow[DraftTopicState]):
    FLOW: ClassVar[str] = "draft_topic_flow"
    MAX_CORRECTIONS: ClassVar[int] = MAX_ATTEMPTS - 1  # D-409: the writer's corrections after Lab results

    @start()
    async def load(self) -> None:
        async with self.step("load") as rec:
            s, web = self.state, self.deps.web
            await self.retry(lambda: web.set_draft_status(s.draft_id, "generating", None))
            b = await self.retry(lambda: web.calendar_brief(s.calendar_id))
            s.brief = {k: v for k, v in b.items() if k not in ("examples", "currentDraft", "styleGuide")}
            s.style_guide = str(b.get("styleGuide") or "")  # D-203: the writer's style_guide tool serves it
            s.article_id = b.get("postId") or s.article_id
            # A revision (Improve, Regenerate): the writer revises the post as the editor left it. Without feedback the
            # article is written from the research brief, whatever the post holds.
            s.current_draft = str(b.get("currentDraft") or "")[:CURRENT_DRAFT_CHARS] if (s.feedback or s.sections) else ""
            try:
                r = await self.retry(lambda: web.latest_research(s.calendar_id, s.research_id))
            except WebAppError as e:
                if e.status != 404:
                    raise
                r = {}  # no brief for this item (or not the one asked for): nothing is written
            s.research, s.research_id = r, str(r.get("id") or "") or None
            verified = sum(1 for c in r.get("claims") or [] if isinstance(c, dict) and c.get("verified"))
            fmt = format_of(s.brief)
            rec.detail.update({"research_id": s.research_id, "research_status": r.get("status"), "verified_claims": verified, "sources": len(r.get("sources") or []), "revision": bool(s.feedback), "current_draft_chars": len(s.current_draft), "format": fmt, "sections": [x.get("heading") for x in s.sections]})
            log.info(f"Writing “{one_line(b.get('title'), 200)}” from research brief {s.research_id} ({r.get('status')}): {count(verified, 'verified claim')}, {count(len(r.get('sources') or []), 'source')}", extra={"event": "draft_topic_loaded", "research_id": s.research_id})

    @router(load)
    def after_load(self) -> str:
        s = self.state
        if s.sections and not s.current_draft.strip():
            s.problems = ["the post has no text to rewrite sections of"]
            return "to_fail"
        ev = xe.evidence_of(s.brief)
        if ev and not xe.ready(ev):
            # Phase 38 (D-434): a Lab-linked item is written only from evidence that holds (or by hand).
            s.problems = [xe.blocked_reason(ev)]
            log.warning(f"Not writing: {s.problems[0]}"[:500], extra={"event": "draft_topic_lab_blocked"})
            return "to_fail"
        return "to_write" if s.research.get("status") == "complete" else "to_no_research"

    @listen(or_("to_write", "to_retry"))
    async def write(self) -> None:
        async with self.step("write") as rec:
            s, d = self.state, self.deps
            s.attempts += 1
            inp = writer_input(
                s.brief,
                s.research,
                s.problems,
                lab=d.settings.lab_verification_enabled,
                feedback=s.feedback,
                current_draft=s.current_draft,
                style_guide=s.style_guide,
                official_docs=d.settings.docs_allowlist,
                sections=[str(x.get("heading") or "") for x in s.sections],
                experiment=xe.evidence_of(s.brief),
            )
            runner = d.extra.get("run_agent") or run_agent
            if s.sections:
                what = f"rewrites {count(len(s.sections), 'section')} of the current draft ({', '.join(inp.sections_to_rewrite)})"
            else:
                what = "revises the current draft with the person's feedback" if s.current_draft else "writes the article and its metadata" + (" with the person's feedback" if s.feedback else "")
            log.info(f"Attempt {s.attempts} of {MAX_ATTEMPTS}: the Content Writer {what}" + (" (fixing the last attempt's problems)" if s.problems else ""), extra={"event": "draft_topic_attempt", "attempt": s.attempts})
            # D-202: the writer records real output with capture_output; its recordings are kept across attempts.
            sink = list(s.evidence)
            t_sink, t_lab = EVIDENCE_SINK.set(sink), LAB_CAPTURE.set(self._lab_capture if self._lab_ready() else None)
            try:
                r = await runner("writer", inp, AgentDeps(d.settings, d.llm, d.web, d.retriever), tags=writer_tags(s.brief, s.feedback))
            except AgentBudgetExceeded as e:
                s.add_cost(e.metadata.cost_usd, e.metadata.total_tokens)
                s.outcome = "paused_budget"
                s.errors.append(f"budget: {e.detail}")
                log.warning(f"Paused: the LLM budget is reached ({e.detail})", extra={"event": "draft_topic_budget"})
                return
            finally:
                EVIDENCE_SINK.reset(t_sink)
                LAB_CAPTURE.reset(t_lab)
                if len(sink) > len(s.evidence):
                    log.info(f"The writer recorded {count(len(sink) - len(s.evidence), 'command output')} in the lab", extra={"event": "draft_topic_captured", "captures": len(sink) - len(s.evidence)})
                s.evidence = sink
            m = r.metadata
            s.add_cost(m.cost_usd, m.total_tokens)
            s.agent = {"agent": m.agent_ref, "model_alias": m.model_alias, "models": m.models, "prompt_version": m.prompt_version, "execution_id": m.execution_id, "attempts": m.attempts, "tokens": m.total_tokens, "cost_usd": m.cost_usd, "skills": list(getattr(m, "skills", []) or [])}
            out = r.output
            if not r.ok or not isinstance(out, a.WriterOutput):
                code = r.error.code if r.error else "internal"
                s.document = None
                s.problems = [f"the writer did not finish ({code}): {r.error.message if r.error else 'no result'}"[:500]]
                rec.detail.update({"status": "failed", "code": code})
                log.warning(f"The writer did not finish ({code})", extra={"event": "draft_topic_agent_failed"})
                return
            ev = xe.evidence_of(s.brief)
            research = xe.with_experiment_source(s.research, ev)
            if s.sections:
                s.document, s.problems = check_sections(out, s.sections, s.brief, research, site_url=d.settings.site_url, research_id=s.research_id)
            else:
                s.document, s.problems = check_document(out, s.brief, research, site_url=d.settings.site_url, research_id=s.research_id)
            s.unsupported = unsupported_claims(out.needs_fact_check)
            s.document["lab_evidence"] = list(s.evidence)
            if ev:
                s.document["lab_experiment"] = xe.draft_reference(ev)
            self._check_writing(s.document, rec)
            rec.detail.update({"words": len(str(s.document.get("body_mdx") or "").split()), "problems": len(s.problems), "sources": len(s.document.get("source_references") or [])})

    def _check_writing(self, doc: dict[str, Any], rec: Any) -> None:
        """D-346: the writing rules, checked without a model. While the writer has an attempt left, what is worth one
        goes back to it as problems; the rest (and everything on the last attempt) becomes warnings for the editor."""
        s = self.state
        ev = xe.evidence_of(s.brief)
        issues = writing_issues(
            str(doc.get("body_mdx") or ""),
            support=support_text(s.research, s.evidence, *([xe.experiment_support(ev)] if ev else [])),
            author_notes=first_hand_basis(s.brief),
            focus_keyword="" if s.sections else str(doc.get("focus_keyword") or ""),
            exempt=s.current_draft,
            recorded=bool(s.evidence),
            section=bool(s.sections),
            sources=source_texts(s.research),
        )
        if ev:
            issues += xe.experiment_issues(str(doc.get("body_mdx") or ""), ev, whole=not s.sections)
        if not issues:
            rec.detail["writing_issues"] = 0
            return
        last = s.attempts - s.gap_rewrites >= MAX_ATTEMPTS
        again = [i for i in issues if i.retry and not last]
        left = issue_flags([i for i in issues if i not in again])
        doc["fact_check_flags"] = list(doc.get("fact_check_flags") or []) + (xe.lab_flags(left) if ev else left)
        s.problems += [f"writing: {i.message}" for i in again]
        rec.detail["writing_issues"] = {"total": len(issues), "sent_back": len(again), "codes": sorted({i.code for i in issues})}
        log.info(
            f"Writing check: {count(len(issues), 'issue')} ({', '.join(sorted({i.code for i in issues}))})"
            + (f"; {count(len(again), 'issue')} go back to the writer" if again else "; noted for the editor"),
            extra={"event": "draft_topic_writing_check", "issues": len(issues), "sent_back": len(again)},
        )

    @router(write)
    def after_write(self) -> str:
        s = self.state
        if s.outcome == "paused_budget":
            return "to_paused"
        if s.document is not None and not s.gap_checked and s.unsupported:
            return "to_gap"
        return self._after_draft()

    def _after_draft(self) -> str:
        s = self.state
        return "to_verify" if s.document is not None and not s.problems else self._again()

    def _again(self) -> str:
        s = self.state
        return "to_retry" if not s.stale and s.attempts - s.gap_rewrites < MAX_ATTEMPTS else "to_fail"

    @listen("to_gap")
    async def gap_research(self) -> None:
        """D-205: the researcher checks the writer's unsupported claims; sourced facts become a new brief to write from."""
        async with self.step("gap_research") as rec:
            s, d = self.state, self.deps
            s.gap_checked = True
            claims = s.unsupported
            inp = gap_researcher_input(s.brief, s.research, claims)
            log.info(f"Gap check: the researcher checks {count(len(inp.questions), 'claim')} the writer could not support against official documentation", extra={"event": "gap_research_start", "claims": len(claims)})
            runner = d.extra.get("run_agent") or run_agent
            retrievals = seed_retrievals(inp.given_sources)
            reset_sink = RETRIEVAL_SINK.set(retrievals)
            try:
                r = await runner(researcher_spec(s.brief), inp, AgentDeps(d.settings, d.llm, d.web, d.retriever), tags=run_tags(RESEARCH_TAGS, s.brief, s.feedback))
            except AgentBudgetExceeded as e:
                s.add_cost(e.metadata.cost_usd, e.metadata.total_tokens)
                s.outcome = "paused_budget"
                s.errors.append(f"budget: {e.detail}")
                log.warning(f"Paused: the LLM budget is reached ({e.detail})", extra={"event": "draft_topic_budget"})
                return
            finally:
                RETRIEVAL_SINK.reset(reset_sink)
            m = r.metadata
            s.add_cost(m.cost_usd, m.total_tokens)
            out = r.output
            if not r.ok or not isinstance(out, a.ResearcherOutput):
                code = r.error.code if r.error else "internal"
                rec.detail.update({"status": "failed", "code": code})
                log.warning(f"Gap check: the researcher did not finish ({code}); the draft goes on with its claims flagged", extra={"event": "gap_research_failed"})
                return
            model = {"agent": m.agent_ref, "model_alias": m.model_alias, "models": m.models, "prompt_version": m.prompt_version, "execution_id": m.execution_id, "purpose": "gap_check"}
            ev = evidence_assessment(out, retrievals, d.settings, s.brief, inp.given_sources)
            body, added = merge_gap_facts(s.research, out, run_id=s.id, model=model, evidence=ev)
            rec.detail["evidence"] = {k: ev["summary"][k] for k in ("supported", "contradicted", "partial", "unsupported", "not_retrieved", "no_source")}
            rec.detail.update({"claims": len(claims), "facts": len(out.facts), "added": added, "open": len(out.open_questions)})
            if not added:
                log.info(f"Gap check: no claim could be sourced ({count(len(out.open_questions), 'open question')}); the draft goes on with its claims flagged", extra={"event": "gap_research_none"})
                return
            saved = await self.retry(lambda: d.web.save_research(body))
            if saved.get("status") != "complete" or not saved.get("researchId"):
                log.warning(f"Gap check: the new brief was stored as {saved.get('status')} ({saved.get('error') or 'no reason'}); the draft goes on from the first brief", extra={"event": "gap_research_not_stored"})
                return
            s.research = await self.retry(lambda: d.web.latest_research(s.calendar_id, str(saved["researchId"])))
            s.research_id = str(s.research.get("id") or saved["researchId"])
            s.gap_rewrites += 1
            s.problems = []  # the rewrite starts from the new brief; the first draft's problems were for that draft
            rec.detail.update({"research_id": s.research_id, "verified": saved.get("verified")})
            log.info(f"Gap check: {count(added, 'fact')} added from official sources (brief {s.research_id}); the writer writes again from it", extra={"event": "gap_research_added", "added": added, "research_id": s.research_id})

    @router(gap_research)
    def after_gap(self) -> str:
        s = self.state
        if s.outcome == "paused_budget":
            return "to_paused"
        return "to_retry" if s.gap_rewrites else self._after_draft()

    @listen("to_verify")
    async def verify(self) -> None:
        """The owner's fact check in the lab (content.txt, D-179): a marked command that fails is an error flag on the
        draft, so the editorial pipeline stops the item at validation and it is not scheduled. Then every link in the
        draft is checked (KAN-133): a broken one is a warning. KAN-238: a draft opted in to the claim-verification
        pilot also has its claims checked by moks-rag's verifier; the result is stored once the draft is saved."""
        async with self.step("verify") as rec:
            doc = self.state.document
            if doc is not None:
                await self._verify_in_lab(doc, rec, log)
                await self._check_links(doc, rec, log)
                self._check_output_provenance(doc, rec)
                await self._check_claims(doc, rec)

    async def _check_claims(self, doc: dict[str, Any], rec: Any) -> None:
        """KAN-238: only when the pilot is on and this draft is opted in (the web app says so); never a flag on the
        draft and never a reason to stop it: the editor reads the verdicts on the review page. A repeated attempt with
        the same text reuses the result instead of asking again."""
        s = self.state
        body = str(doc.get("body_mdx") or "")
        if s.claim_check.get("revision") == claim_revision(body):
            return
        s.claim_check = {}
        if not s.draft_id or s.sections or not body.strip():
            return
        try:
            why, _rev, _text = await pilot_text(self.deps.web, s.draft_id)
        except WebAppError as e:
            log.warning(f"Claim verification pilot not checked: the web app answered {e.status} ({e.code})", extra={"event": "claim_pilot_unknown"})
            return
        if why:
            return
        revision = claim_revision(body)
        result = await verify_claims(self.deps.extra.get("rag"), draft_id=s.draft_id, revision=revision, text=body)
        s.add_cost(float((result.get("usage") or {}).get("cost_usd") or 0), int((result.get("usage") or {}).get("tokens") or 0))
        s.claim_check = result
        rec.detail["claim_verification"] = {"status": result["status"], "claims": len(result["claims"]), "summary": result["summary"], "latency_ms": result.get("latencyMs")}
        log.info(f"Claim verification pilot: {describe(result)}; stored with the draft once it is saved", extra={"event": "claim_pilot_checked", "status": result["status"]})

    def _check_output_provenance(self, doc: dict[str, Any], rec: Any) -> None:
        """D-202 (KAN-47): every output block must copy a recording of this run (or quote a source page). One that does
        not is an error flag, so the item stops at validation before the fact-check model reads it."""
        s = self.state
        sources = [str(x.get("url") or "") for x in doc.get("source_references") or [] if isinstance(x, dict)]
        flags, counts = output_provenance(str(doc.get("body_mdx") or ""), doc.get("lab_evidence") or [], sources, exempt=s.current_draft)
        doc["fact_check_flags"] = list(doc.get("fact_check_flags") or []) + flags
        rec.detail["output_provenance"] = {**counts, "recordings": len(doc.get("lab_evidence") or [])}
        if not counts["output_blocks"]:
            return
        bad = counts["unrecorded"] + counts["differs"]
        log.log(
            logging.WARNING if bad else logging.INFO,
            f"Output blocks: {counts['output_blocks']} in the draft, {counts['recorded']} copied from a lab recording"
            + (f", {counts['quoted']} quoted from a source" if counts["quoted"] else "")
            + (f", {counts['exempt']} kept from the person's version" if counts["exempt"] else "")
            + (f"; {count(bad, 'block')} not backed by a recording, so the item stops at validation" if bad else ""),
            extra={"event": "output_provenance", **counts},
        )

    def _sections_body(self, *, dry_run: bool) -> dict[str, Any]:
        """D-346: what the web app splices into the post (POST /calendar/{id}/sections)."""
        s = self.state
        doc = s.document or {}
        model = str((s.agent.get("models") or [None])[0] or s.agent.get("model_alias") or self.deps.settings.llm_model)[:80]
        return {"draftId": s.draft_id, "runId": s.id, "researchId": s.research_id, "dryRun": dry_run, "sections": doc.get("sections") or [], "document": doc, "model": model, "promptVersion": str(s.agent.get("prompt_version") or "")[:40] or None}

    def _sections_report(self, report: dict[str, Any]) -> None:
        s = self.state
        s.validation_report = report
        conflicts = [str(c) for c in report.get("conflicts") or []]
        if conflicts:
            s.stale = True  # the person changed it since: writing again cannot help
            s.problems = [f"“{c}” changed in the post since it was picked for rewriting; pick it again" for c in conflicts]
        else:
            s.problems = [str(e) for e in report.get("errors") or []]
        log_validation(log, report, retry=bool(s.problems) and not s.stale and s.attempts < MAX_ATTEMPTS)

    @listen(verify)
    async def validate_draft(self) -> None:
        async with self.step("validate"):
            s = self.state
            doc = s.document or {}
            if s.sections:
                # The web app splices the sections into the post as it is now and checks the whole article; nothing is saved.
                self._sections_report(await self.retry(lambda: self.deps.web.save_sections(s.calendar_id, self._sections_body(dry_run=True))))
                return
            report = await self.retry(lambda: self.deps.web.validate(str(s.article_id), {"draftId": s.draft_id, "kind": "new_article", "document": doc}))
            s.validation_report = report
            s.problems = [str(e) for e in report.get("errors") or []]
            if s.problems:
                # D-409 (KAN-196): the Lab's real results for the blocks that failed, while the writer has an attempt left.
                s.problems += writer_feedback(doc.get("lab_transcript") or [], attempt=s.attempts - s.gap_rewrites, max_attempts=MAX_ATTEMPTS)
            log_validation(log, report, retry=bool(s.problems) and s.attempts < MAX_ATTEMPTS)

    @router(validate_draft)
    def after_validate(self) -> str:
        return "to_save" if not self.state.problems else self._again()

    @listen("to_save")
    async def save(self) -> None:
        async with self.step("save"):
            s = self.state
            doc = s.document or {}
            if s.sections:
                await self._save_sections(doc)
                return
            r = s.validation_report
            model = str((s.agent.get("models") or [None])[0] or s.agent.get("model_alias") or self.deps.settings.llm_model)[:80]
            body = {"kind": "new_article", "document": doc, "changes": [], "flags": r.get("flags") or [], "summary": f"New article: {doc.get('title', '')}", "model": model, "promptVersion": str(s.agent.get("prompt_version") or "")[:40] or None, "threadId": s.draft_id, "runId": s.id, "researchId": s.research_id}

            async def save() -> dict[str, Any]:
                await self.retry(lambda: self.deps.web.save_draft(s.draft_id, body))
                return {"draftId": s.draft_id}

            # KAN-206 (D-411): with FLOW_RECOVERY on, the save is the run's checkpointed side effect, keyed by the draft and
            # its document: a resumed or repeated attempt with the same document reuses it instead of saving it again.
            await checkpointed("save", 50, {"draft_id": s.draft_id, "document": doc}, save, effect=DRAFT_EFFECT, key=draft_key(str(s.draft_id), doc), article_id=str(s.article_id) if s.article_id else None)
            if s.claim_check and s.claim_check.get("revision") == claim_revision(str(doc.get("body_mdx") or "")):
                await report_after_save(self.deps.web, str(s.draft_id), s.claim_check)
            s.problems = []
            s.outcome = "draft_ready"
            s.result = {"research_id": s.research_id, "title": doc.get("title"), "slug": doc.get("slug"), "content_type": doc.get("content_type"), "schema_type": doc.get("schema_type"), "sources": len(doc.get("source_references") or []), "attempts": s.attempts}
            log.info(f"Saved: draft {s.draft_id} “{doc.get('title', '')}” goes into its post; add_images_to_draft_flow makes its images", extra={"event": "draft_topic_saved", "draft_id": s.draft_id, RUN_ONLY: {"seo_title": doc.get("seo_title"), "meta_description": doc.get("meta_description"), "slug": doc.get("slug")}})

    async def _save_sections(self, doc: dict[str, Any]) -> None:
        """D-346: the web app splices the rewritten sections into the post (a new revision, so an approval of the old
        text no longer holds) and closes the draft. A section changed since the check stops it: nothing is written."""
        s = self.state
        report = await self.retry(lambda: self.deps.web.save_sections(s.calendar_id, self._sections_body(dry_run=False)))
        if not report.get("ok"):
            self._sections_report(report)
            reason = f"The sections were not saved: {'; '.join(s.problems[:5]) or 'the web app refused them'}"[:1000]
            await self.retry(lambda: self.deps.web.set_draft_status(s.draft_id, "generation_failed", reason))
            s.errors.append(reason)
            s.outcome = "generation_failed"
            log.warning(reason, extra={"event": "draft_topic_sections_refused"})
            return
        headings = [str(x.get("heading")) for x in doc.get("sections") or []]
        s.problems = []
        s.outcome = "sections_saved"
        s.result = {"research_id": s.research_id, "sections": headings, "version": report.get("version"), "attempts": s.attempts}
        log.info(f"Saved: {count(len(headings), 'section')} rewritten in the post ({', '.join(headings)}), post version {report.get('version')}", extra={"event": "draft_topic_sections_saved", "draft_id": s.draft_id})

    @listen("to_fail")
    async def failed(self) -> None:
        async with self.step("failed"):
            s = self.state
            reason = f"The draft did not pass its checks: {'; '.join(s.problems[:5])}"[:1000]
            await self.retry(lambda: self.deps.web.set_draft_status(s.draft_id, "generation_failed", reason))
            s.errors.append(reason)
            s.outcome = "generation_failed"
            log.warning(f"Gave up after {count(s.attempts, 'attempt')}: {reason}", extra={"event": "draft_topic_failed", RUN_ONLY: {"problems": s.problems[:20]}})

    @listen("to_no_research")
    async def no_research(self) -> None:
        async with self.step("no_research"):
            s = self.state
            reason = f"Research insufficient: the latest research brief is {s.research.get('status') or 'missing'}; nothing was written."
            await self.retry(lambda: self.deps.web.set_draft_status(s.draft_id, "generation_failed", reason))
            s.errors.append(reason)
            s.outcome = "research_failed"
            log.warning(reason, extra={"event": "draft_topic_no_research"})

    @listen("to_paused")
    async def paused(self) -> None:
        async with self.step("paused"):
            s = self.state
            await self.retry(lambda: self.deps.web.set_draft_status(s.draft_id, "generation_failed", f"Paused: {s.errors[-1] if s.errors else 'LLM budget reached'}"[:1000]))
