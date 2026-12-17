"""Flow runs: the `seo_flow_runs` table, CrewAI's Postgres persistence, advisory locks, and the run manager.

- `seo_flow_runs` (web migration 0016) is the single record of every flow run: status (queued | running | succeeded
  | failed | cancelled | paused_budget), current step, the typed state CrewAI persists after each step, outputs,
  error, tokens, cost, trigger and correlation id. The admin UI, the MCP `list_flow_runs` tool and the alerts read it.
- `PgFlowPersistence` is a CrewAI `FlowPersistence` that writes the state into that row. CrewAI's default local SQLite
  persistence is never used: every flow class is decorated with `@persist(INSTANCE_ONLY)`, a backend that refuses
  to work, and every flow instance gets a `PgFlowPersistence` (an instance backend overrides the class one).
- One active run per flow + target: a partial unique index on (flow_name, target_id) for queued/running rows, and a
  Postgres session advisory lock held on a dedicated connection for the whole run (a crashed pod's connection
  closes, so its locks go with it).
- Several agents at once (D-105: one agent container in every site pod, so as many agents as the site has pods). A run
  executes in the process that started it; Postgres is the only thing they share. The run's advisory lock says that
  its process is alive: a queued/running row whose lock nobody holds belongs to a process that is gone.
- A run that dies mid-way is not resumed: at start-up and then every SWEEP_EVERY_S, each agent marks failed
  ("interrupted by a restart") the queued/running rows that no live process runs: their lock is free, or they are
  older than the flow wall-clock limit plus a margin (a lock a dead node's connection still holds). Rows younger than
  ORPHAN_GRACE_S are left alone (a kickoff takes its lock just after creating its row). A rerun starts from the
  beginning; every step is idempotent (upserts, one open draft per article, the approval is single-use).
- A drafting run that ends without saving its draft (fails, times out, is cancelled or stopped, or its pod is lost)
  marks the draft generation_failed, so the review page offers Regenerate. The same sweep then asks the web app to
  do that for every draft still "generating" with no queued/running run, untouched for the flow wall-clock limit
  plus ORPHAN_STALE_MARGIN_S (`reconcile_drafts`): the best-effort marking above failed, a pod died without reporting,
  or a draft was reserved for a run that was never created (21 such drafts were stuck on 2026-12-05).
- A run ended by another agent (cancelled from a request that reached another pod, or swept) is stopped here within
  WATCH_EVERY_S: each agent checks the rows of the runs it executes and cancels the ones that ended elsewhere,
  without writing over the status the other agent recorded.
- Isolated execution (D-114, docs/seo/EXECUTION.md; FlowRunner.isolated): nothing runs in the process that takes a
  kickoff. It only records the run (queued, executor "kubernetes"); the execution manager (app/execution/) creates one
  Kubernetes Job per run, and the Job's pod (app/runner.py) claims the row (queued → running) and runs it. The manager,
  not the lock sweep, decides when such a run is lost: its Job says so.
- Workflows (D-176, app/workflows/, docs/seo/EXECUTION.md "Workflows"): each flow has a definition (version, output
  schema, retry policy, time limit, runs at once, event triggers). The lifecycle is
  queued → running → succeeded | failed | timed_out | cancelled | paused_budget, and, for a workflow that may be
  retried, failed/timed out → retrying → queued (the next attempt, after an exponential backoff) → running → …
  One row is the whole execution: `attempt` and `max_attempts`, the earlier attempts in `attempts`, the topic
  candidate, calendar item and article ids it concerns, the run whose end started it (`trigger_run_id`; not
  `parent_run_id`, which is the running run whose step started it and waits for it). A retrying run still holds its flow +
  target (the unique index counts it), so nothing else starts meanwhile. When a run ends, the workflows waiting for it
  start (app/workflows/events.py), with the same correlation id.
- The columns of migration 0074 are used once the web app has applied it (`PgRunStore.has_engine`): before that, a
  run is recorded as before (no retries, no events, a time limit is "failed").
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import time
import uuid
from collections.abc import Callable
from contextvars import ContextVar
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, Protocol

import psycopg
from crewai.flow.persistence.base import FlowPersistence
from pydantic import BaseModel, ConfigDict, PrivateAttr

from . import lineage, metrics, narrate, tracing
from .workflows import failures
from .workflows.retry import backoff_s, max_attempts, should_retry
from .workflows.stages import CURRENT_LEDGER, NeedsReconciliation, classify_end

log = logging.getLogger("seo_agent.runs")

# Phase 02 G-RUN-11: on 2026-12-14 a burst of run pods used up the database's connections and nine runs failed with a
# bare "PoolTimeout". The run's error now says what it means and which setting holds runs back (docs/seo/EXECUTION.md).
POOL_TIMEOUT_HINT = (
    "the database had no free connection in time: more run pods at once than its connection limit allows. "
    'Lower AI & SEO -> Settings -> Agent limits -> "Flow pods at once" (FLOW_MAX_CONCURRENT), then run it again'
)


def run_error_text(e: BaseException) -> str:
    """The error a failed run records: the exception, with what to do about it when that is known."""
    text = f"{type(e).__name__}: {str(e)[:500]}"
    try:
        from psycopg_pool import PoolTimeout
    except ImportError:  # pragma: no cover - psycopg_pool ships with the agent
        return text
    return f"{text} ({POOL_TIMEOUT_HINT})" if isinstance(e, PoolTimeout) else text
# How a run was started, in its first log line.
TRIGGER_WORDS = {"manual": "started by hand", "cron": "on its schedule", "schedule": "on its schedule", "flow": "by another flow", "api": "through the API", "mcp": "through MCP", "review": "from the review queue", "approval": "by an approval", "event": "after the run it waits for ended", "publication": "by the web app's publication tick"}
# The three kinds of trigger (D-176): a person (or MCP, an approval), a schedule (the publication tick, D-181, publishes a
# post at its scheduled time), an event (another run).
TRIGGER_TYPES = {"cron": "scheduled", "schedule": "scheduled", "event": "event", "flow": "event", "publication": "scheduled"}

# One run per flow + target among these (the unique index), and cancel stops them.
ACTIVE = ("queued", "running", "retrying")
# Waiting for, or holding, a process or pod now. A retrying run holds neither until its next attempt is queued.
LIVE = ("queued", "running")
TERMINAL = ("succeeded", "failed", "cancelled", "paused_budget", "timed_out")
# Ends that a retry policy may turn into "retrying".
RETRIABLE_ENDS = ("failed", "timed_out")
# Local mode: how often a run waiting for a slot of its workflow (WorkflowDefinition.max_concurrent) looks again.
SLOT_WAIT_S = 2.0
# Several agents (module docstring): how often each one stops its runs that ended elsewhere, and sweeps orphans.
WATCH_EVERY_S = 5.0
SWEEP_EVERY_S = 60.0
# A row this young may belong to a kickoff in another process that has not taken its lock yet: never swept.
ORPHAN_GRACE_S = 30.0
# A row older than the flow wall-clock limit plus this is swept even if its lock is still held (by a connection of a
# node that died, which Postgres only notices when TCP keepalive gives up): a live run would have timed out itself.
ORPHAN_STALE_MARGIN_S = 300.0
ORPHAN_ERROR = "interrupted by a restart; rerun to start again"
# Isolated execution: a queued run normally gets its pod within seconds (app/execution/manager.py). One still queued,
# untouched, this long has nobody to start it (the execution manager is down or never leads) and would hold its
# (flow, target) slot for ever (Phase 01 G-RUN-2): the sweep fails it so the next kickoff can run. Long enough for a
# backlog held back by FLOW_MAX_CONCURRENT or a workflow's own limit to drain.
QUEUED_MAX_WAIT_S = float(os.environ.get("FLOW_QUEUE_MAX_WAIT_SECONDS") or 3 * 3600)
QUEUED_TOO_LONG_ERROR = "waited {minutes} minutes in the queue and no pod started it (is the execution manager running?); rerun to start again"
# Business outcomes that make the run itself "failed" (the draft records the reason; alerts count these).
LOCK_RETRY_S = (2.0, 5.0, 15.0, 30.0)  # waits between tries for a run's lock while the database is busy
FAILED_OUTCOMES = {"generation_failed", "publish_failed", "verify_failed", "report_mismatch", "failed"}
# Outcomes a flow reports without raising that still mean it did not do its job (Phase 01 G-EV-1): recorded "failed"
# (error_type "outcome") so run history, metrics, alerts and events see them. Each one already tells the calendar item
# or draft itself; the run's status now agrees. Kept "succeeded" on purpose: images_partial (the cover and the article
# are usable; the failed images are listed on the item), publish_refused (the publication guard refused a claim the web
# app no longer grants: the guard working, recorded on the attempt) and nothing_stored (validation ran; scheduling of
# topics validated earlier still follows it).
SOFT_FAILED_OUTCOMES = {"research_failed", "research_insufficient", "images_failed", "failed_validation", "unverified", "incomplete"}
# The flow run the current task belongs to (set by FlowRunner._drive and SeoFlow.step). Crews copy it into
# CallSpec.run_id so every model call can be attributed to its run.
CURRENT_RUN_ID: ContextVar[str | None] = ContextVar("seo_flow_run_id", default=None)
# The correlation id of the run the current task belongs to: every log line has it (app/logs.py), and a run started by
# this one (a child, or an event when it ends) keeps it, so one id finds a whole chain of workflows.
CURRENT_CORRELATION_ID: ContextVar[str | None] = ContextVar("seo_flow_correlation_id", default=None)
# `executor` of a run that a pod of its own runs; None/absent: the process that recorded it runs it.
ISOLATED = "kubernetes"
BUILD = os.environ.get("GIT_SHA", "dev")
# What the run being executed in a run pod is made of (the release, crew and flow versions), saved as its `definition`.
RUN_DEFINITION: ContextVar[dict[str, Any] | None] = ContextVar("seo_flow_run_definition", default=None)


def record_definition(key: str, value: Any, name: str | None = None) -> None:
    """Notes a version this run uses (no-op outside a run pod). The dict is shared with the run's step tasks."""
    d = RUN_DEFINITION.get()
    if d is None:
        return
    if name is None:
        d[key] = value
    else:
        d.setdefault(key, {})[name] = value


def _jsonable(v: Any) -> Any:
    return json.loads(json.dumps(v, default=str))


def _state_dict(state: Any) -> dict[str, Any]:
    return state.model_dump(mode="json") if isinstance(state, BaseModel) else _jsonable(dict(state))


class RunConflict(Exception):
    def __init__(self, existing: dict[str, Any]):
        super().__init__("an active run exists for this flow and target")
        self.existing = existing


class RunError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


class EmergencyStop(BaseException):
    """KAN-162 (D-395): editorial automation was set to Stop. Raised by SeoFlow.step at the next stage boundary and
    recorded as the run's cancellation with this message. A BaseException, like asyncio.CancelledError, so a step's own
    `except Exception` (retries, fallbacks) never swallows it."""


# --- Store --------------------------------------------------------------------------------------------------------

# The five after "actor" came with web migration 0048 (isolated execution); a run that needs none of them never names
# them. ENGINE_COLS came with migration 0074 (D-176): named only once the table has them (PgRunStore.has_engine).
_COLS = ("flow_name", "target_id", "draft_id", "status", "current_step", "state_json", "inputs", "outputs", "error", "tokens", "cost_usd", "started_at", "finished_at", "triggered_by", "correlation_id", "actor", "executor", "parent_run_id", "idempotency_key", "definition", "pod_metrics",
         "workflow_version", "attempt", "max_attempts", "next_attempt_at", "running_at", "claimed_at", "error_type", "attempts", "article_ids", "topic_ids", "calendar_ids", "trigger_run_id", "events_pending")  # fmt: skip
ENGINE_COLS = frozenset({"workflow_version", "attempt", "max_attempts", "next_attempt_at", "running_at", "claimed_at", "error_type", "attempts", "article_ids", "topic_ids", "calendar_ids", "trigger_run_id", "events_pending"})
_JSON = ("state_json", "inputs", "outputs", "definition", "pod_metrics", "attempts")
_ARRAYS = ("article_ids", "topic_ids", "calendar_ids")
# Engine columns read without failing before migration 0074 (a missing key is null): to_jsonb of the whole row.
_ENGINE_READ = """coalesce((to_jsonb(seo_flow_runs) ->> 'attempt')::int, 1) as attempt, coalesce((to_jsonb(seo_flow_runs) ->> 'max_attempts')::int, 1) as max_attempts,
                  to_jsonb(seo_flow_runs) ->> 'workflow_version' as workflow_version, correlation_id"""
# How long "the table has no engine columns yet" is believed before asking again (the web app applies 0074 when it starts).
ENGINE_RECHECK_S = 30.0


def _cast(k: str) -> str:
    return "::jsonb" if k in _JSON else ("::text[]" if k in _ARRAYS else "")


class RunStore(Protocol):
    async def create(self, row: dict[str, Any]) -> dict[str, Any]: ...
    async def update(self, run_id: str, **fields: Any) -> None: ...
    async def finish(self, run_id: str, **fields: Any) -> bool: ...
    async def get(self, run_id: str) -> dict[str, Any] | None: ...
    async def list_runs(self, *, flow: str | None = None, status: str | None = None, draft_id: str | None = None, limit: int = 20, before: str | None = None) -> list[dict[str, Any]]: ...
    async def count_status(self, status: str) -> int: ...
    async def active_runs(self, older_than_s: float) -> list[dict[str, Any]]: ...
    async def fail_orphan(self, run_id: str) -> dict[str, Any] | None: ...
    async def statuses(self, run_ids: list[str]) -> dict[str, str]: ...
    async def recent_kickoffs(self, actor: str, since_s: int) -> int: ...
    # Isolated execution (app/execution/).
    async def by_idempotency_key(self, flow: str, key: str) -> dict[str, Any] | None: ...
    async def claim(self, run_id: str) -> bool: ...
    async def fail_active(
        self, run_id: str, error: str, *, status: str = "failed", error_type: str | None = None, events_pending: bool = False, only_from: tuple[str, ...] = ...
    ) -> dict[str, Any] | None: ...
    async def isolated_active(self) -> list[dict[str, Any]]: ...
    async def runs_with_pod_metrics(self) -> list[str]: ...
    async def take_pod_metrics(self, run_id: str) -> dict[str, Any] | None: ...
    # Workflows (D-176).
    async def has_engine(self) -> bool: ...
    async def schedule_retry(self, run_id: str, *, delay_s: float, error: str | None, error_type: str, attempts: list[dict[str, Any]]) -> dict[str, Any] | None: ...
    async def requeue_due(self, limit: int = 20) -> list[dict[str, Any]]: ...
    async def retry_now(self, run_id: str) -> bool: ...
    async def pending_events(self, older_than_s: float, limit: int = 50) -> list[dict[str, Any]]: ...


class PgRunStore:
    def __init__(self, pool: Any):
        self.pool = pool
        self._engine: bool | None = None
        self._engine_checked = 0.0

    async def has_engine(self) -> bool:
        """Whether migration 0074 (D-176) is applied. True is kept; False is asked again after ENGINE_RECHECK_S."""
        if self._engine or (self._engine is False and time.monotonic() - self._engine_checked < ENGINE_RECHECK_S):
            return bool(self._engine)
        try:
            async with self.pool.connection() as c:
                await c.execute("select attempt, events_pending, article_ids from seo_flow_runs limit 0")
            self._engine = True
        except psycopg.errors.UndefinedColumn:
            self._engine = False
            log.warning("seo_flow_runs has no workflow columns yet (moks-cms migration 0074): runs are recorded as before", extra={"event": "workflow_columns_missing"})
        self._engine_checked = time.monotonic()
        return self._engine

    async def _fields(self, fields: dict[str, Any]) -> dict[str, Any]:
        f = {k: v for k, v in fields.items() if k in _COLS}
        if not await self.has_engine():
            f = {k: v for k, v in f.items() if k not in ENGINE_COLS}
            if f.get("status") in ("timed_out", "retrying"):  # the old CHECK has neither
                f["status"] = "failed"
        for k in _JSON:
            if k in f and f[k] is not None:
                f[k] = json.dumps(f[k], default=str)
        return f

    async def create(self, row: dict[str, Any]) -> dict[str, Any]:
        f = await self._fields(row)
        cols = ", ".join(f)
        vals = ", ".join(f"%({k})s" + _cast(k) for k in f)
        async with self.pool.connection() as c:
            # Column names come only from the fixed _COLS allowlist; values are bound parameters.
            cur = await c.execute(
                f"insert into seo_flow_runs (run_id, {cols}) values (%(run_id)s, {vals}) on conflict do nothing returning *",  # noqa: S608
                {"run_id": row["run_id"], **f},
            )
            got = await cur.fetchone()
            if got:
                return dict(got)
            existing = None
            if row.get("idempotency_key"):
                cur = await c.execute("select * from seo_flow_runs where flow_name = %s and idempotency_key = %s", (row["flow_name"], row["idempotency_key"]))
                existing = await cur.fetchone()
            if not existing:
                cur = await c.execute(
                    "select * from seo_flow_runs where flow_name = %s and target_id = %s and status in ('queued', 'running', 'retrying') order by started_at desc limit 1",
                    (row["flow_name"], row["target_id"]),
                )
                existing = await cur.fetchone()
        raise RunConflict(dict(existing) if existing else {"flow_name": row["flow_name"], "target_id": row["target_id"]})

    async def update(self, run_id: str, **fields: Any) -> None:
        f = await self._fields(fields)
        if not f:
            return
        sets = ", ".join(f"{k} = %({k})s" + _cast(k) for k in f)
        async with self.pool.connection() as c:
            await c.execute(f"update seo_flow_runs set {sets}, updated_at = now() where run_id = %(run_id)s", {"run_id": run_id, **f})  # noqa: S608

    async def finish(self, run_id: str, **fields: Any) -> bool:
        """Records a run's end only while it is still going (D-340): a run another agent cancelled or ended keeps that
        end, so a late finish can neither overwrite a cancel nor end a run twice. False when it had ended already."""
        f = await self._fields(fields)
        sets = ", ".join(f"{k} = %({k})s" + _cast(k) for k in f)
        async with self.pool.connection() as c:
            cur = await c.execute(
                f"update seo_flow_runs set {sets}, updated_at = now() where run_id = %(run_id)s and status in ('queued', 'running', 'retrying') returning run_id",  # noqa: S608
                {"run_id": run_id, **f},
            )
            return await cur.fetchone() is not None

    async def get(self, run_id: str) -> dict[str, Any] | None:
        async with self.pool.connection() as c:
            cur = await c.execute("select * from seo_flow_runs where run_id::text = %s", (run_id,))
            r = await cur.fetchone()
            return dict(r) if r else None

    async def list_runs(self, *, flow: str | None = None, status: str | None = None, draft_id: str | None = None, limit: int = 20, before: str | None = None) -> list[dict[str, Any]]:
        where: list[str] = ["true"]
        args: list[Any] = []
        for col, val in (("flow_name", flow), ("status", status), ("draft_id::text", draft_id)):
            if val:
                where.append(f"{col} = %s")
                args.append(val)
        if before:
            where.append("started_at < %s::timestamptz")
            args.append(before)
        args.append(max(1, min(limit, 50)))
        async with self.pool.connection() as c:
            cur = await c.execute(f"select * from seo_flow_runs where {' and '.join(where)} order by started_at desc limit %s", args)  # noqa: S608
            return [dict(r) for r in await cur.fetchall()]

    async def count_status(self, status: str) -> int:
        async with self.pool.connection() as c:
            cur = await c.execute("select count(*)::int as n from seo_flow_runs where status = %s", (status,))
            return int((await cur.fetchone())["n"])

    async def active_runs(self, older_than_s: float) -> list[dict[str, Any]]:
        """Queued/running rows recorded and last touched more than `older_than_s` ago, with the age of their current
        attempt by the database's clock (`age_s`), so the agents' own clocks never matter. A retrying row is not here:
        no process holds it while it waits."""
        async with self.pool.connection() as c:
            cur = await c.execute(
                """select run_id, flow_name, target_id, draft_id, status,
                          extract(epoch from now() - coalesce((to_jsonb(seo_flow_runs) ->> 'claimed_at')::timestamptz, started_at))::float8 as age_s,
                          extract(epoch from now() - updated_at)::float8 as idle_s,
                          to_jsonb(seo_flow_runs) ->> 'executor' as executor
                     from seo_flow_runs where status in ('queued', 'running') and started_at < now() - make_interval(secs => %s)
                      and updated_at < now() - make_interval(secs => %s)
                     order by started_at""",
                (older_than_s, older_than_s),
            )
            return [dict(r) for r in await cur.fetchall()]

    async def fail_orphan(self, run_id: str) -> dict[str, Any] | None:
        """Marks one orphaned run failed. None when it is no longer queued/running (it ended, or another agent swept it)."""
        return await self.fail_active(run_id, ORPHAN_ERROR, error_type="lost")

    async def fail_active(
        self, run_id: str, error: str, *, status: str = "failed", error_type: str | None = None, events_pending: bool = False, only_from: tuple[str, ...] = LIVE
    ) -> dict[str, Any] | None:
        """Ends a queued/running run that nobody will end (its process or pod is gone): `status` failed or timed_out.
        With the engine columns, its kind of failure and whether its events are due are written in the same UPDATE.
        `only_from` narrows the statuses it may end (("queued",): never a run a pod claimed meanwhile)."""
        froms = [x for x in only_from if x in LIVE]
        async with self.pool.connection() as c:
            if await self.has_engine():
                cur = await c.execute(
                    """update seo_flow_runs set status = %s, error = %s, error_type = %s, events_pending = %s, finished_at = now(), updated_at = now()
                         where run_id = %s and status = any(%s) returning *""",
                    (status, error, error_type, events_pending, run_id, froms),
                )
            else:
                cur = await c.execute(
                    """update seo_flow_runs set status = 'failed', error = %s, finished_at = now(), updated_at = now()
                         where run_id = %s and status = any(%s) returning *""",
                    (error, run_id, froms),
                )
            got = await cur.fetchone()
            return dict(got) if got else None

    async def by_idempotency_key(self, flow: str, key: str) -> dict[str, Any] | None:
        async with self.pool.connection() as c:
            cur = await c.execute("select * from seo_flow_runs where flow_name = %s and idempotency_key = %s", (flow, key))
            got = await cur.fetchone()
            return dict(got) if got else None

    async def claim(self, run_id: str) -> bool:
        """queued → running, once: the run pod's claim. False when it was cancelled or claimed already."""
        engine = await self.has_engine()
        sets = "status = 'running', updated_at = now()" + (", running_at = coalesce(running_at, now()), claimed_at = now()" if engine else "")
        async with self.pool.connection() as c:
            cur = await c.execute(f"update seo_flow_runs set {sets} where run_id = %s and status = 'queued' returning run_id", (run_id,))  # noqa: S608
            return bool(await cur.fetchone())

    async def isolated_active(self) -> list[dict[str, Any]]:
        async with self.pool.connection() as c:
            cur = await c.execute(
                f"""select run_id::text as run_id, flow_name, run_number, target_id, draft_id, status, triggered_by, parent_run_id::text as parent_run_id,
                          extract(epoch from now() - started_at)::float8 as age_s, extract(epoch from now() - updated_at)::float8 as idle_s, {_ENGINE_READ}
                     from seo_flow_runs where executor = 'kubernetes' and status in ('queued', 'running') order by started_at"""  # noqa: S608
            )
            return [dict(r) for r in await cur.fetchall()]

    async def runs_with_pod_metrics(self) -> list[str]:
        async with self.pool.connection() as c:
            cur = await c.execute("select run_id::text as run_id from seo_flow_runs where pod_metrics is not null limit 100")
            return [str(r["run_id"]) for r in await cur.fetchall()]

    async def take_pod_metrics(self, run_id: str) -> dict[str, Any] | None:
        """Reads and clears in one statement, so one manager counts each run once."""
        async with self.pool.connection() as c:
            cur = await c.execute(
                """update seo_flow_runs t set pod_metrics = null
                     from (select run_id, pod_metrics from seo_flow_runs where run_id::text = %s and pod_metrics is not null for update) old
                    where t.run_id = old.run_id returning old.pod_metrics as pod_metrics""",
                (run_id,),
            )
            got = await cur.fetchone()
            return dict(got["pod_metrics"]) if got else None

    async def schedule_retry(self, run_id: str, *, delay_s: float, error: str | None, error_type: str, attempts: list[dict[str, Any]]) -> dict[str, Any] | None:
        """queued/running → retrying, its next attempt due in `delay_s` (the database's clock). None when the run is no
        longer live (cancelled or ended meanwhile): then nothing is written."""
        async with self.pool.connection() as c:
            cur = await c.execute(
                """update seo_flow_runs set status = 'retrying', next_attempt_at = now() + make_interval(secs => %s), error = %s, error_type = %s,
                          attempts = %s::jsonb, current_step = null, updated_at = now()
                     where run_id = %s and status in ('queued', 'running') returning *""",
                (delay_s, error, error_type, json.dumps(attempts, default=str), run_id),
            )
            got = await cur.fetchone()
            return dict(got) if got else None

    async def requeue_due(self, limit: int = 20) -> list[dict[str, Any]]:
        """retrying → queued for every run whose next attempt is due, the attempt counted up, in one statement (skip
        locked: two managers or agents never take the same row)."""
        if not await self.has_engine():
            return []
        async with self.pool.connection() as c:
            cur = await c.execute(
                """update seo_flow_runs t set status = 'queued', attempt = t.attempt + 1, next_attempt_at = null, claimed_at = null, updated_at = now()
                     from (select run_id from seo_flow_runs where status = 'retrying' and next_attempt_at <= now() order by next_attempt_at limit %s for update skip locked) due
                    where t.run_id = due.run_id and t.status = 'retrying' returning t.*""",
                (limit,),
            )
            return [dict(r) for r in await cur.fetchall()]

    async def retry_now(self, run_id: str) -> bool:
        async with self.pool.connection() as c:
            cur = await c.execute("update seo_flow_runs set next_attempt_at = now(), updated_at = now() where run_id::text = %s and status = 'retrying' returning run_id", (run_id,))
            return bool(await cur.fetchone())

    async def pending_events(self, older_than_s: float, limit: int = 50) -> list[dict[str, Any]]:
        if not await self.has_engine():
            return []
        async with self.pool.connection() as c:
            cur = await c.execute(
                "select * from seo_flow_runs where events_pending and updated_at < now() - make_interval(secs => %s) order by finished_at limit %s",
                (older_than_s, limit),
            )
            return [dict(r) for r in await cur.fetchall()]

    async def statuses(self, run_ids: list[str]) -> dict[str, str]:
        if not run_ids:
            return {}
        async with self.pool.connection() as c:
            cur = await c.execute("select run_id::text as run_id, status from seo_flow_runs where run_id::text = any(%s)", (list(run_ids),))
            return {str(r["run_id"]): str(r["status"]) for r in await cur.fetchall()}

    async def recent_kickoffs(self, actor: str, since_s: int) -> int:
        async with self.pool.connection() as c:
            cur = await c.execute("select count(*)::int as n from seo_flow_runs where actor = %s and started_at > now() - make_interval(secs => %s)", (actor, since_s))
            return int((await cur.fetchone())["n"])


@dataclass
class MemoryRunStore:
    rows: dict[str, dict[str, Any]] = field(default_factory=dict)
    # A stand-in for the database's clock (tests move it to make a retry due).
    clock: Callable[[], datetime] = lambda: datetime.now(UTC)

    async def has_engine(self) -> bool:
        return True

    async def create(self, row: dict[str, Any]) -> dict[str, Any]:
        if row.get("idempotency_key"):
            same = await self.by_idempotency_key(row["flow_name"], row["idempotency_key"])
            if same:
                raise RunConflict(same)
        for r in self.rows.values():
            if r["flow_name"] == row["flow_name"] and r["target_id"] == row["target_id"] and r["status"] in ACTIVE:
                raise RunConflict(r)
        now = self.clock()
        r = {"tokens": 0, "cost_usd": 0.0, "started_at": now, "updated_at": now, "finished_at": None, "current_step": None, "error": None, "outputs": None, "state_json": None,
             "attempt": 1, "max_attempts": 1, "attempts": [], "article_ids": [], "topic_ids": [], "calendar_ids": [], "events_pending": False, "next_attempt_at": None, "running_at": None, "claimed_at": None, "error_type": None, **_jsonable(row)}  # fmt: skip
        r["started_at"] = now
        if r.get("run_number") is None:  # as the database does (moks-cms migration 0036): #N per flow
            r["run_number"] = 1 + max((x.get("run_number") or 0 for x in self.rows.values() if x["flow_name"] == r["flow_name"]), default=0)
        self.rows[row["run_id"]] = r
        return r

    async def update(self, run_id: str, **fields: Any) -> None:
        if run_id in self.rows:
            self.rows[run_id].update({k: (_jsonable(v) if k in _JSON else v) for k, v in fields.items() if k in _COLS})
            self.rows[run_id]["updated_at"] = self.clock()

    async def finish(self, run_id: str, **fields: Any) -> bool:
        r = self.rows.get(run_id)
        if r is None or r["status"] not in ACTIVE:
            return False
        await self.update(run_id, **fields)
        return True

    async def get(self, run_id: str) -> dict[str, Any] | None:
        return self.rows.get(run_id)

    async def list_runs(self, *, flow: str | None = None, status: str | None = None, draft_id: str | None = None, limit: int = 20, before: str | None = None) -> list[dict[str, Any]]:
        out = [r for r in self.rows.values() if (not flow or r["flow_name"] == flow) and (not status or r["status"] == status) and (not draft_id or r.get("draft_id") == draft_id)]
        out.sort(key=lambda r: r["started_at"], reverse=True)
        if before:
            out = [r for r in out if r["started_at"].isoformat() < before]
        return out[: max(1, min(limit, 50))]

    async def count_status(self, status: str) -> int:
        return sum(1 for r in self.rows.values() if r["status"] == status)

    async def active_runs(self, older_than_s: float) -> list[dict[str, Any]]:
        now = self.clock()
        out = []
        for r in sorted(self.rows.values(), key=lambda r: r["started_at"]):
            age = (now - (r.get("claimed_at") or r["started_at"])).total_seconds()
            idle = (now - (r.get("updated_at") or r["started_at"])).total_seconds()
            if r["status"] in LIVE and (now - r["started_at"]).total_seconds() > older_than_s and idle > older_than_s:
                out.append({**r, "age_s": age, "idle_s": idle})
        return out

    async def fail_orphan(self, run_id: str) -> dict[str, Any] | None:
        return await self.fail_active(run_id, ORPHAN_ERROR, error_type="lost")

    async def fail_active(
        self, run_id: str, error: str, *, status: str = "failed", error_type: str | None = None, events_pending: bool = False, only_from: tuple[str, ...] = LIVE
    ) -> dict[str, Any] | None:
        r = self.rows.get(run_id)
        if r is None or r["status"] not in LIVE or r["status"] not in only_from:
            return None
        r.update(status=status, error=error, error_type=error_type, events_pending=events_pending, finished_at=self.clock(), updated_at=self.clock())
        return r

    async def by_idempotency_key(self, flow: str, key: str) -> dict[str, Any] | None:
        return next((r for r in self.rows.values() if r["flow_name"] == flow and r.get("idempotency_key") == key), None)

    async def claim(self, run_id: str) -> bool:
        r = self.rows.get(run_id)
        if r is None or r["status"] != "queued":
            return False
        now = self.clock()
        r.update(status="running", updated_at=now, running_at=r.get("running_at") or now, claimed_at=now)
        return True

    async def isolated_active(self) -> list[dict[str, Any]]:
        now = self.clock()
        rows = sorted((r for r in self.rows.values() if r.get("executor") == ISOLATED and r["status"] in LIVE), key=lambda r: r["started_at"])
        return [{**r, "age_s": (now - r["started_at"]).total_seconds(), "idle_s": (now - r["updated_at"]).total_seconds()} for r in rows]

    async def runs_with_pod_metrics(self) -> list[str]:
        return [rid for rid, r in self.rows.items() if r.get("pod_metrics") is not None]

    async def take_pod_metrics(self, run_id: str) -> dict[str, Any] | None:
        r = self.rows.get(run_id)
        if r is None:
            return None
        return r.pop("pod_metrics", None)

    async def schedule_retry(self, run_id: str, *, delay_s: float, error: str | None, error_type: str, attempts: list[dict[str, Any]]) -> dict[str, Any] | None:
        from datetime import timedelta

        r = self.rows.get(run_id)
        if r is None or r["status"] not in LIVE:
            return None
        r.update(status="retrying", next_attempt_at=self.clock() + timedelta(seconds=delay_s), error=error, error_type=error_type, attempts=_jsonable(attempts), current_step=None, updated_at=self.clock())
        return r

    async def requeue_due(self, limit: int = 20) -> list[dict[str, Any]]:
        now = self.clock()
        due = sorted((r for r in self.rows.values() if r["status"] == "retrying" and r.get("next_attempt_at") and r["next_attempt_at"] <= now), key=lambda r: r["next_attempt_at"])[:limit]
        for r in due:
            r.update(status="queued", attempt=int(r.get("attempt") or 1) + 1, next_attempt_at=None, claimed_at=None, updated_at=now)
        return due

    async def retry_now(self, run_id: str) -> bool:
        r = self.rows.get(run_id)
        if r is None or r["status"] != "retrying":
            return False
        r.update(next_attempt_at=self.clock(), updated_at=self.clock())
        return True

    async def pending_events(self, older_than_s: float, limit: int = 50) -> list[dict[str, Any]]:
        now = self.clock()
        rows = [r for r in self.rows.values() if r.get("events_pending") and (now - r["updated_at"]).total_seconds() > older_than_s]
        return sorted(rows, key=lambda r: r.get("finished_at") or now)[:limit]

    async def statuses(self, run_ids: list[str]) -> dict[str, str]:
        return {rid: str(self.rows[rid]["status"]) for rid in run_ids if rid in self.rows}

    async def recent_kickoffs(self, actor: str, since_s: int) -> int:
        cutoff = self.clock().timestamp() - since_s
        return sum(1 for r in self.rows.values() if r.get("actor") == actor and r["started_at"].timestamp() > cutoff)


# --- CrewAI persistence -------------------------------------------------------------------------------------------


class InstanceOnlyPersistence(FlowPersistence):
    """Class-level placeholder for `@persist(...)`: a flow must get its backend per instance (PgFlowPersistence or
    MemoryFlowPersistence). Without this, `@persist()` would create CrewAI's default SQLite store."""

    persistence_type: str = "InstanceOnlyPersistence"

    def init_db(self) -> None:
        return None

    def save_state(self, flow_uuid: str, method_name: str, state_data: dict[str, Any] | BaseModel) -> None:
        raise RuntimeError("flow persistence must be set per instance (PgFlowPersistence); local SQLite is not allowed")

    def load_state(self, flow_uuid: str) -> dict[str, Any] | None:
        raise RuntimeError("flow persistence must be set per instance (PgFlowPersistence); local SQLite is not allowed")


INSTANCE_ONLY = InstanceOnlyPersistence()


class PgFlowPersistence(FlowPersistence):
    """CrewAI calls save_state synchronously after each flow method. It writes the state, the step name, tokens and
    cost into the run's seo_flow_runs row through a small *sync* psycopg pool (a few ms per step)."""

    model_config = ConfigDict(arbitrary_types_allowed=True)
    persistence_type: str = "PgFlowPersistence"
    _pool: Any = PrivateAttr(default=None)

    def bind(self, pool: Any) -> PgFlowPersistence:
        self._pool = pool
        return self

    def init_db(self) -> None:
        return None  # the table is created by the web app's migration 0016

    def save_state(self, flow_uuid: str, method_name: str, state_data: dict[str, Any] | BaseModel) -> None:
        st = _state_dict(state_data)
        with self._pool.connection() as c:
            c.execute(
                "update seo_flow_runs set state_json = %s::jsonb, current_step = %s, tokens = %s, cost_usd = %s, updated_at = now() where run_id::text = %s",
                (json.dumps(st, default=str), method_name, int(st.get("tokens") or 0), float(st.get("cost_usd") or 0), flow_uuid),
            )

    def load_state(self, flow_uuid: str) -> dict[str, Any] | None:
        with self._pool.connection() as c:
            r = c.execute("select state_json from seo_flow_runs where run_id::text = %s", (flow_uuid,)).fetchone()
        if not r:
            return None
        v = r["state_json"] if isinstance(r, dict) else r[0]
        return v if isinstance(v, dict) else (json.loads(v) if v else None)


class MemoryFlowPersistence(FlowPersistence):
    persistence_type: str = "MemoryFlowPersistence"
    _store: Any = PrivateAttr(default=None)
    _saved: list[tuple[str, str]] = PrivateAttr(default_factory=list)

    def bind(self, store: MemoryRunStore) -> MemoryFlowPersistence:
        self._store = store
        return self

    def init_db(self) -> None:
        return None

    def save_state(self, flow_uuid: str, method_name: str, state_data: dict[str, Any] | BaseModel) -> None:
        st = _state_dict(state_data)
        self._saved.append((flow_uuid, method_name))
        r = self._store.rows.get(flow_uuid)
        if r is not None:
            r.update(state_json=st, current_step=method_name, tokens=int(st.get("tokens") or 0), cost_usd=float(st.get("cost_usd") or 0))

    def load_state(self, flow_uuid: str) -> dict[str, Any] | None:
        r = self._store.rows.get(flow_uuid)
        return r.get("state_json") if r else None


# --- Advisory locks -----------------------------------------------------------------------------------------------


class Locks(Protocol):
    async def acquire(self, key: str) -> Any | None: ...
    async def release(self, handle: Any) -> None: ...


class PgAdvisoryLocks:
    """Session-level pg_try_advisory_lock on a dedicated connection that lives exactly as long as the run.

    Through PgBouncer in session mode a client connection keeps one server connection, so lock and unlock happen
    on the same backend (the problem v1 D-02 avoided with leases came from a shared pool, which this does not use).
    """

    def __init__(self, dsn: str):
        self.dsn = dsn

    async def acquire(self, key: str) -> Any | None:
        import psycopg

        conn = await psycopg.AsyncConnection.connect(self.dsn, autocommit=True, prepare_threshold=None)
        try:
            cur = await conn.execute("select pg_try_advisory_lock(hashtextextended(%s, 0)) as ok", (f"seo_flow:{key}",))
            row = await cur.fetchone()
            if row and row[0]:
                return conn
        except Exception:
            await conn.close()
            raise
        await conn.close()
        return None

    async def release(self, handle: Any) -> None:
        try:
            await handle.close()  # closing the session releases its advisory locks
        except Exception:  # noqa: S110 - closing a dead connection is fine
            pass


class MemoryLocks:
    def __init__(self) -> None:
        self.held: set[str] = set()

    async def acquire(self, key: str) -> Any | None:
        if key in self.held:
            return None
        self.held.add(key)
        return key

    async def release(self, handle: Any) -> None:
        self.held.discard(handle)


# --- Run manager --------------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class FlowSpec:
    name: str
    factory: Callable[..., Any]  # (deps, persistence) -> Flow instance
    input_model: type[BaseModel]
    target: Callable[[dict[str, Any]], str]
    draft_of: Callable[[dict[str, Any]], str | None] = lambda _i: None
    # Checks the validated inputs against how the run is started; raises RunError to refuse (publish_flow, D-181: a
    # calendar publication attempt only from the publication tick, and that tick starts nothing else).
    admits: Callable[[dict[str, Any], str], None] | None = None


class FlowRunner:
    """Creates runs, executes flows as background tasks in this process, cancels them, and (with several agents, see
    the module docstring) sweeps the orphans of agents that are gone and stops its own runs that ended elsewhere
    (`recover`, `stop_runs_ended_elsewhere`, both driven by `maintain_forever`). `kickoff` is the only entry point:
    the HTTP API, the review decision, the CronJob trigger, weekly fan-out, event triggers and the admin MCP tool all
    call it. Each run follows its workflow's definition (app/workflows/): version, time limit, retries, runs at once,
    and the workflows that start when it ends."""

    def __init__(self, specs: dict[str, FlowSpec], store: RunStore, locks: Locks, persistence: Callable[[], FlowPersistence], deps: Any, timeout_s: float = 1800, policy: Callable[[str, str], None] | None = None, workflows: Any = None):
        from .workflows.registry import Registry

        self.specs = specs
        self.policy = policy
        self.store = store
        self.locks = locks
        self.persistence = persistence
        self.deps = deps
        self.timeout_s = timeout_s
        # The workflow registry (app/workflows/registry.py). Without one, every flow has the defaults (no retries, no
        # events, the run time limit), which is how runs worked before D-176.
        self.workflows = workflows if workflows is not None else Registry(specs)
        self.tasks: dict[str, asyncio.Task[None]] = {}
        # Runs of this process whose end is being recorded here (never stopped as "ended elsewhere" meanwhile), and runs
        # another agent ended, with the status it recorded (their task is cancelled without writing over it).
        self._finishing: set[str] = set()
        self._ended_elsewhere: dict[str, str] = {}
        # Flows switched off in the admin (app/flows/switches.py FlowSwitches); None: nothing is checked.
        self.switches: Any = None
        # Isolated execution (module docstring): kickoff only records the run; `wake` tells the execution manager.
        self.isolated = False
        self.wake: Callable[[], None] = lambda: None
        self._stop_reason: dict[str, str] = {}
        # Runs whose end is a retry: the time limit or the error is not "the end" of the run.
        self._attempt_started: dict[str, datetime] = {}
        # KAN-206 (D-411, app/workflows/stages.py Recovery): with FLOW_RECOVERY on, failures are classified, interrupted
        # runs resume from their last valid checkpoint and unconfirmed side effects are reconciled before any retry.
        # None (the default): runs end, retry and are swept exactly as before.
        self.recovery: Any = None

    @staticmethod
    def lock_key(flow: str, target_id: str) -> str:
        """The advisory lock of a flow + target: the target as the run row stores it (200 characters), so an agent can
        test a row's lock from the row alone."""
        return f"{flow}:{target_id[:200]}"

    def time_limit(self, flow: str) -> float:
        """The workflow's own time limit, else the admin's (SEO_FLOW_TIMEOUT_SECONDS)."""
        return float(self.workflows.get(flow).timeout_s or self.timeout_s)

    async def kickoff(
        self,
        name: str,
        inputs: dict[str, Any] | None = None,
        *,
        triggered_by: str = "manual",
        actor: str | None = None,
        correlation_id: str | None = None,
        idempotency_key: str | None = None,
        trace_parent: str | None = None,
        trigger_run_id: str | None = None,
    ) -> dict[str, Any]:
        spec = self.specs.get(name)
        if spec is None:
            raise RunError(404, f"unknown flow {name}")
        if self.policy is not None:
            self.policy(name, triggered_by)  # publish_flow: approval only (app/flows/__init__.py check_kickoff)
        if triggered_by == "event" and not self.workflows.event_started(name):
            raise RunError(403, f"{name} has no event trigger; nothing may start it as an event")
        if self.switches is not None:
            # Switched off in the admin, or the editorial emergency mode is drain or stop (KAN-162): refused, whoever
            # starts it. A child of a running run still starts in drain, so the running run can finish.
            await self.switches.check(name, child=triggered_by == "flow" and bool(CURRENT_RUN_ID.get()))
        try:
            clean = spec.input_model.model_validate(inputs or {}).model_dump(exclude_none=True)
        except ValueError as e:
            raise RunError(422, f"invalid inputs for {name}: {str(e)[:300]}") from e
        if spec.admits is not None:
            spec.admits(clean, triggered_by)
        key = (idempotency_key or "").strip()[:200] or None
        if key:
            same = await self.store.by_idempotency_key(name, key)
            if same:  # the same request again: its run, finished or not
                return {"run_id": str(same.get("run_id", "")), "status": same.get("status"), "existing": True}
        run_id = str(uuid.uuid4())
        wf = self.workflows.get(name)
        # A run another run starts keeps that run's correlation id, so one id finds the whole chain.
        correlation = correlation_id or (CURRENT_CORRELATION_ID.get() if triggered_by == "flow" else None) or run_id
        row = {
            "run_id": run_id,
            "flow_name": name,
            "target_id": spec.target(clean)[:200],
            "draft_id": spec.draft_of(clean),
            "status": "queued",
            "inputs": clean,
            "triggered_by": triggered_by,
            "correlation_id": correlation[:200],
            "actor": (actor or None) and str(actor)[:200],
            # D-176 (dropped by the store before migration 0074): the definition this run follows and what it concerns.
            "workflow_version": str(wf.version)[:50],
            "attempt": 1,
            "max_attempts": max_attempts(wf, getattr(self.deps, "settings", None)),
            **self.workflows.subjects(name, clean),
        }
        if trigger_run_id:
            row["trigger_run_id"] = trigger_run_id
        if key:
            row["idempotency_key"] = key
        # The caller's W3C traceparent (D-147), kept with the run so its root span continues the caller's trace even in
        # its own pod. `definition` is the run's JSON of facts; the run adds its build there when it ends.
        parent_trace = tracing.valid_traceparent(trace_parent)
        if parent_trace:
            row["definition"] = {"traceparent": parent_trace}
        if self.isolated:
            row["executor"] = ISOLATED
            parent = CURRENT_RUN_ID.get()
            if parent and triggered_by == "flow":
                row["parent_run_id"] = parent  # a child: it does not wait for a pod slot (its parent waits for it)
        try:
            await self.store.create(row)
        except RunConflict as c:
            return {"run_id": str(c.existing.get("run_id", "")), "status": c.existing.get("status", "running"), "existing": True}
        if self.isolated:
            log.info(f"Queued {name}: a pod of its own will run it", extra={"event": "flow_queued", "flow": name, "run_id": run_id, "triggered_by": triggered_by})
            self.wake()
        else:
            self._start(spec, run_id, clean, triggered_by, parent=parent_trace, correlation=row["correlation_id"])
        return {"run_id": run_id, "status": "queued", "existing": False}

    def _start(self, spec: FlowSpec, run_id: str, inputs: dict[str, Any], triggered_by: str, *, claim: bool = False, parent: str | None = None, correlation: str | None = None, attempt: int = 1) -> asyncio.Task[None]:
        t = asyncio.create_task(self._drive(spec, run_id, inputs, triggered_by, claim=claim, parent=parent, correlation=correlation, attempt=attempt), name=f"flow:{spec.name}:{run_id}")
        self.tasks[run_id] = t
        t.add_done_callback(lambda done: self._forget(run_id, done))
        return t

    def _start_row(self, row: dict[str, Any]) -> asyncio.Task[None] | None:
        """Runs a recorded queued run in this process (a run pod's run, or a retry's next attempt in local mode)."""
        run_id, name = str(row["run_id"]), str(row["flow_name"])
        spec = self.specs.get(name)
        if spec is None:
            return None
        definition = row.get("definition")
        stored: dict[str, Any] = definition if isinstance(definition, dict) else {}
        return self._start(
            spec,
            run_id,
            dict(row.get("inputs") or {}),
            str(row.get("triggered_by") or "manual"),
            claim=True,
            parent=tracing.valid_traceparent(stored.get("traceparent")),
            correlation=str(row.get("correlation_id") or run_id),
            attempt=int(row.get("attempt") or 1),
        )

    async def execute(self, run_id: str) -> str | None:
        """Runs one recorded run in this process: a run pod's whole work (app/runner.py). Returns the status it ended
        with, or None when it was not waiting to run (unknown, cancelled or claimed already): then nothing is touched."""
        row = await self.store.get(run_id)
        if not row or row.get("status") != "queued":
            return None
        name = str(row["flow_name"])
        if self.specs.get(name) is None:
            await self._finish(run_id, name, "failed", None, error=f"this release has no flow named {name}", error_type="error")
            return "failed"
        task = self._start_row(row)
        assert task is not None
        await asyncio.wait([task])
        error = None if task.cancelled() else task.exception()
        if error is not None:
            raise error  # recording the run's end failed: the pod fails and the manager records it
        after = await self.store.get(run_id) or {}
        return None if after.get("status") == "queued" else str(after.get("status"))

    async def stop(self, run_id: str, reason: str) -> None:
        """This process is being ended (SIGTERM): stop the run and record why, unless it has an end already."""
        task = self.tasks.get(run_id)
        if task is None or task.done():
            return
        row = await self.store.get(run_id) or {}
        if row.get("status") in TERMINAL:
            self._ended_elsewhere[run_id] = str(row["status"])
        else:
            self._stop_reason[run_id] = reason
        task.cancel()

    async def cancel(self, run_id: str) -> dict[str, Any]:
        run = await self.store.get(run_id)
        if not run:
            raise RunError(404, "run not found")
        if run["status"] in TERMINAL:
            return {"run_id": run_id, "status": run["status"]}
        t = self.tasks.get(run_id)
        if t and not t.done():
            t.cancel()
            try:
                await asyncio.wait_for(asyncio.shield(t), 5)
            except (asyncio.CancelledError, TimeoutError, Exception):  # noqa: S110 - the task records its own end
                pass
        run = await self.store.get(run_id) or {}
        if run.get("status") in ACTIVE:  # queued, running elsewhere, or waiting to retry
            await self._finish(run_id, run.get("flow_name", "other"), "cancelled", None, error="cancelled", error_type="cancelled")
            await self._draft_failed(str(run.get("flow_name")), run.get("draft_id"), "The run was cancelled; regenerate to try again.")
        self.wake()  # isolated: its pod is removed (it also notices the row itself within WATCH_EVERY_S)
        return {"run_id": run_id, "status": "cancelled"}

    async def retry(self, run_id: str, *, actor: str | None = None) -> dict[str, Any]:
        """A person's retry (POST /flows/runs/{id}/retry). A run waiting to retry starts its next attempt now. A run that
        failed, timed out or was cancelled starts again as a new run with the same inputs, once (the idempotency key
        `retry:<run id>`: retrying it twice opens the same new run; to try again, retry that one)."""
        run = await self.store.get(run_id)
        if not run:
            raise RunError(404, "run not found")
        status = str(run.get("status"))
        if status == "retrying":
            await self.store.retry_now(run_id)
            if self.isolated:
                self.wake()
            else:
                await self.requeue_retries()
            return {"run_id": run_id, "status": "retrying", "existing": True, "retry": "now"}
        if status in LIVE:
            raise RunError(409, "the run is still going")
        if status in ("succeeded", "paused_budget"):
            raise RunError(409, f"the run ended {status}; start a new run instead")
        return await self.kickoff(
            str(run["flow_name"]),
            dict(run.get("inputs") or {}),
            triggered_by="manual",
            actor=actor,
            correlation_id=str(run.get("correlation_id") or "") or None,
            idempotency_key=f"retry:{run_id}",
            trigger_run_id=run_id,
        )

    async def replay(self, run_id: str, stage: str, *, key: str, actor: str | None = None) -> dict[str, Any]:
        """KAN-206 (D-411): a person's replay of one stage of an ended run (POST /flows/runs/{id}/replay, from the web app's
        admin route, which checks the person, invalidates the stage and every later one in the run's ledger and writes the
        audit row first). A new run with the same inputs, in the same lineage: its stages before `stage` reuse their
        checkpoints, `stage` and the later ones run again. `key` (the web app's replay id) makes a repeated request open
        the same run. Never a run that is still going."""
        run = await self.store.get(run_id)
        if not run:
            raise RunError(404, "run not found")
        status = str(run.get("status"))
        if status in ACTIVE:
            raise RunError(409, "the run is still going; replay a stage once it has ended")
        if self.recovery is None:
            raise RunError(409, "stage replay needs FLOW_RECOVERY (D-411)")
        return await self.kickoff(
            str(run["flow_name"]),
            dict(run.get("inputs") or {}),
            triggered_by="manual",
            actor=actor,
            correlation_id=str(run.get("correlation_id") or "") or None,
            idempotency_key=f"replay:{run_id}:{key}"[:200],
            trigger_run_id=run_id,
        )

    async def cancel_for_draft(self, draft_id: str, flows: tuple[str, ...]) -> list[str]:
        out = []
        for r in await self.store.list_runs(draft_id=draft_id, limit=10):
            if r["status"] in ACTIVE and r["flow_name"] in flows:
                await self.cancel(str(r["run_id"]))
                out.append(str(r["run_id"]))
        return out

    def _forget(self, run_id: str, task: asyncio.Task[None] | None = None) -> None:
        if task is not None and self.tasks.get(run_id) is not task:
            return  # an earlier attempt's task: the run's next attempt may already have its own here
        self.tasks.pop(run_id, None)
        self._finishing.discard(run_id)
        self._ended_elsewhere.pop(run_id, None)
        self._stop_reason.pop(run_id, None)
        self._attempt_started.pop(run_id, None)
        failures.clear(run_id)

    async def wait(self, run_id: str, limit_s: float | None = None) -> dict[str, Any]:
        t = self.tasks.get(run_id)
        if t:
            try:
                await asyncio.wait_for(asyncio.shield(t), limit_s)
            except (asyncio.CancelledError, TimeoutError):
                pass
            return dict(await self.store.get(run_id) or {})
        # Another agent runs it: its row is the only thing to wait on.
        deadline = time.monotonic() + (self.timeout_s if limit_s is None else limit_s)
        while True:
            row = dict(await self.store.get(run_id) or {})
            left = deadline - time.monotonic()
            if row.get("status") not in ACTIVE or left <= 0:
                return row
            await asyncio.sleep(min(2.0, left))

    async def stop_runs_ended_elsewhere(self) -> list[str]:
        """Cancels this process's runs whose row another agent has ended (a cancel that reached another pod, or a
        sweep), keeping the status it recorded. Returns their ids."""
        mine = [rid for rid, t in self.tasks.items() if not t.done() and rid not in self._finishing and rid not in self._ended_elsewhere]
        if not mine:
            return []
        ended = {rid: st for rid, st in (await self.store.statuses(mine)).items() if st in TERMINAL}
        for rid, st in ended.items():
            t = self.tasks.get(rid)
            if t is not None and not t.done() and rid not in self._finishing:
                self._ended_elsewhere[rid] = st
                t.cancel()
                log.info("flow run ended by another agent; stopped here", extra={"event": "flow_run_ended_elsewhere", "run_id": rid, "status": st})
        return list(ended)

    async def maintain_forever(self, watch_every_s: float = WATCH_EVERY_S, sweep_every_s: float = SWEEP_EVERY_S) -> None:
        """Background task of every agent (app/main.py startup): stops its runs that ended elsewhere every
        `watch_every_s` (and, in local mode, starts the retries that are due) and sweeps orphans and missed events every
        `sweep_every_s`. Errors wait for the next period. In isolated mode the execution manager starts retries and
        fires missed events; a run pod (sweep_every_s = inf) only watches its own run."""
        last_sweep = time.monotonic()
        while True:
            await asyncio.sleep(watch_every_s)
            try:
                await self.stop_runs_ended_elsewhere()
            except Exception:  # the next period tries again
                log.warning("flow run watch failed", extra={"event": "flow_run_watch_failed"})
            if not self.isolated:
                try:
                    await self.requeue_retries()
                except Exception:  # the next period tries again
                    log.warning("starting due retries failed", extra={"event": "flow_retries_failed"})
            if time.monotonic() - last_sweep >= sweep_every_s:
                last_sweep = time.monotonic()
                try:
                    await self.recover()
                except Exception:  # the next period tries again
                    log.warning("orphaned flow run sweep failed", extra={"event": "flow_runs_sweep_failed"})
                if not self.isolated:
                    try:
                        await self.fire_pending_events()
                    except Exception:  # the next sweep tries again
                        log.warning("missed workflow events sweep failed", extra={"event": "workflow_events_sweep_failed"})

    async def requeue_retries(self) -> list[str]:
        """Queues the next attempt of every retrying run that is due. In local mode it starts here at once; in isolated
        mode (the execution manager calls this) the manager gives it a pod. Returns the run ids."""
        rows = await self.store.requeue_due()
        for row in rows:
            n, of = int(row.get("attempt") or 2), int(row.get("max_attempts") or 1)
            log.info(f"Attempt {n} of {of} of {row['flow_name']} queued", extra={"event": "flow_retry_queued", "flow": row["flow_name"], "run_id": str(row["run_id"]), "attempt": n})
            if not self.isolated:
                self._start_row(row)
        if rows and self.isolated:
            self.wake()
        return [str(r["run_id"]) for r in rows]

    async def fire_pending_events(self) -> int:
        from .workflows.events import fire_pending

        return await fire_pending(self)

    async def recover(self, grace_s: float = ORPHAN_GRACE_S) -> list[str]:
        """Fails the queued/running runs no live process runs (not resumed; see module docstring): at start-up and then
        every SWEEP_EVERY_S. A row older than `grace_s` (and untouched for as long) is an orphan when its advisory lock is
        free (taken here for the moment of the update, so the run cannot start meanwhile), or when its current attempt
        is older than its time limit plus ORPHAN_STALE_MARGIN_S. This process's own runs and retrying runs are never
        touched. A drafting run's draft is marked generation_failed so the review queue shows "regenerate"."""
        rows: list[dict[str, Any]] = []
        for cand in await self.store.active_runs(grace_s):
            run_id = str(cand["run_id"])
            if run_id in self.tasks:
                continue
            if cand.get("executor") == ISOLATED:
                # A pod's run: the execution manager watches its Job. Only a run left queued past QUEUED_MAX_WAIT_S is
                # ended here, and only while still queued, so it cannot hold its (flow, target) slot for ever.
                idle = float(cand.get("idle_s") or 0)
                if cand.get("status") == "queued" and idle > QUEUED_MAX_WAIT_S:
                    why = QUEUED_TOO_LONG_ERROR.format(minutes=int(idle // 60))
                    if await self.fail_lost(run_id, why, error_type="lost", only_queued=True):
                        rows.append(cand)
                continue
            handle = None
            if float(cand.get("age_s") or 0) <= self.time_limit(str(cand["flow_name"])) + ORPHAN_STALE_MARGIN_S:
                handle = await self.locks.acquire(self.lock_key(str(cand["flow_name"]), str(cand["target_id"] or "")))
                if handle is None:
                    continue  # its lock is held: an agent that is alive runs it
            try:
                ended = await self.fail_lost(run_id, ORPHAN_ERROR, quiet=True)
            finally:
                if handle is not None:
                    await self.locks.release(handle)
            if ended:  # False: it ended, or another agent swept it first
                rows.append(cand)
        if rows:
            log.info("orphaned flow runs failed", extra={"event": "flow_runs_swept", "count": len(rows)})
        await self.reconcile_drafts()
        if self.recovery is not None:
            try:  # the gauge behind SeoFlowNeedsReconciliation
                metrics.FLOW_NEEDS_RECONCILIATION.set(await self.recovery.store.count_uncertain())
            except Exception as e:  # the next sweep tries again
                log.warning(f"Could not count the attempts waiting for reconciliation: {type(e).__name__}", extra={"event": "reconciliation_count_failed"})
        return [str(r["run_id"]) for r in rows]

    async def reconcile_drafts(self) -> list[str]:
        """Drafts left "generating" with no queued/running run become generation_failed (the review page offers
        Regenerate): part of `recover`, so at start-up and every SWEEP_EVERY_S. The web app checks and updates in one
        statement and skips a draft touched within the flow wall-clock limit plus ORPHAN_STALE_MARGIN_S: that is the
        longest a reserved draft waits for its run (weekly_recommendations_flow reserves its drafts first and starts their
        runs a few at a time, within its own limit), the same bound after which the sweep treats a run as dead even
        with its lock held. Best effort: a failure waits for the next sweep. Returns the draft ids it released."""
        web = getattr(self.deps, "web", None)
        if web is None or not hasattr(web, "reconcile_drafts"):
            return []
        try:
            got = await web.reconcile_drafts(self.timeout_s + ORPHAN_STALE_MARGIN_S)
        except Exception as e:  # the next sweep tries again
            log.warning(f"Could not check for drafts left generating without a run: {type(e).__name__}", extra={"event": "drafts_reconcile_failed", "error": type(e).__name__})
            return []
        ids = [str(i) for i in (got or {}).get("draftIds") or []]
        if ids:
            log.warning(
                f"Marked {narrate.count(len(ids), 'draft')} failed that were left generating with no run to finish them; Regenerate is offered in the review queue",
                extra={"event": "drafts_reconciled", "count": len(ids)},
            )
        return ids

    async def _draft_failed(self, flow: str, draft_id: Any, why: str) -> None:
        """A drafting run that ended without saying so: its draft shows "regenerate" in the review queue. Only a draft
        still "generating" is changed: one the run saved before it failed stays as it is. Best effort: if the web app
        does not answer, `reconcile_drafts` releases the draft later."""
        if flow in ("optimize_article_flow", "content_research_agent_flow", "draft_topic_flow") and draft_id:
            try:
                if (await self.deps.web.draft_summary(str(draft_id))).get("status") == "generating":
                    await self.deps.web.set_draft_status(str(draft_id), "generation_failed", why)
            except Exception as e:  # the run row already says what happened; the sweep releases the draft later
                log.warning(f"Could not mark draft {draft_id} failed ({type(e).__name__}); the next sweep will", extra={"event": "draft_release_failed", "draft_id": str(draft_id), "error": type(e).__name__})

    async def _acquire_lock(self, key: str) -> Any | None:
        """The run's lock. When many runs start at once the database pooler refuses some connections for a while
        (query_wait_timeout): that is "not started yet", so try again before failing the run."""
        for wait_s in LOCK_RETRY_S:
            try:
                return await self.locks.acquire(key)
            except psycopg.Error as e:
                log.warning("the database did not answer; trying again", extra={"event": "flow_lock_retry", "error": type(e).__name__, "wait_s": wait_s})
                await self.deps.sleep(wait_s)
        return await self.locks.acquire(key)

    async def _acquire_slot(self, flow: str, slots: int) -> Any:
        """Local mode: one of the workflow's `slots` (WorkflowDefinition.max_concurrent), an advisory lock each, shared
        by every agent. Waits until one is free (the caller's time limit applies). Isolated mode never gets here: the
        execution manager does not make a pod while the workflow's runs fill its slots."""
        said = False
        while True:
            for i in range(slots):
                handle = await self.locks.acquire(f"slot:{flow}:{i}")
                if handle is not None:
                    return handle
            if not said:
                log.info(f"Waiting: {narrate.count(slots, 'run')} of {flow} at once already", extra={"event": "flow_slot_wait", "flow": flow, "slots": slots})
                said = True
            await self.deps.sleep(SLOT_WAIT_S)

    async def _engine(self) -> bool:
        has = getattr(self.store, "has_engine", None)
        return bool(await has()) if has is not None else False

    async def fail_lost(self, run_id: str, error: str, *, error_type: str = "lost", status: str = "failed", quiet: bool = False, only_queued: bool = False) -> bool:
        """A run whose process or pod ended (or never started) without recording an end: the execution manager (its Job
        failed, hit its deadline: status timed_out, or disappeared) and the orphan sweep. Retried when its workflow
        allows. False when the run is no longer queued/running (it ended, or another agent recorded it first).
        `only_queued`: end it only while still queued, never retried (a pod that claims it meanwhile keeps it)."""
        row = await self.store.get(run_id)
        if row is None or row.get("status") not in (("queued",) if only_queued else LIVE):
            return False
        flow = str(row["flow_name"])
        manual = False
        if self.recovery is not None and not only_queued and error_type == "lost":
            # D-411: an interrupted attempt resumes from its last valid checkpoint once its unconfirmed effects are
            # reconciled; one whose effect nobody can confirm waits for a person instead of being retried.
            decision = await self.recovery.decide(row)
            if decision == "resume" and await self._resume(run_id, flow, status, None, error, error_type, row=row):
                return True
            if decision == "manual":
                manual, error_type = True, failures.NEEDS_RECONCILIATION
                error = f"{error}; a side effect of this run could not be confirmed or ruled out: reconcile it before running it again"
        if not manual and not only_queued and status in RETRIABLE_ENDS and await self._retry(run_id, flow, status, None, error, error_type, row=row):
            return True
        engine = await self._engine()
        wants = engine and self._wants_events(flow, status)
        ended = await self.store.fail_active(run_id, error, status=status, error_type=error_type, events_pending=wants, only_from=("queued",) if only_queued else LIVE)
        if ended is None:
            return False
        status = str(ended.get("status") or status)
        metrics.FLOW_RUNS.labels(flow=metrics.flow_label(flow), status=status).inc()
        await self._draft_failed(flow, ended.get("draft_id"), "Interrupted by a restart; regenerate to try again." if error == ORPHAN_ERROR else "The run did not finish; regenerate to try again.")
        history = getattr(self.deps, "history", None)
        if history is not None:
            await history.run_finished(run_id, status)
        if not quiet:
            log.warning(f"Finished: {status}. {error}", extra={"event": "flow_finished", "flow": flow, "run_id": run_id, "status": status, "error_type": error_type, "error": error[:300]})
        if wants:
            await self._fire_events(run_id)
        return True

    def _wants_events(self, flow: str, status: str) -> bool:
        from .workflows.events import wants_events

        return wants_events(self.workflows, flow, status)

    async def _fire_events(self, run_id: str) -> None:
        """Starts the workflows waiting for this run, now. A failure leaves the run's flag set for the sweep."""
        from .workflows.events import fire

        try:
            row = await self.store.get(run_id)
            if row is not None and row.get("events_pending"):
                await fire(self, row)
        except Exception as e:
            log.warning(f"Could not start the workflows that wait for this run yet ({type(e).__name__}); the sweep will", extra={"event": "workflow_events_deferred", "run_id": run_id, "error": type(e).__name__})

    async def _retry(self, run_id: str, flow: str, status: str, state: Any, error: str | None, error_type: str, *, row: dict[str, Any] | None = None) -> bool:
        """Turns this attempt's end into "retrying" when the workflow allows another attempt. True when the run is not
        to be ended here: it will be retried, or another process ended it meanwhile (its status stands)."""
        if not await self._engine():
            return False
        if not bool(getattr(getattr(self.deps, "settings", None), "flow_auto_retry", True)):
            return False  # D-411 rollback: FLOW_AUTO_RETRY=false stops every automatic retry
        wf = self.workflows.get(flow)
        row = row if row is not None else (await self.store.get(run_id) or {})
        attempt, attempts = int(row.get("attempt") or 1), int(row.get("max_attempts") or 1)
        if not should_retry(wf, error_type, attempt, attempts):
            return False
        return await self._schedule_next(run_id, flow, status, state, error, error_type, row, attempt, attempts)

    async def _resume(self, run_id: str, flow: str, status: str, state: Any, error: str | None, error_type: str, *, row: dict[str, Any]) -> bool:
        """D-411: the next attempt of an interrupted run, which resumes from its last valid checkpoint (app/workflows/stages.py
        Recovery.decide said it is safe). Counted as an attempt like a retry; the run's end is counted once, when it ends."""
        if not await self._engine():
            return False
        attempt = int(row.get("attempt") or 1)
        attempts = max(int(row.get("max_attempts") or 1), attempt + 1)
        if not await self._schedule_next(run_id, flow, status, state, error, error_type, row, attempt, attempts):
            return False
        await self.store.update(run_id, max_attempts=attempts)
        metrics.FLOW_RESUMES.labels(flow=metrics.flow_label(flow)).inc()
        log.info(f"Attempt {attempt + 1} resumes from the last valid checkpoint", extra={"event": "flow_resume_scheduled", "flow": flow, "run_id": run_id, "attempt": attempt + 1})
        if self.isolated:
            self.wake()
        return True

    async def _schedule_next(self, run_id: str, flow: str, status: str, state: Any, error: str | None, error_type: str, row: dict[str, Any], attempt: int, attempts: int) -> bool:
        st = _state_dict(state) if state is not None else {}
        entry = {
            "attempt": attempt,
            "status": status,
            "error_type": error_type,
            "error": (error or "")[:1000] or None,
            "step": row.get("current_step"),
            "started_at": self._attempt_started.get(run_id) or row.get("claimed_at"),
            "ended_at": datetime.now(UTC),
            "tokens": int(st.get("tokens") or row.get("tokens") or 0),
            "cost_usd": float(st.get("cost_usd") or row.get("cost_usd") or 0),
        }
        delay = backoff_s(attempt, getattr(self.deps, "settings", None))
        earlier = list(row.get("attempts") or [])
        got = await self.store.schedule_retry(run_id, delay_s=delay, error=error, error_type=error_type, attempts=[*earlier, entry])
        history = getattr(self.deps, "history", None)
        if got is None:  # cancelled or ended elsewhere since: that end stands
            if history is not None:
                await history.run_finished(run_id, str((await self.store.get(run_id) or {}).get("status") or "failed"))
            return True
        metrics.FLOW_RETRIES.labels(flow=metrics.flow_label(flow), error_type=error_type).inc()
        if run_id in self.tasks:
            self._finishing.add(run_id)
        tracing.annotate({"flow.status": "retrying", "flow.attempt": attempt}, error=error_type)
        log.warning(
            f"Attempt {attempt} of {attempts} ended {status.replace('_', ' ')}" + (f" ({(error or '')[:300]})" if error else "") + f"; attempt {attempt + 1} starts in {narrate.seconds(delay)}",
            extra={"event": "flow_retry_scheduled", "flow": flow, "run_id": run_id, "attempt": attempt, "max_attempts": attempts, "error_type": error_type, "delay_s": delay},
        )
        if history is not None:  # this attempt's open steps end with it; its last log lines are written now
            await history.run_finished(run_id, "failed")
        return True

    async def _end(self, run_id: str, spec: FlowSpec, status: str, state: Any, *, error: str | None, error_type: str | None, inputs: dict[str, Any], draft_why: str | None = None, exc: BaseException | None = None) -> None:
        """The end of an attempt: a retry when the workflow allows one, else the run's end. With FLOW_RECOVERY on (D-411) the
        failure is classified first: terminal is never retried; ambiguous (a side effect in flight) is reconciled, then
        resumed or left for a person."""
        retry = True
        if self.recovery is not None and status in RETRIABLE_ENDS:
            kind = classify_end(exc, run_id, error_type=None if exc is not None else error_type)
            if isinstance(exc, NeedsReconciliation):
                kind = failures.AMBIGUOUS
            metrics.FLOW_FAILURES.labels(flow=metrics.flow_label(spec.name), kind=kind).inc()
            if kind == failures.AMBIGUOUS or error_type == "lost":
                row = await self.store.get(run_id) or {}
                decision = await self.recovery.decide(row)
                if decision == "resume" and await self._resume(run_id, spec.name, status, state, error, error_type or "error", row=row):
                    return
                if decision == "manual":
                    retry, error_type = False, failures.NEEDS_RECONCILIATION
                    error = f"{error or 'failed'}; a side effect of this run could not be confirmed or ruled out: reconcile it before running it again"
            elif kind == failures.TERMINAL:
                retry = False
        if retry and status in RETRIABLE_ENDS and error_type and await self._retry(run_id, spec.name, status, state, error, error_type):
            return
        await self._finish(run_id, spec.name, status, state, error=error, error_type=error_type, inputs=inputs)
        if draft_why:
            await self._draft_failed(spec.name, spec.draft_of(inputs), draft_why)

    async def _finish(self, run_id: str, flow: str, status: str, state: Any, error: str | None = None, error_type: str | None = None, inputs: dict[str, Any] | None = None) -> None:
        if run_id in self.tasks:
            self._finishing.add(run_id)  # recording its end here: not "ended elsewhere" while the row turns terminal
        engine = await self._engine()
        if status == "timed_out" and not engine:
            status = "failed"  # before migration 0074 the status does not exist
        st = _state_dict(state) if state is not None else None
        fields: dict[str, Any] = {"status": status, "finished_at": datetime.now(UTC), "error": error, "error_type": error_type}
        definition = RUN_DEFINITION.get()
        if definition is not None:
            fields["definition"] = definition
        if st is not None:
            fields.update(state_json=st, outputs={k: st.get(k) for k in _OUTPUT_KEYS if st.get(k) not in (None, [], {}, "")}, tokens=int(st.get("tokens") or 0), cost_usd=float(st.get("cost_usd") or 0))
        if inputs is not None:
            fields.update(self.workflows.subjects(flow, inputs, fields.get("outputs") or {}))
        wants = engine and self._wants_events(flow, status)
        if wants:
            fields["events_pending"] = True  # in the same UPDATE as the end (app/workflows/events.py)
        if not await self.store.finish(run_id, **fields):
            # Cancelled or ended by another agent meanwhile (D-340): that end stands and was counted there.
            ended = str((await self.store.get(run_id) or {}).get("status") or "")
            log.info(
                f"Run had already ended {ended.replace('_', ' ') or 'elsewhere'}; this {status.replace('_', ' ')} end was not recorded",
                extra={"event": "flow_end_superseded", "flow": flow, "run_id": run_id, "status": status, "recorded_status": ended or None},
            )
            history = getattr(self.deps, "history", None)
            if history is not None and ended:
                await history.run_finished(run_id, ended)
            return
        metrics.FLOW_RUNS.labels(flow=metrics.flow_label(flow), status=status).inc()
        outcome = (st or {}).get("outcome")
        tokens, cost = fields.get("tokens", 0), round(float(fields.get("cost_usd", 0.0)), 6)
        # The run's root span (_drive) and one log line carry the result, so Jaeger and Loki can be searched by it.
        tracing.annotate({"flow.status": status, "flow.outcome": outcome, "flow.tokens": tokens, "flow.cost_usd": cost}, error=status if status in ("failed", "timed_out") else None)
        ended = f"Finished: {status.replace('_', ' ')}" + (f", outcome {outcome}" if outcome and outcome != status else "")
        if tokens:
            ended += f", {narrate.count(int(tokens), 'token')}, ${cost:.4f}"
        if error:
            ended += f". Error: {error[:300]}"
        log.log(
            logging.WARNING if status in ("failed", "timed_out") else logging.INFO,
            ended,
            extra={"event": "flow_finished", "flow": flow, "run_id": run_id, "status": status, "outcome": outcome, "tokens": tokens, "cost_usd": cost, "error_type": error_type, "error": (error or "")[:300] or None},
        )
        history = getattr(self.deps, "history", None)
        if history is not None:  # steps left open end with the run; its last log lines are written now
            await history.run_finished(run_id, status)
        if wants:
            await self._fire_events(run_id)

    async def _drive(self, spec: FlowSpec, run_id: str, inputs: dict[str, Any], triggered_by: str, *, claim: bool = False, parent: str | None = None, correlation: str | None = None, attempt: int = 1) -> None:
        # This task belongs to this run from its first line: a child run started by another flow's step would otherwise
        # carry the parent's run id here (the task copies the caller's context) and log "started" into the parent's log.
        CURRENT_RUN_ID.set(run_id)
        CURRENT_CORRELATION_ID.set(correlation or run_id)
        lineage.CURRENT_ATTEMPT.set(max(1, int(attempt or 1)))  # KAN-205: each stage record names its attempt
        RUN_DEFINITION.set({"build": BUILD, "flow": spec.name, **({"traceparent": parent} if parent else {})} if claim else None)
        wf = self.workflows.get(spec.name)
        # One root span per run (flow.<name>): its steps, crews, model calls, tool calls and web app calls nest under it.
        # With the caller's traceparent (D-147) it is a child of the caller's span, also in the run's own pod.
        attrs = {"flow": spec.name, "run_id": run_id, "triggered_by": triggered_by, "target_id": spec.target(inputs), "workflow.version": wf.version, "workflow.attempt": attempt, "correlation_id": correlation or run_id}
        with tracing.span(f"flow.{spec.name}", attrs, parent=parent):
            given = narrate.facts(inputs, skip=("id", "triggered_by", "trigger"), limit=6)
            again = f", attempt {attempt}" if attempt > 1 else ""
            log.info(
                f"Started {spec.name} ({TRIGGER_WORDS.get(triggered_by, triggered_by)}{again})" + (f" with {given}" if given else ""),
                extra={"event": "flow_started", "flow": spec.name, "run_id": run_id, "triggered_by": triggered_by, "attempt": attempt, "workflow_version": wf.version},
            )
            await self._drive_run(spec, run_id, inputs, triggered_by, claim)

    async def _drive_run(self, spec: FlowSpec, run_id: str, inputs: dict[str, Any], triggered_by: str, claim: bool) -> None:
        handle = None
        slot = None
        flow = None
        started = time.monotonic()
        wf = self.workflows.get(spec.name)
        limit = self.time_limit(spec.name)
        waiting = False
        try:
            handle = await self._acquire_lock(self.lock_key(spec.name, spec.target(inputs)))
            if handle is None:
                if claim:  # a pod: if another pod has this very run, its row is not ours to write
                    await self.deps.sleep(2.0)
                    if (await self.store.get(run_id) or {}).get("status") != "queued":
                        return
                await self._finish(run_id, spec.name, "cancelled", None, error="another run for this flow and target holds the lock", error_type="cancelled")
                return
            if wf.max_concurrent and not self.isolated:  # the run stays queued while it waits
                waiting = True
                slot = await asyncio.wait_for(self._acquire_slot(spec.name, wf.max_concurrent), limit)
                waiting = False
            # Queued → running only while still queued (D-340): a run cancelled while it waited for its lock or slot
            # stays cancelled instead of starting anyway.
            if not await self.store.claim(run_id):
                return  # cancelled (or claimed) since it was read
            self._attempt_started[run_id] = datetime.now(UTC)
            CURRENT_RUN_ID.set(run_id)  # this task's context only; CrewAI's step tasks inherit it
            if self.recovery is not None:  # D-411: the stages of this attempt checkpoint through its ledger
                CURRENT_LEDGER.set(self.recovery.ledger(await self.store.get(run_id) or {"run_id": run_id}, spec.name))
            flow = spec.factory(self.deps, self.persistence())
            await asyncio.wait_for(flow.kickoff_async(inputs={**inputs, "id": run_id, "triggered_by": triggered_by}), limit)
            st = flow.state
            outcome = getattr(st, "outcome", None) or "done"
            status = "paused_budget" if outcome == "paused_budget" else ("failed" if outcome in FAILED_OUTCOMES | SOFT_FAILED_OUTCOMES else "succeeded")
            error = "; ".join(st.errors[-3:])[:1000] if status == "failed" and getattr(st, "errors", None) else None
            if status == "failed" and not error:
                error = f"it ended with the outcome {outcome}"
            error_type = {"failed": "outcome", "paused_budget": "budget"}.get(status)
            if status == "succeeded" and wf.output_model is not None:
                outputs = {k: _state_dict(st).get(k) for k in _OUTPUT_KEYS if _state_dict(st).get(k) not in (None, [], {}, "")}
                try:
                    wf.output_model.model_validate(outputs)
                except ValueError as e:
                    status, error_type, error = "failed", "output", f"its outputs do not match {spec.name} version {wf.version}'s output schema: {str(e)[:500]}"
            await self._end(run_id, spec, status, st, error=error, error_type=error_type, inputs=inputs)
        except asyncio.CancelledError:
            # cancel()/cancel_for_draft: the CancelledError reaches the running step first; a crew in a worker thread
            # marks its CrewRun cancelled there (crews/common.run_crew), so it stops calling the model.
            ended = self._ended_elsewhere.get(run_id)
            if ended is not None:  # another agent ended the row and counted it: keep its status, end only the state here
                history = getattr(self.deps, "history", None)
                if history is not None:
                    await history.run_finished(run_id, ended)
                raise
            why = self._stop_reason.get(run_id)
            if why:  # the pod is being ended, nobody cancelled the run: a lost attempt, which a retry policy may repeat
                await self._end(run_id, spec, "failed", flow.state if flow else None, error=why, error_type="lost", inputs=inputs, draft_why="The run was stopped; regenerate to try again.", exc=None)
            else:
                await self._finish(run_id, spec.name, "cancelled", flow.state if flow else None, error="cancelled", error_type="cancelled", inputs=inputs)
                await self._draft_failed(spec.name, spec.draft_of(inputs), "The run was cancelled; regenerate to try again.")
            raise
        except EmergencyStop as e:
            # KAN-162: Stop reached this run at a stage boundary. A cancellation with its reason, never retried.
            log.warning(f"{spec.name} stopped at a stage boundary: editorial automation is set to Stop", extra={"event": "flow_emergency_stop", "flow": spec.name, "run_id": run_id})
            await self._finish(run_id, spec.name, "cancelled", flow.state if flow else None, error=str(e)[:1000] or "stopped", error_type="cancelled", inputs=inputs)
            await self._draft_failed(spec.name, spec.draft_of(inputs), "The run was stopped by the editorial emergency control; regenerate once it is back to Normal.")
        except TimeoutError:
            # wait_for cancelled the flow task first (same path as above inside the step), then raised TimeoutError here.
            what = f"waited {limit:.0f}s for a slot ({narrate.count(int(wf.max_concurrent or 0), 'run')} of {spec.name} at once)" if waiting else f"flow time limit {limit:.0f}s reached"
            await self._end(run_id, spec, "timed_out", flow.state if flow else None, error=what, error_type="timeout", inputs=inputs, draft_why="The run took too long; regenerate to try again.", exc=TimeoutError(what))
        except Exception as e:  # a step raised: the attempt failed; a rerun or retry starts from the beginning
            log.exception("flow run failed", extra={"event": "flow_failed", "flow": spec.name})
            await self._end(run_id, spec, "failed", flow.state if flow else None, error=run_error_text(e), error_type="error", inputs=inputs, draft_why="The run failed; regenerate to try again.", exc=e)
        finally:
            if slot is not None:
                await self.locks.release(slot)
            if handle is not None:
                await self.locks.release(handle)
            metrics.FLOW_DURATION.labels(flow=metrics.flow_label(spec.name)).observe(time.monotonic() - started)


_OUTPUT_KEYS = ("outcome", "draft_id", "article_id", "children", "results", "result", "publish_result", "verification", "submission_results", "reindex", "report_id", "check", "pdf", "notified", "errors", "calendar_ids", "topic_ids", "checkpoint")


def view(r: dict[str, Any], *, with_state: bool = False) -> dict[str, Any]:
    """The JSON shape of a run for the API, the admin UI and MCP. Never contains secrets (state holds none)."""

    def iso(v: Any) -> str | None:
        return v.isoformat() if hasattr(v, "isoformat") else (str(v) if v else None)

    out = {
        "run_id": str(r.get("run_id")),
        "flow": r.get("flow_name"),
        "target_id": r.get("target_id"),
        "draft_id": str(r["draft_id"]) if r.get("draft_id") else None,
        "status": r.get("status"),
        "current_step": r.get("current_step"),
        "outcome": (r.get("outputs") or {}).get("outcome") if isinstance(r.get("outputs"), dict) else None,
        "outputs": r.get("outputs") or {},
        "error": r.get("error"),
        "tokens": int(r.get("tokens") or 0),
        "cost_usd": round(float(r.get("cost_usd") or 0), 6),
        "triggered_by": r.get("triggered_by"),
        "trigger_type": TRIGGER_TYPES.get(str(r.get("triggered_by")), "manual"),
        "correlation_id": r.get("correlation_id"),
        "started_at": iso(r.get("started_at")),
        "finished_at": iso(r.get("finished_at")),
    }
    if "attempt" in r:  # D-176: the execution record of the workflow engine
        earlier = [a for a in (r.get("attempts") or []) if isinstance(a, dict)]
        began, ended = r.get("running_at"), r.get("finished_at")
        out.update(
            workflow_version=r.get("workflow_version"),
            attempt=int(r.get("attempt") or 1),
            max_attempts=int(r.get("max_attempts") or 1),
            retry_count=int(r.get("attempt") or 1) - 1,
            next_attempt_at=iso(r.get("next_attempt_at")),
            running_at=iso(began),
            duration_s=round((ended - began).total_seconds(), 3) if isinstance(began, datetime) and isinstance(ended, datetime) else None,
            error_type=r.get("error_type"),
            attempts=earlier,
            total_tokens=int(r.get("tokens") or 0) + sum(int(a.get("tokens") or 0) for a in earlier),
            total_cost_usd=round(float(r.get("cost_usd") or 0) + sum(float(a.get("cost_usd") or 0) for a in earlier), 6),
            topic_ids=list(r.get("topic_ids") or []),
            calendar_ids=list(r.get("calendar_ids") or []),
            article_ids=list(r.get("article_ids") or []),
            trigger_run_id=str(r["trigger_run_id"]) if r.get("trigger_run_id") else None,
        )
    led = ((out["outputs"].get("result") or {}).get("ledger") or {}) if isinstance(out["outputs"], dict) and isinstance(out["outputs"].get("result"), dict) else {}
    if isinstance(led, dict) and isinstance(led.get("decisions"), dict):  # KAN-169: a discovery run's candidates by decision
        out["discovery_decisions"] = {str(k): int(v or 0) for k, v in led["decisions"].items()}
        if isinstance(led.get("accounting"), dict):
            out["discovery_accounting"] = led["accounting"]
    if r.get("executor"):  # isolated execution: where it ran and what it was made of
        out["executor"] = r["executor"]
        out["parent_run_id"] = str(r["parent_run_id"]) if r.get("parent_run_id") else None
        out["definition"] = r.get("definition")
    if with_state:
        out["state"] = r.get("state_json") or {}
    return out
