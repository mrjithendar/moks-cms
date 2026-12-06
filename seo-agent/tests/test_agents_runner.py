"""Phase 3 run_agent: one agent per execution (real CrewAI with a deterministic model, or one vision call), LiteLLM
through a mocked gateway, structured outputs, timeouts and retries, error handling, execution metadata, logs, metrics."""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Any

import httpx
import pytest

from app.agents import AgentBudgetExceeded, AgentDeps, run_agent
from app.agents import schemas as s
from app.index import MemoryRetriever
from app.llm import BudgetExceeded, CallSpec, FakeLlm, MemorySpendStore, UsageLedger
from app.llm_gateway import Gateway, GatewayError, GatewayLlm
from app.metrics import REGISTRY
from app.runs import CURRENT_RUN_ID
from tests.conftest import FakeWebApp, settings

DOC = "https://kubernetes.io/docs/concepts/services-networking/gateway/"
NEWS = "https://news.example.com/gateway-api-ga"
PNG = b"\x89PNG\r\n\x1a\nfake-image"


def strategist_input() -> s.StrategistInput:
    return s.StrategistInput(
        topics=[
            s.TopicCandidate(id="t1", title="Migrating from Ingress to Gateway API", source="news", source_url=NEWS, keywords=["gateway api migration"], signals={"gsc_impressions": 1200, "news_source_count": 4}, first_seen="2026-12-05T08:00:00Z"),
            s.TopicCandidate(id="t2", title="Kubernetes is deprecated", source="x"),
        ],
        site_context="Engineering blog for platform engineers.",
    )


def decision_json(evidence: list[str]) -> str:
    return json.dumps(
        {
            "decisions": [
                {
                    "topic_id": "t1",
                    "verdict": "valid",
                    "reasons": ["Gateway API is GA and readers search for the migration."],
                    "angle": "A step-by-step migration with the traps.",
                    "target_keyword": "gateway api migration",
                    "score": 0.82,
                    "scores": {"relevance": 0.9, "freshness": 0.8, "search_intent": 0.85, "seo_opportunity": 0.7},
                    "evidence": [{"url": u, "title": "source", "note": "checked"} for u in evidence],
                },
            ],
            "summary": "One strong topic.",
        }
    )


def final(answer: str) -> str:
    return f"Thought: I now know the final answer\nFinal Answer: {answer}"


def deps(llm: Any, web: FakeWebApp | None = None, **kw: Any) -> tuple[AgentDeps, list[float]]:
    slept: list[float] = []

    async def no_sleep(seconds: float) -> None:
        slept.append(seconds)

    return AgentDeps(settings(**kw), llm, web or FakeWebApp(), MemoryRetriever(), sleep=no_sleep), slept


def fake() -> FakeLlm:
    return FakeLlm(UsageLedger(MemorySpendStore()))


def metric(name: str, **labels: str) -> float:
    return REGISTRY.get_sample_value(name, labels) or 0.0


# --- a crew agent: real CrewAI, deterministic model -------------------------------------------------------------------


async def test_strategist_runs_as_one_crewai_agent_with_a_real_tool_call() -> None:
    web = FakeWebApp(docs={DOC: "<main><h1>Gateway API</h1><p>Gateway API is generally available.</p></main>"})
    llm = fake()
    llm.queue("crew", f'Thought: Check the docs.\nAction: fetch_allowlisted_docs\nAction Input: {{"input": "{DOC}"}}', final(decision_json([NEWS, DOC, "https://invented.example.com/stats"])))
    d, _ = deps(llm, web)
    before = metric("seo_agent_runs_total", crew="editorial_intelligence", agent="strategist", status="completed")
    token = CURRENT_RUN_ID.set("run-123")
    try:
        r = await run_agent("strategist", strategist_input(), d, execution_id="exec-1")
    finally:
        CURRENT_RUN_ID.reset(token)

    assert r.ok and r.error is None and isinstance(r.output, s.StrategistOutput)
    t1, t2 = r.output.decisions
    assert (t1.topic_id, t1.verdict, t1.scores.relevance) == ("t1", "valid", 0.9)
    assert [e.url for e in t1.evidence] == [NEWS, DOC]  # the invented URL was never given or fetched
    assert (t2.topic_id, t2.verdict) == ("t2", "held")  # the model skipped it: held, never silently dropped

    m = r.metadata
    primary = d.settings.llm_model  # the primary tier is the service's default alias
    assert (m.execution_id, m.run_id, m.crew, m.agent, m.agent_ref, m.model_alias, m.mode) == ("exec-1", "run-123", "editorial_intelligence", "strategist", "editorial_intelligence.strategist", primary, "crew")
    assert (m.status, m.attempts, m.llm_calls) == ("completed", 1, 2)
    assert (m.input_tokens, m.output_tokens, m.total_tokens) == (2400, 600, 3000) and m.cost_usd == pytest.approx(0.0108)
    assert m.tool_calls == ["fetch_allowlisted_docs"] and m.duration_ms >= 0 and m.started_at <= m.finished_at
    # Every call asked LiteLLM for the tier alias and is attributed to the agent and the run.
    assert {c.model for c in llm.calls} == {primary} and {c.agent for c in llm.calls} == {"strategist"} and {c.run_id for c in llm.calls} == {"run-123"}
    assert metric("seo_agent_runs_total", crew="editorial_intelligence", agent="strategist", status="completed") == before + 1


async def test_skills_reach_the_agent_by_its_crew_key_only() -> None:
    web = FakeWebApp()
    web.skills = [
        {"name": "freshness-rule", "description": "Research", "instructions": "Judge freshness from first_seen.", "agents": ["editorial_intelligence.strategist"]},
        {"name": "query-rule", "description": "SEO", "instructions": "Prefer queries with impressions.", "agents": ["editorial_intelligence.*"]},
        {"name": "old-writer", "description": "Old", "instructions": "OLD CREW ONLY.", "agents": ["editorial.writer", "editorial.strategist"]},
    ]
    llm = fake()
    llm.queue("crew", final(decision_json([NEWS])))
    r = await run_agent("strategist", strategist_input(), deps(llm, web)[0])
    # The skill registry's skills for the Editorial Strategist (D-177) first, then the admin's (D-96).
    assert r.metadata.skills == sorted(["content-research@1.0.0", "seo-content-optimization@1.0.0", "freshness-rule@v1", "query-rule@v1"])
    system = "\n".join(llm.calls[0].cached_system)
    assert "Judge freshness from first_seen." in system and "OLD CREW ONLY." not in system
    assert '<skill name="content-research">' in system and '<skill name="seo-content-optimization">' in system


async def test_a_dict_payload_is_validated_and_a_bad_one_fails_before_any_model_call() -> None:
    llm = fake()
    r = await run_agent("strategist", {"topics": []}, deps(llm)[0])
    assert r.status == "failed" and r.output is None and r.error is not None
    assert (r.error.code, r.error.retryable, r.metadata.attempts, llm.calls) == ("bad_input", False, 0, [])


async def test_crew_agent_wall_clock_is_a_timeout() -> None:
    llm = fake()
    llm.queue("crew", final(decision_json([])))
    orig = llm.text

    async def slow(spec: CallSpec) -> Any:
        await asyncio.sleep(3)
        return await orig(spec)

    llm.text = slow  # type: ignore[method-assign]
    r = await run_agent("strategist", strategist_input(), deps(llm)[0], timeout_s=1, retries=0)
    assert r.status == "failed" and r.error is not None and (r.error.code, r.error.retryable) == ("timeout", True)
    assert "wall-clock" in r.error.message and r.metadata.attempts == 1


async def test_a_litellm_outage_in_a_crew_is_retried_then_reported() -> None:
    llm = fake()
    llm.queue("crew", *[GatewayError("LiteLLM: upstream unavailable (HTTP 503)", status=503, retryable=True)] * 12)
    r = await run_agent("seo_strategist", s.SeoStrategistInput(title="Gateway API"), deps(llm)[0])
    assert r.status == "failed" and r.error is not None and (r.error.code, r.error.retryable) == ("unavailable", True)
    assert r.metadata.attempts == 2  # one retry by default (CMS_AGENT_RETRIES changes it)


async def test_a_budget_refusal_raises_so_the_flow_pauses() -> None:
    llm = fake()
    llm.queue("crew", *[BudgetExceeded("litellm_team", "LiteLLM refused the call: the team budget is used up.")] * 10)
    with pytest.raises(AgentBudgetExceeded) as e:
        await run_agent("strategist", strategist_input(), deps(llm)[0])
    assert isinstance(e.value, BudgetExceeded) and e.value.scope == "litellm_team"
    assert e.value.metadata.status == "budget" and e.value.metadata.attempts == 1


# --- LiteLLM through a mocked gateway -----------------------------------------------------------------------------------


class FakeLiteLLM:
    """LiteLLM's Chat Completions endpoint: records each request, answers the queued contents."""

    def __init__(self, *answers: str, status: int = 200, error: dict[str, Any] | None = None):
        self.answers = list(answers)
        self.requests: list[httpx.Request] = []
        self.status, self.error = status, error

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.status >= 400:
            return httpx.Response(self.status, json={"error": self.error or {"message": "error"}})
        content = self.answers.pop(0)
        return httpx.Response(
            200,
            json={"id": f"chatcmpl-{len(self.requests)}", "choices": [{"message": {"role": "assistant", "content": content}, "finish_reason": "stop"}], "usage": {"prompt_tokens": 1000, "completion_tokens": 200}},
            headers={"x-litellm-response-cost": "0.0042", "x-litellm-model-name": "some-provider/model-behind-alias"},
        )

    def bodies(self) -> list[dict[str, Any]]:
        return [json.loads(r.content) for r in self.requests]


def gateway_llm(server: FakeLiteLLM, **gw: Any) -> GatewayLlm:
    async def no_sleep(_s: float) -> None:
        return None

    g = Gateway(**{"base_url": "http://litellm.test/v1", "api_key": "sk-agent-key", **gw})
    return GatewayLlm(g, UsageLedger(MemorySpendStore()), client=httpx.AsyncClient(transport=httpx.MockTransport(server.handler)), sleep=no_sleep)


async def test_a_crew_agent_calls_litellm_by_alias() -> None:
    answer = {"seo_title": "Gateway API migration guide", "meta_description": "How to move from Ingress to Gateway API.", "search_intent": "informational", "internal_links": [{"target_path": "/blog/ingress-tls", "anchor": "ingress TLS"}]}
    server = FakeLiteLLM(final(json.dumps(answer)))
    r = await run_agent("seo_strategist", s.SeoStrategistInput(title="Gateway API", existing_paths=["/blog/ingress-tls"]), deps(gateway_llm(server))[0])

    assert r.ok and isinstance(r.output, s.SeoStrategistOutput) and r.output.seo_title == "Gateway API migration guide"
    (req,) = server.requests
    body = server.bodies()[0]
    assert str(req.url) == "http://litellm.test/v1/chat/completions" and req.headers["authorization"] == "Bearer sk-agent-key"
    assert body["model"] == settings().llm_model_fast and body["metadata"]["purpose"] == "crew"
    assert "sk-agent-key" not in json.dumps(body)
    m = r.metadata
    assert m.models == ["model-behind-alias"] and m.cost_usd == pytest.approx(0.0042) and (m.input_tokens, m.output_tokens) == (1000, 200)


async def test_the_visual_auditor_sends_its_images_to_the_vision_alias() -> None:
    answer = {"audits": [{"name": "cover", "verdict": "pass", "score": 0.9, "alt_text_ok": True}], "summary": "Fine."}
    server = FakeLiteLLM(json.dumps(answer))
    inp = s.VisualAuditInput(assets=[s.VisualAsset(name="cover", media_type="image/png", data=PNG, purpose="featured", alt_text="A gateway"), s.VisualAsset(name="diagram", media_type="image/png", data=PNG, purpose="diagram")], article_title="Gateway API")
    r = await run_agent("visual_auditor", inp, deps(gateway_llm(server))[0])

    assert r.ok and isinstance(r.output, s.VisualAuditOutput)
    assert [(a.name, a.verdict) for a in r.output.audits] == [("cover", "pass"), ("diagram", "fix")]  # one audit per image
    body = server.bodies()[0]
    assert body["model"] == settings().llm_model and body["response_format"]["type"] == "json_schema"  # vision tier: the default alias
    content = body["messages"][-1]["content"]
    images = [c for c in content if c["type"] == "image_url"]
    assert len(images) == 2 and images[0]["image_url"]["url"].startswith("data:image/png;base64,")
    assert r.metadata.mode == "vision" and r.metadata.llm_calls == 1 and r.metadata.tool_calls == []


async def test_litellm_refusing_the_alias_is_not_retried() -> None:
    server = FakeLiteLLM(status=400, error={"message": "Invalid model name passed in model=cms-vision", "type": "invalid_request_error"})
    inp = s.VisualAuditInput(assets=[s.VisualAsset(name="cover", media_type="image/png", data=PNG)])
    r = await run_agent("visual_auditor", inp, deps(gateway_llm(server))[0], retries=3)
    assert r.status == "failed" and r.error is not None and (r.error.code, r.error.retryable) == ("model_access", False)
    assert r.metadata.attempts == 1 and len(server.requests) == 1


async def test_litellm_not_configured() -> None:
    server = FakeLiteLLM()
    inp = s.VisualAuditInput(assets=[s.VisualAsset(name="cover", media_type="image/png", data=PNG)])
    r = await run_agent("visual_auditor", inp, deps(gateway_llm(server, base_url="", api_key=""))[0])
    assert r.status == "failed" and r.error is not None and r.error.code == "not_configured" and server.requests == []


# --- timeouts, retries, errors (vision path: one call per attempt) -----------------------------------------------------


class ScriptedVision:
    """An Llm for the vision path: each structured() call takes the next step (seconds to wait, then a dict or an
    exception)."""

    def __init__(self, *steps: tuple[float, Any]):
        self.steps = list(steps)
        self.calls = 0
        self.ledger = UsageLedger(MemorySpendStore())
        self.inner = FakeLlm(self.ledger)

    async def structured(self, spec: CallSpec, schema: Any) -> Any:
        self.calls += 1
        wait, item = self.steps.pop(0)
        await asyncio.sleep(wait)
        self.inner.queue(spec.purpose, item)
        return await self.inner.structured(spec, schema)

    async def text(self, spec: CallSpec) -> Any:
        raise AssertionError("not used")

    def stream(self, spec: CallSpec) -> Any:
        raise AssertionError("not used")


GOOD = {"audits": [{"name": "cover", "verdict": "pass"}]}


def vision_input() -> s.VisualAuditInput:
    return s.VisualAuditInput(assets=[s.VisualAsset(name="cover", media_type="image/png", data=PNG)])


async def test_a_timeout_is_retried_with_backoff_and_can_succeed() -> None:
    llm = ScriptedVision((5, GOOD), (0, GOOD))
    d, slept = deps(llm)
    r = await run_agent("visual_auditor", vision_input(), d, timeout_s=1)
    assert r.ok and r.metadata.attempts == 2 and llm.calls == 2 and slept == [1.0]


async def test_timeouts_and_retries_come_from_the_agent_settings() -> None:
    llm = ScriptedVision((5, GOOD), (5, GOOD))
    d, slept = deps(llm, agent_timeouts={"visual_quality.visual_auditor": 1}, agent_retries={"visual_quality.visual_auditor": 0})
    r = await run_agent("visual_auditor", vision_input(), d)
    assert r.status == "failed" and r.error is not None and r.error.code == "timeout" and r.metadata.attempts == 1 and slept == []


async def test_an_answer_that_misses_the_schema_is_retried() -> None:
    llm = ScriptedVision((0, {"audits": "not a list"}), (0, GOOD))
    r = await run_agent("visual_auditor", vision_input(), deps(llm)[0])
    assert r.ok and r.metadata.attempts == 2 and r.metadata.llm_calls == 2  # the rejected answer's tokens still count


async def test_a_wrong_answer_twice_is_an_invalid_output_error() -> None:
    llm = ScriptedVision((0, {"audits": 3}), (0, {"audits": 3}))
    r = await run_agent("visual_auditor", vision_input(), deps(llm)[0])
    assert r.status == "failed" and r.error is not None and r.error.code == "invalid_output" and r.metadata.attempts == 2


async def test_cancellation_propagates() -> None:
    llm = ScriptedVision((30, GOOD))
    task = asyncio.create_task(run_agent("visual_auditor", vision_input(), deps(llm)[0], timeout_s=60))
    await asyncio.sleep(0.05)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task


async def test_the_finished_line_names_the_execution(caplog: pytest.LogCaptureFixture) -> None:
    llm = ScriptedVision((0, GOOD))
    caplog.set_level(logging.INFO, logger="seo_agent.agents")
    r = await run_agent("visual_auditor", vision_input(), deps(llm)[0], execution_id="exec-log")
    (rec,) = [x for x in caplog.records if getattr(x, "event", None) == "agent_finished"]
    assert rec.execution_id == "exec-log" and rec.agent_ref == "visual_quality.visual_auditor" and rec.model_alias == settings().llm_model  # type: ignore[attr-defined]
    assert rec.status == "completed" and rec.total_tokens == r.metadata.total_tokens  # type: ignore[attr-defined]
    assert rec.getMessage().startswith("Visual Auditor (visual_quality.visual_auditor) completed in ")


async def test_a_failure_is_logged_as_a_warning_with_its_code(caplog: pytest.LogCaptureFixture) -> None:
    llm = ScriptedVision((0, {"audits": 3}))
    caplog.set_level(logging.INFO, logger="seo_agent.agents")
    r = await run_agent("visual_auditor", vision_input(), deps(llm)[0], retries=0)
    (rec,) = [x for x in caplog.records if getattr(x, "event", None) == "agent_finished"]
    assert rec.levelno == logging.WARNING and rec.error_code == "invalid_output" and r.metadata.status == "failed"  # type: ignore[attr-defined]
