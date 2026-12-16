"""CrewAI Flows end to end with the in-memory run manager, fake web app and fake/deterministic crews (no API calls)."""

from __future__ import annotations

import ast
import asyncio
import logging
import pathlib
from typing import Any

import pytest

from app.crews.optimization import OptimizationResult
from app.crews.report import ReportCrewResult
from app.flows.jobs import JOB_FLOW_CLASSES
from app.llm import BudgetExceeded
from app.main import memory_container
from app.runs import RunError
from app.services import publication, review
from tests.conftest import ARTICLE, CALENDAR, DRAFT, FakeOptimizationCrew, FakeWebApp, fact_flag, good_changeset, settings

OPT = {"article_id": ARTICLE, "draft_id": DRAFT, "recommendation_ids": ["r1"]}


def container(llm: Any, web: FakeWebApp, crew: FakeOptimizationCrew | None = None, **kw: Any) -> Any:
    c = memory_container(settings(**kw), llm=llm, web=web, optimization_crew=(lambda: crew) if crew else None)
    return c


async def run(c: Any, name: str, inputs: dict[str, Any], trigger: str = "manual") -> dict[str, Any]:
    r = await c.runner.kickoff(name, inputs, triggered_by=trigger)
    return await c.runner.wait(r["run_id"], 30)


# --- optimize_article_flow -----------------------------------------------------------------------------------------


async def test_optimize_happy_path_ends_at_draft_awaiting_review(llm, web) -> None:
    crew = FakeOptimizationCrew([OptimizationResult(problem_statement="CTR gap", change_set=good_changeset(), needs_fact_check=[fact_flag()])])
    c = container(llm, web, crew)
    r = await run(c, "optimize_article_flow", OPT)
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "draft_ready"
    assert web.drafts[DRAFT]["status"] == "ready_for_review"
    assert [x for x in web.calls if x[0] == "publish"] == [] and web.published == [] and web.submitted == []
    flags = web.drafts[DRAFT]["flags"]
    assert any(f["code"] == "needs_fact_check" for f in flags)  # the reviewer's flags reach the human
    assert r["state_json"]["changes"] and r["current_step"] == "save_draft"  # CrewAI persisted the final state
    assert r["cost_usd"] > 0 and r["tokens"] == 3000


async def test_validation_failure_retries_once_then_succeeds(llm, web) -> None:
    web.validate_errors = [["before text not found in b4"]]
    crew = FakeOptimizationCrew()
    c = container(llm, web, crew)
    r = await run(c, "optimize_article_flow", OPT)
    assert r["outputs"]["outcome"] == "draft_ready" and len(crew.runs) == 2
    assert "before text not found in b4" in (crew.runs[1]["validator_feedback"] or "") and crew.runs[1]["feedback"] is None


async def test_validation_failure_twice_fails_the_draft(llm, web) -> None:
    web.validate_errors = [["bad 1"], ["bad 2"]]
    crew = FakeOptimizationCrew()
    c = container(llm, web, crew)
    r = await run(c, "optimize_article_flow", OPT)
    assert r["status"] == "failed" and r["outputs"]["outcome"] == "generation_failed" and len(crew.runs) == 2
    assert ("status", (DRAFT, "generation_failed", "Validation failed: bad 2")) in web.calls


async def test_crew_without_output_counts_as_a_failed_attempt(llm, web) -> None:
    crew = FakeOptimizationCrew([None, None])
    r = await run(container(llm, web, crew), "optimize_article_flow", OPT)
    assert r["outputs"]["outcome"] == "generation_failed" and len(crew.runs) == 2


async def test_budget_pauses_the_run(llm, web) -> None:
    crew = FakeOptimizationCrew([BudgetExceeded("monthly", "monthly LLM budget $10.00 would be exceeded")])
    r = await run(container(llm, web, crew), "optimize_article_flow", OPT)
    assert r["status"] == "paused_budget"
    assert web.drafts[DRAFT]["status"] == "generation_failed"


async def test_unpublished_article_is_skipped(llm, web) -> None:
    web.article_status = "draft"
    crew = FakeOptimizationCrew()
    r = await run(container(llm, web, crew), "optimize_article_flow", OPT)
    assert r["outputs"]["outcome"] == "no_changes" and crew.runs == []


async def test_rerun_while_running_returns_the_existing_run(llm, web) -> None:
    gate = asyncio.Event()

    class Slow(FakeOptimizationCrew):
        async def run(self, context: dict[str, Any], **kw: Any) -> Any:
            await gate.wait()
            return await super().run(context, **kw)

    c = container(llm, web, Slow())
    a = await c.runner.kickoff("optimize_article_flow", OPT)
    b = await c.runner.kickoff("optimize_article_flow", OPT)
    assert b["existing"] and b["run_id"] == a["run_id"]  # one active run per flow + target
    gate.set()
    assert (await c.runner.wait(a["run_id"], 10))["status"] == "succeeded"
    again = await run(c, "optimize_article_flow", OPT)  # idempotent rerun: upserts the same draft
    assert again["status"] == "succeeded" and len([x for x in web.calls if x == ("save", DRAFT)]) == 2


async def test_advisory_lock_held_elsewhere_cancels_the_run(llm, web) -> None:
    c = container(llm, web, FakeOptimizationCrew())
    await c.runner.locks.acquire(f"optimize_article_flow:{DRAFT}")  # e.g. a second process
    r = await run(c, "optimize_article_flow", OPT)
    assert r["status"] == "cancelled" and "lock" in r["error"] and web.drafts == {}


async def test_inputs_are_validated_strictly(llm, web) -> None:
    c = container(llm, web, FakeOptimizationCrew())
    with pytest.raises(RunError) as e:
        await c.runner.kickoff("optimize_article_flow", {**OPT, "draft_id": "../../etc"})
    assert e.value.status == 422
    with pytest.raises(RunError):
        await c.runner.kickoff("optimize_article_flow", {**OPT, "shell": "rm -rf /"})


# --- split-flow approval -------------------------------------------------------------------------------------------


async def draft_ready(llm: Any, web: FakeWebApp) -> Any:
    c = container(llm, web, FakeOptimizationCrew())
    assert (await run(c, "optimize_article_flow", OPT))["outputs"]["outcome"] == "draft_ready"
    return c


async def test_approve_starts_publish_flow_which_publishes_verifies_and_submits(llm, web) -> None:
    c = await draft_ready(llm, web)
    d = web.approve(DRAFT)  # what the web review route records before calling the decision endpoint
    r = await review.decide(c.runner, web, DRAFT, "approve", approval_id=d["approval_id"], accepted_change_ids=d["accepted_change_ids"], actor="admin@example.com")
    done = await c.runner.wait(r["run_id"], 30)
    assert done["flow_name"] == "publish_flow" and done["triggered_by"] == "approval"
    assert done["status"] == "succeeded" and done["outputs"]["outcome"] == "published"
    assert web.published == [DRAFT] and web.submitted == [DRAFT]
    # D-363: no reindex step; the publish itself queued the post's Hybrid RAG sync in the web app.
    assert done["state_json"]["reindex"] == {} and done["state_json"]["measurement"]["windows_days"] == [28, 56]


async def test_a_queued_publish_ends_the_run_without_a_live_check(llm, web, monkeypatch) -> None:
    # D-192: the web app recorded the approval as a publish request (the calendar post still waits for an image).
    c = await draft_ready(llm, web)
    d = web.approve(DRAFT)
    original = web.publish

    async def queued(draft_id: str, approval_id: str, accepted_change_ids: list[str], edits: dict[str, str] | None = None) -> dict[str, Any]:
        await original(draft_id, approval_id, accepted_change_ids, edits)
        web.published.remove(draft_id)
        return {"status": "queued", "version": 8, "substantive": True, "message": "Will publish when the 1 image finishes."}

    monkeypatch.setattr(web, "publish", queued)
    r = await review.decide(c.runner, web, DRAFT, "approve", approval_id=d["approval_id"], accepted_change_ids=d["accepted_change_ids"], actor="admin@example.com")
    done = await c.runner.wait(r["run_id"], 30)
    assert done["outputs"]["outcome"] == "publish_queued"
    assert web.published == [] and web.submitted == []
    assert not any(x[0] == "verify" for x in web.calls)


async def test_reject_publishes_nothing(llm, web) -> None:
    c = await draft_ready(llm, web)
    r = await review.decide(c.runner, web, DRAFT, "reject", feedback="Not needed", actor="admin")
    assert r["status"] == "rejected" and web.rejected == [(DRAFT, "Not needed")]
    await asyncio.sleep(0)
    assert web.published == [] and all(x["flow_name"] != "publish_flow" for x in c.store.rows.values())


async def test_regenerate_starts_a_new_drafting_run_with_feedback(llm, web) -> None:
    crew = FakeOptimizationCrew()
    c = container(llm, web, crew)
    await run(c, "optimize_article_flow", OPT)
    r = await review.decide(c.runner, web, DRAFT, "regenerate", feedback="Shorter title please", actor="admin")
    done = await c.runner.wait(r["run_id"], 30)
    assert done["flow_name"] == "optimize_article_flow" and done["outputs"]["outcome"] == "draft_ready"
    assert "Shorter title please" in (crew.runs[-1]["feedback"] or "")
    assert ("status", (DRAFT, "generating", None)) in web.calls


async def test_a_forged_or_reused_approval_never_publishes(llm, web) -> None:
    c = await draft_ready(llm, web)
    r = await review.decide(c.runner, web, DRAFT, "approve", approval_id="forged", accepted_change_ids=["c1", "c2"])
    done = await c.runner.wait(r["run_id"], 30)
    assert done["outputs"]["outcome"] == "publish_failed" and web.published == []
    d = web.approve(DRAFT)
    first = await c.runner.wait((await review.decide(c.runner, web, DRAFT, "approve", approval_id=d["approval_id"], accepted_change_ids=d["accepted_change_ids"]))["run_id"], 30)
    second = await c.runner.wait((await review.decide(c.runner, web, DRAFT, "approve", approval_id=d["approval_id"], accepted_change_ids=d["accepted_change_ids"]))["run_id"], 30)
    assert first["outputs"]["outcome"] == "published" and second["outputs"]["outcome"] == "publish_failed" and web.published == [DRAFT]


async def test_verification_failure_offers_rollback_and_submits_nothing(llm, web) -> None:
    web.verify_states = ["failed", "failed", "failed"]
    c = await draft_ready(llm, web)
    d = web.approve(DRAFT)
    done = await c.runner.wait((await review.decide(c.runner, web, DRAFT, "approve", approval_id=d["approval_id"], accepted_change_ids=d["accepted_change_ids"]))["run_id"], 30)
    assert done["status"] == "failed" and done["outputs"]["outcome"] == "verify_failed"
    assert web.alerts == [DRAFT] and web.submitted == []


@pytest.mark.parametrize("trigger", ["manual", "cron", "flow", "mcp"])
async def test_publish_flow_cannot_be_started_without_an_approval(llm, web, trigger: str) -> None:
    c = await draft_ready(llm, web)
    d = web.approve(DRAFT)
    with pytest.raises(RunError) as e:
        await c.runner.kickoff("publish_flow", {"draft_id": DRAFT, "approval_id": d["approval_id"], "accepted_change_ids": d["accepted_change_ids"]}, triggered_by=trigger)
    assert e.value.status == 403 and web.published == []


# --- calendar publication (D-181) ------------------------------------------------------------------------------------

PUB = "44444444-4444-4444-8444-444444444444"


async def test_publication_tick_starts_publish_flow_which_claims_publishes_and_verifies(llm, web) -> None:
    c = container(llm, web, FakeOptimizationCrew())
    web.add_publication(PUB)
    r = await publication.start(c.runner, PUB)
    done = await c.runner.wait(r["run_id"], 30)
    assert done["flow_name"] == "publish_flow" and done["triggered_by"] == "publication"
    assert done["status"] == "succeeded" and done["outputs"]["outcome"] == "published"
    assert web.publications[PUB] == {**web.publications[PUB], "status": "published", "run": r["run_id"]}
    assert web.published == [f"publication:{PUB}"] and web.submitted == []  # the web app's publish queued the pings
    steps = [x[0] for x in web.calls if x[0].endswith("_publication")]
    assert steps == ["claim_publication", "publish_publication", "verify_publication"]
    # The same start again (a retried request) returns the run it made.
    again = await publication.start(c.runner, PUB)
    assert again["run_id"] == r["run_id"] and again.get("existing") in (True, None)


async def test_publish_flow_publishes_nothing_when_the_web_app_refuses_the_claim(llm, web) -> None:
    c = container(llm, web, FakeOptimizationCrew())
    web.add_publication(PUB, eligible=False)
    done = await c.runner.wait((await publication.start(c.runner, PUB))["run_id"], 30)
    assert done["outputs"]["outcome"] == "publish_refused" and web.published == []
    assert "approval" in " ".join(done["state_json"]["errors"])
    assert not any(x[0] == "publish_publication" for x in web.calls)


async def test_publish_flow_retries_a_lost_publish_and_gets_the_same_result(llm, web) -> None:
    web.fail_publish_transient = 1
    c = container(llm, web, FakeOptimizationCrew())
    web.add_publication(PUB)
    done = await c.runner.wait((await publication.start(c.runner, PUB))["run_id"], 30)
    assert done["outputs"]["outcome"] == "published" and web.published == [f"publication:{PUB}"]


async def test_publish_flow_recovers_a_claim_whose_answer_was_lost(llm, web) -> None:
    # D-340: the claim went through but its answer was lost; the retried claim from the same run is told it holds it.
    web.lose_claim_response = 1
    c = container(llm, web, FakeOptimizationCrew())
    web.add_publication(PUB)
    done = await c.runner.wait((await publication.start(c.runner, PUB))["run_id"], 30)
    assert done["outputs"]["outcome"] == "published" and web.published == [f"publication:{PUB}"]
    assert [x[0] for x in web.calls].count("claim_publication") == 2


async def test_publish_flow_cannot_publish_an_attempt_another_run_holds(llm, web) -> None:
    # D-340: an attempt claimed by another run is refused to this one, and nothing is published.
    c = container(llm, web, FakeOptimizationCrew())
    web.add_publication(PUB, status="claimed")
    web.publications[PUB]["run"] = "another-run"
    done = await c.runner.wait((await publication.start(c.runner, PUB))["run_id"], 30)
    assert done["outputs"]["outcome"] == "publish_refused" and web.published == []


async def test_a_failed_live_check_ends_the_calendar_run_failed_and_alerts(llm, web) -> None:
    web.verify_states = ["failed", "failed", "failed"]
    c = container(llm, web, FakeOptimizationCrew())
    web.add_publication(PUB)
    done = await c.runner.wait((await publication.start(c.runner, PUB))["run_id"], 30)
    assert done["outputs"]["outcome"] == "verify_failed" and web.alerts == [f"publication:{PUB}"]
    assert web.published == [f"publication:{PUB}"]  # it stays published: a person decides


@pytest.mark.parametrize("trigger", ["manual", "cron", "flow", "mcp", "approval"])
async def test_a_calendar_publication_starts_only_from_the_publication_tick(llm, web, trigger: str) -> None:
    c = container(llm, web, FakeOptimizationCrew())
    web.add_publication(PUB)
    with pytest.raises(RunError) as e:
        await c.runner.kickoff("publish_flow", {"publication_id": PUB}, triggered_by=trigger)
    assert e.value.status in (403, 422)
    await asyncio.sleep(0)
    assert web.publications[PUB]["status"] == "pending" and web.published == []


async def test_the_publication_trigger_starts_no_other_flow_and_takes_one_mode(llm, web) -> None:
    c = container(llm, web, FakeOptimizationCrew())
    with pytest.raises(RunError) as e:
        await c.runner.kickoff("optimize_article_flow", OPT, triggered_by="publication")
    assert e.value.status in (400, 403)
    d = {"approval_id": "appr-1", "accepted_change_ids": ["c1"]}
    for bad in ({"publication_id": PUB, "draft_id": DRAFT}, {"draft_id": DRAFT, "approval_id": d["approval_id"]}, {}):
        with pytest.raises(RunError) as e:
            await c.runner.kickoff("publish_flow", bad, triggered_by="publication")
        assert e.value.status == 422, bad
    # A reviewed draft's approval is never published by the tick.
    with pytest.raises(RunError) as e:
        await c.runner.kickoff("publish_flow", {"draft_id": DRAFT, "approval_id": d["approval_id"], "accepted_change_ids": d["accepted_change_ids"]}, triggered_by="publication")
    assert e.value.status == 403 and web.published == []
    with pytest.raises(review.ContentError):
        await publication.start(c.runner, "../../etc")


def test_no_drafting_code_path_reaches_publish() -> None:
    """Static: only flows/publish.py calls the web app's publish/verify/submit callbacks, and the string
    "publish_flow" (the only way to start it) appears only in its own definition, the registry and the review
    decision service. Crews, tools, other flows and the MCP servers contain neither."""
    root = pathlib.Path(__file__).parent.parent / "app"
    # services/publication.py: the publication tick's start (D-181), the only other way in; its every step is a web callback.
    allowed_name = {root / "flows" / "publish.py", root / "flows" / "__init__.py", root / "services" / "review.py", root / "services" / "publication.py", root / "metrics.py"}  # metrics: a fixed label set
    for f in root.rglob("*.py"):
        tree = ast.parse(f.read_text())
        calls = {n.func.attr for n in ast.walk(tree) if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute)}
        names = {n.value for n in ast.walk(tree) if isinstance(n, ast.Constant) and n.value == "publish_flow"}
        if f.name != "publish.py" and f.parent.name in ("flows", "crews", "tools", "mcp", "services"):
            assert not calls & {"publish", "verify", "submit"}, f"{f} calls a publishing callback"
        if f not in allowed_name:
            assert not names, f"{f} names publish_flow"


# --- other flows ---------------------------------------------------------------------------------------------------


async def test_weekly_fans_out_with_at_most_two_concurrent_children(llm, web, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO, logger="seo_agent")  # production logs at INFO: the 2026-11-30 KeyError only happens there
    drafts = [f"2222222{i}-2222-4222-8222-222222222222" for i in range(5)]
    web.weekly_items = [{"articleId": ARTICLE, "draftId": d, "recommendationIds": ["r1"]} for d in drafts]
    live, peak = 0, 0

    class Counting(FakeOptimizationCrew):
        async def run(self, context: dict[str, Any], **kw: Any) -> Any:
            nonlocal live, peak
            live += 1
            peak = max(peak, live)
            await asyncio.sleep(0.01)
            live -= 1
            return await super().run(context, **kw)

    c = container(llm, web, Counting())
    r = await run(c, "weekly_recommendations_flow", {}, "cron")
    assert r["status"] == "succeeded" and len(r["outputs"]["children"]) == 5
    recs = next(x for x in caplog.records if getattr(x, "event", None) == "weekly_recommendations")
    assert getattr(recs, "recommendations_created", None) == 2 and getattr(recs, "refreshed", None) == 1
    assert peak <= 2 and all(ch["outcome"] == "draft_ready" for ch in r["outputs"]["children"])
    assert web.published == []
    # Phase 02 G-RUN-9: each child is keyed by this run and its draft, so a retried attempt gets the same child.
    kids = [x for x in c.store.rows.values() if x["flow_name"] == "optimize_article_flow"]
    assert sorted(x["idempotency_key"] for x in kids) == sorted(f"{r['run_id']}:weekly_recommendations_flow:optimize:{d}" for d in drafts)


async def test_weekly_releases_its_reserved_drafts_when_it_stops_before_fan_out(llm, web, monkeypatch: pytest.MonkeyPatch) -> None:
    """2026-11-30: a KeyError while logging the web app's answer failed prepare after the web app had reserved 8 drafts,
    which then stayed "generating" with no run behind them."""
    import app.flows.weekly as weekly

    def boom(*a: Any, **kw: Any) -> dict[str, Any]:
        raise KeyError("Attempt to overwrite 'created' in LogRecord")

    monkeypatch.setattr(weekly, "log_fields", boom)
    drafts = [f"3333333{i}-3333-4333-8333-333333333333" for i in range(2)]
    web.weekly_items = [{"articleId": ARTICLE, "draftId": d, "recommendationIds": ["r1"]} for d in drafts]
    r = await run(container(llm, web), "weekly_recommendations_flow", {}, "cron")
    assert r["status"] == "failed" and "KeyError" in (r.get("error") or "")
    assert [web.drafts[d]["status"] for d in drafts] == ["generation_failed", "generation_failed"]


@pytest.mark.parametrize(("flow", "job"), sorted((name, job) for name, (_cls, job) in JOB_FLOW_CLASSES.items()))
async def test_job_flows_wrap_the_existing_v1_jobs(llm, web, flow: str, job: str) -> None:
    r = await run(container(llm, web), flow, {}, "cron")
    assert r["status"] == "succeeded" and web.jobs[0][0] == job and web.jobs[0][2] == "schedule" and web.jobs[0][1]  # dated slot
    web.job_status = "failed"
    assert (await run(container(llm, web), flow, {}, "manual"))["status"] == "failed"


def test_every_seo_job_is_a_schedulable_flow_with_words() -> None:
    """D-170: the web app starts every SEO job as its flow (src/lib/seo-intel/job-flows.ts JOB_FLOWS), from its own
    scheduler with triggered_by=cron: each must be registered, schedulable, described and counted in the metrics."""
    from app import metrics
    from app.flows import CRON_FLOWS, FLOW_INFO, SPECS
    from app.flows.jobs import JOB_WORDS

    assert len(JOB_FLOW_CLASSES) == 15
    assert JOB_FLOW_CLASSES["content_maintenance_flow"][1] == "content_maintenance"  # D-356
    for name, (_cls, job) in JOB_FLOW_CLASSES.items():
        assert name in SPECS and name in CRON_FLOWS and name in metrics.FLOWS, name
        assert FLOW_INFO[name]["label"] and FLOW_INFO[name]["description"], name
        assert job in JOB_WORDS, job


async def test_job_flow_writes_the_web_apps_log_lines_into_the_run_log(llm, web, caplog: pytest.LogCaptureFixture) -> None:
    """D-170: the web app returns the lines the job logged; the run log shows them, in order, at their level."""
    caplog.set_level(logging.INFO, logger="seo_agent.flows.jobs")
    web.job_lines = [
        {"time": "2026-12-05T03:23:14Z", "level": "info", "msg": "DataForSEO keyword metrics: 310 queries are stale", "fields": {"stale": 310}},
        {"time": "2026-12-05T03:23:15Z", "level": "warn", "msg": "seo job finished", "fields": {"outcome": "failed", "errorCode": "auth"}},
        {"level": "info", "msg": "   "},
        "not a line",
    ]
    web.job_status = "failed"
    await run(container(llm, web), "dataforseo_keywords_flow", {}, "manual")
    got = [(r.levelno, r.getMessage()) for r in caplog.records if r.getMessage().startswith("web app:")]
    assert got == [
        (logging.INFO, "web app: DataForSEO keyword metrics: 310 queries are stale (stale 310)"),
        (logging.WARNING, "web app: seo job finished (outcome failed, errorCode auth)"),
    ]


def test_relay_says_how_many_lines_the_web_app_left_out(caplog: pytest.LogCaptureFixture) -> None:
    from app.flows.jobs import relay_job_lines

    caplog.set_level(logging.INFO, logger="seo_agent.flows.jobs")
    assert relay_job_lines("retention", {"lines": [{"level": "info", "msg": "pruned"}], "droppedLines": 3}) == 1
    assert [r.getMessage() for r in caplog.records][-1].startswith("web app: 3 more lines of this job not shown here")
    assert relay_job_lines("retention", {}) == 0


async def test_internal_linking_merges_into_open_drafts(llm, web, retriever) -> None:
    c = memory_container(settings(), llm=llm, web=web, retriever=retriever)
    r = await run(c, "internal_linking_flow", {}, "cron")
    assert r["outputs"]["outcome"] == "links_added" and web.links_planned[0][0] == ARTICLE


async def test_reindex_and_ask_gaps_flows(llm, web) -> None:
    c = container(llm, web)
    assert (await run(c, "reindex_flow", {"full": False}, "cron"))["status"] == "succeeded"
    assert (await run(c, "ask_gaps_flow", {}, "cron"))["outputs"]["result"] == {"clustered": 3}


async def test_new_article_flow_and_the_editorial_crew_stay_removed(llm, web) -> None:
    """D-197: research first is the only drafting path. new_article_flow, its input and the Editorial crew are gone; old
    runs of it stay in the run history only."""
    import importlib.util

    from app.crews import config as crew_config
    from app.flows import CRON_FLOWS, DRAFTING_FLOWS, MCP_KICKOFF_ALLOWLIST, RETIRED_FLOWS, SPECS, check_kickoff
    from app.workflows.catalogue import DECLARED

    for name in ("app.flows.new_article", "app.crews.editorial", "app.crews.research_gate"):
        assert importlib.util.find_spec(name) is None, name
    import app.state as state

    assert not hasattr(state, "NewArticleInput") and not hasattr(state, "NewArticleState")
    assert "new_article_flow" in RETIRED_FLOWS
    assert not RETIRED_FLOWS & (set(SPECS) | CRON_FLOWS | MCP_KICKOFF_ALLOWLIST | set(DRAFTING_FLOWS) | {w.name for w in DECLARED})
    assert "content_research_agent_flow" in MCP_KICKOFF_ALLOWLIST and "content_research_agent_flow" in DRAFTING_FLOWS
    assert "editorial" not in crew_config.CREW_IDS and "editorial" not in crew_config.registry() and "editorial" in crew_config.RETIRED_CREW_IDS
    with pytest.raises(RunError) as e:
        check_kickoff("new_article_flow", "manual")
    assert e.value.status == 410 and "content_research_agent_flow" in str(e.value)
    c = memory_container(settings(), llm=llm, web=web)
    with pytest.raises(RunError) as e:
        await c.runner.kickoff("new_article_flow", {"draft_id": DRAFT, "calendar_id": CALENDAR})
    assert e.value.status in (404, 410)


# --- report_flow ---------------------------------------------------------------------------------------------------


class FakeReportCrew:
    def __init__(self, text: str):
        self.text = text

    async def run(self, report: dict[str, Any], facts: list[dict[str, str]]) -> ReportCrewResult:
        return ReportCrewResult(self.text, "completed", None, 1200, 0.001)


async def test_report_flow_stores_narrative_saves_pdf_and_notifies(llm, web) -> None:
    c = memory_container(settings(), llm=llm, web=web, report_crew=lambda: FakeReportCrew("Clicks rose 14.1% to 665; impressions reached 24,310 (+6.2%)."))
    r = await run(c, "report_flow", {"period": "weekly"}, "cron")
    assert r["status"] == "succeeded" and web.reports["rep-weekly"]["narrative"].startswith("Clicks rose")
    pdf = web.pdfs["rep-weekly"]
    assert pdf.startswith(b"%PDF-") and len(pdf) > 3000
    assert r["outputs"]["pdf"]["with_narrative"] is True and web.notified == ["rep-weekly"]


async def test_report_number_mismatch_fails_the_report(llm, web) -> None:
    c = memory_container(settings(), llm=llm, web=web, report_crew=lambda: FakeReportCrew("Clicks rose 18% to 700."))
    r = await run(c, "report_flow", {"period": "monthly"}, "cron")
    assert r["status"] == "failed" and r["outputs"]["outcome"] == "report_mismatch"
    assert "narrative" not in web.reports["rep-monthly"] and web.notified == []
    assert r["outputs"]["pdf"]["with_narrative"] is False  # the numbers-only PDF is still saved


# --- restarts and persistence --------------------------------------------------------------------------------------


async def test_orphaned_runs_are_failed_on_startup_and_their_draft_marked(llm, web) -> None:
    c = container(llm, web, FakeOptimizationCrew())
    web.drafts[DRAFT] = {"status": "generating"}  # what the web app reserves before a drafting run
    await c.store.create({"run_id": "r-1", "flow_name": "optimize_article_flow", "target_id": DRAFT, "draft_id": DRAFT, "status": "running", "inputs": OPT, "triggered_by": "manual"})
    assert await c.runner.recover() == []  # younger than ORPHAN_GRACE_S: may be another agent's kickoff (test_several_agents)
    assert await c.runner.recover(grace_s=0) == ["r-1"]
    assert c.store.rows["r-1"]["status"] == "failed" and web.drafts[DRAFT]["status"] == "generation_failed"


async def test_a_run_that_fails_releases_its_draft_but_never_a_saved_one(llm, web) -> None:
    class Broken(FakeOptimizationCrew):
        async def run(self, context: Any, **kw: Any) -> Any:
            raise RuntimeError("the gateway is gone")

    c = container(llm, web, Broken())
    web.drafts[DRAFT] = {"status": "generating"}
    got = await run(c, "optimize_article_flow", OPT)
    assert got["status"] == "failed" and web.drafts[DRAFT]["status"] == "generation_failed"
    web.drafts[DRAFT] = {"status": "ready_for_review"}  # a draft the owner can review is never flipped
    await c.runner._draft_failed("optimize_article_flow", DRAFT, "x")
    assert web.drafts[DRAFT]["status"] == "ready_for_review"


async def test_a_run_waits_for_a_busy_database_before_taking_its_lock(llm, web) -> None:
    import psycopg

    c = container(llm, web, FakeOptimizationCrew())
    real, tries, waits = c.runner.locks.acquire, [], []

    async def busy(key: str) -> Any:
        tries.append(key)
        if len(tries) < 3:
            raise psycopg.errors.ProtocolViolation("query_wait_timeout")
        return await real(key)

    async def no_sleep(s: float) -> None:
        waits.append(s)

    c.runner.locks.acquire, c.runner.deps.sleep = busy, no_sleep
    got = await run(c, "optimize_article_flow", OPT)
    assert got["status"] == "succeeded" and len(tries) == 3 and waits[:2] == [2.0, 5.0]


async def test_no_sqlite_or_crewai_memory_is_created(llm, web, tmp_path, monkeypatch) -> None:
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("CREWAI_STORAGE_DIR", str(tmp_path / "crewai"))
    await run(container(llm, web, FakeOptimizationCrew()), "optimize_article_flow", OPT)
    assert not [p for p in tmp_path.rglob("*") if p.suffix in (".db", ".sqlite", ".sqlite3", ".lance")]


def test_combine_weights_vector_similarity_and_shared_queries() -> None:
    from app.flows.maintenance import combine

    out = combine([("b", "/blog/b", 0.80), ("c", "/blog/c", 0.60)], {"istio mtls", "istio strict"}, {"/blog/b": set(), "/blog/c": {"istio mtls", "istio strict"}})
    assert [c["path"] for c in out] == ["/blog/c", "/blog/b"]  # shared queries outweigh a small similarity edge
    assert out[0]["sharedQueries"] == ["istio mtls", "istio strict"]


async def test_internal_linking_asks_search_console_once_per_run_not_per_article(llm, web, retriever, monkeypatch) -> None:
    # Phase 01 row 29 (G-PERF-4): one batched call for the article and its similar articles, each id fetched once.
    other = "22222222-2222-4222-8222-222222222222"

    async def similar(aid: str, k: int = 8) -> list[tuple[str, str, float]]:
        return [(other, "/blog/other", 0.9)]

    async def drafts(limit: int) -> list[str]:
        return [ARTICLE, other]

    monkeypatch.setattr(retriever, "similar_articles", similar)
    monkeypatch.setattr(web, "open_draft_articles", drafts)
    r = await run(memory_container(settings(), llm=llm, web=web, retriever=retriever), "internal_linking_flow", {}, "cron")
    assert r["status"] == "succeeded"
    asked = [c for c in web.calls if c[0] in ("gsc", "gsc_batch")]
    # The second article and its similar one were both fetched by the first batch: no second call.
    assert asked == [("gsc_batch", (ARTICLE, other))]


async def test_internal_linking_falls_back_to_per_article_calls_on_an_older_web_app(llm, web, retriever) -> None:
    from app.webapp import WebAppError

    async def no_batch(article_ids: list[str], limit: int = 20) -> dict[str, Any]:
        raise WebAppError(404, "not found", "not_found")

    web.gsc_queries_for_articles = no_batch  # type: ignore[method-assign]
    r = await run(memory_container(settings(), llm=llm, web=web, retriever=retriever), "internal_linking_flow", {}, "cron")
    assert r["outputs"]["outcome"] == "links_added" and ("gsc", ARTICLE) in web.calls
