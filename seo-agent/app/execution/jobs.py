"""The Job of one flow run, and what a Job's and its pod's status mean.

The deployment owns the pod: image, resources, volumes, Secrets, security context, labels its NetworkPolicies select
(a Job template file, FLOW_JOB_TEMPLATE, with a container named "flow"). The manager adds what belongs to the run: the
name, the run's ids, the time limits, its own build wherever the image says {build}, and the agent's configuration (FLOW_ENV_DIR, the same ConfigMap the agent reads,
mounted as files). Inputs are never put in the pod spec: the pod reads them from the run's row.

Per workflow (D-176, app/workflows/): its time limit (the Job's deadline), its resources (over the template's), its
credentials (a workflow that declares which it needs gets only those keys of the template's projected Secrets), and the
run's metadata as labels and annotations: attempt, trigger, workflow version, correlation id. Each attempt of a run is a
Job of its own: attempt 1 is `<flow>-<number>`, attempt 2 `<flow>-<number>-retry1`, and so on.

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
ATTEMPT_LABEL = "seo-agent/attempt"
TRIGGER_LABEL = "seo-agent/trigger"
VERSION_ANNOTATION = "seo-agent/workflow-version"
CORRELATION_ANNOTATION = "seo-agent/correlation-id"
NUMBER_ANNOTATION = "seo-agent/run-number"
# The Secret keys (file names in the run pod's projected volume) of each credential group a workflow may leave out
# (app/workflows/definition.py CREDENTIALS). Everything else the template mounts (the database, the web app's callback
# token, the settings key) every run needs.
CREDENTIAL_KEYS = {"llm": frozenset({"LITELLM_API_KEY"}), "rag": frozenset({"RAG_API_URL", "RAG_BEARER_TOKEN"})}
LABEL_VALUE = re.compile(r"[^A-Za-z0-9_.-]")
# The Job reached its deadline with no more specific cause (the pod ran): the run is recorded timed_out (D-176).
DEADLINE_ERROR = "its pod reached the time limit before the run ended (or never started)"
CONTAINER = "flow"
ENV_NAME = re.compile(r"[A-Z][A-Z0-9_]{0,99}")
# A Job name may have 63 characters, and its pod's adds "-xxxxx": this long, the pod's name still fits in 63.
NAME_MAX = 57


class TemplateError(Exception):
    pass


def selector() -> str:
    return f"{MANAGED_BY}={MANAGER}"


def job_name(flow: str, run_number: int | None, run_id: str, attempt: int = 1) -> str:
    """<flow>-<run number>, so a pod says which run it is: run #12 of backup_flow is Job backup-flow-12 (Kubernetes names
    take no underscore). The database numbers each flow's runs (migration 0036), so one run has one name, and asking for
    it twice can never make a second Job (the API answers 409). A run without a number is named after its id. A retry
    is a Job of its own: the second attempt of run #12 is backup-flow-12-retry1."""
    again = f"-retry{attempt - 1}" if attempt > 1 else ""
    if not run_number:
        return f"flow-{run_id}{again}"
    number = f"-{run_number}{again}"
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


def label_value(value: str) -> str:
    return LABEL_VALUE.sub("-", value)[:63].strip("-_.")


def attempt_of(job: dict[str, Any]) -> int:
    """The attempt a Job runs (its label; a Job made before D-176 has none: attempt 1)."""
    try:
        return int(((job.get("metadata") or {}).get("labels") or {}).get(ATTEMPT_LABEL) or 1)
    except ValueError:
        return 1


def withhold(pod_spec: dict[str, Any], credentials: frozenset[str] | None) -> set[str]:
    """Removes from the pod's projected Secret volumes the keys of every credential group not in `credentials` (None:
    keep all). A Secret source left with no keys is removed. Returns the keys withheld."""
    if credentials is None:
        return set()
    drop = set().union(*(keys for group, keys in CREDENTIAL_KEYS.items() if group not in credentials))
    for volume in pod_spec.get("volumes") or []:
        projected = volume.get("projected")
        if not isinstance(projected, dict):
            continue
        kept = []
        for source in projected.get("sources") or []:
            secret = source.get("secret") if isinstance(source, dict) else None
            if isinstance(secret, dict) and secret.get("items"):
                items = [i for i in secret["items"] if str(i.get("path") or i.get("key")) not in drop]
                if not items:
                    continue
                secret["items"] = items
            kept.append(source)
        projected["sources"] = kept
    return drop


def build_job(
    template: dict[str, Any],
    *,
    run_id: str,
    flow: str,
    run_number: int | None = None,
    namespace: str,
    env: dict[str, str],
    deadline_s: int,
    ttl_s: int,
    build: str,
    attempt: int = 1,
    triggered_by: str | None = None,
    version: str | None = None,
    correlation_id: str | None = None,
    resources: dict[str, dict[str, str]] | None = None,
    credentials: frozenset[str] | None = None,
) -> dict[str, Any]:
    job = copy.deepcopy(template)
    labels = {MANAGED_BY: MANAGER, RUN_LABEL: run_id, FLOW_LABEL: flow, ATTEMPT_LABEL: str(attempt)}
    if triggered_by:
        labels[TRIGGER_LABEL] = label_value(triggered_by)
    annotations = {k: str(v)[:500] for k, v in ((VERSION_ANNOTATION, version), (CORRELATION_ANNOTATION, correlation_id), (NUMBER_ANNOTATION, run_number)) if v}
    job["apiVersion"], job["kind"] = "batch/v1", "Job"
    meta = job.setdefault("metadata", {})
    meta.pop("generateName", None)
    meta.update({"name": job_name(flow, run_number, run_id, attempt), "namespace": namespace, "labels": {**(meta.get("labels") or {}), **labels}})
    if annotations:
        meta["annotations"] = {**(meta.get("annotations") or {}), **annotations}
    spec = job["spec"]
    spec.update({"parallelism": 1, "completions": 1, "backoffLimit": 0, "activeDeadlineSeconds": deadline_s, "ttlSecondsAfterFinished": ttl_s})
    pod = spec["template"]
    pod_meta = pod.setdefault("metadata", {})
    pod_meta["labels"] = {**(pod_meta.get("labels") or {}), **labels}
    if annotations:
        pod_meta["annotations"] = {**(pod_meta.get("annotations") or {}), **annotations}
    pod_spec = pod["spec"]
    pod_spec.update({"restartPolicy": "Never", "automountServiceAccountToken": False})
    withheld = withhold(pod_spec, credentials)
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
        c["env"] = [e for name, e in merged.items() if name not in withheld]
        if resources:  # the workflow's own requests and limits over the template's
            current = c.setdefault("resources", {})
            for kind, values in resources.items():
                current[kind] = {**(current.get(kind) or {}), **values}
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
        return DEADLINE_ERROR
    return f"its pod failed before it recorded a result ({job_reason or 'no reason given'})"
