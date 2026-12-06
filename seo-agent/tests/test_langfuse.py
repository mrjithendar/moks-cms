"""Langfuse tracing (Phase 3): only agent executions and what runs under them are exported, the agent span as the root,
with Langfuse's attributes (type, model, usage, cost, ids) on the exported copy and no prompt or answer text."""

from __future__ import annotations

import base64
import json
from typing import Any

import pytest
from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

from app import tracing
from app.agents import run_agent
from app.agents import schemas as s
from app.langfuse import OTLP_PATH, LangfuseConfig, LangfuseSpanProcessor, langfuse_attributes
from app.tracing import setup_tracing, span
from tests.conftest import settings
from tests.test_agents_runner import NEWS, FakeLiteLLM, decision_json, deps, final, gateway_llm, strategist_input

EXPORTED = InMemorySpanExporter()


@pytest.fixture
def langfuse(monkeypatch: pytest.MonkeyPatch) -> Any:
    """A private provider with only the Langfuse processor, so the session's global provider (test_observability's
    exporter) is never touched: app.tracing asks trace.get_tracer for every span."""
    provider = TracerProvider()
    provider.add_span_processor(LangfuseSpanProcessor(SimpleSpanProcessor(EXPORTED)))
    monkeypatch.setattr(trace, "get_tracer", lambda name, *a, **kw: provider.get_tracer(name))
    EXPORTED.clear()
    yield EXPORTED
    EXPORTED.clear()


def test_config_needs_all_three_settings() -> None:
    assert LangfuseConfig.from_settings(settings()) is None
    assert LangfuseConfig.from_settings(settings(langfuse_host="https://lf.example.com", langfuse_public_key="pk-lf-1")) is None
    cfg = LangfuseConfig.from_settings(settings(langfuse_host="https://lf.example.com/", langfuse_public_key="pk-lf-1", langfuse_secret_key="sk-lf-2"))
    assert cfg is not None and cfg.endpoint == f"https://lf.example.com{OTLP_PATH}" == "https://lf.example.com/api/public/otel/v1/traces"
    h = cfg.headers()
    assert h["Authorization"] == "Basic " + base64.b64encode(b"pk-lf-1:sk-lf-2").decode() and h["x-langfuse-ingestion-version"] == "4"
    assert "sk-lf-2" not in repr(cfg)


def test_setup_tracing_with_langfuse_only(monkeypatch: pytest.MonkeyPatch) -> None:
    providers: list[Any] = []
    monkeypatch.setattr(tracing.trace, "set_tracer_provider", providers.append)
    assert setup_tracing("", "seo-agent") is False and providers == []
    cfg = LangfuseConfig("https://lf.example.com", "pk", "sk")
    assert setup_tracing("", "seo-agent", "1.0", cfg) is True
    (provider,) = providers
    procs = provider._active_span_processor._span_processors
    assert len(procs) == 1 and isinstance(procs[0], LangfuseSpanProcessor)
    assert procs[0].inner.span_exporter._endpoint == "https://lf.example.com/api/public/otel/v1/traces"
    providers.clear()
    assert setup_tracing("http://otel:4318", "seo-agent", "1.0", cfg) is True
    assert len(providers[0]._active_span_processor._span_processors) == 2  # Jaeger and Langfuse side by side


async def test_an_agent_execution_is_exported_as_its_own_langfuse_trace(langfuse: InMemorySpanExporter) -> None:
    server = FakeLiteLLM(final(decision_json([NEWS])))
    with span("http.request"):
        pass  # unrelated: never exported
    with span("flow.editorial.validate", {"run_id": "run-9"}):
        r = await run_agent("strategist", strategist_input(), deps(gateway_llm(server))[0], execution_id="exec-9")
    assert r.ok
    spans = {x.name: x for x in langfuse.get_finished_spans()}
    assert "http.request" not in spans and "flow.editorial.validate" not in spans

    root = spans["agent.editorial_intelligence.strategist"]
    a = dict(root.attributes or {})
    assert root.parent is None  # Langfuse needs the trace's root span; the flow step above it is not sent
    assert a["langfuse.observation.type"] == "agent" and a["langfuse.trace.name"] == "editorial_intelligence.strategist"
    assert a["langfuse.session.id"] == "exec-9"  # no flow run id in this test: the execution is the session
    assert a["langfuse.trace.metadata.execution_id"] == "exec-9" and a["langfuse.trace.metadata.model_alias"] == settings().llm_model
    assert json.loads(a["langfuse.observation.usage_details"])["input"] == 1000 and json.loads(a["langfuse.observation.cost_details"]) == {"total": pytest.approx(0.0042)}

    gen = spans["llm.call"]
    g = dict(gen.attributes or {})
    assert g["langfuse.observation.type"] == "generation" and g["langfuse.observation.model.name"] == "model-behind-alias" and g["gen_ai.request.model"] == settings().llm_model
    assert json.loads(g["langfuse.observation.usage_details"]) == {"input": 1000, "output": 200, "cache_read_input_tokens": 0, "cache_creation_input_tokens": 0, "total": 1200}
    assert gen.parent is not None and gen.context.trace_id == root.context.trace_id
    assert dict(spans["crew.editorial_intelligence"].attributes or {})["langfuse.observation.type"] == "chain"

    # Metadata only: no topic title, prompt or answer text in anything exported.
    dumped = json.dumps([dict(x.attributes or {}) for x in langfuse.get_finished_spans()], default=str)
    assert "Migrating from Ingress" not in dumped and "Gateway API is GA" not in dumped


async def test_a_failed_execution_is_an_error_observation(langfuse: InMemorySpanExporter) -> None:
    server = FakeLiteLLM(status=400, error={"message": "Invalid model name passed in model=cms-vision"})
    inp = s.VisualAuditInput(assets=[s.VisualAsset(name="cover", media_type="image/png", data=b"png")])
    r = await run_agent("visual_auditor", inp, deps(gateway_llm(server))[0])
    assert r.status == "failed"
    root = next(x for x in langfuse.get_finished_spans() if x.name == "agent.visual_quality.visual_auditor")
    a = dict(root.attributes or {})
    assert a["langfuse.observation.level"] == "ERROR" and a["langfuse.observation.status_message"] == "model_access"


def test_attribute_mapping_for_tools_and_tasks() -> None:
    assert langfuse_attributes("tool.vector_search", {}, root=False, error=False) == {"langfuse.observation.type": "tool"}
    assert langfuse_attributes("crew.editorial_intelligence.task.writer", {}, root=False, error=False) == {"langfuse.observation.type": "span"}
    a = langfuse_attributes("agent.visual_quality.visual_auditor", {"crew": "visual_quality", "agent": "visual_auditor", "run_id": "run-1", "agent.cost_usd": 0.5}, root=True, error=True)
    assert a["langfuse.session.id"] == "run-1" and a["langfuse.observation.level"] == "ERROR" and json.loads(a["langfuse.observation.cost_details"]) == {"total": 0.5}
