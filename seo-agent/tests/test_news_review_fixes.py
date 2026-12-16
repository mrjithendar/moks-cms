"""News desk fixes (2026-11-29 review): a cut is marked and only one run ingests at a time. (The drafting fixes went with
the News Desk crew, D-365.)"""

from __future__ import annotations

import asyncio
from typing import Any

from app.news.text import cut_marked
from tests.test_news_flows import setup


def test_a_cut_is_marked() -> None:
    assert cut_marked("short", 10) == "short" and cut_marked("x" * 12, 10) == "x" * 10 + " [cut: 2 more characters are not shown]"


async def test_only_one_run_ingests_at_a_time(llm: Any) -> None:
    from app.flows.news import NewsHelpers

    c, _, _ = setup(llm)
    flow = NewsHelpers()
    flow.deps = c.deps
    held = await c.runner.locks.acquire("news_ingest")  # another pod is ingesting

    async def no_wait(_s: float) -> None:
        await asyncio.sleep(0.01)

    c.deps.sleep = no_wait
    order: list[str] = []

    async def ingest() -> None:
        async with flow._ingest_turn(await flow.desk()):
            order.append("in")

    task = asyncio.create_task(ingest())
    await asyncio.sleep(0.05)
    assert order == []
    await c.runner.locks.release(held)
    await asyncio.wait_for(task, 5)
    assert order == ["in"] and await c.runner.locks.acquire("news_ingest") is not None
