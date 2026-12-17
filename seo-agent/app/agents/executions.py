"""The durable record of every agent execution (D-183): one seo_agent_executions row per run_agent call, completed or
not, for the admin's AI & automation → Agents (history, errors, tokens and cost per agent).

The web app owns the table (moks-cms migration 0080) and may be deployed after this service, so the Postgres store
checks once that the table exists and records nothing until it does (one warning, never a failed execution). Like
the skill registry's executions (app/skill_registry/store.py), recording never raises and never delays the agent's
result past RECORD_TIMEOUT_S: an execution's outcome does not depend on its bookkeeping.

What a row holds is ExecutionMetadata (app/agents/runner.py) plus the error code and message when it failed. No
prompt, input or output text: those stay in the run's transcripts (seo_flow_run_calls), under their retention.
"""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Protocol

from .. import lineage

log = logging.getLogger("seo_agent.agents")

RECORD_TIMEOUT_S = 5.0
MAX_MESSAGE = 500


class ExecutionStore(Protocol):
    async def record(self, row: dict[str, Any]) -> None: ...


def row_of(meta: Any, error_code: str | None = None, error_message: str | None = None) -> dict[str, Any]:
    """An ExecutionMetadata (+ the failure) as the table's columns."""
    m = meta.model_dump() if hasattr(meta, "model_dump") else dict(meta)
    return {
        "execution_id": m["execution_id"],
        "run_id": m.get("run_id") or None,
        "crew": m["crew"],
        "agent": m["agent"],
        "agent_ref": m["agent_ref"],
        "prompt_version": m.get("prompt_version") or "",
        "mode": m.get("mode") or "crew",
        "status": m.get("status") or "failed",
        "error_code": error_code if m.get("status") != "completed" else None,
        "error_message": (" ".join(str(error_message).split())[:MAX_MESSAGE] or None) if error_message and m.get("status") != "completed" else None,
        "attempts": max(1, int(m.get("attempts") or 1)),
        "model_alias": m.get("model_alias") or "",
        "models": [str(x) for x in m.get("models") or []],
        "llm_calls": int(m.get("llm_calls") or 0),
        "input_tokens": int(m.get("input_tokens") or 0),
        "output_tokens": int(m.get("output_tokens") or 0),
        "cache_read_tokens": int(m.get("cache_read_tokens") or 0),
        "cache_write_tokens": int(m.get("cache_write_tokens") or 0),
        "total_tokens": int(m.get("total_tokens") or 0),
        "cost_usd": float(m.get("cost_usd") or 0.0),
        "tool_calls": [str(x) for x in m.get("tool_calls") or []],
        "skills": [str(x) for x in m.get("skills") or []],
        "trace_id": m.get("trace_id") or None,
        "started_at": m.get("started_at") or m.get("finished_at"),
        "finished_at": m.get("finished_at") or m.get("started_at"),
        "duration_ms": int(m.get("duration_ms") or 0),
    }


@dataclass
class MemoryExecutionStore:
    """Tests, and a process with no database."""

    rows: list[dict[str, Any]] = field(default_factory=list)
    fail: Exception | None = None

    async def record(self, row: dict[str, Any]) -> None:
        if self.fail is not None:
            raise self.fail
        self.rows.append(dict(row))


class PgExecutionStore:
    """Postgres, through the agent's async pool. Records only once migration 0080 has created the table."""

    def __init__(self, pool: Any):
        self.pool = pool
        self._ready: bool | None = None

    async def _has_table(self, c: Any) -> bool:
        if self._ready is None:
            cur = await c.execute("select to_regclass('seo_agent_executions') is not null as ok")
            row = await cur.fetchone()
            self._ready = bool(row and (row["ok"] if isinstance(row, dict) else row[0]))
            if not self._ready:
                log.warning(
                    "agent executions are not recorded: the web app's migration 0080 has not created seo_agent_executions yet",
                    extra={"event": "agent_executions_table_missing"},
                )
        return self._ready

    async def record(self, row: dict[str, Any]) -> None:
        async with self.pool.connection() as c:
            if not await self._has_table(c):
                return
            await c.execute(
                """insert into seo_agent_executions (execution_id, run_id, crew, agent, agent_ref, prompt_version, mode, status,
                     error_code, error_message, attempts, model_alias, models, llm_calls, input_tokens, output_tokens,
                     cache_read_tokens, cache_write_tokens, total_tokens, cost_usd, tool_calls, skills, trace_id, started_at,
                     finished_at, duration_ms)
                   values (%(execution_id)s::uuid, case when %(run_id)s ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then %(run_id)s::uuid end, %(crew)s, %(agent)s,
                     %(agent_ref)s, %(prompt_version)s, %(mode)s, %(status)s, %(error_code)s, %(error_message)s, %(attempts)s,
                     %(model_alias)s, %(models)s, %(llm_calls)s, %(input_tokens)s, %(output_tokens)s, %(cache_read_tokens)s,
                     %(cache_write_tokens)s, %(total_tokens)s, %(cost_usd)s, %(tool_calls)s, %(skills)s, %(trace_id)s,
                     %(started_at)s::timestamptz, %(finished_at)s::timestamptz, %(duration_ms)s)
                   on conflict do nothing""",  # the primary key is its only unique constraint: no target, so no SELECT grant
                row,
            )


_store: ExecutionStore | None = None


def install(store: ExecutionStore | None) -> ExecutionStore | None:
    """The process's store (app/main.py build_container: the service and every run pod). None: record nothing."""
    global _store
    _store = store
    return store


def runtime() -> ExecutionStore | None:
    return _store


async def record_execution(meta: Any, error_code: str | None = None, error_message: str | None = None) -> None:
    """Write one execution row. Never raises (CancelledError aside) and never waits more than RECORD_TIMEOUT_S."""
    store = _store
    if store is None:
        return
    try:
        row = row_of(meta, error_code, error_message)
        lineage.tally_skills(row["run_id"], row["skills"])  # KAN-205: the stage record keeps the skill versions too
        if not row["started_at"]:
            row["started_at"] = row["finished_at"] = datetime.now().astimezone().isoformat()
        await asyncio.wait_for(store.record(row), timeout=RECORD_TIMEOUT_S)
    except asyncio.CancelledError:
        raise
    except Exception as e:
        log.warning(
            "agent execution not recorded",
            extra={"event": "agent_execution_not_recorded", "error": type(e).__name__, "execution_id": getattr(meta, "execution_id", None)},
        )
