"""Word shingles and the writer's copy check (KAN-171, D-389).

tests/fixtures/shingles.json is read by this test and by moks-cms tests/originality.test.ts: a change to
app/flows/shingles.py or src/lib/editorial/quality/shingles.ts fails whichever side was not changed.
"""

import json
import math
import pathlib

from app.flows.shingles import (
    SHINGLE_SIZE,
    containment,
    copied_paragraphs,
    copies_of,
    jaccard,
    prose_paragraphs,
    shingle_set,
    source_overlap,
    source_texts,
)
from app.flows.writing import issue_flags, writing_issues

FIXTURE = json.loads((pathlib.Path(__file__).parent / "fixtures" / "shingles.json").read_text())


def _set(text: str) -> set[str]:
    return shingle_set(prose_paragraphs(text))


def test_the_shared_fixture_reads_the_same_prose() -> None:
    assert FIXTURE["shingleSize"] == SHINGLE_SIZE
    for case in FIXTURE["prose"]:
        assert prose_paragraphs(case["text"]) == case["paragraphs"], case["name"]


def test_the_shared_fixture_measures_the_same_overlap() -> None:
    for case in FIXTURE["measures"]:
        a, b = _set(case["a"]), _set(case["b"])
        assert (len(a), len(b)) == (case["shinglesA"], case["shinglesB"]), case["name"]
        assert math.isclose(jaccard(a, b), case["jaccard"], abs_tol=1e-12), case["name"]
        assert math.isclose(containment(a, b), case["containment"], abs_tol=1e-12), case["name"]


def test_the_shared_fixture_finds_the_same_copies() -> None:
    for case in FIXTURE["copies"]:
        paras = prose_paragraphs(case["article"])
        sources = [_set(s) for s in case["sources"]]
        got = [
            {"paragraph": c.paragraph, "source": c.source, "share": c.share, "words": c.words}
            for c in copied_paragraphs(paras, sources, min_words=20, share=0.6)
        ]
        assert len(got) == len(case["copied"]), case["name"]
        for g, e in zip(got, case["copied"], strict=True):
            assert (g["paragraph"], g["source"], g["words"]) == (e["paragraph"], e["source"], e["words"]), case["name"]
            assert math.isclose(g["share"], e["share"], abs_tol=1e-12), case["name"]
        overlap = [s for _, s in source_overlap(shingle_set(paras), sources)]
        assert all(math.isclose(a, b, abs_tol=1e-12) for a, b in zip(overlap, case["overlap"], strict=True)), case["name"]


def test_sets_are_bounded() -> None:
    words = [f"w{i}" for i in range(50_000)]
    assert len(shingle_set([words], limit=1000)) == 1000


def test_source_texts_reads_excerpts_and_claim_evidence() -> None:
    research = {
        "evidence": [
            {"url": "https://karpenter.sh/docs", "excerpt": "Karpenter observes pods."},
            {"url": "https://karpenter.sh/docs", "excerpt": "It launches nodes."},
            {"url": "https://other.example/a", "excerpt": ""},
        ],
        "claims": [{"id": "c1", "evidence": "Nodes are consolidated.", "sourceIds": ["s1"]}],
    }
    assert source_texts(research) == ["Karpenter observes pods.\n\nIt launches nodes.", "Nodes are consolidated."]
    assert source_texts(None) == []
    assert source_texts({"details": {"evidence": [{"sourceId": "s2", "excerpt": "From details."}]}}) == ["From details."]


def test_the_writer_is_sent_back_for_a_copied_paragraph() -> None:
    case = FIXTURE["copies"][0]
    issues = writing_issues(case["article"], sources=case["sources"])
    copied = [i for i in issues if i.code == "copied"]
    assert len(copied) == 1 and copied[0].retry and copied[0].group == "originality"
    assert "put it in your own words" in copied[0].message
    flag = issue_flags(copied)[0]
    assert flag["check"] == "writing:copied" and flag["kind"] == "editor_note" and flag["severity"] == "warning"


def test_quotes_code_and_the_persons_own_text_are_not_copying() -> None:
    for case in FIXTURE["copies"][1:4]:
        assert not [i for i in writing_issues(case["article"], sources=case["sources"]) if i.code == "copied"], case["name"]
    case = FIXTURE["copies"][0]
    assert copies_of(case["article"], case["sources"], exempt=case["article"]) == []
    assert not [i for i in writing_issues(case["article"]) if i.code == "copied"]
