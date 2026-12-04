"""topic_validation_flow and the Topic validation crew (D-162): research each selected topic before it is planned."""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass, field
from typing import Any

import pytest

from app.crews.config import registry
from app.crews.planning import PlanningResult
from app.crews.topic_validation import CREW, ReviewResult, TopicReview, TopicValidationCrew
from app.flows import CRON_FLOWS, FLOW_INFO, MCP_KICKOFF_ALLOWLIST, SPECS, check_kickoff
from app.flows.topic_validation import decide, lock_target
from app.index import MemoryRetriever
from app.main import memory_container
from app.moks_rag import RagChunk
from tests.conftest import FakeWebApp, settings

A = "11111111-1111-4111-8111-111111111111"
B = "22222222-2222-4222-8222-222222222222"
SITE = "https://jithendar.com"
DOC = "https://kubernetes.io/docs/concepts/services-networking/gateway/"
TOPICS = [
    {"id": A, "title": "Migrating from Ingress to Gateway API", "summary": "Gateway API replaces Ingress features.", "keywords": ["gateway api migration"], "queries": ["gateway api migration"], "category": "kubernetes", "timeSensitive": False, "intent": "how-to", "score": 0.8, "explanation": "Score 80%.", "sources": [], "signals": {}, "keywordMetrics": [], "status": "selected"},
    {"id": B, "title": "Next.js vs Traefik", "summary": "Two layers.", "keywords": ["next.js vs traefik"], "queries": ["next.js vs traefik"], "category": "kubernetes", "timeSensitive": False, "intent": "comparison", "score": 0.9, "explanation": "Score 90%.", "sources": [], "signals": {}, "keywordMetrics": [], "status": "selected"},
]


def review(**over: Any) -> TopicReview:
    return TopicReview(**{"verdict": "valid", "premise": "true", "substance": "article", "reason": "Worth a guide.", "facts_for_writer": ["Gateway API is GA (https://gateway-api.sigs.k8s.io/)"], **over})


def done(rv: TopicReview | None, fetched: list[str] | None = None, status: str = "completed", reason: str | None = None) -> ReviewResult:
    return ReviewResult(rv, status, reason, 900, 0.01, fetched or [])


# --- registration and rules (pure) ------------------------------------------------------------------------------------


def test_registered_with_its_crew() -> None:
    assert "topic_validation_flow" in SPECS and "topic_validation_flow" not in CRON_FLOWS and "topic_validation_flow" not in MCP_KICKOFF_ALLOWLIST
    check_kickoff("topic_validation_flow", "flow")
    assert FLOW_INFO["topic_validation_flow"]["label"] == "Topic validation"
    assert registry()["topic_validation"] is CREW
    assert CREW.agents[0].tools == ["vector_search", "read_article", "fetch_allowlisted_docs"]  # read-only tools only
    spec = SPECS["topic_validation_flow"].input_model
    assert spec.model_validate({"candidate_ids": [A], "plan": False}).plan is False
    with pytest.raises(ValueError):
        spec.model_validate({"candidate_ids": ["not-a-topic"]})
    with pytest.raises(ValueError):
        spec.model_validate({"candidate_ids": []})
    assert lock_target({"candidate_ids": [A, B]}) == lock_target({"candidate_ids": [B, A]}) != lock_target({"candidate_ids": [A]})


def test_no_finished_review_never_lets_a_topic_through() -> None:
    assert decide(TOPICS[0], None, {}, [])["outcome"] == "held"
    held = decide(TOPICS[0], done(None, status="incomplete", reason="the reviewer's output did not match the schema"), {}, [])
    assert held["outcome"] == "held" and "did not match the schema" in held["reason"]
    assert decide(TOPICS[0], done(review(verdict="maybe")), {}, [])["outcome"] == "held"


def test_a_false_premise_or_a_reject_is_rejected_with_the_reason() -> None:
    r = decide(TOPICS[1], done(review(premise="false", premise_note="Traefik no longer serves the site (kubernetes/README.md: Traefik (gone))", reason="")), {}, [])
    assert r["outcome"] == "rejected" and r["reason"] == "Rejected after research: Traefik no longer serves the site (kubernetes/README.md: Traefik (gone))"
    assert r["checks"][0] == {"key": "premise", "result": "fail", "detail": "Traefik no longer serves the site (kubernetes/README.md: Traefik (gone))"}
    assert decide(TOPICS[0], done(review(verdict="reject", reason="Nothing new to say.")), {}, [])["reason"] == "Rejected after research: Nothing new to say."


def test_an_existing_article_that_should_answer_it_is_named() -> None:
    r = decide(TOPICS[1], done(review(verdict="update_existing", existing_path=f"{SITE}/projects/nextjs-site-on-kubernetes/", section_heading="Next.js and the proxy", reason="The project page should say which layer does what.")), {}, [])
    assert r["outcome"] == "update_existing" and r["targetPath"] == "/projects/nextjs-site-on-kubernetes" and r["sectionHeading"] == "Next.js and the proxy"
    # A section is enough but the reviewer named no article: the flagged overlap is the one.
    overlaps = [{"path": "/blog/other", "flagged": False}, {"path": "/blog/traefik-minikube-architecture-implementation", "flagged": True}]
    assert decide(TOPICS[1], done(review(substance="section")), {}, overlaps)["targetPath"] == "/blog/traefik-minikube-architecture-implementation"
    assert decide(TOPICS[1], done(review(verdict="update_existing")), {}, [])["outcome"] == "held"


def test_the_owners_source_minimum_applies_before_planning() -> None:
    short = decide(TOPICS[0], done(review(), fetched=[DOC]), {"minSources": 2}, [])
    assert short["outcome"] == "rejected" and "not enough independent sources (1 read, your minimum is 2)" in short["reason"]
    ok = decide(TOPICS[0], done(review(), fetched=[DOC, "https://gateway-api.sigs.k8s.io/guides/migrating-from-ingress/"]), {"minSources": 2}, [])
    assert ok["outcome"] == "valid" and ok["sources"] == [DOC, "https://gateway-api.sigs.k8s.io/guides/migrating-from-ingress/"]
    assert decide(TOPICS[0], done(review()), {}, [])["outcome"] == "valid"  # no minimum set: not checked


def test_an_unchecked_premise_passes_with_a_caveat_for_the_writer() -> None:
    r = decide(TOPICS[0], done(review(premise="unclear", premise_note="No release notes for 1.36 yet", caveats=["Version numbers"])), {}, [])
    assert r["outcome"] == "valid" and r["caveats"] == ["The premise could not be checked: No release notes for 1.36 yet", "Version numbers"]


# --- the crew ---------------------------------------------------------------------------------------------------------


async def test_the_crew_reads_the_docs_and_returns_a_typed_review(llm: Any, web: FakeWebApp) -> None:
    web.docs[DOC] = "<main><h1>Gateway API</h1><p>Gateway API is the successor to Ingress.</p></main>"
    final = json.dumps({"verdict": "valid", "premise": "true", "premise_note": "", "substance": "article", "existing_path": "", "section_heading": "", "reason": "A migration guide the site lacks.", "facts_for_writer": [f"Gateway API is the successor to Ingress ({DOC})"], "caveats": []})
    llm.queue("crew", f'Thought: Check the docs.\nAction: fetch_allowlisted_docs\nAction Input: {{"input": "{DOC}"}}', f"Thought: I now know the final answer\nFinal Answer: {final}")
    r = await TopicValidationCrew(settings(), llm, web, MemoryRetriever()).review(TOPICS[0], {"site_articles": [], "overlaps": [], "repo_facts": [{"repo": "mrjithendar/jithendar.com", "path": "kubernetes/README.md", "excerpt": "Traefik (gone)"}]})
    assert r.status == "completed" and r.review is not None and r.review.verdict == "valid" and r.fetched == [DOC]
    prompt = llm.calls[0].user
    assert '<data name="topic">' in prompt and "Traefik (gone)" in prompt and llm.calls[0].agent == "reviewer"


# --- the flow ---------------------------------------------------------------------------------------------------------


@dataclass
class ValidationWeb(FakeWebApp):
    topics: list[dict[str, Any]] = field(default_factory=lambda: [dict(t) for t in TOPICS])
    results: list[dict[str, Any]] = field(default_factory=list)
    planned: list[dict[str, Any]] = field(default_factory=list)
    scored: list[dict[str, Any]] = field(default_factory=list)
    research: bool = True

    async def editorial_validation_topics(self, body: dict[str, Any]) -> dict[str, Any]:
        wanted = set(body["candidateIds"])
        return {"topics": [t for t in self.topics if t["id"] in wanted], "skipped": [], "categories": ["kubernetes"], "researchRules": {"minSources": None, "minSourcesNews": None}}

    async def editorial_validation_result(self, body: dict[str, Any]) -> dict[str, Any]:
        self.results.append(body)
        status = {"valid": "selected", "held": "selected", "update_existing": "routed", "rejected": "rejected"}[body["outcome"]]
        return {"status": status, "outcome": body["outcome"], "reason": body["reason"], "recommendationId": "rec-1" if status == "routed" else None}

    async def editorial_ranking_score(self, body: dict[str, Any]) -> dict[str, Any]:
        self.scored.append(body)
        return {"ranked": 2, "selected": [dict(t) for t in TOPICS], "weightsSet": True, "categories": ["kubernetes"], "research": self.research}

    async def editorial_ranking_plan(self, body: dict[str, Any]) -> dict[str, Any]:
        self.planned.append(body)
        return {"calendarId": f"cal-{body['candidateId'][:4]}", "existing": False, "targetDate": "2027-06-15", "targetTime": "10:00", "drafting": False}


class FakeReviewCrew:
    def __init__(self, reviews: dict[str, ReviewResult] | None = None, fail: bool = False):
        self.reviews, self.fail, self.calls = reviews or {}, fail, []

    async def review(self, topic: dict[str, Any], context: dict[str, Any]) -> ReviewResult:
        self.calls.append((topic, context))
        if self.fail:
            raise RuntimeError("model unavailable")
        return self.reviews[topic["id"]]


class FakePlanningCrew:
    def __init__(self) -> None:
        self.calls: list[list[str]] = []

    async def plan(self, topics: list[dict[str, Any]], categories: list[str]) -> PlanningResult:
        self.calls.append([t["id"] for t in topics])
        return PlanningResult({t["id"]: {"title": f"Plan: {t['title']}", "primaryKeyword": t["keywords"][0], "secondaryKeywords": [], "intent": t["intent"], "outline": [], "gapAnalysis": "", "seoOpportunity": "", "category": "kubernetes"} for t in topics}, "completed", None, 500, 0.01)


class FakeRag:
    """moks-rag for the context step: the site's articles and the author's repositories."""

    repos_collection = "github_repos"

    def __init__(self) -> None:
        self.queries: list[tuple[str, str]] = []

    async def query_cms(self, query: str, *, top_k: int = 5, **_: Any) -> list[RagChunk]:
        self.queries.append(("cms_content", query))
        return [RagChunk("c1", "post:1", 0.9, "Traefik ends TLS and routes / to Next.js.", {"path": "/projects/nextjs-site-on-kubernetes", "title": "How jithendar.com runs", "status": "published"})]

    async def query_repos(self, query: str, *, top_k: int = 5) -> list[RagChunk]:
        self.queries.append(("github_repos", query))
        return [RagChunk("r1", "mrjithendar/jithendar.com/kubernetes/README.md", 0.8, "## Traefik (gone)\nTraefik was uninstalled on 2026-11-09; the Istio gateway is the only ingress.", {"repo": "mrjithendar/jithendar.com", "path": "kubernetes/README.md", "url": "https://github.com/mrjithendar/jithendar.com/blob/master/kubernetes/README.md"})]


async def run(c: Any, name: str, inputs: dict[str, Any]) -> dict[str, Any]:
    r = await c.runner.kickoff(name, inputs, triggered_by="manual")
    return await c.runner.wait(r["run_id"], 30)


def container(llm: Any, web: ValidationWeb, crew: FakeReviewCrew, planning: FakePlanningCrew, rag: Any = None) -> Any:
    c = memory_container(settings(), llm=llm, web=web, topic_validation_crew=lambda: crew, planning_crew=lambda: planning)
    if rag is not None:
        c.deps.extra["rag"] = rag
    return c


async def test_plans_only_the_valid_topics_and_reports_every_outcome(llm: Any, caplog: Any) -> None:
    web, planning = ValidationWeb(), FakePlanningCrew()
    crew = FakeReviewCrew({A: done(review()), B: done(review(verdict="update_existing", existing_path="/projects/nextjs-site-on-kubernetes", reason="The project page should explain the layers."))})
    rag = FakeRag()
    with caplog.at_level(logging.INFO, logger="seo_agent.flows.topic_validation"):
        r = await run(container(llm, web, crew, planning, rag), "topic_validation_flow", {"candidate_ids": [A, B], "plan": True})
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "planned"
    assert [(x["candidateId"], x["outcome"]) for x in web.results] == [(A, "valid"), (B, "update_existing")]
    assert web.results[1]["targetPath"] == "/projects/nextjs-site-on-kubernetes"
    assert planning.calls == [[A]] and [p["candidateId"] for p in web.planned] == [A]
    assert r["outputs"]["result"] == {"checked": 2, "valid": 1, "update_existing": 1, "rejected": 0, "held": 0, "planned_by_crew": 1, "on_calendar": 1}
    # The reviewer got the site's article and the repositories' answer as data.
    ctx = crew.calls[1][1]
    assert ctx["site_articles"][0]["path"] == "/projects/nextjs-site-on-kubernetes" and "Traefik was uninstalled" in ctx["repo_facts"][0]["excerpt"]
    assert {c for c, _ in rag.queries} == {"cms_content", "github_repos"}
    assert "“Next.js vs Traefik”: Not planned: The project page should explain the layers. (Content audit)" in caplog.text


async def test_check_only_plans_nothing(llm: Any) -> None:
    web, planning = ValidationWeb(), FakePlanningCrew()
    r = await run(container(llm, web, FakeReviewCrew({A: done(review())}), planning), "topic_validation_flow", {"candidate_ids": [A], "plan": False})
    assert r["outputs"]["outcome"] == "checked" and planning.calls == [] and web.planned == [] and web.results[0]["outcome"] == "valid"


async def test_a_failing_crew_holds_every_topic(llm: Any) -> None:
    web, planning = ValidationWeb(), FakePlanningCrew()
    r = await run(container(llm, web, FakeReviewCrew(fail=True), planning), "topic_validation_flow", {"candidate_ids": [A, B]})
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "none_valid"
    assert [x["outcome"] for x in web.results] == ["held", "held"] and "model unavailable" in web.results[0]["reason"]
    assert planning.calls == [] and web.planned == []


async def test_without_moks_rag_the_reviewer_still_runs(llm: Any) -> None:
    web, crew = ValidationWeb(), FakeReviewCrew({A: done(review())})
    r = await run(container(llm, web, crew, FakePlanningCrew()), "topic_validation_flow", {"candidate_ids": [A]})
    assert r["outputs"]["outcome"] == "planned" and crew.calls[0][1] == {}


async def test_selection_hands_the_selected_topics_to_validation(llm: Any) -> None:
    web, planning = ValidationWeb(), FakePlanningCrew()
    c = container(llm, web, FakeReviewCrew({A: done(review()), B: done(review(premise="false", reason="Traefik is gone."))}), planning)
    r = await run(c, "editorial_selection_flow", {})
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "sent_to_validation"
    child = await c.runner.wait(r["outputs"]["result"]["validation_run"], 30)
    assert child["flow_name"] == "topic_validation_flow" and child["outputs"]["outcome"] == "planned"
    assert planning.calls == [[A]]  # selection planned nothing itself; validation planned the valid one only
    assert [x["outcome"] for x in web.results] == ["valid", "rejected"]


async def test_selection_plans_nothing_when_validation_cannot_start(llm: Any) -> None:
    web, planning = ValidationWeb(), FakePlanningCrew()
    c = container(llm, web, FakeReviewCrew(), planning)

    async def refuse(*_a: Any, **_k: Any) -> dict[str, Any]:
        raise RuntimeError("topic_validation_flow is switched off")

    c.deps.runner.kickoff, kickoff = refuse, c.deps.runner.kickoff
    r = await kickoff("editorial_selection_flow", {}, triggered_by="manual")
    r = await c.runner.wait(r["run_id"], 30)
    assert r["outputs"]["outcome"] == "research_not_started" and planning.calls == [] and web.planned == []
    assert any("switched off" in e for e in r["outputs"]["errors"])


async def test_selection_without_research_plans_as_before(llm: Any) -> None:
    web, planning = ValidationWeb(research=False), FakePlanningCrew()
    r = await run(container(llm, web, FakeReviewCrew(), planning), "editorial_selection_flow", {})
    assert r["outputs"]["outcome"] == "planned" and planning.calls == [[A, B]] and web.results == []
