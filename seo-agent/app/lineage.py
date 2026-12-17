"""Article lineage across agents (KAN-205, D-410): stable ids, immutable stage references and redacted export.

One article revision is traced from discovery through publication and re-verification by five stable ids: the article
(the post, when there is one), the revision (the draft), the flow run, the stage (a flow step) and the run's attempt.
This module holds everything both sides of the agent need for that, and nothing else:

- `Lineage` and `CURRENT_LINEAGE`: the ids of the work in hand. They go on spans as `moks.lineage.*` attributes and
  across process boundaries as W3C baggage (`baggage` header; `BAGGAGE` in a Lab Job's env), next to the traceparent
  the services already pass (D-147, D-274). Only ids that match a strict pattern are carried: never text, URLs or
  anything a person typed.
- `StageTally`: what one stage's model calls used (tokens, cost and where the cost came from, the models, the prompt
  versions with the sha256 of their system prompt, the skills) while the stage runs. RecordingLlm and the agent
  execution recorder add to it; the flow step closes it.
- `StageExecution`: the stage's immutable record (the web app's table `seo_stage_executions`, migration 0121). One row
  per (run, stage, attempt), written once; a retry is a new attempt row with the same article, revision and run ids,
  so lineage is kept and each attempt's spend is counted once. A replayed write of the same attempt is ignored.
- `config_digest`: sha256 over the canonical JSON of the stage's effective configuration (models, token limits, prompt
  digests, skill references, recipe digest), so two stages ran with the same configuration exactly when the digests
  match. The configuration itself is not stored.
- `RedactingSpanExporter`: wraps the OTLP exporter when lineage export is on. Before a span leaves the process it
  drops attributes that hold prompt or model text or secrets, and masks credential-shaped values (app/redaction.py).

Switches (environment): LINEAGE_EXPORT_ENABLED (default off) puts lineage ids on spans, LiteLLM request metadata,
Lab Job env and web app callbacks, and puts the redacting exporter in front of OTLP. Off, nothing new leaves the
process. Stage records are written whenever the table exists (like seo_agent_executions); they hold ids, digests,
counts and timings, never prompt or answer text. Recording never raises and never fails the stage it describes.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import re
import threading
import urllib.parse
from collections.abc import Iterable, Mapping, Sequence
from contextvars import ContextVar
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from typing import Any, Literal, Protocol

from .redaction import MASK, redact_text, secret_key

log = logging.getLogger("seo_agent.lineage")

PREFIX = "moks.lineage."
FIELDS = ("article_id", "revision_id", "calendar_id", "run_id", "stage", "attempt")
# An id we are willing to carry: uuids, slugs of flow steps, small integers. Never free text.
_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:\-]{0,79}$")
CostSource = Literal["litellm_header", "estimated", "unknown"]
RECORD_TIMEOUT_S = 5.0

# The run's attempt (D-176), set by the runner for the run's task; steps read it.
CURRENT_ATTEMPT: ContextVar[int] = ContextVar("seo_flow_attempt", default=1)


def _flag(name: str, env: Mapping[str, str] | None = None, default: bool = False) -> bool:
    raw = (env if env is not None else os.environ).get(name)
    if raw is None or raw.strip() == "":
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


def export_enabled(env: Mapping[str, str] | None = None) -> bool:
    """LINEAGE_EXPORT_ENABLED: lineage ids on spans, LiteLLM metadata, Lab env and callbacks; redacting exporter."""
    return _flag("LINEAGE_EXPORT_ENABLED", env)


def clean_id(value: Any) -> str | None:
    """`value` as a carried id, or None when it is empty or not id-shaped (free text, a URL, a secret)."""
    if value is None or isinstance(value, bool):
        return None
    s = str(value).strip()
    return s if _ID.match(s) and redact_text(s) == s else None


@dataclass(frozen=True)
class Lineage:
    article_id: str | None = None
    revision_id: str | None = None
    calendar_id: str | None = None
    run_id: str | None = None
    stage: str | None = None
    attempt: int = 1

    @classmethod
    def of(cls, **kw: Any) -> Lineage:
        attempt = kw.pop("attempt", 1)
        try:
            n = max(1, int(attempt))
        except (TypeError, ValueError):
            n = 1
        return cls(**{k: clean_id(kw.get(k)) for k in FIELDS if k != "attempt"}, attempt=n)

    def with_stage(self, stage: str | None) -> Lineage:
        return replace(self, stage=clean_id(stage))

    def items(self) -> list[tuple[str, str]]:
        out = [(k, getattr(self, k)) for k in FIELDS if k != "attempt" and getattr(self, k)]
        return [*out, ("attempt", str(self.attempt))]

    def attrs(self) -> dict[str, str | int]:
        """Span attributes. Ids only: they belong on spans and records, never on metric labels (high cardinality)."""
        return {f"{PREFIX}{k}": (self.attempt if k == "attempt" else v) for k, v in self.items()}

    def baggage(self) -> str:
        """The W3C baggage header value: `moks.lineage.<field>=<id>` members, percent-encoded."""
        return ",".join(f"{PREFIX}{k}={urllib.parse.quote(v, safe='')}" for k, v in self.items())

    @classmethod
    def from_baggage(cls, header: str | None) -> Lineage | None:
        """The lineage a baggage header carries, or None. Other members are ignored; ids that are not id-shaped are
        dropped, so a forged header can at most name ids, never smuggle text."""
        if not header:
            return None
        got: dict[str, Any] = {}
        for member in str(header)[:8192].split(","):
            key, _, rest = member.partition("=")
            key = key.strip()
            if not key.startswith(PREFIX):
                continue
            name = key[len(PREFIX) :]
            if name in FIELDS:
                got[name] = urllib.parse.unquote(rest.split(";", 1)[0].strip())
        if not got:
            return None
        return cls.of(**got)


CURRENT_LINEAGE: ContextVar[Lineage | None] = ContextVar("seo_lineage", default=None)


def lineage_of_state(state: Any, run_id: str | None, stage: str | None = None) -> Lineage:
    """A flow's lineage from its state: the post (article), the draft (revision) and the Calendar item it concerns."""
    article = getattr(state, "article_id", None) or getattr(state, "post_id", None)
    return Lineage.of(
        article_id=article,
        revision_id=getattr(state, "draft_id", None),
        calendar_id=getattr(state, "calendar_id", None),
        run_id=run_id,
        stage=stage,
        attempt=CURRENT_ATTEMPT.get(),
    )


def bind_baggage(header: str | None, env: Mapping[str, str] | None = None) -> Lineage | None:
    """A request from a flow-run pod (the Lab manager's /internal/lab/run and /research): its baggage becomes the current
    lineage of this request's task, so the Lab Job it starts carries it. Off, or nothing valid: the lineage stays unset."""
    lin = Lineage.from_baggage(header) if export_enabled(env) else None
    CURRENT_LINEAGE.set(lin)
    return lin


def headers(base: dict[str, str] | None = None, env: Mapping[str, str] | None = None) -> dict[str, str]:
    """`base` plus the current lineage as a baggage header (merged with any baggage already there), when export is on."""
    out = dict(base or {})
    lin = CURRENT_LINEAGE.get()
    if lin is None or not export_enabled(env):
        return out
    mine = lin.baggage()
    other = ",".join(m for m in (out.get("baggage") or "").split(",") if m.strip() and not m.strip().startswith(PREFIX))
    out["baggage"] = f"{other},{mine}" if other else mine
    return out


def lab_env(env: Mapping[str, str] | None = None) -> dict[str, str]:
    """A Lab Job's env for the current lineage (`BAGGAGE`), when export is on. The runner passes it on to its callback."""
    lin = CURRENT_LINEAGE.get()
    return {"BAGGAGE": lin.baggage()} if lin is not None and export_enabled(env) else {}


def llm_metadata(env: Mapping[str, str] | None = None) -> dict[str, Any]:
    """Ids for LiteLLM's request metadata (its own logs and spend tracking), when export is on. No text."""
    lin = CURRENT_LINEAGE.get()
    if lin is None or not export_enabled(env):
        return {}
    return {f"lineage_{k}": v for k, v in lin.items()}


# --- Digests ----------------------------------------------------------------------------------------------------------


def canonical_json(value: Any) -> str:
    """Sorted keys, no whitespace, UTF-8 as is: the same value always gives the same text (and the web app's digest)."""
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, default=str)


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _without_secrets(value: Any, depth: int = 0) -> Any:
    if depth > 8:
        return None
    if isinstance(value, Mapping):
        return {str(k): _without_secrets(v, depth + 1) for k, v in value.items() if not secret_key(k)}
    if isinstance(value, (list, tuple)):
        return [_without_secrets(v, depth + 1) for v in value]
    return value


def config_digest(config: Mapping[str, Any]) -> str:
    """sha256 of the canonical JSON of a stage's effective configuration. Secret-named keys are left out first, so the
    digest never depends on a key and rotating one does not look like a configuration change."""
    return sha256_text(canonical_json(_without_secrets(config)))


_SKILL = re.compile(r"^(?P<name>[A-Za-z0-9_.\-]{1,80})@(?P<version>[A-Za-z0-9_.\-]{1,40})(?:\+(?P<sha>[0-9a-f]{64}))?$")


def skill_ref(ref: str) -> dict[str, str | None] | None:
    """`name@version` or `name@version+<sha256>` as {name, version, sha256}; None for anything else."""
    m = _SKILL.match(str(ref).strip())
    return {"name": m["name"], "version": m["version"], "sha256": m["sha"]} if m else None


# --- One stage's tally ------------------------------------------------------------------------------------------------


@dataclass(eq=False)  # identity: a run's stack holds tallies that may look alike
class StageTally:
    started_at: datetime
    input_tokens: int = 0
    output_tokens: int = 0
    cache_read_tokens: int = 0
    cache_write_tokens: int = 0
    calls: int = 0
    cost_usd: float = 0.0
    header_costs: int = 0  # calls whose cost LiteLLM reported (x-litellm-response-cost)
    estimated_costs: int = 0  # costs reported by something else (Lab research's own estimate)
    unpriced: int = 0  # calls with no cost figure at all
    models: set[str] = field(default_factory=set)
    aliases: set[str] = field(default_factory=set)
    max_tokens: set[int] = field(default_factory=set)
    prompts: set[tuple[str, str]] = field(default_factory=set)  # (prompt_version, sha256 of the system prompt)
    skills: set[str] = field(default_factory=set)
    recipe_sha256: str | None = None

    def cost_source(self) -> CostSource:
        """litellm_header: every call's cost came from LiteLLM. estimated: some came from another reporter and none is
        missing. unknown: a call had no figure, or there were no calls (a stage with no model call has no cost source)."""
        if self.unpriced or (self.calls == 0 and self.estimated_costs == 0):
            return "unknown"
        return "estimated" if self.estimated_costs else "litellm_header"

    def config(self, flow: str, stage: str) -> dict[str, Any]:
        return {
            "flow": flow,
            "stage": stage,
            "models": sorted(self.aliases),
            "max_tokens": sorted(self.max_tokens),
            "prompts": sorted(f"{v}:{h}" for v, h in self.prompts),
            "skills": sorted(self.skills),
            "recipe": self.recipe_sha256,
        }


# The open stages of each run, innermost last: a call counts in the innermost stage only. Keyed by run id because crew
# worker threads (run_in_executor) do not inherit context variables.
_tallies: dict[str, list[StageTally]] = {}
_lock = threading.Lock()  # crew worker threads add calls too


def open_tally(run_id: str, now: datetime | None = None) -> StageTally:
    t = StageTally(started_at=now or datetime.now(UTC))
    with _lock:
        _tallies.setdefault(str(run_id), []).append(t)
    return t


def close_tally(run_id: str, tally: StageTally) -> None:
    with _lock:
        stack = _tallies.get(str(run_id)) or []
        if tally in stack:
            stack.remove(tally)
        if not stack:
            _tallies.pop(str(run_id), None)


def _tally(run_id: Any) -> StageTally | None:
    if not run_id:
        return None
    with _lock:
        stack = _tallies.get(str(run_id))
        return stack[-1] if stack else None


def tally_call(spec: Any, usage: Any) -> None:
    """One model call of a flow run (RecordingLlm). Never raises."""
    try:
        t = _tally(getattr(spec, "run_id", None))
        if t is None:
            return
        with _lock:
            t.calls += 1
            if usage is not None:
                t.input_tokens += int(getattr(usage, "input_tokens", 0) or 0)
                t.output_tokens += int(getattr(usage, "output_tokens", 0) or 0)
                t.cache_read_tokens += int(getattr(usage, "cache_read_tokens", 0) or 0)
                t.cache_write_tokens += int(getattr(usage, "cache_write_tokens", 0) or 0)
                if getattr(usage, "model", None):
                    t.models.add(str(usage.model)[:120])
            cost = getattr(usage, "cost", None) if usage is not None else None
            if isinstance(cost, (int, float)) and cost == cost and cost >= 0:
                t.cost_usd += float(cost)
                t.header_costs += 1
            else:
                t.unpriced += 1
            if getattr(spec, "model", None):
                t.aliases.add(str(spec.model)[:120])
            if isinstance(getattr(spec, "max_tokens", None), int):
                t.max_tokens.add(int(spec.max_tokens))
            system = "\n\n---\n\n".join(str(s) for s in (getattr(spec, "cached_system", None) or []))
            t.prompts.add((str(getattr(spec, "prompt_version", "") or "")[:80], sha256_text(system)))
    except Exception:  # noqa: S110 - bookkeeping never fails a model call
        pass


def tally_estimated(run_id: str, cost_usd: float, tokens: int = 0) -> None:
    """A cost another reporter estimated (Lab research reports its own). Never raises."""
    t = _tally(run_id)
    if t is None:
        return
    with _lock:
        t.cost_usd += max(0.0, float(cost_usd or 0.0))
        t.input_tokens += max(0, int(tokens or 0))
        t.estimated_costs += 1


def tally_skills(run_id: str | None, skills: Iterable[str]) -> None:
    """The skills (`name@version`, `+sha256` when known) an agent of this stage got (app/agents/executions.py)."""
    t = _tally(run_id)
    if t is None:
        return
    with _lock:
        for s in skills or []:
            if skill_ref(s) is not None:
                t.skills.add(str(s))


def tally_recipe(run_id: str | None, recipe_sha256: str) -> None:
    t = _tally(run_id)
    if t is not None and re.fullmatch(r"[0-9a-f]{64}", recipe_sha256 or ""):
        with _lock:
            t.recipe_sha256 = recipe_sha256


# --- The stage's record -----------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class StageExecution:
    lineage: Lineage
    flow: str
    status: str
    started_at: datetime
    finished_at: datetime
    correlation_id: str | None
    trace_id: str | None
    prompt_refs: list[dict[str, str]]
    skill_refs: list[dict[str, str | None]]
    models: list[str]
    model_aliases: list[str]
    config_sha256: str
    recipe_sha256: str | None
    input_tokens: int
    output_tokens: int
    cache_read_tokens: int
    cache_write_tokens: int
    llm_calls: int
    cost_usd: float
    cost_source: CostSource
    error_type: str | None = None

    def row(self) -> dict[str, Any]:
        lin = self.lineage
        first = self.prompt_refs[0] if self.prompt_refs else {}
        return {
            "article_id": lin.article_id,
            "revision_id": lin.revision_id,
            "calendar_id": lin.calendar_id,
            "run_id": lin.run_id,
            "correlation_id": (self.correlation_id or None) and str(self.correlation_id)[:200],
            "trace_id": self.trace_id,
            "flow": self.flow[:120],
            "stage": (lin.stage or "")[:80],
            "attempt": lin.attempt,
            "status": self.status,
            "error_type": (self.error_type or None) and self.error_type[:80],
            "prompt_version": first.get("version"),
            "prompt_sha256": first.get("sha256"),
            "prompt_refs": json.dumps(self.prompt_refs),
            "skill_refs": json.dumps(self.skill_refs),
            "models": list(self.models),
            "model_aliases": list(self.model_aliases),
            "config_sha256": self.config_sha256,
            "recipe_sha256": self.recipe_sha256,
            "input_tokens": self.input_tokens,
            "output_tokens": self.output_tokens,
            "cache_read_tokens": self.cache_read_tokens,
            "cache_write_tokens": self.cache_write_tokens,
            "total_tokens": self.input_tokens + self.output_tokens + self.cache_read_tokens + self.cache_write_tokens,
            "llm_calls": self.llm_calls,
            "cost_usd": round(self.cost_usd, 6),
            "cost_source": self.cost_source,
            "started_at": self.started_at.isoformat(),
            "finished_at": self.finished_at.isoformat(),
            "duration_ms": max(0, int((self.finished_at - self.started_at).total_seconds() * 1000)),
        }


def stage_execution(
    lineage: Lineage,
    flow: str,
    status: str,
    tally: StageTally | None,
    *,
    correlation_id: str | None = None,
    trace_id: str | None = None,
    error_type: str | None = None,
    now: datetime | None = None,
) -> StageExecution:
    t = tally or StageTally(started_at=now or datetime.now(UTC))
    stage = lineage.stage or ""
    prompts = [{"version": v, "sha256": h} for v, h in sorted(t.prompts)]
    skills = [r for r in (skill_ref(s) for s in sorted(t.skills)) if r is not None]
    return StageExecution(
        lineage=lineage,
        flow=flow,
        status=status,
        started_at=t.started_at,
        finished_at=now or datetime.now(UTC),
        correlation_id=correlation_id,
        trace_id=trace_id if trace_id and re.fullmatch(r"[0-9a-f]{32}", trace_id) else None,
        prompt_refs=prompts,
        skill_refs=skills,
        models=sorted(t.models),
        model_aliases=sorted(t.aliases),
        config_sha256=config_digest(t.config(flow, stage)),
        recipe_sha256=t.recipe_sha256,
        input_tokens=t.input_tokens,
        output_tokens=t.output_tokens,
        cache_read_tokens=t.cache_read_tokens,
        cache_write_tokens=t.cache_write_tokens,
        llm_calls=t.calls,
        cost_usd=t.cost_usd,
        cost_source=t.cost_source(),
        error_type=error_type,
    )


class StageStore(Protocol):
    async def record(self, row: dict[str, Any]) -> None: ...


@dataclass
class MemoryStageStore:
    """Tests: keeps rows like the table does (one per run, stage and attempt; a second write of one is ignored)."""

    rows: list[dict[str, Any]] = field(default_factory=list)
    fail: Exception | None = None

    async def record(self, row: dict[str, Any]) -> None:
        if self.fail is not None:
            raise self.fail
        key = (row.get("run_id"), row.get("stage"), row.get("attempt"))
        if any((r.get("run_id"), r.get("stage"), r.get("attempt")) == key for r in self.rows):
            return
        self.rows.append(dict(row))


class PgStageStore:
    """Postgres through the agent's pool. Writes only once the web app's migration 0121 created the table."""

    def __init__(self, pool: Any):
        self.pool = pool
        self._ready: bool | None = None

    async def _has_table(self, c: Any) -> bool:
        if self._ready is None:
            cur = await c.execute("select to_regclass('seo_stage_executions') is not null as ok")
            row = await cur.fetchone()
            self._ready = bool(row and (row["ok"] if isinstance(row, dict) else row[0]))
            if not self._ready:
                log.warning(
                    "stage executions are not recorded: migration 0121 has not created seo_stage_executions yet",
                    extra={"event": "stage_executions_table_missing"},
                )
        return self._ready

    async def record(self, row: dict[str, Any]) -> None:
        async with self.pool.connection() as c:
            if not await self._has_table(c):
                return
            await c.execute(
                """insert into seo_stage_executions (article_id, revision_id, calendar_id, run_id, correlation_id, trace_id, flow,
                     stage, attempt, status, error_type, prompt_version, prompt_sha256, prompt_refs, skill_refs, models,
                     model_aliases, config_sha256, recipe_sha256, input_tokens, output_tokens, cache_read_tokens,
                     cache_write_tokens, total_tokens, llm_calls, cost_usd, cost_source, started_at, finished_at, duration_ms)
                   values (%(article_id)s, %(revision_id)s, %(calendar_id)s, %(run_id)s::uuid, %(correlation_id)s, %(trace_id)s,
                     %(flow)s, %(stage)s, %(attempt)s, %(status)s, %(error_type)s, %(prompt_version)s, %(prompt_sha256)s,
                     %(prompt_refs)s::jsonb, %(skill_refs)s::jsonb, %(models)s, %(model_aliases)s, %(config_sha256)s,
                     %(recipe_sha256)s, %(input_tokens)s, %(output_tokens)s, %(cache_read_tokens)s, %(cache_write_tokens)s,
                     %(total_tokens)s, %(llm_calls)s, %(cost_usd)s, %(cost_source)s, %(started_at)s::timestamptz,
                     %(finished_at)s::timestamptz, %(duration_ms)s)
                   on conflict do nothing""",  # (run_id, stage, attempt) is unique: a replayed write adds nothing
                row,
            )


_store: StageStore | None = None


def install(store: StageStore | None) -> StageStore | None:
    global _store
    _store = store
    return store


def runtime() -> StageStore | None:
    return _store


_UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.IGNORECASE)


async def record_stage(execution: StageExecution) -> None:
    """Write the stage's row. Never raises (CancelledError aside), never waits more than RECORD_TIMEOUT_S, and skips a
    stage outside a recorded run (no run id, or one that is not a run's uuid)."""
    store = _store
    if store is None or not execution.lineage.run_id or not _UUID.match(execution.lineage.run_id) or not execution.lineage.stage:
        return
    try:
        await asyncio.wait_for(store.record(execution.row()), timeout=RECORD_TIMEOUT_S)
    except asyncio.CancelledError:
        raise
    except Exception as e:
        log.warning("stage execution not recorded", extra={"event": "stage_execution_not_recorded", "error": type(e).__name__})


# --- Redaction before export ------------------------------------------------------------------------------------------

# Attribute keys whose values are prompt or model text (OpenTelemetry GenAI, OpenInference, Langfuse, our own).
CONTENT_KEY = re.compile(
    r"(^|[._])(prompt|prompts|completion|completions|response|answer|messages|system_?prompt|instructions?|body|content|"
    r"input\.value|output\.value|transcript|draft_text|markdown|html|mdx)($|[._])",
    re.IGNORECASE,
)


def _drop(key: str) -> bool:
    return bool(CONTENT_KEY.search(key)) or secret_key(key.rsplit(".", 1)[-1]) or secret_key(key)


def redact_attributes(attrs: Mapping[str, Any] | None) -> dict[str, Any]:
    """Span or event attributes fit to export: content and secret keys dropped, credential-shaped text masked."""
    out: dict[str, Any] = {}
    for k, v in (attrs or {}).items():
        if _drop(str(k)):
            continue
        if isinstance(v, str):
            r = redact_text(v)
            out[k] = MASK if r != v else v
        elif isinstance(v, (list, tuple)):
            vals = [(MASK if redact_text(x) != x else x) if isinstance(x, str) else x for x in v]
            out[k] = tuple(vals)
        else:
            out[k] = v
    return out


def redact_span(s: Any) -> Any:
    """A copy of a finished span (ReadableSpan) with redacted attributes, events and status text."""
    from opentelemetry.sdk.trace import Event, ReadableSpan
    from opentelemetry.trace import Status

    events = [Event(e.name if not _drop(e.name) else "event", redact_attributes(e.attributes), e.timestamp) for e in (s.events or ())]
    status = s.status
    if status is not None and status.description:
        status = Status(status.status_code, redact_text(status.description))
    return ReadableSpan(
        name=redact_text(s.name),
        context=s.context,
        parent=s.parent,
        resource=s.resource,
        attributes=redact_attributes(s.attributes),
        events=events,
        links=s.links,
        kind=s.kind,
        status=status,
        start_time=s.start_time,
        end_time=s.end_time,
        instrumentation_scope=s.instrumentation_scope,
    )


class RedactingSpanExporter:
    """An exporter in front of another: every span is redacted first. A span that cannot be redacted is not exported."""

    def __init__(self, inner: Any):
        self.inner = inner

    def export(self, spans: Sequence[Any]) -> Any:
        clean = []
        for s in spans:
            try:
                clean.append(redact_span(s))
            except Exception:  # noqa: S112 - never export what could not be checked
                continue
        return self.inner.export(clean)

    def shutdown(self) -> None:
        self.inner.shutdown()

    def force_flush(self, timeout_millis: int = 30_000) -> bool:
        flush = getattr(self.inner, "force_flush", None)
        return bool(flush(timeout_millis)) if flush else True


def lineage_cost(rows: Iterable[Mapping[str, Any]]) -> float:
    """The real spend of a set of stage rows: each (run, stage, attempt) once, whatever was replayed."""
    seen: dict[tuple[Any, Any, Any], float] = {}
    for r in rows:
        seen.setdefault((r.get("run_id"), r.get("stage"), r.get("attempt")), float(r.get("cost_usd") or 0.0))
    return round(sum(seen.values()), 6)
