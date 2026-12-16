"""Evidence for research briefs (Phase 07): what the researcher actually retrieved, and whether it supports each claim.

A source URL alone is not evidence. While the Editorial Researcher works, every tool that returns a source's text records
that text here (RETRIEVAL_SINK, filled by app/tools ToolContext): official documentation pages (also when Docling
converted them), this site's articles, registry answers and the knowledge-base passages the flow gathered. After the run,
`assess` checks each claim against the retrieved text of each source it cites:

- supported: the claim's quoted excerpt is found in the retrieved text (normalised: case, quotes, dashes, whitespace,
  markdown), or a passage of the text carries the claim's words and every number and version the claim states (a
  quantity with a unit as an equal value in any unit of its dimension: "8 GB" by "8192 MB", KAN-164, app/quantities.py);
- contradicted: a passage states the same thing with the opposite meaning: a negation, the opposite direction, state,
  bound, order or truth ("does not support", "increases" for "reduces"; KAN-161, polarity_contradiction);
- partial: the text shares part of the claim but not enough (or misses a number or version the claim states);
- unsupported: the source was retrieved and does not say it;
- not_retrieved: the run never read that source's text (a URL it was only given, or a search result);
- conflicting_sources: two sources the run read state the claim differently (KAN-175, `source_conflicts`): one with
  the opposite meaning, another value of the same quantity, or another version. A person decides which is right.

Only a supported claim is verified. Everything here is deterministic: no model call decides what counts as evidence.

It also ranks sources (Phase 07 priority: official documentation, official release notes, original research, recognised
technical publications, approved internal knowledge, this site's articles, other), reads the version a page documents
from its URL, and flags stale sources and version mismatches.
"""

from __future__ import annotations

import math
import re
import statistics
import unicodedata
from contextvars import ContextVar
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any
from urllib.parse import urlsplit

from .quantities import Quantity, compare_quantities, match_quantities, quantities_of, restated, strip_quantities

# --- retrieval ledger ---------------------------------------------------------------------------------------------------

MAX_DOC_CHARS = 300_000  # the retrieved text kept per source (a long reference page; the agent saw at most 12,000 at a time)
MAX_DOCS = 120


@dataclass
class Retrieved:
    url: str
    text: str
    title: str
    via: str  # docs | docling | article | registry | rag | lab
    retrieved_at: str


@dataclass
class Retrievals:
    """The text of every source the researcher's tools returned in this run, by normalised URL."""

    docs: dict[str, Retrieved] = field(default_factory=dict)
    official_hosts: set[str] = field(default_factory=set)  # vendor sites this run confirmed with official_site

    def add(self, url: str, text: str, *, title: str = "", via: str) -> None:
        key = url_key(url)
        if not key or not text.strip():
            return
        now = datetime.now(UTC).isoformat()
        old = self.docs.get(key)
        if old is not None:
            if text not in old.text and len(old.text) < MAX_DOC_CHARS:  # another section of the same page
                old.text = (old.text + "\n\n" + text)[:MAX_DOC_CHARS]
            return
        if len(self.docs) >= MAX_DOCS:
            return
        self.docs[key] = Retrieved(url=url.split("#", 1)[0], text=text[:MAX_DOC_CHARS], title=title, via=via, retrieved_at=now)

    def get(self, url: str) -> Retrieved | None:
        return self.docs.get(url_key(url))


# Set by the research step around the researcher's run; read by ToolContext (as EVIDENCE_SINK, app/execution/evidence.py).
RETRIEVAL_SINK: ContextVar[Retrievals | None] = ContextVar("retrieval_sink", default=None)


def url_key(url: str) -> str:
    """One key for a source however it was written: no fragment, no trailing slash, host lower-cased, no www."""
    u = (url or "").strip().split("#", 1)[0]
    if not u:
        return ""
    if u.startswith("/"):
        return u.rstrip("/") or u
    parts = urlsplit(u)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return ""
    host = parts.hostname.lower().removeprefix("www.")
    path = parts.path.rstrip("/")
    return f"{host}{path}" + (f"?{parts.query}" if parts.query else "")


# --- text normalisation and matching ------------------------------------------------------------------------------------

_QUOTES = str.maketrans({"‘": "'", "’": "'", "“": '"', "”": '"', "–": "-", "—": "-", "−": "-", " ": " "})
_MARKDOWN = re.compile(r"[*_`#>|\[\]]+")
_TOKEN = re.compile(r"[a-z0-9]+(?:[.\-/][a-z0-9]+)*")
_NUMBER = re.compile(r"(?<![a-z0-9.])v?(\d+(?:[.,]\d+)*)(?:%|x)?(?![a-z0-9])")
STOPWORDS = frozenset(
    "a an the and or but if of to in on at by for with from as is are was were be been being it its this that these those "
    "can may might will would should could do does did done has have had not no yes than then so such into onto over under "
    "about after before also any all each every both more most less least other only same own very via per which who whom "
    "whose what when where why how you your we our they their there here use used using uses".split()
)
MIN_EXCERPT_CHARS = 20


def normalize(text: str) -> str:
    """Lower-case text with typographic quotes, dashes, markdown and spacing made uniform, and thousands separators gone."""
    t = unicodedata.normalize("NFKC", text or "").translate(_QUOTES).lower()
    t = _MARKDOWN.sub(" ", t)
    t = re.sub(r"(?<=\d),(?=\d{3}\b)", "", t)
    return " ".join(t.split())


def tokens(text: str) -> list[str]:
    return _TOKEN.findall(normalize(text))


def _stem(w: str) -> str:
    for end in ("ing", "ed", "es", "e", "s"):
        if len(w) > len(end) + 3 and w.endswith(end):
            return w[: -len(end)]
    return w


def content_words(text: str) -> set[str]:
    """The words that carry a text's meaning, stemmed; hyphenated and snake_case words count part by part, a version
    (1.30) as itself."""
    out: set[str] = set()
    for t in tokens(text):
        parts = [t] if re.fullmatch(r"v?\d+(\.\d+)+", t) else re.split(r"[-/_]", t)
        out |= {_stem(w) for w in parts if len(w) > 2 and w not in STOPWORDS and not w.isdigit()}
    return out


# Words that flip or pin a claim's meaning: a claim that states one must find it in the passage that supports it, and a
# passage that negates what the claim does not is only partial support ("can never return" is not "can return").
POLARITY = frozenset("true false enabled disabled enable disable deprecated removed required optional supported unsupported always never".split())
NEGATIONS = frozenset("not never no cannot can't don't doesn't isn't aren't won't without".split())


def _words(text: str) -> set[str]:
    return set(re.findall(r"[a-z']+", normalize(text)))


def polarity_conflict(claim: str, passage: str) -> bool:
    c, p = _words(claim), _words(passage)
    cs, ps = {_stem(w) for w in c}, {_stem(w) for w in p}
    if any(_stem(w) in cs and _stem(w) not in ps for w in POLARITY):
        return True
    return bool(not (c & NEGATIONS) and (p & NEGATIONS))


# --- polarity contradictions (KAN-161, D-376) ----------------------------------------------------------------------------
# The same rules as moks-cms src/lib/editorial/quality/polarity.ts; tests/fixtures/claim_polarity.json drives both.

# Axis → (kind, words of the positive pole, words of the negative pole). The first conflicting axis wins.
_AXES: tuple[tuple[str, str, tuple[str, ...], tuple[str, ...]], ...] = (
    (
        "amount",
        "direction",
        tuple("increase increases increased increasing raise raises raised raising grow grows grew grown growing rise rises rose risen more higher larger bigger boost boosts boosted".split()),
        tuple(
            "decrease decreases decreased decreasing reduce reduces reduced reducing reduction lower lowers lowered lowering less fewer smaller shrink shrinks shrank shrunk shrinking decline declines declined".split()
        ),
    ),
    ("speed", "direction", ("faster", "quicker"), ("slower",)),
    ("quality", "direction", tuple("improve improves improved improving improvement better".split()), tuple("degrade degrades degraded degrading degradation worse worsen worsens worsened".split())),
    ("enabled", "state", ("enable", "enables", "enabled", "enabling"), ("disable", "disables", "disabled", "disabling")),
    ("supported", "state", ("support", "supports", "supported", "supporting"), ("unsupported",)),
    ("required", "state", ("require", "requires", "required", "requiring", "mandatory"), ("optional",)),
    (
        "allowed",
        "state",
        ("allow", "allows", "allowed", "allowing", "permit", "permits", "permitted"),
        tuple("deny denies denied denying forbid forbids forbidden disallow disallows disallowed prohibit prohibits prohibited".split()),
    ),
    ("available", "state", ("available",), ("unavailable",)),
    ("lifecycle", "state", ("introduce", "introduces", "introduced", "added"), ("deprecate", "deprecates", "deprecated", "removed")),
    ("bound", "bound", ("minimum", "min"), ("maximum", "max")),
    ("order", "order", ("before",), ("after",)),
    ("truth", "truth", ("always", "true"), ("false",)),
)
_LEXICON: dict[str, tuple[str, int]] = {w: (axis, pole) for axis, _k, pos, neg in _AXES for pole, words in ((1, pos), (-1, neg)) for w in words}
_KIND_OF: dict[str, str] = {axis: kind for axis, kind, _p, _n in _AXES}
_IGNORED = re.compile(r"\b(?:not only|not just|not merely|not simply|whether or not|if not|or not)\b")
_PHRASES: tuple[tuple[re.Pattern[str], tuple[str, int] | str | None], ...] = (
    (_IGNORED, None),
    (re.compile(r"\b(?:no|not) (?:more|greater|higher|larger) than\b"), ("bound", -1)),
    (re.compile(r"\b(?:no|not) (?:less|fewer|lower|smaller) than\b"), ("bound", 1)),
    (re.compile(r"\bat most\b|\bup to\b"), ("bound", -1)),
    (re.compile(r"\bat least\b"), ("bound", 1)),
    (re.compile(r"\bprior to\b"), ("order", 1)),
    (re.compile(r"\bno longer\b"), "negation"),
)
_NEGATION_WORDS = frozenset("not no never cannot without neither none nothing nobody".split())
_CLAUSE_SPLIT = re.compile(r",?\s+(?:but|however|whereas|although|though|yet)\s+|;\s*|:\s+|\s+-\s+")
POLARITY_OVERLAP = 0.5  # share of a claim clause's content words an evidence clause must state before polarity is compared
_MIN_CONTENT_WORDS = 2


@dataclass
class PolarityConflict:
    kind: str  # negation | direction | state | bound | order | truth
    claim_word: str  # the word that flips the claim's meaning ("" for the side without a negation)
    evidence_word: str
    overlap: float = 0.0
    claim_clause: str = ""
    evidence_clause: str = ""

    def reason(self, subject: str = "the claim") -> str:
        if self.kind == "negation":
            if self.evidence_word:
                return f'The source negates it ("{self.evidence_word}"); {subject} states it as true.'
            return f'{subject[:1].upper() + subject[1:]} negates it ("{self.claim_word}"); the source states it as true.'
        return f'The source says "{self.evidence_word}"; {subject} says "{self.claim_word}".'


@dataclass
class _Markers:
    negations: list[str]
    axes: dict[str, dict[int, str]]
    content: set[str]


def _polarity_text(text: str) -> str:
    t = unicodedata.normalize("NFKC", text or "").translate(_QUOTES).lower()
    return " ".join(_MARKDOWN.sub(" ", t).split())


def polarity_clauses(text: str) -> list[str]:
    """Sentences of a text split into clauses ("…, but …", "…; …"), normalised."""
    t = _IGNORED.sub(" ", _polarity_text(text))
    out: list[str] = []
    for sentence in re.split(r"(?<=[.!?])\s+|\n+", t):
        out += [c.strip() for c in _CLAUSE_SPLIT.split(sentence) if c.strip()]
    return out


def polarity_of(clause: str) -> _Markers:
    """The negations, polarity words by axis and content words (stemmed) of one normalised clause."""
    axes: dict[str, dict[int, str]] = {}
    negations: list[str] = []

    def mark(axis: str, pole: int, word: str) -> None:
        axes.setdefault(axis, {}).setdefault(pole, word)

    rest = f" {clause} "
    for pat, what in _PHRASES:

        def sub(m: re.Match[str], what: tuple[str, int] | str | None = what) -> str:
            if what == "negation":
                negations.append(m.group(0))
            elif isinstance(what, tuple):
                mark(what[0], what[1], m.group(0))
            return " "

        rest = pat.sub(sub, rest)
    content: set[str] = set()
    for w in re.findall(r"[a-z0-9]+(?:['.][a-z0-9]+)*", rest):
        if w in _NEGATION_WORDS or w.endswith("n't"):
            negations.append(w)
            continue
        if w in _LEXICON:
            mark(*_LEXICON[w], w)
            continue
        if w in STOPWORDS:
            continue
        version = bool(re.fullmatch(r"v?\d+(?:\.\d+)+", w))
        if not version and (w.isdigit() or len(w) <= 2):
            continue
        for part in [w] if version else re.split(r"['.]", w):
            if len(part) > 2 and part not in STOPWORDS:
                content.add(part if version else _stem(part))
    return _Markers(negations, axes, content)


def _single(m: dict[int, str] | None) -> tuple[int, str] | None:
    return next(iter(m.items())) if m and len(m) == 1 else None


def compare_polarity(claim: _Markers, evidence: _Markers) -> PolarityConflict | None:
    """Whether two clauses about the same thing state it with opposite meanings (two flips cancel)."""
    neg_c, neg_e = len(claim.negations) % 2 == 1, len(evidence.negations) % 2 == 1
    explained = False
    for axis, kind in _KIND_OF.items():
        a, b = _single(claim.axes.get(axis)), _single(evidence.axes.get(axis))
        if not a or not b:
            continue
        if a[0] != b[0]:
            if neg_c == neg_e:
                return PolarityConflict(kind, a[1], b[1])
            explained = True  # "not unsupported" is "supported"
    if explained or neg_c == neg_e:
        return None
    cw = claim.negations[0] if neg_c else ""
    ew = evidence.negations[0] if neg_e else ""

    def always(m: _Markers) -> bool:
        t = _single(m.axes.get("truth"))
        return bool(t and t[1] == "always")

    if (ew == "never" and always(claim)) or (cw == "never" and always(evidence)):
        return PolarityConflict("truth", cw or "always", ew or "always")
    return PolarityConflict("negation", cw, ew)


def _other_figures(claim: str, evidence: str) -> bool:
    """Whether two clauses state figures of the same kind and none of them agree (KAN-164): "after the migration it is
    45 ms" and "before the migration it was 120 ms" are two states, not one statement read both ways. The figures decide
    those (match_quantities). Mirrors otherFigures in polarity.ts."""
    a, b = quantities_of(claim), quantities_of(evidence)
    shared = {q.family for q in a} & {q.family for q in b}
    if not shared:
        return False
    return not any(x.family in shared and any(y.family == x.family and compare_quantities(x, y) != "different" for y in b) for x in a)


def _both_states(clause: str, cm: _Markers, best: str, ev: list[tuple[str, _Markers]]) -> bool:
    """Whether a passage gives a figure for both sides of a change, so "before" in one clause and "after" in another are
    two states, not the claim read the other way round (KAN-175, Case 2): "query latency dropped from 120 ms to 45 ms
    after the migration" against "before the migration it was 120 ms; after the migration it is 45 ms". The claim clause
    and the clause compared with it state figures of one family, and another clause of the passage, with the claim's
    order word, states a figure of that family too; the figures then decide (match_quantities, with the change facet).
    Mirrors bothStates in polarity.ts."""
    side = _single(cm.axes.get("order"))
    if side is None:
        return False
    families = {q.family for q in quantities_of(clause)} & {q.family for q in quantities_of(best)}
    return bool(families) and any(
        c != best and _single(m.axes.get("order")) == side and any(q.family in families for q in quantities_of(c)) for c, m in ev
    )


def polarity_contradiction(claim: str, passage: str) -> PolarityConflict | None:
    """The first contradiction between a claim and a passage: for each claim clause (two content words or more), the
    passage clause that carries most of its content words is compared when it carries at least POLARITY_OVERLAP."""
    ev = [(c, polarity_of(c)) for c in polarity_clauses(passage)]
    if not ev:
        return None
    for clause in polarity_clauses(claim):
        cm = polarity_of(clause)
        if len(cm.content) < _MIN_CONTENT_WORDS:
            continue
        best: tuple[str, _Markers] | None = None
        best_share = 0.0
        for e in ev:
            share = len(cm.content & e[1].content) / len(cm.content)
            if share > best_share:
                best, best_share = e, share
        if best is None or best_share < POLARITY_OVERLAP:
            continue
        if _other_figures(clause, best[0]):
            continue
        got = compare_polarity(cm, best[1])
        if got and got.kind == "order" and _both_states(clause, cm, best[0], ev):
            continue
        if got:
            got.overlap, got.claim_clause, got.evidence_clause = round(best_share, 2), clause, best[0]
            return got
    return None


def numbers(text: str) -> set[str]:
    """The numbers and versions a text states (1.29, 6.69.1, 5000, 99.9): single digits are left out, since prose says
    "two" as often as "2"."""
    out: set[str] = set()
    for m in _NUMBER.finditer(normalize(text)):
        n = m.group(1).replace(",", "")
        if len(n.replace(".", "")) >= 2 or "." in n:
            out.add(n.rstrip("."))
    return out


def missing_figures(claim: str, text: str) -> list[str]:
    """The figures of a claim a text does not state (KAN-164): a quantity with a unit counts as stated when the text gives
    an equal value in any unit of its dimension ("8 GB" by "8192 MB", "30 seconds" by "0.5 minutes"), never by the same
    digits in another dimension or as percentage points for a percent; every other number and version as written."""
    cq = quantities_of(claim)
    plain = sorted(numbers(strip_quantities(claim, cq)) - numbers(text))
    return plain + [q.raw for q in match_quantities(cq, quantities_of(text)).missing]


def _excerpts(quote: str) -> list[str]:
    """A quote with omissions (… or ...) is checked part by part."""
    parts = [p.strip() for p in re.split(r"\s*(?:…|\.\.\.|\[\.\.\.\])\s*", quote or "")]
    return [p for p in parts if len(p) >= MIN_EXCERPT_CHARS or (p and len(parts) == 1)]


def _sentences(text: str) -> list[str]:
    return [s for s in re.split(r"(?<=[.!?])\s+|\n+", text) if s.strip()]


def topic_words(text: str) -> set[str]:
    """The content words of a text without its quantities' unit words (KAN-164): "30 seconds" and "0.5 minutes" are
    compared by value in missing_figures, so the unit word must not count against the match. A text that is nothing but
    quantities keeps its words."""
    return content_words(strip_quantities(text)) or content_words(text)


def best_window(claim: str, text: str, *, max_chars: int = 700) -> tuple[str, float, bool]:
    """The passage (one to three consecutive sentences) of `text` that carries most of the claim's words, its share of
    those words, and whether it states every number and version of the claim."""
    want = topic_words(claim)
    if not want:
        return "", 0.0, False
    sents = _sentences(text)
    words = [topic_words(s) for s in sents]
    best: tuple[str, float, bool] = ("", 0.0, False)
    best_key: tuple[bool, float, bool] = (False, 0.0, False)
    for i in range(len(sents)):
        if not words[i] & want:
            continue
        got: set[str] = set()
        for j in range(i, min(i + 3, len(sents))):
            got |= words[j]
            passage = " ".join(s.strip() for s in sents[i : j + 1])
            if j > i and len(passage) > max_chars:
                break
            share = len(want & got) / len(want)
            has_nums = not missing_figures(claim, passage)
            key = (has_nums and share >= MATCH_SUPPORTED, share, has_nums)
            if key > best_key:
                best_key, best = key, (passage[:max_chars], share, has_nums)
    return best


def _densest(claim: str, passage: str) -> str:
    """The sentence of a passage that carries most of the claim's words (where a negation would change its meaning)."""
    want = content_words(claim)
    return max(_sentences(passage) or [passage], key=lambda s: len(want & content_words(s)))


SUPPORTED, CONTRADICTED, PARTIAL, UNSUPPORTED, NOT_RETRIEVED, NO_SOURCE = "supported", "contradicted", "partial", "unsupported", "not_retrieved", "no_source"
CONFLICTING = "conflicting_sources"  # KAN-175: two retrieved sources disagree about the claim
SUPPORT_STATUSES = (SUPPORTED, CONTRADICTED, CONFLICTING, PARTIAL, UNSUPPORTED, NOT_RETRIEVED, NO_SOURCE)
QUOTE_OVERLAP = 0.25  # a found quote must share this much of the claim's words to back it (else it is about something else)
MATCH_SUPPORTED = 0.75  # a passage found by the claim's own words (all of them for a claim of four words or fewer)
MATCH_PARTIAL = 0.5
SHORT_CLAIM_WORDS = 4


@dataclass
class Support:
    status: str
    excerpt: str = ""
    score: float = 0.0
    method: str = ""  # quote | match
    missing_numbers: list[str] = field(default_factory=list)
    conflict: PolarityConflict | None = None  # why it is contradicted (KAN-161)
    quantity: tuple[str, str] | None = None  # (claim figure, evidence figure) of the same thing that differ (KAN-164)


def quantity_conflicts(claim: str, passage: str) -> tuple[list[tuple[Quantity, Quantity]], list[tuple[Quantity, Quantity]]]:
    """The claim's figures the passage states of the same thing with another value (KAN-164), split in two: those the
    passage contradicts, and those it restates in another arrangement or form (it states the claim's figure too, and the
    claim states its other value, or it writes "on day 60" for "60 days"), which only a person can settle (KAN-175
    follow-up, D11: a rewording with the same numbers is no contradiction)."""
    cq, pq = quantities_of(claim), quantities_of(passage)
    read: list[tuple[Quantity, Quantity]] = []
    unread: list[tuple[Quantity, Quantity]] = []
    for c, e in match_quantities(cq, pq).conflicts:
        (unread if restated((c, e), cq, passage, pq) else read).append((c, e))
    return read, unread


def quantity_conflict(claim: str, passage: str) -> tuple[str, str] | None:
    """A figure the passage states of the same thing as the claim with another value (KAN-164): "16 GB of memory" for
    "8 GB of memory", "the server timeout is 60 seconds" for "the server timeout is 30 seconds". A figure of something
    else (8 GB of storage, the client timeout) neither supports nor contradicts it, and neither does one whose number the
    passage also writes in another form (see quantity_conflicts)."""
    read, _ = quantity_conflicts(claim, passage)
    return (read[0][0].raw, read[0][1].raw) if read else None


def _with_neighbours(text: str, passage: str) -> str:
    """The passage with the sentence before and after it in `text` (the passage itself when it cannot be placed)."""
    sents = [s.strip() for s in _sentences(text)]
    first = _sentences(passage)
    if not first:
        return passage
    count = len(first)
    for i, s in enumerate(sents):
        if s == first[0].strip() and " ".join(sents[i : i + count]).startswith(passage[: max(1, len(passage) - 1)].strip()[:200]):
            return " ".join(sents[max(0, i - 1) : i + count + 1])
    return passage


def _figures_anchored(claim: str, passage: str) -> bool:
    """Whether the claim states figures and the passage states each of them of the same thing (KAN-164)."""
    cq = quantities_of(claim)
    if not cq:
        return False
    m = match_quantities(cq, quantities_of(passage))
    if not m.ok or not m.anchored:
        return False
    # several distinct figures all stated, one of them of the same named thing: the same statement in other words
    distinct = len({(q.family, q.base) for q in cq}) == len(cq)
    return len(m.anchored) == len(cq) or (len(cq) >= 2 and distinct)


def check_support(claim: str, quote: str, text: str) -> Support:
    """Whether `text` (a source's retrieved text) supports `claim`, first by the researcher's quote, then by the claim's
    own words. Deterministic and conservative: a number or version the claim states must appear in the passage."""
    doc = normalize(text)
    parts = _excerpts(quote)
    if parts and all(normalize(p) in doc for p in parts):
        joined = " … ".join(parts)
        conflict = polarity_contradiction(claim, joined)
        if conflict:  # the researcher's own quote says the opposite
            overlap = len(content_words(claim) & content_words(joined)) / max(1, len(content_words(claim)))
            return Support(CONTRADICTED, joined[:1500], round(overlap, 3), "quote", conflict=conflict)
        overlap = len(content_words(claim) & content_words(joined)) / max(1, len(content_words(claim)))
        missing = missing_figures(claim, joined)
        if not missing and overlap >= QUOTE_OVERLAP and not polarity_conflict(claim, joined):
            return Support(SUPPORTED, joined[:1500], round(overlap, 3), "quote")
        # The quote is real but does not carry the claim: look for a passage that does before calling it partial.
        found = check_support(claim, "", text)
        if found.status == SUPPORTED:
            return found
        return Support(PARTIAL, joined[:1500], round(overlap, 3), "quote", missing)
    passage, share, has_nums = best_window(claim, text)
    if passage and share >= MATCH_PARTIAL:
        conflict = polarity_contradiction(claim, passage)
        if conflict:
            return Support(CONTRADICTED, passage, round(share, 3), "match", missing_figures(claim, passage), conflict=conflict)
        # the figures are read with the sentences around the passage: "was 30 seconds before the update. It is now 60."
        read, unread = quantity_conflicts(claim, _with_neighbours(text, passage))
        if read:
            qc = (read[0][0].raw, read[0][1].raw)
            return Support(CONTRADICTED, passage, round(share, 3), "match", missing_figures(claim, passage), quantity=qc)
        if unread:  # another value of the figure, and its number in a form not read: a person checks, it is not support
            return Support(PARTIAL, passage, round(share, 3), "match", [c.raw for c, _ in unread])
    need = 1.0 if len(topic_words(claim)) <= SHORT_CLAIM_WORDS else MATCH_SUPPORTED
    if passage and share >= need and has_nums and not polarity_conflict(claim, _densest(claim, passage)):
        return Support(SUPPORTED, passage, round(share, 3), "match")
    if passage and share >= MATCH_PARTIAL and has_nums and _figures_anchored(claim, passage) and not polarity_conflict(claim, _densest(claim, passage)):
        # KAN-164: the claim in other words ("requires 8 GB of RAM" for "needs 8 GB of memory"), every figure stated of
        # the same thing; as quantities.ts and claims.ts read it
        return Support(SUPPORTED, passage, round(share, 3), "match")
    if passage and share >= MATCH_PARTIAL:
        return Support(PARTIAL, passage, round(share, 3), "match", missing_figures(claim, passage))
    return Support(UNSUPPORTED, "", round(share, 3), "match")


# --- source priority, versions and freshness ---------------------------------------------------------------------------

TIERS = ("official_docs", "release_notes", "original_research", "publication", "internal_knowledge", "site_article", "other")
TIER_RANK = {t: i + 1 for i, t in enumerate(TIERS)}
REGISTRY_HOSTS = ("registry.terraform.io", "pypi.org", "npmjs.com", "releases.hashicorp.com")
RESEARCH_HOSTS = (
    "arxiv.org",
    "doi.org",
    "dl.acm.org",
    "usenix.org",
    "ieeexplore.ieee.org",
    "openreview.net",
    "proceedings.mlr.press",
    "proceedings.neurips.cc",
    "aclanthology.org",
    "research.google",
    "nature.com",
)
PUBLICATION_HOSTS = ("lwn.net", "infoq.com", "thenewstack.io", "arstechnica.com", "queue.acm.org", "spectrum.ieee.org", "martinfowler.com")
_RELEASE_PATH = re.compile(r"/(release[-_]?notes?|releases?|changelog|change-log|whats-?new|what-s-new|news/releases?)(/|$|\.)", re.I)


def _host(url: str) -> str:
    try:
        return (urlsplit(url).hostname or "").lower().removeprefix("www.")
    except ValueError:
        return ""


def _under(host: str, hosts: tuple[str, ...] | set[str]) -> bool:
    return any(host == h or host.endswith("." + h) for h in hosts if h)


def source_tier(url: str, *, official_hosts: tuple[str, ...] | set[str], publication_hosts: tuple[str, ...] = (), via: str = "") -> str:
    """Where a source stands in the priority order. Official means a documentation host the deployment allows or a
    vendor site this run confirmed (official_site); the agent's own label never makes a page official."""
    if url.startswith("/"):
        return "site_article"
    if via == "internal":
        return "internal_knowledge"
    host = _host(url)
    if not host:
        return "other"
    path = urlsplit(url).path
    if via == "registry" or _under(host, REGISTRY_HOSTS):
        return "release_notes"
    official = _under(host, set(official_hosts))
    if official and _RELEASE_PATH.search(path):
        return "release_notes"
    if official:
        return "official_docs"
    if _under(host, RESEARCH_HOSTS):
        return "original_research"
    if _under(host, PUBLICATION_HOSTS + tuple(publication_hosts)):
        return "publication"
    return "other"


_VERSION_PATTERNS = (
    re.compile(r"^v(\d+)-(\d+)\."),  # v1-27.docs.kubernetes.io
    re.compile(r"/v?(\d+\.\d+(?:\.\d+)?)(?:/|$)"),  # docs.python.org/3.12/, registry .../6.69.1/docs
    re.compile(r"/v(\d+)(?:/|$)"),  # /v2/
)


def doc_version(url: str) -> str:
    """The version a page documents, read from its address (versioned documentation and registry pages); "" when the
    address names none (usually the latest)."""
    if url.startswith("/"):
        return ""
    parts = urlsplit(url)
    host = (parts.hostname or "").lower()
    m = _VERSION_PATTERNS[0].match(host)
    if m:
        return f"{m.group(1)}.{m.group(2)}"
    for pat in _VERSION_PATTERNS[1:]:
        m = pat.search(parts.path)
        if m:
            return m.group(1)
    return ""


def _major_minor(v: str) -> str:
    return ".".join(v.split(".")[:2])


_MAJOR = re.compile(r"\bv(\d+)\b(?!\.\d)|\bversion\s+(\d+)\b(?!\.\d)", re.I)


def major_versions(text: str) -> set[str]:
    """The bare major versions a text names ("v2", "version 3"; KAN-175): a dotted version is read by `numbers`."""
    return {m.group(1) or m.group(2) for m in _MAJOR.finditer(text or "")}


def version_mismatch(claim: str, version: str) -> str:
    """A claim that names a version other than the one its source documents, e.g. a claim about Python 3.12 cited to the
    3.9 documentation, or (KAN-175) about the v2 API cited to the v1 reference. Versions with a dot are compared by
    major.minor; a bare number only when written as a version ("v2", "version 2"), since a bare number is too often
    something else."""
    if not version:
        return ""
    majors = major_versions(claim)
    if majors and version.split(".", 1)[0] not in majors:
        return f"the claim names version {', '.join(sorted(majors)[:3])}; the source documents {version}"
    stated = {n for n in numbers(strip_quantities(claim)) if "." in n}  # "1.5 GiB" is a size, not a version (KAN-164)
    if not stated:
        return ""
    mm = _major_minor(version)
    if any(_major_minor(n) == mm or n.startswith(version) for n in stated):
        return ""
    return f"the claim names {', '.join(sorted(stated)[:3])}; the source documents {version}"


def months_old(published: str, now: datetime) -> float | None:
    try:
        d = datetime.fromisoformat(published.replace("Z", "+00:00")) if "T" in published else datetime.fromisoformat(published[:10])
    except ValueError:
        return None
    if d.tzinfo is None:
        d = d.replace(tzinfo=UTC)
    return (now - d).days / 30.44


STALE_MONTHS = 24
STALE_MONTHS_NEWS = 6


# --- KAN-172: source credibility --------------------------------------------------------------------------------------
#
# A score from 0 to 100 for each source a brief cites, from six factors that are each a number from 0 to 1, weighted
# (the weights add up to 100). Deterministic: the same sources, retrievals and claims always give the same scores, so a
# reviewer can recompute one by hand from the stored factors. The web app's quality check (claims.ts) refuses a claim in
# an AI draft whose only support comes from sources below the owner's minimum (researchRules.minCredibility).

CREDIBILITY_WEIGHTS: dict[str, float] = {"tier": 30, "domain": 10, "version": 10, "freshness": 10, "retrieval": 30, "corroboration": 10}
MIN_CREDIBILITY = 60
TIER_TRUST = {
    "official_docs": 1.0,
    "release_notes": 1.0,
    "original_research": 0.85,
    "publication": 0.65,
    "internal_knowledge": 0.6,
    "site_article": 0.5,
    "other": 0.1,
}
_PRODUCT_STOP = frozenset(
    "a an and are best can com does for from guide guides how into its new not of on or the this to tutorial use using vs what when "
    "which why with your explained explain complete introduction intro overview tips setup step steps".split()
)


def product_words(*texts: str) -> tuple[str, ...]:
    """The words of a topic's title and target keyword that may name its product (kubernetes, terraform, aws…), for the
    domain factor: a host whose name carries one is the product's own site or a site about it."""
    words: list[str] = []
    for t in texts:
        for w in re.findall(r"[a-z0-9]+", (t or "").lower()):
            if len(w) >= 3 and not w.isdigit() and w not in _PRODUCT_STOP and w not in words:
                words.append(w)
    return tuple(words[:12])


def credibility_weights(value: Any) -> dict[str, float]:
    """The owner's weights (researchRules.credibilityWeights) when every factor has a weight from 0 to 100 and they add up
    to 100; else the defaults. Never a partial mix: a score out of something other than 100 would not compare."""
    if not isinstance(value, dict):
        return dict(CREDIBILITY_WEIGHTS)
    out: dict[str, float] = {}
    for k in CREDIBILITY_WEIGHTS:
        v = value.get(k)
        if isinstance(v, bool) or not isinstance(v, int | float) or not 0 <= v <= 100:
            return dict(CREDIBILITY_WEIGHTS)
        out[k] = float(v)
    return out if abs(sum(out.values()) - 100) < 0.01 else dict(CREDIBILITY_WEIGHTS)


def min_credibility(value: Any) -> int:
    """The owner's minimum score (researchRules.minCredibility) when it is a whole number from 0 to 100, else 60."""
    return value if isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= 100 else MIN_CREDIBILITY


def _names_product(host: str, words: tuple[str, ...]) -> bool:
    labels = [x for x in re.split(r"[.-]", host) if x]
    return any(w == lab or (len(w) >= 4 and w in lab) for w in words for lab in labels)


def credibility(
    meta: dict[str, Any],
    *,
    product: tuple[str, ...] = (),
    mismatched: bool = False,
    agreeing_hosts: int = 0,
    contradicting_hosts: int = 0,
    weights: dict[str, float] | None = None,
) -> dict[str, Any]:
    """One source's score and the points each factor gave it.

    tier: the priority tier's trust (official documentation 1, a general web page 0.1). domain: 1 for official
    documentation or release notes, or a host that names the topic's product; 0.5 for this site's own article or when the
    topic names no product; else 0. version: 0 when a claim cites the page for a version it does not document. freshness:
    0 when stale, 1 when its date is known and recent, 0.5 when unknown. retrieval: 1 when this run read its text.
    corroboration: other hosts that support the same claims, less those that contradict them, two or more for full
    marks."""
    w = weights or CREDIBILITY_WEIGHTS
    url = str(meta.get("url") or "")
    tier = str(meta.get("tier") or "other")
    if tier in ("official_docs", "release_notes"):
        domain = 1.0
    elif tier == "site_article" or not product:
        domain = 0.5
    else:
        domain = 1.0 if _names_product(_host(url), product) else 0.0
    if meta.get("stale"):
        fresh = 0.0
    else:
        fresh = 1.0 if meta.get("ageMonths") is not None else 0.5
    factors = {
        "tier": TIER_TRUST.get(tier, TIER_TRUST["other"]),
        "domain": domain,
        "version": 0.0 if mismatched else 1.0,
        "freshness": fresh,
        "retrieval": 1.0 if meta.get("retrieved") else 0.0,
        "corroboration": min(1.0, max(0.0, (agreeing_hosts - contradicting_hosts) / 2)),
    }
    points = {k: round(w[k] * f, 1) for k, f in factors.items()}
    score = math.floor(sum(w[k] * f for k, f in factors.items()) + 0.5)
    return {"score": max(0, min(100, score)), "factors": points}


def credibility_summary(scores: list[int], minimum: int) -> dict[str, Any]:
    """The distribution of a brief's source scores, for the run summary and the brief's details."""
    if not scores:
        return {"sources": 0, "minimum": minimum, "belowMinimum": 0}
    s = sorted(scores)
    return {
        "sources": len(s),
        "minimum": minimum,
        "min": s[0],
        "median": round(statistics.median(s), 1),
        "max": s[-1],
        "belowMinimum": sum(1 for x in s if x < minimum),
        "buckets": {
            "80-100": sum(1 for x in s if x >= 80),
            "60-79": sum(1 for x in s if 60 <= x < 80),
            "40-59": sum(1 for x in s if 40 <= x < 60),
            "0-39": sum(1 for x in s if x < 40),
        },
    }


# --- conflicting sources (KAN-175, D-380) ------------------------------------------------------------------------------
# Whether two sources disagree is decided here, not by the researcher model: for each claim, the excerpts the run
# retrieved from different sources are compared pairwise for the opposite meaning (KAN-161's polarity rules), another
# value of the same quantity (KAN-164's quantities) and another version. The model's own "conflicts" are kept in the
# brief, marked model_reported, and never count as a resolution.

MAX_CONFLICT_EXCERPTS = 5  # excerpts compared per claim (at most 10 pairs)
CONFLICT_OVERLAP = 0.5  # share of the claim's topic words a passage must carry to be about the claim


@dataclass
class ConflictSide:
    id: str  # the evidence record (e1, e2, …)
    url: str
    excerpt: str  # the sentence of the record's excerpt that is about the claim
    version: str = ""


@dataclass
class SourceConflict:
    kind: str  # negation | direction | state | bound | order | truth | quantity | version
    a: ConflictSide
    b: ConflictSide
    detail: str  # what differs, in words ("30 seconds" vs "60 seconds")

    def reason(self) -> str:
        return f"The sources disagree ({self.detail}): {self.a.url} says “{self.a.excerpt[:200]}”; {self.b.url} says “{self.b.excerpt[:200]}”."

    def as_json(self) -> dict[str, Any]:
        side = lambda s: {"evidenceId": s.id, "url": s.url, "excerpt": s.excerpt[:600], "version": s.version}  # noqa: E731
        return {"kind": self.kind, "detail": self.detail[:300], "sides": [side(self.a), side(self.b)], "reason": self.reason()[:1000]}


def _about(claim: str, text: str) -> str:
    """The sentence of an excerpt that is about the claim (most of its topic words), or "" when none is."""
    want = topic_words(claim)
    if not want:
        return ""
    best, share = "", 0.0
    for s in _sentences(text):
        got = len(want & topic_words(s)) / len(want)
        if got > share:
            best, share = s.strip(), got
    return best if share >= CONFLICT_OVERLAP else ""


def _quantity_difference(a: str, b: str) -> str:
    """Another value of the same quantity in two passages ("30 seconds" against "60 seconds"), when neither states the
    other's value; "" when they agree or state no comparable quantity. GB against GiB is left alone (ambiguous). Goes
    through `match_quantities`, so what makes two figures one quantity for a claim (KAN-164) makes them one here too."""
    qa, qb = quantities_of(a), quantities_of(b)
    for x, y in match_quantities(qa, qb).conflicts:
        if restated((x, y), qa, b, qb):
            continue  # the same figures in another arrangement or form ("day 60", "a 90-day certificate"): a rewording
        same = [z for z in qb if compare_quantities(x, z) != "incomparable"]
        if any(compare_quantities(z, w) == "equal" for z in same for w in qa):
            continue  # b states a's other value too: a list, not a disagreement
        return f"{x.raw} against {y.raw}"
    return ""


def _dotted(text: str) -> set[str]:
    return {n for n in numbers(strip_quantities(text)) if "." in n}


def _version_difference(a: str, b: str) -> str:
    """Two passages about the same thing naming other versions ("added in 3.11" against "added in 3.12")."""
    da, db = _dotted(a), _dotted(b)
    if da and db and not (da & db) and not ({_major_minor(x) for x in da} & {_major_minor(x) for x in db}):
        return f"{', '.join(sorted(da)[:2])} against {', '.join(sorted(db)[:2])}"
    return ""


SAME_STATEMENT = 0.6  # topic words two passages share (of the smaller set) to be one statement with other numbers


def _number_difference(a: str, b: str) -> str:
    """One statement with other plain numbers ("at most 100 items" against "at most 500 items"): the two passages carry
    the same words, and the numbers neither shares (two digits or more, as `numbers` reads them) differ."""
    wa, wb = topic_words(a), topic_words(b)
    if not wa or not wb or len(wa & wb) / min(len(wa), len(wb)) < SAME_STATEMENT:
        return ""
    na = {n for n in numbers(strip_quantities(a)) if "." not in n}
    nb = {n for n in numbers(strip_quantities(b)) if "." not in n}
    if na and nb and not (na & nb):
        return f"{', '.join(sorted(na)[:2])} against {', '.join(sorted(nb)[:2])}"
    return ""


def source_conflict(claim: str, a: ConflictSide, b: ConflictSide, *, status_a: str = "", status_b: str = "") -> SourceConflict | None:
    """Whether two excerpts about one claim, from two sources, state it differently. Two paraphrases of the same thing
    are no conflict; the sources documenting different major versions makes a disagreement a version conflict."""
    pa, pb = _about(claim, a.excerpt), _about(claim, b.excerpt)
    if not pa or not pb:
        return None
    sa, sb = ConflictSide(a.id, a.url, pa, a.version), ConflictSide(b.id, b.url, pb, b.version)
    kind, detail = "", ""
    pol = polarity_contradiction(pa, pb) or polarity_contradiction(pb, pa)
    if pol:
        kind, detail = pol.kind, f"“{pol.claim_word or pol.kind}” against “{pol.evidence_word or pol.kind}”"
    elif q := _quantity_difference(pa, pb):
        kind, detail = "quantity", q
    elif v := _version_difference(pa, pb):
        kind, detail = "version", v
    elif n := _number_difference(pa, pb):
        kind, detail = "quantity", n
    elif {status_a, status_b} == {SUPPORTED, CONTRADICTED}:
        kind, detail = "negation", "one source states it, the other states the opposite"
    if not kind:
        return None
    ma, mb = a.version.split(".", 1)[0], b.version.split(".", 1)[0]
    if ma and mb and ma != mb:
        kind, detail = "version", f"{detail}; the pages document versions {a.version} and {b.version}"
    return SourceConflict(kind, sa, sb, detail)


def source_conflicts(claim: str, records: list[dict[str, Any]]) -> list[SourceConflict]:
    """The pairs of a claim's evidence records (from different sources, with an excerpt) that disagree. Bounded: the
    first MAX_CONFLICT_EXCERPTS distinct excerpts, so at most 10 comparisons per claim."""
    picked: list[dict[str, Any]] = []
    seen: set[str] = set()
    for r in records:
        text = str(r.get("excerpt") or "")
        key = normalize(text)
        if not text or key in seen or r.get("duplicateOf"):
            continue
        seen.add(key)
        picked.append(r)
        if len(picked) >= MAX_CONFLICT_EXCERPTS:
            break
    out: list[SourceConflict] = []
    for i, x in enumerate(picked):
        for y in picked[i + 1 :]:
            if url_key(str(x["url"])) == url_key(str(y["url"])):
                continue
            got = source_conflict(
                claim,
                ConflictSide(str(x["id"]), str(x["url"]), str(x["excerpt"]), str(x.get("version") or "")),
                ConflictSide(str(y["id"]), str(y["url"]), str(y["excerpt"]), str(y.get("version") or "")),
                status_a=str(x.get("status") or ""),
                status_b=str(y.get("status") or ""),
            )
            if got:
                out.append(got)
    return out


# --- the assessment ---------------------------------------------------------------------------------------------------


@dataclass
class ClaimInput:
    index: int  # the fact's position in the researcher's output (1-based)
    claim: str
    sources: list[tuple[str, str]]  # (url, quote) in the researcher's order; the quote may be ""


def assess(
    claims: list[ClaimInput],
    retrievals: Retrievals | None,
    *,
    official_hosts: tuple[str, ...] | set[str],
    publication_hosts: tuple[str, ...] = (),
    published: dict[str, str] | None = None,
    time_sensitive: bool = False,
    stale_months: int | None = None,
    now: datetime | None = None,
    product: tuple[str, ...] = (),
    weights: dict[str, float] | None = None,
    minimum: int | None = None,
) -> dict[str, Any]:
    """Each claim's support from each source it cites, the sources' tier, version, retrieval time and credibility
    (KAN-172), and the brief's evidence summary. JSON-ready (kept in the flow state between the research and store steps)."""
    now = now or datetime.now(UTC)
    published = published or {}
    limit = stale_months or (STALE_MONTHS_NEWS if time_sensitive else STALE_MONTHS)
    docs = retrievals.docs if retrievals else {}
    sources: dict[str, dict[str, Any]] = {}

    def source(url: str) -> dict[str, Any]:
        key = url_key(url)
        if key not in sources:
            r = docs.get(key)
            version = doc_version(url)
            pub = published.get(key, "")
            age = months_old(pub, now) if pub else None
            sources[key] = {
                "url": url,
                "tier": source_tier(url, official_hosts=official_hosts, publication_hosts=publication_hosts, via=r.via if r else ""),
                "version": version,
                "retrieved": r is not None,
                "retrievedAt": r.retrieved_at if r else None,
                "via": r.via if r else None,
                "stale": bool(age is not None and age > limit),
                "ageMonths": round(age, 1) if age is not None else None,
            }
        return sources[key]

    out_claims: list[dict[str, Any]] = []
    records: list[dict[str, Any]] = []
    seen_excerpts: dict[str, int] = {}
    conflicts: list[dict[str, Any]] = []
    duplicates = 0
    for c in claims:
        per: list[dict[str, Any]] = []
        for url, quote in c.sources:
            if not url_key(url):
                continue
            meta = source(url)
            r = docs.get(url_key(url))
            sup = check_support(c.claim, quote, r.text) if r else Support(NOT_RETRIEVED)
            mismatch = version_mismatch(c.claim, meta["version"]) if sup.status == SUPPORTED else ""
            rec = {
                "id": f"e{len(records) + 1}",
                "claimIndex": c.index,
                "url": url,
                "status": sup.status,
                "excerpt": sup.excerpt,
                "score": sup.score,
                "method": sup.method,
                "retrievedAt": meta["retrievedAt"],
                "version": meta["version"],
                **({"missingNumbers": sup.missing_numbers} if sup.missing_numbers else {}),
                **({"conflict": {"kind": sup.conflict.kind, "claimWord": sup.conflict.claim_word, "evidenceWord": sup.conflict.evidence_word, "reason": sup.conflict.reason()}} if sup.conflict else {}),
                **({"quantityConflict": {"claim": sup.quantity[0], "evidence": sup.quantity[1]}} if sup.quantity else {}),
                **({"versionMismatch": mismatch} if mismatch else {}),
            }
            if sup.excerpt:
                k = normalize(sup.excerpt)
                if k in seen_excerpts:
                    duplicates += 1
                    rec["duplicateOf"] = f"e{seen_excerpts[k]}"
                else:
                    seen_excerpts[k] = len(records) + 1
            records.append(rec)
            per.append(rec)
        supported = [r for r in per if r["status"] == SUPPORTED and not r.get("versionMismatch")]
        disagree = source_conflicts(c.claim, per)  # KAN-175
        if not per:
            status = NO_SOURCE
        elif disagree:
            # Two sources the run read state it differently: neither verifies it, a person decides which is right.
            status, supported = CONFLICTING, []
            conflicts += [{"claimIndex": c.index, **d.as_json()} for d in disagree]
        elif any(r["status"] == CONTRADICTED for r in per):
            # KAN-161: a source that states the opposite outweighs one that agrees: a person decides, never the run.
            status, supported = CONTRADICTED, []
        elif supported:
            status = SUPPORTED
        else:
            order = (PARTIAL, UNSUPPORTED, NOT_RETRIEVED)
            got = {r["status"] for r in per} | ({PARTIAL} if any(r.get("versionMismatch") for r in per) else set())
            status = next(s for s in order if s in got)
        supported.sort(key=lambda r: TIER_RANK[sources[url_key(r["url"])]["tier"]])
        out_claims.append({"index": c.index, "support": status, "supportingUrls": [r["url"] for r in supported], "evidenceIds": [r["id"] for r in per]})
    # KAN-172: each source's credibility, from its own facts and from the other hosts that agree or disagree with it.
    supporters: dict[int, set[str]] = {}
    contradictors: dict[int, set[str]] = {}
    # KAN-175: a claim the sources disagree on corroborates no source (a host that contradicts it still counts against).
    disputed = {c["index"] for c in out_claims if c["support"] == CONFLICTING}
    for e in records:
        if e["status"] == SUPPORTED and not e.get("versionMismatch") and e["claimIndex"] not in disputed:
            supporters.setdefault(e["claimIndex"], set()).add(_host(e["url"]) or e["url"])
        elif e["status"] == CONTRADICTED:
            contradictors.setdefault(e["claimIndex"], set()).add(_host(e["url"]) or e["url"])
    w = credibility_weights(weights)
    least = min_credibility(minimum)
    for key, meta in sources.items():
        own = [e for e in records if url_key(e["url"]) == key]
        host = _host(meta["url"]) or meta["url"]
        backed = {e["claimIndex"] for e in own if e["status"] == SUPPORTED and not e.get("versionMismatch")}
        agree = set().union(*(supporters.get(i, set()) for i in backed - disputed)) - {host} if backed - disputed else set()
        contra = set().union(*(contradictors.get(i, set()) for i in backed)) - {host} if backed else set()
        cred = credibility(
            meta,
            product=product,
            mismatched=any(e.get("versionMismatch") for e in own),
            agreeing_hosts=len(agree),
            contradicting_hosts=len(contra),
            weights=w,
        )
        meta["credibility"] = {**cred, "corroboratingHosts": sorted(agree)[:5], **({"contradictingHosts": sorted(contra)[:5]} if contra else {})}
    by_status = {s: sum(1 for c in out_claims if c["support"] == s) for s in SUPPORT_STATUSES}
    with_excerpt = sum(1 for r in records if r["excerpt"])
    summary = {
        "claims": len(out_claims),
        **by_status,
        "evidenceRecords": len(records),
        "duplicateEvidence": duplicates,
        "duplicateEvidenceRate": round(duplicates / with_excerpt, 3) if with_excerpt else 0.0,
        "retrievedSources": len(docs),
        "staleSources": sum(1 for s in sources.values() if s["stale"]),
        "versionMismatches": sum(1 for r in records if r.get("versionMismatch")),
        "sourceConflicts": len(conflicts),
        "staleAfterMonths": limit,
        "credibility": credibility_summary([int(m["credibility"]["score"]) for m in sources.values()], least),
    }
    return {"claims": out_claims, "records": records, "sources": list(sources.values()), "conflicts": conflicts, "summary": summary, "assessedAt": now.isoformat()}


def mixed_versions(sources: list[dict[str, Any]]) -> list[str]:
    """Hosts whose cited pages document different versions (the 1.27 and the 1.30 Kubernetes docs in one brief)."""
    by_host: dict[str, set[str]] = {}
    for s in sources:
        v = str(s.get("version") or "")
        url = str(s.get("url") or "")
        if v and not url.startswith("/"):
            host = _host(url)
            if host.startswith("v") and "-" in host.split(".", 1)[0]:  # v1-27.docs.kubernetes.io → docs.kubernetes.io
                host = host.split(".", 1)[1]
            by_host.setdefault(host, set()).add(_major_minor(v))
    return [f"{h}: {', '.join(sorted(vs))}" for h, vs in sorted(by_host.items()) if len(vs) > 1]
