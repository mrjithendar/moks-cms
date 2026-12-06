"""Drafts left "generating" with no run to finish them (21 on production, 2026-12-05): the sweep asks the web app to
mark them failed, a sweep failure never breaks the run sweep, and a weekly run that stops before starting all its
children releases the drafts it reserved for them."""

from __future__ import annotations

import asyncio
import logging
from typing import Any

import pytest

from app.main import memory_container
from app.runs import ORPHAN_STALE_MARGIN_S
from app.webapp import WebAppError
from tests.conftest import ARTICLE, DRAFT, FakeOptimizationCrew, FakeWebApp, settings

OPT = {"article_id": ARTICLE, "draft_id": DRAFT, "recommendation_ids": ["r1"]}


def container(llm: Any, web: FakeWebApp, crew: FakeOptimizationCrew | None = None, **kw: Any) -> Any:
    return memory_container(settings(**kw), llm=llm, web=web, optimization_crew=(lambda: crew) if crew else None)


async def test_the_sweep_releases_drafts_left_generating_without_a_run(llm, web) -> None:
    c = container(llm, web)
    web.drafts[DRAFT] = {"status": "generating"}  # its run failed long ago, or was never created
    web.stuck_drafts = [DRAFT]
    assert await c.runner.recover() == []  # no run to sweep: the drafts are still checked
    # The grace is the flow wall-clock limit plus the orphan margin: a reserved draft never waits longer for its run.
    assert web.reconciles == [c.runner.timeout_s + ORPHAN_STALE_MARGIN_S]
    assert web.drafts[DRAFT]["status"] == "generation_failed"


async def test_a_failing_draft_check_never_breaks_the_run_sweep(llm, web, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.WARNING, logger="seo_agent")
    c = container(llm, web)
    web.reconcile_error = WebAppError(503, "temporarily unavailable")
    web.drafts[DRAFT] = {"status": "generating"}
    await c.store.create({"run_id": "r-1", "flow_name": "optimize_article_flow", "target_id": DRAFT, "draft_id": DRAFT, "status": "running", "inputs": OPT, "triggered_by": "manual"})
    assert await c.runner.recover(grace_s=0) == ["r-1"]
    assert web.drafts[DRAFT]["status"] == "generation_failed"  # the orphan's own draft is still released
    assert any(getattr(r, "event", None) == "drafts_reconcile_failed" for r in caplog.records)


async def test_every_sweep_checks_the_drafts(llm, web) -> None:
    c = container(llm, web)
    task = asyncio.create_task(c.runner.maintain_forever(watch_every_s=0.01, sweep_every_s=0))
    try:
        for _ in range(100):
            if len(web.reconciles) >= 2:
                break
            await asyncio.sleep(0.01)
    finally:
        task.cancel()
    assert len(web.reconciles) >= 2


async def test_a_draft_the_web_app_cannot_mark_is_logged_for_the_sweep(llm, web, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.WARNING, logger="seo_agent")

    class Down(FakeWebApp):
        async def draft_summary(self, draft_id: str) -> dict[str, Any]:
            raise WebAppError(503, "temporarily unavailable")

    down = Down()
    c = container(llm, down)
    await c.runner._draft_failed("optimize_article_flow", DRAFT, "The run failed; regenerate to try again.")
    assert any(getattr(r, "event", None) == "draft_release_failed" for r in caplog.records)


class Slow(FakeOptimizationCrew):
    """A child that is still drafting when the weekly run stops."""

    async def run(self, context: dict[str, Any], **kw: Any) -> Any:
        self.runs.append(kw)
        await asyncio.sleep(30)
        raise AssertionError("not reached")


@pytest.mark.parametrize("stop", ["time_limit", "cancel"])
async def test_a_weekly_run_that_stops_early_releases_the_drafts_it_never_started(llm, web, stop: str) -> None:
    """The weekly run waits for each child, a few at a time: when it stops (its wall-clock limit, or a cancel) while
    children still wait for their turn, their reserved drafts have no run and would stay "generating"."""
    drafts = [f"4444444{i}-4444-4444-8444-444444444444" for i in range(3)]
    web.weekly_items = [{"articleId": ARTICLE, "draftId": d, "recommendationIds": ["r1"]} for d in drafts]
    for d in drafts:
        web.drafts[d] = {"status": "generating"}  # what weeklyCandidates reserves
    c = container(llm, web, Slow(), fanout_concurrency=1)
    if stop == "time_limit":
        c.runner.timeout_s = 0.3
    started = await c.runner.kickoff("weekly_recommendations_flow", {}, triggered_by="cron")
    if stop == "cancel":
        for _ in range(200):  # until the first child runs
            if any(r["flow_name"] == "optimize_article_flow" for r in c.store.rows.values()):
                break
            await asyncio.sleep(0.01)
        await c.runner.cancel(started["run_id"])
    weekly = await c.runner.wait(started["run_id"], 10)
    assert weekly["status"] == ("timed_out" if stop == "time_limit" else "cancelled")  # D-176: a time limit is timed_out
    children = [r for r in c.store.rows.values() if r["flow_name"] == "optimize_article_flow"]
    assert [r["draft_id"] for r in children] == [drafts[0]]  # one at a time: only the first child was started
    reason = "The drafting run could not be started; regenerate to try again."
    for d in drafts[1:]:
        assert web.drafts[d]["status"] == "generation_failed"
        assert ("status", (d, "generation_failed", reason)) in web.calls
    # The started child still runs on its own (a cancel of the weekly run does not reach it); it releases its own draft.
    await c.runner.cancel(str(children[0]["run_id"]))
    assert web.drafts[drafts[0]]["status"] == "generation_failed"
