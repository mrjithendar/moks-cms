"""A source that says the opposite of a claim contradicts it (KAN-161, D-376).

tests/fixtures/claim_polarity.json is read by this test and by moks-cms tests/quality-claims.test.ts, so the research
evidence check here and the web app's claim-to-evidence check agree on every case: a change to the polarity rules in
seo-agent/app/research_evidence.py or src/lib/editorial/quality/polarity.ts fails whichever side was not changed.
"""

from __future__ import annotations

import json
import pathlib
from typing import Any

import pytest

from app.flows.content_research import _support_note
from app.research_evidence import (
    CONTRADICTED,
    SUPPORT_STATUSES,
    ClaimInput,
    Retrievals,
    assess,
    check_support,
    polarity_contradiction,
)

CASES: list[dict[str, Any]] = json.loads((pathlib.Path(__file__).parent / "fixtures" / "claim_polarity.json").read_text())["cases"]
DOCS = "https://docs.example.com/db/memory"


def test_the_shared_polarity_cases_match_the_fixture() -> None:
    assert len(CASES) >= 40
    assert sum(1 for c in CASES if c["conflict"]) >= 30 and sum(1 for c in CASES if not c["conflict"]) >= 10
    for case in CASES:
        got = polarity_contradiction(case["claim"], case["evidence"])
        if case["conflict"] is None:
            assert got is None, (case["claim"], case["evidence"], got)
            continue
        assert got is not None, (case["claim"], case["evidence"])
        assert (got.kind, got.claim_word, got.evidence_word) == (case["conflict"], case["claimWord"], case["evidenceWord"]), case


@pytest.mark.parametrize(
    ("claim", "page", "claim_word", "evidence_word"),
    [
        # Regression test 1: direction reversed.
        ("The database reduces memory consumption by 30%.", "The database increases memory consumption by 30%.", "reduces", "increases"),
        # Regression test 2: negation.
        ("The API supports streaming responses.", "The API does not support streaming responses.", "", "not"),
        ("The feature is enabled by default.", "The feature is disabled by default.", "enabled", "disabled"),
        ("The service needs a minimum of three replicas.", "The service needs a maximum of three replicas.", "minimum", "maximum"),
    ],
)
def test_a_passage_that_says_the_opposite_contradicts_the_claim(claim: str, page: str, claim_word: str, evidence_word: str) -> None:
    for quote in ("", page):  # found by the claim's own words, and quoted by the researcher
        got = check_support(claim, quote, page)
        assert got.status == CONTRADICTED, (quote, got)
        assert got.conflict is not None and (got.conflict.claim_word, got.conflict.evidence_word) == (claim_word, evidence_word)
        assert f'"{evidence_word}"' in got.conflict.reason() and (not claim_word or f'"{claim_word}"' in got.conflict.reason())


@pytest.mark.parametrize(
    ("claim", "page"),
    [
        ("The database reduces memory consumption by 30%.", "The database reduces memory consumption by 30%."),
        ("The API supports streaming responses.", "Streaming responses are supported by the API."),
        ("The API supports not only JSON but also streaming responses.", "The API supports not only JSON but also streaming responses."),
    ],
)
def test_the_same_meaning_is_still_supported(claim: str, page: str) -> None:
    assert check_support(claim, "", page).status == "supported"


def test_a_contradicted_claim_is_recorded_and_never_verified() -> None:
    page = "Measured on our benchmark, the database increases memory consumption by 30%."
    r = Retrievals()
    r.add(DOCS, page, via="docs")
    claims = [ClaimInput(1, "The database reduces memory consumption by 30%.", [(DOCS, "")])]
    ev = assess(claims, r, official_hosts={"docs.example.com"})
    assert CONTRADICTED in SUPPORT_STATUSES
    assert ev["claims"][0]["support"] == CONTRADICTED and not ev["claims"][0]["supportingUrls"]
    assert ev["summary"]["contradicted"] == 1 and ev["summary"]["supported"] == 0
    record = ev["records"][0]
    assert record["status"] == CONTRADICTED and record["conflict"]["kind"] == "direction"
    assert (record["conflict"]["claimWord"], record["conflict"]["evidenceWord"]) == ("reduces", "increases")
    note = _support_note(CONTRADICTED, [record])
    assert note.startswith("A source this run read states the opposite") and '"increases"' in note and '"reduces"' in note


def test_a_contradiction_outranks_a_supporting_source() -> None:
    other = "https://blog.example.com/db"
    r = Retrievals()
    r.add(DOCS, "The database increases memory consumption by 30%.", via="docs")
    r.add(other, "The database reduces memory consumption by 30%.", via="docs")
    claims = [ClaimInput(1, "The database reduces memory consumption by 30%.", [(other, ""), (DOCS, "")])]
    ev = assess(claims, r, official_hosts={"docs.example.com"})
    # KAN-175 (D-380): two sources that disagree make the claim conflicting_sources, never verified; a person decides.
    assert ev["claims"][0]["support"] == "conflicting_sources" and ev["claims"][0]["supportingUrls"] == []
    assert ev["conflicts"][0]["kind"] == "direction"
    assert sorted(rec["status"] for rec in ev["records"]) == [CONTRADICTED, "supported"]
