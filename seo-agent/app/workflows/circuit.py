"""KAN-206 (D-411): provider circuit breakers, approved failover and the per-run retry budget for model calls.

- **Circuit breaker per provider** (a LiteLLM model alias is the provider here: LiteLLM picks the real provider behind
  it, so a broken provider shows up as one alias failing). closed → open after `failures` transient failures within
  `window_s`; while open, calls to that alias fail fast with CircuitOpen (no request sent), so a provider outage does not
  hold every run for its whole timeout and retries; after `cooldown_s` one probe is let through (half-open): success
  closes it, failure opens it again for another cooldown. Each alias has its own circuit: other aliases, and so other
  flows, carry on. Off unless LLM_CIRCUIT_BREAKER=true.
- **Approved failover**: only to an alias named for it in LLM_FAILOVER (`from=to,from2=to2`), never to a guess. Used
  only while the first alias's circuit is open and the second's is not; every failover is logged and counted, and the
  run records it (seo_flow_runs.definition → llm_failover). Empty by default: no failover at all.
- **Retry budget per run**: the gateway's own retries of throttled or failed calls draw from one budget per flow run
  (LLM_RETRY_BUDGET_PER_RUN, 0 = unlimited as before). Once it is used up, a failing call is not retried again and the
  step fails with RetryBudgetExhausted, a terminal failure: a run cannot spend hours retrying a throttled provider.

Backoff between the gateway's retries is exponential, capped and jittered (`jittered_backoff`).
"""

from __future__ import annotations

import random
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from .. import metrics
from .failures import CircuitOpen, RetryBudgetExhausted

CLOSED, OPEN, HALF_OPEN = "closed", "open", "half_open"


def jittered_backoff(attempt: int, *, base_s: float = 0.5, cap_s: float = 8.0, jitter: float = 0.2, rand: Callable[[], float] = random.random) -> float:
    """Seconds before retry number `attempt` (1 = the first retry): base · 2^attempt, at most cap, ±jitter."""
    delay = min(cap_s, base_s * (2 ** max(0, attempt)))
    return round(max(0.0, min(cap_s, delay * (1 - jitter + 2 * jitter * rand()))), 3)


def parse_failover(text: str | None) -> dict[str, str]:
    """LLM_FAILOVER `a=b,c=d` → {a: b, c: d}. Entries without both sides, or to themselves, are dropped."""
    out: dict[str, str] = {}
    for part in (text or "").split(","):
        src, _, dst = part.partition("=")
        src, dst = src.strip(), dst.strip()
        if src and dst and src != dst:
            out[src[:120]] = dst[:120]
    return out


@dataclass
class _Circuit:
    state: str = CLOSED
    failures: list[float] = field(default_factory=list)
    opened_at: float = 0.0
    probing: bool = False


class CircuitBreakers:
    def __init__(self, *, failures: int = 5, window_s: float = 60.0, cooldown_s: float = 60.0, clock: Callable[[], float] = time.monotonic, enabled: bool = True):
        self.threshold = max(1, int(failures))
        self.window_s = max(1.0, float(window_s))
        self.cooldown_s = max(1.0, float(cooldown_s))
        self.clock = clock
        self.enabled = enabled
        self._c: dict[str, _Circuit] = {}

    @classmethod
    def from_settings(cls, s: Any) -> CircuitBreakers | None:
        if not bool(getattr(s, "llm_circuit_breaker", False)):
            return None
        return cls(failures=int(getattr(s, "llm_circuit_failures", 5) or 5), window_s=float(getattr(s, "llm_circuit_window_s", 60) or 60), cooldown_s=float(getattr(s, "llm_circuit_cooldown_s", 60) or 60))

    def state(self, key: str) -> str:
        c = self._c.get(key)
        if c is None:
            return CLOSED
        if c.state == OPEN and self.clock() - c.opened_at >= self.cooldown_s:
            return HALF_OPEN
        return c.state

    def _move(self, key: str, c: _Circuit, to: str) -> None:
        if c.state != to:
            c.state = to
            metrics.LLM_CIRCUIT_TRANSITIONS.labels(provider=metrics.provider_label(key), to=to).inc()
            metrics.LLM_CIRCUIT_OPEN.labels(provider=metrics.provider_label(key)).set(1 if to == OPEN else 0)

    def before(self, key: str) -> None:
        """Raises CircuitOpen while the circuit is open; lets exactly one probe through once the cooldown passed."""
        if not self.enabled:
            return
        c = self._c.get(key)
        if c is None or c.state == CLOSED:
            return
        now = self.clock()
        if c.state == OPEN and now - c.opened_at < self.cooldown_s:
            raise CircuitOpen(key, self.cooldown_s - (now - c.opened_at))
        if c.probing:  # a probe is out: everything else still fails fast
            raise CircuitOpen(key, self.cooldown_s)
        self._move(key, c, HALF_OPEN)
        c.probing = True

    def success(self, key: str) -> None:
        if not self.enabled:
            return
        c = self._c.get(key)
        if c is None:
            return
        c.failures.clear()
        c.probing = False
        self._move(key, c, CLOSED)

    def release(self, key: str) -> None:
        """A call ended without the provider's answer (cancelled, the run's budget): a probe it held may go again."""
        c = self._c.get(key)
        if c is not None:
            c.probing = False

    def failure(self, key: str) -> None:
        """One transient failure of a call to `key` (after the gateway's own retries for that call)."""
        if not self.enabled:
            return
        c = self._c.setdefault(key, _Circuit())
        now = self.clock()
        if c.state == HALF_OPEN or c.probing:
            c.probing = False
            c.opened_at = now
            self._move(key, c, OPEN)
            return
        c.failures = [t for t in c.failures if now - t < self.window_s] + [now]
        if len(c.failures) >= self.threshold:
            c.opened_at = now
            c.failures.clear()
            self._move(key, c, OPEN)

    def open_ones(self) -> list[str]:
        return sorted(k for k in self._c if self.state(k) == OPEN)


class RetryBudget:
    """Retries of model calls per flow run. `limit` 0: unlimited (as before D-411)."""

    def __init__(self, limit: int = 0):
        self.limit = max(0, int(limit or 0))
        self._used: dict[str, int] = {}

    def take(self, run_id: str | None) -> None:
        """Takes one retry for the run, or raises RetryBudgetExhausted. Calls outside a run are not counted."""
        if not self.limit or not run_id:
            return
        used = self._used.get(run_id, 0)
        if used >= self.limit:
            metrics.FLOW_RETRY_BUDGET_EXHAUSTED.inc()
            raise RetryBudgetExhausted(f"this run used its {self.limit} automatic retries of model calls (LLM_RETRY_BUDGET_PER_RUN)")
        self._used[run_id] = used + 1

    def used(self, run_id: str) -> int:
        return self._used.get(run_id, 0)

    def forget(self, run_id: str) -> None:
        self._used.pop(run_id, None)
