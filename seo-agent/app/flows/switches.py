"""Flows switched off (or deleted) in the admin: AI & SEO → Flows (moks-cms crewai_flows, migration 0041).

The web app serves GET /internal/seo-agent/flow-switches: {"disabled": [{"flow": "<flow name>", "reason": "…"}]}. The
runner asks before every kickoff (FlowRunner.kickoff), whoever starts it (a person, a schedule, another flow, MCP, an
approval), and refuses a switched-off flow with 409 and the admin's reason. A step flow (custom_flow) is switched off
per flow by the web app itself: it serves only the enabled ones (GET /custom-flows).

The answer is kept for TTL_S seconds. When the web app cannot be reached the last answer stands (nothing is off until the
web app has said so once), so an outage of the web app never stops flows that were on.

KAN-162 (D-395): the same answer carries the editorial emergency mode (Calendar → Emergency control), {"mode": "normal" |
"drain" | "stop" | "approval_only"}. One cached read serves every start and every stage boundary:
- drain: no new run starts (whoever starts it); a run already going finishes, including the child runs its steps start;
- stop: no new run starts, and a running run is cancelled at its next stage boundary (SeoFlow.step);
- approval_only and normal: runs start as usual (the web app forces the approval policy itself).
A mode the agent does not know reads as normal; while the web app cannot be reached the last mode stands, so a Stop
the agent has seen once stays in force through an outage, and a Stop set during an outage takes effect at the first
answer after it.
"""

from __future__ import annotations

import asyncio
import logging
import time
from datetime import datetime
from typing import Any

from .. import metrics
from ..runs import RunError

log = logging.getLogger("seo_agent.flows.switches")

TTL_S = 30.0
FETCH_TIMEOUT_S = 5.0
MODES = ("normal", "drain", "stop", "approval_only")
WHERE = "Editorial → Calendar → Emergency control"


class FlowSwitches:
    def __init__(self, web: Any, ttl_s: float = TTL_S, clock: Any = time.monotonic):
        self.web = web
        self.ttl_s = ttl_s
        self.clock = clock
        self._off: dict[str, str] = {}
        self._mode = "normal"
        self._at: float | None = None
        self._lock = asyncio.Lock()

    async def disabled(self) -> dict[str, str]:
        """{flow name: reason} of the flows switched off in the admin."""
        get = getattr(self.web, "flow_switches", None)
        if get is None:
            return {}
        if self._at is not None and self.clock() - self._at < self.ttl_s:
            return self._off
        async with self._lock:
            if self._at is not None and self.clock() - self._at < self.ttl_s:
                return self._off
            try:
                got = await asyncio.wait_for(get(), FETCH_TIMEOUT_S)
                rows = got.get("disabled") if isinstance(got, dict) else None
                self._off = {str(r["flow"]): str(r.get("reason") or "") for r in rows or [] if isinstance(r, dict) and isinstance(r.get("flow"), str)}
                mode = got.get("mode") if isinstance(got, dict) else None
                self._mode = mode if mode in MODES else "normal"
                metrics.set_editorial_mode(self._mode, _epoch(got.get("modeChangedAt") if isinstance(got, dict) else None))
            except Exception as e:  # keep the last answer
                log.info("flow switches unavailable; the last answer stands", extra={"event": "flow_switches_unavailable", "error": type(e).__name__})
            self._at = self.clock()
        return self._off

    async def mode(self) -> str:
        """The editorial emergency mode (KAN-162): normal, drain, stop or approval_only. Cached with the switches."""
        await self.disabled()
        return self._mode

    async def check(self, name: str, *, child: bool = False) -> None:
        """Refuses a start: a flow switched off in the admin, or any new run while the emergency mode is drain or stop. A
        child run (started by a running run's step) still starts in drain, so the running run can finish."""
        off = await self.disabled()
        if name in off:
            reason = off[name]
            raise RunError(409, f"{name} is switched off in the admin" + (f": {reason}" if reason else "") + " (AI & SEO → Flows)")
        refused = refuses_start(self._mode, child=child)
        if refused:
            raise RunError(409, f"{name} was not started: {refused} ({WHERE})")

    def forget(self) -> None:
        self._at = None


def refuses_start(mode: str, *, child: bool = False) -> str | None:
    """Why a new run may not start in this emergency mode (None: it may)."""
    if mode == "stop":
        return "editorial automation is stopped; nothing new starts until an admin sets it back to Normal"
    if mode == "drain" and not child:
        return "editorial automation is draining; runs already going finish, nothing new starts until an admin sets it back to Normal"
    return None


def _epoch(v: object) -> float:
    """An ISO time as seconds since the epoch; 0 for none or an unreadable one."""
    if not isinstance(v, str) or not v:
        return 0.0
    try:
        return datetime.fromisoformat(v.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0
