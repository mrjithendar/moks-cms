"""The large lab run size (D-288, KAN-130): how a block or run asks for it, the pod's limits, the run slot it takes,
the flow's wait and the settings."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from app.config import load_settings
from app.execution.lab import LARGE_CPU, LARGE_MEMORY, LabManager, build_lab_job, extract_verifiable_blocks, run_size, strip_verify_fence_attrs
from tests.test_lab_emulators import JOB, TEMPLATE, _Kube, _template
from tests.test_lab_pool_wait import _Client

LIMITED = {"spec": {"template": {"spec": {"containers": [{"name": "lab", "image": "lab:{build}", "resources": {"requests": {"cpu": "100m", "memory": "128Mi"}, "limits": {"cpu": "1", "memory": "512Mi"}}}]}}}}


def test_the_owner_values_are_the_defaults() -> None:
    assert (LARGE_CPU, LARGE_MEMORY) == ("2", "2Gi")
    s = load_settings({})
    assert (s.lab_large_cpu, s.lab_large_memory) == ("2", "2Gi")
    s = load_settings({"SEO_LAB_LARGE_CPU": "3", "SEO_LAB_LARGE_MEMORY": "3Gi"})
    assert (s.lab_large_cpu, s.lab_large_memory) == ("3", "3Gi")


@pytest.mark.parametrize(
    ("command", "asked", "size"),
    [
        ("mvn package", "", "default"),
        ("mvn package", "large", "large"),
        ("mvn package  # lab:size=large", "", "large"),
        ("mvn package  # lab:size=default", "", "default"),
        ("mvn package", "nonsense", "default"),
    ],
)
def test_a_run_asks_for_the_large_size(command: str, asked: str, size: str) -> None:
    assert run_size(command, asked) == size


def test_the_fence_attribute_asks_for_it_and_is_removed() -> None:
    body = '```bash verify="sandbox" size="large"\nmvn -q package\n```\n\n```bash verify="k3s-ro" size="large"\nkubectl get pods\n```'
    sandbox, k3s = extract_verifiable_blocks(body)
    assert sandbox.size == "large" and k3s.size == "default"  # only sandbox runs have a size
    assert strip_verify_fence_attrs(body).startswith("```bash\nmvn -q package\n```")


def test_large_replaces_only_the_lab_containers_limits() -> None:
    job = build_lab_job(LIMITED, mode="sandbox", command="x", limits={"cpu": "2", "memory": "2Gi"}, **JOB)
    res = job["spec"]["template"]["spec"]["containers"][0]["resources"]
    assert res == {"requests": {"cpu": "100m", "memory": "128Mi"}, "limits": {"cpu": "2", "memory": "2Gi"}}
    default = build_lab_job(LIMITED, mode="sandbox", command="x", **JOB)
    assert default["spec"]["template"]["spec"]["containers"][0]["resources"]["limits"] == {"cpu": "1", "memory": "512Mi"}


async def test_a_large_run_gets_the_limits_and_takes_a_run_slot(tmp_path: Path) -> None:
    kube = _Kube()
    mgr = LabManager(kube, namespace="jithendar", sandbox_template_path=_template(tmp_path), k3s_ro_template_path="", callback_base_url="http://cb", timeout_s=1, start_timeout_s=1, emulator_max_runs=1)  # type: ignore[arg-type]
    kube.mgr = mgr
    res = await mgr.run(mode="sandbox", command="echo hi", size="large")
    assert res["exit_code"] == 0 and res["size"] == "large"
    assert kube.jobs[-1]["spec"]["template"]["spec"]["containers"][0]["resources"]["limits"] == {"cpu": "2", "memory": "2Gi"}
    await mgr._emulator_slots.acquire()  # type: ignore[union-attr]  # another run holds the only slot
    res = await mgr.run(mode="sandbox", command="echo hi  # lab:size=large")
    assert res["not_started"] is True and "the large size" in res["stderr"]
    res = await mgr.run(mode="sandbox", command="echo hi")  # a default run never waits for a slot
    assert res["exit_code"] == 0 and "size" not in res and "resources" not in kube.jobs[-1]["spec"]["template"]["spec"]["containers"][0]


async def test_the_flow_sends_the_size_and_waits_for_its_slot(monkeypatch: pytest.MonkeyPatch) -> None:
    import httpx

    from app.flows.lab_verify import LabVerification, lab_tag_note

    sent: list[dict[str, Any]] = []

    class Client(_Client):
        async def post(self, *a: Any, **kw: Any) -> Any:
            sent.append(kw["json"])
            return await super().post(*a, **kw)

    monkeypatch.setattr(httpx, "AsyncClient", Client)
    _Client.timeouts = []
    st = SimpleNamespace(
        callback_token="", agent_token="t", lab_manager_url="http://agent", lab_start_timeout_s=180, lab_job_timeout_s=45,
        lab_failover=(), lab_pool_emulators=(), lab_pool_wake_s=0, lab_emulator_max_runs=4, lab_emulators=(),
    )
    flow = LabVerification()
    flow.deps = SimpleNamespace(settings=st)
    flow.state = SimpleNamespace(id="run-1")
    await flow._call_lab_manager(SimpleNamespace(mode="sandbox", command="mvn package", capture="none", emulators=(), size="large"))
    await flow._call_lab_manager(SimpleNamespace(mode="sandbox", command="echo hi", capture="none", emulators=()))
    assert [s["size"] for s in sent] == ["large", "default"]
    assert _Client.timeouts == [180 + 180 + 180 + 45 + 20, 180 + 180 + 45 + 20]
    monkeypatch.setenv("SEO_LAB_LARGE_MEMORY", "2Gi")
    assert 'size="large"' in lab_tag_note() and "lab:size=large" in lab_tag_note() and "2Gi memory" in lab_tag_note()


def test_the_template_has_no_limits_to_replace() -> None:
    job = build_lab_job(TEMPLATE, mode="sandbox", command="x", limits={"cpu": "2", "memory": "2Gi"}, **JOB)
    assert job["spec"]["template"]["spec"]["containers"][0]["resources"] == {"limits": {"cpu": "2", "memory": "2Gi"}}
