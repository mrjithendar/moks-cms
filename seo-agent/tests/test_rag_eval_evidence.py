"""The `evidence` phrases of app/data/rag_eval.yaml (Phase 07): moks-rag's evaluation copies this file and reports
citation_support@k, the share of questions whose first k documents hold a chunk with every phrase. A phrase that is not
in the article it is labelled against would count as unsupported however good retrieval is, so each one is checked here
against the frozen articles (tests/fixtures/rag_corpus), compared the way moks-rag compares them (NFKC, lower case,
plain quotes, one space)."""

from __future__ import annotations

import unicodedata
from pathlib import Path

import yaml

from app.rag_eval import BLOG_DIR, EVAL_PATH

QUOTES = str.maketrans({"‘": "'", "’": "'", "“": '"', "”": '"', "–": "-", "—": "-"})


def _normalize(text: str) -> str:
    # The same as moks-rag app/src/rag_api/eval.py normalize().
    return " ".join(unicodedata.normalize("NFKC", text).translate(QUOTES).lower().split())


def _questions() -> list[dict]:
    return list(yaml.safe_load(Path(EVAL_PATH).read_text())["questions"])


def _article(slug: str) -> str | None:
    found = sorted(Path(BLOG_DIR).glob(f"{slug}.md*"))
    return found[0].read_text() if found else None


def test_every_evidence_phrase_is_in_an_article_the_question_names() -> None:
    missing = []
    for q in _questions():
        texts = [_normalize(t) for t in (_article(s) for s in q.get("slugs") or []) if t]
        for phrase in q.get("evidence") or []:
            if not any(_normalize(phrase) in t for t in texts):
                missing.append((q["id"], phrase))
    assert missing == []


def test_evidence_is_short_and_only_on_answerable_questions() -> None:
    with_evidence = [q for q in _questions() if q.get("evidence")]
    # Enough questions for citation support to mean something, across the topics the set covers.
    assert len(with_evidence) >= 25
    for q in with_evidence:
        assert q["type"] != "no-answer", q["id"]
        assert isinstance(q["evidence"], list), q["id"]
        for phrase in q["evidence"]:
            # Short, plain phrases: a long one is likely to cross a chunk boundary, and markdown markers differ
            # between the stored text and how a phrase is usually written.
            assert 3 <= len(phrase) <= 100, (q["id"], phrase)
            assert not any(c in phrase for c in "`*|"), (q["id"], phrase)


def test_the_evidence_phrases_cover_kubernetes_aws_terraform_python_and_ai_articles() -> None:
    slugs = {s for q in _questions() if q.get("evidence") for s in q["slugs"]}
    assert any("kubernetes" in s or "istio" in s or "cloudnativepg" in s for s in slugs)
    assert any("eks" in s for s in slugs)
    assert any("terraform" in s for s in slugs)
    assert any("python" in s or "fastmcp" in s for s in slugs)
    assert any("ai-gateway" in s or "roboshop-ai" in s for s in slugs)


def test_a_wrong_phrase_is_reported() -> None:
    text = _normalize("Each role has a connection limit (50 by default).")
    assert _normalize("Each role has a connection limit (50 by default)") in text
    assert _normalize("Each role has a connection limit (100 by default)") not in text
    assert _normalize("“Curly” quotes – and   spacing") == _normalize('"curly" quotes - and spacing')
