"""KAN-206 (D-411): what kind of failure ended an attempt, and whether an external effect may have happened.

Three kinds, decided by code from the exception (never by a model):

- **transient**: nothing happened outside and trying again later can succeed: a provider throttled (429), answered 5xx
  or 408, the connection broke or a request timed out *before* any side effect of the stage started, or a provider's
  circuit is open (no request was sent).
- **terminal**: trying again gives the same answer: invalid inputs or outputs, a 4xx refusal (auth, permission, not
  found, bad request), a budget refusal, a policy denial, a cancellation or an emergency stop, a used-up retry budget.
- **ambiguous**: a side effect (a draft save, an upload, a publication, a Lab callback) had started and the stage ended
  without hearing whether it committed: a timeout, a lost pod or a 5xx while the effect was in flight. Never retried
  automatically: the effect is first reconciled by its idempotency key (app/workflows/stages.py reconcile), and only then
  is the run resumed or handed to a person (error_type needs_reconciliation).

Side effects are declared by the flow's code around the call that makes them (`side_effect`). The marker is kept per run
in this process (a dict, so a CrewAI step running in another task still sees it) and, through the stage ledger, in the
database as a `started` checkpoint, so a restarted agent knows the effect was in flight when the process died.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass

TRANSIENT = "transient"
TERMINAL = "terminal"
AMBIGUOUS = "ambiguous"
KINDS = (TRANSIENT, TERMINAL, AMBIGUOUS)
# seo_flow_runs.error_type of a run that ended with an effect nobody could confirm or rule out (no CHECK on the column).
NEEDS_RECONCILIATION = "needs_reconciliation"
# The run-level error types (app/workflows/definition.py ERROR_TYPES) and what they are when no exception is at hand.
_TERMINAL_TYPES = frozenset({"budget", "output", "cancelled", "outcome", "terminal", NEEDS_RECONCILIATION})
_TRANSIENT_TYPES = frozenset({"error", "lost", "timeout"})
# HTTP statuses that mean "not processed, try later" vs "processed or refused for good".
THROTTLED = frozenset({429})
SERVER_SIDE = frozenset({408, 409, 500, 502, 503, 504})


class CircuitOpen(Exception):
    """A provider's circuit is open (app/workflows/circuit.py): the call was not sent. Transient for the run."""

    def __init__(self, provider: str, retry_in_s: float):
        super().__init__(f"the circuit for {provider} is open after repeated failures; next probe in {retry_in_s:.0f}s")
        self.provider, self.retry_in_s = provider, retry_in_s


class RetryBudgetExhausted(Exception):
    """The run used up its budget of automatic retries (app/workflows/circuit.py RetryBudget). Terminal."""


@dataclass(frozen=True)
class Effect:
    kind: str  # draft | upload | publish | lab_callback | … (free text, low cardinality)
    key: str  # its idempotency key: the same key must never produce the effect twice


# run id → the effects started and not yet confirmed in this process.
_IN_FLIGHT: dict[str, list[Effect]] = {}


def in_flight(run_id: str | None) -> list[Effect]:
    return list(_IN_FLIGHT.get(run_id or "", ()))


def clear(run_id: str) -> None:
    _IN_FLIGHT.pop(run_id, None)


@asynccontextmanager
async def side_effect(run_id: str, kind: str, key: str) -> AsyncIterator[Effect]:
    """Marks an effect in flight for the duration of the call that makes it. When the block returns, the effect is
    confirmed and unmarked; when it raises, the marker stays, so the run's end is classified ambiguous."""
    eff = Effect(kind, key)
    _IN_FLIGHT.setdefault(run_id, []).append(eff)
    yield eff
    left = [e for e in _IN_FLIGHT.get(run_id, []) if e != eff]
    if left:
        _IN_FLIGHT[run_id] = left
    else:
        _IN_FLIGHT.pop(run_id, None)


def _status_of(e: BaseException) -> int | None:
    status = getattr(e, "status", None)
    return status if isinstance(status, int) else None


def classify(e: BaseException | None, *, error_type: str | None = None, effect_in_flight: bool = False) -> str:
    """The kind of an attempt's failure. `effect_in_flight`: a side effect had started and was not confirmed."""
    from ..llm import BudgetExceeded, InvalidOutput, Refused

    if e is None:
        if error_type in _TERMINAL_TYPES:
            return TERMINAL
        if error_type in _TRANSIENT_TYPES or error_type is None:
            return AMBIGUOUS if effect_in_flight else TRANSIENT
        return TERMINAL
    if isinstance(e, CircuitOpen):
        return TRANSIENT  # nothing was sent
    if isinstance(e, (RetryBudgetExhausted, BudgetExceeded, Refused, InvalidOutput, PermissionError, asyncio.CancelledError)):
        return TERMINAL
    if type(e).__name__ in ("EmergencyStop", "ValidationError", "RunError"):
        return TERMINAL
    status = _status_of(e)
    if status is not None:
        if status in THROTTLED:
            return TRANSIENT  # refused before processing: no effect happened, even mid-effect
        if status in SERVER_SIDE:
            return AMBIGUOUS if effect_in_flight else TRANSIENT
        if 400 <= status < 500:
            return TERMINAL
    code = getattr(e, "code", None)
    if code in ("timeout", "connection") or isinstance(e, (TimeoutError, ConnectionError)):
        return AMBIGUOUS if effect_in_flight else TRANSIENT
    try:
        import httpx

        if isinstance(e, httpx.TransportError):
            return AMBIGUOUS if effect_in_flight else TRANSIENT
    except ImportError:  # pragma: no cover - httpx ships with the agent
        pass
    if isinstance(e, (ValueError, TypeError, KeyError)):
        return TERMINAL
    if code == "retry_budget_exhausted":
        return TERMINAL
    # Anything else (a step raised): before D-411 it was retried for a retryable workflow; it still is, unless an
    # effect was in flight.
    return AMBIGUOUS if effect_in_flight else TRANSIENT
