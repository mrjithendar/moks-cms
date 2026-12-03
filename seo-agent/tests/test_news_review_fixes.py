"""News desk fixes (2026-11-29 review): a broken crew saves nothing and leaves the story open, quote marks pair up, a
publication date is grounded, a digest gives every story a source, a failed vision call keeps the draft, and only one
run ingests at a time."""

from __future__ import annotations

import asyncio
from typing import Any

from app.llm_gateway import GatewayError
from app.news.crew import NewsCrewResult
from app.news.desk import _shared
from app.news.quality import QUOTE, _date_forms, without_quotes
from app.news.text import cut_marked
from tests.news_fixtures import JOB, FakeNewsCrew, facts, good_draft
from tests.test_news_flows import run, setup


class BrokenCrew(FakeNewsCrew):
    async def run(self, brief: dict[str, Any], **kw: Any) -> Any:
        raw = good_draft().model_copy(update={"body_mdx": "## Removed claims\n\n- not in any source", "incomplete": True, "incomplete_reason": "crew error: GatewayError: 529"})
        return NewsCrewResult(draft=raw, facts=facts(), status="incomplete", tokens=9000, cost_usd=0.05, tool_calls=[], broken=raw.incomplete_reason)


async def test_a_broken_crew_saves_nothing_and_leaves_the_story_open(llm: Any) -> None:
    from app.news import desk as nd
    from app.news.config import load_news_settings
    from app.news.runlog import RunRecorder

    c, web, store = setup(llm, crew=BrokenCrew())
    fr = await run(c, "news_job_flow", {"job_id": JOB, "dry_run": True, "llm": False})
    cid = next(iter(store.clusters))
    d = nd.DeskDeps(store=store, web=web, llm=llm, embed=c.deps.extra["news_embed"], retriever=c.deps.retriever, settings=c.deps.settings, news=load_news_settings(await store.settings_row(), c.deps.extra["env"]), clock=c.deps.extra["clock"], crew_factory=c.deps.extra["news_crew"], extra=c.deps.extra)
    job = nd.as_job(store.jobs[JOB])
    rec = RunRecorder(store, fr["state_json"]["news_run_id"])
    res = await nd.draft_story(d, rec, job, [cid], mode="single", dry_run=False, llm_enabled=True, parent_run_id=None)
    article = next(iter(store.articles.values()))
    assert article["status"] == "failed" and "529" in article["quality"]["error"]
    assert web.saved == [] and not [x for x in store.clusters.values() if x["status"] == "drafted"]
    assert res.status == "failed"


async def test_a_failed_vision_call_keeps_the_draft(llm: Any) -> None:
    from app.news import desk as nd
    from app.news.config import load_news_settings
    from app.news.runlog import RunRecorder

    llm.queue("news.vision", GatewayError("the model cannot read images", status=400))
    c, web, store = setup(llm)
    fr = await run(c, "news_job_flow", {"job_id": JOB, "dry_run": True, "llm": False})
    cid = next(iter(store.clusters))
    d = nd.DeskDeps(store=store, web=web, llm=llm, embed=c.deps.extra["news_embed"], retriever=c.deps.retriever, settings=c.deps.settings, news=load_news_settings(await store.settings_row(), c.deps.extra["env"]), clock=c.deps.extra["clock"], crew_factory=c.deps.extra["news_crew"], extra=c.deps.extra)
    job = nd.as_job(store.jobs[JOB])
    rec = RunRecorder(store, fr["state_json"]["news_run_id"])
    await nd.draft_story(d, rec, job, [cid], mode="single", dry_run=False, llm_enabled=True, parent_run_id=None)
    assert next(iter(store.articles.values()))["status"] == "ready_for_review" and web.saved


def test_quote_marks_pair_up_and_short_terms_are_not_quotations() -> None:
    text = 'Teams on the "restricted" level can no longer start a workload marked "privileged" today.'
    assert [m.group(1) for m in QUOTE.finditer(text)] == ["restricted", "privileged"]
    assert without_quotes(text) == text and without_quotes('He said "a sentence long enough to be a quotation".') == "He said  ."


def test_a_publication_date_counts_as_grounded() -> None:
    assert _date_forms("2026-11-09T10:00:00Z") == "2026-11-09 November 9, 2026 9 November 2026" and _date_forms("") == ""


def test_a_digest_takes_sources_from_every_story_in_turn() -> None:
    items = {"a": [{"id": f"a{i}"} for i in range(20)], "b": [{"id": "b0"}], "c": [{"id": "c0"}]}
    got = _shared(["a", "b", "c"], items)
    assert [x["id"] for x in got[:4]] == ["a0", "b0", "c0", "a1"] and len(got) == 16 and got[1]["cluster_id"] == "b"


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
