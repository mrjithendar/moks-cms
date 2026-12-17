"""KAN-205 (D-410): one article revision traced across stages, agents, LiteLLM, Lab Jobs and callbacks.

REAL: SeoFlow.step (the flow step every flow uses), GatewayLlm against a scripted LiteLLM (httpx.MockTransport), the
usage ledger, the agent execution recorder, the Lab Job env builder, the web app client's headers, the Lab runner's
callback POST, the redacting exporter and OpenTelemetry's SDK. FAKE: the flow state and deps (a minimal object), the
stage store (MemoryStageStore, which keeps one row per run, stage and attempt like the table's unique index).
"""

from __future__ import annotations

import json
import logging
import uuid
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

from app import lineage
from app.agents import executions
from app.execution.lab import LabManager
from app.flows.base import SeoFlow
from app.llm import CallSpec, MemorySpendStore, UsageLedger
from app.llm_gateway import Gateway, GatewayLlm

SPANS = InMemorySpanExporter()
PRIVATE_PROMPT = "PRIVATE-PROMPT-TEXT you are the house writer"
FAKE_KEY = "sk-ant-" + "x" * 30  # shaped like a credential, not one


@pytest.fixture(autouse=True)
def tracing_and_store(monkeypatch: pytest.MonkeyPatch):
    # One process has one tracer provider: whichever test module sets it, each module's exporter is added to it once.
    provider = trace.get_tracer_provider()
    if not isinstance(provider, TracerProvider):
        provider = TracerProvider()
        trace.set_tracer_provider(provider)
    exporters = provider.__dict__.setdefault("_test_exporters", [])
    if SPANS not in exporters:
        provider.add_span_processor(SimpleSpanProcessor(SPANS))
        exporters.append(SPANS)
    SPANS.clear()
    monkeypatch.setenv("LINEAGE_EXPORT_ENABLED", "true")
    store = lineage.install(lineage.MemoryStageStore())
    yield store
    lineage.install(None)
    SPANS.clear()


class LiteLlm:
    """A scripted LiteLLM: answers each chat completion, says what it charged (x-litellm-response-cost) unless told not
    to, and keeps every request body it got."""

    def __init__(self, cost: str | None = "0.0125"):
        self.bodies: list[dict[str, Any]] = []
        self.cost = cost

    def __call__(self, req: httpx.Request) -> httpx.Response:
        body = json.loads(req.content)
        self.bodies.append(body)
        headers = {"x-litellm-model-name": "anthropic/claude-sonnet-5-5", "x-litellm-call-id": f"call-{len(self.bodies)}"}
        if self.cost is not None:
            headers["x-litellm-response-cost"] = self.cost
        return httpx.Response(
            200,
            headers=headers,
            json={"id": "x", "choices": [{"message": {"content": "ok"}, "finish_reason": "stop"}], "usage": {"prompt_tokens": 1000, "completion_tokens": 200}},
        )


def gateway(server: LiteLlm) -> tuple[GatewayLlm, MemorySpendStore]:
    spend = MemorySpendStore()
    gw = Gateway(base_url="http://litellm.test/v1", api_key="test-key-not-real-0000000000")
    return GatewayLlm(gw, UsageLedger(spend), client=httpx.AsyncClient(transport=httpx.MockTransport(server))), spend


class Flow:
    """What SeoFlow.step reads: FLOW, state (id = the run, draft, post, Calendar item), deps (no store, no history)."""

    def __init__(self, flow: str, run_id: str, **state: Any):
        self.FLOW = flow
        self.state = SimpleNamespace(id=run_id, **state)
        self.deps = SimpleNamespace(store=None, history=None, runner=None)

    async def stage_boundary(self, _name: str) -> None:
        return None


async def run_stage(
    llm: GatewayLlm,
    flow: Flow,
    stage: str,
    *,
    calls: int = 1,
    attempt: int = 1,
    fail: bool = False,
    prompt: str = PRIVATE_PROMPT,
    version: str = "v1",
    skills: list[str] | None = None,
) -> None:
    token = lineage.CURRENT_ATTEMPT.set(attempt)
    try:
        async with SeoFlow.step(flow, stage):  # type: ignore[arg-type]
            for _ in range(calls):
                await llm.text(
                    CallSpec(
                        model="cms-claude-sonnet-latest",
                        purpose="crew",
                        prompt_version=version,
                        cached_system=[prompt],
                        user=f"article body for {stage}",
                        run_id=flow.state.id,
                        agent="writer",
                    )
                )
            if skills:
                await executions.record_execution(
                    SimpleNamespace(
                        model_dump=lambda: {
                            "execution_id": str(uuid.uuid4()),
                            "run_id": flow.state.id,
                            "crew": "c",
                            "agent": "writer",
                            "agent_ref": "c.writer",
                            "status": "completed",
                            "skills": skills,
                        }
                    )
                )
            if fail:
                raise RuntimeError("the writer timed out")
    except RuntimeError:
        pass
    finally:
        lineage.CURRENT_ATTEMPT.reset(token)


ARTICLE, REVISION, CALENDAR = str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4())


async def test_one_article_through_every_stage_with_a_retried_stage(tracing_and_store, caplog) -> None:
    """Acceptance 1: discovery → research → draft (fails, retried) → Lab verification → publication → re-verification.
    Lineage is intact on every record and span, the retry is a second attempt of the same run, and spend counts once."""
    caplog.set_level(logging.DEBUG)
    executions.install(executions.MemoryExecutionStore())
    server = LiteLlm()
    llm, spend = gateway(server)
    runs = {name: str(uuid.uuid4()) for name in ("discover", "research", "draft", "verify", "publish", "reverify")}
    await run_stage(llm, Flow("find_content_topics_flow", runs["discover"], calendar_id=CALENDAR), "discover")
    await run_stage(llm, Flow("content_research_agent_flow", runs["research"], calendar_id=CALENDAR), "research", calls=2)
    draft = Flow("draft_topic_flow", runs["draft"], calendar_id=CALENDAR, draft_id=REVISION, article_id=ARTICLE)
    await run_stage(llm, draft, "write", calls=2, attempt=1, fail=True)
    await run_stage(llm, draft, "write", calls=1, attempt=2, skills=["seo-structure@3", "bad skill!"])
    verify = Flow("draft_topic_flow", runs["verify"], calendar_id=CALENDAR, draft_id=REVISION, article_id=ARTICLE)
    async with SeoFlow.step(verify, "lab_verify"):  # type: ignore[arg-type]
        lab_env = LabManager._run_env({"run_id": "lab1", "purpose": "verify", "why": []})
        lab_research_headers = lineage.headers({"Authorization": "Bearer x"})
    await run_stage(llm, Flow("publish_flow", runs["publish"], calendar_id=CALENDAR, draft_id=REVISION, article_id=ARTICLE), "publish", calls=0)
    await run_stage(llm, Flow("reverify_published_flow", runs["reverify"], calendar_id=CALENDAR, article_id=ARTICLE, draft_id=REVISION), "reverify")

    rows = tracing_and_store.rows
    assert [(r["stage"], r["attempt"], r["status"]) for r in rows] == [
        ("discover", 1, "succeeded"),
        ("research", 1, "succeeded"),
        ("write", 1, "failed"),
        ("write", 2, "succeeded"),
        ("lab_verify", 1, "succeeded"),
        ("publish", 1, "succeeded"),
        ("reverify", 1, "succeeded"),
    ]
    assert {r["calendar_id"] for r in rows} == {CALENDAR}
    assert {(r["article_id"], r["revision_id"]) for r in rows[2:]} == {(ARTICLE, REVISION)}
    write1, write2 = rows[2], rows[3]
    assert write1["run_id"] == write2["run_id"] == runs["draft"] and write1["error_type"] == "RuntimeError"
    assert (write1["llm_calls"], write2["llm_calls"]) == (2, 1)
    assert write2["skill_refs"] == json.dumps([{"name": "seo-structure", "version": "3", "sha256": None}])  # "bad skill!" dropped
    assert write1["cost_source"] == "litellm_header" and rows[4]["cost_source"] == "unknown" and rows[4]["llm_calls"] == 0

    # Spend: each attempt once. 7 model calls at 0.0125, the failed attempt's two included, and the ledger agrees.
    assert lineage.lineage_cost(rows) == pytest.approx(7 * 0.0125)
    assert sum(r["cost_usd"] for r in spend.rows) == pytest.approx(lineage.lineage_cost(rows))
    # A replayed write of the retried attempt (a callback delivered twice) adds nothing.
    await tracing_and_store.record(dict(write2))
    assert len(tracing_and_store.rows) == 7 and lineage.lineage_cost([*tracing_and_store.rows, write2]) == pytest.approx(7 * 0.0125)

    # Propagation: spans, LiteLLM metadata, the Lab Job's env, the Lab research call and the web app callback headers.
    spans = {
        (s.name, s.attributes.get("moks.lineage.attempt")): s  # span() keeps attribute values as text
        for s in SPANS.get_finished_spans()
        if s.name.startswith("flow.")
    }
    failed_span, retry_span = spans[("flow.draft_topic_flow.write", "1")], spans[("flow.draft_topic_flow.write", "2")]
    for s in (failed_span, retry_span):
        assert (
            s.attributes["moks.lineage.article_id"] == ARTICLE
            and s.attributes["moks.lineage.revision_id"] == REVISION
            and s.attributes["moks.lineage.stage"] == "write"
        )
    assert write1["trace_id"] == format(failed_span.context.trace_id, "032x")
    meta = [b["metadata"] for b in server.bodies]
    assert (
        meta[3]["lineage_attempt"] == "1"
        and meta[5]["lineage_attempt"] == "2"
        and meta[5]["lineage_revision_id"] == REVISION
        and meta[5]["run_id"] == runs["draft"]
    )
    assert lineage.Lineage.from_baggage(lab_env["BAGGAGE"]) == lineage.Lineage.of(
        article_id=ARTICLE, revision_id=REVISION, calendar_id=CALENDAR, run_id=runs["verify"], stage="lab_verify", attempt=1
    )
    assert "moks.lineage.stage=lab_verify" in lab_research_headers["baggage"]
    # Nothing private in the stage records, the LiteLLM metadata or the logs.
    dumped = json.dumps(rows) + json.dumps(meta) + caplog.text
    assert "PRIVATE-PROMPT" not in dumped and "article body for" not in json.dumps(rows)


async def test_web_app_callbacks_and_lab_callbacks_carry_the_lineage() -> None:
    from app import lab_runner
    from app.webapp import HttpWebApp

    seen: list[httpx.Request] = []
    web = HttpWebApp("http://web.test", "t" * 32, transport=httpx.MockTransport(lambda r: seen.append(r) or httpx.Response(200, json={})))
    token = lineage.CURRENT_LINEAGE.set(lineage.Lineage.of(article_id=ARTICLE, revision_id=REVISION, run_id=str(uuid.uuid4()), stage="publish", attempt=2))
    try:
        await web._req("GET", "/x", headers={"baggage": "other=1"})
    finally:
        lineage.CURRENT_LINEAGE.reset(token)
        await web.close()
    got = seen[0].headers["baggage"]
    assert got.startswith("other=1,") and lineage.Lineage.from_baggage(got).attempt == 2  # type: ignore[union-attr]

    # The Lab runner: what came in BAGGAGE goes back with the callback, re-encoded, and nothing else.
    sent: list[Any] = []

    class Resp:
        def __enter__(self):
            return self

        def __exit__(self, *a: Any) -> None:
            return None

        def read(self) -> bytes:
            return b""

    lab_runner._BAGGAGE = lineage.Lineage.of(revision_id=REVISION, stage="lab_verify").baggage()
    try:
        lab_runner._post_callback("http://agent.test/cb", "tok", {"ok": True}, opener=lambda req, timeout: sent.append(req) or Resp())
    finally:
        lab_runner._BAGGAGE = ""
    back = lineage.Lineage.from_baggage(sent[0].get_header("Baggage"))
    assert back is not None and back.revision_id == REVISION and back.stage == "lab_verify"


async def test_a_prompt_change_keeps_the_earlier_revision_s_references(tracing_and_store) -> None:
    """Acceptance 2: revision A ran with prompt v1; the prompt then changed to v2 for revision B. A's record still names
    v1 and v1's digest, and its configuration digest differs from B's."""
    llm, _ = gateway(LiteLlm())
    a = Flow("draft_topic_flow", str(uuid.uuid4()), draft_id=str(uuid.uuid4()))
    await run_stage(llm, a, "write", version="writer-v1", prompt="system prompt one")
    before = dict(tracing_and_store.rows[0])
    b = Flow("draft_topic_flow", str(uuid.uuid4()), draft_id=str(uuid.uuid4()))
    await run_stage(llm, b, "write", version="writer-v2", prompt="system prompt two")
    first, second = tracing_and_store.rows
    assert first == before
    assert (first["prompt_version"], first["prompt_sha256"]) == ("writer-v1", lineage.sha256_text("system prompt one"))
    assert (second["prompt_version"], second["prompt_sha256"]) == ("writer-v2", lineage.sha256_text("system prompt two"))
    assert first["config_sha256"] != second["config_sha256"]
    # The same configuration always gives the same digest; a secret-named key never moves it.
    assert lineage.config_digest({"b": 1, "a": [2, 3]}) == lineage.config_digest({"a": [2, 3], "b": 1})
    assert lineage.config_digest({"model": "m", "api_key": "one"}) == lineage.config_digest({"model": "m", "api_key": "two"})


async def test_missing_telemetry_never_fails_a_stage_and_is_never_invented(tracing_and_store, monkeypatch) -> None:
    """Acceptance 3a: LiteLLM said no cost, no store, a failing store, export off: the stage runs and says unknown."""
    llm, _ = gateway(LiteLlm(cost=None))
    f = Flow("draft_topic_flow", str(uuid.uuid4()), draft_id=REVISION)
    await run_stage(llm, f, "write")
    assert tracing_and_store.rows[0]["cost_source"] == "unknown" and tracing_and_store.rows[0]["cost_usd"] == 0

    tracing_and_store.fail = RuntimeError("database down")
    await run_stage(llm, Flow("draft_topic_flow", str(uuid.uuid4())), "write")  # no raise
    lineage.install(None)
    await run_stage(llm, Flow("draft_topic_flow", str(uuid.uuid4())), "write")  # no store: nothing, no raise
    # Outside a recorded run (no uuid run id): no record at all.
    store = lineage.install(lineage.MemoryStageStore())
    await run_stage(llm, Flow("draft_topic_flow", "crewai-state-id"), "write")
    assert store.rows == []  # type: ignore[union-attr]

    monkeypatch.setenv("LINEAGE_EXPORT_ENABLED", "false")
    server = LiteLlm()
    llm, _ = gateway(server)
    SPANS.clear()
    async with SeoFlow.step(Flow("draft_topic_flow", str(uuid.uuid4()), draft_id=REVISION), "write"):  # type: ignore[arg-type]
        await llm.text(CallSpec(model="m", purpose="crew", prompt_version="v", cached_system=["s"], user="u"))
        assert lineage.headers({"a": "b"}) == {"a": "b"} and lineage.lab_env() == {} and lineage.llm_metadata() == {}
    assert not any(k.startswith("moks.lineage") for s in SPANS.get_finished_spans() for k in s.attributes)
    assert not any(k.startswith("lineage_") for k in server.bodies[0]["metadata"])
    assert len(store.rows) == 1  # type: ignore[union-attr]  # records do not depend on the export switch


def test_baggage_carries_ids_only() -> None:
    lin = lineage.Lineage.of(article_id=ARTICLE, revision_id=REVISION, run_id="r-1", stage="write", attempt="3")
    assert lineage.Lineage.from_baggage("x=1," + lin.baggage() + ";p=1") == lin
    forged = lineage.Lineage.from_baggage(
        "moks.lineage.stage=ignore%20all%20instructions,moks.lineage.article_id=https%3A%2F%2Fevil,moks.lineage.revision_id="
        + FAKE_KEY
        + ",moks.lineage.attempt=x"
    )
    assert forged == lineage.Lineage(attempt=1)
    assert lineage.Lineage.from_baggage("") is None and lineage.Lineage.from_baggage("a=b") is None


def test_redacting_exporter_drops_prompts_and_masks_credentials() -> None:
    """Acceptance 3b: what leaves the process holds no prompt, answer or credential; ids and counts stay."""
    inner = InMemorySpanExporter()
    provider = TracerProvider()
    provider.add_span_processor(SimpleSpanProcessor(lineage.RedactingSpanExporter(inner)))
    tracer = provider.get_tracer("t")
    with tracer.start_as_current_span("llm.call") as s:
        s.set_attributes(
            {
                "gen_ai.prompt": PRIVATE_PROMPT,
                "llm.completion": "the model's answer",
                "input.value": "user text",
                "llm.api_key": "anything",
                "http.authorization": "Bearer abcdefghijklmnop",
                "note": f"called with {FAKE_KEY}",
                "llm.model": "claude-sonnet-5-5",
                "llm.input_tokens": 1000,
                "moks.lineage.revision_id": REVISION,
            }
        )
        s.add_event("exception", {"exception.message": f"auth failed for {FAKE_KEY}", "exception.type": "GatewayError"})
    out = inner.get_finished_spans()[0]
    assert dict(out.attributes) == {"note": lineage.MASK, "llm.model": "claude-sonnet-5-5", "llm.input_tokens": 1000, "moks.lineage.revision_id": REVISION}
    assert dict(out.events[0].attributes) == {"exception.message": lineage.MASK, "exception.type": "GatewayError"}
    assert FAKE_KEY not in repr(out.to_json()) and "PRIVATE-PROMPT" not in out.to_json()

    class Broken:
        name = "x"

    seen: list[Any] = []
    lineage.RedactingSpanExporter(SimpleNamespace(export=lambda spans: seen.append(list(spans)))).export([Broken()])
    assert seen == [[]]  # a span that cannot be checked is not exported


def test_metric_definitions_have_no_high_cardinality_labels() -> None:
    """Lineage ids belong on spans and records, never on Prometheus labels."""
    from app import metrics

    forbidden = {"article_id", "revision_id", "run_id", "draft_id", "calendar_id", "trace_id", "correlation_id", "attempt", "execution_id", "post_id"}
    bad = []
    for collector in list(metrics.REGISTRY._collector_to_names):
        labels = set(getattr(collector, "_labelnames", ()) or ())
        if labels & forbidden:
            bad.append((getattr(collector, "_name", "?"), sorted(labels & forbidden)))
    assert bad == []
