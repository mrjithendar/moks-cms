"""KAN-162 (D-395): the editorial emergency mode (Editorial → Calendar → Emergency control) as the agent applies it.

normal and approval_only start runs as usual; drain starts no new run (a running run's child still starts, so the
running run can finish); stop starts nothing and cancels a running run at its next stage boundary. The mode comes with
the flow switches (one cached read), and the last answer stands while the web app cannot be reached."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
import yaml

from app import metrics
from app.execution.manager import ExecutionManager, holds
from app.flows.base import SeoFlow
from app.flows.switches import FlowSwitches, refuses_start
from app.main import memory_container
from app.runs import ISOLATED, EmergencyStop, RunError
from tests.conftest import FakeWebApp, settings
from tests.test_execution import TEMPLATE, FakeCluster
from tests.test_flow_engine import crew_step, flow


class ModeWeb(FakeWebApp):
    mode: Any = "normal"
    fail: bool = False
    changed_at: str | None = "2026-12-16T09:00:00.000Z"
    calls_switches: int = 0

    async def flow_switches(self) -> dict[str, Any]:
        self.calls_switches += 1
        if self.fail:
            raise ConnectionError("web app down")
        return {"disabled": [], "mode": self.mode, "modeChangedAt": self.changed_at}


def test_which_starts_each_mode_refuses() -> None:
    assert refuses_start("normal") is None and refuses_start("approval_only") is None
    assert refuses_start("drain") and refuses_start("drain", child=True) is None
    assert refuses_start("stop") and refuses_start("stop", child=True)
    # The manager: drain holds a run that has not started; a retry's next attempt of a run already going still runs.
    assert holds("drain", 1) and not holds("drain", 2)
    assert holds("stop", 1) and holds("stop", 3)
    assert not holds("normal", 1) and not holds("approval_only", 1)


async def test_the_mode_is_one_cached_read_and_survives_an_outage() -> None:
    web = ModeWeb()
    now = [0.0]
    sw = FlowSwitches(web, ttl_s=30, clock=lambda: now[0])
    assert await sw.mode() == "normal"
    web.mode = "stop"
    assert await sw.mode() == "normal"  # cached
    for _ in range(5):
        await sw.mode()
    assert web.calls_switches == 1
    now[0] = 31
    assert await sw.mode() == "stop"
    web.fail = True  # the agent cannot reach the web app while stopped: Stop stays in force
    now[0] = 62
    assert await sw.mode() == "stop"
    web.fail, web.mode = False, "something new"
    now[0] = 93
    assert await sw.mode() == "normal"  # a mode this release does not know never stops anything


async def test_the_mode_is_a_metric_with_when_it_was_set() -> None:
    web = ModeWeb()
    web.mode = "drain"
    await FlowSwitches(web).mode()
    assert metrics.EDITORIAL_MODE.labels(mode="drain")._value.get() == 1
    assert metrics.EDITORIAL_MODE.labels(mode="normal")._value.get() == 0
    assert metrics.EDITORIAL_MODE_SINCE._value.get() == datetime(2026, 12, 16, 9, tzinfo=UTC).timestamp()
    web.mode, web.changed_at = "normal", None
    await FlowSwitches(web).mode()
    assert metrics.EDITORIAL_MODE.labels(mode="normal")._value.get() == 1


@pytest.mark.parametrize("mode", ["drain", "stop"])
async def test_no_new_run_starts_in_drain_or_stop_whoever_starts_it(mode: str) -> None:
    web = ModeWeb()
    web.mode = mode
    c = memory_container(settings(), llm=None, web=web)
    for trigger in ("manual", "cron", "mcp"):
        with pytest.raises(RunError) as e:
            await c.runner.kickoff("gsc_sync_flow", {}, triggered_by=trigger)
        assert e.value.status == 409 and "Emergency control" in str(e.value) and "Normal" in str(e.value)
    assert not c.store.rows


async def test_normal_and_approval_only_start_runs() -> None:
    for mode in ("normal", "approval_only"):
        web = ModeWeb()
        web.mode = mode
        c = memory_container(settings(), llm=None, web=web)
        r = await c.runner.kickoff("gsc_sync_flow", {}, triggered_by="manual")
        assert r["status"] == "queued"
        await c.runner.wait(r["run_id"], 30)


async def test_in_drain_a_running_run_still_starts_its_child_but_not_in_stop() -> None:
    from app.runs import CURRENT_RUN_ID

    for mode, allowed in (("drain", True), ("stop", False)):
        web = ModeWeb()
        web.mode = mode
        c = memory_container(settings(), llm=None, web=web)
        token = CURRENT_RUN_ID.set(str(uuid.uuid4()))  # inside a running run's step
        try:
            if allowed:
                r = await c.runner.kickoff("gsc_sync_flow", {}, triggered_by="flow")
                assert r["status"] == "queued"
                await c.runner.wait(r["run_id"], 30)
            else:
                with pytest.raises(RunError):
                    await c.runner.kickoff("gsc_sync_flow", {}, triggered_by="flow")
        finally:
            CURRENT_RUN_ID.reset(token)


# --- the execution manager ---------------------------------------------------------------------------------------------


@pytest.fixture
def template(tmp_path: Path) -> str:
    path = tmp_path / "job.yaml"
    path.write_text(yaml.safe_dump(TEMPLATE))
    return str(path)


def isolated(web: ModeWeb, template: str) -> tuple[Any, ExecutionManager, FakeCluster]:
    c = memory_container(settings(flow_execution=ISOLATED, flow_runs_namespace="runs", flow_job_template=template), llm=None, web=web)
    cluster = FakeCluster()
    manager = ExecutionManager(c.runner, cluster, c.settings)  # type: ignore[arg-type]
    c.runner.wake = manager.wake
    return c, manager, cluster


async def test_the_manager_holds_queued_runs_in_drain_and_stop_and_starts_them_after_normal(template: str, caplog: pytest.LogCaptureFixture) -> None:
    web = ModeWeb()
    c, manager, cluster = isolated(web, template)
    queued = await c.runner.kickoff("gsc_sync_flow", {})  # queued while Normal, before an admin chose Drain
    web.mode = "drain"
    c.runner.switches.forget()
    with caplog.at_level("INFO", logger="seo_agent.execution"):
        await manager.tick()
    assert cluster.created == [] and c.store.rows[queued["run_id"]]["status"] == "queued"  # held, not cancelled
    assert [r for r in caplog.records if getattr(r, "event", None) == "flow_runs_held"]
    # A retry's next attempt of a run already going still gets its pod in drain.
    retry = str(uuid.uuid4())
    await c.store.create(
        {
            "run_id": retry,
            "flow_name": "ga4_sync_flow",
            "target_id": "site",
            "status": "queued",
            "inputs": {},
            "triggered_by": "cron",
            "executor": ISOLATED,
            "attempt": 2,
        }
    )
    await manager.tick()
    assert [j["metadata"]["name"] for j in cluster.created] == ["ga4-sync-flow-1-retry1"]
    # Stop: nothing that is not a child gets a pod; a child does (it ends itself at its first step).
    web.mode = "stop"
    c.runner.switches.forget()
    child = str(uuid.uuid4())
    await c.store.create(
        {
            "run_id": child,
            "flow_name": "tech_audit_flow",
            "target_id": "site",
            "status": "queued",
            "inputs": {},
            "triggered_by": "flow",
            "executor": ISOLATED,
            "parent_run_id": retry,
        }
    )
    await manager.tick()
    assert len(cluster.created) == 2 and cluster.created[-1]["metadata"]["name"].startswith("tech-audit-flow")
    assert c.store.rows[queued["run_id"]]["status"] == "queued"
    # Back to Normal: the held run starts.
    web.mode = "normal"
    c.runner.switches.forget()
    await manager.tick()
    assert cluster.created[-1]["metadata"]["name"].startswith("gsc-sync-flow")


# --- stage boundaries ----------------------------------------------------------------------------------------------------


async def test_stop_cancels_a_running_run_at_its_next_stage_boundary(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.flows import custom as cf

    web = ModeWeb()

    class Outcome:
        def __init__(self, text: str) -> None:
            self.output, self.status, self.tokens, self.cost_usd, self.reason = text, "completed", 10, 0.0001, None

    calls: list[str] = []

    async def crew(spec: Any, inputs: dict[str, str], **kw: Any) -> Outcome:
        calls.append(spec.key)
        # An admin presses Stop while the first step runs.
        web.mode = "stop"
        c.runner.switches.forget()
        return Outcome(f"Notes on {inputs.get('topic', '')} long enough to pass.")

    monkeypatch.setattr(cf, "run_custom_crew", crew)
    from tests.test_custom_builder import CREW

    spec = flow(crew_step("first"), crew_step("second"))
    web.custom_crew_rows = [{"key": "explainer", "version": 3, "spec": CREW}]
    web.custom_flow_rows = [{"key": spec["key"], "version": 7, "spec": spec}]
    c = memory_container(settings(), llm=None, web=web)
    r = await c.runner.kickoff("custom_flow", {"flow": "pipeline", "inputs": {"topic": "kubelet"}}, triggered_by="manual")
    got = await c.runner.wait(r["run_id"], 30)
    assert calls == ["explainer"]  # the second step never started
    assert got["status"] == "cancelled" and got["error_type"] == "cancelled"
    assert "Stop" in got["error"] and "Emergency control" in got["error"]


async def test_a_stage_boundary_stops_only_a_recorded_run_under_stop() -> None:
    class Switches:
        def __init__(self, mode: str) -> None:
            self.m = mode

        async def mode(self) -> str:
            return self.m

    def probe(mode: str | None, run_id: str) -> Any:
        runner = SimpleNamespace(switches=Switches(mode)) if mode else SimpleNamespace(switches=None)
        return SimpleNamespace(deps=SimpleNamespace(runner=runner), state=SimpleNamespace(id=run_id))

    with pytest.raises(EmergencyStop) as e:
        await SeoFlow.stage_boundary(probe("stop", "run-1"), "research")  # type: ignore[arg-type]
    assert "before step research" in str(e.value)
    for mode, run_id in (("drain", "run-1"), ("approval_only", "run-1"), ("normal", "run-1"), ("stop", ""), (None, "run-1")):
        await SeoFlow.stage_boundary(probe(mode, run_id), "research")  # type: ignore[arg-type]


def test_emergency_stop_is_not_an_exception_a_step_could_swallow() -> None:
    assert issubclass(EmergencyStop, BaseException) and not issubclass(EmergencyStop, Exception)
