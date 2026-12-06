"""The workflow definitions declared in code (app/workflows/definition.py). A flow in app/flows SPECS that is not here
runs with the defaults: version "1", never retried, the admin's time limit, no limit of its own on runs at once, the
Job template's resources and every credential the template mounts. That is exactly how every flow ran before D-176.

To add a workflow: write its flow (app/flows/), add it to SPECS, then declare it here when it needs anything other than
the defaults: a version (bump it when its steps or outputs change meaning), an output model, `retry=RetryPolicy(
retryable=True)` once every step is safe to run twice, event triggers (`after=`) for what it waits for. The registry
checks the result when the service starts (registry.py)."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from ..flows.jobs import JOB_FLOW_CLASSES
from ..flows.queue import QUEUE_FLOW_CLASSES
from .definition import EventTrigger, RetryPolicy, WorkflowDefinition

# Flows whose steps only call the web app's own jobs (D-170 SEO jobs, D-171 queued work) or its backups (D-108): no
# model, no moks-rag. Their pods get neither credential (least privilege, docs/seo/EXECUTION.md "Credentials").
_WEB_JOB_FLOWS = sorted({*JOB_FLOW_CLASSES, *QUEUE_FLOW_CLASSES, "backup_flow"})

DECLARED: tuple[WorkflowDefinition, ...] = tuple(
    WorkflowDefinition(name, description="Runs the web app's own job: no model, no moks-rag.", credentials=frozenset()) for name in _WEB_JOB_FLOWS
)


# --- Editorial topic flows (D-178) ----------------------------------------------------------------------------------
# find_content_topics_flow (every minute) → validate_calendar_topic_flow → schedule_topic_flow. Each event carries no
# inputs: the next flow claims its own work from the web app. "Nothing to do" (None) when the run that ended left
# nothing waiting: the web app reports no pending topic while a validation run holds claims, so at most one validation
# run waits behind the one that is going.


def _result(run: Mapping[str, Any]) -> Mapping[str, Any]:
    out = run.get("outputs") or {}
    res = out.get("result") if isinstance(out, Mapping) else None
    return res if isinstance(res, Mapping) else {}


def validate_after_discovery(run: Mapping[str, Any]) -> dict[str, Any] | None:
    """Validation starts when the discovery run left topics waiting (new ones, or unprocessed ones to recover)."""
    return {} if int(_result(run).get("pending_validation") or 0) > 0 else None


def schedule_after_validation(run: Mapping[str, Any]) -> dict[str, Any] | None:
    """Scheduling starts when valid topics wait for a date; a person's Validate of some topics never schedules by itself."""
    if (run.get("inputs") or {}).get("candidate_ids"):
        return None
    return {} if int(_result(run).get("valid_waiting") or 0) > 0 else None


EDITORIAL_TOPIC_FLOWS: tuple[WorkflowDefinition, ...] = (
    WorkflowDefinition(
        "find_content_topics_flow",
        description="Topic discovery, every minute: each source on its own rate limit; ingestion is idempotent per source item.",
        retry=RetryPolicy(retryable=True),
    ),
    WorkflowDefinition(
        "validate_calendar_topic_flow",
        description="The Editorial Strategist validates new and recoverable topics, claimed atomically.",
        after=(EventTrigger(on="find_content_topics_flow", when=frozenset({"succeeded"}), inputs=validate_after_discovery),),
    ),
    WorkflowDefinition(
        "schedule_topic_flow",
        description="Deterministic ranking; at most five valid topics claimed and given calendar dates. No model, no moks-rag.",
        retry=RetryPolicy(retryable=True),
        credentials=frozenset(),
        after=(EventTrigger(on="validate_calendar_topic_flow", when=frozenset({"succeeded"}), inputs=schedule_after_validation),),
    ),
)

DECLARED = (*DECLARED, *EDITORIAL_TOPIC_FLOWS)

