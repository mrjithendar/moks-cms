"""D-171: the web app's queued work runs in CrewAI flow runs, one flow per kind, draining the kind job by job."""

from __future__ import annotations

import logging
from typing import Any

import pytest

from app.flows.queue import QUEUE_FLOW_CLASSES, job_line
from app.main import memory_container
from app.webapp import WebAppError
from tests.conftest import settings


def container(llm, web):
    return memory_container(settings(), llm=llm, web=web)


async def run(c, name: str, inputs: dict[str, Any] | None = None, trig: str = "cron") -> dict[str, Any]:
    r = await c.runner.kickoff(name, inputs or {}, triggered_by=trig)
    return await c.runner.wait(r["run_id"], 30)


def done(i: int, waiting: int = 0) -> dict[str, Any]:
    return {"empty": False, "id": f"0000000{i}-0000-4000-8000-000000000000", "kind": "rag_sync", "attempt": 1, "maxAttempts": 5, "outcome": "done", "durationMs": 2300, "waiting": waiting, "lines": [{"level": "info", "msg": f"post {i} indexed", "fields": {"chunks": 4}}], "droppedLines": 0}


def test_every_queue_flow_is_registered_schedulable_described_and_counted() -> None:
    from app import metrics
    from app.flows import CRON_FLOWS, FLOW_INFO, SPECS
    from app.flows.queue import KIND_WORDS

    assert sorted(QUEUE_FLOW_CLASSES) == ["alt_text_flow", "content_export_flow", "rag_sync_flow", "report_data_flow", "report_email_flow", "search_submission_flow", "seo_backfill_flow"]
    for name, (_cls, kind) in QUEUE_FLOW_CLASSES.items():
        assert name in SPECS and name in CRON_FLOWS and name in metrics.FLOWS, name
        assert FLOW_INFO[name]["label"] and FLOW_INFO[name]["description"], name
        assert kind in KIND_WORDS, kind


@pytest.mark.parametrize(("flow", "kind"), sorted((n, k) for n, (_c, k) in QUEUE_FLOW_CLASSES.items()))
async def test_each_queue_flow_asks_for_its_own_kind_until_the_queue_is_empty(llm, web, flow: str, kind: str) -> None:
    web.queue_answers = [done(1, 1), done(2)]
    r = await run(container(llm, web), flow)
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "done"
    assert web.queue_calls == [kind, kind, kind]  # two jobs, then empty
    assert r["outputs"]["results"]["done"] == 2 and len(r["outputs"]["results"]["jobs"]) == 2


async def test_an_empty_queue_is_a_skipped_run(llm, web) -> None:
    r = await run(container(llm, web), "rag_sync_flow")
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "skipped" and web.queue_calls == ["rag_sync"]


async def test_the_run_log_has_each_jobs_lines_and_one_line_per_job(llm, web, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO)
    retry = {**done(2), "outcome": "retry", "attempt": 2, "error": "rag-api answered 503", "retryAt": "2026-12-05T04:12:00.000Z"}
    web.queue_answers = [done(1, 1), retry]
    r = await run(container(llm, web), "rag_sync_flow")
    msgs = [x.getMessage() for x in caplog.records]
    assert "web app: post 1 indexed (chunks 4)" in msgs
    assert any(m.startswith("rag_sync job 1 (00000001): done in 2.3 s, attempt 1 of 5; 1 more waiting") for m in msgs)
    assert any(m.startswith("rag_sync job 2 (00000002): failed, attempt 2 of 5; it goes back to the queue for 04:12 UTC: rag-api answered 503") for m in msgs)
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "partial"


async def test_jobs_that_all_failed_fail_the_run(llm, web) -> None:
    web.queue_answers = [{**done(1), "outcome": "failed", "attempt": 5, "error": "HTTP 403"}]
    r = await run(container(llm, web), "search_submission_flow")
    assert r["status"] == "failed" and "HTTP 403" in (r.get("error") or "")


async def test_a_failed_call_ends_the_drain_without_asking_again(llm, web) -> None:
    """Never a second claim for one call: the job the web app was running keeps its lock there."""
    web.queue_answers = [done(1), WebAppError(0, "ReadTimeout", "unreachable"), done(3)]
    r = await run(container(llm, web), "content_export_flow")
    assert web.queue_calls == ["content_export", "content_export"]
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "partial"
    web.queue_answers = [WebAppError(0, "ReadTimeout", "unreachable")]
    web.queue_calls.clear()
    assert (await run(container(llm, web), "content_export_flow"))["status"] == "failed"


async def test_a_restore_pauses_the_queue(llm, web, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO)
    web.queue_answers = [{"empty": True, "reason": "A site restore is running; queued jobs wait until it has finished.", "lines": [], "droppedLines": 0}]
    r = await run(container(llm, web), "report_email_flow")
    assert r["outputs"]["outcome"] == "skipped"
    assert "A site restore is running; queued jobs wait until it has finished." in [x.getMessage() for x in caplog.records]


async def test_limit_caps_one_run(llm, web) -> None:
    web.queue_answers = [done(i, 5) for i in range(1, 6)]
    r = await run(container(llm, web), "rag_sync_flow", {"limit": 2})
    assert r["outputs"]["results"]["done"] == 2 and len(web.queue_answers) == 3


def test_job_line_words() -> None:
    assert job_line("seo_submit", {"id": "abcdef0123", "outcome": "lost"}, 1).startswith("seo_submit job 1 (abcdef01): finished after the worker's lock ran out")
    assert job_line("report", {"id": "x", "outcome": "failed", "attempt": 5, "maxAttempts": 5, "error": "boom"}, 2) == "report job 2 (x): failed for good (attempt 5 of 5): boom"
