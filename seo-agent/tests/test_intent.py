"""The search-intent overlap check agrees with the web app's (KAN-160, D-385).

tests/fixtures/intent_overlap.json is read by this test and by moks-cms tests/editorial-intent.test.ts: a change to a
rule in app/intent.py or src/lib/editorial/intent.ts fails whichever side was not changed.
"""

import json
import pathlib

from app.intent import compare_intent, intent_signature, overlap_hint, versions_differ

FIXTURE = json.loads((pathlib.Path(__file__).parent / "fixtures" / "intent_overlap.json").read_text())


def test_signatures_match_the_fixture() -> None:
    assert len(FIXTURE["signatures"]) >= 8
    for case in FIXTURE["signatures"]:
        s = intent_signature(case["title"])
        assert (s.intent, s.primary, s.products, s.versions) == (
            case["intent"],
            case["primary"],
            case["products"],
            case["versions"],
        ), case["title"]


def test_the_ten_overlapping_pairs_are_detected_with_the_shared_score() -> None:
    assert len(FIXTURE["overlapping"]) == 10
    for pair in FIXTURE["overlapping"]:
        c = compare_intent(intent_signature(pair["a"]), intent_signature(pair["b"]), pair.get("support"))
        assert c.overlap, (pair["a"], pair["b"], c)
        assert c.rule == "same_intent"
        assert c.score == pair["score"], (pair["a"], c.score)
        # Symmetric for titles alone (support is evidence about one side, so only those pairs are one-way).
        if "support" not in pair:
            assert compare_intent(intent_signature(pair["b"]), intent_signature(pair["a"])).overlap


def test_the_ten_distinct_pairs_are_kept_apart_for_the_stated_reason() -> None:
    assert len(FIXTURE["distinct"]) == 10
    for pair in FIXTURE["distinct"]:
        c = compare_intent(intent_signature(pair["a"]), intent_signature(pair["b"]))
        assert not c.overlap, (pair["a"], pair["b"], c)
        assert c.rule == pair["rule"], (pair["a"], pair["b"], c.rule)
        # Evidence never joins two topics that a rule keeps apart.
        assert not compare_intent(intent_signature(pair["a"]), intent_signature(pair["b"]), {"rag": 0.99, "gsc": 5}).overlap


def test_a_looser_match_needs_rag_or_search_console_evidence() -> None:
    a, b = intent_signature("Terraform state locking with S3 and DynamoDB"), intent_signature("How to configure Terraform remote state locking on AWS S3")
    assert not compare_intent(a, b).overlap
    assert compare_intent(a, b, {"gsc": 2}).overlap
    assert compare_intent(a, b, {"rag": 0.9}).overlap
    assert not compare_intent(a, b, {"rag": "high"}).overlap  # junk evidence is ignored


def test_versions_and_hints() -> None:
    assert versions_differ(["1.34"], ["1.35"])
    assert not versions_differ(["1.35"], ["1.35.2"])
    assert not versions_differ([], ["1.35"])
    hint = overlap_hint("Karpenter on EKS", "EKS autoscaling")
    assert hint["overlap"] and hint["score"] >= 0.75 and "autoscaling" in hint["reason"]


def test_cost_and_saving_words_are_one_need() -> None:
    a = intent_signature("Reduce EKS costs with Spot instances")
    b = intent_signature("Cutting Amazon EKS spend using Spot capacity")
    assert a.expanded == b.expanded == ["cost", "eks", "reduce", "spot"]
    c = compare_intent(a, b)
    assert (c.overlap, c.rule, c.score) == (True, "same_intent", 1.0)
    assert compare_intent(intent_signature("How to reduce EKS costs"), intent_signature("Lowering your Amazon EKS spend")).score == 0.88
    assert not compare_intent(intent_signature("Reduce EKS costs"), intent_signature("Reduce EKS pod startup latency")).overlap
