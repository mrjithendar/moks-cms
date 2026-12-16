"""Word shingles (KAN-171, D-389): exact, MinHash-free n-gram overlap between an article and its research sources.

The writer's copy check (writing.writing_issues, `sources`): a paragraph whose word shingles are mostly found in one
retrieved source goes back to the writer to be put in its own words. The web app's quality run makes the same
comparison (moks-cms src/lib/editorial/quality/shingles.ts) and blocks approval of an article that copies a source.

tests/fixtures/shingles.json is read by this module's tests and by moks-cms tests/originality.test.ts: a change to one
side that the other does not make fails a test.

Prose only: fenced and inline code, <pre> blocks, block quotes (Markdown `>` and <blockquote>), quoted spans in double
quotation marks, headings, table rows, link targets, images and HTML/MDX tags are left out, so a quotation or a code
sample may match its source word for word. Words are NFKD-normalised, accents dropped, lower case, split on anything
that is not a letter or digit. A shingle is SHINGLE_SIZE consecutive words of one paragraph; a set holds at most
MAX_SHINGLES, so the work per article is bounded.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass
from typing import Any

SHINGLE_SIZE = 5
MAX_SHINGLES = 20_000
COPY_MIN_WORDS = 20  # a paragraph shorter than this is never judged a copy
COPY_SHARE = 0.6  # the share of a paragraph's shingles found in one source at which it is a copy

_FENCE_CLOSED = re.compile(r"^ {0,3}(```|~~~)[^\n]*\n[\s\S]*?^ {0,3}\1[^\n]*$", re.M)
_FENCE_OPEN = re.compile(r"^ {0,3}(```|~~~)[\s\S]*$", re.M)
_BLOCKQUOTE_HTML = re.compile(r"<blockquote\b[\s\S]*?</blockquote>", re.I)
_PRE_HTML = re.compile(r"<pre\b[\s\S]*?</pre>", re.I)
_SKIP_LINE = re.compile(r"^\s{0,3}(#{1,6}\s|>|\|)|^\s*(import|export)\s")
_LIST_MARK = re.compile(r"^\s*([-*+]|\d+[.)])\s+")
_INLINE_CODE = re.compile(r"`[^`\n]*`")
_IMAGE = re.compile(r"!\[[^\]]*\]\([^)]*\)")
_LINK = re.compile(r"\[([^\]]*)\]\([^)]*\)")
_TAG = re.compile(r"<[^>\n]+>")
_QUOTED = re.compile(r"“[^”\n]{1,600}”|\"[^\"\n]{1,600}\"")
_SPLIT = re.compile(r"[\W_]+")


def words_of(text: str) -> list[str]:
    """The words of a text: NFKD, accents dropped, lower case, split on what is not a letter or digit."""
    t = unicodedata.normalize("NFKD", text or "")
    t = "".join(c for c in t if not unicodedata.category(c).startswith("M")).lower()
    return [w for w in _SPLIT.split(t) if w]


def prose_texts(text: str) -> list[str]:
    """The prose paragraphs of a Markdown/MDX text as plain text."""
    t = re.sub(r"\r\n?", "\n", text or "")
    t = _FENCE_OPEN.sub("\n\n", _FENCE_CLOSED.sub("\n\n", t))
    t = _PRE_HTML.sub("\n\n", _BLOCKQUOTE_HTML.sub("\n\n", t))
    out: list[str] = []
    for block in re.split(r"\n[ \t]*\n", t):
        lines = [ln for ln in block.split("\n") if ln.strip() and not _SKIP_LINE.search(ln)]
        if not lines:
            continue
        joined = " ".join(_LIST_MARK.sub("", ln, count=1) for ln in lines)
        joined = _QUOTED.sub(" ", _TAG.sub(" ", _LINK.sub(r"\1", _IMAGE.sub(" ", _INLINE_CODE.sub(" ", joined)))))
        if words_of(joined):
            out.append(" ".join(joined.split()))
    return out


def prose_paragraphs(text: str) -> list[list[str]]:
    """The prose paragraphs of a Markdown/MDX text, each as its words."""
    return [words_of(p) for p in prose_texts(text)]


def shingle_set(paragraphs: list[list[str]], k: int = SHINGLE_SIZE, limit: int = MAX_SHINGLES) -> set[str]:
    """The k-word shingles of some paragraphs, at most `limit` of them (first come, first kept)."""
    out: set[str] = set()
    for words in paragraphs:
        for i in range(len(words) - k + 1):
            if len(out) >= limit:
                return out
            out.add(" ".join(words[i : i + k]))
    return out


def jaccard(a: set[str], b: set[str]) -> float:
    n = len(a & b)
    union = len(a) + len(b) - n
    return n / union if union else 0.0


def containment(a: set[str], b: set[str]) -> float:
    """The share of a found in b."""
    return len(a & b) / len(a) if a else 0.0


@dataclass(frozen=True)
class CopiedParagraph:
    paragraph: int
    source: int
    share: float
    words: int
    excerpt: str


def copied_paragraphs(
    paragraphs: list[list[str]], sources: list[set[str]], *, min_words: int = COPY_MIN_WORDS, share: float = COPY_SHARE
) -> list[CopiedParagraph]:
    """Paragraphs (of at least `min_words` words) whose shingles are, at `share` or more, found in one source; each
    reported once, with the source it copies most."""
    out: list[CopiedParagraph] = []
    for i, words in enumerate(paragraphs):
        if len(words) < min_words:
            continue
        mine = shingle_set([words])
        best: tuple[int, float] | None = None
        for j, s in enumerate(sources):
            c = containment(mine, s)
            if c >= share and (best is None or c > best[1]):
                best = (j, c)
        if best:
            out.append(CopiedParagraph(i, best[0], best[1], len(words), " ".join(words[:25])))
    return out


def source_overlap(article: set[str], sources: list[set[str]]) -> list[tuple[int, float]]:
    """The share of the article's shingles found in each source."""
    return [(i, containment(article, s)) for i, s in enumerate(sources)]


def source_texts(research: dict[str, Any] | None) -> list[str]:
    """The text retrieved from each research source (its excerpts, one text per source address), and the quoted
    evidence of the research claims: what an article must not copy outside a quotation."""
    r = research or {}
    details = r.get("details") if isinstance(r.get("details"), dict) else {}
    excerpts = r.get("evidence") if isinstance(r.get("evidence"), list) else (details or {}).get("evidence") or []
    by_source: dict[str, list[str]] = {}
    for e in excerpts if isinstance(excerpts, list) else []:
        if isinstance(e, dict) and str(e.get("excerpt") or "").strip():
            key = str(e.get("url") or e.get("sourceId") or e.get("id") or len(by_source))
            by_source.setdefault(key, []).append(str(e["excerpt"]))
    for c in r.get("claims") or []:
        if isinstance(c, dict) and str(c.get("evidence") or "").strip():
            ids = c.get("sourceIds") or c.get("citedSourceIds") or []
            key = str(ids[0]) if isinstance(ids, list) and ids else f"claim:{c.get('id') or len(by_source)}"
            by_source.setdefault(key, []).append(str(c["evidence"]))
    return ["\n\n".join(texts) for texts in by_source.values()]


def copies_of(body: str, sources: list[str], *, exempt: str = "") -> list[CopiedParagraph]:
    """The article's paragraphs that copy one of `sources`; a paragraph also in `exempt` (the person's own text) is the
    person's and never reported."""
    if not sources:
        return []
    sets = [shingle_set(prose_paragraphs(s)) for s in sources]
    sets = [s for s in sets if s]
    kept = shingle_set(prose_paragraphs(exempt)) if exempt else set()
    paras = prose_paragraphs(body)
    return [c for c in copied_paragraphs(paras, sets) if not (kept and containment(shingle_set([paras[c.paragraph]]), kept) >= COPY_SHARE)]
