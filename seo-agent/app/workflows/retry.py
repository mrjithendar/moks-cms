"""Retries: how many attempts a run gets, and how long it waits before the next one.

The numbers are the admin's (Agent limits → Automatic retries, First retry after, Longest wait between retries). With
"Automatic retries" 0, the default, no run is retried, as before D-176. A flow is retried only if its definition says
it is safe to run again from the beginning (RetryPolicy.retryable); its code may cap the attempts lower.

The attempt count is fixed when the run is recorded (seo_flow_runs.max_attempts), so a setting changed later applies to
new runs, and the record always says "attempt 2 of 3" truthfully."""

from __future__ import annotations

import random
from collections.abc import Callable
from typing import Any

from .definition import WorkflowDefinition

# The jitter spreads runs that failed together (a database restart) so their retries do not all start at once.
JITTER = 0.2


def max_attempts(wf: WorkflowDefinition, settings: Any) -> int:
    if not wf.retry.retryable:
        return 1
    attempts = 1 + max(0, int(getattr(settings, "flow_retry_attempts", 0) or 0))
    if wf.retry.max_attempts:
        attempts = min(attempts, max(1, wf.retry.max_attempts))
    return attempts


def should_retry(wf: WorkflowDefinition, error_type: str, attempt: int, attempts: int) -> bool:
    return wf.retry.retryable and error_type in wf.retry.on and attempt < attempts


def backoff_s(attempt: int, settings: Any, rand: Callable[[], float] = random.random) -> float:
    """Seconds before the attempt after `attempt` (1 = the first attempt failed): base · 2^(attempt-1), at most the
    longest wait, ±JITTER."""
    base = max(1.0, float(getattr(settings, "flow_retry_backoff_s", 60) or 60))
    longest = max(base, float(getattr(settings, "flow_retry_backoff_max_s", 3600) or 3600))
    delay = min(longest, base * (2 ** max(0, attempt - 1)))
    return round(min(longest, delay * (1 - JITTER + 2 * JITTER * rand())), 3)
