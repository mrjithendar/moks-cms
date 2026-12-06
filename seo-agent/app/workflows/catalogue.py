"""The workflow definitions declared in code (app/workflows/definition.py). A flow in app/flows SPECS that is not here
runs with the defaults: version "1", never retried, the admin's time limit, no limit of its own on runs at once, the
Job template's resources and every credential the template mounts. That is exactly how every flow ran before D-176.

To add a workflow: write its flow (app/flows/), add it to SPECS, then declare it here when it needs anything other than
the defaults: a version (bump it when its steps or outputs change meaning), an output model, `retry=RetryPolicy(
retryable=True)` once every step is safe to run twice, event triggers (`after=`) for what it waits for. The registry
checks the result when the service starts (registry.py)."""

from __future__ import annotations

from ..flows.jobs import JOB_FLOW_CLASSES
from ..flows.queue import QUEUE_FLOW_CLASSES
from .definition import WorkflowDefinition

# Flows whose steps only call the web app's own jobs (D-170 SEO jobs, D-171 queued work) or its backups (D-108): no
# model, no moks-rag. Their pods get neither credential (least privilege, docs/seo/EXECUTION.md "Credentials").
_WEB_JOB_FLOWS = sorted({*JOB_FLOW_CLASSES, *QUEUE_FLOW_CLASSES, "backup_flow"})

DECLARED: tuple[WorkflowDefinition, ...] = tuple(
    WorkflowDefinition(name, description="Runs the web app's own job: no model, no moks-rag.", credentials=frozenset()) for name in _WEB_JOB_FLOWS
)
