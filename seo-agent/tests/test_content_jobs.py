"""Content job tests: news_job_flow discovers stories and schedules them on the Editorial Calendar."""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError

from app.news import desk as nd
from app.news.config import JobConfig, NewsSettings, Quality
from tests.news_fixtures import JOB, NewsWeb
from tests.test_news_flows import news_run, run, setup


def test_job_config_defaults_keep_what_saved_jobs_did() -> None:
    c = JobConfig()
    assert c.output == "news" and c.intake == ["sources"] and c.quality == {}
    assert c.effective_quality(Quality()) == Quality()


def test_job_config_refuses_unknown_or_out_of_range_values() -> None:
    for bad in ({"output": "podcast"}, {"intake": []}, {"intake": ["sources", "sources"]}, {"intake": ["feeds"]}, {"quality": {"no_such_gate": 1}}, {"quality": {"title_max": 5}}):
        with pytest.raises(ValidationError):
            JobConfig.model_validate(bad)


def test_a_job_s_own_quality_values_win_over_the_shared_ones() -> None:
    shared = Quality(title_max=70, max_quote_words=30)
    q = JobConfig.model_validate({"quality": {"title_max": 50}}).effective_quality(shared)
    assert q.title_max == 50 and q.max_quote_words == 30


async def test_the_quality_gates_a_draft_meets_are_the_job_s(llm: Any) -> None:
    _c, _web, store = setup(llm, job_cfg={"quality": {"title_max": 30}})
    d = nd.DeskDeps(store=store, web=None, llm=None, embed=None, retriever=None, settings=None, news=NewsSettings(), clock=lambda: None)  # type: ignore[arg-type]
    job = nd.as_job(store.jobs[JOB])
    assert nd._quality(d, job).title_max == 30
    assert nd._quality(d).title_max == Quality().title_max


async def test_an_article_job_schedules_an_article_on_the_editorial_calendar(llm: Any) -> None:
    c, web, _store = setup(llm, job_cfg={"output": "article"})
    fr = await run(c, "news_job_flow", {"job_id": JOB})
    assert fr["status"] == "succeeded", fr
    assert len(web.scheduled) == 1 and web.scheduled[0]["output"] == "article"


async def test_a_news_job_schedules_news_on_the_editorial_calendar(llm: Any) -> None:
    c, web, _store = setup(llm)
    fr = await run(c, "news_job_flow", {"job_id": JOB})
    assert fr["status"] == "succeeded", fr
    assert len(web.scheduled) == 1 and web.scheduled[0]["output"] == "news"


async def test_an_ideas_job_sends_its_best_ideas_to_the_editorial_crew_and_reads_no_feed(llm: Any) -> None:
    web = NewsWeb()
    web.ideas = [{"id": f"i{n}", "title": f"Idea {n}"} for n in range(5)]
    c, web, store = setup(llm, web=web, job_cfg={"intake": ["ideas"], "output": "article"})
    fr = await run(c, "news_job_flow", {"job_id": JOB})
    assert fr["status"] == "succeeded", fr
    assert not any(k == "news_fetch" for k, _ in web.calls)
    assert web.idea_calls[0] == {"jobId": JOB, "runId": fr["state_json"]["news_run_id"], "limit": 3, "dryRun": False}
    ideas = [ch for ch in fr["state_json"]["children"] if ch["mode"] == "idea"]
    assert [ch["outcome"] for ch in ideas] == ["drafting"] * 3 and ideas[0]["result"]["calendar_id"] == "cal-i0"
    assert news_run(store, fr)["status"] == "succeeded"


async def test_ideas_fill_only_the_room_the_sources_left_and_a_dry_run_starts_nothing(llm: Any) -> None:
    web = NewsWeb()
    web.ideas = [{"id": "i1", "title": "Idea 1"}]
    c, web, _store = setup(llm, web=web, job_cfg={"intake": ["sources", "ideas"], "max_articles_per_run": 1})
    fr = await run(c, "news_job_flow", {"job_id": JOB})
    assert len(web.scheduled) == 1 and web.idea_calls == []
    c2, web2, _ = setup(llm, web=NewsWeb(ideas=[{"id": "i9", "title": "Idea 9"}]), job_cfg={"intake": ["ideas"]})
    dry = await run(c2, "news_job_flow", {"job_id": JOB, "dry_run": True})
    assert web2.idea_calls[0]["dryRun"] is True
    assert [ch["outcome"] for ch in dry["state_json"]["children"]] == ["dry_run"]
    assert fr["status"] == "succeeded"
