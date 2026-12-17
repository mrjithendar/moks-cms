"""Where Lab Jobs may run: only worker-4, the K3s worker with the GUI capability (D-440, replacing D-405/D-406's
dedicated linux-lab node; KAN-190, KAN-193).

worker-4 is an ordinary K3s worker: normal workloads run there too, and it has no Lab taint. It carries the capability
label `moks.io/gui=true` (k8s-deployments contabo-k3s/terraform/nodes.auto.tfvars). Every Lab pod (sandbox, k3s-ro and
research Jobs, their failover retries, the vCluster control plane of a `cluster="vcluster"` run) gets a nodeSelector
for the node's identity (`kubernetes.io/hostname=worker-4`) and the capability (`moks.io/gui=true`), applied here from
constants. Nothing a caller, a template, a draft or the CMS's target record says can change them: the policy is code,
not data. A Lab pod tolerates no taint of its own, so a taint put on worker-4 stops Lab runs (they queue) instead of
being worked around.

`placement_problems()` is the check the Lab Manager runs on every object right before it asks the API to create it.
A pod pinned with `nodeName` (that skips the scheduler) is refused, so is a selector that misses or changes either
label, a required affinity that widens them, and a toleration that matches every taint.

`worker_state()` reads the nodes with the capability label (trusted Kubernetes state, never a report from the host)
and checks the node's identity (its object name and hostname label are worker-4). There is no fallback: when worker-4 is
absent, NotReady, cordoned, tainted or misconfigured the run waits (queues) and the `seo_lab_worker_available` gauge
drops for the alert. Another node that someone labels for GUI work is reported, never used.

Standard library only: the lab image imports app.execution.lab, which imports this module.
"""

from __future__ import annotations

import copy
from dataclasses import dataclass, field
from typing import Any

GUI_LABEL = "moks.io/gui"
HOSTNAME_LABEL = "kubernetes.io/hostname"
#: The one node Lab pods run on (D-440): an ordinary K3s worker with the GUI capability.
LAB_NODE_NAME = "worker-4"
#: The only nodeSelector a Lab pod gets: the node's identity and its capability.
LAB_NODE_SELECTOR: dict[str, str] = {HOSTNAME_LABEL: LAB_NODE_NAME, GUI_LABEL: "true"}
#: Label selector for listing candidate workers (GET /api/v1/nodes?labelSelector=…): every node with the capability, so
#: a second GUI node shows up as "not the Lab worker" instead of being invisible.
NODE_LABEL_SELECTOR = f"{GUI_LABEL}=true"
#: The Lab execution target's id in the CMS (table lab_target, migration 0119). Kept as it is: it names the target, not
#: a node, and evidence, settings and history refer to it.
LAB_TARGET_ID = "linux-lab"
#: Taints the API server or the kubelet put on any node for a while; they are not a reason to call the worker misconfigured.
_TRANSIENT_TAINTS = frozenset({
    "node.kubernetes.io/not-ready", "node.kubernetes.io/unreachable", "node.kubernetes.io/unschedulable",
    "node.kubernetes.io/memory-pressure", "node.kubernetes.io/disk-pressure", "node.kubernetes.io/pid-pressure",
    "node.kubernetes.io/network-unavailable", "node.cloudprovider.kubernetes.io/uninitialized",
})


class LabPlacementRefused(Exception):
    """A Lab object would not be pinned to worker-4; nothing was created."""

    def __init__(self, problems: list[str]):
        super().__init__("; ".join(problems))
        self.problems = problems


def apply_placement(pod_spec: dict[str, Any]) -> dict[str, Any]:
    """Pin one pod spec to worker-4, in place: the two labels win over any value the template had, `nodeName` is
    removed (it would bypass the scheduler and the selector), and wildcard tolerations (no key) are dropped. The
    template's other tolerations stay: none of them matches a taint worker-4 has."""
    pod_spec.pop("nodeName", None)
    pod_spec["nodeSelector"] = {**(pod_spec.get("nodeSelector") or {}), **LAB_NODE_SELECTOR}
    kept = [t for t in pod_spec.get("tolerations") or [] if isinstance(t, dict) and t.get("key")]
    if kept:
        pod_spec["tolerations"] = kept
    else:
        pod_spec.pop("tolerations", None)
    return pod_spec


def pod_specs(obj: dict[str, Any]) -> list[tuple[str, dict[str, Any]]]:
    """Every pod spec an object would create: a Pod's own, a Job's or a Deployment's template, a CronJob's job template."""
    kind = str(obj.get("kind") or "")
    spec = obj.get("spec") or {}
    if kind == "Pod":
        return [("pod", spec)]
    if kind in ("Job", "Deployment", "StatefulSet", "DaemonSet", "ReplicaSet"):
        return [(f"{kind.lower()} template", ((spec.get("template") or {}).get("spec") or {}))]
    if kind == "CronJob":
        return [("cronjob template", (((spec.get("jobTemplate") or {}).get("spec") or {}).get("template") or {}).get("spec") or {})]
    return []


def _selector_problems(where: str, pod_spec: dict[str, Any]) -> list[str]:
    out: list[str] = []
    selector = pod_spec.get("nodeSelector") or {}
    for key, want in LAB_NODE_SELECTOR.items():
        if selector.get(key) != want:
            out.append(f"{where}: nodeSelector {key}={want} is missing" if key not in selector else f"{where}: nodeSelector {key} is {selector.get(key)!r}, not {want!r}")
    required = ((((pod_spec.get("affinity") or {}).get("nodeAffinity") or {}).get("requiredDuringSchedulingIgnoredDuringExecution") or {}).get("nodeSelectorTerms")) or []
    for term in required:
        for expr in (term or {}).get("matchExpressions") or []:
            key, op, values = expr.get("key"), expr.get("operator"), list(expr.get("values") or [])
            if key in LAB_NODE_SELECTOR and not (op == "In" and values == [LAB_NODE_SELECTOR[key]]):
                out.append(f"{where}: a required node affinity widens or contradicts {key} ({op} {values})")
    return out


def _toleration_problems(where: str, pod_spec: dict[str, Any]) -> list[str]:
    tolerations = [t for t in pod_spec.get("tolerations") or [] if isinstance(t, dict)]
    if any(not t.get("key") for t in tolerations):
        return [f"{where}: a toleration without a key tolerates every taint"]
    return []


def placement_problems(obj: dict[str, Any]) -> list[str]:
    """What keeps `obj` from being a Lab object pinned to worker-4; [] when it is. Objects that make no pods
    (Services, Secrets) have nothing to check."""
    out: list[str] = []
    for where, spec in pod_specs(obj):
        if spec.get("nodeName"):
            out.append(f"{where}: nodeName is set (it bypasses the scheduler)")
        out += _selector_problems(where, spec)
        out += _toleration_problems(where, spec)
    return out


def assert_placement(obj: dict[str, Any]) -> None:
    """Raise LabPlacementRefused when placement_problems() finds anything."""
    problems = placement_problems(obj)
    if problems:
        raise LabPlacementRefused(problems)


def pinned(obj: dict[str, Any]) -> dict[str, Any]:
    """A copy of `obj` with every pod spec pinned (apply_placement)."""
    out = copy.deepcopy(obj)
    for _, spec in pod_specs(out):
        apply_placement(spec)
    return out


# --- The worker's state, from the Kubernetes API (trusted state, D-406) ---------------------------------------------


@dataclass(frozen=True)
class NodeView:
    """One node that carries the GUI capability label, as the API reports it. No addresses: the CMS shows this to admins."""

    name: str
    ready: bool
    cordoned: bool
    labels_ok: bool
    identity_ok: bool
    blocking_taints: tuple[str, ...] = ()
    other_taints: tuple[str, ...] = ()
    conditions: tuple[str, ...] = ()  # pressure conditions that are True (MemoryPressure, DiskPressure, PIDPressure)
    os: str = ""
    arch: str = ""
    kubelet: str = ""
    allocatable: dict[str, str] = field(default_factory=dict)

    @property
    def schedulable(self) -> bool:
        return self.ready and not self.cordoned and self.labels_ok and self.identity_ok and not self.blocking_taints and self.os in ("", "linux")

    @property
    def reason(self) -> str:
        """Why a Lab pod cannot go there now, in words, or "" when it can."""
        if not self.identity_ok:
            return f"{self.name} is not the Lab worker {LAB_NODE_NAME}; Lab Jobs never run there"
        if not self.labels_ok:
            return f"{self.name} lacks one of the labels {', '.join(f'{k}={v}' for k, v in LAB_NODE_SELECTOR.items())}"
        if self.os not in ("", "linux"):
            return f"{self.name} reports the OS {self.os!r}, not linux"
        if not self.ready:
            return f"{self.name} is NotReady"
        if self.cordoned:
            return f"{self.name} is cordoned"
        if self.blocking_taints:
            return f"{self.name} has the taint {', '.join(self.blocking_taints)}, which Lab pods do not tolerate"
        return ""

    def public(self) -> dict[str, Any]:
        return {
            "name": self.name, "ready": self.ready, "cordoned": self.cordoned, "labels_ok": self.labels_ok, "identity_ok": self.identity_ok,
            "schedulable": self.schedulable, "reason": self.reason or None, "blocking_taints": list(self.blocking_taints),
            "other_taints": list(self.other_taints), "pressure": list(self.conditions),
            "os": self.os, "arch": self.arch, "kubelet": self.kubelet, "allocatable": dict(self.allocatable),
        }


def node_view(node: dict[str, Any]) -> NodeView:
    meta, spec, status = node.get("metadata") or {}, node.get("spec") or {}, node.get("status") or {}
    labels = meta.get("labels") or {}
    name = str(meta.get("name") or "")
    taints = [t for t in spec.get("taints") or [] if isinstance(t, dict)]
    blocking = [t for t in taints if t.get("effect") in ("NoSchedule", "NoExecute") and t.get("key") not in _TRANSIENT_TAINTS]
    conds = {str(c.get("type")): str(c.get("status")) for c in status.get("conditions") or [] if isinstance(c, dict)}
    info = status.get("nodeInfo") or {}
    alloc = status.get("allocatable") or {}
    return NodeView(
        name=name,
        ready=conds.get("Ready") == "True",
        cordoned=bool(spec.get("unschedulable")),
        labels_ok=all(labels.get(k) == v for k, v in LAB_NODE_SELECTOR.items()),
        identity_ok=name == LAB_NODE_NAME and labels.get(HOSTNAME_LABEL) == LAB_NODE_NAME,
        blocking_taints=tuple(sorted(f"{t.get('key')}{'=' + str(t.get('value')) if t.get('value') else ''}:{t.get('effect')}" for t in blocking)),
        other_taints=tuple(sorted(f"{t.get('key')}:{t.get('effect')}" for t in taints if t not in blocking)),
        conditions=tuple(sorted(k for k, v in conds.items() if k.endswith("Pressure") and v == "True")),
        os=str(labels.get("kubernetes.io/os") or info.get("operatingSystem") or ""),
        arch=str(labels.get("kubernetes.io/arch") or info.get("architecture") or ""),
        kubelet=str(info.get("kubeletVersion") or ""),
        allocatable={k: str(v) for k, v in alloc.items() if k in ("cpu", "memory", "pods", "ephemeral-storage")},
    )


@dataclass(frozen=True)
class WorkerState:
    """Whether a Lab Job can be placed now. `known` is False when the nodes could not be read (no RBAC for nodes, API
    unreachable): the Job's selector still keeps it on the worker, the scheduler is the judge then."""

    available: bool
    reason: str
    nodes: tuple[NodeView, ...] = ()
    known: bool = True

    def public(self) -> dict[str, Any]:
        return {"available": self.available, "known": self.known, "reason": self.reason or None, "nodes": [n.public() for n in self.nodes]}


def worker_state(nodes: list[dict[str, Any]] | None) -> WorkerState:
    """From the nodes the label selector returned (None: they could not be read)."""
    if nodes is None:
        return WorkerState(True, f"the nodes could not be read; the Job's selector still keeps it on {LAB_NODE_NAME}", known=False)
    views = tuple(node_view(n) for n in nodes)
    if not views:
        return WorkerState(False, f"no node carries the label {NODE_LABEL_SELECTOR}: the Lab worker {LAB_NODE_NAME} is absent")
    if any(v.schedulable for v in views):
        return WorkerState(True, "", views)
    if not any(v.identity_ok for v in views):
        return WorkerState(False, f"the Lab worker {LAB_NODE_NAME} does not carry {NODE_LABEL_SELECTOR}; " + "; ".join(v.reason for v in views), views)
    return WorkerState(False, "; ".join(v.reason for v in views if v.identity_ok), views)


async def read_worker(kube: Any) -> WorkerState:
    """worker_state() from the API. Never raises."""
    list_nodes = getattr(kube, "list_nodes", None)
    if list_nodes is None:
        return worker_state(None)
    try:
        nodes = await list_nodes(NODE_LABEL_SELECTOR)
    except Exception:
        return worker_state(None)
    return worker_state(list(nodes))
