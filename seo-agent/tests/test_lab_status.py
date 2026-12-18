"""KAN-197 (D-409): the Lab's live status for the admin page and its alerts. Read-only, and nothing secret or
host-identifying (addresses, environment values, desktop access) leaves it."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any

import pytest

from app import metrics
from app.execution.kube import KubeError
from app.execution.lab_status import bind_metrics, job_view, lab_status, node_view

NOW = datetime(2026, 12, 16, 12, 0, tzinfo=UTC)

NODE = {
    "metadata": {"name": "worker-4", "labels": {"kubernetes.io/hostname": "worker-4", "moks.io/gui": "true", "kubernetes.io/os": "linux"}, "annotations": {"rdp-password": "hunter2"}},
    "spec": {},
    "status": {
        "conditions": [{"type": "Ready", "status": "True", "lastTransitionTime": "2026-12-16T10:00:00Z"}, {"type": "MemoryPressure", "status": "False"}],
        "addresses": [{"type": "InternalIP", "address": "10.1.2.3"}, {"type": "ExternalIP", "address": "203.0.113.9"}],
        "allocatable": {"cpu": "2500m", "memory": "3584Mi"},
        "nodeInfo": {"kubeletVersion": "v1.31.4+k3s1", "machineID": "abc", "systemUUID": "def"},
    },
}


class Kube:
    def __init__(self, nodes: list[dict[str, Any]] | Exception, jobs: list[dict[str, Any]] | None = None, pods: list[dict[str, Any]] | None = None) -> None:
        self.nodes, self.jobs, self.pods = nodes, jobs or [], pods or []

    async def list_nodes(self, selector: str) -> list[dict[str, Any]]:
        assert selector == "moks.io/gui=true"
        if isinstance(self.nodes, Exception):
            raise self.nodes
        return self.nodes

    async def list_jobs(self, namespace: str, selector: str) -> list[dict[str, Any]]:
        return self.jobs

    async def list_pods(self, namespace: str, selector: str) -> list[dict[str, Any]]:
        return self.pods


class Manager:
    def __init__(self, pending: int = 0) -> None:
        self._pending = {str(i): object() for i in range(pending)}

    def demand(self) -> dict[str, int]:
        return {"tool_cache": 0, "emulator_pool": 1}


def test_node_view_keeps_state_and_drops_addresses_and_annotations() -> None:
    v = node_view(NODE)
    assert v == {
        "name": "worker-4", "ready": True, "ready_since": "2026-12-16T10:00:00Z", "schedulable": True, "lab_node": True, "blocking_taints": [],
        "gui": True, "pressure": [], "kubelet": "v1.31.4+k3s1", "allocatable": {"cpu": "2500m", "memory": "3584Mi"},
    }
    text = json.dumps(v)
    for secret in ("10.1.2.3", "203.0.113.9", "hunter2", "machineID", "abc", "def"):
        assert secret not in text


async def test_a_ready_worker_4_is_ready_and_sets_the_gauge() -> None:
    out = await lab_status(Kube([NODE]), Manager(2), "moks-lab", now=NOW, env={})
    assert out["target"]["state"] == "ready" and out["target"]["name"] == "worker-4"
    assert out["queue"]["in_flight"] == 2 and out["queue"]["demand"] == {"tool_cache": 0, "emulator_pool": 1}
    assert metrics.LAB_TARGET_READY._value.get() == 1


async def test_not_ready_cordoned_tainted_or_another_node_is_unavailable_and_none_is_not_joined() -> None:
    cordoned = {**NODE, "spec": {**NODE["spec"], "unschedulable": True}}
    notready = {**NODE, "status": {**NODE["status"], "conditions": [{"type": "Ready", "status": "False"}]}}
    tainted = {**NODE, "spec": {"taints": [{"key": "moks.io/dedicated", "value": "lab", "effect": "NoSchedule"}]}}
    other = {**NODE, "metadata": {**NODE["metadata"], "name": "worker-3"}}  # a GUI label on another node is not worker-4
    for n in (cordoned, notready, tainted, other):
        assert (await lab_status(Kube([n]), Manager(), "moks-lab", now=NOW, env={}))["target"]["state"] == "unavailable"
        assert metrics.LAB_TARGET_READY._value.get() == 0
    assert (await lab_status(Kube([]), Manager(), "moks-lab", now=NOW, env={}))["target"]["state"] == "not_joined"


async def test_a_forbidden_node_read_is_unknown_not_a_guess() -> None:
    out = await lab_status(Kube(KubeError(403, "forbidden")), Manager(), "moks-lab", now=NOW, env={})
    assert out["target"]["state"] == "unknown" and "403" in out["target"]["error"]
    assert metrics.LAB_TARGET_READY._value.get() == -1


async def test_no_lab_manager_and_no_kubernetes_is_off_not_an_error() -> None:
    # The Lab pods are retired (D-444): the agent has no Lab Job templates, so no Lab Manager and no Kubernetes client.
    out = await lab_status(None, None, "jithendar", now=NOW, env={})
    assert out["configured"] is False
    assert out["target"]["state"] == "off" and out["target"]["error"] is None and out["target"]["nodes"] == []
    assert out["queue"] == {"in_flight": 0, "jobs": [], "waiting": 0, "error": None, "demand": {}}
    assert metrics.LAB_TARGET_READY._value.get() == -1


def test_a_waiting_job_says_why_in_words_and_carries_no_spec() -> None:
    job = {"metadata": {"name": "seo-lab-a", "creationTimestamp": "2026-12-16T11:59:00Z", "labels": {"seo-agent/lab-job": "seo-lab-a"}}, "spec": {"template": {"spec": {"containers": [{"env": [{"name": "LAB_CALLBACK_TOKEN", "value": "secret"}]}]}}}, "status": {}}
    pod = {"metadata": {"labels": {"seo-agent/lab-job": "seo-lab-a"}}, "status": {"phase": "Pending", "podIP": "10.0.0.9", "conditions": [{"type": "PodScheduled", "status": "False", "reason": "Unschedulable"}]}}
    v = job_view(job, [pod])
    assert v["state"] == "waiting" and "does not move to another worker" in v["waiting_reason"]
    assert "secret" not in json.dumps(v) and "10.0.0.9" not in json.dumps(v)


async def test_waiting_jobs_are_counted() -> None:
    job = {"metadata": {"name": "seo-lab-a", "labels": {"seo-agent/lab-job": "seo-lab-a"}}, "status": {}}
    run = {"metadata": {"name": "seo-lab-b", "labels": {"seo-agent/lab-job": "seo-lab-b"}}, "status": {"active": 1}}
    out = await lab_status(Kube([NODE], [job, run]), Manager(), "moks-lab", now=NOW, env={})
    assert out["queue"]["waiting"] == 1 and [j["state"] for j in out["queue"]["jobs"]] == ["waiting", "running"]


def test_runs_in_flight_gauge_reads_the_manager() -> None:
    m = Manager(3)
    bind_metrics(m)
    assert metrics.REGISTRY.get_sample_value("seo_lab_runs_in_flight") == 3
    m._pending.clear()
    assert metrics.REGISTRY.get_sample_value("seo_lab_runs_in_flight") == 0


def test_the_status_endpoint_needs_the_agent_token_and_says_unknown_without_a_cluster() -> None:
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from app.execution.lab import lab_run_token
    from app.llm import FakeLlm, MemorySpendStore, UsageLedger
    from app.main import create_app, memory_container
    from tests.conftest import FakeWebApp, settings

    c = memory_container(settings(), llm=FakeLlm(UsageLedger(MemorySpendStore())), web=FakeWebApp())
    with TestClient(create_app(c)) as client:
        ok = client.get("/internal/lab/status", headers={"Authorization": "Bearer " + "t" * 40})
        none = client.get("/internal/lab/status")
        pod = client.get("/internal/lab/status", headers={"Authorization": f"Bearer {lab_run_token('c' * 40)}"})
    assert none.status_code == 401 and pod.status_code == 401
    body = ok.json()
    assert ok.status_code == 200 and body["target"]["name"] == "worker-4" and body["target"]["state"] in ("unknown", "not_joined")
    assert "password" not in ok.text.lower() and "token" not in ok.text.lower()
