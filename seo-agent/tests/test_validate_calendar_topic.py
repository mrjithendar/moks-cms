"""validate_calendar_topic_flow (D-178): the Editorial Strategist's decisions become valid / invalid / held / failed.

The web app (moks-cms src/lib/editorial/topic-flows.ts) claims topics atomically and stores the verdicts; the strategist
is the Phase 3 agent (app/agents, run_agent). These tests drive the flow with a fake strategist (deps.extra["strategist"])
and an in-memory web app.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from app.flows import CRON_FLOWS, FLOW_INFO, MCP_KICKOFF_ALLOWLIST, SPECS, check_kickoff
from app.flows.validate_calendar_topic import PER_CALL, StrategistRun, candidate_of, decide, lock_target, rag_overlaps
from app.llm import BudgetExceeded
from app.main import memory_container
from tests.conftest import FakeWebApp, settings

A, B, C = (f"0000000{i}-0000-4000-8000-00000000000{i}" for i in (1, 2, 3))


def claimed(i: str, title: str, **kw: Any) -> dict[str, Any]:
    return {"id": i, "title": title, "summary": "What happened.", "keywords": ["k8s"], "category": "kubernetes", "timeSensitive": False, "sources": [{"kind": "news", "url": "https://kubernetes.io/blog/x"}], "sourceUrl": "https://kubernetes.io/blog/x", "signals": {"news_source_count": 3, "history": [1], "runId": "r"}, "firstSeenAt": "2026-12-06T05:00:00+00:00", "lastSeenAt": "2026-12-06T05:30:00+00:00", "validationStatus": "new", "attempts": 1, "keywordMetrics": [{"query": "k8s", "searchVolume": 900}], "searchConsole": {"outcome": "valid", "reason": "no article ranks"}, **kw}


@dataclass
class ValidationWeb(FakeWebApp):
    topics: list[dict[str, Any]] = field(default_factory=lambda: [claimed(A, "Kubernetes 1.36 removes in-tree plugins"), claimed(B, "Champions League final"), claimed(C, "Some rumour")])
    valid_waiting: int = 1
    claims: list[dict[str, Any]] = field(default_factory=list)
    stored: list[dict[str, Any]] = field(default_factory=list)

    async def editorial_validation_claim(self, body: dict[str, Any]) -> dict[str, Any]:
        self.claims.append(body)
        return {"topics": self.topics, "exhausted": 0, "existingTitles": ["An older article"], "categories": ["kubernetes", "aws"], "searchConsole": {"enabled": False, "window": None}}

    async def editorial_validation_store(self, body: dict[str, Any]) -> dict[str, Any]:
        self.stored.extend(body["results"])
        out = [{"candidateId": r["candidateId"], "stored": True, "outcome": r["outcome"], "status": {"invalid": "rejected"}.get(r["outcome"], "new"), "reason": r.get("explanation", "")} for r in body["results"]]
        return {"results": out, "validUnscheduled": self.valid_waiting}


@dataclass
class FakeStrategist:
    decisions: dict[str, dict[str, Any]] = field(default_factory=dict)
    fail: StrategistRun | None = None
    raises: Exception | None = None
    calls: list[list[dict[str, Any]]] = field(default_factory=list)

    async def __call__(self, topics: list[dict[str, Any]], site: str, existing: list[str], notes: str) -> StrategistRun:
        self.calls.append(topics)
        if self.raises:
            raise self.raises
        if self.fail:
            return self.fail
        return StrategistRun("completed", [self.decisions.get(t["id"], {"topic_id": t["id"], "verdict": "held"}) for t in topics], metadata={"execution_id": "e1", "crew": "editorial_intelligence", "agent": "strategist", "model_alias": "cms-primary", "total_tokens": 1200, "cost_usd": 0.01, "skills": ["content-research@v1", "seo-content-optimization@v1"], "prompt": "never stored"}, cost_usd=0.01, tokens=1200)


GOOD = {
    "topic_id": A,
    "verdict": "valid",
    "reasons": ["New release, the site covers Kubernetes"],
    "explanation": "A release that changes how storage works for readers on 1.35.",
    "improved_title": "Kubernetes 1.36 removes in-tree volume plugins: what to migrate",
    "improved_description": "What breaks, and the CSI drivers to move to.",
    "angle": "Migration checklist",
    "audience": "Platform engineers",
    "target_keyword": "kubernetes 1.36 in-tree volume plugins",
    "keywords": ["Kubernetes 1.36", "CSI migration", "kubernetes 1.36"],
    "score": 0.82,
    "scores": {"relevance": 0.9, "freshness": 1.0, "search_intent": 0.7, "seo_opportunity": 0.6, "originality": 0.7, "plausibility": 0.95, "audience_relevance": 0.9, "trending_potential": 0.5},
    "evidence": [{"url": "https://kubernetes.io/blog/x", "title": "Release blog", "note": "official"}, {"url": "ftp://nope", "title": "x"}, {"url": "https://kubernetes.io/blog/x", "title": "dup"}],
    "overlap_path": "",
    "confidence": 0.8,
}


async def run(c: Any, inputs: dict[str, Any] | None = None) -> dict[str, Any]:
    r = await c.runner.kickoff("validate_calendar_topic_flow", inputs or {}, triggered_by="manual")
    return await c.runner.wait(r["run_id"], 30)


def container(llm: Any, web: ValidationWeb, strategist: FakeStrategist) -> Any:
    c = memory_container(settings(), llm=llm, web=web)
    c.deps.extra["strategist"] = strategist
    return c


def test_registered_and_not_from_mcp() -> None:
    assert "validate_calendar_topic_flow" in SPECS and "validate_calendar_topic_flow" in CRON_FLOWS and "validate_calendar_topic_flow" not in MCP_KICKOFF_ALLOWLIST
    check_kickoff("validate_calendar_topic_flow", "cron")
    assert FLOW_INFO["validate_calendar_topic_flow"]["label"] == "Validate calendar topics"
    assert lock_target({}) == "site" and lock_target({"candidate_ids": [B, A]}) == lock_target({"candidate_ids": [A, B]}) != "site"


# --- Decisions (pure) ----------------------------------------------------------------------------------------------


def test_a_valid_decision_keeps_its_improved_words_scores_evidence_and_model() -> None:
    run_ = StrategistRun("completed", [GOOD], metadata={"execution_id": "e1", "model_alias": "cms-primary", "skills": ["content-research@v1"], "prompt": "secret"})
    out = decide(claimed(A, "Kubernetes 1.36 removes in-tree plugins"), GOOD, run_)
    assert out["outcome"] == "valid" and out["candidateId"] == A
    assert out["improvedTitle"].startswith("Kubernetes 1.36 removes in-tree volume plugins") and out["audience"] == "Platform engineers"
    assert out["keywords"] == ["kubernetes 1.36", "csi migration"]
    assert out["scores"]["plausibility"] == 0.95 and out["score"] == 0.82
    assert [e["url"] for e in out["evidence"]] == ["https://kubernetes.io/blog/x"]  # only http(s), once
    assert out["model"] == {"execution_id": "e1", "model_alias": "cms-primary", "skills": ["content-research@v1"]}  # never the prompt
    assert "title" not in out and "summary" not in out  # the original words are never sent back to be overwritten


def test_invalid_held_unknown_and_missing_decisions() -> None:
    ok = StrategistRun("completed", [])
    assert decide(claimed(B, "x"), {"topic_id": B, "verdict": "invalid", "reasons": ["Sports, off topic"]}, ok)["outcome"] == "invalid"
    assert decide(claimed(B, "x"), {"topic_id": B, "verdict": "invalid", "reasons": ["Sports, off topic"]}, ok)["explanation"] == "Sports, off topic"
    held = decide(claimed(C, "x"), {"topic_id": C, "verdict": "maybe"}, ok)
    assert held["outcome"] == "held" and held["explanation"].startswith("The Editorial Strategist could not decide")
    missing = decide(claimed(C, "x"), None, ok)
    assert missing["outcome"] == "failed" and "no decision" in missing["error"]
    crashed = decide(claimed(C, "x"), None, StrategistRun("failed", [], "timeout", "the model did not answer in 120 s"))
    assert crashed["outcome"] == "failed" and crashed["error"].startswith("timeout: the model did not answer")


def test_scores_are_clamped_and_nothing_is_invented() -> None:
    d = {"topic_id": A, "verdict": "valid", "scores": {"relevance": 1.7, "freshness": -2, "originality": None, "made_up": 0.5}, "score": "high"}
    out = decide(claimed(A, "x"), d, StrategistRun("completed", [d]))
    assert out["scores"] == {"relevance": 1.0, "freshness": 0.0}
    assert out["score"] is None and out["improvedTitle"] == "" and out["evidence"] == []


def test_phase05_assessment_category_and_intent_are_sent_apart_from_scores() -> None:
    # D-343: the four new judgements go in `assessment`, not `scores` (an older web app takes only eight score keys).
    d = {
        "topic_id": A,
        "verdict": "valid",
        "scores": {"relevance": 0.9, "technical_relevance": 0.8, "practical_value": 1.4, "source_availability": 0.2, "evidence_potential": None},
        "suggested_category": "Kubernetes",
        "search_intent_type": "Informational",
    }
    out = decide(claimed(A, "x"), d, StrategistRun("completed", [d]))
    assert out["scores"] == {"relevance": 0.9}
    assert out["assessment"] == {"technical_relevance": 0.8, "practical_value": 1.0, "source_availability": 0.2}
    assert out["suggestedCategory"] == "kubernetes" and out["searchIntent"] == "informational"
    odd = {"topic_id": A, "verdict": "valid", "suggested_category": "Not a slug!", "search_intent_type": "curious"}
    out2 = decide(claimed(A, "x"), odd, StrategistRun("completed", [odd]))
    assert out2["suggestedCategory"] == "" and out2["searchIntent"] == "" and out2["assessment"] == {}


def test_phase05_strategist_schema_keeps_the_new_scores_and_drops_an_unknown_intent() -> None:
    from app.agents import schemas as sch

    d = sch.TopicDecision.model_validate({"topic_id": A, "verdict": "valid", "scores": {"technical_relevance": 2, "source_availability": 0.3}, "search_intent_type": "Commercial", "suggested_category": "ai-agents"})
    assert d.scores.technical_relevance == 1.0 and d.scores.source_availability == 0.3 and d.scores.practical_value is None
    assert d.search_intent_type == "commercial" and d.suggested_category == "ai-agents"
    assert sch.TopicDecision.model_validate({"search_intent_type": "maybe"}).search_intent_type == ""


def test_the_strategist_sees_the_overlap_evidence_without_the_signal_history() -> None:
    c = candidate_of(claimed(A, "Kubernetes 1.36"), {"overlaps": [{"path": "/blog/k8s-135", "flagged": True}], "site_articles": [{"path": "/blog/a"}]})
    assert c["id"] == A and c["source_url"] == "https://kubernetes.io/blog/x" and c["source"] == "news"
    s = c["signals"]
    assert "history" not in s and "runId" not in s
    assert s["site_overlaps"][0]["path"] == "/blog/k8s-135" and s["search_console"]["outcome"] == "valid" and s["keyword_metrics"][0]["searchVolume"] == 900
    assert c["first_seen"] == "2026-12-06T05:00:00+00:00"


def test_kan160_the_strategist_sees_each_topics_intent_and_which_close_article_asks_the_same() -> None:
    ctx = {"overlaps": [{"path": "/blog/eks-autoscaling", "title": "EKS autoscaling", "similarity": 0.82, "flagged": True}, {"path": "/blog/helm", "title": "How to deploy apps with Helm", "similarity": 0.4}]}
    s = candidate_of(claimed(A, "Karpenter on EKS"), ctx)["signals"]
    assert s["intent"] == {"version": "intent-v2", "intent": "informational", "primary": "karpenter", "products": ["eks", "karpenter"], "versions": []}
    same, other = s["site_overlaps"]
    assert same["intent_overlap"]["overlap"] is True and same["intent_overlap"]["rule"] == "same_intent"
    assert other["intent_overlap"]["overlap"] is False


def test_kan160_rag_overlaps_keep_site_paths_and_real_similarities_only() -> None:
    ctx = {"overlaps": [{"path": "/blog/a/", "similarity": 0.9}, {"path": "/blog/a", "similarity": 0.8}, {"path": "https://evil.example/x", "similarity": 0.99}, {"path": "/blog/b", "similarity": 1.7}, {"path": "/blog/c", "similarity": True}, None]}
    assert rag_overlaps(ctx) == [{"path": "/blog/a", "similarity": 0.9}, {"path": "/blog/b", "similarity": None}, {"path": "/blog/c", "similarity": None}]
    assert rag_overlaps({}) == []


# --- The flow ------------------------------------------------------------------------------------------------------


async def test_claims_reviews_stores_and_starts_scheduling(llm: Any) -> None:
    web = ValidationWeb()
    strat = FakeStrategist(decisions={A: GOOD, B: {"topic_id": B, "verdict": "invalid", "reasons": ["Not technology"]}})
    c = container(llm, web, strat)
    r = await run(c)
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "validated"
    assert web.claims[0]["limit"] == 10 and web.claims[0]["candidateIds"] == []
    by = {x["candidateId"]: x for x in web.stored}
    assert by[A]["outcome"] == "valid" and by[B]["outcome"] == "invalid" and by[C]["outcome"] == "held"
    res = r["outputs"]["result"]
    assert res["valid"] == 1 and res["invalid"] == 1 and res["held"] == 1 and res["failed"] == 0
    assert res["valid_waiting"] == 1
    from app.workflows.catalogue import schedule_after_validation

    assert schedule_after_validation({"outputs": r["outputs"], "inputs": {}}) == {}


async def test_a_person_validating_one_topic_never_schedules(llm: Any) -> None:
    web = ValidationWeb(topics=[claimed(A, "Kubernetes 1.36")])
    c = container(llm, web, FakeStrategist(decisions={A: GOOD}))
    r = await run(c, {"candidate_ids": [A], "actor": "Jithendar"})
    assert web.claims[0]["candidateIds"] == [A]
    from app.workflows.catalogue import schedule_after_validation

    assert schedule_after_validation({"outputs": r["outputs"], "inputs": {"candidate_ids": [A]}}) is None


async def test_a_failed_strategist_call_fails_its_topics_never_lets_them_through(llm: Any) -> None:
    web = ValidationWeb()
    c = container(llm, web, FakeStrategist(fail=StrategistRun("failed", [], "model_access", "cms-primary is not a model LiteLLM knows")))
    r = await run(c)
    assert r["status"] == "succeeded"
    assert {x["outcome"] for x in web.stored} == {"failed"}
    assert all("model_access" in x["error"] for x in web.stored)
    assert r["outputs"]["result"]["valid"] == 0


async def test_a_crash_fails_only_its_batch(llm: Any) -> None:
    topics = [claimed(f"0000000{i}-0000-4000-8000-00000000000{i}", f"Topic {i} about something") for i in range(1, 8)]
    web = ValidationWeb(topics=topics)

    @dataclass
    class FlakyStrategist(FakeStrategist):
        async def __call__(self, ts: list[dict[str, Any]], site: str, existing: list[str], notes: str) -> StrategistRun:
            self.calls.append(ts)
            if len(self.calls) == 1:
                raise RuntimeError("connection reset")
            return StrategistRun("completed", [{"topic_id": t["id"], "verdict": "valid"} for t in ts])

    strat = FlakyStrategist()
    r = await run(container(llm, web, strat))
    assert r["status"] == "succeeded" and len(strat.calls) == 2 and len(strat.calls[0]) == PER_CALL
    outcomes = [x["outcome"] for x in web.stored]
    assert outcomes[:PER_CALL] == ["failed"] * PER_CALL and outcomes[PER_CALL:] == ["valid"] * (len(topics) - PER_CALL)


async def test_the_llm_budget_fails_the_rest_for_now(llm: Any) -> None:
    web = ValidationWeb()
    r = await run(container(llm, web, FakeStrategist(raises=BudgetExceeded("team", "moks-cms budget reached"))))
    assert r["status"] == "succeeded"
    assert {x["outcome"] for x in web.stored} == {"failed"} and all("budget" in x["error"] for x in web.stored)


async def test_nothing_to_validate(llm: Any) -> None:
    web = ValidationWeb(topics=[])
    strat = FakeStrategist()
    r = await run(container(llm, web, strat))
    assert r["outputs"]["outcome"] == "nothing_to_validate" and strat.calls == [] and web.stored == []


def test_the_engine_chain_is_declared() -> None:
    from app.workflows.catalogue import DECLARED, schedule_after_discovery, schedule_after_validation, validate_after_discovery

    by = {d.name: d for d in DECLARED}
    assert [(t.on, sorted(t.when)) for t in by["validate_calendar_topic_flow"].after] == [("find_content_topics_flow", ["succeeded"])]
    # D-309: scheduling also starts after a discovery run that left nothing to validate but valid topics waiting.
    assert [(t.on, sorted(t.when)) for t in by["schedule_topic_flow"].after] == [
        ("validate_calendar_topic_flow", ["succeeded"]),
        ("find_content_topics_flow", ["succeeded"]),
    ]
    assert by["schedule_topic_flow"].credentials == frozenset()  # no model, no moks-rag
    assert validate_after_discovery({"outputs": {"result": {"pending_validation": 0}}}) is None
    assert validate_after_discovery({"outputs": {}}) is None
    assert schedule_after_validation({"outputs": {"result": {"valid_waiting": 0}}, "inputs": {}}) is None
    assert schedule_after_discovery({"outputs": {"result": {"pending_validation": 2, "valid_waiting": 3}}}) is None
    assert schedule_after_discovery({"outputs": {"result": {"valid_waiting": 0}}}) is None



async def test_the_real_editorial_strategist_through_run_agent(llm: Any) -> None:
    """No fake strategist: the Phase 3 agent (editorial_intelligence.strategist) on the primary tier, with a
    deterministic model. Only URLs it was given survive as evidence; a topic it skips is held."""
    import json

    answer = {
        "decisions": [
            {
                "topic_id": A,
                "verdict": "valid",
                "explanation": "A release that changes storage.",
                "improved_title": "Kubernetes 1.36 removes in-tree volume plugins: what to migrate",
                "audience": "Platform engineers",
                "score": 0.8,
                "scores": {"audience_relevance": 0.9, "plausibility": 0.95},
                "evidence": [{"url": "https://kubernetes.io/blog/x", "title": "Release"}, {"url": "https://invented.example.com/stats", "title": "made up"}],
            },
            {"topic_id": B, "verdict": "invalid", "reasons": ["Sports, not technology"]},
        ],
        "summary": "One topic.",
    }
    llm.queue("crew", f"Thought: I now know the final answer\nFinal Answer: {json.dumps(answer)}")
    web = ValidationWeb(topics=[claimed(A, "Kubernetes 1.36 removes in-tree plugins"), claimed(B, "Champions League final", sources=[], sourceUrl=None), claimed(C, "Some rumour", sources=[], sourceUrl=None)])
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert r["status"] == "succeeded", r
    by = {x["candidateId"]: x for x in web.stored}
    assert by[A]["outcome"] == "valid" and by[A]["improvedTitle"].startswith("Kubernetes 1.36 removes")
    assert [e["url"] for e in by[A]["evidence"]] == ["https://kubernetes.io/blog/x"]  # the invented URL is dropped
    assert by[A]["model"]["agent_ref"] == "editorial_intelligence.strategist" and by[A]["model"]["model_alias"]
    assert by[B]["outcome"] == "invalid" and by[C]["outcome"] == "held"  # skipped by the model: held, never dropped
