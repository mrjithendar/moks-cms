"""OpenTelemetry tracing to the cluster's existing collector (OTLP/HTTP, OTEL_EXPORTER_OTLP_ENDPOINT, e.g.
http://otel-collector.observability:4318 → Jaeger, like the web app). One span per flow step (flow.<flow>.<step>) and
per crew run (crew.<name>). No endpoint → spans are created but not exported. CrewAI's own tracing and telemetry stay
off (config.py). Agent executions can also go to Langfuse (app/langfuse.py, off unless LANGFUSE_* are set)."""

from __future__ import annotations

import re
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

from opentelemetry import trace

_tracer = trace.get_tracer("seo-agent")


def setup_tracing(endpoint: str, service_name: str, version: str = "dev", langfuse: Any = None) -> bool:
    """`langfuse`: a LangfuseConfig (app/langfuse.py) to also send agent executions to Langfuse; None: Jaeger only."""
    if not endpoint and langfuse is None:
        return False
    from opentelemetry.sdk.resources import Resource
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import BatchSpanProcessor

    provider = TracerProvider(resource=Resource.create({"service.name": service_name, "service.version": version}))
    if endpoint:
        from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter

        exporter: Any = OTLPSpanExporter(endpoint=f"{endpoint.rstrip('/')}/v1/traces")
        from .lineage import RedactingSpanExporter, export_enabled

        if export_enabled():  # KAN-205 (D-410): lineage ids are exported, so prompts, answers and secrets are dropped first
            exporter = RedactingSpanExporter(exporter)
        provider.add_span_processor(BatchSpanProcessor(exporter))
    if langfuse is not None:
        from .langfuse import processor

        provider.add_span_processor(processor(langfuse))
    trace.set_tracer_provider(provider)
    return True


TRACEPARENT = re.compile(r"^[0-9a-f]{2}-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$")


def valid_traceparent(value: str | None) -> str | None:
    """A W3C traceparent header as it can be stored with a run (D-147), or None for anything else."""
    v = (value or "").strip().lower()
    return v if TRACEPARENT.match(v) and v[3:35] != "0" * 32 else None


@contextmanager
def span(name: str, attrs: dict[str, Any] | None = None, *, parent: str | None = None) -> Iterator[Any]:
    """A span as the current one. `parent`: a stored W3C traceparent (a run's kickoff, D-147) to continue that trace in
    another process, e.g. the run's own pod; otherwise the current span is the parent."""
    from opentelemetry import propagate

    ctx = propagate.extract({"traceparent": parent}) if valid_traceparent(parent) else None
    with trace.get_tracer("seo-agent").start_as_current_span(name, context=ctx, attributes={k: str(v) for k, v in (attrs or {}).items()}) as s:
        try:
            yield s
        except Exception as e:
            s.record_exception(e)
            s.set_status(trace.Status(trace.StatusCode.ERROR, type(e).__name__))
            raise


def emit_span(name: str, *, start_ns: int, attrs: dict[str, Any] | None = None, error: str | None = None) -> None:
    """A finished span from `start_ns` to now, as a child of the current span (e.g. the flow step's). Used for LLM
    calls (one `llm.call` span each): a streamed call lives across generator yields, where a context-managed current
    span (span() above) would be attached in one context and detached in another, so the span is emitted once the call
    is booked. Numbers stay numeric (Jaeger range queries); None values are dropped."""
    clean = {k: (v if isinstance(v, (bool, int, float, str)) else str(v)) for k, v in (attrs or {}).items() if v is not None}
    s = trace.get_tracer("seo-agent").start_span(name, start_time=start_ns, attributes=clean)
    if error:
        s.set_status(trace.Status(trace.StatusCode.ERROR, error))
    s.end()


def current_ids() -> tuple[str, str] | None:
    """(trace_id, span_id) of the current span as hex, for log lines (Loki → Jaeger); None when there is no span."""
    ctx = trace.get_current_span().get_span_context()
    if not ctx.is_valid:
        return None
    return format(ctx.trace_id, "032x"), format(ctx.span_id, "016x")


def annotate(attrs: dict[str, Any], *, error: str | None = None) -> None:
    """Set attributes (and an error status) on the current span, e.g. a flow run's result once it is known."""
    s = trace.get_current_span()
    for k, v in attrs.items():
        if v is not None:
            s.set_attribute(k, v if isinstance(v, (bool, int, float, str)) else str(v))
    if error:
        s.set_status(trace.Status(trace.StatusCode.ERROR, error))


def inject(headers: dict[str, str]) -> dict[str, str]:
    """W3C traceparent of the current span into outgoing headers, so the web app's spans join the agent's trace."""
    from opentelemetry import propagate

    propagate.inject(headers)
    return headers
