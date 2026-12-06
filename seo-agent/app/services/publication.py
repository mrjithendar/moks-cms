"""Calendar publication (D-181): the web app's publication tick starts publish_flow for one publication attempt.

Called only by POST /editorial/publications/{id}/start (service token, the web app). The run gets trigger
"publication" and the attempt as its only input; it publishes nothing by itself: its claim and its publish are callbacks
in which the web app checks the post's eligibility again (validated topic, complete article, checks, visual audit, a
person's approval, a confirmed schedule, no other publication). Nothing else may start it with this trigger: the
generic kickoff accepts only "cron" and "manual", MCP tools cannot reach this module, and check_kickoff refuses
"publication" for any other flow.
"""

from __future__ import annotations

from typing import Any

from ..runs import FlowRunner
from .review import check_uuid


async def start(runner: FlowRunner, publication_id: str, *, correlation_id: str | None = None, trace_parent: str | None = None) -> dict[str, Any]:
    pid = check_uuid(publication_id, "publication id")
    # One run per attempt: the same start again (a retried request) returns the run it made.
    return await runner.kickoff("publish_flow", {"publication_id": pid}, triggered_by="publication", actor="editorial publication tick", correlation_id=correlation_id, idempotency_key=f"publication:{pid}", trace_parent=trace_parent)
