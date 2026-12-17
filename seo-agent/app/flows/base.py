"""Shared Flow plumbing: dependencies, the base class every flow extends, and step instrumentation.

Every flow is a CrewAI `Flow[State]` with `@start` / `@listen` / `@router` methods. `SeoFlow` adds:
- `deps` (settings, LLM, web app client, retriever, run store, the runner for child runs, crew factories);
- `step(name)`: duration histogram, OTel span, a finish line in the run's log ("collect succeeded: documents 96", or
  why it failed) and the run's `current_step` while the step runs (CrewAI's persistence
  then records the finished step and the state, app/runs.py), and the step's row in the run history (app/run_history.py:
  the admin run page's step list and the step its log lines belong to). It yields a `StepRecord`: facts put in
  `record.detail` (attempts, condition results, versions, child runs, redacted input/output metadata) are merged into
  the step's row when it ends, whatever the outcome;
- `@persist(INSTANCE_ONLY)` (never CrewAI's default SQLite), no auto-created CrewAI memory, quiet console.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import re
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import Any, ClassVar, TypeVar

from crewai.flow import Flow
from pydantic import BaseModel, PrivateAttr

from .. import lineage, metrics, narrate
from ..config import Settings
from ..llm import BudgetExceeded, Llm
from ..logs import RUN_ONLY
from ..run_history import CURRENT_STEP
from ..runs import CURRENT_CORRELATION_ID, CURRENT_RUN_ID, EmergencyStop
from ..tracing import current_ids, span
from ..webapp import IDEMPOTENCY_KEY, WebApp, WebAppError

log = logging.getLogger("seo_agent.flows")

S = TypeVar("S", bound=BaseModel)
_KEY = re.compile(r"[\x21-\x7e]+")  # what the web app accepts as an Idempotency-Key (visible ASCII)


@dataclass
class Deps:
    settings: Settings
    llm: Llm
    web: WebApp
    retriever: Any
    store: Any = None  # RunStore
    runner: Any = None  # FlowRunner (child runs)
    optimization_crew: Callable[[], Any] | None = None
    report_crew: Callable[[], Any] | None = None
    promotion_crew: Callable[[], Any] | None = None
    history: Any = None  # RunHistory (app/run_history.py): steps, log lines and model calls for the admin run page
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep
    verify_delays: tuple[float, ...] = (40.0, 30.0, 60.0)
    extra: dict[str, Any] = field(default_factory=dict)


def transient(e: BaseException) -> bool:
    if isinstance(e, WebAppError):
        return e.transient
    return type(e).__name__ in {"APIConnectionError", "APITimeoutError", "RateLimitError", "InternalServerError", "OverloadedError", "ServiceUnavailableError", "ConnectError", "ReadTimeout", "RemoteProtocolError"}


async def with_retry(fn: Callable[[], Awaitable[Any]], sleep: Callable[[float], Awaitable[None]], attempts: int = 3, base: float = 2.0) -> Any:
    """Transient errors only (connection, timeout, 429, 5xx): exponential backoff. Anything else raises at once."""
    for i in range(attempts):
        try:
            return await fn()
        except Exception as e:
            if i == attempts - 1 or not transient(e):
                raise
            await sleep(min(30.0, base * (2**i)))
    raise AssertionError("unreachable")


@dataclass
class StepRecord:
    """What `SeoFlow.step()` yields: structured facts about the step, written to its run-history row when it ends."""

    name: str
    detail: dict[str, Any] = field(default_factory=dict)


class SeoFlow(Flow[S]):
    """Base class. Subclasses set FLOW (the registry name) and define their steps."""

    FLOW: ClassVar[str] = "flow"
    _skip_auto_memory: ClassVar[bool] = True  # CrewAI would otherwise create a Memory per flow (LanceDB: not installed)
    _deps: Any = PrivateAttr(default=None)

    @classmethod
    def create(cls, deps: Deps, persistence: Any) -> SeoFlow[Any]:
        f = cls(persistence=persistence, suppress_flow_events=True, tracing=False)
        f._deps = deps
        return f

    @property
    def deps(self) -> Deps:
        return self._deps

    async def stage_boundary(self, name: str) -> None:
        """KAN-162 (D-395): before each step of a recorded run, the editorial emergency mode (one cached read, shared
        with the flow switches): Stop ends the run here, as cancelled with the reason. Any other mode, no switches, or a
        flow outside a run: nothing happens. A failed read never stops a run (FlowSwitches keeps the last answer)."""
        runner = getattr(self.deps, "runner", None)
        switches = getattr(runner, "switches", None)
        if switches is None or not hasattr(switches, "mode") or not getattr(self.state, "id", None):
            return
        try:
            mode = await switches.mode()
        except Exception:
            return
        if mode == "stop":
            raise EmergencyStop(f"stopped before step {name}: editorial automation was set to Stop (Editorial → Calendar → Emergency control)")

    @asynccontextmanager
    async def step(self, name: str) -> AsyncIterator[StepRecord]:
        await self.stage_boundary(name)
        started = time.monotonic()
        store = self.deps.store
        run_id = getattr(self.state, "id", None)
        if store is not None and run_id:
            try:
                await store.update(run_id, current_step=name)
            except Exception:  # noqa: S110 - the run record must never break a flow
                pass
        token = CURRENT_RUN_ID.set(str(run_id)) if run_id else None  # model calls in this step carry CallSpec.run_id
        step_token = CURRENT_STEP.set(name)  # this step's log lines (crew threads: RunHistory's per-run map)
        history = getattr(self.deps, "history", None) if run_id else None
        # KAN-205 (D-410): the stage's lineage (article, revision, run, stage, attempt) and its tally of model calls,
        # closed into one immutable stage record when the step ends, whatever the outcome.
        lin = lineage.lineage_of_state(self.state, str(run_id) if run_id else None, name)
        lin_token = lineage.CURRENT_LINEAGE.set(lin)
        tally = lineage.open_tally(str(run_id)) if run_id else None
        attrs: dict[str, Any] = {"flow": self.FLOW, "step": name, "run_id": run_id or ""}
        if lineage.export_enabled():
            attrs.update(lin.attrs())
        try:
            step_id = await history.step_started(str(run_id), name) if history is not None else None
            with span(f"flow.{self.FLOW}.{name}", attrs):
                failed: str | None = None
                detail: str | None = None
                record = StepRecord(name)
                try:
                    yield record
                except BaseException as e:
                    failed = type(e).__name__
                    detail = f"{failed}: {str(e)[:500]}" if str(e) else failed
                    raise
                finally:
                    seconds = time.monotonic() - started
                    metrics.STEP_DURATION.labels(flow=metrics.flow_label(self.FLOW), step=name).observe(seconds)
                    said = narrate.facts(record.detail, skip=("input", "output", "answer", "attempts", "when", "condition", "label", "kind", "id"))
                    if failed is None:
                        msg = f"{name} succeeded" + (f": {said}" if said else "")
                    elif failed in ("CancelledError", "EmergencyStop"):
                        msg = f"{name} cancelled"
                    else:
                        msg = f"{name} failed: {detail}"
                    log.log(
                        logging.WARNING if failed and failed not in ("CancelledError", "EmergencyStop") else logging.INFO,
                        msg,
                        extra={"event": "flow_step", "flow": self.FLOW, "step": name, "seconds": round(seconds, 3), "status": "error" if failed else "ok", "error": failed},
                    )
                    status = "succeeded" if failed is None else ("cancelled" if failed in ("CancelledError", "EmergencyStop") else "failed")
                    if history is not None:
                        if record.detail:
                            await history.step_detail(step_id, record.detail)
                        await history.step_finished(str(run_id), step_id, name, status, detail, seconds)
                    if tally is not None:
                        lineage.close_tally(str(run_id), tally)
                        ids = current_ids()
                        await lineage.record_stage(
                            lineage.stage_execution(lin, self.FLOW, status, tally, correlation_id=CURRENT_CORRELATION_ID.get(), trace_id=ids[0] if ids else None, error_type=failed)
                        )
                        tally = None
        finally:
            if tally is not None:  # the history write above raised: the tally is still dropped
                lineage.close_tally(str(run_id), tally)
            lineage.CURRENT_LINEAGE.reset(lin_token)
            CURRENT_STEP.reset(step_token)
            if token is not None:
                CURRENT_RUN_ID.reset(token)

    def add_budget_cost(self, e: BudgetExceeded) -> None:
        """A crew stopped by the budget still spent tokens (crews.common.CrewBudgetExceeded): count them on the run."""
        self.state.add_cost(float(getattr(e, "cost_usd", 0.0) or 0.0), int(getattr(e, "tokens", 0) or 0))

    async def retry(self, fn: Callable[[], Awaitable[Any]]) -> Any:
        return await with_retry(fn, self.deps.sleep)

    def once_key(self, name: str) -> str | None:
        """The idempotency key of side effect `name` in this run: `<run id>:<flow>:<name>`. The run id stays the same over
        a run's retried attempts (D-176) and changes with a new run, so a retry does the side effect once and a rerun
        does it again. A flow outside a recorded run has CrewAI's own random state id, so its keys match no other flow's.
        None only without any state id: then the call carries no key."""
        run_id = str(getattr(self.state, "id", "") or "")
        if not run_id:
            return None
        key = f"{run_id}:{self.FLOW}:{name}"
        return key if len(key) <= 200 and _KEY.fullmatch(key) else f"{run_id}:{hashlib.sha256(key.encode()).hexdigest()[:40]}"

    async def once(self, name: str, fn: Callable[[], Awaitable[Any]], *, retry: bool = True) -> Any:
        """Step idempotency (D-184): `fn` makes one state-changing call to the web app that this run must make once (a
        notification, a search-engine submission). It carries the key `once_key(name)`, so the web app does it once and
        answers a repeat (a retried attempt, a retried HTTP call) from the first time. Give each side effect in a flow its
        own name, with the id it concerns if the flow does it for several. Not for calls whose body changes from one
        attempt to the next by design (a draft a crew writes again): those are upserts and need no key."""
        token = IDEMPOTENCY_KEY.set(self.once_key(name))
        try:
            return await (self.retry(fn) if retry else fn())
        finally:
            IDEMPOTENCY_KEY.reset(token)


def log_validation(logger: logging.Logger, report: dict[str, Any], *, retry: bool) -> None:
    """The web app's checks on a draft, in words: errors block (and may get one more attempt), flags go to the reviewer."""
    errors = [str(e) for e in (report.get("errors") or [])]
    flags = list(report.get("flags") or [])
    if errors:
        logger.warning(
            f"Validation: {narrate.count(len(errors), 'error')} ({'; '.join(errors[:3])}{'; …' if len(errors) > 3 else ''})" + (". Trying once more with these errors" if retry else ""),
            extra={"event": "draft_validation", "errors": len(errors), "flags": len(flags), RUN_ONLY: {"all_errors": errors[:20]}},
        )
    else:
        logger.info(f"Validation passed: no errors, {narrate.count(len(flags), 'flag')} for the reviewer", extra={"event": "draft_validation", "errors": 0, "flags": len(flags), RUN_ONLY: {"flags": flags[:20]}})
