"""CrewAI console, phases 2 and 3 (D-98): schedules and their dispatcher, the flow catalogue and Run with parameters,
crew configuration versions, and the crew test run (app/schedules.py, app/crews/config.py, app/flows/crew_test.py)."""

from __future__ import annotations

import json
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from app.crews import config as crew_config
from app.crews.report import ReportCrew, facts
from app.flows import CRON_FLOWS, SPECS, check_kickoff
from app.index import MemoryRetriever
from app.llm import FakeLlm
from app.main import create_app, memory_container
from app.runs import RunError
from app.schedules import MemoryScheduleStore, SchedulesUnavailable, discovery_precheck, dispatch, reverify_precheck, schedule_precheck
from tests.conftest import FakeWebApp, sample_report, settings

AUTH = {"Authorization": "Bearer " + "t" * 40}
NOW = datetime(2026, 11, 23, 6, 10, 30, tzinfo=UTC)  # a Monday, 06:10:30 UTC
ANSWER = "Thought: I now know the final answer\nFinal Answer: Clicks rose 14.1% to 665."


@pytest.fixture
def web() -> FakeWebApp:
    return FakeWebWithConfigs()


class FakeWebWithConfigs(FakeWebApp):
    """FakeWebApp plus GET /crew-configs (the active versions)."""

    def __init__(self, *a: Any, **kw: Any) -> None:
        super().__init__(*a, **kw)
        self.crew_rows: list[dict[str, Any]] = []
        self.crew_error: Exception | None = None

    async def crew_configs(self) -> list[dict[str, Any]]:
        self.calls.append(("crew_configs", None))
        if self.crew_error:
            raise self.crew_error
        return self.crew_rows


class Runner:
    """Records kickoffs; answers like FlowRunner (or raises what it is given)."""

    def __init__(self, answer: Any = None) -> None:
        self.calls: list[tuple[str, dict[str, Any], str, str | None]] = []
        self.keys: list[str | None] = []
        self.answer = answer

    async def kickoff(self, name: str, inputs: dict[str, Any], *, triggered_by: str, actor: str | None = None, idempotency_key: str | None = None) -> dict[str, Any]:
        self.calls.append((name, inputs, triggered_by, actor))
        self.keys.append(idempotency_key)
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer or {"run_id": str(uuid.uuid4()), "status": "queued", "existing": False}


# --- schedules ---------------------------------------------------------------------------------------------------------


async def test_a_due_schedule_starts_its_flow_once() -> None:
    store, runner = MemoryScheduleStore(), Runner()
    store.add(id="a", name="gsc-sync", flow_name="gsc_sync_flow", cron="10 6 * * *")
    store.add(id="b", name="report-weekly", flow_name="report_flow", cron="0 8 * * 1", inputs={"period": "weekly"})
    out = await dispatch(store, runner, schedulable=CRON_FLOWS, now=NOW)
    assert out["checked"] == 2 and [f["schedule"] for f in out["fired"]] == ["gsc-sync"]
    assert runner.calls == [("gsc_sync_flow", {}, "cron", "schedule:gsc-sync")]
    assert runner.keys == ["schedule:a:20261123T0610Z"]  # D-176: one run per schedule and slot, whatever claims it
    row = store.rows["a"]
    assert row["last_slot"] == "20261123T0610Z" and row["last_status"] == "started" and row["last_run_id"]
    # The next minute's call (or a retried CronJob) finds the slot taken: nothing starts twice.
    again = await dispatch(store, runner, schedulable=CRON_FLOWS, now=NOW + timedelta(minutes=1))
    assert again["fired"] == [] and len(runner.calls) == 1


async def test_missed_times_catch_up_once_and_only_inside_the_window() -> None:
    store, runner = MemoryScheduleStore(), Runner()
    store.add(id="a", name="tech-audit", flow_name="tech_audit_flow", cron="*/15 * * * *")
    # The agent was down from 05:20 to 06:10: of 05:30, 05:45 and 06:00 only the latest runs.
    out = await dispatch(store, runner, schedulable=CRON_FLOWS, now=datetime(2026, 11, 23, 6, 10, tzinfo=UTC))
    assert [f["slot"] for f in out["fired"]] == ["20261123T0600Z"]
    store.add(id="b", name="gsc-sync", flow_name="gsc_sync_flow", cron="10 6 * * *")
    late = await dispatch(store, runner, schedulable=CRON_FLOWS, now=NOW + timedelta(minutes=90), catchup=timedelta(minutes=60))
    assert "gsc-sync" not in [f["schedule"] for f in late["fired"]]  # 06:10 is more than an hour ago


async def test_a_new_or_edited_schedule_never_fires_a_time_that_has_passed() -> None:
    store, runner = MemoryScheduleStore(), Runner()
    store.add(id="a", name="gsc-sync", flow_name="gsc_sync_flow", cron="10 6 * * *", armed_at=NOW - timedelta(seconds=10))
    assert (await dispatch(store, runner, schedulable=CRON_FLOWS, now=NOW))["fired"] == []
    store.rows["a"]["armed_at"] = NOW - timedelta(minutes=5)
    assert len((await dispatch(store, runner, schedulable=CRON_FLOWS, now=NOW))["fired"]) == 1


class PeekWeb:
    """The web app's /editorial/reverify/next as the precheck sees it."""

    def __init__(self, answer: Any) -> None:
        self.answer = answer
        self.bodies: list[dict[str, Any]] = []

    async def reverify_next(self, body: dict[str, Any]) -> dict[str, Any]:
        self.bodies.append(body)
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


async def test_reverify_starts_no_pod_when_nothing_is_due() -> None:
    """G-PERF-3 (Phase 10): the hourly reverify slot starts a run only when a post is due or a person asked."""
    store, runner = MemoryScheduleStore(), Runner()
    store.add(id="r", name="reverify-published-posts", flow_name="reverify_published_flow", cron="10 * * * *")
    web = PeekWeb({"post": None, "due": False, "reason": "each of the 3 published posts was checked in the last 7 days", "posts": 3})
    out = await dispatch(store, runner, schedulable=CRON_FLOWS, now=NOW, prechecks={"reverify_published_flow": reverify_precheck(web)})
    assert runner.calls == []
    assert web.bodies == [{"runId": "schedule-precheck", "peek": True}]
    assert out["fired"][0]["status"] == "skipped"
    row = store.rows["r"]
    assert row["last_status"] == "skipped" and row["last_run_id"] is None
    assert row["last_error"].startswith("nothing due: each of the 3 published posts")
    # The same slot is not asked again.
    assert (await dispatch(store, runner, schedulable=CRON_FLOWS, now=NOW + timedelta(seconds=20), prechecks={"reverify_published_flow": reverify_precheck(web)}))["fired"] == []


@pytest.mark.parametrize(
    "answer",
    [
        {"post": None, "due": True, "reason": "it was never re-verified", "posts": 1},
        {"post": None, "reason": "an older web app answers without due"},  # no peek support: start as before
        RuntimeError("web app down"),  # a precheck never stops the run
    ],
)
async def test_reverify_starts_when_due_or_the_precheck_cannot_answer(answer: Any) -> None:
    store, runner = MemoryScheduleStore(), Runner()
    store.add(id="r", name="reverify-published-posts", flow_name="reverify_published_flow", cron="10 * * * *")
    out = await dispatch(store, runner, schedulable=CRON_FLOWS, now=NOW, prechecks={"reverify_published_flow": reverify_precheck(PeekWeb(answer))})
    assert [c[0] for c in runner.calls] == ["reverify_published_flow"]
    assert out["fired"][0]["status"] == "started"


class ScheduleWeb:
    """The web app's /editorial/topics/schedule/candidates with `peek`, as the schedule precheck sees it (KAN-239)."""

    def __init__(self, answer: Any) -> None:
        self.answer = answer
        self.bodies: list[dict[str, Any]] = []

    async def editorial_schedule_candidates(self, body: dict[str, Any]) -> dict[str, Any]:
        self.bodies.append(body)
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


@pytest.mark.parametrize(
    ("answer", "why"),
    [
        ({"peek": True, "waiting": 0, "paused": False, "due": False, "reason": "No valid topic waits for a date."}, "nothing to schedule: No valid topic waits for a date."),
        ({"peek": True, "waiting": 4, "paused": True, "due": False, "reason": "Editorial automation is paused: budget. Timed scheduling waits for Resume."}, "nothing to schedule: Editorial automation is paused"),
    ],
)
async def test_kan239_the_30_minute_schedule_starts_no_pod_with_nothing_waiting_or_while_paused(answer: dict[str, Any], why: str) -> None:
    store, runner = MemoryScheduleStore(), Runner()
    store.add(id="s", name="schedule-topics", flow_name="schedule_topic_flow", cron="*/30 * * * *")
    web = ScheduleWeb(answer)
    out = await dispatch(store, runner, schedulable=CRON_FLOWS, now=NOW, prechecks={"schedule_topic_flow": schedule_precheck(web)})
    assert runner.calls == [] and web.bodies == [{"runId": "schedule-precheck", "peek": True}]
    assert out["fired"][0]["status"] == "skipped" and store.rows["s"]["last_error"].startswith(why)


@pytest.mark.parametrize(
    "answer",
    [
        {"peek": True, "waiting": 3, "paused": False, "due": True, "reason": None},
        {"now": "2026-12-17T00:00:00Z", "topics": [], "maxPerRun": 1},  # an older web app ignores peek: start as before
        RuntimeError("web app down"),  # a precheck never stops the run
    ],
)
async def test_kan239_the_30_minute_schedule_starts_when_topics_wait_or_the_precheck_cannot_answer(answer: Any) -> None:
    store, runner = MemoryScheduleStore(), Runner()
    store.add(id="s", name="schedule-topics", flow_name="schedule_topic_flow", cron="*/30 * * * *")
    out = await dispatch(store, runner, schedulable=CRON_FLOWS, now=NOW, prechecks={"schedule_topic_flow": schedule_precheck(ScheduleWeb(answer))})
    assert [c[0] for c in runner.calls] == ["schedule_topic_flow"]
    assert out["fired"][0]["status"] == "started"


async def test_kan239_a_schedule_that_names_topics_is_never_prechecked() -> None:
    web = ScheduleWeb({"peek": True, "waiting": 0, "paused": True, "due": False, "reason": "paused"})
    assert await schedule_precheck(web)({"candidate_ids": ["00000000-0000-4000-8000-000000000001"]}) is None and web.bodies == []


class DiscoveryWeb:
    """The web app's /editorial/discovery/plan, as the discovery precheck sees it (Phase 01 follow-up, G-PERF-2)."""

    def __init__(self, answer: Any) -> None:
        self.answer = answer
        self.calls = 0

    async def editorial_discovery_plan(self) -> dict[str, Any]:
        self.calls += 1
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


@pytest.mark.parametrize(
    ("answer", "why"),
    [
        ({"enabled": True, "sources": {"x": {"due": False, "nextDueAt": "2026-12-18T06:00:00Z"}, "news": {"due": False}, "gsc": {"due": False}}}, "nothing due: no discovery source is due"),
        ({"enabled": False, "sources": {"x": {"due": True}}}, "discovery is switched off"),
    ],
)
async def test_g_perf_2_discovery_starts_no_pod_when_no_source_is_due_or_it_is_off(answer: dict[str, Any], why: str) -> None:
    store, runner = MemoryScheduleStore(), Runner()
    store.add(id="d", name="find-topics", flow_name="find_content_topics_flow", cron="0 * * * *")
    web = DiscoveryWeb(answer)
    out = await dispatch(store, runner, schedulable=CRON_FLOWS, now=NOW, prechecks={"find_content_topics_flow": discovery_precheck(web)})
    assert runner.calls == [] and web.calls == 1
    assert out["fired"][0]["status"] == "skipped" and store.rows["d"]["last_error"].startswith(why)


@pytest.mark.parametrize(
    "answer",
    [
        {"enabled": True, "sources": {"x": {"due": False}, "news": {"due": True}}},
        {"enabled": True, "sources": {"news": {}}},  # no due flag: the flow counts it as due, so does the check
        {"now": "2026-12-18T00:00:00Z"},  # not a plan the check understands: start as before
        RuntimeError("web app down"),  # a precheck never stops the run
    ],
)
async def test_g_perf_2_discovery_starts_when_a_source_is_due_or_the_plan_cannot_be_read(answer: Any) -> None:
    store, runner = MemoryScheduleStore(), Runner()
    store.add(id="d", name="find-topics", flow_name="find_content_topics_flow", cron="0 * * * *")
    out = await dispatch(store, runner, schedulable=CRON_FLOWS, now=NOW, prechecks={"find_content_topics_flow": discovery_precheck(DiscoveryWeb(answer))})
    assert [c[0] for c in runner.calls] == ["find_content_topics_flow"]
    assert out["fired"][0]["status"] == "started"


async def test_g_perf_2_run_now_is_never_prechecked() -> None:
    web = DiscoveryWeb({"enabled": False, "sources": {}})
    assert await discovery_precheck(web)({"force": True}) is None and web.calls == 0


async def test_prechecks_only_apply_to_their_own_flow() -> None:
    store, runner = MemoryScheduleStore(), Runner()
    store.add(id="a", name="gsc-sync", flow_name="gsc_sync_flow", cron="10 6 * * *")

    async def never(_: dict[str, Any]) -> str | None:
        raise AssertionError("not this flow's precheck")

    out = await dispatch(store, runner, schedulable=CRON_FLOWS, now=NOW, prechecks={"reverify_published_flow": never})
    assert out["fired"][0]["status"] == "started"


async def test_disabled_broken_and_unschedulable_schedules() -> None:
    store, runner = MemoryScheduleStore(), Runner()
    store.add(id="a", name="off", flow_name="gsc_sync_flow", cron="* * * * *", enabled=False)
    store.add(id="b", name="bad-cron", flow_name="gsc_sync_flow", cron="61 * * * *")
    store.add(id="c", name="bad-zone", flow_name="gsc_sync_flow", cron="* * * * *", timezone="Mars/Olympus")
    store.add(id="d", name="publish", flow_name="publish_flow", cron="* * * * *")
    out = await dispatch(store, runner, schedulable=CRON_FLOWS, now=NOW)
    assert {e["schedule"] for e in out["errors"]} == {"bad-cron", "bad-zone"}
    assert out["fired"] == [{"schedule": "publish", "flow": "publish_flow", "slot": "20261123T0610Z", "status": "failed", "run_id": None, "error": "publish_flow cannot be scheduled"}]
    assert runner.calls == [] and store.rows["d"]["last_status"] == "failed"


async def test_a_run_still_going_or_refused_inputs_are_recorded_on_the_schedule() -> None:
    store = MemoryScheduleStore()
    store.add(id="a", name="gsc-sync", flow_name="gsc_sync_flow", cron="* * * * *")
    await dispatch(store, Runner({"run_id": "r-old", "status": "running", "existing": True}), schedulable=CRON_FLOWS, now=NOW)
    assert store.rows["a"]["last_status"] == "already_running" and store.rows["a"]["last_run_id"] == "r-old"
    await dispatch(store, Runner(RunError(422, "invalid inputs for gsc_sync_flow: extra")), schedulable=CRON_FLOWS, now=NOW + timedelta(minutes=1))
    assert store.rows["a"]["last_status"] == "failed" and "invalid inputs" in store.rows["a"]["last_error"]


def test_only_schedulable_flows_start_as_cron_and_the_test_flow_only_by_hand() -> None:
    check_kickoff("gsc_sync_flow", "cron")
    with pytest.raises(RunError) as e:
        check_kickoff("optimize_article_flow", "cron")
    assert e.value.status == 403
    for trigger in ("cron", "flow", "mcp"):
        with pytest.raises(RunError):
            check_kickoff("crew_test_flow", trigger)
    check_kickoff("crew_test_flow", "manual")
    assert "crew_test_flow" not in CRON_FLOWS


def test_the_console_knows_every_flow_and_what_a_schedule_may_start() -> None:
    """src/lib/crewai/flows.ts: a flow missing from FLOWS shows "not known to this version of the console" on its run
    pages, and one missing from SCHEDULABLE_FLOWS cannot be given a schedule (seo_intel_sync_flow was both)."""
    import re

    from tests.moks_cms import www

    ts = www("src/lib/crewai/flows.ts").read_text()
    known = set(re.findall(r'^\s+F\("(\w+)"', ts, re.M))
    block = re.search(r"SCHEDULABLE_FLOWS: readonly string\[\] = \[(.*?)\];", ts, re.S)
    assert block, "SCHEDULABLE_FLOWS not found in src/lib/crewai/flows.ts"
    schedulable = set(re.findall(r'"(\w+)"', block.group(1)))
    assert sorted(set(SPECS) - known) == [], "add these flows to FLOWS in src/lib/crewai/flows.ts"
    assert sorted(known - set(SPECS)) == [], "FLOWS lists flows the agent does not have"
    assert schedulable == set(CRON_FLOWS)


def test_every_flow_list_follows_specs() -> None:
    """D-184: one registration source. Each list that names flows or crews is checked against SPECS and the crew
    registry, so a flow or crew a release adds or removes cannot leave a stale or missing name behind."""
    import re

    from app import metrics
    from app.crews.config import registry
    from app.flows import CREW_CATEGORIES
    from tests.moks_cms import www

    assert all(metrics.flow_label(name) == name for name in SPECS), "every flow has its own metric label"
    crews = set(registry())
    assert set(CREW_CATEGORIES) <= crews, f"CREW_CATEGORIES names crews that do not exist: {sorted(set(CREW_CATEGORIES) - crews)}"
    # BACKGROUND_FLOWS is not checked: it names a removed flow on purpose (its old runs stay out of the totals).
    ts = www("src/lib/crewai/flows.ts").read_text()
    crew_of = re.search(r"CREW_OF_FLOW: Record<string, string> = \{(.*?)\};", ts, re.S)
    assert crew_of, "CREW_OF_FLOW not found in src/lib/crewai/flows.ts"
    pairs = dict(re.findall(r"(\w+): \"(\w+)\"", crew_of.group(1)))
    assert set(pairs) <= set(SPECS), f"CREW_OF_FLOW names unknown flows: {sorted(set(pairs) - set(SPECS))}"
    assert set(pairs.values()) <= crews, f"CREW_OF_FLOW names unknown crews: {sorted(set(pairs.values()) - crews)}"


def test_the_dispatch_endpoint_and_the_trigger(web: FakeWebApp, llm: FakeLlm, monkeypatch) -> None:
    c = memory_container(settings(), llm=llm, web=web)
    c.schedules.add(id="a", name="ask-gaps", flow_name="ask_gaps_flow", cron="10 6 * * *")
    c.clock = lambda: NOW
    with TestClient(create_app(c)) as client:
        assert client.post("/schedules/dispatch").status_code == 401
        r = client.post("/schedules/dispatch", headers=AUTH)
        assert r.status_code == 200 and r.json()["fired"][0]["status"] == "started"
        run = c.store.rows[r.json()["fired"][0]["run_id"]]
        assert run["triggered_by"] == "cron" and run["actor"] == "schedule:ask-gaps"

        class Missing(MemoryScheduleStore):
            async def enabled(self) -> list[dict[str, Any]]:
                raise SchedulesUnavailable("table seo_flow_schedules is missing")

        c.schedules = Missing()
        assert client.post("/schedules/dispatch", headers=AUTH).status_code == 503

    from app import trigger

    calls: list[str] = []

    def post(url: str, json: object = None, headers: object = None, timeout: float = 0) -> httpx.Response:
        calls.append(url)
        return httpx.Response(200, json={"fired": []}, request=httpx.Request("POST", url))

    monkeypatch.setattr(trigger.httpx, "post", post)
    assert trigger.main(["dispatch"]) == 0
    assert calls[0] == "http://seo-agent.jithendar:8080/schedules/dispatch" and calls[1].endswith("/quitquitquit")
    assert trigger.main(["dispatch", "{}"]) == 2


def test_the_trigger_logs_a_reply_that_is_not_json(monkeypatch, capsys) -> None:
    from app import trigger

    def post(url: str, json: object = None, headers: object = None, timeout: float = 0) -> httpx.Response:
        if url.endswith("/quitquitquit"):
            return httpx.Response(200, request=httpx.Request("POST", url))
        text = "upstream connect error or disconnect/reset before headers. reset reason: connection termination"
        return httpx.Response(503, text=text, headers={"content-type": "text/plain", "server": "envoy"}, request=httpx.Request("POST", url))

    monkeypatch.setattr(trigger.httpx, "post", post)
    assert trigger.main(["dispatch"]) == 1
    line = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert line["status"] == 503 and line["error"] == "reply is not JSON" and line["server"] == "envoy"
    assert line["reply"].startswith("upstream connect error")


# --- flow catalogue and Run with parameters ----------------------------------------------------------------------------


def test_flow_catalogue_and_input_validation(web: FakeWebApp, llm: FakeLlm) -> None:
    c = memory_container(settings(), llm=llm, web=web)
    with TestClient(create_app(c)) as client:
        items = {f["name"]: f for f in client.get("/flows", headers=AUTH).json()["items"]}
        assert set(items) == set(SPECS)
        assert items["report_flow"]["schedulable"] and items["report_flow"]["crews"] == ["report"]
        assert items["report_flow"]["inputs_schema"]["properties"]["period"]["enum"] == ["weekly", "monthly"]
        assert items["publish_flow"]["approval_only"] and not items["publish_flow"]["schedulable"]
        assert items["optimize_article_flow"]["crews"] == ["optimization"] and items["content_ideas_flow"]["crews"] == ["promotion"]
        assert "new_article_flow" not in items  # removed in D-197: its old runs stay as history only
        ok = client.post("/flows/report_flow/validate", json={"inputs": {"period": "monthly"}}, headers=AUTH)
        assert ok.status_code == 200 and ok.json() == {"inputs": {"period": "monthly"}}
        bad = client.post("/flows/report_flow/validate", json={"inputs": {"period": "daily"}}, headers=AUTH)
        assert bad.status_code == 422 and "invalid inputs for report_flow" in bad.json()["error"]
        assert client.post("/flows/nope_flow/validate", json={"inputs": {}}, headers=AUTH).status_code == 404


# --- crew configuration ------------------------------------------------------------------------------------------------


def report() -> crew_config.CrewDef:
    return crew_config.registry()["report"]


def test_every_crew_has_a_definition_that_matches_its_code() -> None:
    reg = crew_config.registry()
    assert set(reg) == set(crew_config.CREW_IDS)
    for c in reg.values():
        assert {t.agent for t in c.tasks} <= {a.key for a in c.agents}, c.crew
        assert all(f in SPECS for f in c.replay), c.crew
        for t in c.tasks:  # the defaults pass their own validation
            assert set(crew_config.PLACEHOLDER.findall(t.instructions)) <= set(t.variables), (c.crew, t.key)
        assert len(crew_config.default_hash(c)) == 16


def test_overlay_validation_names_every_problem() -> None:
    with pytest.raises(crew_config.OverlayError) as e:
        crew_config.validate(
            crew_config.registry()["optimization"],
            {
                "agents": {"editor": {"tools": ["read_article", "gsc_queries_for_topic"], "model": "moks-cms-quality"}, "ghost": {"role": "x"}},
                "tasks": {"review": {"expected_output": "anything"}, "analyse": {"instructions": "Write about {topic} for {kind}."}, "nope": {"instructions": "x"}},
            },
        )
    text = "\n".join(e.value.issues)
    for part in ("agents.editor.tools: not allowed for this crew: gsc_queries_for_topic", "agents.ghost:", "tasks.review.expected_output: fixed by the code", "tasks.analyse.instructions: unknown placeholder {kind}, {topic}", "tasks.nope:"):
        assert part in text, part
    with pytest.raises(crew_config.OverlayError) as e2:
        crew_config.validate(report(), {"agents": {"analyst": {"max_tokens": 10, "surprise": 1}}})
    assert any("max_tokens" in i for i in e2.value.issues) and any("surprise" in i for i in e2.value.issues)
    # A model is any LiteLLM alias name (LiteLLM refuses one the key may not use); anything else is refused here.
    assert crew_config.validate(report(), {"agents": {"analyst": {"model": "moks-cms-quality"}}}).agents["analyst"].model == "moks-cms-quality"
    with pytest.raises(crew_config.OverlayError) as e3:
        crew_config.validate(report(), {"agents": {"analyst": {"model": "not an alias!"}}})
    assert any("agents.analyst.model" in i for i in e3.value.issues)


def test_normalize_keeps_only_what_differs_from_the_code() -> None:
    c = report()
    a = c.agent("analyst")
    ov = crew_config.validate(c, {"agents": {"analyst": {"role": a.role, "goal": "  " + a.goal + " ", "backstory": "Shorter.", "model": "claude-haiku-5-5"}}, "tasks": {"write": {"instructions": c.task("write").instructions}}})
    assert crew_config.normalize(c, ov) == {"agents": {"analyst": {"backstory": "Shorter.", "model": "claude-haiku-5-5"}}}
    assert crew_config.normalize(c, crew_config.validate(c, {})) == {}


def test_lenient_keeps_what_still_fits(caplog) -> None:
    kept = crew_config.lenient(report(), {"agents": {"analyst": {"backstory": "B"}, "gone": {"role": "x"}}, "tasks": {"write": {"instructions": "Use {nothing}."}}})
    assert kept == {"agents": {"analyst": {"backstory": "B"}}}
    assert crew_config.lenient(report(), "not a dict") == {}


def test_effective_applies_agents_tasks_and_placeholders() -> None:
    c = report()
    eff = crew_config.Effective(c, {"agents": {"analyst": {"role": "Writer", "model": "claude-opus-5-5", "max_iter": 2, "max_tokens": 2000}}, "tasks": {"write": {"instructions": "A {kind} note; keep {\"json\": 1} as is.", "expected_output": "Text."}}}, "version", 3)
    a = eff.agents()[0]
    assert (a.role, a.model, a.max_iter, a.max_tokens, a.goal) == ("Writer", "claude-opus-5-5", 2, 2000, c.agent("analyst").goal)
    assert eff.instructions("write", kind="monthly") == 'A monthly note; keep {"json": 1} as is.'
    assert eff.expected_output("write") == "Text." and eff.prompt_version == "seo-report-crew-v1+v3"
    assert crew_config.Effective(c, {}, "test", 4).prompt_version == "seo-report-crew-v1+test-v4"
    assert crew_config.Effective(c).prompt_version == "seo-report-crew-v1"
    opt = crew_config.registry()["optimization"]
    fixed = crew_config.Effective(opt, {"tasks": {"review": {"expected_output": "ignored"}}})
    assert fixed.expected_output("review") == opt.task("review").expected_output


async def test_a_crew_runs_its_active_version_and_falls_back_to_the_code(llm: FakeLlm, web: FakeWebWithConfigs) -> None:
    web.crew_rows = [{"crew": "report", "version": 7, "config": {"agents": {"analyst": {"model": "claude-opus-5-5"}}, "tasks": {"write": {"instructions": "Brief the owner on the {kind} numbers in three sentences."}}}}]
    llm.queue("report", ANSWER)
    r = await ReportCrew(settings(), llm, web, MemoryRetriever()).run(sample_report(), facts(sample_report()))
    assert r.status == "completed"
    call = llm.calls[-1]
    assert call.model == "claude-opus-5-5" and call.prompt_version == "seo-report-crew-v1+v7"
    assert "Brief the owner on the weekly numbers in three sentences." in call.user and "<data name=\"facts\">" in call.user
    # The web app cannot be reached: the code's defaults, never a failed run.
    web.crew_error = httpx.ConnectError("down")
    llm.queue("report", ANSWER)
    await ReportCrew(settings(), llm, web, MemoryRetriever()).run(sample_report(), facts(sample_report()))
    assert llm.calls[-1].prompt_version == "seo-report-crew-v1" and "Write the weekly SEO briefing in 120–250 words" in llm.calls[-1].user


async def test_the_crews_objective_is_one_line_in_every_agents_system_prompt(llm: FakeLlm, web: FakeWebWithConfigs) -> None:
    # A crew without an active version still gets its objective (the row has version and config null).
    web.crew_rows = [{"crew": "report", "version": None, "config": None, "objective": "  Weekly numbers\nthe owner acts on.  "}, {"crew": "optimization", "version": None, "config": None, "objective": "Not this crew's."}]
    llm.queue("report", ANSWER)
    await ReportCrew(settings(), llm, web, MemoryRetriever()).run(sample_report(), facts(sample_report()))
    system = "\n".join(llm.calls[-1].cached_system)
    assert "Crew objective: Weekly numbers the owner acts on." in system and "Not this crew's." not in system
    assert llm.calls[-1].prompt_version == "seo-report-crew-v1"  # no version: the code's prompts
    # With an active version too; and none at all when the objective is empty.
    web.crew_rows = [{"crew": "report", "version": 4, "config": {"tasks": {"write": {"instructions": "V4 {kind}."}}}, "objective": "Be brief."}]
    llm.queue("report", ANSWER)
    await ReportCrew(settings(), llm, web, MemoryRetriever()).run(sample_report(), facts(sample_report()))
    assert "Crew objective: Be brief." in "\n".join(llm.calls[-1].cached_system) and llm.calls[-1].prompt_version == "seo-report-crew-v1+v4"
    web.crew_rows = [{"crew": "report", "version": 4, "config": {"tasks": {"write": {"instructions": "V4 {kind}."}}}, "objective": ""}]
    llm.queue("report", ANSWER)
    await ReportCrew(settings(), llm, web, MemoryRetriever()).run(sample_report(), facts(sample_report()))
    assert "Crew objective" not in "\n".join(llm.calls[-1].cached_system)
    # A test run's override keeps the crew's objective.
    web.crew_rows = [{"crew": "report", "version": None, "config": None, "objective": "Be brief."}]
    token = crew_config.CREW_OVERRIDE.set({"report": {"config": {}, "version": None}})
    try:
        eff = await crew_config.load("report", web)
    finally:
        crew_config.CREW_OVERRIDE.reset(token)
    assert eff.source == "test" and eff.objective == "Be brief." and all(a.objective == "Be brief." for a in eff.agents())


def test_crew_endpoints(web: FakeWebApp, llm: FakeLlm) -> None:
    c = memory_container(settings(), llm=llm, web=web)
    with TestClient(create_app(c)) as client:
        items = {x["crew"]: x for x in client.get("/crews", headers=AUTH).json()["items"]}
        assert set(items) == set(crew_config.CREW_IDS) and "editorial" not in items  # removed in D-197
        op = items["optimization"]
        assert [t["key"] for t in op["tasks"]] == ["analyse", "edit", "review"]
        assert (op["replay_flows"] == ["optimize_article_flow"] and "fetch_allowlisted_docs" in op["tools"] and {"cms-claude-sonnet-latest", "ops-claude-haiku-latest"} <= set(op["models"]) and not [m for m in op["models"] if m.startswith("claude-")])
        assert next(t for t in op["tasks"] if t["key"] == "review")["output_editable"] is False
        ok = client.post("/crews/report/validate", json={"config": {"agents": {"analyst": {"backstory": "Short."}}}}, headers=AUTH)
        assert ok.status_code == 200 and ok.json()["config"] == {"agents": {"analyst": {"backstory": "Short."}}} and ok.json()["default_hash"] == items["report"]["default_hash"]
        bad = client.post("/crews/report/validate", json={"config": {"tasks": {"write": {"instructions": "{x}"}}}}, headers=AUTH)
        assert bad.status_code == 422 and bad.json()["issues"][0].startswith("tasks.write.instructions")
        assert client.post("/crews/nope/validate", json={"config": {}}, headers=AUTH).status_code == 404


# --- crew test runs (Replay) -------------------------------------------------------------------------------------------


async def source_report_run(c: Any) -> str:
    rid = str(uuid.uuid4())
    await c.store.create({"run_id": rid, "flow_name": "report_flow", "target_id": "weekly", "status": "succeeded", "inputs": {"period": "weekly"}, "triggered_by": "cron"})
    c.store.rows[rid]["state_json"] = {"id": rid, "period": "weekly", "numbers": sample_report()}
    return rid


async def test_a_test_run_replays_the_crew_with_the_edited_prompts_and_saves_nothing(llm: FakeLlm, web: FakeWebWithConfigs) -> None:
    c = memory_container(settings(), llm=llm, web=web, history=True)
    web.crew_rows = [{"crew": "report", "version": 2, "config": {"tasks": {"write": {"instructions": "ACTIVE VERSION {kind}"}}}}]
    src = await source_report_run(c)
    llm.queue("report", ANSWER)
    edited = {"tasks": {"write": {"instructions": "Edited: the {kind} briefing in two sentences."}}}
    r = await c.runner.kickoff("crew_test_flow", {"crew": "report", "source_run_id": src, "config": edited, "version": 3}, triggered_by="manual", actor="admin@example.com")
    run = await c.runner.wait(r["run_id"], 30)
    assert run["status"] == "succeeded", run.get("error")
    st = run["state_json"]
    assert st["outcome"] == "done" and st["result"]["narrative"] == "Clicks rose 14.1% to 665." and st["result"]["check"]["ok"]
    assert st["crew_config"] == {"crew": "report", "source": "test", "version": 3, "prompt_version": "seo-report-crew-v1+test-v3"}
    assert st["source"]["flow"] == "report_flow" and run["outputs"]["result"]["narrative"]
    call = llm.calls[-1]
    assert "Edited: the weekly briefing in two sentences." in call.user and "ACTIVE VERSION" not in call.user
    assert call.prompt_version == "seo-report-crew-v1+test-v3" and call.run_id == r["run_id"]
    assert not [x for x in web.calls if x[0] not in ("crew_configs", "agent_skills", "run_history_settings")]  # nothing saved
    await c.history.flush()
    steps = [s["step"] for s in c.history.sink.steps if s.get("run_id") == r["run_id"]]
    assert steps == ["load_source", "crew_report"], steps
    # The override is gone after the run: the next ordinary crew run uses the active version again.
    llm.queue("report", ANSWER)
    await ReportCrew(settings(), llm, web, MemoryRetriever()).run(sample_report(), facts(sample_report()))
    assert "ACTIVE VERSION weekly" in llm.calls[-1].user


async def test_a_test_run_refuses_a_bad_config_a_wrong_source_and_other_triggers(llm: FakeLlm, web: FakeWebApp) -> None:
    c = memory_container(settings(), llm=llm, web=web)
    src = await source_report_run(c)
    with pytest.raises(RunError) as e:
        await c.runner.kickoff("crew_test_flow", {"crew": "report", "source_run_id": src, "config": {"agents": {"analyst": {"tools": ["fetch_allowlisted_docs"]}}}})
    assert e.value.status == 422 and "not allowed for this crew" in str(e.value)
    with pytest.raises(RunError) as e:
        await c.runner.kickoff("crew_test_flow", {"crew": "report", "source_run_id": src}, triggered_by="mcp")
    assert e.value.status == 403
    r = await c.runner.kickoff("crew_test_flow", {"crew": "optimization", "source_run_id": src}, triggered_by="manual")
    run = await c.runner.wait(r["run_id"], 30)
    assert run["status"] == "failed" and "cannot be replayed by the optimization crew" in run["error"]
    with pytest.raises(RunError) as e:  # the removed Editorial crew (D-197) is no longer a crew to test
        await c.runner.kickoff("crew_test_flow", {"crew": "editorial", "source_run_id": src}, triggered_by="manual")
    assert e.value.status == 422
    r = await c.runner.kickoff("crew_test_flow", {"crew": "report", "source_run_id": str(uuid.uuid4())}, triggered_by="manual")
    run = await c.runner.wait(r["run_id"], 30)
    assert run["status"] == "failed" and "not found" in run["error"]


async def test_one_test_run_per_crew_at_a_time(llm: FakeLlm, web: FakeWebApp) -> None:
    c = memory_container(settings(), llm=llm, web=web)
    src = await source_report_run(c)
    first = await c.runner.kickoff("crew_test_flow", {"crew": "report", "source_run_id": src}, triggered_by="manual")
    second = await c.runner.kickoff("crew_test_flow", {"crew": "report", "source_run_id": src}, triggered_by="manual")
    assert second["existing"] and second["run_id"] == first["run_id"]
    other = await c.runner.kickoff("crew_test_flow", {"crew": "promotion", "source_run_id": src}, triggered_by="manual")
    assert not other["existing"]  # another crew's test runs alongside
    for r in (first, other):
        await c.runner.cancel(r["run_id"])


# --- the dispatcher's SQL on a real PostgreSQL -------------------------------------------------------------------------


async def test_pg_schedule_store_claims_each_slot_once() -> None:
    """PgScheduleStore against moks-cms migration 0037 (needs SEO_AGENT_TEST_DATABASE_URL and a moks-cms checkout)."""
    import os

    from psycopg.rows import dict_row
    from psycopg_pool import AsyncConnectionPool

    from app.flows.jobs import JOB_FLOW_CLASSES
    from app.flows.queue import QUEUE_FLOW_CLASSES
    from app.schedules import PgScheduleStore
    from tests.moks_cms import www

    url = os.environ.get("SEO_AGENT_TEST_DATABASE_URL")
    if not url:
        pytest.skip("set SEO_AGENT_TEST_DATABASE_URL to run the schedules SQL on a real PostgreSQL")
    migration = www("src/db/migrations/0037_crewai_schedules_crews.sql").read_text()
    cleanup = www("src/db/migrations/0054_clean_news_flows.sql").read_text()
    schema = f"sched_{uuid.uuid4().hex[:8]}"
    pool = AsyncConnectionPool(url, min_size=1, max_size=2, open=False, kwargs={"autocommit": True, "row_factory": dict_row, "options": f"-c search_path={schema}"})
    await pool.open()
    try:
        async with pool.connection() as c:
            await c.execute(f"create schema {schema}")
            for stmt in migration.split("--> statement-breakpoint"):
                if stmt.strip():
                    await c.execute(stmt)
            # Apply only the schedule cleanup statement from 0054 (crewai_flows table lives in migration 0041).
            await c.execute("delete from seo_flow_schedules where flow_name in ('news_dispatch_flow', 'news_style_review_flow', 'news_train_flow')")
            assert "news_dispatch_flow" in cleanup
            await c.execute("update seo_flow_schedules set armed_at = now() - interval '2 days'")
        store = PgScheduleStore(pool)
        rows = await store.enabled()
        # Schedulable without a built-in row (their schedules are the ones an admin adds): custom_flow (moks-seo-agent#34)
        # and seo_intel_sync_flow (moks-seo-agent#39, "schedule it after seo_ml_flow", seo-agent/README.md).
        # rag_reindex_flow (D-107) neither: Settings → Integrations → Hybrid RAG → Reindex all posts starts it.
        # x_topic_spikes_flow (D-140) neither: Settings → Search & SEO → Search Console & GA4 → X topic spikes (or its daily hourUtc) starts it.
        # backup_flow (D-108) neither: when a site backs up is its own choice (jithendar.com crewconfig: website-full-backup).
        # image_generation_flow and video_generation_flow (D-112) neither: a schedule for them carries an admin's own inputs.
        # The SEO jobs' own flows (D-170) neither: the web app's scheduler starts them at the times in the owner's SEO
        # settings ("No new schedule rows"); only gsc_sync_flow, ga4_sync_flow and tech_audit_flow keep their built-in rows.
        # The queue flows (D-171) neither: the web worker starts one when a queued job of its kind is due.
        job_flows = (set(JOB_FLOW_CLASSES) - {"gsc_sync_flow", "ga4_sync_flow", "tech_audit_flow"}) | set(QUEUE_FLOW_CLASSES)
        # The D-178 topic flows: find_content_topics_flow's hourly row comes from migrations 0075 and 0082 (not applied here;
        # test_tools_api checks it); validation and scheduling start from the flows before them, with no row.
        assert len(rows) == 12 and {r["flow_name"] for r in rows} == CRON_FLOWS - job_flows - {"custom_flow", "seo_intel_sync_flow", "rag_reindex_flow", "x_topic_spikes_flow", "backup_flow", "image_generation_flow", "video_generation_flow", "seo_strategist_flow", "content_performance_audit_flow", "find_content_topics_flow", "validate_calendar_topic_flow", "schedule_topic_flow", "editorial_feedback_flow", "news_train_flow", "reverify_published_flow"}
        runner = Runner()
        now = datetime.now(UTC).replace(hour=6, minute=10, second=5, microsecond=0)
        out = await dispatch(store, runner, schedulable=CRON_FLOWS, now=now)
        fired = {f["schedule"] for f in out["fired"]}
        assert "gsc-sync" in fired and all(f["status"] == "started" for f in out["fired"])
        again = await dispatch(store, runner, schedulable=CRON_FLOWS, now=now + timedelta(seconds=30))
        assert again["fired"] == []  # the same minute's slots are taken
        async with pool.connection() as c:
            row = await (await c.execute("select last_slot, last_status, last_run_id::text as run, last_error from seo_flow_schedules where name = 'gsc-sync'")).fetchone()
        assert row["last_slot"] == now.strftime("%Y%m%dT%H%MZ") and row["last_status"] == "started" and row["run"] and row["last_error"] is None
        gsc = next(str(r["id"]) for r in rows if r["name"] == "gsc-sync")
        assert not await store.claim(gsc, "19990101T0000Z")  # never an older slot than the last one
        await store.record(gsc, "other-slot", "failed", None, "x")  # a record for another slot changes nothing
        # G-PERF-3: migration 0103 lets a slot end `skipped`.
        async with pool.connection() as c:
            for stmt in www("src/db/migrations/0103_schedule_skipped.sql").read_text().split("--> statement-breakpoint"):
                if stmt.strip():
                    await c.execute(stmt)
            await c.execute("update seo_flow_schedules set last_slot = '20991231T0000Z' where name = 'gsc-sync'")
        await store.record(gsc, "20991231T0000Z", "skipped", None, "nothing due")
        async with pool.connection() as c:
            assert (await (await c.execute("select last_status from seo_flow_schedules where name = 'gsc-sync'")).fetchone())["last_status"] == "skipped"
            await c.execute("update seo_flow_schedules set last_status = 'started', last_slot = %(s)s where name = 'gsc-sync'", {"s": now.strftime("%Y%m%dT%H%MZ")})
        async with pool.connection() as c:
            assert (await (await c.execute("select last_status from seo_flow_schedules where name = 'gsc-sync'")).fetchone())["last_status"] == "started"
    finally:
        async with pool.connection() as c:
            await c.execute(f"drop schema {schema} cascade")
        await pool.close()
