"""The workflow engine (D-176, app/workflows/, docs/seo/EXECUTION.md "Workflows"): registration and its checks,
concurrent kickoffs, idempotency, retries with backoff, cancellation, recovery of stale runs and missed events, time
limits, event triggers between workflows, and the per-workflow Job (attempt names, metadata, resources, credentials).

Most tests drive FlowRunner with tiny fake flows (no CrewAI) so each behaviour is visible on its own; the isolated ones
use the fake cluster of test_execution.py; the last ones run the store's SQL on PostgreSQL with migration 0074."""

from __future__ import annotations

import asyncio
import copy
import uuid
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any

import pytest
import yaml
from pydantic import BaseModel, ConfigDict

from app import metrics
from app.execution.jobs import (
    ATTEMPT_LABEL,
    CONTAINER,
    CORRELATION_ANNOTATION,
    NAME_MAX,
    TRIGGER_LABEL,
    VERSION_ANNOTATION,
    build_job,
    job_name,
    withhold,
)
from app.execution.manager import ExecutionManager
from app.logs import JsonFormatter
from app.main import create_app, memory_container
from app.run_history import MemoryHistorySink, RunHistory
from app.runs import CURRENT_CORRELATION_ID, ISOLATED, FlowRunner, FlowSpec, MemoryFlowPersistence, MemoryLocks, MemoryRunStore, RunError, view
from app.workflows.definition import EventTrigger, Resources, RetryPolicy, WorkflowDefinition
from app.workflows.events import event_key
from app.workflows.registry import Registry, RegistryError, default_registry, default_subjects
from app.workflows.retry import backoff_s, max_attempts
from tests.conftest import settings
from tests.moks_cms import www
from tests.test_execution import FakeCluster
from tests.test_postgres import pool  # noqa: F401 - the PostgreSQL fixture

T0 = datetime(2026, 12, 6, 6, 0, tzinfo=UTC)


# --- fake flows ----------------------------------------------------------------------------------------------------


class In(BaseModel):
    model_config = ConfigDict(extra="forbid")
    target: str | None = None
    topic_id: str | None = None
    topic_ids: list[str] | None = None
    article_id: str | None = None


class State(BaseModel):
    outcome: str | None = None
    errors: list[str] = []
    tokens: int = 0
    cost_usd: float = 0.0
    article_id: str | None = None
    results: list[Any] | None = None


class Script:
    """What a fake flow does on each attempt, per flow name: "ok", "fail" (raises), "outcome" (reports failed), "slow"
    (sleeps until released), or a callable(inputs) → outputs dict."""

    def __init__(self) -> None:
        self.plan: dict[str, list[Any]] = {}
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.release: dict[str, asyncio.Event] = {}

    def next(self, flow: str) -> Any:
        steps = self.plan.get(flow) or ["ok"]
        return steps.pop(0) if len(steps) > 1 else steps[0]


def fake_flow(name: str, script: Script) -> Any:
    class Fake:
        def __init__(self) -> None:
            self.state = State()

        async def kickoff_async(self, inputs: dict[str, Any]) -> None:
            script.calls.append((name, inputs))
            what = script.next(name)
            self.state.tokens, self.state.cost_usd = 100, 0.01
            if what == "fail":
                raise RuntimeError(f"{name} broke")
            if what == "outcome":
                self.state.outcome, self.state.errors = "failed", ["the result was not good enough"]
                return
            if what == "slow":
                await script.release.setdefault(f"{name}:{inputs.get('target') or 'site'}", asyncio.Event()).wait()
            if callable(what):
                for k, v in (what(inputs) or {}).items():
                    setattr(self.state, k, v)
            self.state.outcome = self.state.outcome or "done"

    return lambda _deps, _persistence: Fake()


def make(declared: list[WorkflowDefinition], *, names: tuple[str, ...] = ("a_flow", "b_flow", "c_flow"), isolated: bool = False, timeout_s: float = 30, **kw: Any) -> tuple[FlowRunner, MemoryRunStore, Script, list[datetime]]:
    script = Script()
    now = [T0]
    store = MemoryRunStore(clock=lambda: now[0])
    specs = {n: FlowSpec(n, fake_flow(n, script), In, lambda i: str(i.get("target") or "site")) for n in names}

    async def no_sleep(_s: float) -> None:
        await asyncio.sleep(0)

    deps = SimpleNamespace(settings=settings(**kw), sleep=no_sleep, web=None, history=None)
    runner = FlowRunner(specs, store, MemoryLocks(), lambda: MemoryFlowPersistence().bind(store), deps, timeout_s=timeout_s, workflows=Registry(specs, declared))
    runner.isolated = isolated
    deps.runner = runner
    return runner, store, script, now


async def settle(runner: FlowRunner, seconds: float = 5) -> None:
    async with asyncio.timeout(seconds):
        while any(not t.done() for t in runner.tasks.values()):  # noqa: ASYNC110 - polls rows another task writes
            await asyncio.sleep(0.005)


async def due(runner: FlowRunner, now: list[datetime], store: MemoryRunStore, run_id: str) -> None:
    """Moves the store's clock past the run's next attempt and lets local mode start it."""
    now[0] = store.rows[run_id]["next_attempt_at"] + timedelta(seconds=1)
    assert await runner.requeue_retries() == [run_id]
    await settle(runner)


RETRYABLE = RetryPolicy(retryable=True)


# --- registration --------------------------------------------------------------------------------------------------


def test_the_registry_refuses_definitions_that_could_not_run() -> None:
    specs = {n: FlowSpec(n, fake_flow(n, Script()), In, lambda _i: "site") for n in ("a_flow", "b_flow", "c_flow", "publish_flow")}
    cases = [
        ([WorkflowDefinition("nope_flow")], "no flow of that name"),
        ([WorkflowDefinition("a_flow"), WorkflowDefinition("a_flow")], "declared twice"),
        ([WorkflowDefinition("a_flow", version=" ")], "empty version"),
        ([WorkflowDefinition("a_flow", after=(EventTrigger("nope_flow"),))], "unknown flow nope_flow"),
        ([WorkflowDefinition("a_flow", after=(EventTrigger("b_flow", when=frozenset({"retrying"})),))], "ends with"),
        ([WorkflowDefinition("a_flow", after=(EventTrigger("b_flow"),)), WorkflowDefinition("b_flow", after=(EventTrigger("a_flow"),))], "cycle"),
        ([WorkflowDefinition("a_flow", after=(EventTrigger("a_flow"),))], "cycle"),
        ([WorkflowDefinition("a_flow", after=(EventTrigger("b_flow"),)), WorkflowDefinition("b_flow", after=(EventTrigger("c_flow"),)), WorkflowDefinition("c_flow", after=(EventTrigger("a_flow"),))], r"cycle: (\w+) → \w+ → \w+ → \1"),
        ([WorkflowDefinition("publish_flow", after=(EventTrigger("a_flow"),))], "only a person may start it"),
        ([WorkflowDefinition("a_flow", retry=RetryPolicy(retryable=True, on=frozenset({"weather"})))], "unknown failures"),
        ([WorkflowDefinition("a_flow", credentials=frozenset({"aws"}))], "unknown credential"),
        ([WorkflowDefinition("a_flow", timeout_s=0)], "at least 1"),
    ]
    for declared, says in cases:
        with pytest.raises(RegistryError, match=says):
            Registry(specs, declared, approval_only=frozenset({"publish_flow"}))
    ok = Registry(specs, [WorkflowDefinition("b_flow", after=(EventTrigger("a_flow"),)), WorkflowDefinition("c_flow", after=(EventTrigger("a_flow"), EventTrigger("b_flow")))])
    assert [d.name for d, _t in ok.downstream("a_flow")] == ["b_flow", "c_flow"] and ok.upstream("c_flow") == ["a_flow", "b_flow"]
    assert ok.get("a_flow") == WorkflowDefinition("a_flow") and not ok.declared("a_flow")  # undeclared: the defaults


def test_every_flow_is_a_workflow_with_a_version_schemas_and_how_it_starts() -> None:
    from app.flows import APPROVAL_ONLY, CRON_FLOWS, SPECS

    r = default_registry()
    described = {w["name"]: w for w in r.describe(settings(flow_retry_attempts=3))}
    assert set(described) == set(SPECS)
    for name, w in described.items():
        assert w["version"] and w["inputs_schema"]["type"] == "object" and w["outputs_schema"]["type"] == "object"
        assert w["triggers"]["schedule"] == (name in CRON_FLOWS) and w["triggers"]["approval"] == (name in APPROVAL_ONLY)
        assert w["retry"]["attempts_now"] == (4 if w["retry"]["retryable"] else 1)
    # Before D-176 no run was retried: no flow that existed then is marked retryable. D-178's discovery and scheduling are
    # (idempotent ingestion per source item; atomic schedule claims), still only once the owner sets Automatic retries.
    assert {n for n, w in described.items() if w["retry"]["retryable"]} == {"find_content_topics_flow", "schedule_topic_flow"}
    # Flows that only call the web app's own jobs get neither the model's key nor moks-rag's.
    assert described["gsc_sync_flow"]["credentials"] == [] and described["backup_flow"]["credentials"] == [] and described["search_submission_flow"]["credentials"] == []
    assert described["optimize_article_flow"]["credentials"] is None  # everything the template mounts
    assert "new_article_flow" not in described  # removed in D-197


def test_get_workflows_lists_the_registry(llm, web) -> None:
    from fastapi.testclient import TestClient

    c = memory_container(settings(), llm=llm, web=web)
    with TestClient(create_app(c)) as client:
        r = client.get("/workflows", headers={"Authorization": "Bearer " + "t" * 40})
    assert r.status_code == 200
    items = {w["name"]: w for w in r.json()["items"]}
    assert items["publish_flow"]["triggers"]["manual"] is False and items["publish_flow"]["triggers"]["approval"] is True


def test_subject_ids_come_from_common_input_and_output_keys() -> None:
    got = default_subjects({"topic_ids": ["t1", "t2", "t1"], "article_id": "a1", "calendar_id": "c1", "other": 1}, {"article_id": "a2", "topic_id": None})
    assert got == {"topic_ids": ["t1", "t2"], "calendar_ids": ["c1"], "article_ids": ["a1", "a2"]}  # candidates and calendar items apart
    r = Registry({"a_flow": FlowSpec("a_flow", None, In, lambda _i: "site")}, [WorkflowDefinition("a_flow", subjects=lambda _i, _o: 1 / 0)])  # type: ignore[arg-type]
    assert r.subjects("a_flow", {"topic_id": "t9"}) == {"topic_ids": ["t9"], "calendar_ids": [], "article_ids": []}  # a broken extractor never blocks a run


def test_attempts_and_backoff_come_from_the_settings() -> None:
    s = settings(flow_retry_attempts=3, flow_retry_backoff_s=10, flow_retry_backoff_max_s=60)
    assert max_attempts(WorkflowDefinition("x"), s) == 1  # not retryable: the setting does not apply
    assert max_attempts(WorkflowDefinition("x", retry=RETRYABLE), s) == 4
    assert max_attempts(WorkflowDefinition("x", retry=RetryPolicy(retryable=True, max_attempts=2)), s) == 2  # the code's cap
    assert max_attempts(WorkflowDefinition("x", retry=RETRYABLE), settings()) == 1  # 0 retries, the default
    mid = lambda: 0.5  # noqa: E731 - no jitter
    assert [backoff_s(n, s, mid) for n in (1, 2, 3, 4, 5)] == [10, 20, 40, 60, 60]  # doubling, capped
    assert 8 <= backoff_s(1, s) <= 12  # ±20 %


# --- concurrency and idempotency ----------------------------------------------------------------------------------


async def test_concurrent_kickoffs_of_one_flow_and_target_make_one_run() -> None:
    runner, store, script, _ = make([])
    script.plan["a_flow"] = ["slow"]
    got = await asyncio.gather(*(runner.kickoff("a_flow") for _ in range(8)))
    assert len({g["run_id"] for g in got}) == 1 and sum(not g["existing"] for g in got) == 1
    script.release["a_flow:site"].set()
    await settle(runner)
    assert [r["status"] for r in store.rows.values()] == ["succeeded"]


async def test_the_same_idempotency_key_returns_the_same_run_even_after_it_ended() -> None:
    runner, store, _script, _ = make([])
    first = await runner.kickoff("a_flow", idempotency_key="k-1")
    await settle(runner)
    again = await asyncio.gather(*(runner.kickoff("a_flow", idempotency_key="k-1") for _ in range(3)))
    assert {g["run_id"] for g in again} == {first["run_id"]} and all(g["existing"] for g in again) and len(store.rows) == 1


async def test_a_workflow_limit_holds_further_runs_queued_in_local_mode() -> None:
    runner, store, script, _ = make([WorkflowDefinition("a_flow", max_concurrent=1)])
    script.plan["a_flow"] = ["slow"]
    one = await runner.kickoff("a_flow", {"target": "x"})
    two = await runner.kickoff("a_flow", {"target": "y"})
    await asyncio.sleep(0.05)
    assert store.rows[one["run_id"]]["status"] == "running" and store.rows[two["run_id"]]["status"] == "queued"
    script.release["a_flow:x"].set()
    async with asyncio.timeout(5):
        while store.rows[two["run_id"]]["status"] != "running":  # noqa: ASYNC110 - polls rows another task writes
            await asyncio.sleep(0.01)
    script.release["a_flow:y"].set()
    await settle(runner)
    assert {r["status"] for r in store.rows.values()} == {"succeeded"}


# --- retries ----------------------------------------------------------------------------------------------------------


async def test_a_retryable_run_waits_longer_each_time_then_succeeds_as_one_execution() -> None:
    runner, store, script, now = make([WorkflowDefinition("a_flow", retry=RETRYABLE)], flow_retry_attempts=2, flow_retry_backoff_s=10, flow_retry_backoff_max_s=100)
    script.plan["a_flow"] = ["fail", "fail", "ok"]
    before = metrics.FLOW_RETRIES.labels(flow="other", error_type="error")._value.get()
    r = await runner.kickoff("a_flow", {"topic_id": "t1"})
    await settle(runner)
    row = store.rows[r["run_id"]]
    assert row["status"] == "retrying" and row["attempt"] == 1 and row["max_attempts"] == 3 and row["error_type"] == "error"
    assert 8 <= (row["next_attempt_at"] - T0).total_seconds() <= 12 and row["finished_at"] is None
    # Nothing else may start for this flow + target while it waits.
    assert (await runner.kickoff("a_flow", {"topic_id": "t1"}))["existing"] is True
    await runner.requeue_retries()
    assert row["status"] == "retrying"  # not due yet
    first_wait_at = now[0] = row["next_attempt_at"] + timedelta(seconds=1)
    await runner.requeue_retries()
    await settle(runner)
    assert row["status"] == "retrying" and row["attempt"] == 2
    assert 16 <= (row["next_attempt_at"] - first_wait_at).total_seconds() <= 24  # twice the first wait
    await due(runner, now, store, r["run_id"])
    assert row["status"] == "succeeded" and row["attempt"] == 3 and row["error"] is None and row["error_type"] is None
    v = view(row)
    assert v["retry_count"] == 2 and [a["attempt"] for a in v["attempts"]] == [1, 2] and all(a["error"] == "RuntimeError: a_flow broke" for a in v["attempts"])
    assert v["total_tokens"] == 300 and v["topic_ids"] == ["t1"] and v["workflow_version"] == "1"
    assert len(script.calls) == 3 and metrics.FLOW_RETRIES.labels(flow="other", error_type="error")._value.get() == before + 2


async def test_when_the_attempts_run_out_the_run_fails_with_every_attempt_recorded() -> None:
    runner, store, script, now = make([WorkflowDefinition("a_flow", retry=RETRYABLE)], flow_retry_attempts=1)
    script.plan["a_flow"] = ["fail"]
    r = await runner.kickoff("a_flow")
    await settle(runner)
    await due(runner, now, store, r["run_id"])
    row = store.rows[r["run_id"]]
    assert row["status"] == "failed" and row["attempt"] == 2 and len(row["attempts"]) == 1 and row["finished_at"] is not None


@pytest.mark.parametrize(("declared", "plan", "retries"), [([], "fail", 3), ([WorkflowDefinition("a_flow", retry=RETRYABLE)], "outcome", 3), ([WorkflowDefinition("a_flow", retry=RETRYABLE)], "fail", 0)])
async def test_runs_that_may_not_be_retried_end_at_once(declared, plan, retries) -> None:
    """Not marked retryable (every flow before D-176), a reported failed result, or 0 retries in the settings."""
    runner, store, script, _ = make(declared, flow_retry_attempts=retries)
    script.plan["a_flow"] = [plan]
    r = await runner.kickoff("a_flow")
    await settle(runner)
    row = store.rows[r["run_id"]]
    assert row["status"] == "failed" and row["error_type"] == ("outcome" if plan == "outcome" else "error") and row["attempts"] == []


async def test_a_person_can_retry_now_or_rerun_an_ended_run_once() -> None:
    runner, store, script, _ = make([WorkflowDefinition("a_flow", retry=RETRYABLE)], flow_retry_attempts=1, flow_retry_backoff_s=3600)
    script.plan["a_flow"] = ["fail", "ok"]
    r = await runner.kickoff("a_flow")
    await settle(runner)
    assert store.rows[r["run_id"]]["status"] == "retrying"
    got = await runner.retry(r["run_id"], actor="admin")  # skips the hour's wait
    await settle(runner)
    assert got["retry"] == "now" and store.rows[r["run_id"]]["status"] == "succeeded"
    with pytest.raises(RunError) as e:
        await runner.retry(r["run_id"])
    assert e.value.status == 409  # it succeeded
    script.plan["b_flow"] = ["fail"]
    b = await runner.kickoff("b_flow", correlation_id="chain-1")
    await settle(runner)
    again = await runner.retry(b["run_id"], actor="admin")
    twice = await runner.retry(b["run_id"], actor="admin")
    await settle(runner)
    new = store.rows[again["run_id"]]
    assert again["existing"] is False and twice == {**twice, "run_id": again["run_id"], "existing": True}
    assert new["trigger_run_id"] == b["run_id"] and new["triggered_by"] == "manual" and new["correlation_id"] == "chain-1"


# --- cancellation ----------------------------------------------------------------------------------------------------


async def test_a_run_waiting_to_retry_can_be_cancelled_and_never_starts_again() -> None:
    runner, store, script, now = make([WorkflowDefinition("a_flow", retry=RETRYABLE)], flow_retry_attempts=3)
    script.plan["a_flow"] = ["fail"]
    r = await runner.kickoff("a_flow")
    await settle(runner)
    assert (await runner.cancel(r["run_id"]))["status"] == "cancelled"
    now[0] = T0 + timedelta(days=1)
    assert await runner.requeue_retries() == []
    row = store.rows[r["run_id"]]
    assert row["status"] == "cancelled" and row["error_type"] == "cancelled" and len(script.calls) == 1


async def test_cancelling_a_running_run_stops_it() -> None:
    runner, store, script, _ = make([WorkflowDefinition("a_flow", retry=RETRYABLE)], flow_retry_attempts=3)
    script.plan["a_flow"] = ["slow"]
    r = await runner.kickoff("a_flow")
    await asyncio.sleep(0.02)
    await runner.cancel(r["run_id"])
    await settle(runner)
    assert store.rows[r["run_id"]]["status"] == "cancelled"  # a cancel is never retried


async def test_a_run_cancelled_elsewhere_keeps_that_end_when_its_flow_finishes_late() -> None:
    """D-340: another agent cancels the row while this process is still running the flow; the late success must not
    overwrite the cancel (a cancelled run never resumes or turns succeeded)."""
    runner, store, script, _ = make([WorkflowDefinition("a_flow")])
    script.plan["a_flow"] = ["slow"]
    r = await runner.kickoff("a_flow")
    await asyncio.sleep(0.02)
    store.rows[r["run_id"]].update(status="cancelled", error="cancelled", error_type="cancelled")  # another pod's cancel
    script.release["a_flow:site"].set()
    await settle(runner)
    row = store.rows[r["run_id"]]
    assert row["status"] == "cancelled" and row["error_type"] == "cancelled" and row["error"] == "cancelled"


async def test_a_queued_run_cancelled_while_it_waits_for_a_slot_never_starts() -> None:
    """D-340: the local start moves a run from queued to running only while it is still queued."""
    runner, store, script, _ = make([WorkflowDefinition("a_flow", max_concurrent=1)])
    script.plan["a_flow"] = ["slow"]
    one = await runner.kickoff("a_flow", {"target": "x"})
    two = await runner.kickoff("a_flow", {"target": "y"})
    await asyncio.sleep(0.05)
    assert store.rows[two["run_id"]]["status"] == "queued"
    store.rows[two["run_id"]].update(status="cancelled", error_type="cancelled")  # cancelled by another agent
    script.release["a_flow:x"].set()
    script.release["a_flow:y"] = asyncio.Event()
    script.release["a_flow:y"].set()
    await settle(runner)
    assert [c[1].get("target") for c in script.calls] == ["x"]
    assert store.rows[one["run_id"]]["status"] == "succeeded" and store.rows[two["run_id"]]["status"] == "cancelled"


# --- time limits -------------------------------------------------------------------------------------------------------


async def test_a_run_over_its_time_limit_ends_timed_out_or_is_retried() -> None:
    runner, store, script, now = make([WorkflowDefinition("b_flow", retry=RETRYABLE)], timeout_s=0.05, flow_retry_attempts=1)
    script.plan["a_flow"] = script.plan["b_flow"] = ["slow"]
    a = await runner.kickoff("a_flow")
    b = await runner.kickoff("b_flow")
    await settle(runner)
    row = store.rows[a["run_id"]]
    assert row["status"] == "timed_out" and row["error_type"] == "timeout" and "time limit" in row["error"]
    assert store.rows[b["run_id"]]["status"] == "retrying" and store.rows[b["run_id"]]["error_type"] == "timeout"
    await due(runner, now, store, b["run_id"])
    assert store.rows[b["run_id"]]["status"] == "timed_out" and store.rows[b["run_id"]]["attempt"] == 2


async def test_a_workflow_time_limit_wins_over_the_global_one() -> None:
    runner, _store, _script, _ = make([WorkflowDefinition("a_flow", timeout_s=1)], timeout_s=60)
    assert runner.time_limit("a_flow") == 1 and runner.time_limit("b_flow") == 60


# --- outputs ---------------------------------------------------------------------------------------------------------


class Out(BaseModel):
    article_id: str


async def test_outputs_that_do_not_fit_the_declared_schema_fail_the_run() -> None:
    runner, store, script, _ = make([WorkflowDefinition("a_flow", version="2", output_model=Out), WorkflowDefinition("b_flow", output_model=Out)])
    script.plan["b_flow"] = [lambda _i: {"article_id": "post-1"}]
    a, b = await runner.kickoff("a_flow"), await runner.kickoff("b_flow")
    await settle(runner)
    assert store.rows[a["run_id"]]["status"] == "failed" and store.rows[a["run_id"]]["error_type"] == "output" and "version 2" in store.rows[a["run_id"]]["error"]
    assert store.rows[b["run_id"]]["status"] == "succeeded" and store.rows[b["run_id"]]["article_ids"] == ["post-1"]  # from the outputs


# --- recovery ---------------------------------------------------------------------------------------------------------


async def test_the_sweep_fails_or_retries_orphans_and_leaves_waiting_retries_alone() -> None:
    runner, store, _script, now = make([WorkflowDefinition("b_flow", retry=RETRYABLE)], flow_retry_attempts=1)
    for flow in ("a_flow", "b_flow"):  # rows of an agent that died mid-run: nothing holds their locks
        await store.create({"run_id": f"{flow}-orphan", "flow_name": flow, "target_id": "site", "status": "running", "inputs": {}, "triggered_by": "cron", "max_attempts": 2 if flow == "b_flow" else 1})
    await store.create({"run_id": "waiting", "flow_name": "c_flow", "target_id": "site", "status": "retrying", "inputs": {}, "triggered_by": "cron", "next_attempt_at": T0 + timedelta(hours=1)})
    now[0] = T0 + timedelta(minutes=5)
    assert sorted(await runner.recover()) == ["a_flow-orphan", "b_flow-orphan"]
    assert store.rows["a_flow-orphan"]["status"] == "failed" and store.rows["a_flow-orphan"]["error_type"] == "lost"
    assert store.rows["b_flow-orphan"]["status"] == "retrying"  # lost is retried for a retryable workflow
    assert store.rows["waiting"]["status"] == "retrying"


# --- event triggers -------------------------------------------------------------------------------------------------


CHAIN = [
    WorkflowDefinition("b_flow", after=(EventTrigger("a_flow", inputs=lambda run: {"topic_ids": run["topic_ids"], "target": "b"}),)),
    WorkflowDefinition("c_flow", after=(EventTrigger("b_flow", when=frozenset({"succeeded", "failed"})),)),
]


async def test_an_ended_run_starts_the_workflows_that_wait_for_it_with_its_correlation_id() -> None:
    runner, store, script, _ = make(CHAIN)
    script.plan["b_flow"] = ["fail"]
    a = await runner.kickoff("a_flow", {"topic_ids": ["t1", "t2"]}, correlation_id="chain-7")
    async with asyncio.timeout(5):
        while len(store.rows) < 3 or any(r["status"] in ("queued", "running") for r in store.rows.values()):  # noqa: ASYNC110 - polls rows another task writes
            await asyncio.sleep(0.01)
    rows = {r["flow_name"]: r for r in store.rows.values()}
    b, c = rows["b_flow"], rows["c_flow"]
    assert b["triggered_by"] == "event" and b["trigger_run_id"] == a["run_id"] and b["inputs"] == {"topic_ids": ["t1", "t2"], "target": "b"}
    assert b["topic_ids"] == ["t1", "t2"] and b["idempotency_key"] == event_key(a["run_id"], "b_flow") and b["actor"] == "event:a_flow #1"
    assert c["trigger_run_id"] == b["run_id"] and b["status"] == "failed"  # c waits for b to succeed or fail
    assert {r["correlation_id"] for r in rows.values()} == {"chain-7"} and not any(r["events_pending"] for r in rows.values())
    assert view(b)["trigger_type"] == "event"


async def test_no_event_fires_for_an_end_nothing_waits_for() -> None:
    runner, store, script, _ = make(CHAIN)
    script.plan["a_flow"] = ["fail"]
    await runner.kickoff("a_flow")
    await settle(runner)
    assert [r["flow_name"] for r in store.rows.values()] == ["a_flow"] and not store.rows[next(iter(store.rows))]["events_pending"]


async def test_an_event_for_a_busy_workflow_waits_and_starts_it_once_that_run_ends() -> None:
    runner, store, script, now = make(CHAIN)
    script.plan["b_flow"] = ["slow", "ok"]
    busy = await runner.kickoff("b_flow", {"target": "b"})
    a = await runner.kickoff("a_flow")
    await asyncio.sleep(0.05)
    assert store.rows[a["run_id"]]["events_pending"] is True  # b_flow already runs for target "b"
    script.release["b_flow:b"].set()
    await settle(runner)
    now[0] = T0 + timedelta(minutes=1)
    await runner.fire_pending_events()
    await settle(runner)
    await runner.fire_pending_events()  # again: nothing new (idempotency key)
    after = [r for r in store.rows.values() if r["flow_name"] == "b_flow" and r["run_id"] != busy["run_id"]]
    assert len(after) == 1 and after[0]["trigger_run_id"] == a["run_id"] and store.rows[a["run_id"]]["events_pending"] is False


async def test_events_a_dead_process_did_not_fire_are_fired_by_the_sweep_once() -> None:
    runner, store, _script, now = make(CHAIN)
    await store.create({"run_id": "ended", "flow_name": "a_flow", "target_id": "site", "status": "succeeded", "inputs": {}, "triggered_by": "cron", "events_pending": True, "topic_ids": ["t5"], "correlation_id": "c-1"})
    now[0] = T0 + timedelta(seconds=30)
    assert await runner.fire_pending_events() == 1
    await settle(runner)
    assert await runner.fire_pending_events() == 0
    started = [r for r in store.rows.values() if r["flow_name"] == "b_flow"]
    assert len(started) == 1 and started[0]["inputs"]["topic_ids"] == ["t5"] and started[0]["correlation_id"] == "c-1"


async def test_a_refused_event_is_recorded_and_not_tried_again() -> None:
    runner, store, _script, _now = make(CHAIN)

    class Off:
        async def check(self, name: str, *, child: bool = False) -> None:
            if name == "b_flow":
                raise RunError(409, "b_flow is switched off in the admin")

    runner.switches = Off()
    a = await runner.kickoff("a_flow")
    await settle(runner)
    assert [r["flow_name"] for r in store.rows.values()] == ["a_flow"] and store.rows[a["run_id"]]["events_pending"] is False
    with pytest.raises(RunError) as e:
        await runner.kickoff("a_flow", triggered_by="event")  # a_flow has no event trigger
    assert e.value.status == 403


async def test_events_wait_for_the_end_of_the_last_attempt() -> None:
    runner, store, script, now = make([WorkflowDefinition("a_flow", retry=RETRYABLE), *CHAIN], flow_retry_attempts=1)
    script.plan["a_flow"] = ["fail", "ok"]
    a = await runner.kickoff("a_flow")
    await settle(runner)
    assert len(store.rows) == 1  # retrying: not an end
    await due(runner, now, store, a["run_id"])
    async with asyncio.timeout(5):
        while not any(r["flow_name"] == "b_flow" for r in store.rows.values()):  # noqa: ASYNC110 - polls rows another task writes
            await asyncio.sleep(0.01)


# --- isolated execution -------------------------------------------------------------------------------------------------


@pytest.fixture
def template(tmp_path) -> str:
    t = {
        "apiVersion": "batch/v1",
        "kind": "Job",
        "spec": {
            "template": {
                "spec": {
                    "containers": [{"name": CONTAINER, "image": "runner:sha-{build}", "resources": {"requests": {"cpu": "250m", "memory": "768Mi"}, "limits": {"cpu": "1", "memory": "1280Mi"}}}],
                    "volumes": [
                        {
                            "name": "secrets",
                            "projected": {
                                "sources": [
                                    {"secret": {"name": "db", "items": [{"key": "uri", "path": "DATABASE_URL"}]}},
                                    {"secret": {"name": "env", "items": [{"key": "SEO_AGENT_CALLBACK_TOKEN", "path": "SEO_AGENT_CALLBACK_TOKEN"}, {"key": "LITELLM_API_KEY", "path": "LITELLM_API_KEY"}]}},
                                    {"secret": {"name": "rag", "optional": True, "items": [{"key": "RAG_API_URL", "path": "RAG_API_URL"}, {"key": "RAG_BEARER_TOKEN", "path": "RAG_BEARER_TOKEN"}]}},
                                ]
                            },
                        }
                    ],
                }
            }
        },
    }
    path = tmp_path / "job.yaml"
    path.write_text(yaml.safe_dump(t))
    return str(path)


def test_a_job_carries_its_attempt_metadata_resources_and_only_its_credentials(template) -> None:
    t = yaml.safe_load(open(template))
    job = build_job(
        t, run_id="r1", flow="gsc_sync_flow", run_number=12, namespace="runs", env={"LITELLM_BASE_URL": "http://llm", "LITELLM_API_KEY": "leak"}, deadline_s=700, ttl_s=600, build="abc",
        attempt=3, triggered_by="event", version="2", correlation_id="chain 1", resources=Resources(memory_request="1Gi", memory_limit="2Gi").as_k8s(), credentials=frozenset(),
    )  # fmt: skip
    meta, pod = job["metadata"], job["spec"]["template"]
    assert meta["name"] == "gsc-sync-flow-12-retry2" and meta["labels"][ATTEMPT_LABEL] == "3" and meta["labels"][TRIGGER_LABEL] == "event"
    assert meta["annotations"][VERSION_ANNOTATION] == "2" and pod["metadata"]["annotations"][CORRELATION_ANNOTATION] == "chain 1"
    c = pod["spec"]["containers"][0]
    assert c["resources"] == {"requests": {"cpu": "250m", "memory": "1Gi"}, "limits": {"cpu": "1", "memory": "2Gi"}}
    assert c["image"] == "runner:sha-abc" and job["spec"]["activeDeadlineSeconds"] == 700
    names = {e["name"] for e in c["env"]}
    assert "LITELLM_API_KEY" not in names and "LITELLM_BASE_URL" in names  # a key from the config is withheld too
    files = [i["path"] for s in pod["spec"]["volumes"][0]["projected"]["sources"] for i in s["secret"]["items"]]
    assert files == ["DATABASE_URL", "SEO_AGENT_CALLBACK_TOKEN"]  # the rag source had nothing left and is gone
    everything = copy.deepcopy(t["spec"]["template"]["spec"])
    assert withhold(everything, None) == set() and everything == t["spec"]["template"]["spec"]  # undeclared: unchanged
    only_llm = copy.deepcopy(t["spec"]["template"]["spec"])
    assert withhold(only_llm, frozenset({"llm"})) == {"RAG_API_URL", "RAG_BEARER_TOKEN"}


def test_retry_job_names_stay_within_the_limit() -> None:
    assert job_name("backup_flow", 12, "r") == "backup-flow-12" and job_name("backup_flow", 12, "r", 2) == "backup-flow-12-retry1"
    long = job_name("x" * 80 + "_flow", 123456, "r", 10)
    assert len(long) <= NAME_MAX and long.endswith("-123456-retry9")


def isolated(template: str, declared: list[WorkflowDefinition], **kw: Any) -> tuple[FlowRunner, MemoryRunStore, Script, list[datetime], ExecutionManager, FakeCluster]:
    runner, store, script, now = make(declared, isolated=True, flow_execution=ISOLATED, flow_runs_namespace="runs", flow_job_template=template, **kw)
    cluster = FakeCluster()
    manager = ExecutionManager(runner, cluster, runner.deps.settings, now=lambda: datetime.now(UTC))  # type: ignore[arg-type]
    runner.wake = manager.wake
    return runner, store, script, now, manager, cluster


async def test_a_lost_pod_is_retried_in_a_new_job_and_the_old_one_is_only_removed(template) -> None:
    runner, store, _script, now, manager, cluster = isolated(template, [WorkflowDefinition("a_flow", retry=RETRYABLE)], flow_retry_attempts=1, flow_job_keep_s=0)
    r = await runner.kickoff("a_flow", correlation_id="c-9")
    await manager.tick()
    [first] = cluster.created
    assert first["metadata"]["name"] == "a-flow-1" and first["metadata"]["labels"][ATTEMPT_LABEL] == "1"
    await store.claim(r["run_id"])
    cluster.pods[r["run_id"]] = [{"status": {"containerStatuses": [{"name": CONTAINER, "state": {"terminated": {"reason": "OOMKilled", "exitCode": 137}}}]}}]
    cluster.end(r["run_id"], "Failed", "BackoffLimitExceeded")
    await manager.tick()
    row = store.rows[r["run_id"]]
    assert row["status"] == "retrying" and row["error_type"] == "lost" and "out of memory" in row["error"]
    now[0] = row["next_attempt_at"] + timedelta(seconds=1)
    await manager.tick()  # due: queued as attempt 2, a new Job; the failed Job of attempt 1 is not read as its end
    assert row["status"] == "queued" and row["attempt"] == 2
    second = cluster.created[-1]
    assert second["metadata"]["name"] == "a-flow-1-retry1" and second["metadata"]["labels"][ATTEMPT_LABEL] == "2"
    assert second["metadata"]["annotations"][CORRELATION_ANNOTATION] == "c-9"
    assert "a-flow-1" in cluster.deleted and "a-flow-1-retry1" in cluster.jobs


async def test_a_job_deadline_ends_the_run_timed_out(template) -> None:
    runner, store, _script, _now, manager, cluster = isolated(template, [])
    r = await runner.kickoff("a_flow")
    await manager.tick()
    await store.claim(r["run_id"])
    cluster.end(r["run_id"], "Failed", "DeadlineExceeded")
    await manager.tick()
    assert store.rows[r["run_id"]]["status"] == "timed_out" and store.rows[r["run_id"]]["error_type"] == "timeout"


async def test_the_manager_keeps_a_workflow_to_its_own_limit_of_pods(template) -> None:
    runner, store, _script, _now, manager, cluster = isolated(template, [WorkflowDefinition("a_flow", max_concurrent=1, timeout_s=120)])
    one = await runner.kickoff("a_flow", {"target": "x"})
    await runner.kickoff("a_flow", {"target": "y"})
    await runner.kickoff("b_flow")
    await manager.tick()
    assert sorted(j["metadata"]["labels"]["seo-agent/flow"] for j in cluster.created) == ["a_flow", "b_flow"]
    assert next(j for j in cluster.created if j["metadata"]["labels"]["seo-agent/flow"] == "a_flow")["spec"]["activeDeadlineSeconds"] == 120 + runner.deps.settings.flow_pod_start_s
    await store.claim(one["run_id"])
    await store.update(one["run_id"], status="succeeded", finished_at=datetime.now(UTC))
    cluster.end(one["run_id"], "Complete")
    await manager.tick()
    assert sum(j["metadata"]["labels"]["seo-agent/flow"] == "a_flow" for j in cluster.created) == 2


async def test_a_run_pod_records_a_retry_and_exits(template) -> None:
    runner, store, script, _now, _manager, _cluster = isolated(template, [WorkflowDefinition("a_flow", retry=RETRYABLE)], flow_retry_attempts=2)
    script.plan["a_flow"] = ["fail"]
    r = await runner.kickoff("a_flow")
    pod = FlowRunner(runner.specs, store, runner.locks, runner.persistence, runner.deps, timeout_s=runner.timeout_s, workflows=runner.workflows)
    pod.isolated = True
    assert await pod.execute(r["run_id"]) == "retrying"
    assert store.rows[r["run_id"]]["attempts"][0]["status"] == "failed"


# --- observability ------------------------------------------------------------------------------------------------------


async def test_a_retried_runs_steps_follow_the_earlier_attempts() -> None:
    sink = MemoryHistorySink(runs={"r": {}})
    for _attempt in range(2):  # each attempt is a new process: its own count starts at 1
        h = RunHistory(sink, None)
        await h.step_started("r", "collect")
        await h.step_started("r", "write")
    assert [s["seq"] for s in sink.steps] == [1, 2, 3, 4]


def test_log_lines_carry_the_runs_correlation_id() -> None:
    import logging

    token = CURRENT_CORRELATION_ID.set("chain-42")
    try:
        line = JsonFormatter().format(logging.LogRecord("x", logging.INFO, __file__, 1, "hello", None, None))
    finally:
        CURRENT_CORRELATION_ID.reset(token)
    assert '"correlation_id": "chain-42"' in line


# --- PostgreSQL -------------------------------------------------------------------------------------------------------------


async def _migrate(pool: Any) -> None:  # noqa: F811
    async with pool.connection() as conn:
        for migration in ("0036_flow_run_history", "0048_flow_run_pods", "0074_workflow_engine"):
            for statement in www(f"src/db/migrations/{migration}.sql").read_text().replace(" SET search_path = public", "").split("--> statement-breakpoint"):
                await conn.execute(statement)


@pytest.mark.postgres
async def test_the_store_records_runs_as_before_until_migration_0074_is_applied(pool) -> None:  # noqa: F811
    from app.runs import PgRunStore

    store = PgRunStore(pool)
    run_id = str(uuid.uuid4())
    await store.create({"run_id": run_id, "flow_name": "a_flow", "target_id": "site", "status": "queued", "inputs": {}, "triggered_by": "manual", "attempt": 1, "max_attempts": 3, "topic_ids": ["t1"]})
    assert await store.has_engine() is False
    await store.update(run_id, status="timed_out", error_type="timeout")
    assert (await store.get(run_id))["status"] == "failed"  # the old CHECK has no timed_out
    assert await store.requeue_due() == [] and await store.pending_events(0) == []


@pytest.mark.postgres
async def test_the_engine_columns_on_postgres(pool) -> None:  # noqa: F811
    import psycopg

    from app.runs import PgRunStore, RunConflict

    await _migrate(pool)
    store = PgRunStore(pool)
    assert await store.has_engine() is True
    run_id = str(uuid.uuid4())
    row = {"run_id": run_id, "flow_name": "a_flow", "target_id": "site", "status": "queued", "inputs": {}, "triggered_by": "event", "workflow_version": "2", "attempt": 1, "max_attempts": 2,
           "topic_ids": ["t1", "t2"], "calendar_ids": ["c1"], "article_ids": [], "trigger_run_id": str(uuid.uuid4()), "correlation_id": "c-1", "idempotency_key": "event:x:a_flow"}  # fmt: skip
    got = await store.create(row)
    assert got["topic_ids"] == ["t1", "t2"] and got["calendar_ids"] == ["c1"] and got["article_ids"] == [] and got["run_number"] == 1 and got["attempts"] == []
    async with pool.connection() as conn:  # an item's runs: one indexed query
        cur = await conn.execute("select count(*)::int as n from seo_flow_runs where calendar_ids @> array['c1']")
        assert (await cur.fetchone())["n"] == 1
    # Concurrent claims: one wins.
    claims = await asyncio.gather(*(store.claim(run_id) for _ in range(5)))
    assert claims.count(True) == 1
    claimed = await store.get(run_id)
    assert claimed["running_at"] is not None and claimed["claimed_at"] is not None
    retried = await store.schedule_retry(run_id, delay_s=0, error="boom", error_type="error", attempts=[{"attempt": 1, "error": "boom"}])
    assert retried["status"] == "retrying" and retried["attempts"] == [{"attempt": 1, "error": "boom"}]
    # Waiting to retry still holds the flow + target, and takes no run number from the next insert.
    with pytest.raises(RunConflict):
        await store.create({**row, "run_id": str(uuid.uuid4()), "idempotency_key": None})
    # Two requeues at once (two managers): the row is taken once.
    a, b = await asyncio.gather(store.requeue_due(), store.requeue_due())
    assert len(a) + len(b) == 1 and (a or b)[0]["attempt"] == 2 and (a or b)[0]["claimed_at"] is None
    assert await store.claim(run_id)
    ended = await store.fail_active(run_id, "its pod reached the time limit", status="timed_out", error_type="timeout", events_pending=True)
    assert ended["status"] == "timed_out" and ended["events_pending"] is True
    assert [str(r["run_id"]) for r in await store.pending_events(-1)] == [run_id]
    await store.update(run_id, events_pending=False)
    assert await store.retry_now(run_id) is False  # only a retrying run
    [active_row] = [r for r in [await store.get(run_id)]]
    assert active_row["status"] == "timed_out"
    async with pool.connection() as conn:
        with pytest.raises(psycopg.errors.CheckViolation):
            await conn.execute("update seo_flow_runs set status = 'sleeping' where run_id = %s", (run_id,))
    # A due retry found by the database's clock, a run number for the next run.
    nxt = str(uuid.uuid4())
    await store.create({**row, "run_id": nxt, "idempotency_key": None})
    assert (await store.get(nxt))["run_number"] == 2


# --- step idempotency (D-184) ---------------------------------------------------------------------------------------------


async def test_only_the_call_inside_once_carries_the_idempotency_key() -> None:
    import httpx

    from app.webapp import IDEMPOTENCY_KEY, HttpWebApp

    seen: list[tuple[str, str | None]] = []

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append((f"{req.method} {req.url.path}", req.headers.get("idempotency-key")))
        return httpx.Response(200, json={"ok": True})

    web = HttpWebApp("http://web", "c" * 40, transport=httpx.MockTransport(handler))
    token = IDEMPOTENCY_KEY.set("run-1:report_flow:notify:r1")
    try:
        await web.report_notify("r1")
        await web.draft_summary("d1")  # a GET never carries it
    finally:
        IDEMPOTENCY_KEY.reset(token)
    await web.report_notify("r1")
    assert seen == [
        ("POST /internal/seo-agent/reports/r1/notify", "run-1:report_flow:notify:r1"),
        ("GET /internal/seo-agent/drafts/d1", None),
        ("POST /internal/seo-agent/reports/r1/notify", None),
    ]


async def test_a_side_effect_has_one_key_per_run_over_its_attempts(llm, web) -> None:
    from app.flows.report import ReportFlow
    from app.webapp import IDEMPOTENCY_KEY

    c = memory_container(settings(), llm=llm, web=web)
    flow = ReportFlow.create(c.deps, MemoryFlowPersistence().bind(c.store))
    other = ReportFlow.create(c.deps, MemoryFlowPersistence().bind(c.store))
    assert flow.once_key("notify") != other.once_key("notify")  # outside a run each flow has its own id: no collision
    flow.state.id = "3f0c0b8e-1111-4222-8333-444455556666"  # what the run manager passes: the run's id
    assert flow.once_key("notify:r1") == "3f0c0b8e-1111-4222-8333-444455556666:report_flow:notify:r1"
    long = flow.once_key("x" * 300)
    assert long is not None and len(long) <= 200 and long.startswith("3f0c0b8e")
    assert flow.once_key("two words") != flow.once_key("two_words")  # not visible ASCII: hashed, still distinct
    got: list[str | None] = []

    async def notify() -> dict[str, Any]:
        got.append(IDEMPOTENCY_KEY.get())
        if len(got) == 1:
            raise RuntimeError("APIConnectionError")  # not transient by name: once() with retry still raises it
        return {"sent": True}

    with pytest.raises(RuntimeError):
        await flow.once("notify:r1", notify)
    assert await flow.once("notify:r1", notify, retry=False) == {"sent": True}
    assert got == [flow.once_key("notify:r1")] * 2 and IDEMPOTENCY_KEY.get() is None
