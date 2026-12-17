"""Lab execution targets as the Lab Manager sees them (D-406, KAN-192, KAN-203).

The CMS keeps the targets (table `lab_target`, migration 0119): `linux-lab` is the only one that can be enabled.
The agent only reads the row of `linux-lab` (SELECT, scripts/db-role.sql) for two switches an admin sets there:
enabled and maintenance. Where a Lab pod runs is NOT read from the row: the selector and toleration are constants
(lab_placement.py), so a target record can never widen placement or turn on a fallback.

Discovery replaces runner registration (KAN-203): the target's health comes from the Kubernetes API (the nodes that
carry the Lab labels) and from a functional probe, a short sandbox Lab Job run through the normal Lab Manager path
(same selector, toleration, queue and cleanup). No credential is issued to the host and nothing polls the site.
"""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass
from typing import Any

from .lab_placement import GUI_LABEL, LAB_TARGET_ID, WorkerState

log = logging.getLogger("seo_agent.lab")

#: The CMS table. Read only, one row.
#: Concurrency when the CMS has no row (migration 0119 not applied yet): the seed row's value.
DEFAULT_CONCURRENCY = 2
#: What the functional probe runs in a sandbox Lab pod: the kernel's name and CPU type, the user id. No network.
PROBE_COMMAND = "uname -s; uname -m; id -u"


@dataclass(frozen=True)
class TargetDispatch:
    """The CMS's switches for linux-lab. `known` is False when the row could not be read (no database, the migration
    not applied, the database down): dispatch then goes on, pinned to the worker as always."""

    enabled: bool = True
    maintenance: bool = False
    concurrency: int = DEFAULT_CONCURRENCY
    timeout_s: int = 0  # 0: no cap of the target's own
    known: bool = False

    def public(self) -> dict[str, Any]:
        return {"target": LAB_TARGET_ID, "enabled": self.enabled, "maintenance": self.maintenance, "concurrency": self.concurrency, "timeout_s": self.timeout_s or None, "known": self.known}


class PgLabTargets:
    """Reads linux-lab's switches from the CMS database, at most once per `ttl_s` (a change applies within that)."""

    def __init__(self, pool: Any, ttl_s: float = 15.0, clock: Any = time.monotonic):
        self.pool = pool
        self.ttl_s = ttl_s
        self.clock = clock
        self._cached: tuple[float, TargetDispatch] | None = None

    async def dispatch(self) -> TargetDispatch:
        now = self.clock()
        if self._cached and now - self._cached[0] < self.ttl_s:
            return self._cached[1]
        out = TargetDispatch()
        try:
            async with self.pool.connection() as conn:
                cur = await conn.execute(
                    "select enabled, maintenance, concurrency, timeout_seconds from lab_target where id = %s",
                    (LAB_TARGET_ID,),
                )
                row = await cur.fetchone()
            if row is not None:
                enabled, maintenance, concurrency, timeout_s = row
                out = TargetDispatch(bool(enabled), bool(maintenance), max(1, int(concurrency or 1)), int(timeout_s or 0), True)
            else:  # the migration is applied but the row was deleted by hand: nothing may run until an admin adds it
                out = TargetDispatch(enabled=False, known=True)
        except Exception as e:  # no table yet (0119 not applied) or the database is down: placement still holds
            log.warning(f"could not read the Lab target {LAB_TARGET_ID}: {type(e).__name__}", extra={"event": "lab_target_unread"})
        self._cached = (now, out)
        return out


def capabilities(worker: WorkerState, probe: dict[str, Any] | None) -> list[dict[str, Any]]:
    """What the target can do, each proved by trusted state or the probe, never by a host's own report:

    - `k8s.node`: a node with the Lab labels and taint is Ready and not cordoned (the API).
    - `k8s.placement`: the probe's pod ran on such a node (the pod's own status).
    - `linux.cli`: the probe ran a shell command and the kernel says Linux.
    - `gui`: the node is labelled for GUI work; a functional display check comes with the Phase 21 recipes.
    - `windows`: unsupported. Windows is a future external target only (D-405); nothing is installed for it.
    """
    nodes = {n.name: n for n in worker.nodes}
    ready = [n for n in worker.nodes if n.schedulable]
    out: list[dict[str, Any]] = [
        {"id": "k8s.node", "ok": bool(ready), "detail": f"{ready[0].name} is Ready, labelled, untainted and not cordoned" if ready else (worker.reason or "no Lab node")},
    ]
    stdout = str((probe or {}).get("stdout") or "")
    node = str((probe or {}).get("node") or "")
    ran = probe is not None and not probe.get("not_started") and not probe.get("timed_out")
    if probe is None:
        out.append({"id": "k8s.placement", "ok": False, "detail": "not probed"})
        out.append({"id": "linux.cli", "ok": False, "detail": "not probed"})
    elif not ran:
        why = str(probe.get("stderr") or "the probe did not run")[:200]
        out.append({"id": "k8s.placement", "ok": False, "detail": why})
        out.append({"id": "linux.cli", "ok": False, "detail": why})
    else:
        view = nodes.get(node)
        placed = bool(view and view.labels_ok and view.identity_ok)
        out.append({"id": "k8s.placement", "ok": placed, "detail": f"the probe pod ran on {node}" if placed else f"the probe pod ran on {node or 'an unknown node'}, not a Lab node"})
        lines = [ln.strip() for ln in stdout.splitlines() if ln.strip()]
        linux = int(probe.get("exit_code", 1)) == 0 and bool(lines) and lines[0] == "Linux"
        out.append({"id": "linux.cli", "ok": linux, "detail": " ".join(lines[:2])[:80] if linux else f"exit code {probe.get('exit_code')}"})
    gui = any((n.labels_ok and n.identity_ok and n.schedulable) for n in worker.nodes)
    out.append({"id": "gui", "ok": gui, "detail": f"node label {GUI_LABEL}=true; a functional display check comes with the Phase 21 recipes" if gui else "no Ready node labelled for GUI work"})
    out.append({"id": "windows", "ok": False, "detail": "unsupported: Windows is a future external target (D-405)"})
    return out


def health(worker: WorkerState) -> str:
    """One word for the CMS: ready, not_ready, cordoned, absent, misconfigured or unknown."""
    if not worker.known:
        return "unknown"
    if not worker.nodes:
        return "absent"
    if any(n.schedulable for n in worker.nodes):
        return "ready"
    if any(not (n.labels_ok and n.identity_ok) or n.os not in ("", "linux") for n in worker.nodes):
        return "misconfigured"
    if any(n.cordoned for n in worker.nodes):
        return "cordoned"
    return "not_ready"
