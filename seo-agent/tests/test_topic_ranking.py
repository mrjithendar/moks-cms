"""schedule_topic_flow's deterministic ranking (D-178, app/topic_ranking.py): weights, normalisation, freshness decay,
duplicate penalties, explanations, the cap of five. Pure: no web app, no model."""

from __future__ import annotations

import re
from datetime import UTC, datetime, timedelta

import pytest

from app import topic_ranking as tr
from tests.moks_cms import www

NOW = datetime(2026, 12, 6, 6, 0, tzinfo=UTC)


def topic(i: str, title: str, **kw: object) -> dict[str, object]:
    base: dict[str, object] = {"id": i, "title": title, "signals": {}, "scores": {}, "keywordMetrics": [], "lastSeenAt": NOW.isoformat(), "timeSensitive": False, "category": None, "allowed": True}
    base.update(kw)
    return base


def test_weights_are_the_briefs_and_match_the_web_apps() -> None:
    assert tr.WEIGHTS == {"seo_opportunity": 0.25, "trending_potential": 0.20, "audience_relevance": 0.20, "freshness": 0.15, "search_intent": 0.10, "editorial_priority": 0.10}
    assert abs(sum(tr.WEIGHTS.values()) - 1.0) < 1e-12
    src = www("src/lib/editorial/ranking-policy.ts").read_text()
    block = src[src.index("export const TOPIC_WEIGHTS") : src.index("};", src.index("export const TOPIC_WEIGHTS"))]
    ts = {k: float(v) for k, v in re.findall(r"(\w+): ([0-9.]+)", block)}
    assert ts == tr.WEIGHTS
    assert re.findall(r'"(\w+)"', src[src.index("export const TOPIC_FACTORS") : src.index("as const", src.index("export const TOPIC_FACTORS"))]) == list(tr.FACTORS)


def test_a_topic_with_every_factor_at_one_scores_one() -> None:
    t = topic("a", "Kubernetes operator patterns", category="kubernetes", scores={"seo_opportunity": 1, "trending_potential": 1, "audience_relevance": 1, "search_intent": 1})
    [r] = tr.rank([t], now=NOW, priorities={"kubernetes": 100})
    assert r.factors == {"seo_opportunity": 1.0, "trending_potential": 1.0, "audience_relevance": 1.0, "freshness": 1.0, "search_intent": 1.0, "editorial_priority": 1.0}
    assert r.score == pytest.approx(1.0)
    assert sum(r.contributions.values()) == pytest.approx(1.0)


def test_the_weighted_score_is_exact() -> None:
    t = topic("a", "Terraform state locking", scores={"seo_opportunity": 0.8, "trending_potential": 0.4, "audience_relevance": 0.6, "search_intent": 0.5}, category="iac")
    [r] = tr.rank([t], now=NOW, priorities={"iac": 50})
    # freshness 1 (seen now), editorial priority 0.5
    expected = 0.25 * 0.8 + 0.20 * 0.4 + 0.20 * 0.6 + 0.15 * 1.0 + 0.10 * 0.5 + 0.10 * 0.5
    assert r.score == pytest.approx(expected)


def test_measurements_are_normalised_against_the_batch_on_a_log_scale() -> None:
    a = topic("a", "Kubernetes gateway api", signals={"gsc_impressions": 10_000})
    b = topic("b", "Terraform drift detection", signals={"gsc_impressions": 100})
    c = topic("c", "Prometheus remote write", signals={"gsc_impressions": 0})
    ranked = {r.id: r for r in tr.rank([a, b, c], now=NOW)}
    assert ranked["a"].factors["seo_opportunity"] == pytest.approx(1.0)
    assert 0 < ranked["b"].factors["seo_opportunity"] < 1
    assert ranked["b"].factors["seo_opportunity"] == pytest.approx(tr.log_norm(100, 10_000))
    assert ranked["c"].factors["seo_opportunity"] == 0.0


def test_search_volume_counts_less_for_hard_keywords() -> None:
    easy = topic("e", "Argo CD sync waves", keywordMetrics=[{"query": "argo cd sync waves", "searchVolume": 1000, "keywordDifficulty": 0}])
    hard = topic("h", "Kubernetes tutorial beginners", keywordMetrics=[{"query": "kubernetes tutorial", "searchVolume": 1000, "keywordDifficulty": 100}])
    r = {x.id: x for x in tr.rank([easy, hard], now=NOW)}
    assert r["e"].factors["seo_opportunity"] == pytest.approx(1.0)
    assert r["h"].factors["seo_opportunity"] == pytest.approx(0.5)


def test_the_validators_score_is_averaged_with_the_measurements() -> None:
    t = topic("a", "Kubernetes gateway api", signals={"gsc_impressions": 50, "news_source_count": 4}, scores={"seo_opportunity": 0.2, "trending_potential": 0.6})
    other = topic("b", "Helm chart testing", signals={"gsc_impressions": 50, "news_source_count": 4})
    r = {x.id: x for x in tr.rank([t, other], now=NOW)}
    assert r["a"].factors["seo_opportunity"] == pytest.approx((0.2 + 1.0) / 2)
    assert r["a"].factors["trending_potential"] == pytest.approx((0.6 + 1.0) / 2)


def test_freshness_halves_every_half_life() -> None:
    assert tr.freshness(NOW.isoformat(), NOW, True) == pytest.approx(1.0)
    assert tr.freshness((NOW - timedelta(hours=24)).isoformat(), NOW, True) == pytest.approx(0.5)
    assert tr.freshness((NOW - timedelta(hours=48)).isoformat(), NOW, True) == pytest.approx(0.25)
    assert tr.freshness((NOW - timedelta(days=14)).isoformat(), NOW, False) == pytest.approx(0.5)
    assert tr.freshness((NOW + timedelta(hours=1)).isoformat(), NOW, True) == pytest.approx(1.0)  # clock skew: never above 1
    assert tr.freshness(None, NOW, True) is None


def test_missing_data_counts_as_zero_and_is_named_never_guessed() -> None:
    [r] = tr.rank([topic("a", "Kubernetes operator patterns")], now=NOW)
    assert r.factors["seo_opportunity"] is None and r.factors["search_intent"] is None and r.factors["audience_relevance"] is None
    assert r.factors["editorial_priority"] == 0.0  # no priority set for its category
    assert r.score == pytest.approx(0.15)  # freshness only
    assert "No data for SEO opportunity, trending potential, audience relevance, search intent (counted as 0)" in r.explanation


def test_duplicates_of_existing_content_and_of_better_topics_are_penalised() -> None:
    a = topic("a", "Kubernetes operator patterns explained", scores={"audience_relevance": 0.9})
    b = topic("b", "Kubernetes operator patterns", scores={"audience_relevance": 0.8})
    c = topic("c", "Terraform drift detection in CI", scores={"audience_relevance": 0.7})
    ranked = tr.rank([a, b, c], now=NOW, existing_titles=["Terraform drift detection in CI pipelines"])
    by = {r.id: r for r in ranked}
    assert [p["kind"] for p in by["a"].penalties] == []
    assert [p["kind"] for p in by["b"].penalties] == ["repeats_batch"] and by["b"].score == pytest.approx(by["b"].base * tr.PENALTY_BATCH)
    assert [p["kind"] for p in by["c"].penalties] == ["repeats_existing"] and by["c"].score == pytest.approx(by["c"].base * tr.PENALTY_EXISTING)
    assert "It repeats the better-ranked topic “Kubernetes operator patterns explained”" in by["b"].explanation
    assert ranked[0].id == "a"


def test_an_overlapping_article_lowers_the_score() -> None:
    [r] = tr.rank([topic("a", "Kubernetes operator patterns", scores={"audience_relevance": 1}, overlapPath="/blog/operators")], now=NOW)
    assert r.penalties[0]["kind"] == "overlaps_article" and r.score == pytest.approx(r.base * tr.PENALTY_OVERLAP)


def test_the_order_is_deterministic_with_ties() -> None:
    ts = [topic(i, f"Distinct subject number {i} here", validationScore=v, lastSeenAt=(NOW - timedelta(minutes=m)).isoformat()) for i, v, m in (("c", 0.5, 0), ("a", 0.9, 0), ("b", 0.9, 10), ("d", None, 0))]
    order = [r.id for r in tr.rank(ts, now=NOW)]
    assert order == [r.id for r in tr.rank(list(reversed(ts)), now=NOW)]
    # same score (freshness differs only by minutes: tiny) → validator's score, then newest, then id
    assert order[0] == "a"


def test_select_takes_at_most_five_and_never_a_category_you_do_not_allow() -> None:
    ts = [topic(str(i), f"Unique subject {i} alpha beta", scores={"audience_relevance": 1 - i / 20}) for i in range(8)]
    ts[0]["allowed"] = False
    ranked = tr.rank(ts, now=NOW)
    sel = tr.select(ranked)
    assert len(sel) == 5 and "0" not in {r.id for r in sel}
    assert "not one you allow" in next(r for r in ranked if r.id == "0").explanation
    assert len(tr.select(ranked, 2)) == 2
    assert len(tr.select(ranked, 50)) == 5  # the owner can lower the cap, never raise it
    assert tr.select(ranked, 0) == []
    # D-189: "all valid topics": every allowed one, best first, no per-run cap.
    assert [r.id for r in tr.select(ranked, tr.ALL)] == [r.id for r in ranked if r.allowed] and len(tr.select(ranked, "all")) == 7


def test_every_topic_gets_a_rank_and_an_explanation() -> None:
    ranked = tr.rank([topic("a", "Kubernetes operator patterns", scores={"seo_opportunity": 0.9}), topic("b", "Terraform drift detection")], now=NOW)
    assert ranked[0].explanation.startswith("Rank 1 of 2, score ") and ranked[1].explanation.startswith("Rank 2 of 2")
    assert "SEO opportunity 90% (+22.5)" in ranked[0].explanation
    p = ranked[0].payload()
    assert set(p) == {"candidateId", "strategy", "score", "factors", "contributions", "penalties", "explanation"}


def test_title_similarity_matches_the_web_apps_rules() -> None:
    assert tr.near_duplicate("Kubernetes operator patterns", ["kubernetes operators pattern"]) is not None  # plurals
    assert tr.near_duplicate("How to use Terraform", ["Terraform guide"]) is None  # one meaningful term only
    assert tr.title_similarity("Kubernetes gateway api ingress", "Gateway api for kubernetes ingress controllers") >= 0.65


# KAN-166 (D-387): capacity lowers the run's limit; it never raises the owner's.
def _cap(cap: int | None, limited_by: str | None = "drafts") -> tr.Capacity:
    return tr.Capacity(cap=cap, limited_by=limited_by, reason="Capacity: nothing can be scheduled now: 9 drafts are already open.", waiting="Waiting: 9 drafts are already open. It is considered again in the next run.")


@pytest.mark.parametrize(
    ("owner", "capacity", "expected"),
    [
        (None, None, 5),  # no capacity reading: the owner's cap (five when unset), as before
        (None, _cap(None, None), 5),  # capacity with no limit
        (None, _cap(3), 3),  # capacity below five
        (2, _cap(3), 2),  # the owner's cap is lower: it holds
        (1, _cap(9), 1),  # capacity never raises the owner's cap
        (5, _cap(0), 0),  # review queue full, budget at the reserve or no slot: nothing
        (tr.ALL, _cap(7), 7),  # "all valid topics" is bounded by capacity
        (tr.ALL, _cap(None, None), 7),  # "all" with no capacity limit: every allowed topic
        (tr.ALL, _cap(0, "budget"), 0),
    ],
)
def test_capacity_table(owner: int | str | None, capacity: tr.Capacity | None, expected: int) -> None:
    ts = [topic(str(i), f"Unique subject {i} alpha beta", scores={"audience_relevance": 1 - i / 20}) for i in range(8)]
    ts[0]["allowed"] = False
    ranked = tr.rank(ts, now=NOW)
    assert len(tr.select(ranked, owner, capacity=capacity)) == expected


def test_a_topic_left_out_by_capacity_says_why() -> None:
    ranked = tr.rank([topic(str(i), f"Unique subject {i} alpha beta") for i in range(3)], now=NOW)
    cap = _cap(0)
    why = tr.waiting(ranked, tr.select(ranked, 5, capacity=cap), 5, capacity=cap)
    assert set(why) == {"0", "1", "2"} and all(v == cap.waiting for v in why.values())
    # the owner's own limit keeps the owner's sentence, even when capacity is equal
    owner = tr.Capacity(cap=1, limited_by="owner", reason="", waiting="x")
    sel = tr.select(ranked, 1, capacity=owner)
    assert all("this run's limit of 1 topic was reached" in v for v in tr.waiting(ranked, sel, 1, capacity=owner).values())


def test_capacity_of_reads_the_web_apps_payload_and_ignores_a_bad_one() -> None:
    c = tr.capacity_of({"cap": 2, "limitedBy": "budget", "reason": "Capacity: up to 2", "waiting": "Waiting: w"})
    assert c == tr.Capacity(cap=2, limited_by="budget", reason="Capacity: up to 2", waiting="Waiting: w")
    assert tr.capacity_of({"cap": None, "limitedBy": None}) is not None
    for bad in (None, [], {"cap": -1}, {"cap": "3"}, {"cap": True}):
        assert tr.capacity_of(bad) is None


# --- KAN-163 (D-386): strategies map onto one content decision ---------------------------------------------------------


def test_every_strategy_maps_to_one_content_decision() -> None:
    from app.topic_ranking import CONTENT_DECISION_OF_STRATEGY, STRATEGIES, decision_of

    assert set(CONTENT_DECISION_OF_STRATEGY) == set(STRATEGIES)
    decisions = {"create", "update", "merge", "expand", "refresh", "retire"}
    assert all(decision_of(s) in decisions for s in STRATEGIES)
    assert decision_of("content_refresh") == "update"
    assert decision_of("breaking_news") == "create"
    assert decision_of("unknown") == "create"


def test_strategy_decisions_match_the_web_app() -> None:
    """The web app's FROM_STRATEGY table (src/lib/editorial/decision.ts) holds the same mapping."""
    import re
    from pathlib import Path

    from app.topic_ranking import CONTENT_DECISION_OF_STRATEGY

    ts = (Path(__file__).resolve().parents[2] / "src/lib/editorial/decision.ts").read_text()
    block = ts.split("export const FROM_STRATEGY", 1)[1].split("};", 1)[0]
    web = dict(re.findall(r"(\w+): \"(\w+)\"", block))
    assert web == CONTENT_DECISION_OF_STRATEGY
