"""The Job of one flow run, and what a Job's and its pod's status mean.

The deployment owns the pod: image, resources, volumes, Secrets, security context, labels its NetworkPolicies select
(a Job template file, FLOW_JOB_TEMPLATE, with a container named "flow"). The manager adds what belongs to the run: the
name, the run's ids, the time limits, its own build wherever the image says {build}, and the agent's configuration (FLOW_ENV_DIR, the same ConfigMap the agent reads,
mounted as files). Inputs are never put in the pod spec: the pod reads them from the run's row.

Fixed whatever the template says: one pod, never restarted or retried, and no Kubernetes API token in it."""

from __future__ import annotations

import copy
import os
import re
from datetime import datetime
from typing import Any

import yaml

MANAGED_BY = "app.kubernetes.io/managed-by"
MANAGER = "seo-agent-manager"
RUN_LABEL = "seo-agent/run-id"
FLOW_LABEL = "seo-agent/flow"
CONTAINER = "flow"
ENV_NAME = re.compile(r"[A-Z][A-Z0-9_]{0,99}")
# A Job name may have 63 characters, and its pod's adds "-xxxxx": this long, the pod's name still fits in 63.
NAME_MAX = 57


class TemplateError(Exception):
    pass


def selector() -> str:
    return f"{MANAGED_BY}={MANAGER}"


def job_name(flow: str, run_number: int | None, run_id: str) -> str:
    """<flow>-<run number>, so a pod says which run it is: run #12 of backup_flow is Job backup-flow-12 (Kubernetes names
    take no underscore). The database numbers each flow's runs (migration 0036), so one run has one name, and asking for
    it twice can never make a second Job (the API answers 409). A run without a number is named after its id."""
    if not run_number:
        return f"flow-{run_id}"
    number = f"-{run_number}"
    name = re.sub(r"[^a-z0-9-]", "-", flow.lower())[: NAME_MAX - len(number)].strip("-")
    return f"{name or 'flow'}{number}"


def load_template(path: str) -> dict[str, Any]:
    try:
        with open(path, encoding="utf-8") as f:
            template = yaml.safe_load(f)
        containers = template["spec"]["template"]["spec"]["containers"]
        if not any(c.get("name") == CONTAINER for c in containers):
            raise TemplateError(f'{path}: no container named "{CONTAINER}"')
    except (OSError, yaml.YAMLError, KeyError, TypeError, AttributeError) as e:
        raise TemplateError(f"{path or 'FLOW_JOB_TEMPLATE'}: not a Job template ({type(e).__name__})") from e
    return template


def config_env(directory: str) -> dict[str, str]:
    """A mounted ConfigMap as environment variables: one file per name. "" or a missing folder: none."""
    out: dict[str, str] = {}
    if directory and os.path.isdir(directory):
        for name in sorted(os.listdir(directory)):
            path = os.path.join(directory, name)
            if ENV_NAME.fullmatch(name) and os.path.isfile(path):
                with open(path, encoding="utf-8") as f:
                    out[name] = f.read()
    return out


def build_job(template: dict[str, Any], *, run_id: str, flow: str, run_number: int | None = None, namespace: str, env: dict[str, str], deadline_s: int, ttl_s: int, build: str) -> dict[str, Any]:
    job = copy.deepcopy(template)
    labels = {MANAGED_BY: MANAGER, RUN_LABEL: run_id, FLOW_LABEL: flow}
    job["apiVersion"], job["kind"] = "batch/v1", "Job"
    meta = job.setdefault("metadata", {})
    meta.pop("generateName", None)
    meta.update({"name": job_name(flow, run_number, run_id), "namespace": namespace, "labels": {**(meta.get("labels") or {}), **labels}})
    spec = job["spec"]
    spec.update({"parallelism": 1, "completions": 1, "backoffLimit": 0, "activeDeadlineSeconds": deadline_s, "ttlSecondsAfterFinished": ttl_s})
    pod = spec["template"]
    pod_meta = pod.setdefault("metadata", {})
    pod_meta["labels"] = {**(pod_meta.get("labels") or {}), **labels}
    pod_spec = pod["spec"]
    pod_spec.update({"restartPolicy": "Never", "automountServiceAccountToken": False})
    for c in pod_spec["containers"]:
        if c.get("name") != CONTAINER:
            continue
        # A tag like "sha-{build}" runs the release the manager runs, not whatever was pushed since: a release reaches
        # the run pods when it reaches the service, the web app and the database.
        if "image" in c:
            c["image"] = str(c["image"]).replace("{build}", build)
        merged = {k: {"name": k, "value": v} for k, v in env.items()}  # the agent's configuration…
        merged.update({e["name"]: e for e in c.get("env") or []})  # …which the template may override…
        merged.update({"RUN_ID": {"name": "RUN_ID", "value": run_id}, "RUN_FLOW": {"name": "RUN_FLOW", "value": flow}})
        c["env"] = list(merged.values())
    return job


def _when(value: Any) -> datetime | None:
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None


def run_id_of(job: dict[str, Any]) -> str:
    return str(((job.get("metadata") or {}).get("labels") or {}).get(RUN_LABEL) or "")


def job_state(job: dict[str, Any]) -> tuple[str, str, datetime | None]:
    """("active" | "succeeded" | "failed", why it failed, when it finished)."""
    status = job.get("status") or {}
    for c in status.get("conditions") or []:
        if c.get("status") != "True":
            continue
        if c.get("type") == "Complete":
            return "succeeded", "", _when(status.get("completionTime") or c.get("lastTransitionTime"))
        if c.get("type") == "Failed":
            return "failed", str(c.get("reason") or ""), _when(c.get("lastTransitionTime"))
    return "active", "", None


def why_failed(job_reason: str, pods: list[dict[str, Any]]) -> str:
    """One sentence for the run's error, from the Job's reason and, while it still exists, its pod."""
    for pod in pods:
        status = pod.get("status") or {}
        for c in status.get("containerStatuses") or []:
            if c.get("name") != CONTAINER:
                continue
            state = c.get("state") or {}
            ended, waiting = state.get("terminated") or {}, state.get("waiting") or {}
            if ended.get("reason") == "OOMKilled":
                return "its pod ran out of memory (OOMKilled)"
            if waiting.get("reason") and waiting.get("reason") != "ContainerCreating":
                return f"its pod could not start: {waiting['reason']} {str(waiting.get('message') or '')[:200]}".strip()
            if ended and job_reason != "DeadlineExceeded":
                return f"its pod exited with code {ended.get('exitCode')} ({ended.get('reason') or 'Error'}) before it recorded a result"
        if status.get("reason") == "Evicted":
            return f"its pod was evicted: {str(status.get('message') or '')[:200]}"
        for c in status.get("conditions") or []:
            if c.get("type") == "PodScheduled" and c.get("status") == "False":
                return f"no node had room for its pod: {str(c.get('message') or c.get('reason') or '')[:200]}"
    if job_reason == "DeadlineExceeded":
        return "its pod reached the time limit before the run ended (or never started)"
    return f"its pod failed before it recorded a result ({job_reason or 'no reason given'})"
