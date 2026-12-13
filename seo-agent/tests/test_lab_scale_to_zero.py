"""Scale to zero (D-237, KAN-105): the agent reports lab demand for KEDA, and a lab run that needs the tool cache
waits for it to answer before its Job is created."""

from __future__ import annotations

import json
from typing import Any

from app.config import load_settings
from app.execution.lab import LabManager


def _template(tmp_path) -> str:
    p = tmp_path / "sandbox.yaml"
    p.write_text(json.dumps({"spec": {"template": {"spec": {"containers": [{"name": "lab", "image": "moks-cms-lab:test"}]}}}}), encoding="utf-8")
    return str(p)


class _Kube:
    def __init__(self, mgr_ref: list[LabManager], events: list[str]):
        self.mgr_ref, self.events = mgr_ref, events

    async def create_job(self, namespace: str, job: dict[str, Any]) -> None:
        mgr = self.mgr_ref[0]
        self.events.append(f"job demand={mgr.demand()['tool_cache']}")
        job_id = job["metadata"]["name"].rsplit("-", 1)[-1]
        mgr.submit_callback(job_id, mgr._pending[job_id].token, {"exit_code": 0, "stdout": "ok", "stderr": ""})

    async def delete_job(self, namespace: str, name: str) -> None:
        return None

    async def list_pods(self, namespace: str, selector: str) -> list[dict[str, Any]]:
        return []


def _mgr(tmp_path, events: list[str], *, wake_s: int, up_after: int, cache: str = "http://lab-tool-cache:8080") -> LabManager:
    calls = {"n": 0}

    async def http_get(url: str) -> int:
        calls["n"] += 1
        events.append(f"get {url}")
        if calls["n"] < up_after:
            raise ConnectionError("connection refused")  # scaled to zero, starting
        return 200

    ref: list[LabManager] = []
    mgr = LabManager(
        _Kube(ref, events), namespace="jithendar", sandbox_template_path=_template(tmp_path), k3s_ro_template_path="",  # type: ignore[arg-type]
        callback_base_url="http://cb", timeout_s=5, tool_cache_url=cache, tool_cache_wake_s=wake_s, http_get=http_get, wake_poll_s=0,
    )
    ref.append(mgr)
    return mgr


async def test_a_run_wakes_the_cache_before_its_job_and_holds_demand_until_it_ends(tmp_path) -> None:
    events: list[str] = []
    mgr = _mgr(tmp_path, events, wake_s=30, up_after=3)
    assert mgr.demand() == {"tool_cache": 0, "emulator_pool": 0}
    res = await mgr.run(mode="sandbox", command="kustomize version")
    assert events == ["get http://lab-tool-cache:8080/healthz"] * 3 + ["job demand=1"]  # woken first, then the Job
    assert res["exit_code"] == 0 and res["tool_cache_wake"]["ready"] is True
    assert mgr.demand()["tool_cache"] == 0  # released when the run ends: KEDA's idle time starts


async def test_a_cache_that_does_not_wake_in_time_does_not_block_the_run(tmp_path) -> None:
    events: list[str] = []
    mgr = _mgr(tmp_path, events, wake_s=1, up_after=10**9)
    res = await mgr.run(mode="sandbox", command="kustomize version")
    assert res["exit_code"] == 0 and res["tool_cache_wake"] == {"service": "tool_cache", "ready": False, "waited_s": 1}
    assert events[-1] == "job demand=1"


async def test_with_no_wake_time_the_cache_is_always_on_and_never_polled(tmp_path) -> None:
    events: list[str] = []
    mgr = _mgr(tmp_path, events, wake_s=0, up_after=1)
    res = await mgr.run(mode="sandbox", command="kustomize version")
    assert events == ["job demand=1"] and "tool_cache_wake" not in res
    events.clear()
    mgr_off = _mgr(tmp_path, events, wake_s=30, up_after=1, cache="")  # no cache at all: no demand, no wake
    await mgr_off.run(mode="sandbox", command="echo ok")
    assert events == ["job demand=0"]


def test_the_wake_time_setting_is_empty_by_default() -> None:
    assert load_settings({}).lab_tool_cache_wake_s == 0
    assert load_settings({"SEO_LAB_TOOL_CACHE_WAKE_SECONDS": "90"}).lab_tool_cache_wake_s == 90


def test_the_demand_endpoint_answers_without_a_token() -> None:
    from app import main

    routes = [r for r in main.create_app().routes if getattr(r, "path", "") == "/internal/lab/demand"]
    assert routes, "GET /internal/lab/demand is registered"
    assert not getattr(routes[0], "dependencies", [])  # KEDA calls it without the agent token
