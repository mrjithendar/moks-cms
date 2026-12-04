"""editorial_selection_flow (D-151): ranked topics → planned calendar entries (the web app scores and stores)."""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Any

from app.crews.config import registry
from app.crews.planning import CREW, PlanningResult, fallback_plan
from app.flows import CRON_FLOWS, FLOW_INFO, MCP_KICKOFF_ALLOWLIST, SPECS, check_kickoff
from app.main import memory_container
from app.webapp import WebAppError
from tests.conftest import FakeWebApp, settings

TOPICS = [
    {"id": "11111111-1111-4111-8111-111111111111", "title": "#Kubernetes 1.36 released", "keywords": ["kubernetes"], "category": "kubernetes", "timeSensitive": True, "intent": "explainer", "score": 0.82, "explanation": "Score 82%, mostly trend velocity 100%.", "keywordMetrics": [{"query": "kubernetes 1.36", "searchVolume": 2400}]},
    {"id": "22222222-2222-4222-8222-222222222222", "title": "Terraform state locking", "keywords": ["terraform state lock"], "category": "iac", "timeSensitive": False, "intent": "how-to", "score": 0.7, "explanation": "Score 70%.", "keywordMetrics": []},
]


@dataclass
class RankingWeb(FakeWebApp):
    selected: list[dict[str, Any]] = field(default_factory=lambda: [dict(t) for t in TOPICS])
    weights_set: bool = True
    scored: list[dict[str, Any]] = field(default_factory=list)
    planned: list[dict[str, Any]] = field(default_factory=list)
    plan_errors: dict[str, Exception] = field(default_factory=dict)
    validation: dict[str, Any] | None = None

    async def editorial_ranking_score(self, body: dict[str, Any]) -> dict[str, Any]:
        self.scored.append(body)
        return {"ranked": 5, "selected": self.selected, "weightsSet": self.weights_set, "categories": ["kubernetes", "iac", "devops-sre"], "validation": self.validation}

    async def editorial_ranking_plan(self, body: dict[str, Any]) -> dict[str, Any]:
        if body["candidateId"] in self.plan_errors:
            raise self.plan_errors[body["candidateId"]]
        self.planned.append(body)
        return {"calendarId": f"cal-{body['candidateId'][:4]}", "existing": False, "targetDate": "2027-06-15", "targetTime": "10:02", "drafting": True}


class FakePlanningCrew:
    def __init__(self, plans: dict[str, dict[str, Any]] | None = None, fail: bool = False):
        self.plans, self.fail, self.calls = plans, fail, []

    async def plan(self, topics: list[dict[str, Any]], categories: list[str]) -> PlanningResult:
        self.calls.append((topics, categories))
        if self.fail:
            raise RuntimeError("model unavailable")
        plans = self.plans if self.plans is not None else {t["id"]: {"title": f"Plan: {t['title'].lstrip('#')}", "primaryKeyword": t["keywords"][0], "secondaryKeywords": [], "intent": t["intent"], "outline": ["What changed", "Why it matters"], "gapAnalysis": "", "seoOpportunity": "Trending now.", "category": t["category"]} for t in topics}
        return PlanningResult(plans, "completed", None, 1200, 0.01)


async def run(c: Any, inputs: dict[str, Any] | None = None) -> dict[str, Any]:
    r = await c.runner.kickoff("editorial_selection_flow", inputs or {}, triggered_by="manual")
    return await c.runner.wait(r["run_id"], 30)


def test_registered_with_its_crew() -> None:
    assert "editorial_selection_flow" in SPECS and "editorial_selection_flow" in CRON_FLOWS and "editorial_selection_flow" not in MCP_KICKOFF_ALLOWLIST
    check_kickoff("editorial_selection_flow", "flow")
    assert FLOW_INFO["editorial_selection_flow"]["label"] == "Topic selection"
    assert registry()["planning"] is CREW and CREW.agents[0].tools == []  # the planner cannot fetch or write
    SPECS["editorial_selection_flow"].input_model.model_validate({"candidate_ids": [TOPICS[0]["id"]], "actor": "admin@example.com"})


async def test_plans_every_selected_topic_and_adds_it_to_the_calendar(llm: Any) -> None:
    web = RankingWeb()
    crew = FakePlanningCrew()
    r = await run(memory_container(settings(), llm=llm, web=web, planning_crew=lambda: crew), {"candidate_ids": [TOPICS[0]["id"]], "actor": "admin@example.com"})
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "planned"
    assert web.scored[0]["candidateIds"] == [TOPICS[0]["id"]] and web.scored[0]["actor"] == "admin@example.com"
    assert crew.calls[0][1] == ["kubernetes", "iac", "devops-sre"]
    assert [p["plan"]["title"] for p in web.planned] == ["Plan: Kubernetes 1.36 released", "Plan: Terraform state locking"]
    assert all(p["fallback"] is False for p in web.planned)
    assert r["outputs"]["result"] == {"selected": 2, "planned_by_crew": 2, "on_calendar": 2}


async def test_a_topic_the_crew_did_not_plan_gets_the_fallback_plan(llm: Any) -> None:
    web = RankingWeb()
    crew = FakePlanningCrew(plans={TOPICS[1]["id"]: {"title": "How to lock Terraform state with DynamoDB", "primaryKeyword": "terraform state lock", "secondaryKeywords": [], "intent": "how-to", "outline": [], "gapAnalysis": "", "seoOpportunity": "", "category": "iac"}})
    r = await run(memory_container(settings(), llm=llm, web=web, planning_crew=lambda: crew))
    assert r["status"] == "succeeded"
    k8s = next(p for p in web.planned if p["candidateId"] == TOPICS[0]["id"])
    assert k8s["fallback"] is True and k8s["plan"]["title"] == "Kubernetes 1.36 released" and k8s["plan"]["primaryKeyword"] == "kubernetes 1.36"


async def test_the_crew_failing_never_loses_the_selection(llm: Any) -> None:
    web = RankingWeb()
    r = await run(memory_container(settings(), llm=llm, web=web, planning_crew=lambda: FakePlanningCrew(fail=True)))
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "planned"
    assert len(web.planned) == 2 and all(p["fallback"] for p in web.planned)
    assert any("planning crew" in e for e in r["outputs"]["errors"])


async def test_nothing_selected_does_nothing(llm: Any) -> None:
    web = RankingWeb(selected=[], weights_set=False)
    crew = FakePlanningCrew()
    r = await run(memory_container(settings(), llm=llm, web=web, planning_crew=lambda: crew))
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "nothing_selected"
    assert crew.calls == [] and web.planned == []


async def test_one_topic_failing_on_the_web_side_does_not_stop_the_others(llm: Any) -> None:
    web = RankingWeb(plan_errors={TOPICS[0]["id"]: WebAppError(409, "This topic is rejected, not selected.", "conflict")})
    r = await run(memory_container(settings(), llm=llm, web=web, planning_crew=lambda: FakePlanningCrew()))
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "planned"
    assert [p["candidateId"] for p in web.planned] == [TOPICS[1]["id"]]


def test_fallback_plan_uses_only_the_topics_words() -> None:
    p = fallback_plan(TOPICS[0])
    assert p == {"title": "Kubernetes 1.36 released", "primaryKeyword": "kubernetes 1.36", "secondaryKeywords": ["kubernetes"], "intent": "explainer", "outline": [], "gapAnalysis": "", "seoOpportunity": "Score 82%, mostly trend velocity 100%.", "category": "kubernetes"}


async def test_counts_planned_topics_by_planner_and_outcome(llm: Any) -> None:
    from app.metrics import REGISTRY

    def n(planned_by: str, outcome: str) -> float:
        return REGISTRY.get_sample_value("seo_editorial_topics_planned_total", {"planned_by": planned_by, "outcome": outcome}) or 0.0

    crew_before, failed_before = n("crew", "scheduled"), n("crew", "failed")
    web = RankingWeb(plan_errors={TOPICS[0]["id"]: WebAppError(409, "This topic is rejected, not selected.", "conflict")})
    await run(memory_container(settings(), llm=llm, web=web, planning_crew=lambda: FakePlanningCrew()))
    assert n("crew", "scheduled") == crew_before + 1 and n("crew", "failed") == failed_before + 1



async def test_says_what_topic_validation_did(llm: Any, caplog: Any) -> None:
    """D-161: the web app's gate decides; the run log says how many topics went where, and why for each."""
    reason = "Not planned: your article “How jithendar.com runs” (/projects/nextjs-site-on-kubernetes) already ranks for “next.js vs traefik”. Update it instead (Content audit)."
    validation = {"valid": 0, "update_existing": 1, "technical": 0, "rejected": 1, "topics": [{"id": "x", "title": "Next.js vs Traefik", "outcome": "update_existing", "reason": reason}]}
    web = RankingWeb(selected=[], validation=validation)
    with caplog.at_level(logging.INFO, logger="seo_agent.flows.editorial_selection"):
        r = await run(memory_container(settings(), llm=llm, web=web, planning_crew=lambda: FakePlanningCrew()))
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "nothing_selected"
    assert "0 valid, 1 sent to Content audit (an article already ranks for it), 0 to Technical SEO (articles compete), 1 rejected" in caplog.text
    assert "“Next.js vs Traefik”: " + reason in caplog.text
    assert "topic validation sent every topic that passed your rules elsewhere or rejected it" in caplog.text
