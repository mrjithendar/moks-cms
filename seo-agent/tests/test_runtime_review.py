"""Flow runtime fixes (2026-11-29 review): an index being rebuilt is not measured or reported as done, and a failed
database check does not throw a run's log lines away."""

from __future__ import annotations

from typing import Any

import psycopg

from app.run_history import RunHistory
from app.seo_ml.train import run_rag_eval


async def test_an_index_being_rebuilt_is_not_evaluated() -> None:
    class Rebuilding:
        available, rebuilding = True, True

        async def search(self, q: str, k: int) -> list[Any]:
            raise AssertionError("nothing to measure")

    out = await run_rag_eval(None, Rebuilding())  # type: ignore[arg-type]
    assert "being rebuilt" in out["skipped"]


class Flaky:
    """A run history store whose first check cannot reach the database."""

    def __init__(self) -> None:
        self.unsure, self.unreachable, self.drop, self.written = False, True, False, []

    async def available(self) -> bool:
        if self.unreachable:
            self.unreachable, self.unsure = False, True
            return False
        self.unsure = False
        return True

    async def write_logs(self, batch: list[dict[str, Any]]) -> None:
        if self.drop:
            self.drop = False
            raise psycopg.OperationalError("connection closed")
        self.written += batch


async def test_log_lines_survive_a_failed_check_and_a_dropped_connection() -> None:
    sink = Flaky()
    history = RunHistory(sink)  # type: ignore[arg-type]
    history._queue.extend([{"message": "one"}, {"message": "two"}])
    assert await history.flush() == 0 and history.enabled and len(history._queue) == 2
    sink.drop = True
    assert await history.flush() == 0 and len(history._queue) == 2
    assert await history.flush() == 2 and [line["message"] for line in sink.written] == ["one", "two"]
