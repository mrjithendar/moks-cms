"""Where Lab Jobs may run: only the dedicated linux-lab K3s worker (D-405, D-406, KAN-193).

`linux-lab` is joined to the cluster with three labels and one taint. Every Lab pod (sandbox, k3s-ro and research
Jobs, their failover retries, the vCluster control plane of a `cluster="vcluster"` run) gets a nodeSelector for the
three labels and exactly one toleration for the taint, applied here from constants. Nothing a caller, a template, a
draft or the CMS's target record says can change them: the policy is code, not data.

`placement_problems()` is the check the Lab Manager runs on every object right before it asks the API to create it.
A toleration alone (no selector) is refused, so is a pod pinned with `nodeName` (that skips the scheduler), a
toleration that matches every taint, and a selector or required affinity that names other values for the labels.

`worker_state()` reads the nodes that carry the labels (trusted Kubernetes state, never a report from the host) and
says whether a Lab Job can be placed now: there is no fallback, so when the worker is absent, NotReady, cordoned or
misconfigured the run waits (queues) and the `seo_lab_worker_available` gauge drops for the alert.

Standard library only: the lab image imports app.execution.lab, which imports this module.
"""

from __future__ import annotations

import copy
from dataclasses import dataclass, field
from typing import Any

WORKLOAD_LABEL = "moks.io/workload"
GUI_LABEL = "moks.io/gui"
PLATFORM_LABEL = "moks.io/platform"
#: The three labels linux-lab is registered with, and the only nodeSelector a Lab pod gets.
LAB_NODE_SELECTOR: dict[str, str] = {WORKLOAD_LABEL: "lab", GUI_LABEL: "true", PLATFORM_LABEL: "linux"}
TAINT_KEY = "moks.io/dedicated"
TAINT_VALUE = "lab"
TAINT_EFFECT = "NoSchedule"
#: The one toleration a Lab pod gets: exactly the dedicated worker's taint.
LAB_TOLERATION: dict[str, str] = {"key": TAINT_KEY, "operator": "Equal", "value": TAINT_VALUE, "effect": TAINT_EFFECT}
#: Label selector for listing candidate workers (GET /api/v1/nodes?labelSelector=…).
NODE_LABEL_SELECTOR = ",".join(f"{k}={v}" for k, v in LAB_NODE_SELECTOR.items())
#: The only execution target the Lab may use (the CMS's lab_target row with this id).
LAB_TARGET_ID = "linux-lab"


class LabPlacementRefused(Exception):
    """A Lab object would not be pinned to the dedicated worker; nothing was created."""

    def __init__(self, problems: list[str]):
        super().__init__("; ".join(problems))
        self.problems = problems


def apply_placement(pod_spec: dict[str, Any]) -> dict[str, Any]:
    """Pin one pod spec to the dedicated worker, in place: the three labels win over any value the template had, and
    the tolerations become the template's own ones for other taints that are not wildcards, plus exactly the lab
    toleration. `nodeName` is removed (it would bypass the scheduler and the selector)."""
    pod_spec.pop("nodeName", None)
    pod_spec["nodeSelector"] = {**(pod_spec.get("nodeSelector") or {}), **LAB_NODE_SELECTOR}
    kept = [t for t in pod_spec.get("tolerations") or [] if isinstance(t, dict) and t.get("key") and t.get("key") != TAINT_KEY]
    pod_spec["tolerations"] = [*kept, dict(LAB_TOLERATION)]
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
    out: list[str] = []
    tolerations = [t for t in pod_spec.get("tolerations") or [] if isinstance(t, dict)]
    ours = [t for t in tolerations if t.get("key") == TAINT_KEY]
    if not any({k: t.get(k) for k in LAB_TOLERATION} == LAB_TOLERATION and not t.get("tolerationSeconds") for t in ours):
        out.append(f"{where}: the toleration {TAINT_KEY}={TAINT_VALUE}:{TAINT_EFFECT} is missing")
    if any({k: t.get(k) for k in LAB_TOLERATION} != LAB_TOLERATION for t in ours):
        out.append(f"{where}: a toleration for {TAINT_KEY} other than {TAINT_VALUE}:{TAINT_EFFECT}")
    if any(not t.get("key") for t in tolerations):
        out.append(f"{where}: a toleration without a key tolerates every taint")
    return out


def placement_problems(obj: dict[str, Any]) -> list[str]:
    """What keeps `obj` from being a Lab object pinned to the dedicated worker; [] when it is. Objects that make no pods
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
    """One node that carries the Lab labels, as the API reports it. No addresses: the CMS shows this to admins."""

    name: str
    ready: bool
    cordoned: bool
    labels_ok: bool
    taint_ok: bool
    other_taints: tuple[str, ...] = ()
    conditions: tuple[str, ...] = ()  # pressure conditions that are True (MemoryPressure, DiskPressure, PIDPressure)
    os: str = ""
    arch: str = ""
    kubelet: str = ""
    allocatable: dict[str, str] = field(default_factory=dict)

    @property
    def schedulable(self) -> bool:
        return self.ready and not self.cordoned and self.labels_ok and self.taint_ok and self.os in ("", "linux")

    @property
    def reason(self) -> str:
        """Why a Lab pod cannot go there now, in words, or "" when it can."""
        if not self.labels_ok:
            return f"{self.name} lacks one of the labels {NODE_LABEL_SELECTOR}"
        if not self.taint_ok:
            return f"{self.name} lacks the taint {TAINT_KEY}={TAINT_VALUE}:{TAINT_EFFECT}"
        if self.os not in ("", "linux"):
            return f"{self.name} reports the OS {self.os!r}, not linux"
        if not self.ready:
            return f"{self.name} is NotReady"
        if self.cordoned:
            return f"{self.name} is cordoned"
        return ""

    def public(self) -> dict[str, Any]:
        return {
            "name": self.name, "ready": self.ready, "cordoned": self.cordoned, "labels_ok": self.labels_ok, "taint_ok": self.taint_ok,
            "schedulable": self.schedulable, "reason": self.reason or None, "other_taints": list(self.other_taints), "pressure": list(self.conditions),
            "os": self.os, "arch": self.arch, "kubelet": self.kubelet, "allocatable": dict(self.allocatable),
        }


def node_view(node: dict[str, Any]) -> NodeView:
    meta, spec, status = node.get("metadata") or {}, node.get("spec") or {}, node.get("status") or {}
    labels = meta.get("labels") or {}
    taints = [t for t in spec.get("taints") or [] if isinstance(t, dict)]
    conds = {str(c.get("type")): str(c.get("status")) for c in status.get("conditions") or [] if isinstance(c, dict)}
    info = status.get("nodeInfo") or {}
    alloc = status.get("allocatable") or {}
    return NodeView(
        name=str(meta.get("name") or ""),
        ready=conds.get("Ready") == "True",
        cordoned=bool(spec.get("unschedulable")),
        labels_ok=all(labels.get(k) == v for k, v in LAB_NODE_SELECTOR.items()),
        taint_ok=any(t.get("key") == TAINT_KEY and t.get("value") == TAINT_VALUE and t.get("effect") == TAINT_EFFECT for t in taints),
        other_taints=tuple(sorted(f"{t.get('key')}:{t.get('effect')}" for t in taints if t.get("key") != TAINT_KEY)),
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
        return WorkerState(True, "the nodes could not be read; the Job's selector still keeps it on the Lab worker", known=False)
    views = tuple(node_view(n) for n in nodes)
    if not views:
        return WorkerState(False, f"no node carries the Lab labels ({NODE_LABEL_SELECTOR}): linux-lab is absent")
    if any(v.schedulable for v in views):
        return WorkerState(True, "", views)
    return WorkerState(False, "; ".join(v.reason for v in views), views)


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
