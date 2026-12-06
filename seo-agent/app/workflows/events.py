"""Event triggers: when a run ends, start the workflows that wait for it (EventTrigger), each once.

Durable without a queue of its own: the run's end and `events_pending = true` are written in one UPDATE (app/runs.py
`_finish`, `fail_lost`), so an end is never recorded without its events. The process that recorded the end then fires
them at once and clears the flag; if it dies first, a sweep fires them (the execution manager every EVENTS_EVERY_S, or
in local mode each agent's sweep). Firing twice is harmless: each start carries the idempotency key
`event:<ended run id>:<workflow>`, so the second one gets the first one's run back.

A workflow that already has a run going for the same target is not started twice (one active run per flow + target).
The event then waits: the flag stays set and the next sweep tries again, so the workflow still runs once after the run
that triggered it ended. A refused start (the workflow is switched off, or its inputs do not fit) is recorded in the
ended run's log and not tried again, nor is an event whose input mapping says there is nothing to do."""

from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import Any

from .. import metrics
from ..logs import log_fields

log = logging.getLogger("seo_agent.workflows")


def event_key(run_id: str, workflow: str) -> str:
    return f"event:{run_id}:{workflow}"[:200]


def wants_events(registry: Any, flow: str, status: str) -> bool:
    return any(status in t.when for _wf, t in registry.downstream(flow))


async def fire(runner: Any, row: Mapping[str, Any]) -> list[dict[str, Any]]:
    """Starts what waits for the ended run `row`. Clears its flag unless something must be tried again."""
    from ..runs import RunError, view

    flow, status, run_id = str(row["flow_name"]), str(row["status"]), str(row["run_id"])
    number = row.get("run_number")
    label = f"{flow} #{number}" if number else f"{flow} {run_id[:8]}"
    out: list[dict[str, Any]] = []
    again = False
    for wf, trigger in runner.workflows.downstream(flow):
        if status not in trigger.when:
            continue
        entry: dict[str, Any] = {"workflow": wf.name, "after": flow, "after_run_id": run_id, "status": status}
        key = event_key(run_id, wf.name)
        try:
            same = await runner.store.by_idempotency_key(wf.name, key)
            if same:
                entry.update(outcome="started", run_id=str(same.get("run_id")))
                out.append(entry)
                continue
            inputs = trigger.inputs({**view(dict(row)), "inputs": dict(row.get("inputs") or {})})
        except Exception as e:  # a mapping that raises is a bug in the workflow's definition: say so, do not loop on it
            entry.update(outcome="mapping_failed", error=f"{type(e).__name__}: {str(e)[:300]}")
            _said(entry, label)
            out.append(entry)
            continue
        if inputs is None:
            entry["outcome"] = "nothing_to_do"
            _said(entry, label)
            out.append(entry)
            continue
        try:
            r = await runner.kickoff(
                wf.name,
                inputs,
                triggered_by="event",
                actor=f"event:{label}"[:200],
                correlation_id=str(row.get("correlation_id") or run_id),
                idempotency_key=key,
                trigger_run_id=run_id,
            )
            if r.get("existing") and not await runner.store.by_idempotency_key(wf.name, key):
                entry.update(outcome="waiting", run_id=str(r.get("run_id")))  # another run for that target is going
                again = True
            else:
                entry.update(outcome="started", run_id=str(r.get("run_id")))
        except RunError as e:  # switched off, inputs refused, not allowed: recorded, not tried again
            entry.update(outcome="refused", error=str(e)[:300])
        except Exception as e:  # the database or the pooler: the sweep tries again
            entry.update(outcome="error", error=f"{type(e).__name__}: {str(e)[:300]}")
            again = True
        _said(entry, label)
        out.append(entry)
    if not again:
        await runner.store.update(run_id, events_pending=False)
    return out


WORDS = {
    "started": "started {workflow} (run {run_id})",
    "waiting": "{workflow} has a run going for the same target ({run_id}); it starts again once that one ends",
    "nothing_to_do": "{workflow} had nothing to do after this run",
    "refused": "{workflow} was not started: {error}",
    "mapping_failed": "{workflow} was not started: its inputs could not be made from this run ({error})",
    "error": "{workflow} could not be started yet ({error}); trying again shortly",
}


def _said(entry: dict[str, Any], label: str) -> None:
    metrics.WORKFLOW_EVENTS.labels(workflow=metrics.flow_label(entry["workflow"]), outcome=entry["outcome"]).inc()
    text = WORDS[entry["outcome"]].format(**{"run_id": "", "error": "", **entry})
    level = logging.WARNING if entry["outcome"] in ("refused", "mapping_failed", "error") else logging.INFO
    fields = log_fields({k: v for k, v in entry.items() if k != "status"}, "workflow")
    log.log(level, f"After {label} ({entry['status']}): {text}", extra={"event": "workflow_event", **fields, "run_status": entry["status"]})


async def fire_pending(runner: Any, older_than_s: float = 5.0, limit: int = 50) -> int:
    """The sweep: fires the events of ended runs whose flag is still set. Returns how many runs it looked at."""
    rows = await runner.store.pending_events(older_than_s, limit)
    for row in rows:
        try:
            await fire(runner, row)
        except Exception as e:  # the next sweep tries again
            log.warning(f"Could not fire the events of run {row.get('run_id')}: {type(e).__name__}", extra={"event": "workflow_events_failed", "run_id": str(row.get("run_id")), "error": type(e).__name__})
    return len(rows)
