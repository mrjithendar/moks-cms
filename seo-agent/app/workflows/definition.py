"""What a workflow declares (app/workflows/__init__.py). Plain frozen dataclasses: the registry checks them, the run
manager (app/runs.py) and the execution manager (app/execution/) read them.

No number here is a policy decision: a definition that leaves a field empty gets the admin's setting (time limit,
retries, backoff) or the Job template's value (resources), so a declared number is only ever a cap the flow's own code
needs, never a budget."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

from pydantic import BaseModel, ConfigDict

# How a run ended without succeeding (seo_flow_runs.error_type). The retry policy names the ones that may be retried.
ERROR_TYPES = ("error", "outcome", "timeout", "lost", "cancelled", "budget", "output", "needs_reconciliation")
# A step raised, its pod was lost (killed, evicted, out of memory, node gone), or a time limit was reached: the kinds of
# failure a second attempt can fix. "outcome" (the flow ran and reported a failed result) is not retried by default.
RETRY_ON_DEFAULT = frozenset({"error", "lost", "timeout"})
# Statuses a run can end with (app/runs.py TERMINAL) that an event trigger may wait for.
END_STATUSES = frozenset({"succeeded", "failed", "timed_out", "cancelled", "paused_budget"})
# Credential groups a run pod can be given (app/execution/jobs.py CREDENTIAL_KEYS says which Secret keys each is).
CREDENTIALS = frozenset({"llm", "rag"})


@dataclass(frozen=True)
class RetryPolicy:
    """`retryable`: the flow is safe to run again from its first step (every step idempotent). Only then does the admin's
    "Automatic retries" setting apply to it. `max_attempts` caps the attempts in code (None: the setting decides)."""

    retryable: bool = False
    on: frozenset[str] = RETRY_ON_DEFAULT
    max_attempts: int | None = None


@dataclass(frozen=True)
class Resources:
    """Requests and limits for the run pod's `flow` container. Empty: the Job template's."""

    cpu_request: str | None = None
    memory_request: str | None = None
    cpu_limit: str | None = None
    memory_limit: str | None = None

    def as_k8s(self) -> dict[str, dict[str, str]]:
        out: dict[str, dict[str, str]] = {}
        for kind, cpu, memory in (("requests", self.cpu_request, self.memory_request), ("limits", self.cpu_limit, self.memory_limit)):
            values = {k: v for k, v in (("cpu", cpu), ("memory", memory)) if v}
            if values:
                out[kind] = values
        return out


def _no_inputs(_run: Mapping[str, Any]) -> dict[str, Any] | None:
    return {}


@dataclass(frozen=True)
class EventTrigger:
    """Start this workflow when a run of `on` ends with one of `when`. `inputs` turns the ended run (its view: inputs,
    outputs, topic_ids, article_ids, …) into this workflow's inputs; None from it means there is nothing to do."""

    on: str
    when: frozenset[str] = frozenset({"succeeded"})
    inputs: Callable[[Mapping[str, Any]], dict[str, Any] | None] = _no_inputs


class RunOutputs(BaseModel):
    """The outputs every run records (app/runs.py _OUTPUT_KEYS): the schema of a workflow that declares none."""

    model_config = ConfigDict(extra="allow")
    outcome: str | None = None
    draft_id: str | None = None
    article_id: str | None = None
    errors: list[str] | None = None


@dataclass(frozen=True)
class WorkflowDefinition:
    name: str
    version: str = "1"
    description: str = ""
    # Checked against the run's outputs when it succeeds: a run whose outputs do not fit fails (error_type "output").
    output_model: type[BaseModel] | None = None
    retry: RetryPolicy = field(default_factory=RetryPolicy)
    timeout_s: int | None = None  # None: Agent limits → Flow run time limit
    max_concurrent: int | None = None  # runs of this workflow at once, all targets; None: no limit of its own
    resources: Resources | None = None
    # None: every credential the Job template mounts. A set: only those groups (CREDENTIALS); the database, the web
    # app's callback token and the settings key are always mounted.
    credentials: frozenset[str] | None = None
    # (inputs, outputs) → {"topic_ids": [...], "calendar_ids": [...], "article_ids": [...]}; None: the common input and
    # output keys (registry.py TOPIC_KEYS, CALENDAR_KEYS, ARTICLE_KEYS).
    subjects: Callable[[Mapping[str, Any], Mapping[str, Any]], Mapping[str, list[str]]] | None = None
    after: tuple[EventTrigger, ...] = ()
