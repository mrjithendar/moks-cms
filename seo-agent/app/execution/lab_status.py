"""The Lab's live status for the admin Lab page and its alerts (Phase 24, KAN-197, D-409).

`lab_status` answers GET /internal/lab/status (agent token only): the Lab target's node (Ready, schedulable, worker-4
by name and label, no taint that Lab pods do not tolerate), the Lab Jobs in the namespace with a plain waiting reason each, the runs
this replica waits on, and the scale-to-zero demand. It reads; it changes nothing.

What it never returns: node addresses, the kubelet's or the host's details, pod IPs, environment values, tokens,
credentials or desktop details (RDP, SSH). `public_view` keeps only the allowlisted fields below, and a test checks that
nothing of a node's status addresses or a Job's environment survives.
"""

from __future__ import annotations

import os
from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Any

from .. import metrics

# D-440: the Lab runs on worker-4, found by its GUI capability label and checked by name.
from .lab_placement import LAB_NODE_NAME
from .lab_placement import NODE_LABEL_SELECTOR as LAB_NODE_SELECTOR
from .lab_placement import node_view as _placement_view

LAB_JOB_SELECTOR = "app.kubernetes.io/managed-by=seo-agent-manager,seo-agent/lab-job"

# Waiting reasons a pod's status may give, in words for the page (anything else: "waiting").
_WAITING = {
    "Unschedulable": "no node can take it (the Lab worker is full, cordoned or not Ready); it waits and does not move to another worker",
    "ContainerCreating": "starting",
    "PodInitializing": "starting",
    "ImagePullBackOff": "the node cannot pull the Lab image",
    "ErrImagePull": "the node cannot pull the Lab image",
    "CrashLoopBackOff": "the container keeps failing",
}


def bind_metrics(manager: Any) -> None:
    """seo_lab_runs_in_flight reads the manager's open runs at each scrape."""
    metrics.LAB_RUNS_IN_FLIGHT.set_function(lambda: float(len(getattr(manager, "_pending", {}) or {})))


def node_view(node: Mapping[str, Any]) -> dict[str, Any]:
    """What the page may show of the Lab node: name, Ready, schedulable, whether it is worker-4 with the GUI label, kubelet version,
    allocatable CPU and memory. No addresses, no system info beyond the kubelet version."""
    meta: Mapping[str, Any] = node.get("metadata") or {}
    spec: Mapping[str, Any] = node.get("spec") or {}
    status: Mapping[str, Any] = node.get("status") or {}
    ready = next((c for c in status.get("conditions") or [] if isinstance(c, Mapping) and c.get("type") == "Ready"), {})
    pressure = sorted(str(c.get("type")) for c in status.get("conditions") or [] if isinstance(c, Mapping) and c.get("type") != "Ready" and c.get("status") == "True")
    view = _placement_view(dict(node))
    alloc: Mapping[str, Any] = status.get("allocatable") or {}
    labels: Mapping[str, Any] = meta.get("labels") or {}
    return {
        "name": str(meta.get("name") or ""),
        "ready": ready.get("status") == "True",
        "ready_since": str(ready.get("lastTransitionTime") or "") or None,
        "schedulable": not bool(spec.get("unschedulable")),
        "lab_node": view.identity_ok and view.labels_ok,
        "blocking_taints": list(view.blocking_taints),
        "gui": labels.get("moks.io/gui") == "true",
        "pressure": pressure,
        "kubelet": str(((status.get("nodeInfo") or {}).get("kubeletVersion")) or "") or None,
        "allocatable": {"cpu": str(alloc.get("cpu") or "") or None, "memory": str(alloc.get("memory") or "") or None},
    }


def job_view(job: Mapping[str, Any], pods: list[Mapping[str, Any]]) -> dict[str, Any]:
    """One Lab Job: name, age, state and, while it waits, why in words. No spec, no environment, no pod IP."""
    meta: Mapping[str, Any] = job.get("metadata") or {}
    status: Mapping[str, Any] = job.get("status") or {}
    name = str(meta.get("name") or "")
    state = "succeeded" if status.get("succeeded") else "failed" if status.get("failed") else "running" if status.get("active") else "waiting"
    reason = ""
    own = str((meta.get("labels") or {}).get("seo-agent/lab-job") or "")
    for p in pods:
        plabels: Mapping[str, Any] = (p.get("metadata") or {}).get("labels") or {}
        if str(plabels.get("job-name") or "") != name and not (own and str(plabels.get("seo-agent/lab-job") or "") == own):
            continue
        pst: Mapping[str, Any] = p.get("status") or {}
        for c in pst.get("conditions") or []:
            if isinstance(c, Mapping) and c.get("type") == "PodScheduled" and c.get("status") == "False":
                reason = _WAITING.get(str(c.get("reason") or ""), "waiting to be scheduled")
        for cs in pst.get("containerStatuses") or []:
            w = ((cs or {}).get("state") or {}).get("waiting") if isinstance(cs, Mapping) else None
            if isinstance(w, Mapping) and w.get("reason"):
                reason = reason or _WAITING.get(str(w.get("reason")), "waiting")
        if pst.get("phase") == "Running":
            state = "running"
    return {"name": name, "created_at": str(meta.get("creationTimestamp") or "") or None, "state": state, "waiting_reason": reason or None}


async def lab_status(kube: Any, manager: Any, namespace: str, *, now: datetime | None = None, env: Mapping[str, str] | None = None) -> dict[str, Any]:
    """The status the admin page shows; every part says when it could not be read, never guesses."""
    e = env if env is not None else os.environ
    at = (now or datetime.now(UTC)).isoformat(timespec="seconds")
    out: dict[str, Any] = {"checked_at": at, "configured": manager is not None, "target": {"name": str(e.get("SEO_LAB_TARGET_NAME", "")).strip() or LAB_NODE_NAME}}
    # No Lab Manager and no Kubernetes client: the agent has no Lab Job templates because the Lab pods are retired
    # (D-444, the Ubuntu desktop on worker-4 is the Lab). That is "off", not a failed read.
    off = manager is None and kube is None
    nodes: list[dict[str, Any]] = []
    node_error = ""
    if off:
        pass
    elif kube is not None:
        try:
            nodes = [node_view(n) for n in await kube.list_nodes(LAB_NODE_SELECTOR)]
        except Exception as ex:  # 403 without node read access: say so
            node_error = f"the Lab node could not be read ({getattr(ex, 'status', '') or type(ex).__name__})"
    else:
        node_error = "no Kubernetes access"
    out["target"]["nodes"] = nodes
    out["target"]["error"] = node_error or None
    usable = [n for n in nodes if n["ready"] and n["schedulable"] and n["lab_node"] and not n["blocking_taints"]]
    out["target"]["state"] = "off" if off else "unknown" if node_error else "ready" if usable else "not_joined" if not nodes else "unavailable"
    metrics.LAB_TARGET_READY.set(-1 if node_error or off else 1 if usable else 0)
    jobs: list[dict[str, Any]] = []
    jobs_error = ""
    if kube is not None and manager is not None:
        try:
            raw = await kube.list_jobs(namespace, LAB_JOB_SELECTOR)
            pods = await kube.list_pods(namespace, "seo-agent/lab-job")
            jobs = [job_view(j, pods) for j in raw][:50]
        except Exception as ex:
            jobs_error = f"the Lab Jobs could not be read ({getattr(ex, 'status', '') or type(ex).__name__})"
    out["queue"] = {
        "in_flight": len(getattr(manager, "_pending", {}) or {}) if manager is not None else 0,
        "jobs": jobs,
        "waiting": sum(1 for j in jobs if j["state"] == "waiting"),
        "error": jobs_error or None,
        "demand": manager.demand() if manager is not None and hasattr(manager, "demand") else {},
    }
    return out
