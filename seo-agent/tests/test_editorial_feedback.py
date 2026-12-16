"""editorial_feedback_flow and the topic model (D-156): outcomes → a model that must beat the owner's weights."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

import numpy as np

from app.flows import CRON_FLOWS, FLOW_INFO, MCP_KICKOFF_ALLOWLIST, SPECS, check_kickoff
from app.main import memory_container
from app.seo_ml import topics
from tests.conftest import FakeWebApp, settings

FACTORS = ["searchVolume", "keywordDifficulty", "intentFit", "trendVelocity", "socialEngagement", "topicRelevance", "contentGap", "historicalPerformance", "freshness", "competition", "evergreen", "categoryPriority"]
NO_WEIGHTS: dict[str, float | None] = {k: None for k in FACTORS}


def rows(n: int, *, signal: str = "contentGap", seed: int = 3, noise: float = 0.0) -> list[dict[str, Any]]:
    """Articles whose 28-day clicks follow one factor (plus noise); the others are random or missing."""
    rng = np.random.default_rng(seed)
    out = []
    for i in range(n):
        f: dict[str, float | None] = {k: None for k in FACTORS}
        f[signal] = float(rng.random())
        f["freshness"] = float(rng.random())
        f["searchVolume"] = float(rng.random()) if i % 3 else None
        clicks = 200 * f[signal] + noise * float(rng.normal()) * 100
        out.append({"calendarId": f"c{i}", "publishedAt": f"2027-{1 + i // 28:02d}-{1 + i % 28:02d}T09:00:00Z", "factors": f, "predicted": f["freshness"], "clicks28": max(0.0, clicks), "impressions28": 10 * max(0.0, clicks)})
    return out


def test_collects_data_until_every_fold_has_both_outcomes() -> None:
    assert topics.train([], NO_WEIGHTS, FACTORS)["status"] == "collecting_data"
    r = topics.train(rows(6), NO_WEIGHTS, FACTORS)
    assert r["status"] == "collecting_data" and "6 measured articles" in r["note"]
    same = [dict(x, clicks28=10.0) for x in rows(60)]  # nobody above the median
    assert topics.train(same, NO_WEIGHTS, FACTORS)["status"] == "collecting_data"


def test_never_learns_from_fewer_than_the_minimum_articles() -> None:
    # D-368: 40 articles can split into folds with both outcomes, but are still too few to learn a ranking from.
    r = topics.train(rows(topics.MIN_OUTCOMES - 10), {**NO_WEIGHTS, "freshness": 50}, FACTORS)
    assert r["status"] == "collecting_data" and "passed" not in r
    assert r["metrics"]["needed"] == topics.MIN_OUTCOMES and f"of the {topics.MIN_OUTCOMES} a model needs" in r["note"]
    assert topics.train(rows(topics.MIN_OUTCOMES), {**NO_WEIGHTS, "freshness": 50}, FACTORS)["status"] == "trained"


def test_learns_the_factor_that_predicts_clicks_and_beats_weights_that_ignore_it() -> None:
    r = topics.train(rows(120), {**NO_WEIGHTS, "freshness": 50}, FACTORS)
    assert r["status"] == "trained" and r["passed"] is True
    m = r["metrics"]
    assert m["auc_model"] > 0.9 and abs(m["auc_weights"] - 0.5) < 0.2 and m["ci_low"] > 0
    assert m["n"] == 120 and m["positives"] == 60 and m["folds"] == 4
    assert r["coefficients"]["contentGap"] > 0 and abs(r["coefficients"]["contentGap"]) > abs(r["coefficients"]["freshness"])
    assert "historicalPerformance" not in r["coefficients"]  # never measured: not in the model
    assert set(r["means"]) == set(r["coefficients"]) and r["note"].startswith("passed:")


def test_does_not_pass_when_the_weights_already_rank_as_well() -> None:
    r = topics.train(rows(120), {**NO_WEIGHTS, "contentGap": 100}, FACTORS)
    assert r["status"] == "trained" and r["passed"] is False
    assert r["note"].startswith("not better than the weights")


def test_weighted_matches_the_web_apps_weighted_score() -> None:
    assert topics.weighted({"a": 0.5, "b": 1.0, "c": None}, {"a": 1, "b": 3, "c": 5}) == (0.5 + 3.0) / 4
    assert topics.weighted({"a": 0.5}, {"a": None}) == -1.0


@dataclass
class FeedbackWeb(FakeWebApp):
    training: dict[str, Any] = field(default_factory=dict)
    stored: list[dict[str, Any]] = field(default_factory=list)

    async def editorial_feedback_training(self, body: dict[str, Any]) -> dict[str, Any]:
        return self.training

    async def editorial_feedback_model(self, body: dict[str, Any]) -> dict[str, Any]:
        self.stored.append(body)
        return {"version": len(self.stored), "active": body["passed"], "previous": None}


async def run(c: Any) -> dict[str, Any]:
    r = await c.runner.kickoff("editorial_feedback_flow", {"actor": "admin@example.com"}, triggered_by="manual")
    return await c.runner.wait(r["run_id"], 60)


def test_registered_schedulable_and_not_for_mcp() -> None:
    assert "editorial_feedback_flow" in SPECS and "editorial_feedback_flow" in CRON_FLOWS and "editorial_feedback_flow" not in MCP_KICKOFF_ALLOWLIST
    check_kickoff("editorial_feedback_flow", "cron")
    assert FLOW_INFO["editorial_feedback_flow"]["label"] == "SEO feedback"


async def test_trains_and_stores_an_active_model(llm: Any) -> None:
    web = FeedbackWeb(training={"tracked": 130, "added": 2, "measured": 5, "factors": FACTORS, "weights": {**NO_WEIGHTS, "freshness": 50}, "rows": rows(120)})
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "activated"
    assert web.stored[0]["passed"] is True and web.stored[0]["nSamples"] == 120
    assert r["outputs"]["result"]["model"] == "v1" and r["outputs"]["result"]["training_rows"] == 120


async def test_collecting_data_stores_nothing(llm: Any) -> None:
    web = FeedbackWeb(training={"tracked": 3, "added": 3, "measured": 0, "factors": FACTORS, "weights": NO_WEIGHTS, "rows": rows(3)})
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "collecting_data"
    assert web.stored == [] and r["outputs"]["result"]["model"] is None


def _count(name: str, **labels: str) -> float:
    from app.metrics import REGISTRY

    return REGISTRY.get_sample_value(name, labels) or 0.0


async def test_counts_trainings_by_result(llm: Any) -> None:
    before = _count("seo_editorial_topic_model_trainings_total", result="collecting_data")
    web = FeedbackWeb(training={"tracked": 3, "added": 0, "measured": 0, "factors": FACTORS, "weights": NO_WEIGHTS, "rows": rows(3)})
    await run(memory_container(settings(), llm=llm, web=web))
    assert _count("seo_editorial_topic_model_trainings_total", result="collecting_data") == before + 1
