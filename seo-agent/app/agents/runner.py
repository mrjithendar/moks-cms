"""Run one specialized agent: `await run_agent("strategist", StrategistInput(...), deps)` (Phase 3).

One execution is one agent on one task, never a whole crew:

- a "crew" agent is one CrewAI agent with its read-only tools on one task, through the same runtime as every other crew
  (app/crews/common.py: the LiteLLM adapter, the tool allowlist, agent skills, the token cap, the wall clock,
  cancellation, crew spans and metrics);
- a "vision" agent (the Visual Auditor) is one structured LiteLLM call with the input's images, because a CrewAI agent
  cannot pass images to the model.

Every model call goes through the `Llm` it is given (LiteLLM, app/llm_gateway.py), by alias (app/agents/aliases.py).

Timeouts and retries, per agent ("<crew>.<agent>" keys):

- timeout: CMS_AGENT_TIMEOUTS {"editorial_intelligence.writer": 900}, else CREW_TIMEOUT_SECONDS. It bounds each attempt
  (the crew's wall clock, or the vision call).
- retries: CMS_AGENT_RETRIES {"editorial_intelligence.writer": 2}, else 1 (as CrewAI's own max_retry_limit in
  build_agents). Only a transient failure is retried (timeout, rate limit, LiteLLM unavailable, an answer that did not
  match the schema), with backoff. Below that, LiteLLM HTTP errors are already retried by the gateway itself.

Errors: run_agent returns AgentResult(status="failed", error=AgentError(code, message, retryable)) and never raises for
an agent failure. Two exceptions propagate on purpose: a LiteLLM budget refusal (AgentBudgetExceeded, a BudgetExceeded
with the execution's metadata: the flow runner pauses the run, as for every crew) and cancellation (CancelledError).

Execution metadata (AgentResult.metadata): execution_id, run_id, crew, agent, model alias and the models LiteLLM
answered with, attempts, duration, input/output/cache tokens, cost as LiteLLM reported it, tool calls and skills. The
same numbers are on the `agent.<crew>.<agent>` span (exported to Langfuse when it is configured, app/langfuse.py), on
the agent_finished log line and on the seo_agent_* metrics.
"""

from __future__ import annotations

import asyncio
import json
import logging
import threading
import time
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable, Iterable
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import BaseModel, ValidationError

from .. import metrics
from ..crews import skills as agent_skills
from ..crews.common import DEFAULT_MAX_TOKENS, UNTRUSTED, AgentDef, CrewRun, build_agents, long_output_tokens, make_crew, run_crew
from ..crews.promotion import parse_output
from ..llm import BudgetExceeded, CallSpec, InvalidOutput, Llm, Refused, TokenCapExceeded, Truncated, Usage
from ..llm_gateway import GatewayError
from ..narrate import count
from ..runs import CURRENT_RUN_ID
from ..skill_registry import runtime as skill_registry
from ..tools import ToolContext, ToolError, data_block, topic_source_hosts
from ..tracing import current_ids, span
from .aliases import resolve_alias
from .catalogue import AgentSpec, Seen, get_agent, norm, shape
from .executions import record_execution

log = logging.getLogger("seo_agent.agents")

DEFAULT_RETRIES = 1  # the same as CrewAI's max_retry_limit in build_agents; CMS_AGENT_RETRIES changes it per agent
MAX_BACKOFF_S = 8.0


# --- results ----------------------------------------------------------------------------------------------------------


class AgentError(BaseModel):
    code: str  # timeout | rate_limited | unavailable | invalid_output | truncated | refusal | token_cap | model_access | auth | bad_request | not_configured | tool_error | bad_input | internal
    message: str
    retryable: bool = False


class ExecutionMetadata(BaseModel):
    execution_id: str
    run_id: str | None = None
    crew: str
    agent: str
    agent_ref: str
    model_alias: str  # what LiteLLM was asked for
    models: list[str] = []  # what LiteLLM answered with (its x-litellm-model-group / response model)
    prompt_version: str = ""
    mode: str = "crew"
    status: str = "completed"  # completed | failed | budget
    attempts: int = 0
    started_at: str = ""
    finished_at: str = ""
    duration_ms: int = 0
    llm_calls: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    cache_read_tokens: int = 0
    cache_write_tokens: int = 0
    total_tokens: int = 0
    cost_usd: float = 0.0  # as LiteLLM reported it; 0 when it reported none
    tool_calls: list[str] = []  # tool names, in call order
    skills: list[str] = []  # "name@vN" of the skills the agent got
    docs_read: int = 0  # documentation pages fetch_allowlisted_docs returned (KAN-57)
    docs_failed: list[str] = []  # documentation pages that still failed (timeout, 429, 5xx) after the tool's retry
    trace_id: str | None = None


@dataclass
class AgentResult[O: BaseModel]:
    output: O | None
    status: Literal["completed", "failed"]
    metadata: ExecutionMetadata
    error: AgentError | None = None

    @property
    def ok(self) -> bool:
        return self.status == "completed" and self.output is not None


class AgentBudgetExceeded(BudgetExceeded):
    """LiteLLM refused a call over a budget. A BudgetExceeded, so the flow runner pauses the run; carries what the
    execution had spent."""

    def __init__(self, e: BudgetExceeded, metadata: ExecutionMetadata):
        super().__init__(e.scope, e.detail)
        self.metadata = metadata


@dataclass
class AgentDeps:
    """What an agent runs on: the same objects a crew is built with (container.settings, .llm, .web, .retriever)."""

    settings: Any
    llm: Llm
    web: Any = None
    retriever: Any = None
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep


class _Failure(Exception):
    def __init__(self, code: str, message: str, retryable: bool):
        super().__init__(message)
        self.error = AgentError(code=code, message=message[:500], retryable=retryable)


# --- usage metering ---------------------------------------------------------------------------------------------------


class MeteredLlm:
    """The given Llm, with every call's Usage and the last error kept for this execution's metadata. Thread-safe: crew
    agents call it from CrewAI's worker thread (through the event loop)."""

    def __init__(self, inner: Llm):
        self.inner = inner
        self.usages: list[Usage] = []
        self.last_error: BaseException | None = None
        self._lock = threading.Lock()

    def _add(self, u: Usage | None) -> None:
        if u is not None:
            with self._lock:
                self.usages.append(u)

    def _failed(self, e: BaseException) -> None:
        if isinstance(e, InvalidOutput):
            self._add(e.usage)
        with self._lock:
            self.last_error = e

    async def text(self, spec: CallSpec) -> tuple[str, Usage]:
        try:
            out, u = await self.inner.text(spec)
        except Exception as e:
            self._failed(e)
            raise
        self._add(u)
        return out, u

    async def structured(self, spec: CallSpec, schema: type[Any]) -> tuple[Any, Usage]:
        try:
            out, u = await self.inner.structured(spec, schema)
        except Exception as e:
            self._failed(e)
            raise
        self._add(u)
        return out, u

    def stream(self, spec: CallSpec) -> AsyncIterator[str]:  # agents do not stream; kept for the Llm protocol
        return self.inner.stream(spec)

    def totals(self) -> dict[str, Any]:
        with self._lock:
            us = list(self.usages)
        return {
            "llm_calls": len(us),
            "input_tokens": sum(u.input_tokens for u in us),
            "output_tokens": sum(u.output_tokens for u in us),
            "cache_read_tokens": sum(u.cache_read_tokens for u in us),
            "cache_write_tokens": sum(u.cache_write_tokens for u in us),
            "total_tokens": sum(u.total_tokens for u in us),
            "cost_usd": round(sum(u.cost_usd() for u in us), 6),
            "models": sorted({u.model for u in us if u.model}),
        }


# --- error classification ---------------------------------------------------------------------------------------------


def classify(e: BaseException) -> _Failure:
    """An exception from a model call, a tool or a limit → the agent's error code and whether a retry may help."""
    if isinstance(e, _Failure):
        return e
    if isinstance(e, TimeoutError):
        return _Failure("timeout", str(e) or "the agent did not finish in time", True)
    if isinstance(e, TokenCapExceeded):
        return _Failure("token_cap", str(e), False)
    if isinstance(e, Truncated):  # the same input would be cut off again
        return _Failure("truncated", str(e), False)
    if isinstance(e, InvalidOutput):
        return _Failure("invalid_output", f"the answer did not match the schema: {str(e)[:300]}", True)
    if isinstance(e, Refused):
        return _Failure("refusal", str(e), False)
    if isinstance(e, ToolError):
        return _Failure("tool_error", str(e), False)
    if isinstance(e, GatewayError):
        msg, status, code = str(e), e.status or 0, (e.code or "").lower()
        if code == "not_configured":
            return _Failure("not_configured", msg, False)
        if code == "timeout" or status in (408, 504):
            return _Failure("timeout", msg, True)
        if status == 429:
            return _Failure("rate_limited", msg, True)
        if code in ("connection", "bad_response") or status >= 500:
            return _Failure("unavailable", msg, True)
        low = msg.lower()
        if status == 404 or ("model" in low and (status in (401, 403) or "invalid model" in low or "not allowed" in low)):
            return _Failure("model_access", msg, False)
        if status in (401, 403):
            return _Failure("auth", msg, False)
        return _Failure("bad_request", msg, False)
    return _Failure("internal", f"{type(e).__name__}: {str(e)[:300]}", False)


def _from_crew_reason(reason: str) -> _Failure:
    """run_crew reports a stop as text (it never raises for a limit); the code from its wording."""
    low = reason.lower()
    if "wall-clock" in low or "timeout" in low or "cancelled" in low:
        return _Failure("timeout", reason, True)
    if "token cap" in low:
        return _Failure("token_cap", reason, False)
    if "truncated" in low or "max_tokens" in low:
        return _Failure("truncated", reason, False)
    if "rejected" in low or "invalid" in low or "schema" in low:
        return _Failure("invalid_output", reason, True)
    return _Failure("internal", reason, False)


# --- configuration ----------------------------------------------------------------------------------------------------


def agent_timeout(spec: AgentSpec, settings: Any) -> int:
    v = (getattr(settings, "agent_timeouts", None) or {}).get(spec.ref)
    return int(v) if v else int(settings.crew_timeout_s)


def agent_retries(spec: AgentSpec, settings: Any) -> int:
    v = (getattr(settings, "agent_retries", None) or {}).get(spec.ref)
    return int(v) if v is not None else DEFAULT_RETRIES


def _max_tokens(spec: AgentSpec, settings: Any) -> int:
    if spec.max_tokens:
        return spec.max_tokens
    return long_output_tokens(settings) if spec.long_output else DEFAULT_MAX_TOKENS


def agent_def(spec: AgentSpec, settings: Any, alias: str) -> AgentDef:
    """The crew runtime's definition of a "crew" agent (app/crews/common.py build_agents makes the CrewAI Agent)."""
    backstory = spec.backstory + "\n\nYour responsibilities:\n" + "\n".join(f"- {r}" for r in spec.responsibilities)
    return AgentDef(spec.key, spec.role, spec.goal, backstory, list(spec.tools), max_tokens=_max_tokens(spec, settings), model=alias)


def _input_payload(spec: AgentSpec, inp: BaseModel) -> dict[str, Any]:
    if spec.mode == "vision":  # the images go to the model as images, not as base64 text
        return inp.model_dump(mode="json", exclude={"assets": {"__all__": {"data"}}})
    # D-203: an agent with the style_guide tool reads the style guide there (ToolContext(style=...)), not twice.
    exclude = {"style_guide"} if "style_guide" in spec.tools and "style_guide" in type(inp).model_fields else None
    return inp.model_dump(mode="json", exclude=exclude)


def task_text(spec: AgentSpec, inp: BaseModel) -> str:
    contract = json.dumps(shape(spec.output_model), ensure_ascii=False)
    return f"{spec.instructions}\n\nReturn one JSON object with this shape and nothing else:\n{contract}\n\n{data_block('input', _input_payload(spec, inp))}"


def _given(inp: BaseModel) -> set[str]:
    """Every URL or site path in the input: what the agent was given and may cite."""
    out: set[str] = set()

    def walk(v: Any) -> None:
        if isinstance(v, str):
            t = v.strip()
            if t.startswith(("https://", "http://", "/")) and " " not in t and len(t) < 2000:
                out.add(norm(t))
        elif isinstance(v, dict):
            for x in v.values():
                walk(x)
        elif isinstance(v, (list, tuple)):
            for x in v:
                walk(x)

    walk(inp.model_dump(mode="json", exclude={"assets"} if hasattr(inp, "assets") else None))
    return out


# --- one attempt ------------------------------------------------------------------------------------------------------


@dataclass
class _Attempt:
    output: BaseModel
    tool_calls: list[str] = field(default_factory=list)
    skills: list[str] = field(default_factory=list)
    seen: Seen = field(default_factory=Seen)
    docs_read: int = 0
    docs_failed: list[str] = field(default_factory=list)


async def _crew_attempt(spec: AgentSpec, inp: BaseModel, deps: AgentDeps, metered: MeteredLlm, alias: str, limit_s: int, tags: Iterable[str]) -> _Attempt:
    from crewai import Task

    fetched: list[str] = []
    ctx = ToolContext(
        deps.web,
        deps.retriever,
        deps.settings.docs_allowlist,
        on_source=lambda url, _t: fetched.append(url),
        article_id=(getattr(inp, "article_id", "") or None),
        style=getattr(inp, "style_guide", "") or "",
        run_id=CURRENT_RUN_ID.get(),  # web_search records its searches for this flow run (D-191)
    )
    # D-303: the researcher may read the article the topic was created from, whatever its site (only within a flow run,
    # which the web app needs to allow the same host).
    if ctx.run_id:
        ctx.topic_hosts = topic_source_hosts(list(getattr(inp, "source_urls", None) or []))
    st = replace(deps.settings, crew_timeout_s=limit_s)  # this attempt's wall clock (run_crew) and per-agent time limit
    d = agent_def(spec, deps.settings, alias)

    def build(loop: asyncio.AbstractEventLoop, run: CrewRun) -> tuple[Any, list[Any]]:
        agents = build_agents([d], st, metered, loop, run, ctx, draft_id=None, purpose="crew", prompt_version=spec.prompt_version, crew=spec.crew)
        task = Task(description=task_text(spec, inp), expected_output=spec.expected_output, agent=agents[spec.key], output_pydantic=spec.output_model)
        return make_crew(agents, [task], st), [task]

    o = await run_crew(spec.crew, build, st, ctx, tags=tags)
    parsed = parse_output(o.output, spec.output_model)
    if o.status != "completed":
        raise classify(metered.last_error) if metered.last_error is not None else _from_crew_reason(o.reason or "incomplete")
    if parsed is None:
        raise _Failure("invalid_output", "the agent's final answer did not match its output schema", True)
    seen = Seen(fetched=frozenset(norm(u) for u in fetched), read_paths=frozenset(norm(i) for t, i in ctx.calls if t == "read_article"))
    return _Attempt(parsed, [t for t, _ in ctx.calls], sorted({r for refs in o.skills.values() for r in refs}), seen, len(set(seen.fetched)), list(dict.fromkeys(ctx.failed_docs)))


def _skills_block(chosen: list[agent_skills.AgentSkill]) -> str:
    if not chosen:
        return ""
    blocks = "\n\n".join(f'<skill name="{s.name}">\n{s.instructions}\n</skill>' for s in chosen)
    return f"\n\n{agent_skills.SKILLS_RULE}\n\n{blocks}"


async def _vision_attempt(spec: AgentSpec, inp: BaseModel, deps: AgentDeps, metered: MeteredLlm, alias: str, limit_s: int, tags: Iterable[str]) -> _Attempt:
    # The skill registry's skills and the admin's (D-177, D-96), as run_crew gets them; recorded however the call ends.
    registry = skill_registry()
    rs = await registry.skills_for_run(deps.web, tags)
    chosen = agent_skills.select(rs.skills, spec.crew, spec.key, frozenset(tags))
    run_id = CURRENT_RUN_ID.get()
    built, used = [(spec.crew, spec.key)], {spec.key: [s.ref for s in chosen]}
    images = [(a.media_type, a.data) for a in getattr(inp, "assets", [])]
    call = CallSpec(
        model=alias,
        purpose="crew",
        prompt_version=spec.prompt_version,
        cached_system=[UNTRUSTED, spec.system_prompt() + _skills_block(chosen)],
        user=task_text(spec, inp),
        max_tokens=_max_tokens(spec, deps.settings),
        run_id=CURRENT_RUN_ID.get(),
        agent=spec.key,
        images=images,
    )
    try:
        with span(f"crew.{spec.crew}.{spec.key}", {"crew": spec.crew, "agent": spec.key, "model": alias, "images": len(images)}):
            value, _usage = await asyncio.wait_for(metered.structured(call, spec.output_model), timeout=limit_s)
    except asyncio.CancelledError:
        registry.record_soon(registry.rows(rs.plan, run_id=run_id, crew=spec.crew, run_status="cancelled", built=built, used=used, skills=rs.skills, shadowed=rs.shadowed))
        raise
    except Exception as e:
        await registry.record_run(rs, run_id=run_id, crew=spec.crew, run_status="budget" if isinstance(e, BudgetExceeded) else "incomplete", built=built, used=used)
        raise
    await registry.record_run(rs, run_id=run_id, crew=spec.crew, run_status="completed", built=built, used=used)
    return _Attempt(value, [], [s.ref for s in chosen])


# --- run_agent --------------------------------------------------------------------------------------------------------


async def run_agent(
    agent: str | AgentSpec,
    payload: BaseModel | dict[str, Any],
    deps: AgentDeps,
    *,
    execution_id: str | None = None,
    model: str | None = None,
    tags: Iterable[str] = (),
    timeout_s: int | None = None,
    retries: int | None = None,
) -> AgentResult[Any]:
    """Run one agent once (plus retries of a transient failure). `agent`: its key ("strategist") or ref
    ("editorial_intelligence.strategist"), or a task variant of a catalogue agent (an AgentSpec with the same crew and key,
    e.g. app/agents/performance.py: the agent's identity, skills, model setting and limits, with another task, input and
    output). `payload`: its input model, or a dict validated against it. `model`: a LiteLLM alias for this execution
    only. `tags`: the run's skill tags (app/crews/skills.py)."""
    if isinstance(agent, AgentSpec):
        get_agent(agent.ref)  # a variant must be of a catalogue agent (UnknownAgent otherwise)
        spec = agent
    else:
        spec = get_agent(agent)
    settings = deps.settings
    alias = resolve_alias(spec.ref, spec.tier, settings, model)
    timeout = int(timeout_s) if timeout_s else agent_timeout(spec, settings)
    allowed = 1 + max(0, retries if retries is not None else agent_retries(spec, settings))
    tag_set = tuple(tags)
    metered = MeteredLlm(deps.llm)
    meta = ExecutionMetadata(
        execution_id=execution_id or str(uuid.uuid4()),
        run_id=CURRENT_RUN_ID.get(),
        crew=spec.crew,
        agent=spec.key,
        agent_ref=spec.ref,
        model_alias=alias,
        prompt_version=spec.prompt_version,
        mode=spec.mode,
        started_at=datetime.now(UTC).isoformat(),
    )
    started = time.monotonic()
    attempt: _Attempt | None = None
    failure: _Failure | None = None
    budget: BudgetExceeded | None = None

    attrs = {
        "crew": spec.crew,
        "agent": spec.key,
        "agent.ref": spec.ref,
        "agent.name": spec.name,
        "agent.execution_id": meta.execution_id,
        "agent.model_alias": alias,
        "agent.mode": spec.mode,
        "run_id": meta.run_id or "",
    }
    with span(f"agent.{spec.crew}.{spec.key}", attrs) as sp:
        ids = current_ids()
        meta.trace_id = ids[0] if ids else None
        try:
            inp = (
                payload
                if isinstance(payload, spec.input_model)
                else spec.input_model.model_validate(payload if isinstance(payload, dict) else payload.model_dump())
            )
        except ValidationError as e:
            inp, failure = None, _Failure("bad_input", f"the input does not match {spec.input_model.__name__}: {str(e)[:400]}", False)
        if inp is not None:
            run_once = _vision_attempt if spec.mode == "vision" else _crew_attempt
            for n in range(1, allowed + 1):
                meta.attempts = n
                metered.last_error = None
                try:
                    attempt = await run_once(spec, inp, deps, metered, alias, timeout, tag_set)
                    failure = None
                    break
                except BudgetExceeded as e:
                    budget = e
                    break
                except Exception as e:
                    failure = classify(e)
                if not failure.error.retryable or n == allowed:
                    break
                log.info(
                    f"{spec.ref}: attempt {n} of {allowed} failed ({failure.error.code}), retrying",
                    extra={
                        "event": "agent_retry",
                        "crew": spec.crew,
                        "agent": spec.key,
                        "attempt": n,
                        "code": failure.error.code,
                        "execution_id": meta.execution_id,
                        "run_id": meta.run_id,
                    },
                )
                await deps.sleep(min(MAX_BACKOFF_S, 0.5 * 2**n))
            if attempt is not None and spec.postprocess is not None:
                seen = replace(attempt.seen, given=frozenset(_given(inp)))
                attempt.output = spec.postprocess(attempt.output, inp, seen)

        status = "budget" if budget is not None else ("completed" if attempt is not None else "failed")
        _finish(meta, metered, attempt, status, started)
        for k, v in _span_numbers(meta).items():
            sp.set_attribute(k, v)
        if status != "completed":
            from opentelemetry import trace

            sp.set_status(trace.Status(trace.StatusCode.ERROR, budget.scope if budget is not None else (failure.error.code if failure else status)))
            sp.set_attribute("agent.error", (str(budget) if budget is not None else (failure.error.message if failure else status))[:300])
        _record(spec, meta, failure, budget)
        # The durable row behind the admin's Agents page (D-183, app/agents/executions.py); never fails the execution.
        await record_execution(
            meta,
            "budget" if budget is not None else (failure.error.code if failure is not None else None),
            budget.detail if budget is not None else (failure.error.message if failure is not None else None),
        )

    if budget is not None:
        raise AgentBudgetExceeded(budget, meta) from budget
    if attempt is None:
        return AgentResult(None, "failed", meta, failure.error if failure else AgentError(code="internal", message="no result"))
    return AgentResult(attempt.output, "completed", meta)


def _finish(meta: ExecutionMetadata, metered: MeteredLlm, attempt: _Attempt | None, status: str, started: float) -> None:
    t = metered.totals()
    meta.status = status
    meta.finished_at = datetime.now(UTC).isoformat()
    meta.duration_ms = int((time.monotonic() - started) * 1000)
    meta.models = t.pop("models")
    for k, v in t.items():
        setattr(meta, k, v)
    if attempt is not None:
        meta.tool_calls, meta.skills = attempt.tool_calls, attempt.skills
        meta.docs_read, meta.docs_failed = attempt.docs_read, attempt.docs_failed


def _span_numbers(meta: ExecutionMetadata) -> dict[str, Any]:
    return {
        "agent.status": meta.status,
        "agent.attempts": meta.attempts,
        "agent.duration_ms": meta.duration_ms,
        "agent.llm_calls": meta.llm_calls,
        "agent.input_tokens": meta.input_tokens,
        "agent.output_tokens": meta.output_tokens,
        "agent.cache_read_tokens": meta.cache_read_tokens,
        "agent.cache_write_tokens": meta.cache_write_tokens,
        "agent.total_tokens": meta.total_tokens,
        "agent.cost_usd": meta.cost_usd,
        "agent.tool_calls": len(meta.tool_calls),
        "agent.models": ",".join(meta.models),
        "agent.skills": ",".join(meta.skills)[:500],
    }


def _record(spec: AgentSpec, meta: ExecutionMetadata, failure: _Failure | None, budget: BudgetExceeded | None) -> None:
    metrics.AGENT_RUNS.labels(crew=metrics.crew_label(spec.crew), agent=metrics.agent_label(spec.key), status=meta.status).inc()
    metrics.AGENT_DURATION.labels(crew=metrics.crew_label(spec.crew), agent=metrics.agent_label(spec.key)).observe(meta.duration_ms / 1000)
    said = f"{spec.name} ({spec.ref}) {meta.status} in {meta.duration_ms / 1000:.1f} s on {meta.model_alias}: {count(meta.llm_calls, 'model call')}, {meta.total_tokens:,} tokens, ${meta.cost_usd:.4f}, {count(len(meta.tool_calls), 'tool call')}"
    if meta.attempts > 1:
        said += f", {meta.attempts} attempts"
    if failure is not None and meta.status == "failed":
        said += f". Error {failure.error.code}: {failure.error.message[:300]}"
    if budget is not None:
        said += f". LiteLLM refused a call over a budget: {budget.detail[:300]}"
    log.log(
        logging.INFO if meta.status == "completed" else logging.WARNING,
        said,
        extra={"event": "agent_finished", **meta.model_dump(exclude={"trace_id"}), **({"error_code": failure.error.code} if failure and meta.status == "failed" else {})},
    )
