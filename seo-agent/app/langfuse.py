"""Langfuse tracing for agent and crew executions (Phase 3), over OpenTelemetry. No Langfuse SDK.

Off unless LANGFUSE_HOST, LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY are all set (Langfuse is documented as an option
and not deployed, D-51). When on, `setup_tracing` adds one more span processor beside the OTLP one that feeds Jaeger:

- what it sends: each specialized agent execution (`agent.<crew>.<agent>`, app/agents/runner.py) with everything under
  it: crew and task spans, tool calls and each LiteLLM call (`llm.call`). Every other span (HTTP, flow steps, the
  older crews outside an agent execution) stays out;
- the agent span goes as the root of its Langfuse trace (Langfuse needs the root span; the flow step above it is not
  sent), named "<crew>.<agent>", with the run as the session;
- the Langfuse attributes are added to the exported copy only, so Jaeger sees the spans unchanged: observation type
  (agent, chain, tool, generation), model, token usage and cost (as LiteLLM reported it), execution id, crew, agent and
  model alias;
- metadata only: no prompt, answer, article text or tool output is ever exported (the spans never carry them).

Endpoint: <LANGFUSE_HOST>/api/public/otel/v1/traces with Basic auth (public key:secret key) and
x-langfuse-ingestion-version 4 (without it Langfuse may delay OTel data by minutes).
"""

from __future__ import annotations

import base64
import json
import threading
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

from opentelemetry.context import Context
from opentelemetry.sdk.trace import ReadableSpan, Span, SpanProcessor
from opentelemetry.sdk.trace.export import BatchSpanProcessor, SpanExporter
from opentelemetry.trace import StatusCode

ROOT_PREFIX = "agent."
OTLP_PATH = "/api/public/otel/v1/traces"


@dataclass(frozen=True)
class LangfuseConfig:
    host: str
    public_key: str = field(repr=False)
    secret_key: str = field(repr=False)

    @classmethod
    def from_settings(cls, s: Any) -> LangfuseConfig | None:
        host = str(getattr(s, "langfuse_host", "") or "").strip().rstrip("/")
        pk = str(getattr(s, "langfuse_public_key", "") or "").strip()
        sk = str(getattr(s, "langfuse_secret_key", "") or "").strip()
        return cls(host, pk, sk) if host and pk and sk else None

    @property
    def endpoint(self) -> str:
        return f"{self.host}{OTLP_PATH}"

    def headers(self) -> dict[str, str]:
        token = base64.b64encode(f"{self.public_key}:{self.secret_key}".encode()).decode()
        return {"Authorization": f"Basic {token}", "x-langfuse-ingestion-version": "4"}


def exporter(cfg: LangfuseConfig) -> SpanExporter:
    from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter

    return OTLPSpanExporter(endpoint=cfg.endpoint, headers=cfg.headers())


class LangfuseSpanProcessor(SpanProcessor):
    """Forwards agent executions and their descendants, with Langfuse attributes, to `inner` (a batch processor around
    the Langfuse exporter). A span joins when it starts under a span that already joined, so membership is decided
    without buffering a whole trace."""

    def __init__(self, inner: SpanProcessor):
        self.inner = inner
        self._members: dict[int, bool] = {}  # span id → is the agent root
        self._lock = threading.Lock()

    def on_start(self, span: Span, parent_context: Context | None = None) -> None:
        sid = span.context.span_id if span.context else None
        if sid is None:
            return
        parent = span.parent
        with self._lock:
            if span.name.startswith(ROOT_PREFIX):
                self._members[sid] = True
            elif parent is not None and parent.span_id in self._members:
                self._members[sid] = False

    def on_end(self, span: ReadableSpan) -> None:
        sid = span.context.span_id if span.context else None
        with self._lock:
            root = self._members.pop(sid, None) if sid is not None else None
        if root is None:
            return
        self.inner.on_end(for_langfuse(span, root=root))

    def shutdown(self) -> None:
        self.inner.shutdown()

    def force_flush(self, timeout_millis: int = 30000) -> bool:
        return self.inner.force_flush(timeout_millis)


def processor(cfg: LangfuseConfig, span_exporter: SpanExporter | None = None) -> LangfuseSpanProcessor:
    return LangfuseSpanProcessor(BatchSpanProcessor(span_exporter or exporter(cfg)))


def _num(attrs: Mapping[str, Any], key: str) -> float:
    try:
        return float(attrs.get(key) or 0)
    except (TypeError, ValueError):
        return 0.0


def _usage(inp: float, out: float, cache_read: float, cache_write: float) -> str:
    d = {"input": int(inp), "output": int(out), "cache_read_input_tokens": int(cache_read), "cache_creation_input_tokens": int(cache_write)}
    d["total"] = sum(d.values())
    return json.dumps(d)


def langfuse_attributes(name: str, attrs: Mapping[str, Any], *, root: bool, error: bool) -> dict[str, Any]:
    """The Langfuse attributes for one exported span (added to its own; nothing is removed)."""
    out: dict[str, Any] = {}
    if name.startswith(ROOT_PREFIX):
        crew, agent = str(attrs.get("crew", "")), str(attrs.get("agent", ""))
        out["langfuse.observation.type"] = "agent"
        meta = {
            "crew": crew,
            "agent": agent,
            "execution_id": attrs.get("agent.execution_id"),
            "model_alias": attrs.get("agent.model_alias"),
            "status": attrs.get("agent.status"),
            "attempts": attrs.get("agent.attempts"),
            "models": attrs.get("agent.models"),
        }
        for k, v in meta.items():
            if v not in (None, ""):
                out[f"langfuse.observation.metadata.{k}"] = v
        out["langfuse.observation.usage_details"] = _usage(
            _num(attrs, "agent.input_tokens"),
            _num(attrs, "agent.output_tokens"),
            _num(attrs, "agent.cache_read_tokens"),
            _num(attrs, "agent.cache_write_tokens"),
        )
        out["langfuse.observation.cost_details"] = json.dumps({"total": _num(attrs, "agent.cost_usd")})
        if root:
            out["langfuse.trace.name"] = f"{crew}.{agent}"
            session = attrs.get("run_id") or attrs.get("agent.execution_id")
            if session:
                out["langfuse.session.id"] = str(session)
            for k in ("crew", "agent", "execution_id", "model_alias"):
                if meta.get(k):
                    out[f"langfuse.trace.metadata.{k}"] = meta[k]
    elif name == "llm.call":
        model = attrs.get("llm.model") or attrs.get("llm.requested_model")
        out["langfuse.observation.type"] = "generation"
        if model:
            out["langfuse.observation.model.name"] = str(model)
            out["gen_ai.request.model"] = str(attrs.get("llm.requested_model") or model)
        out["langfuse.observation.usage_details"] = _usage(
            _num(attrs, "llm.input_tokens"), _num(attrs, "llm.output_tokens"), _num(attrs, "llm.cache_read_tokens"), _num(attrs, "llm.cache_write_tokens")
        )
        out["langfuse.observation.cost_details"] = json.dumps({"total": _num(attrs, "llm.cost_usd")})
        for k in ("purpose", "prompt_version", "agent", "run_id"):
            if attrs.get(f"llm.{k}"):
                out[f"langfuse.observation.metadata.{k}"] = attrs[f"llm.{k}"]
    elif name.startswith("tool."):
        out["langfuse.observation.type"] = "tool"
    elif name.startswith("crew.") and name.count(".") == 1:
        out["langfuse.observation.type"] = "chain"
    else:
        out["langfuse.observation.type"] = "span"
    if error:
        out["langfuse.observation.level"] = "ERROR"
    return out


def for_langfuse(span: ReadableSpan, *, root: bool) -> ReadableSpan:
    """A copy of `span` with the Langfuse attributes; the agent root loses its parent (Langfuse needs the trace's root)."""
    attrs = dict(span.attributes or {})
    error = span.status is not None and span.status.status_code == StatusCode.ERROR
    attrs.update(langfuse_attributes(span.name, attrs, root=root, error=error))
    if error and span.status.description:
        attrs["langfuse.observation.status_message"] = span.status.description[:300]
    return ReadableSpan(
        name=span.name,
        context=span.context,
        parent=None if root else span.parent,
        resource=span.resource,
        attributes=attrs,
        events=span.events,
        links=span.links,
        kind=span.kind,
        status=span.status,
        start_time=span.start_time,
        end_time=span.end_time,
        instrumentation_scope=span.instrumentation_scope,
    )
