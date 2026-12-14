"""A throwaway Kubernetes cluster per lab run: one vCluster in its own namespace (D-302, KAN-130).

A sandbox run asks with the fence attribute `cluster="vcluster"` or `lab:cluster=vcluster` in the command (a shell
comment is fine), the tag style of `lab:size=large` (D-288). Before the run's Job the manager makes one vCluster
(v0.38, the "k8s" distro: a real kube-apiserver and controller-manager in one pod, no privileged pods, nothing on the
nodes) in SEO_LAB_VCLUSTER_NAMESPACE (`moks-lab`, owner 2026-12-14: its own namespace, so vCluster's wide rights there
reach no app Secret). The lab pod gets the cluster's kubeconfig (LAB_KUBECONFIG; the runner writes it to a file and
sets KUBECONFIG) and the command runs kubectl against its own API server, as cluster-admin of that cluster only. After
the run the cluster is deleted, whatever the command did.

The objects come from a template (SEO_LAB_VCLUSTER_TEMPLATE, jithendar.com's ConfigMap seo-agent-lab-jobs): the
vCluster chart rendered once, a config Secret, a Service and a Deployment named TEMPLATE_NAME, which is replaced by
the run's own name. The Service is made first and owns the other two; vCluster makes everything else it needs (its
certificates, its kubeconfig Secret `vc-<name>`, the pods and Services it syncs) owned by that Service too. So deleting
the Service deletes the whole cluster (the garbage collector), and a cluster left behind by a pod that died is found
by its Service alone (labels as a lab Job's: managed-by, the starter pod).

Standard library only at import time (the lab image imports app.execution.lab, which imports this); PyYAML is loaded
when a template is read, in the agent.
"""

from __future__ import annotations

import asyncio
import base64
import copy
import re
from dataclasses import dataclass
from typing import Any, Literal

LabCluster = Literal["", "vcluster"]
# The name the template's objects carry (helm template's release name); replaced by the run's name.
TEMPLATE_NAME = "lab-vc-run"
VCLUSTER_LABEL = "seo-agent/lab-vcluster"
_CLUSTER_TAG_RE = re.compile(r"lab:cluster=(vcluster)\b")
_NAME_RE = re.compile(r"^[a-z0-9]([a-z0-9-]{0,40}[a-z0-9])?$")
_PULL_FAILED = ("ErrImagePull", "ImagePullBackOff", "InvalidImageName", "ErrImageNeverPull")

CORE = "/api/v1"
APPS = "/apis/apps/v1"


def run_cluster(command: str, asked: str = "") -> LabCluster:
    """`vcluster` when a run asks for its own cluster (the fence attribute `cluster="vcluster"`, the API's `cluster`)
    or its command is tagged `lab:cluster=vcluster`; else ""."""
    if asked == "vcluster" or _CLUSTER_TAG_RE.search(command or ""):
        return "vcluster"
    return ""


class VClusterNotStarted(Exception):
    """The run's cluster did not become ready; the message says why, in words."""


@dataclass(frozen=True)
class VClusterTemplate:
    """The rendered chart: the Service (owner) and the objects it owns (config Secret, Deployment)."""

    service: dict[str, Any]
    owned: tuple[tuple[str, str, dict[str, Any]], ...]  # (API path, plural, object)


def load_template(path: str) -> VClusterTemplate:
    """Read the template file: one Service, one Deployment and one Secret named after TEMPLATE_NAME, nothing else."""
    import yaml

    with open(path, encoding="utf-8") as f:
        docs = [d for d in yaml.safe_load_all(f) if d]
    kinds = sorted(str(d.get("kind")) for d in docs)
    if kinds != ["Deployment", "Secret", "Service"]:
        raise ValueError(f"{path}: a vCluster template is one Deployment, one Secret and one Service, not {kinds}")
    by_kind = {d["kind"]: d for d in docs}
    service = by_kind["Service"]
    if (service.get("metadata") or {}).get("name") != TEMPLATE_NAME:
        raise ValueError(f"{path}: the Service must be named {TEMPLATE_NAME} (helm template {TEMPLATE_NAME} …)")
    return VClusterTemplate(service=service, owned=((CORE, "secrets", by_kind["Secret"]), (APPS, "deployments", by_kind["Deployment"])))


def _rename(value: Any, name: str) -> Any:
    """Every string of the object with TEMPLATE_NAME replaced by the run's name (labels, selectors, the config's
    server address, env VCLUSTER_NAME)."""
    if isinstance(value, str):
        return value.replace(TEMPLATE_NAME, name)
    if isinstance(value, list):
        return [_rename(v, name) for v in value]
    if isinstance(value, dict):
        return {_rename(k, name): _rename(v, name) for k, v in value.items()}
    return value


def render(obj: dict[str, Any], name: str, namespace: str, labels: dict[str, str], owner: dict[str, Any] | None = None) -> dict[str, Any]:
    """One template object for this run: renamed, in `namespace`, with the run's labels, owned by `owner` (the
    Service) when given. A Deployment's pods get the labels too, so NetworkPolicies and the leftover sweep see them."""
    if not _NAME_RE.match(name):
        raise ValueError(f"not a valid vCluster name: {name!r}")
    out = _rename(copy.deepcopy(obj), name)
    meta = out.setdefault("metadata", {})
    meta["namespace"] = namespace
    meta["labels"] = {**(meta.get("labels") or {}), **labels}
    for k in ("uid", "resourceVersion", "creationTimestamp", "generateName"):
        meta.pop(k, None)
    if owner is not None:
        om = owner.get("metadata") or {}
        meta["ownerReferences"] = [{"apiVersion": "v1", "kind": "Service", "name": om.get("name"), "uid": om.get("uid")}]
    if out.get("kind") == "Deployment":
        tmeta = out["spec"]["template"].setdefault("metadata", {})
        tmeta["labels"] = {**(tmeta.get("labels") or {}), **labels}
    return out


def kubeconfig_from(secret: dict[str, Any] | None) -> str:
    """The kubeconfig in vCluster's Secret vc-<name> (key `config`), or "" while it is not written yet."""
    raw = ((secret or {}).get("data") or {}).get("config") or ""
    try:
        return base64.b64decode(raw).decode("utf-8") if raw else ""
    except (ValueError, UnicodeDecodeError):
        return ""


def why_not_ready(deployment: dict[str, Any] | None, pods: list[dict[str, Any]]) -> str:
    """A reason to stop waiting now, in words, or "": the quota refused the pod, it cannot be scheduled, or an image
    cannot be pulled. Anything else (pulling, starting) is still worth the wait."""
    for cond in ((deployment or {}).get("status") or {}).get("conditions") or []:
        if cond.get("type") == "ReplicaFailure" and cond.get("status") == "True":
            return f"its control plane pod was refused: {str(cond.get('message') or cond.get('reason') or '')[:200]}"
    for pod in pods:
        status = pod.get("status") or {}
        for cs in [*(status.get("initContainerStatuses") or []), *(status.get("containerStatuses") or [])]:
            waiting = (cs.get("state") or {}).get("waiting") or {}
            if waiting.get("reason") in _PULL_FAILED:
                return f"the node could not pull {cs.get('image') or 'an image'} ({waiting.get('reason')})"
        for cond in status.get("conditions") or []:
            if cond.get("type") == "PodScheduled" and cond.get("status") == "False" and cond.get("reason") == "Unschedulable":
                return f"no node can take its control plane pod ({str(cond.get('message') or '')[:150]})"
    return ""


def _ready(deployment: dict[str, Any] | None) -> bool:
    return int(((deployment or {}).get("status") or {}).get("readyReplicas") or 0) >= 1


async def start(
    kube: Any, template: VClusterTemplate, *, name: str, namespace: str, labels: dict[str, str], timeout_s: float, poll_s: float = 2.0,
) -> str:
    """Make the run's cluster and wait (at most timeout_s) until its control plane is Ready and its kubeconfig is
    written. Returns the kubeconfig. Raises VClusterNotStarted; the caller deletes what was made either way."""
    labels = {**labels, VCLUSTER_LABEL: name}
    service = await kube.create_object(CORE, "services", namespace, render(template.service, name, namespace, labels))
    for api, plural, obj in template.owned:
        await kube.create_object(api, plural, namespace, render(obj, name, namespace, labels, owner=service))
    loop = asyncio.get_running_loop()
    end = loop.time() + timeout_s
    while True:
        deployment = await kube.get_object(APPS, "deployments", namespace, name)
        if _ready(deployment):
            config = kubeconfig_from(await kube.get_object(CORE, "secrets", namespace, f"vc-{name}"))
            if config:
                return config
        else:
            stop = why_not_ready(deployment, await kube.list_objects(CORE, "pods", namespace, f"{VCLUSTER_LABEL}={name}"))
            if stop:
                raise VClusterNotStarted(stop)
        if loop.time() >= end:
            raise VClusterNotStarted(f"its control plane was not ready within {int(timeout_s)} s (SEO_LAB_START_TIMEOUT_SECONDS)")
        await asyncio.sleep(poll_s)


async def delete(kube: Any, namespace: str, name: str) -> None:
    """Delete the run's cluster: its Service, which owns everything else (the garbage collector deletes the rest), and
    the Deployment and config Secret by name too, in case they were made without their owner. A 404 is fine."""
    await kube.delete_object(CORE, "services", namespace, name)
    for api, plural, obj_name in ((APPS, "deployments", name), (CORE, "secrets", f"vc-config-{name}")):
        try:
            await kube.delete_object(api, plural, namespace, obj_name)
        except Exception:  # noqa: S110 - the Service's garbage collection deletes it anyway
            pass
