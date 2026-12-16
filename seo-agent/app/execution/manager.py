"""The execution manager: the only part of the service that talks to Kubernetes. It runs beside the internal API and
reconciles `seo_flow_runs` (what should run) with the runs namespace's Jobs (what does), every few seconds and as soon
as a run is queued:

1. a run whose Job failed, ended without recording a result, or disappeared is recorded failed, with why;
2. each queued run gets one Job (named after the run, so it can never get two). Runs a person, a schedule or MCP
   started wait while FLOW_MAX_CONCURRENT of them already have a pod (0 = no limit). A run another run started never
   waits: its parent holds a pod until it ends, so making it wait could stop both for ever;
3. finished Jobs are deleted shortly after they end (the pause lets the log collector read the last lines), and the pod
   of a run that was cancelled is deleted if it has not stopped by itself;
4. what the finished pods counted is added to this process's metrics.

Workflows (D-176): before each pass, the retrying runs whose next attempt is due are queued again; each attempt gets a
Job of its own (an earlier attempt's Job is only ever removed, never read as the run's state); a workflow's own limit on
runs at once (WorkflowDefinition.max_concurrent) holds its queued runs back like the global one; a Job that reached its
deadline ends its run timed_out; and every EVENTS_EVERY_S the events of ended runs that nobody fired yet are fired
(app/workflows/events.py).

Everything is safe to repeat, and nothing is kept in memory that a restart would lose. With several replicas one at a
time reconciles (an advisory lock)."""

from __future__ import annotations

import asyncio
import logging
import time
from collections import Counter
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from .. import metrics
from ..config import Settings
from ..runs import BUILD, LIVE, TERMINAL, FlowRunner
from .jobs import DEADLINE_ERROR, RUN_LABEL, TemplateError, attempt_of, build_job, config_env, job_state, load_template, run_id_of, selector, why_failed
from .kube import Kube, KubeError

log = logging.getLogger("seo_agent.execution")

INTERVAL_S = 2.0
# A running run without a Job for this long has lost its pod (the pause covers a Job list read just before a change).
GONE_GRACE_S = 15.0
# A run that has ended (cancelled) whose pod is still running this long after is deleted.
STOP_GRACE_S = 60.0
LEADER_LOCK = "execution-manager"
GONE_ERROR = "its pod is gone (deleted, or lost with its node) before it recorded a result; rerun to start again"
# How often the events of ended runs that are still pending are fired (most are fired by the pod that ended the run).
EVENTS_EVERY_S = 10.0


def holds(mode: str, attempt: int) -> bool:
    """KAN-162: whether a queued run that is not a child waits under this emergency mode."""
    return mode == "stop" or (mode == "drain" and attempt <= 1)


class ExecutionManager:
    def __init__(self, runner: FlowRunner, kube: Kube, settings: Settings, *, now: Callable[[], datetime] = lambda: datetime.now(UTC)):
        self.runner = runner
        self.kube = kube
        self.settings = settings
        self.now = now
        self.problem: str | None = None  # why the last pass did not work, for /readyz
        self._wake = asyncio.Event()
        self._leader: Any = None
        self._events_at = 0.0
        self._warned_unlimited = False  # G-RUN-11: said once per process that run pods have no limit

    def wake(self) -> None:
        self._wake.set()

    async def run_forever(self, interval_s: float = INTERVAL_S) -> None:
        while True:
            try:
                await self.tick()
                self.problem = None
            except Exception as e:  # the next pass tries again; runs stay as recorded
                self.problem = f"execution manager: {type(e).__name__}: {str(e)[:200]}"
                log.warning("execution pass failed", extra={"event": "execution_pass_failed", "error": self.problem})
            try:
                await asyncio.wait_for(self._wake.wait(), interval_s)
            except TimeoutError:
                pass
            self._wake.clear()

    async def _leading(self) -> bool:
        if self._leader is not None and hasattr(self._leader, "execute"):
            try:
                await self._leader.execute("select 1")  # the lock lives as long as this connection
            except Exception:
                await self.runner.locks.release(self._leader)
                self._leader = None
        if self._leader is None:
            self._leader = await self.runner.locks.acquire(LEADER_LOCK)
        return self._leader is not None

    async def tick(self) -> None:
        """One reconcile pass."""
        if not await self._leading():
            return
        namespace = self.settings.flow_runs_namespace
        await self.runner.requeue_retries()  # retrying → queued when due: this pass gives them their pods
        # Jobs first, rows second: a Job that is finished here had already written its run's end when the row is read.
        listed = [j for j in await self.kube.list_jobs(namespace, selector()) if run_id_of(j)]
        active = {str(r["run_id"]): r for r in await self.runner.store.isolated_active()}
        # Each queued/running run's Job of its current attempt. A Job of an earlier attempt is only removed (_remove).
        jobs = {run_id_of(j): j for j in listed if run_id_of(j) in active and attempt_of(j) == int(active[run_id_of(j)].get("attempt") or 1)}
        await self._record_lost(active, jobs)
        await self._dispatch(active, jobs)
        await self._remove(listed)
        for run_id in await self.runner.store.runs_with_pod_metrics():
            counted = await self.runner.store.take_pod_metrics(run_id)
            if counted:
                metrics.apply(counted)
        if time.monotonic() - self._events_at >= EVENTS_EVERY_S:
            self._events_at = time.monotonic()
            await self.runner.fire_pending_events()

    async def _record_lost(self, active: dict[str, dict[str, Any]], jobs: dict[str, dict[str, Any]]) -> None:
        for run_id, row in active.items():
            job = jobs.get(run_id)
            if job is None:
                if row["status"] == "running" and float(row.get("idle_s") or 0) > GONE_GRACE_S:
                    await self.runner.fail_lost(run_id, GONE_ERROR)
                continue
            state, reason, _ = job_state(job)
            if state == "active":
                continue
            try:
                pods = await self.kube.list_pods(self.settings.flow_runs_namespace, f"{RUN_LABEL}={run_id}")
            except KubeError:
                pods = []
            why = why_failed(reason, pods) if state == "failed" else "its pod ended without recording a result"
            if why == DEADLINE_ERROR:  # the Job's deadline (the workflow's time limit plus the time to start), nothing else
                await self.runner.fail_lost(run_id, why, error_type="timeout", status="timed_out")
            else:
                await self.runner.fail_lost(run_id, why)

    async def _dispatch(self, active: dict[str, dict[str, Any]], jobs: dict[str, dict[str, Any]]) -> None:
        limit = self.settings.flow_max_concurrent
        if not limit and not self._warned_unlimited:
            # G-RUN-11: every run pod opens its own database connections (app/runner.py POOL_MAX, SYNC_POOL_MAX and the run's
            # lock), so with no limit a burst of runs can use up the database's connections, as on 2026-12-14.
            self._warned_unlimited = True
            log.warning(
                'run pods have no limit (FLOW_MAX_CONCURRENT 0): a burst of runs can use up the database\'s connections; set "Flow pods at once" in Agent limits',
                extra={"event": "flow_pods_unlimited"},
            )
        # KAN-162 (D-395): the editorial emergency mode. Drain holds queued runs that have not started yet (a retry's next
        # attempt of a run already going still gets its pod); Stop holds every queued run that is not a child. A child
        # always gets its pod: its parent waits for it, and under Stop the child ends itself at its first step. Held
        # runs stay queued (nothing is cancelled or purged) and start once the mode is back to Normal.
        mode = await self._mode()
        held = 0
        # Pods held by runs that are not children (only these count against the limit).
        running = [run_id for run_id, job in jobs.items() if job_state(job)[0] == "active" and run_id in active]
        busy = sum(1 for run_id in running if not active[run_id].get("parent_run_id"))
        # Pods per workflow, for a workflow's own limit (WorkflowDefinition.max_concurrent).
        per_flow = Counter(str(active[run_id]["flow_name"]) for run_id in running)
        queued = [r for run_id, r in active.items() if r["status"] == "queued" and run_id not in jobs]
        queued.sort(key=lambda r: (not r.get("parent_run_id"), -float(r.get("age_s") or 0)))  # children, then oldest
        for row in queued:
            root = not row.get("parent_run_id")
            run_id, flow = str(row["run_id"]), str(row["flow_name"])
            if root and holds(mode, int(row.get("attempt") or 1)):
                held += 1
                continue
            if root and limit and busy >= limit:
                continue
            own = self.runner.workflows.get(flow).max_concurrent
            if root and own and per_flow[flow] >= own:
                continue
            try:
                await self._create(row)
            except TemplateError as e:
                await self.runner.fail_lost(run_id, f"no pod could be made: {e}")
                continue
            except KubeError as e:
                if e.status == 409:
                    # A Job of this name exists: this run's (another pass, or one before a restart). One left over from
                    # a number used before (a restored database) is removed below, and the run gets its own next pass.
                    pass
                elif e.transient:
                    log.warning("Kubernetes did not take the run's pod yet", extra={"event": "flow_pod_wait", "run_id": run_id, "flow": flow, "error": e.message})
                    return
                else:
                    await self.runner.fail_lost(run_id, f"Kubernetes refused its pod ({e.status}): {e.message[:300]}")
                    continue
            per_flow[flow] += 1
            if root:
                busy += 1
        if held:
            log.info(f"{held} queued run(s) wait: editorial automation is set to {mode}", extra={"event": "flow_runs_held", "mode": mode, "held": held})

    async def _mode(self) -> str:
        switches = getattr(self.runner, "switches", None)
        if switches is None or not hasattr(switches, "mode"):
            return "normal"
        try:
            return str(await switches.mode())
        except Exception:
            return "normal"

    async def _create(self, row: dict[str, Any]) -> None:
        s = self.settings
        run_id, flow = str(row["run_id"]), str(row["flow_name"])
        wf = self.runner.workflows.get(flow)
        attempt = int(row.get("attempt") or 1)
        job = build_job(
            load_template(s.flow_job_template),
            run_id=run_id,
            flow=flow,
            run_number=row.get("run_number"),
            namespace=s.flow_runs_namespace,
            env=config_env(s.flow_env_dir),
            # The run has its own limit (the workflow's, else SEO_FLOW_TIMEOUT_SECONDS); this one also covers waiting
            # for a node and the start.
            deadline_s=int(self.runner.time_limit(flow)) + s.flow_pod_start_s,
            ttl_s=s.flow_job_ttl_s,
            build=BUILD,
            attempt=attempt,
            triggered_by=str(row.get("triggered_by") or "") or None,
            version=str(row.get("workflow_version") or "") or None,
            correlation_id=str(row.get("correlation_id") or "") or None,
            resources=wf.resources.as_k8s() if wf.resources else None,
            credentials=wf.credentials,
        )
        await self.kube.create_job(s.flow_runs_namespace, job)
        name = job["metadata"]["name"]
        said = f"Asked Kubernetes for a pod (Job {name})" + (f" for attempt {attempt}" if attempt > 1 else "")
        log.info(said, extra={"event": "flow_pod_requested", "run_id": run_id, "flow": flow, "job": name, "attempt": attempt})

    async def _remove(self, listed: list[dict[str, Any]]) -> None:
        for job in listed:
            run_id = run_id_of(job)
            row = await self.runner.store.get(run_id)
            state, _, finished = job_state(job)
            current = row is not None and attempt_of(job) == int(row.get("attempt") or 1)
            if row is not None and current and row.get("status") in LIVE:
                continue  # its run's current attempt, still going
            if row is not None:
                # The run ended, is waiting to retry, or this is an earlier attempt's Job: removed once it has ended and
                # the log collector had its pause, or STOP_GRACE_S after the run moved on while its pod still runs.
                moved_on = row.get("finished_at") if row.get("status") in TERMINAL else row.get("updated_at")
                since = finished if state != "active" else moved_on
                keep = self.settings.flow_job_keep_s if state != "active" else STOP_GRACE_S
                if isinstance(since, datetime) and (self.now() - since).total_seconds() < keep:
                    continue
            await self.kube.delete_job(self.settings.flow_runs_namespace, str(job["metadata"]["name"]))
            log.info("flow pod removed", extra={"event": "flow_pod_removed", "run_id": run_id, "job": job["metadata"]["name"], "job_state": state})
