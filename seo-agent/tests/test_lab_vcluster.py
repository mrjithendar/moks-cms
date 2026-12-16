"""A throwaway vCluster per lab run (D-302, D-325, KAN-130): how a run asks, the slot namespace it takes, the objects
made there and their owner, the kubeconfig the pod gets, the wait, the delete after the run and of leftovers, the runner and the flow."""

from __future__ import annotations

import asyncio
import base64
import os
import stat
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
import yaml

from app.config import load_settings
from app.execution.lab import LabManager, extract_verifiable_blocks, strip_verify_fence_attrs
from app.execution.lab_limits import CLUSTER, needs_outside
from app.execution.lab_vcluster import TEMPLATE_NAME, VCLUSTER_LABEL, load_template, run_cluster, why_not_ready
from tests.test_lab_emulators import _template
from tests.test_lab_pool_wait import _Client

# The shape of jithendar.com's rendered chart (kubernetes/seo-agent-40-seo-agent.yaml, vcluster.yaml), cut down.
TEMPLATE_DOCS = [
    {"apiVersion": "v1", "kind": "Secret", "metadata": {"name": f"vc-config-{TEMPLATE_NAME}", "namespace": "moks-lab"},
     "stringData": {"config.yaml": f"exportKubeConfig:\n  server: https://{TEMPLATE_NAME}.moks-lab:443\n"}},
    {"apiVersion": "v1", "kind": "Service", "metadata": {"name": TEMPLATE_NAME, "namespace": "moks-lab", "labels": {"app": "vcluster", "release": TEMPLATE_NAME}},
     "spec": {"selector": {"app": "vcluster", "release": TEMPLATE_NAME}, "ports": [{"name": "https", "port": 443, "targetPort": 8443}]}},
    {"apiVersion": "apps/v1", "kind": "Deployment", "metadata": {"name": TEMPLATE_NAME, "namespace": "moks-lab"},
     "spec": {"selector": {"matchLabels": {"app": "vcluster", "release": TEMPLATE_NAME}}, "template": {
         "metadata": {"labels": {"app": "vcluster", "release": TEMPLATE_NAME}},
         "spec": {"serviceAccountName": "lab-vcluster", "containers": [{"name": "syncer", "env": [{"name": "VCLUSTER_NAME", "value": TEMPLATE_NAME}]}]}}}},
]
KUBECONFIG = "apiVersion: v1\nkind: Config\nclusters: []\n"
SLOTS = "moks-lab-1,moks-lab-2"


def _vc_template(tmp_path: Path, docs: list[dict[str, Any]] | None = None) -> str:
    p = tmp_path / "vcluster.yaml"
    p.write_text(yaml.safe_dump_all(docs if docs is not None else TEMPLATE_DOCS), encoding="utf-8")
    return str(p)


class _Kube:
    """The Kubernetes API as the manager sees it: lab Jobs answer at once; a vCluster's Deployment is Ready on the
    first look and vCluster has written its kubeconfig Secret, unless told otherwise."""

    def __init__(self, ready: bool = True, refuse: str = "") -> None:
        self.jobs: list[dict[str, Any]] = []
        self.objects: dict[tuple[str, str, str], dict[str, Any]] = {}
        self.created: list[tuple[str, str, dict[str, Any]]] = []
        self.deleted: list[tuple[str, str, str]] = []
        self.mgr: LabManager | None = None
        self.ready, self.refuse = ready, refuse
        self.n = 0

    async def create_job(self, namespace: str, job: dict[str, Any]) -> None:
        self.jobs.append(job)
        env = {e["name"]: e.get("value") for e in job["spec"]["template"]["spec"]["containers"][0]["env"]}
        assert self.mgr is not None
        self.mgr.submit_callback(env["LAB_CALLBACK_URL"].rsplit("/", 1)[-1], env["LAB_CALLBACK_TOKEN"], {"exit_code": 0, "stdout": "ok", "stderr": ""})

    async def delete_job(self, namespace: str, name: str) -> None:
        return None

    async def get_pod(self, namespace: str, name: str) -> dict[str, Any] | None:
        return None  # every other starter pod is gone

    async def list_jobs(self, namespace: str, selector: str) -> list[dict[str, Any]]:
        return []

    async def create_object(self, api: str, plural: str, namespace: str, obj: dict[str, Any]) -> dict[str, Any]:
        self.n += 1
        out = {**obj, "metadata": {**obj["metadata"], "uid": f"uid-{self.n}", "creationTimestamp": "2026-12-14T00:00:00Z"}}
        name = obj["metadata"]["name"]
        if plural == "deployments":
            out["status"] = {"readyReplicas": 1} if self.ready else {"conditions": [{"type": "ReplicaFailure", "status": "True", "message": self.refuse}] if self.refuse else []}
            if self.ready:  # vCluster writes its kubeconfig once it runs
                self.objects[(namespace, "secrets", f"vc-{name}")] = {"data": {"config": base64.b64encode(KUBECONFIG.encode()).decode()}}
        self.objects[(namespace, plural, name)] = out
        self.created.append((namespace, plural, out))
        return out

    async def get_object(self, api: str, plural: str, namespace: str, name: str) -> dict[str, Any] | None:
        return self.objects.get((namespace, plural, name))

    async def list_objects(self, api: str, plural: str, namespace: str, selector: str) -> list[dict[str, Any]]:
        keys: dict[str, str | None] = {}
        for kv in filter(None, selector.split(",")):
            k, _, v = kv.partition("=")
            keys[k] = v if _ else None
        return [
            o for (ns, p, _), o in self.objects.items()
            if ns == namespace and p == plural and all(k in (o["metadata"].get("labels") or {}) and (v is None or o["metadata"]["labels"][k] == v) for k, v in keys.items())
        ]

    async def delete_object(self, api: str, plural: str, namespace: str, name: str) -> None:
        self.deleted.append((namespace, plural, name))
        self.objects.pop((namespace, plural, name), None)
        if plural == "services":  # the garbage collector: everything the Service owns goes with it
            for key, o in list(self.objects.items()):
                if any(r.get("name") == name for r in o.get("metadata", {}).get("ownerReferences") or []) or key[2] == f"vc-{name}":
                    self.objects.pop(key)


def _mgr(kube: _Kube, tmp_path: Path, **kw: Any) -> LabManager:
    mgr = LabManager(
        kube, namespace="jithendar", sandbox_template_path=_template(tmp_path), k3s_ro_template_path="", callback_base_url="http://cb",  # type: ignore[arg-type]
        timeout_s=1, start_timeout_s=1, emulator_max_runs=1, starter="seo-agent-abc", **kw,
    )
    kube.mgr = mgr
    return mgr


@pytest.mark.parametrize(
    ("command", "asked", "cluster"),
    [
        ("kubectl get ns", "", ""),
        ("kubectl get ns", "vcluster", "vcluster"),
        ("kubectl get ns  # lab:cluster=vcluster", "", "vcluster"),
        ("kubectl get ns", "k3s", ""),
    ],
)
def test_a_run_asks_for_its_own_cluster(command: str, asked: str, cluster: str) -> None:
    assert run_cluster(command, asked) == cluster


def test_the_fence_attribute_asks_for_a_cluster_and_the_large_size_and_is_removed() -> None:
    body = '```bash verify="sandbox" cluster="vcluster"\nkubectl create ns demo\n```\n\n```bash verify="k3s-ro" cluster="vcluster"\nkubectl get pods\n```'
    sandbox, k3s = extract_verifiable_blocks(body)
    assert (sandbox.cluster, sandbox.size) == ("vcluster", "large")
    assert (k3s.cluster, k3s.size) == ("", "default")  # only sandbox runs get a cluster
    assert strip_verify_fence_attrs(body).startswith("```bash\nkubectl create ns demo\n```")


def test_with_a_cluster_kubectl_is_tried_instead_of_cant_verify() -> None:
    assert needs_outside("kubectl apply -f app.yaml") == CLUSTER
    assert needs_outside("kubectl apply -f app.yaml", has_cluster=True) is None
    assert needs_outside("helm install demo ./chart", has_cluster=True) is None
    assert needs_outside("docker run nginx", has_cluster=True) is not None  # a cluster is not a container daemon


def test_the_settings_have_no_code_defaults() -> None:
    s = load_settings({})
    assert (s.lab_vcluster_template, s.lab_vcluster_namespaces) == ("", ())
    s = load_settings({"SEO_LAB_VCLUSTER_TEMPLATE": "/t.yaml", "SEO_LAB_VCLUSTER_NAMESPACES": "moks-lab-1, moks-lab-2,moks-lab-1"})
    assert (s.lab_vcluster_template, s.lab_vcluster_namespaces) == ("/t.yaml", ("moks-lab-1", "moks-lab-2"))
    # The older one-namespace setting is one slot, and only read when the list is unset.
    assert load_settings({"SEO_LAB_VCLUSTER_NAMESPACE": "moks-lab"}).lab_vcluster_namespaces == ("moks-lab",)
    assert load_settings({"SEO_LAB_VCLUSTER_NAMESPACE": "moks-lab", "SEO_LAB_VCLUSTER_NAMESPACES": "moks-lab-1"}).lab_vcluster_namespaces == ("moks-lab-1",)


def test_the_template_must_be_the_three_objects(tmp_path: Path) -> None:
    load_template(_vc_template(tmp_path))
    with pytest.raises(ValueError, match="one Deployment, one Secret and one Service"):
        load_template(_vc_template(tmp_path, [*TEMPLATE_DOCS, {"kind": "Role", "metadata": {"name": "x"}}]))


async def test_a_cluster_run_gets_its_vcluster_and_it_is_deleted_after(tmp_path: Path) -> None:
    kube = _Kube()
    mgr = _mgr(kube, tmp_path, vcluster_template_path=_vc_template(tmp_path), vcluster_namespaces=SLOTS)
    res = await mgr.run(mode="sandbox", command="kubectl get ns  # lab:cluster=vcluster")
    assert res["exit_code"] == 0 and res["cluster"] == "vcluster" and res["size"] == "large"
    name = res["vcluster"]["name"]
    assert name.startswith("lab-vc-") and TEMPLATE_NAME not in name
    # The Service first, in the first free slot; the Secret and the Deployment owned by it; all renamed and labelled.
    (ns0, p0, svc), (_, p1, secret), (_, p2, dep) = kube.created
    assert (ns0, p0, p1, p2) == ("moks-lab-1", "services", "secrets", "deployments") and res["vcluster"]["namespace"] == "moks-lab-1"
    for o in (svc, secret, dep):
        assert o["metadata"]["namespace"] == "moks-lab-1" and o["metadata"]["labels"][VCLUSTER_LABEL] == name
        assert o["metadata"]["labels"]["seo-agent/lab-starter"] == "seo-agent-abc"
    assert secret["metadata"]["ownerReferences"] == dep["metadata"]["ownerReferences"] == [{"apiVersion": "v1", "kind": "Service", "name": name, "uid": svc["metadata"]["uid"]}]
    # The kubeconfig's server names the slot, not the namespace the chart was rendered for.
    assert f"https://{name}.moks-lab-1:443\n" in secret["stringData"]["config.yaml"]
    assert dep["spec"]["template"]["metadata"]["labels"]["release"] == name and dep["spec"]["template"]["metadata"]["labels"][VCLUSTER_LABEL] == name
    # The lab pod gets the kubeconfig and the large size; the cluster is gone after the run.
    lab = kube.jobs[-1]["spec"]["template"]["spec"]["containers"][0]
    assert {e["name"]: e.get("value") for e in lab["env"]}["LAB_KUBECONFIG"] == KUBECONFIG
    assert lab["resources"]["limits"] == {"cpu": "2", "memory": "2Gi"}
    # D-406: the cluster's control plane pods and the lab pod run on the dedicated Lab worker only.
    from app.execution.lab_placement import placement_problems

    assert placement_problems(dep) == [] and placement_problems({**kube.jobs[-1], "kind": "Job"}) == []
    assert ("moks-lab-1", "services", name) in kube.deleted and not kube.objects
    # A run without the tag gets no cluster and no kubeconfig.
    res = await mgr.run(mode="sandbox", command="echo hi")
    assert "vcluster" not in res and "LAB_KUBECONFIG" not in {e["name"] for e in kube.jobs[-1]["spec"]["template"]["spec"]["containers"][0]["env"]}


async def test_a_cluster_that_does_not_start_is_a_run_that_did_not_start_and_is_deleted(tmp_path: Path) -> None:
    kube = _Kube(ready=False, refuse='pods "x" is forbidden: exceeded quota: moks-lab')
    mgr = _mgr(kube, tmp_path, vcluster_template_path=_vc_template(tmp_path), vcluster_namespaces=SLOTS)
    res = await mgr.run(mode="sandbox", command="kubectl get ns", cluster="vcluster")
    assert res["not_started"] is True and "exceeded quota" in res["stderr"] and kube.jobs == []
    assert not kube.objects  # deleted all the same
    slow = _Kube(ready=False)
    mgr = _mgr(slow, tmp_path, vcluster_template_path=_vc_template(tmp_path), vcluster_namespaces=SLOTS)
    res = await mgr.run(mode="sandbox", command="kubectl get ns", cluster="vcluster")
    assert res["not_started"] is True and "not ready within 1 s" in res["stderr"] and not slow.objects


async def test_without_the_settings_a_cluster_run_does_not_start(tmp_path: Path) -> None:
    kube = _Kube()
    mgr = _mgr(kube, tmp_path, vcluster_template_path=_vc_template(tmp_path))  # no namespace = off
    res = await mgr.run(mode="sandbox", command="kubectl get ns", cluster="vcluster")
    assert res["not_started"] is True and "no vCluster set up" in res["stderr"] and kube.created == [] and kube.jobs == []


async def test_a_cluster_run_takes_a_run_slot(tmp_path: Path) -> None:
    kube = _Kube()
    mgr = _mgr(kube, tmp_path, vcluster_template_path=_vc_template(tmp_path), vcluster_namespaces=SLOTS)
    await mgr._emulator_slots.acquire()  # type: ignore[union-attr]  # another run holds the only slot
    res = await mgr.run(mode="sandbox", command="kubectl get ns", cluster="vcluster")
    assert res["not_started"] is True and "the large size" in res["stderr"] and kube.created == []


async def test_leftover_clusters_of_a_gone_pod_are_deleted(tmp_path: Path) -> None:
    kube = _Kube()
    mgr = _mgr(kube, tmp_path, vcluster_template_path=_vc_template(tmp_path), vcluster_namespaces=SLOTS)
    labels = {"app.kubernetes.io/managed-by": "seo-agent-manager", VCLUSTER_LABEL: "lab-vc-old"}
    kube.objects[("moks-lab-2", "services", "lab-vc-old")] = {"metadata": {"name": "lab-vc-old", "creationTimestamp": "2026-12-14T00:00:00Z", "labels": {**labels, "seo-agent/lab-starter": "seo-agent-gone"}}}
    # A Service vCluster made itself carries no lab label: never touched.
    kube.objects[("moks-lab-2", "services", "kube-dns-x-kube-system-x-lab-vc-old")] = {"metadata": {"name": "kube-dns-x-kube-system-x-lab-vc-old", "labels": {}}}
    assert await mgr.delete_leftovers() == ["lab-vc-old"]  # found in every slot namespace, deleted where it is
    assert ("moks-lab-2", "services", "lab-vc-old") in kube.deleted


def test_why_not_ready_names_pull_and_scheduling_failures() -> None:
    pull = {"status": {"initContainerStatuses": [{"image": "ghcr.io/x/kubernetes", "state": {"waiting": {"reason": "ImagePullBackOff"}}}]}}
    assert "could not pull ghcr.io/x/kubernetes" in why_not_ready({}, [pull])
    unsched = {"status": {"conditions": [{"type": "PodScheduled", "status": "False", "reason": "Unschedulable", "message": "0/4 nodes"}]}}
    assert "no node can take" in why_not_ready(None, [unsched])
    assert why_not_ready({}, [{"status": {"containerStatuses": [{"state": {"waiting": {"reason": "ContainerCreating"}}}]}}]) == ""


def test_the_runner_writes_the_kubeconfig_for_the_command(tmp_path: Path) -> None:
    from app.lab_runner import use_kubeconfig

    env = {"LAB_KUBECONFIG": KUBECONFIG, "PATH": "/bin"}
    path = use_kubeconfig(env, str(tmp_path))
    assert env["KUBECONFIG"] == path and "LAB_KUBECONFIG" not in env
    assert Path(path).read_text(encoding="utf-8") == KUBECONFIG and stat.S_IMODE(os.stat(path).st_mode) == 0o600
    assert use_kubeconfig({"PATH": "/bin"}, str(tmp_path)) == ""


async def test_the_flow_sends_the_cluster_waits_for_it_and_the_writer_note(monkeypatch: pytest.MonkeyPatch) -> None:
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
    await flow._call_lab_manager(SimpleNamespace(mode="sandbox", command="kubectl get ns  # lab:cluster=vcluster", capture="none", emulators=()))
    await flow._call_lab_manager(SimpleNamespace(mode="sandbox", command="echo hi", capture="none", emulators=()))
    assert [(s["cluster"], s["size"]) for s in sent] == [("vcluster", "large"), ("", "default")]
    # start + its slot + its cluster + installs + the command
    assert _Client.timeouts == [180 + 180 + 180 + 180 + 45 + 20, 180 + 180 + 45 + 20]
    monkeypatch.delenv("SEO_LAB_VCLUSTER_TEMPLATE", raising=False)
    assert 'cluster="vcluster"' not in lab_tag_note()  # off: the writer is not told
    monkeypatch.setenv("SEO_LAB_VCLUSTER_TEMPLATE", "/etc/seo-agent/lab-templates/vcluster.yaml")
    monkeypatch.setenv("SEO_LAB_VCLUSTER_NAMESPACES", "moks-lab-1,moks-lab-2")
    assert 'cluster="vcluster"' in lab_tag_note() and "KUBECONFIG" in lab_tag_note()


async def test_two_runs_at_once_get_two_slots(tmp_path: Path) -> None:
    both = asyncio.Event()

    class Both(_Kube):  # each lab Job answers only once both runs have their Job: the runs overlap
        async def create_job(self, namespace: str, job: dict[str, Any]) -> None:
            self.jobs.append(job)
            if len(self.jobs) == 2:
                both.set()
            await both.wait()
            self.jobs.remove(job)
            await super().create_job(namespace, job)

    kube = Both()
    mgr = _mgr(kube, tmp_path, vcluster_template_path=_vc_template(tmp_path), vcluster_namespaces=SLOTS)
    mgr._emulator_slots = asyncio.Semaphore(2)
    a, b = await asyncio.gather(*(mgr.run(mode="sandbox", command="kubectl get ns", cluster="vcluster") for _ in range(2)))
    assert a["exit_code"] == b["exit_code"] == 0
    assert {a["vcluster"]["namespace"], b["vcluster"]["namespace"]} == {"moks-lab-1", "moks-lab-2"}
    assert sorted(ns for ns, p, _ in kube.created if p == "services") == ["moks-lab-1", "moks-lab-2"]
    assert not kube.objects and not mgr._vcluster_held  # both deleted, both slots free again


async def test_a_slot_with_another_cluster_or_pods_is_skipped(tmp_path: Path) -> None:
    kube = _Kube()
    mgr = _mgr(kube, tmp_path, vcluster_template_path=_vc_template(tmp_path), vcluster_namespaces="moks-lab-1,moks-lab-2,moks-lab-3")
    # Another pod's cluster in slot 1 (no labels needed: the name says it); a stopping pod in slot 2; an ended pod is fine.
    kube.objects[("moks-lab-1", "deployments", "lab-vc-other")] = {"metadata": {"name": "lab-vc-other"}}
    kube.objects[("moks-lab-2", "pods", "coredns-x")] = {"metadata": {"name": "coredns-x"}, "status": {"phase": "Running"}}
    kube.objects[("moks-lab-3", "pods", "done-x")] = {"metadata": {"name": "done-x"}, "status": {"phase": "Succeeded"}}
    res = await mgr.run(mode="sandbox", command="kubectl get ns", cluster="vcluster")
    assert res["exit_code"] == 0 and res["vcluster"]["namespace"] == "moks-lab-3"


async def test_no_free_slot_is_a_run_that_did_not_start(tmp_path: Path) -> None:
    kube = _Kube()
    mgr = _mgr(kube, tmp_path, vcluster_template_path=_vc_template(tmp_path), vcluster_namespaces="moks-lab-1")
    kube.objects[("moks-lab-1", "services", "lab-vc-other")] = {"metadata": {"name": "lab-vc-other"}}
    res = await mgr.run(mode="sandbox", command="kubectl get ns", cluster="vcluster")
    assert res["not_started"] is True and "no vCluster slot free" in res["stderr"] and kube.jobs == []
    assert [c for c in kube.created] == [] and ("moks-lab-1", "services", "lab-vc-other") in kube.objects  # never touched
    assert not mgr._vcluster_held
