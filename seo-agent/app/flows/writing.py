"""Writing formats and the deterministic writing checks of draft_topic_flow (D-346, Phase 08).

Formats: a calendar item can name how its article is written (`format` in the brief, set in the Calendar; = the keys of
WRITING_FORMATS in moks-cms src/lib/editorial/writing.ts). Without one, `infer_format` picks one from the brief's own
words, so every draft has one. A format is not a template: it tells the writer which of the article concerns
(CONCERNS) its readers usually need, which content type the CMS gets, and which skills the run loads (its task kinds,
app/data/skills/*). The writer leaves out what the topic does not need and adds what it does.

Checks (`writing_issues`): what the writing rules forbid, found in the article's prose without a model:
  evidence  first-person experience without the author's notes, numbers (percentages, multipliers, latency,
            throughput, money) that none of the facts, the author's notes or the lab recordings contain, and claims
            of production use without a source;
  seo       the focus keyword repeated far beyond natural use (keyword stuffing);
  style     generic AI introductions, filler and marketing phrases, generic closing sections, repeated sentences, and
            heading structure (skipped levels, duplicate headings, empty sections).
Evidence and stuffing issues, and style issues past STYLE_RETRY_HITS, go back to the writer while it has an attempt
left; anything left after that is a warning on the draft for the editor, never a reason to fail the draft.
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass, field
from typing import Any

from ..execution.evidence import FENCE_RE
from ..quantities import match_quantities, quantities_of, quantity_claim
from .shingles import copies_of

# The questions an engineering article answers where they apply (Phase 08). A format names the ones its readers
# usually need; the writer decides per topic.
CONCERNS: dict[str, str] = {
    "problem": "the problem, stated concretely",
    "why": "why it matters, and to whom",
    "prerequisites": "prerequisites (versions, access, prior knowledge)",
    "architecture": "the architecture or the moving parts and how they interact",
    "implementation": "the implementation, step by step",
    "examples": "practical examples (commands, configuration, code)",
    "outcomes": "the expected outcome",
    "validation": "how to verify that it worked",
    "limitations": "limitations and trade-offs",
    "mistakes": "common mistakes",
    "operations": "operational considerations (cost drivers, security, upgrades, failure modes, observability)",
    "alternatives": "alternatives, and when to choose them",
    "references": "references to the official documentation and the sources",
}


@dataclass(frozen=True)
class WritingFormat:
    key: str
    label: str
    content_types: tuple[str, ...]  # the CMS content types it maps to, best first (the collection's allowed ones win)
    kinds: tuple[str, ...]  # extra skill task kinds for its run (app/skill_registry/package.py TASK_KINDS)
    covers: tuple[str, ...]  # the CONCERNS its readers usually need, in reading order
    guide: str


WRITING_FORMATS: dict[str, WritingFormat] = {
    f.key: f
    for f in (
        WritingFormat(
            "tutorial", "Technical tutorial", ("tutorial", "analysis"), ("examples",),
            ("problem", "prerequisites", "implementation", "examples", "outcomes", "validation", "mistakes", "references"),
            "Readers follow along. Say what they will have at the end, list prerequisites with versions, then give the "
            "steps in the order they run, each with its command or code and what the reader should see. Show how to "
            "verify the result and the mistakes people usually make. Keep background short.",
        ),
        WritingFormat(
            "architecture", "Architecture explanation", ("analysis", "tutorial"), ("architecture", "diagram"),
            ("problem", "why", "architecture", "implementation", "operations", "limitations", "alternatives", "references"),
            "Explain how the parts fit: the components, what each is responsible for, how requests and data flow "
            "between them, and where state lives. Name the trade-offs each design choice makes, the failure modes and "
            "how the design behaves under them, and when a different design is the better choice.",
        ),
        WritingFormat(
            "troubleshooting", "Troubleshooting guide", ("tutorial", "analysis"), ("troubleshooting", "examples"),
            ("problem", "why", "validation", "implementation", "mistakes", "operations", "references"),
            "Start from the symptom the reader sees (the exact error message where the facts give one). Then the likely "
            "causes, most common first, how to confirm each one, the fix for each, how to verify the fix, and how to "
            "prevent it from coming back.",
        ),
        WritingFormat(
            "comparison", "Product comparison", ("analysis",), (),
            ("problem", "alternatives", "operations", "limitations", "references"),
            "Compare on criteria the reader's decision depends on, stated up front, with each claim about a product "
            "sourced. A table helps when there are several criteria. End with which option fits which situation, not "
            "with a single winner unless the facts support one. Never invent prices, limits or benchmark numbers.",
        ),
        WritingFormat(
            "case_study", "Engineering case study", ("analysis",), ("architecture",),
            ("problem", "architecture", "implementation", "outcomes", "limitations", "mistakes", "references"),
            "Tell what a team faced, what it changed and what happened, from the author's notes or a publicly "
            "documented case with its sources. Results and numbers come only from those; without them, describe the "
            "approach and say that results are not reported. Close with lessons a reader can apply.",
        ),
        WritingFormat(
            "news_analysis", "News analysis", ("news", "analysis"), (),
            ("problem", "why", "operations", "limitations", "references"),
            "Say what happened, sourced, in the first paragraph. Then what it changes for engineers who run or build "
            "on it, who is affected, what to do now, and what is still unknown. Keep speculation labelled as such.",
        ),
        WritingFormat(
            "deep_dive", "Technical deep dive", ("analysis", "tutorial"), ("architecture", "examples"),
            ("problem", "why", "architecture", "implementation", "examples", "limitations", "alternatives", "references"),
            "Go one level below the usual explanation: how it works internally, with the mechanism, the data "
            "structures or protocols involved, and examples that show the behaviour. Be precise about versions and "
            "about where the behaviour is documented.",
        ),
        WritingFormat(
            "benchmark", "Benchmark report", ("analysis",), ("examples",),
            ("problem", "prerequisites", "implementation", "validation", "limitations", "references"),
            "State the question, the method and the environment (versions, hardware, configuration, load) before any "
            "result. Every number comes from a lab recording of this run or a cited source; without them, publish the "
            "method and say that the results are not measured here. Say what the results do not show.",
        ),
        WritingFormat(
            "opinion", "Opinion article", ("opinion", "analysis"), (),
            ("problem", "why", "alternatives", "limitations", "references"),
            "Argue one position clearly, from the author's notes where there are any, and back each factual claim with a "
            "source. Give the strongest counter-arguments fairly and say where the position does not hold.",
        ),
        WritingFormat(
            "release", "Release analysis", ("news", "analysis"), ("examples",),
            ("problem", "why", "prerequisites", "operations", "mistakes", "references"),
            "Cover what the release changes that matters to engineers, from the release notes and official sources: "
            "new capabilities, breaking changes and deprecations, the upgrade path, and what to check before upgrading. "
            "Link the release notes. Do not restate the changelog line by line.",
        ),
    )
}
DEFAULT_FORMAT = "deep_dive"

# Inference from the brief's own words, in order: the first rule that matches the title or main query wins.
_RULES: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("comparison", re.compile(r"\b(vs\.?|versus|compared|comparison|comparing|alternatives? to)\b", re.I)),
    ("troubleshooting", re.compile(r"\b(troubleshoot\w*|debug\w*|fix(es|ing)?|not working|fail(s|ed|ing|ure)?|errors?|crashloop\w*|oomkilled|timeouts?)\b", re.I)),
    ("benchmark", re.compile(r"\bbenchmark\w*\b|\bperformance test\w*\b|\bload test\w*\b", re.I)),
    ("case_study", re.compile(r"\bcase study\b|\bhow we\b|\blessons (learned|from)\b|\bpost-?mortem\b", re.I)),
    ("tutorial", re.compile(r"^\s*(how to|step[- ]by[- ]step|a guide to|guide to|getting started|set(ting)? up|install(ing)?|deploy(ing)?|build(ing)?|creat(e|ing)|configur(e|ing))\b", re.I)),
    ("release", re.compile(r"\b(releases?d?|launch(es|ed)?|announc\w+|general availability|what'?s new|v?\d+\.\d+(\.\d+)? (is )?(out|ga))\b", re.I)),
    ("architecture", re.compile(r"\barchitecture\b|\bdesign(ing)? (a|an|the)\b|\bhow \w+(\s\w+)? works\b", re.I)),
    ("deep_dive", re.compile(r"\b(deep dive|internals|under the hood|in depth|explained)\b", re.I)),
    ("opinion", re.compile(r"\b(should you|the case (for|against)|is dead|overrated|why you should(n'?t)?|stop using)\b", re.I)),
)


def infer_format(brief: dict[str, Any]) -> tuple[str, str]:
    """The format of a brief: the one it names (`set`), else one inferred from its words (`inferred`)."""
    named = str(brief.get("format") or "").strip()
    if named in WRITING_FORMATS:
        return named, "set"
    queries = [str(q) for q in brief.get("supportingQueries") or [] if str(q).strip()]
    texts = [str(brief.get("title") or ""), *queries[:1]]
    for key, rule in _RULES:
        if any(rule.search(t) for t in texts if t):
            return key, "inferred"
    if str(brief.get("kind") or "") == "news" or str(brief.get("collection") or "") == "news":
        return "news_analysis", "inferred"
    intent = str(brief.get("intent") or "").strip().lower()
    by_intent = {"how-to": "tutorial", "howto": "tutorial", "how to": "tutorial", "tutorial": "tutorial", "troubleshooting": "troubleshooting", "comparison": "comparison", "commercial": "comparison"}
    if intent in by_intent:
        return by_intent[intent], "inferred"
    return DEFAULT_FORMAT, "inferred"


def format_tags(key: str) -> tuple[str, ...]:
    """A format's skill tags: its task kinds, then `format:<key>` (which a web app skill can name)."""
    fmt = WRITING_FORMATS.get(key) or WRITING_FORMATS[DEFAULT_FORMAT]
    return (*(f"task:{k}" for k in fmt.kinds), f"format:{fmt.key}")


def content_types_for(fmt: WritingFormat, allowed: Iterable[str]) -> list[str]:
    """The collection's allowed content types with the format's own first (the writer is told to use the first)."""
    allowed = list(allowed)
    preferred = [t for t in fmt.content_types if t in allowed]
    return [*preferred, *(t for t in allowed if t not in preferred)]


def format_guide(fmt: WritingFormat) -> str:
    """What the writer reads about its format."""
    covers = "; ".join(CONCERNS[c] for c in fmt.covers)
    return (
        f"{fmt.label}. {fmt.guide}\n"
        f"Readers of this format usually need: {covers}. This is not a template: use your own headings, leave out what "
        "this topic does not need, and add what it does."
    )


# --- checks -------------------------------------------------------------------------------------------------------

STYLE_RETRY_HITS = 4  # style phrases at which the writer gets another attempt (fewer are warnings for the editor)
STUFFING_MIN_COUNT = 6  # the focus keyword at least this often…
STUFFING_DENSITY = 0.03  # …and at this share of the article's words is stuffing
MAX_ISSUES = 12

GENERIC_INTRO = re.compile(
    r"^(in (today'?s|the|this) (fast[- ]paced|ever[- ]evolving|ever[- ]changing|rapidly (changing|evolving)|modern|digital) (world|landscape|era|age)"
    r"|in this (article|post|blog post|guide|tutorial)[, ]+(we|you|i)('ll| will| are going to)"
    r"|have you ever (wondered|struggled|found yourself)"
    r"|in recent years,"
    r"|as (technology|the cloud|ai|software) (continues to|keeps) (evolve|grow|advance)"
    r"|(imagine|picture this)\b"
    r"|welcome to\b"
    r"|in the (world|realm) of\b)",
    re.I,
)
PHRASES: tuple[str, ...] = (
    "it is worth noting that", "it's worth noting that", "it is important to note", "it's important to note",
    "needless to say", "at the end of the day", "let's dive in", "let's dive deep", "let's dive into", "without further ado",
    "delve into", "delves into", "in conclusion,", "to sum up,", "to summarize,", "in summary,", "game-changer", "game changer",
    "unlock the power", "unlock the full potential", "unleash the power", "harness the power", "seamless",
    "cutting-edge", "revolutionize", "revolutionizes", "revolutionary", "supercharge", "elevate your", "take your .* to the next level",
    "next level", "look no further", "in today's digital", "a testament to", "plays a crucial role", "plays a pivotal role",
    "navigate the complexities", "ever-evolving", "the power of", "best-in-class", "world-class", "state-of-the-art",
)
_PHRASE_RE = re.compile("|".join(rf"\b{p}" if p[0].isalnum() else re.escape(p) for p in PHRASES), re.I)
GENERIC_CLOSING = re.compile(r"^(conclusion|summary|wrapping up|final thoughts|key takeaways|tl;?dr|in summary|to sum up)\s*:?$", re.I)

FIRST_PERSON = re.compile(
    r"\b(in (my|our) (experience|testing|tests|benchmarks?|production|clusters?|team|setup|environment|projects?)"
    r"|(i|we)('ve| have)? (tested|benchmarked|measured|deployed|migrated|built|tried|found|saw|noticed|learned|spent|struggled|discovered|ran|run this|have been running|have run)"
    r"|(i|we) (use|run|operate) (it|this|them) (in|for) production)\b",
    re.I,
)
_BEYOND_LAB = re.compile(r"\b(experience|production|customers?|clients?|team|company|employer|years?|months?)\b", re.I)
PRODUCTION = re.compile(
    r"\b((is|are) (widely |heavily )?used in production by|used in production at|powers? (production|most|many) (workloads|systems|companies)"
    r"|(trusted|used|adopted) by (thousands|millions|hundreds|most|many) of (companies|teams|organizations|engineers)"
    r"|(fortune|industry) (500 )?leaders (use|rely))\b",
    re.I,
)
NUMBER_CLAIMS = re.compile(
    r"(?<![\w.])(\d+(?:[.,]\d+)?)\s?(%|percent\b)"
    r"|(?<![\w.])(\d+(?:\.\d+)?)\s?[x×]\s+(faster|slower|cheaper|more|less|fewer|better|improvement|reduction|speedup|throughput)\b"
    r"|(?<![\w.])(\d[\d,]*(?:\.\d+)?)\s?(ms|milliseconds|µs|microseconds|rps|req/s|requests per second|qps|tps|ops/s|gb/s|mb/s)\b"
    r"|[$€£]\s?(\d[\d,]*(?:\.\d+)?)\s?(k|m|bn|million|billion)?"
    r"|(?<![\w.])(\d[\d,]*(?:\.\d+)?)\s?(usd|dollars|euros)\b",
    re.I,
)
_INLINE_CODE = re.compile(r"`[^`\n]*`")
_LINK = re.compile(r"!?\[([^\]]*)\]\([^)]*\)")
_TAG_LINE = re.compile(r"^\s*</?[A-Z][\w.]*[^>]*>?\s*$|^\s*(import|export)\s", re.M)
_HTML = re.compile(r"<[^>\n]+>")
_HEADING = re.compile(r"^(#{1,6})\s+(.+?)\s*#*\s*$")
_SENTENCE_SPLIT = re.compile(r"(?<=[.!?])\s+")


@dataclass(frozen=True)
class WritingIssue:
    code: str  # generic_intro | filler | closing | repeated | headings | stuffing | first_person | number | production | copied
    group: str  # evidence | seo | style | originality
    message: str  # what the writer is told to fix
    claim: str = ""  # the text in question, for the editor's flag
    retry: bool = False  # worth another attempt while one is left


@dataclass
class _Prose:
    paragraphs: list[str] = field(default_factory=list)
    section_of: list[int] = field(default_factory=list)  # each paragraph's heading (index into headings), -1 before any
    headings: list[tuple[int, str, int]] = field(default_factory=list)  # level, text, blocks (prose, code, media) under it


_BLOCK = "\x00"  # a code fence or an MDX element: content under a heading, but no prose


def _prose(body: str) -> _Prose:
    """The article's prose: paragraphs without code, MDX tags, link targets or inline code; and its headings."""
    text = FENCE_RE.sub(f"\n\n{_BLOCK}\n\n", body or "")
    text = _TAG_LINE.sub(_BLOCK, text)
    out = _Prose()

    def content(p: str | None) -> None:
        if out.headings:
            lv, t, n = out.headings[-1]
            out.headings[-1] = (lv, t, n + 1)
        if p:
            out.paragraphs.append(p)
            out.section_of.append(len(out.headings) - 1)

    for block in re.split(r"\n\s*\n", text):
        lines = [ln for ln in block.strip().splitlines() if ln.strip()]
        para: list[str] = []

        def flush(para: list[str]) -> None:
            raw = " ".join(para)
            p = " ".join(_HTML.sub(" ", _LINK.sub(r"\1", _INLINE_CODE.sub(" ", raw.replace(_BLOCK, " ")))).split())
            if p:
                content(p)
            elif _BLOCK in raw or raw.strip().startswith("!["):
                content(None)
            para.clear()

        for ln in lines:
            h = _HEADING.match(ln.strip())
            if h:
                flush(para)
                out.headings.append((len(h.group(1)), h.group(2).strip(), 0))
                continue
            para.append(ln.strip().lstrip(">-*+ ").strip() if ln.strip() != _BLOCK else _BLOCK)
        flush(para)
    return out


_WORD = re.compile(r"[a-z0-9][a-z0-9'-]{3,}")


def _words(s: str) -> set[str]:
    return set(_WORD.findall(s.lower()))


def _repeats_article(p: _Prose, heading: int) -> bool:
    """Whether the section under `heading` mostly restates sentences from earlier in the article."""
    before = [_words(s) for para, h in zip(p.paragraphs, p.section_of, strict=True) if h < heading for s in _SENTENCE_SPLIT.split(para)]
    before = [w for w in before if len(w) >= 4]
    mine = [_words(s) for para, h in zip(p.paragraphs, p.section_of, strict=True) if h == heading for s in _SENTENCE_SPLIT.split(para)]
    mine = [w for w in mine if len(w) >= 4]
    if len(mine) < 2 or not before:
        return False
    restated = sum(1 for w in mine if max(len(w & b) / len(w | b) for b in before) >= 0.45)
    return restated / len(mine) >= 0.5


def _numbers(text: str) -> set[str]:
    """Every number in a text, normalised (commas dropped, trailing .0 dropped)."""
    out = set()
    for n in re.findall(r"\d[\d,]*(?:\.\d+)?", text or ""):
        n = n.replace(",", "")
        if "." in n:
            n = n.rstrip("0").rstrip(".")
        out.add(n)
    return out


def _sentence(para: str, start: int, end: int) -> str:
    """The sentence of `para` around [start, end), at most 300 characters."""
    left = max(para.rfind(". ", 0, start), para.rfind("! ", 0, start), para.rfind("? ", 0, start))
    right = min([i for i in (para.find(". ", end), para.find("! ", end), para.find("? ", end)) if i != -1] or [len(para)])
    return para[left + 2 if left != -1 else 0 : right + 1].strip()[:300]


def writing_issues(
    body: str,
    *,
    support: str = "",
    author_notes: str = "",
    focus_keyword: str = "",
    exempt: str = "",
    recorded: bool = False,
    section: bool = False,
    sources: Iterable[str] = (),
) -> list[WritingIssue]:
    """What the writing rules forbid in an article (or, with `section`, in rewritten sections, which have no
    introduction of their own). `support` is the text the article may draw numbers from (the facts, their evidence,
    the lab recordings); `author_notes` the author's own first-hand notes; `recorded` whether the lab recorded commands
    for this draft (then "I ran …" reports a real run, but claims about production or a team still need the notes);
    text also in `exempt` (the person's own version of the article) is the person's and is never an issue. KAN-171:
    `sources` are the texts retrieved from the research sources (shingles.source_texts); a paragraph that copies one
    of them outside a quotation goes back to the writer."""
    p = _prose(body)
    kept = " ".join(_prose(exempt).paragraphs).lower() if exempt else ""
    issues: list[WritingIssue] = []

    def own(text: str) -> bool:
        return not (kept and text.lower() in kept)

    # Evidence: first-hand experience, numbers and production claims need a basis.
    numbers_ok = _numbers(support) | _numbers(author_notes)
    # KAN-164: a quantity with a unit (8 GB, 30 seconds, 7 days, port 443) is backed by an equal value in any unit of
    # its dimension (8192 MB, 0.5 minutes, 1 week), never by the same digits in another one.
    quantities_ok = quantities_of(support) + quantities_of(author_notes)
    first_person: list[str] = []
    unsupported: list[str] = []
    production: list[str] = []
    for para in p.paragraphs:
        if not author_notes.strip():
            for m in FIRST_PERSON.finditer(para):
                s = _sentence(para, m.start(), m.end())
                if recorded and not _BEYOND_LAB.search(s):
                    continue
                if own(s) and s not in first_person:
                    first_person.append(s)
        quantities = quantities_of(para)
        for q in quantities:
            s = _sentence(para, q.start, q.end)
            if quantity_claim(s) and not match_quantities([q], quantities_ok).ok and own(s) and s not in unsupported:
                unsupported.append(s)
        for m in NUMBER_CLAIMS.finditer(para):
            if any(q.start <= m.start() < q.end for q in quantities) and quantity_claim(_sentence(para, m.start(), m.end())):
                continue  # a quantity stated as a fact: judged by value above
            n = next(g for g in (m.group(1), m.group(3), m.group(5), m.group(7), m.group(9)) if g)
            n = n.replace(",", "").rstrip("0").rstrip(".") if "." in n else n.replace(",", "")
            s = _sentence(para, m.start(), m.end())
            if n not in numbers_ok and own(s) and s not in unsupported:
                unsupported.append(s)
        for m in PRODUCTION.finditer(para):
            s = _sentence(para, m.start(), m.end())
            if own(s) and s not in production:
                production.append(s)
    for s in first_person[:4]:
        issues.append(WritingIssue("first_person", "evidence", f"First-hand experience with no author's notes to back it (write it as documented behaviour, or drop it): “{s}”", s, True))
    for s in unsupported[:4]:
        issues.append(WritingIssue("number", "evidence", f"A number or quantity that is in none of the facts or lab recordings (use a sourced figure, or say it without one): “{s}”", s, True))
    for s in production[:2]:
        issues.append(WritingIssue("production", "evidence", f"A claim of production use with no source among the facts (source it or drop it): “{s}”", s, True))

    # Originality (KAN-171, D-389): a paragraph copied from one retrieved source, outside quotes and code.
    for c in copies_of(body, [t for t in sources if t.strip()], exempt=exempt)[:3]:
        issues.append(WritingIssue("copied", "originality", f"A paragraph copies a research source word for word ({c.share:.0%} of its wording); put it in your own words, or quote it with the source named: “{c.excerpt}…”", c.excerpt, True))

    # SEO: the focus keyword at a density no reader would write.
    words = sum(len(x.split()) for x in p.paragraphs)
    kw = " ".join(focus_keyword.lower().split())
    if kw and words:
        times = sum(len(re.findall(rf"(?<!\w){re.escape(kw)}(?!\w)", x.lower())) for x in p.paragraphs)
        density = times * len(kw.split()) / words
        h2 = [t for lv, t, _ in p.headings if lv == 2]
        in_headings = sum(1 for t in h2 if kw in t.lower())
        if (times >= STUFFING_MIN_COUNT and density > STUFFING_DENSITY) or (len(h2) >= 4 and in_headings / len(h2) > 0.6):
            issues.append(WritingIssue("stuffing", "seo", f"Keyword stuffing: “{focus_keyword}” {times} times ({density:.1%} of the words, in {in_headings} of {len(h2)} section headings); use it where it reads naturally, and vary the wording elsewhere", focus_keyword, True))

    # Style: generic openings, filler, marketing, generic closings, repetition, headings.
    style: list[WritingIssue] = []
    if not section and p.paragraphs and GENERIC_INTRO.search(p.paragraphs[0]) and own(p.paragraphs[0]):
        first = p.paragraphs[0][:200]
        style.append(WritingIssue("generic_intro", "style", f"A generic introduction: open with the reader's problem or the answer instead of “{first}”", first))
    found: dict[str, int] = {}
    for para in p.paragraphs:
        for m in _PHRASE_RE.finditer(para):
            if own(_sentence(para, m.start(), m.end())):
                k = m.group(0).lower()
                found[k] = found.get(k, 0) + 1
    if found:
        listed = ", ".join(f"“{k}”" + (f" ×{n}" if n > 1 else "") for k, n in sorted(found.items()))
        style.append(WritingIssue("filler", "style", f"Filler or marketing wording: {listed}; say the concrete thing instead", listed))
    # A closing "Summary" is fine (the site's own articles use one); one that restates the article is not.
    closing = [t for i, (lv, t, _) in enumerate(p.headings) if lv == 2 and GENERIC_CLOSING.match(t) and _repeats_article(p, i)]
    if closing:
        style.append(WritingIssue("closing", "style", f"The closing section (“{closing[-1]}”) restates the article; end on what the reader does next, a limitation or the decision, or leave it out", closing[-1]))
    seen: dict[str, int] = {}
    for para in p.paragraphs:
        for s in _SENTENCE_SPLIT.split(para):
            k = " ".join(re.sub(r"[^\w\s]", "", s.lower()).split())
            if len(k) >= 50:
                seen[k] = seen.get(k, 0) + 1
    repeated = [k for k, n in seen.items() if n > 1 and own(k)]
    if repeated:
        style.append(WritingIssue("repeated", "style", f"{len(repeated)} sentence(s) appear twice; say each thing once", repeated[0][:200]))
    heading_problems: list[str] = []
    prev = 1
    titles: dict[str, int] = {}
    for i, (lv, t, n) in enumerate(p.headings):
        if lv > prev + 1:
            heading_problems.append(f"“{t}” is an H{lv} under an H{prev}")
        if lv == 2:
            titles[t.lower()] = titles.get(t.lower(), 0) + 1
        nxt = p.headings[i + 1][0] if i + 1 < len(p.headings) else 0
        if n == 0 and not (nxt > lv) and i + 1 < len(p.headings):
            heading_problems.append(f"“{t}” has no text")
        prev = lv
    heading_problems += [f"“{t}” is used for {n} sections" for t, n in titles.items() if n > 1]
    if heading_problems:
        style.append(WritingIssue("headings", "style", "Heading structure: " + "; ".join(heading_problems[:5]), heading_problems[0]))
    hits = sum(found.values()) + sum(1 for s in style if s.code in ("generic_intro", "closing", "repeated"))
    retry_style = hits >= STYLE_RETRY_HITS or any(s.code == "generic_intro" for s in style)
    issues += [WritingIssue(s.code, s.group, s.message, s.claim, retry_style and s.code != "headings") for s in style]
    return issues[:MAX_ISSUES]


KIND_OF = {"evidence": "unsupported", "seo": "editor_note", "style": "editor_note", "originality": "editor_note"}
REASON_OF = {
    "evidence": "Not backed by the research, the author's notes or a lab recording: source it, confirm it, or remove it.",
    "seo": "Reads as keyword stuffing to readers and search engines: use the keyword where it reads naturally.",
    "style": "A writing rule of the site (no generic intros, filler, marketing language or repetition): rewrite it plainly.",
    "originality": "Copies a research source word for word: put it in the article's own words, or quote it with the source named.",
}


def issue_flags(issues: list[WritingIssue]) -> list[dict[str, str]]:
    """Issues left after the last attempt, as warnings for the editor (never errors: they do not stop the draft)."""
    return [{"claim": (i.claim or i.message)[:1000], "kind": KIND_OF[i.group] if i.code != "first_person" else "author_confirm", "reason": REASON_OF[i.group], "severity": "warning", "check": f"writing:{i.code}"} for i in issues]


def support_text(research: dict[str, Any], evidence: list[dict[str, Any]] | None = None, *extra: str) -> str:
    """The text an article may take numbers from: the verified facts and their evidence, the brief's summary, the lab
    recordings of this run, and anything else given (the person's own draft)."""
    parts: list[str] = [str(research.get("summary") or "")]
    for c in research.get("claims") or []:
        if isinstance(c, dict) and c.get("verified"):
            parts += [str(c.get("claim") or ""), str(c.get("evidence") or "")]
    for e in evidence or []:
        if isinstance(e, dict):
            parts += [str(e.get("command") or ""), str(e.get("stdout") or ""), str(e.get("stderr") or "")]
    return "\n".join([*parts, *extra])
