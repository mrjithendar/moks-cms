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


def _draft_ids(run: Mapping[str, Any]) -> dict[str, Any]:
    i = run.get("inputs") or {}
    return {k: i[k] for k in ("calendar_id", "draft_id", "article_id") if i.get(k)}


def _after_research(run: Mapping[str, Any]) -> dict[str, Any] | None:
    """draft_topic_flow writes only from a complete brief (an insufficient one stopped the item already)."""
    out = run.get("outputs") or {}
    if out.get("outcome") != "research_complete":
        return None
    rid = (out.get("result") or {}).get("research_id")
    fb = (run.get("inputs") or {}).get("feedback")  # D-197: Improve / Regenerate: the writer revises the current draft
    return {**_draft_ids(run), **({"research_id": rid} if rid else {}), **({"feedback": fb} if fb else {})}


def _after_draft(run: Mapping[str, Any]) -> dict[str, Any] | None:
    """add_images_to_draft_flow once the draft is saved into its post."""
    return _draft_ids(run) if (run.get("outputs") or {}).get("outcome") == "draft_ready" else None


# Research-first drafting (D-179). Each one starts the next; none is retried automatically: research and writing call
# a model (a second attempt costs again), and the images flow starts image jobs. Generate draft starts the chain again.
_RESEARCH_DRAFTING = (
    WorkflowDefinition(
        "content_research_agent_flow",
        version="2",  # D-197: feedback
        description="Researches a calendar topic and stores a research brief; writes no article.",
        credentials=frozenset({"llm", "rag"}),
    ),
    WorkflowDefinition(
        "draft_topic_flow",
        version="2",  # D-197: feedback revises the current draft
        description="Writes a calendar article from its research brief and saves it into the item's draft post.",
        credentials=frozenset({"llm"}),  # the writer reads the brief and the site through the web app, not moks-rag
        after=(EventTrigger("content_research_agent_flow", inputs=_after_research),),
    ),
    WorkflowDefinition(
        "add_images_to_draft_flow",
        version="1",
        description="Plans and makes the images of a drafted article through the web app's image generation; no model call of its own.",
        credentials=frozenset(),
        after=(EventTrigger("draft_topic_flow", inputs=_after_draft),),
    ),
)

DECLARED: tuple[WorkflowDefinition, ...] = (
    *(WorkflowDefinition(name, description="Runs the web app's own job: no model, no moks-rag.", credentials=frozenset()) for name in _WEB_JOB_FLOWS),
    *_RESEARCH_DRAFTING,
)


# --- Editorial topic flows (D-178) ----------------------------------------------------------------------------------
# find_content_topics_flow (every hour) → validate_calendar_topic_flow → schedule_topic_flow. Each event carries no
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


def schedule_after_discovery(run: Mapping[str, Any]) -> dict[str, Any] | None:
    """Scheduling also starts after a discovery run that left nothing to validate but valid topics waiting for a date
    (Phase 5): the valid backlog is reconsidered every hour, not only after a validation run. The web app reports none
    while a schedule run holds claims, and the engine keeps one run per flow, so runs never pile up."""
    res = _result(run)
    if int(res.get("pending_validation") or 0) > 0:
        return None
    return {} if int(res.get("valid_waiting") or 0) > 0 else None


EDITORIAL_TOPIC_FLOWS: tuple[WorkflowDefinition, ...] = (
    WorkflowDefinition(
        "find_content_topics_flow",
        description="Topic discovery, every hour: each source on its own rate limit; ingestion is idempotent per source item.",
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
        after=(
            EventTrigger(on="validate_calendar_topic_flow", when=frozenset({"succeeded"}), inputs=schedule_after_validation),
            EventTrigger(on="find_content_topics_flow", when=frozenset({"succeeded"}), inputs=schedule_after_discovery),
        ),
    ),
)

DECLARED = (*DECLARED, *EDITORIAL_TOPIC_FLOWS)


def _reverified_posts(_inputs: Mapping[str, Any], outputs: Mapping[str, Any]) -> dict[str, list[str]]:
    res = outputs.get("result") if isinstance(outputs, Mapping) else None
    ids = res.get("post_ids") if isinstance(res, Mapping) else None
    return {"article_ids": [str(i) for i in ids or []]}


# D-291 (KAN-131): weekly lab re-verification of published posts. One run at a time (it takes the posts one by one);
# no model and no moks-rag: it only asks the web app and the lab. Not retried: a post it claimed is let go when the run
# ends without a report, and the next run takes it.
DECLARED = (
    *DECLARED,
    WorkflowDefinition(
        "reverify_published_flow",
        description="Runs a published post's lab-verified commands again, one post at a time, spread across the week. No model, no moks-rag.",
        max_concurrent=1,
        credentials=frozenset(),
        subjects=_reverified_posts,
    ),
)
