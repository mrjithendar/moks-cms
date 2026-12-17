"""Lab Jobs run only on worker-4 (D-440, which replaces D-406's linux-lab; KAN-192, KAN-193, KAN-203).

Every Lab pod gets worker-4's hostname and GUI labels and no Lab toleration; a Job without them is refused before it is created; when
the worker is absent, NotReady, cordoned, full, disabled or in maintenance the run waits in the queue and then does not
start: it never runs on another worker. A pod lost with its node ends the wait. Discovery and probes come from the
Kubernetes API and a Lab Job, never from a registration.
"""

from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from app.execution.lab import LabManager, build_lab_job
from app.execution.lab_placement import (
    LAB_NODE_SELECTOR,
    NODE_LABEL_SELECTOR,
    LabPlacementRefused,
    apply_placement,
    assert_placement,
    pinned,
    placement_problems,
    worker_state,
)
from app.execution.lab_targets import PROBE_COMMAND, PgLabTargets, TargetDispatch, capabilities, health

TAINT = {"key": "moks.io/dedicated", "value": "lab", "effect": "NoSchedule"}  # the old linux-lab taint: now it blocks Lab pods


def _node(name: str = "worker-4", *, ready: bool = True, cordoned: bool = False, labels: dict[str, str] | None = None, taints: list[dict[str, str]] | None = None) -> dict[str, Any]:
    return {
        "metadata": {"name": name, "labels": {**LAB_NODE_SELECTOR, "kubernetes.io/hostname": name, "kubernetes.io/os": "linux", "kubernetes.io/arch": "amd64"} if labels is None else labels},
        "spec": {"taints": [] if taints is None else taints, **({"unschedulable": True} if cordoned else {})},
        "status": {"conditions": [{"type": "Ready", "status": "True" if ready else "False"}], "nodeInfo": {"kubeletVersion": "v1.33.1+k3s1"}, "allocatable": {"cpu": "4", "memory": "8Gi"}},
    }


def _template(tmp_path: Path, spec: dict[str, Any] | None = None) -> str:
    p = tmp_path / "sandbox.yaml"
    p.write_text(json.dumps({"spec": {"template": {"spec": spec or {"containers": [{"name": "lab", "image": "moks-cms-lab:test"}]}}}}), encoding="utf-8")
    return str(p)


def _running(node: str = "worker-4", phase: str = "Running") -> dict[str, Any]:
    return {"spec": {"nodeName": node}, "status": {"phase": phase, "containerStatuses": [{"name": "lab", "state": {"running": {}}}], "conditions": []}}


class Kube:
    """The API as the Lab Manager sees it. `nodes` is what the Lab label selector returns (None: nodes cannot be read).
    A pod runs on `pod_node` and answers at once unless `answer` is None."""

    def __init__(self, nodes: list[dict[str, Any]] | None = None, *, pod_node: str = "worker-4", answer: dict[str, Any] | None = None, quota_full: int = 0) -> None:
        self.nodes = [_node()] if nodes is None else nodes
        self.pod_node = pod_node
        self.answer = {"exit_code": 0, "stdout": "Linux\nx86_64\n1000\n", "stderr": ""} if answer is None else answer
        self.silent = False
        self.phase = "Running"
        self.quota_full = quota_full
        self.jobs: list[dict[str, Any]] = []
        self.deleted: list[str] = []
        self.node_reads: list[str] = []
        self.mgr: LabManager | None = None
        self.created = asyncio.Event()

    async def list_nodes(self, selector: str) -> list[dict[str, Any]]:
        assert selector == NODE_LABEL_SELECTOR
        if self.nodes is None:
            raise RuntimeError("nodes is forbidden")
        return self.nodes

    async def get_node(self, name: str) -> dict[str, Any] | None:
        self.node_reads.append(name)
        return next((n for n in self.nodes or [] if n["metadata"]["name"] == name), None)

    async def create_job(self, namespace: str, job: dict[str, Any]) -> None:
        if self.quota_full:
            self.quota_full -= 1
            raise RuntimeError('jobs "x" is forbidden: exceeded quota: moks-lab-quota')
        self.jobs.append(job)
        self.created.set()

    async def delete_job(self, namespace: str, name: str) -> None:
        self.deleted.append(name)

    async def list_pods(self, namespace: str, selector: str) -> list[dict[str, Any]]:
        job = next(j for j in self.jobs if selector.endswith(j["metadata"]["name"]))
        job_id = job["metadata"]["name"].rsplit("-", 1)[-1]
        assert self.mgr is not None
        p = self.mgr._pending.get(job_id)
        if p is not None and not self.silent:
            self.mgr.submit_callback(job_id, p.token, dict(self.answer))
        return [_running(self.pod_node, self.phase)]


def _mgr(tmp_path: Path, kube: Kube, **kw: Any) -> LabManager:
    kw = {"timeout_s": 5, "start_timeout_s": 1, "queue_poll_s": 0.01, "watch_poll_s": 0.01, **kw}
    mgr = LabManager(kube, namespace="jithendar", sandbox_template_path=_template(tmp_path), k3s_ro_template_path=_template(tmp_path), callback_base_url="http://cb", **kw)  # type: ignore[arg-type]
    kube.mgr = mgr
    return mgr


def _switches(**kw: Any) -> Any:
    async def read() -> TargetDispatch:
        return TargetDispatch(**{"known": True, **kw})

    return read


# --- The placement policy ------------------------------------------------------------------------------------------


def test_the_policy_is_worker_4_by_name_and_capability_with_no_taint() -> None:
    assert LAB_NODE_SELECTOR == {"kubernetes.io/hostname": "worker-4", "moks.io/gui": "true"}
    assert NODE_LABEL_SELECTOR == "moks.io/gui=true"
    # The CMS shows and stores the same constants (src/lib/lab-targets/model.ts); keep them in step.
    model = (Path(__file__).resolve().parents[2] / "src" / "lib" / "lab-targets" / "model.ts").read_text(encoding="utf-8")
    for k, v in LAB_NODE_SELECTOR.items():
        assert f'"{k}": "{v}"' in model
    assert "moks.io/dedicated" not in model and "moks.io/workload" not in model


def test_a_template_is_pinned_whatever_it_says() -> None:
    spec: dict[str, Any] = {
        "nodeName": "worker-1",
        "nodeSelector": {"moks.io/gui": "false", "disktype": "ssd"},
        "tolerations": [{"operator": "Exists"}, {"key": "moks.io/dedicated", "operator": "Exists"}, {"key": "gpu", "operator": "Exists", "effect": "NoSchedule"}],
        "containers": [{"name": "lab"}],
    }
    apply_placement(spec)
    assert "nodeName" not in spec
    assert spec["nodeSelector"] == {**LAB_NODE_SELECTOR, "disktype": "ssd"}
    assert spec["tolerations"] == [{"key": "moks.io/dedicated", "operator": "Exists"}, {"key": "gpu", "operator": "Exists", "effect": "NoSchedule"}]
    assert placement_problems({"kind": "Pod", "spec": spec}) == []


@pytest.mark.parametrize(
    ("spec", "problem"),
    [
        ({}, "nodeSelector kubernetes.io/hostname=worker-4 is missing"),
        ({"nodeSelector": {"moks.io/gui": "true"}}, "nodeSelector kubernetes.io/hostname=worker-4 is missing"),  # the capability alone: any GUI node
        ({"nodeSelector": {**LAB_NODE_SELECTOR, "kubernetes.io/hostname": "worker-3"}}, "kubernetes.io/hostname is 'worker-3'"),
        ({"nodeSelector": LAB_NODE_SELECTOR, "nodeName": "worker-1"}, "nodeName is set"),
        ({"nodeSelector": LAB_NODE_SELECTOR, "tolerations": [{"operator": "Exists"}]}, "tolerates every taint"),
        ({"nodeSelector": {**LAB_NODE_SELECTOR, "moks.io/gui": "false"}}, "moks.io/gui is 'false'"),
        (
            {
                "nodeSelector": LAB_NODE_SELECTOR,
                "affinity": {"nodeAffinity": {"requiredDuringSchedulingIgnoredDuringExecution": {"nodeSelectorTerms": [{"matchExpressions": [{"key": "kubernetes.io/hostname", "operator": "In", "values": ["worker-4", "worker-1"]}]}]}}},
            },
            "widens or contradicts kubernetes.io/hostname",
        ),
    ],
)
def test_an_object_that_is_not_pinned_is_refused(spec: dict[str, Any], problem: str) -> None:
    job = {"kind": "Job", "spec": {"template": {"spec": {"containers": [{"name": "lab"}], **spec}}}}
    problems = placement_problems(job)
    assert any(problem in p for p in problems), problems
    with pytest.raises(LabPlacementRefused):
        assert_placement(job)


def test_every_kind_that_makes_pods_is_checked_and_others_are_not() -> None:
    bare = {"containers": [{"name": "c"}]}
    for obj in (
        {"kind": "Pod", "spec": dict(bare)},
        {"kind": "Deployment", "spec": {"template": {"spec": dict(bare)}}},
        {"kind": "StatefulSet", "spec": {"template": {"spec": dict(bare)}}},
        {"kind": "CronJob", "spec": {"jobTemplate": {"spec": {"template": {"spec": dict(bare)}}}}},
    ):
        assert placement_problems(obj), obj["kind"]
        assert placement_problems(pinned(obj)) == [], obj["kind"]
    assert placement_problems({"kind": "Service", "spec": {"ports": []}}) == []
    # An arch restriction (the qemu layer) narrows, it does not widen: allowed.
    arch = {"nodeAffinity": {"requiredDuringSchedulingIgnoredDuringExecution": {"nodeSelectorTerms": [{"matchExpressions": [{"key": "kubernetes.io/arch", "operator": "NotIn", "values": ["arm64"]}]}]}}}
    assert placement_problems({"kind": "Pod", "spec": {**pinned({"kind": "Pod", "spec": dict(bare)})["spec"], "affinity": arch}}) == []


@pytest.mark.parametrize("mode", ["sandbox", "k3s-ro", "research"])
def test_every_job_mode_is_pinned(mode: str) -> None:
    template = {"spec": {"template": {"spec": {"nodeSelector": {"kubernetes.io/arch": "amd64"}, "tolerations": [{"operator": "Exists"}], "containers": [{"name": "lab", "image": "lab:{build}"}]}}}}
    job = build_lab_job(template, job_name=f"seo-lab-{mode}-x", namespace="jithendar", mode=mode, command="true", capture="none", callback_url="http://cb", callback_token="t", deadline_s=60, ttl_s=60)  # type: ignore[arg-type]
    spec = job["spec"]["template"]["spec"]
    assert spec["nodeSelector"] == {"kubernetes.io/arch": "amd64", **LAB_NODE_SELECTOR}
    assert "tolerations" not in spec  # the wildcard is dropped; Lab pods tolerate no taint
    assert placement_problems({**job, "kind": "Job"}) == []
    assert template["spec"]["template"]["spec"]["tolerations"] == [{"operator": "Exists"}]  # the template is not changed


# --- The worker's state, from the API --------------------------------------------------------------------------------


def test_the_worker_state_from_the_nodes() -> None:
    assert worker_state([_node()]).available and health(worker_state([_node()])) == "ready"
    absent = worker_state([])
    assert not absent.available and "worker-4 is absent" in absent.reason and health(absent) == "absent"
    down = worker_state([_node(ready=False)])
    assert not down.available and "NotReady" in down.reason and health(down) == "not_ready"
    cordoned = worker_state([_node(cordoned=True)])
    assert not cordoned.available and "cordoned" in cordoned.reason and health(cordoned) == "cordoned"
    tainted = worker_state([_node(taints=[TAINT])])  # a taint Lab pods do not tolerate: runs queue, nothing works around it
    assert not tainted.available and "moks.io/dedicated=lab:NoSchedule" in tainted.reason
    transient = worker_state([_node(taints=[{"key": "node.kubernetes.io/unreachable", "effect": "NoExecute"}])])
    assert transient.available  # the API server's own taints are not the worker's configuration
    # Identity: another node with the GUI label is reported and never used; the hostname label alone proves nothing.
    impostor = worker_state([_node("worker-3")])
    assert not impostor.available and "worker-3 is not the Lab worker worker-4" in impostor.reason and health(impostor) == "misconfigured"
    spoofed = worker_state([_node("worker-3", labels={**LAB_NODE_SELECTOR, "kubernetes.io/os": "linux"})])  # its hostname label says worker-4
    assert not spoofed.available and health(spoofed) == "misconfigured"
    both = worker_state([_node("worker-3"), _node()])
    assert both.available and [n.schedulable for n in both.nodes] == [False, True]
    unknown = worker_state(None)
    assert unknown.available and not unknown.known and health(unknown) == "unknown"  # the selector still holds
    public = worker_state([_node()]).public()
    assert public["nodes"][0]["name"] == "worker-4" and public["nodes"][0]["identity_ok"] and "addresses" not in json.dumps(public)


def test_capabilities_are_proved_and_windows_is_unsupported() -> None:
    w = worker_state([_node()])
    caps = {c["id"]: c for c in capabilities(w, {"exit_code": 0, "stdout": "Linux\nx86_64\n1000\n", "node": "worker-4"})}
    assert caps["k8s.node"]["ok"] and caps["k8s.placement"]["ok"] and caps["linux.cli"]["ok"] and caps["gui"]["ok"]
    assert caps["windows"] == {"id": "windows", "ok": False, "detail": "unsupported: Windows is a future external target (D-405)"}
    elsewhere = {c["id"]: c for c in capabilities(w, {"exit_code": 0, "stdout": "Linux\n", "node": "worker-1"})}
    assert not elsewhere["k8s.placement"]["ok"]
    unprobed = {c["id"]: c["ok"] for c in capabilities(worker_state([]), None)}
    assert unprobed == {"k8s.node": False, "k8s.placement": False, "linux.cli": False, "gui": False, "windows": False}


# --- Queue, no fallback ----------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("nodes", "reason"),
    [([], "worker_unavailable"), ([_node(ready=False)], "worker_unavailable"), ([_node(cordoned=True)], "worker_unavailable")],
)
async def test_a_run_queues_while_the_worker_is_unavailable_and_never_runs_elsewhere(tmp_path: Path, nodes: list[dict[str, Any]], reason: str) -> None:
    kube = Kube(nodes)
    res = await _mgr(tmp_path, kube, queue_wait_s=0, failover=("node", "arch", "digest")).run(mode="sandbox", command="echo ok")
    assert res["not_started"] and res["queued"] == reason and "Lab Jobs run only on worker-4" in res["stderr"]
    assert kube.jobs == [] and "failover_tried" not in res


async def test_a_queued_run_starts_when_the_worker_comes_back(tmp_path: Path) -> None:
    kube = Kube([_node(ready=False)])
    mgr = _mgr(tmp_path, kube, queue_wait_s=5)

    async def recover() -> None:
        await asyncio.sleep(0.1)
        kube.nodes = [_node()]

    task = asyncio.create_task(recover())
    res = await mgr.run(mode="sandbox", command="echo ok")
    await task
    assert res["exit_code"] == 0 and len(kube.jobs) == 1
    assert kube.jobs[0]["spec"]["template"]["spec"]["nodeSelector"] == LAB_NODE_SELECTOR


@pytest.mark.parametrize(
    ("switches", "paused", "reason"),
    [({"enabled": False}, False, "target_disabled"), ({"maintenance": True}, False, "maintenance"), ({}, True, "paused")],
)
async def test_the_cms_switches_and_the_rollback_switch_hold_dispatch(tmp_path: Path, switches: dict[str, Any], paused: bool, reason: str) -> None:
    kube = Kube()
    mgr = _mgr(tmp_path, kube, queue_wait_s=0, target_dispatch=_switches(**switches), dispatch_paused=paused)
    res = await mgr.run(mode="sandbox", command="echo ok")
    assert res["queued"] == reason and kube.jobs == []


async def test_the_targets_concurrency_is_a_queue(tmp_path: Path) -> None:
    kube = Kube()
    kube.silent = True  # the first run holds the one slot until it is answered
    mgr = _mgr(tmp_path, kube, queue_wait_s=5, target_dispatch=_switches(concurrency=1))
    first = asyncio.create_task(mgr.run(mode="sandbox", command="echo one"))
    await kube.created.wait()
    second = asyncio.create_task(mgr.run(mode="sandbox", command="echo two"))
    await asyncio.sleep(0.15)
    assert len(kube.jobs) == 1 and mgr.queue()["waiting"] == 1 and mgr.queue()["active"] == 1
    kube.silent = False
    a, b = await asyncio.gather(first, second)
    assert a["exit_code"] == b["exit_code"] == 0 and len(kube.jobs) == 2 and mgr.queue() == {"active": 0, "waiting": 0, "wait_s": 5, "paused": False}


async def test_the_targets_timeout_caps_the_run(tmp_path: Path) -> None:
    kube = Kube()
    mgr = _mgr(tmp_path, kube, timeout_s=600, target_dispatch=_switches(timeout_s=60))
    await mgr.run(mode="sandbox", command="echo ok")
    env = {e["name"]: e.get("value") for e in kube.jobs[0]["spec"]["template"]["spec"]["containers"][0]["env"]}
    assert int(env["LAB_TIMEOUT_SECONDS"]) <= 60 and kube.jobs[0]["spec"]["activeDeadlineSeconds"] <= 60


async def test_a_full_quota_queues_then_does_not_start(tmp_path: Path) -> None:
    kube = Kube(quota_full=1000)
    res = await _mgr(tmp_path, kube, queue_wait_s=0).run(mode="sandbox", command="echo ok")
    assert res["queued"] == "quota" and res["not_started"] and kube.jobs == []
    kube = Kube(quota_full=2)
    res = await _mgr(tmp_path, kube, queue_wait_s=5).run(mode="sandbox", command="echo ok")
    assert res["exit_code"] == 0 and len(kube.jobs) == 1


async def test_a_job_that_is_not_pinned_is_never_created(tmp_path: Path) -> None:
    kube = Kube()
    mgr = _mgr(tmp_path, kube)
    with pytest.raises(LabPlacementRefused, match="nodeSelector"):
        await mgr._create_job({"metadata": {"name": "seo-lab-x"}, "spec": {"template": {"spec": {"nodeSelector": {"moks.io/gui": "true"}, "containers": [{"name": "lab"}]}}}})
    assert kube.jobs == []


async def test_a_pod_on_a_node_that_is_not_the_lab_worker_is_stopped(tmp_path: Path) -> None:
    kube = Kube([_node(), _node("worker-1", labels={"kubernetes.io/os": "linux"}, taints=[])], pod_node="worker-1")
    kube.silent = True
    res = await _mgr(tmp_path, kube).run(mode="sandbox", command="echo ok")
    assert res["not_started"] and res["placement_refused"] and "not the Lab worker worker-4" in res["stderr"]
    assert kube.node_reads == ["worker-1"] and kube.deleted == [kube.jobs[0]["metadata"]["name"]]


async def test_a_pod_lost_with_its_node_ends_the_wait_without_a_rerun(tmp_path: Path) -> None:
    kube = Kube()
    kube.silent = True
    mgr = _mgr(tmp_path, kube, timeout_s=30, lost_grace_s=0, failover=("digest",))

    async def node_restarts() -> None:
        await kube.created.wait()
        await asyncio.sleep(0.05)
        kube.nodes = [_node(ready=False)]

    task = asyncio.create_task(node_restarts())
    res = await mgr.run(mode="sandbox", command="echo ok")
    await task
    assert res["interrupted"] == "its node worker-4 went NotReady" and res["exit_code"] == 124
    assert len(kube.jobs) == 1 and kube.deleted == [kube.jobs[0]["metadata"]["name"]]  # cleaned up, never run again
    assert mgr._pending == {}


async def test_a_failed_pod_without_an_answer_is_interrupted(tmp_path: Path) -> None:
    kube = Kube()
    kube.silent = True
    mgr = _mgr(tmp_path, kube, timeout_s=30, lost_grace_s=0)

    async def fail() -> None:
        await kube.created.wait()
        await asyncio.sleep(0.05)
        kube.phase = "Failed"

    task = asyncio.create_task(fail())
    res = await mgr.run(mode="sandbox", command="echo ok")
    await task
    assert res["interrupted"].startswith("the Lab pod is Failed")


async def test_a_duplicate_callback_does_not_change_the_result(tmp_path: Path) -> None:
    kube = Kube()
    mgr = _mgr(tmp_path, kube)
    seen: list[tuple[str, str]] = []
    real = kube.list_pods

    async def twice(namespace: str, selector: str) -> list[dict[str, Any]]:
        out = await real(namespace, selector)
        job_id = selector.rsplit("-", 1)[-1]
        p = mgr._pending.get(job_id)
        if p is not None:
            seen.append((job_id, p.token))
            assert mgr.submit_callback(job_id, p.token, {"exit_code": 9, "stdout": "second", "stderr": ""})
        return out

    kube.list_pods = twice  # type: ignore[method-assign]
    res = await mgr.run(mode="sandbox", command="echo ok")
    assert res["exit_code"] == 0 and res["stdout"].startswith("Linux")
    job_id, token = seen[0]
    assert mgr.submit_callback(job_id, token, {"exit_code": 9}) is False  # the run is closed: nobody takes it


async def test_unpinned_jobs_of_a_live_older_replica_are_deleted(tmp_path: Path) -> None:
    now = datetime.now(UTC)
    old = (now - timedelta(minutes=1)).isoformat().replace("+00:00", "Z")
    bare = {"containers": [{"name": "lab"}]}

    def job(name: str, spec: dict[str, Any]) -> dict[str, Any]:
        return {"metadata": {"name": name, "creationTimestamp": old, "labels": {"seo-agent/lab-starter": "seo-agent-old"}}, "spec": {"template": {"spec": spec}}}

    class Old(Kube):
        async def list_jobs(self, namespace: str, selector: str) -> list[dict[str, Any]]:
            return [job("seo-lab-unpinned", dict(bare)), job("seo-lab-pinned", pinned({"kind": "Pod", "spec": dict(bare)})["spec"])]

        async def get_pod(self, namespace: str, name: str) -> dict[str, Any] | None:
            return {"status": {"phase": "Running"}}  # the older replica still runs (a rolling update)

    kube = Old()
    mgr = _mgr(tmp_path, kube, starter="seo-agent-new")
    assert await mgr.delete_leftovers() == ["seo-lab-unpinned"]


# --- Discovery and the probe (no registration) -----------------------------------------------------------------------


async def test_the_probe_runs_a_lab_job_on_the_worker_even_when_the_target_is_disabled(tmp_path: Path) -> None:
    kube = Kube()
    mgr = _mgr(tmp_path, kube, target_dispatch=_switches(enabled=False))
    out = await mgr.probe()
    assert out["target"] == "linux-lab" and out["health"] == "ready"
    caps = {c["id"]: c["ok"] for c in out["capabilities"]}
    assert caps == {"k8s.node": True, "k8s.placement": True, "linux.cli": True, "gui": True, "windows": False}
    assert out["probe"]["node"] == "worker-4" and "stdout" not in out["probe"]
    assert out["dispatch"]["enabled"] is False
    env = {e["name"]: e.get("value") for e in kube.jobs[0]["spec"]["template"]["spec"]["containers"][0]["env"]}
    assert env["LAB_COMMAND"] == PROBE_COMMAND
    assert placement_problems({**kube.jobs[0], "kind": "Job"}) == []
    # A normal run stays held while the target is disabled.
    assert (await mgr.run(mode="sandbox", command="echo ok"))["queued"] == "target_disabled"


async def test_the_probe_does_not_wait_for_an_absent_worker(tmp_path: Path) -> None:
    kube = Kube([])
    out = await _mgr(tmp_path, kube, queue_wait_s=600).probe()
    assert out["health"] == "absent" and out["probe"]["queued"] == "worker_unavailable" and kube.jobs == []


async def test_the_cms_row_is_read_with_its_switches_only() -> None:
    class Cur:
        def __init__(self, row: Any) -> None:
            self.row = row

        async def fetchone(self) -> Any:
            return self.row

    class Conn:
        def __init__(self, row: Any, fail: bool) -> None:
            self.row, self.fail, self.sql = row, fail, ""

        async def execute(self, sql: str, params: Any) -> Cur:
            if self.fail:
                raise RuntimeError('relation "lab_target" does not exist')
            self.sql = sql
            return Cur(self.row)

    class Pool:
        def __init__(self, row: Any, fail: bool = False) -> None:
            self.conn = Conn(row, fail)

        def connection(self) -> Any:
            conn = self.conn

            class Ctx:
                async def __aenter__(self) -> Conn:
                    return conn

                async def __aexit__(self, *a: Any) -> None:
                    return None

            return Ctx()

    pool = Pool((True, True, 3, 900))
    d = await PgLabTargets(pool).dispatch()
    assert (d.enabled, d.maintenance, d.concurrency, d.timeout_s, d.known) == (True, True, 3, 900, True)
    assert "credential_ref" not in pool.conn.sql and "selector" not in pool.conn.sql
    assert (await PgLabTargets(Pool(None)).dispatch()) == TargetDispatch(enabled=False, known=True)  # the row was deleted
    assert (await PgLabTargets(Pool(None, fail=True)).dispatch()) == TargetDispatch()  # 0119 not applied: placement still holds


def test_the_queue_settings() -> None:
    from app.config import load_settings

    s = load_settings({})
    assert (s.lab_queue_wait_s, s.lab_dispatch_paused) == (0, False)
    s = load_settings({"SEO_LAB_QUEUE_WAIT_SECONDS": "99999", "SEO_LAB_DISPATCH_PAUSED": "true"})
    assert (s.lab_queue_wait_s, s.lab_dispatch_paused) == (3600, True)


def test_the_discovery_and_probe_endpoints() -> None:
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from app.llm import FakeLlm, MemorySpendStore, UsageLedger
    from app.main import create_app, memory_container
    from tests.conftest import FakeWebApp, settings

    c = memory_container(settings(), llm=FakeLlm(UsageLedger(MemorySpendStore())), web=FakeWebApp())
    auth = {"Authorization": f"Bearer {'t' * 40}"}
    with TestClient(create_app(c)) as client:
        assert client.get("/internal/lab/targets").status_code == 401
        body = client.get("/internal/lab/targets", headers=auth).json()
        assert body["configured"] is False and body["policy"] == {"node": "worker-4", "node_selector": LAB_NODE_SELECTOR, "toleration": None, "fallback": False}
        assert client.post("/internal/lab/targets/linux-lab/probe", headers=auth).status_code == 503
    kube = Kube([_node(ready=False)])
    c.lab = LabManager(kube, namespace="jithendar", sandbox_template_path="", k3s_ro_template_path="", callback_base_url="http://cb")  # type: ignore[arg-type]
    with TestClient(create_app(c)) as client:
        body = client.get("/internal/lab/targets", headers=auth).json()
        assert body["configured"] is True and body["health"] == "not_ready" and body["worker"]["available"] is False
        assert body["queue"] == {"active": 0, "waiting": 0, "wait_s": c.lab.queue_wait_s, "paused": False}
        r = client.post("/internal/lab/targets/windows-1/probe", headers=auth)
        assert r.status_code == 422 and "unsupported" in r.text
        assert client.post("/internal/lab/targets/linux-lab/probe").status_code == 401
        probe = client.post("/internal/lab/targets/linux-lab/probe", headers=auth).json()
        assert probe["health"] == "not_ready" and probe["probe"] is None  # no sandbox template here: discovery only
