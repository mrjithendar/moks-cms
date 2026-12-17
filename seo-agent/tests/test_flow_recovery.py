"""KAN-206 (D-411): recover interrupted workflows and replay failed stages safely.

Acceptance, all with fakes (no database, no LiteLLM, no cluster):
1. process restart, provider throttling, timeout after commit and duplicate callbacks end in one durable outcome;
2. a replay with changed input re-runs from the changed stage and invalidates what came after it (the web app's half,
   a stale approval that cannot publish, is tests/flow-recovery.test.ts);
3. a used-up retry budget is terminal, a provider's circuit opens, fails fast, half-opens and recovers, and flows on
   another provider carry on.
Plus the rollback: FLOW_AUTO_RETRY=false stops every automatic retry and resume, keeps the checkpoints, and leaves
unconfirmed effects for a person.
"""

from __future__ import annotations

import asyncio
import json
from collections import Counter
from dataclasses import dataclass, field
from datetime import timedelta
from types import SimpleNamespace
from typing import Any

import httpx
import pytest

from app import metrics
from app.llm import BudgetExceeded, CallSpec, MemorySpendStore, UsageLedger
from app.llm_gateway import Gateway, GatewayError, GatewayLlm, Resilience
from app.runs import FlowRunner, FlowSpec, MemoryFlowPersistence, MemoryLocks, MemoryRunStore, RunError
from app.workflows import failures
from app.workflows.circuit import CLOSED, HALF_OPEN, OPEN, CircuitBreakers, RetryBudget, jittered_backoff, parse_failover
from app.workflows.definition import RetryPolicy, WorkflowDefinition
from app.workflows.failures import AMBIGUOUS, TERMINAL, TRANSIENT, CircuitOpen, RetryBudgetExhausted, classify
from app.workflows.registry import Registry
from app.workflows.stages import (
    COMMITTED,
    CURRENT_LEDGER,
    INVALIDATED,
    RECONCILED,
    UNCERTAIN,
    MemoryCheckpointStore,
    Recovery,
    StageLedger,
    input_digest,
    lineage_of,
)
from tests.conftest import settings
from tests.test_workflows import T0, In, State, due, settle

ARTICLE = "article-1"


def counter(c: Any, **labels: str) -> float:
    return float(c.labels(**labels)._value.get())


# --- the outside world: a draft store that is NOT idempotent by itself ------------------------------------------------


@dataclass
class World:
    brief: str = "dns timeouts"
    drafts: list[tuple[str, str]] = field(default_factory=list)  # (idempotency key, draft id), one per save
    calls: Counter[str] = field(default_factory=Counter)
    timeout_after_commit: int = 0  # the next N saves commit, then the answer is lost
    die_in: str | None = None  # stage at which the "process" raises (a crash stand-in)

    def save_draft(self, key: str) -> str:
        draft_id = f"draft-{len(self.drafts) + 1}"
        self.drafts.append((key, draft_id))
        if self.timeout_after_commit:
            self.timeout_after_commit -= 1
            raise TimeoutError("the web app did not answer in time")
        return draft_id

    async def find_draft(self, row: Any) -> dict[str, Any] | bool:
        """The draft effect's reconciler: looks the draft up by its idempotency key."""
        got = [d for k, d in self.drafts if k == row.get("idempotency_key")]
        return {"draftId": got[0]} if got else False


def drafting_flow(world: World) -> Any:
    """research (pure) → draft (side effect, keyed) → check (pure). Each stage goes through the run's ledger."""

    class Flow:
        def __init__(self) -> None:
            self.state = State()

        async def kickoff_async(self, inputs: dict[str, Any]) -> None:
            led = CURRENT_LEDGER.get()
            assert led is not None, "FLOW_RECOVERY gives every attempt a ledger"

            async def research() -> dict[str, Any]:
                world.calls["research"] += 1
                return {"researchId": f"research-{world.calls['research']}"}

            async def draft() -> dict[str, Any]:
                world.calls["draft"] += 1
                if world.die_in == "draft":
                    world.die_in = None
                    raise ConnectionResetError("the pod went away")
                return {"draftId": world.save_draft(f"draft:{led.lineage}:{led.run_id}")}

            async def check() -> dict[str, Any]:
                world.calls["check"] += 1
                return {"ok": True}

            r = await led.run("research", 0, {"brief": world.brief}, research, article_id=ARTICLE)
            d = await led.run("draft", 1, {"research": r}, draft, effect="draft", key=f"draft:{led.lineage}:{led.run_id}", article_id=ARTICLE)
            await led.run("check", 2, {"draft": d}, check, article_id=ARTICLE)
            self.state.article_id = d["draftId"]
            self.state.outcome = "done"

    return lambda _deps, _persistence: Flow()


def make(world: World, *, retryable: bool = False, recovery: bool = True, extra: dict[str, Any] | None = None, **kw: Any) -> tuple[FlowRunner, MemoryRunStore, MemoryCheckpointStore, list[Any]]:
    now = [T0]
    store = MemoryRunStore(clock=lambda: now[0])
    specs = {"draft_flow": FlowSpec("draft_flow", drafting_flow(world), In, lambda i: str(i.get("target") or "site"))}
    for name, factory in (extra or {}).items():
        specs[name] = FlowSpec(name, factory, In, lambda i: str(i.get("target") or "site"))
    declared = [WorkflowDefinition(n, retry=RetryPolicy(retryable=True)) for n in specs] if retryable else []

    async def no_sleep(_s: float) -> None:
        await asyncio.sleep(0)

    s = settings(flow_recovery=recovery, **kw)
    deps = SimpleNamespace(settings=s, sleep=no_sleep, web=None, history=None)
    runner = FlowRunner(specs, store, MemoryLocks(), lambda: MemoryFlowPersistence().bind(store), deps, timeout_s=30, workflows=Registry(specs, declared))
    cps = MemoryCheckpointStore()
    runner.recovery = Recovery.from_settings(s, cps, reconcilers={"draft": world.find_draft})
    deps.runner = runner
    return runner, store, cps, now


async def orphan(store: MemoryRunStore, run_id: str = "run-1", **row: Any) -> str:
    """A run row whose process died mid-run: running, nobody holds its lock."""
    await store.create({"run_id": run_id, "flow_name": "draft_flow", "target_id": "site", "status": "running", "inputs": {}, "triggered_by": "manual", "max_attempts": 1, **row})
    return run_id


# --- classification ----------------------------------------------------------------------------------------------------


def test_failures_are_transient_terminal_or_ambiguous() -> None:
    throttled = GatewayError("LiteLLM: slow down (HTTP 429)", status=429, retryable=True)
    down = GatewayError("LiteLLM: upstream (HTTP 503)", status=503, retryable=True)
    denied = GatewayError("LiteLLM: no (HTTP 403)", status=403)
    assert classify(throttled) == TRANSIENT and classify(throttled, effect_in_flight=True) == TRANSIENT  # refused before processing
    assert classify(down) == TRANSIENT and classify(down, effect_in_flight=True) == AMBIGUOUS
    assert classify(TimeoutError()) == TRANSIENT and classify(TimeoutError(), effect_in_flight=True) == AMBIGUOUS
    assert classify(ConnectionResetError()) == TRANSIENT and classify(httpx.ReadTimeout("x"), effect_in_flight=True) == AMBIGUOUS
    assert classify(CircuitOpen("a", 30)) == TRANSIENT
    for e in (denied, ValueError("bad input"), BudgetExceeded("litellm_key", "used up"), RetryBudgetExhausted("used"), PermissionError("policy")):
        assert classify(e) == TERMINAL and classify(e, effect_in_flight=True) == TERMINAL
    assert classify(RuntimeError("a step broke")) == TRANSIENT  # retried as before D-411 for a retryable workflow
    assert [classify(None, error_type=t) for t in ("budget", "output", "cancelled", "lost")] == [TERMINAL, TERMINAL, TERMINAL, TRANSIENT]
    assert classify(None, error_type="lost", effect_in_flight=True) == AMBIGUOUS


def test_backoff_is_exponential_capped_and_jittered_and_failover_needs_an_explicit_pair() -> None:
    assert [jittered_backoff(n, rand=lambda: 0.5) for n in (1, 2, 3, 4, 5)] == [1.0, 2.0, 4.0, 8.0, 8.0]
    assert jittered_backoff(2, rand=lambda: 0.0) == 1.6 and jittered_backoff(2, rand=lambda: 1.0) == 2.4
    assert jittered_backoff(9, rand=lambda: 1.0) == 8.0  # never past the cap
    assert parse_failover("a=b, c = d ,bad,=x,e=e") == {"a": "b", "c": "d"}
    s = settings()
    assert (s.flow_recovery, s.flow_auto_retry, s.llm_circuit_breaker, s.llm_failover, s.llm_retry_budget_per_run) == (False, True, False, "", 0)  # defaults: as before D-411
    assert Recovery.from_settings(s, MemoryCheckpointStore()) is None and Resilience.from_settings(s) is None


# --- acceptance 1: one durable outcome ---------------------------------------------------------------------------------


async def test_a_restart_mid_run_resumes_from_the_last_checkpoint_with_one_outcome() -> None:
    world = World()
    runner, store, cps, now = make(world)
    run_id = await orphan(store)
    # The process that ran attempt 1 finished research, then died before the draft stage began.
    first = StageLedger(cps, run_id=run_id, lineage=f"run:{run_id}", attempt=1, flow="draft_flow")
    await first.run("research", 0, {"brief": world.brief}, lambda: _research(world), article_id=ARTICLE)
    succeeded, resumes = counter(metrics.FLOW_RUNS, flow="other", status="succeeded"), counter(metrics.FLOW_RESUMES, flow="other")
    now[0] = T0 + timedelta(minutes=5)
    assert await runner.recover() == [run_id]  # a new process sweeps it: resumed, not failed
    assert store.rows[run_id]["status"] == "retrying" and store.rows[run_id]["error_type"] == "lost"
    await due(runner, now, store, run_id)
    row = store.rows[run_id]
    assert row["status"] == "succeeded" and row["attempt"] == 2 and row["max_attempts"] == 2
    assert world.calls["research"] == 1 and len(world.drafts) == 1  # research reused; exactly one draft
    assert counter(metrics.FLOW_RUNS, flow="other", status="succeeded") - succeeded == 1  # the run's end counts once
    assert counter(metrics.FLOW_RESUMES, flow="other") - resumes == 1
    assert [r["status"] for r in await cps.latest(f"run:{run_id}")] == [COMMITTED, COMMITTED, COMMITTED]


async def _research(world: World) -> dict[str, Any]:
    world.calls["research"] += 1
    return {"researchId": "research-1"}


async def test_a_timeout_after_the_draft_committed_is_reconciled_and_not_saved_twice() -> None:
    world = World(timeout_after_commit=1)
    runner, store, cps, now = make(world)
    found = counter(metrics.FLOW_RECONCILIATIONS, result="committed")
    r = await runner.kickoff("draft_flow")
    await settle(runner)
    row = store.rows[r["run_id"]]
    # The save committed and its answer was lost: ambiguous, reconciled by its key (found), then resumed.
    assert row["status"] == "retrying" and len(world.drafts) == 1
    assert counter(metrics.FLOW_RECONCILIATIONS, result="committed") - found == 1
    await due(runner, now, store, r["run_id"])
    assert store.rows[r["run_id"]]["status"] == "succeeded" and len(world.drafts) == 1 and world.calls["draft"] == 1
    assert store.rows[r["run_id"]]["outputs"]["article_id"] == "draft-1"
    draft = next(x for x in cps.rows if x["stage"] == "draft")
    assert draft["status"] == RECONCILED and draft["output_ref"] == {"draftId": "draft-1"}


async def test_a_restart_while_the_draft_was_in_flight_reconciles_before_anything_runs_again() -> None:
    world = World()
    runner, store, cps, now = make(world)
    run_id = await orphan(store)
    lineage = f"run:{run_id}"
    led = StageLedger(cps, run_id=run_id, lineage=lineage, attempt=1, flow="draft_flow")
    await led.run("research", 0, {"brief": world.brief}, lambda: _research(world), article_id=ARTICLE)
    # The draft save started and committed; the process died before recording it.
    key = f"draft:{lineage}:{run_id}"
    digest = input_digest({"research": {"researchId": "research-1"}})  # what the draft stage read
    await cps.start({"lineage": lineage, "run_id": run_id, "stage": "draft", "stage_order": 1, "attempt": 1, "input_digest": digest, "effect": "draft", "idempotency_key": key})
    world.save_draft(key)
    now[0] = T0 + timedelta(minutes=5)
    assert await runner.recover() == [run_id]
    await due(runner, now, store, run_id)
    assert store.rows[run_id]["status"] == "succeeded" and len(world.drafts) == 1 and world.calls["draft"] == 0


async def test_an_effect_nobody_can_confirm_waits_for_a_person_and_is_never_retried() -> None:
    world = World()
    runner, store, cps, now = make(world, retryable=True, flow_retry_attempts=3)
    runner.recovery.reconcilers.clear()  # no way to look the effect up
    run_id = await orphan(store, max_attempts=4)
    lineage = f"run:{run_id}"
    await cps.start({"lineage": lineage, "run_id": run_id, "stage": "draft", "stage_order": 1, "attempt": 1, "input_digest": input_digest({}), "effect": "draft", "idempotency_key": f"draft:{lineage}:{run_id}"})
    now[0] = T0 + timedelta(minutes=5)
    assert await runner.recover() == [run_id]
    row = store.rows[run_id]
    assert row["status"] == "failed" and row["error_type"] == failures.NEEDS_RECONCILIATION and "reconcile" in row["error"]
    assert metrics.FLOW_NEEDS_RECONCILIATION._value.get() == 1  # the alert's gauge
    assert next(x for x in cps.rows if x["stage"] == "draft")["status"] == UNCERTAIN
    # A person's rerun of the same run cannot skip it either: the ledger refuses the stage until it is reconciled.
    again = await runner.retry(run_id)
    await settle(runner)
    assert store.rows[again["run_id"]]["error_type"] == failures.NEEDS_RECONCILIATION and world.drafts == []


async def test_duplicate_callbacks_and_commits_leave_one_durable_effect() -> None:
    cps = MemoryCheckpointStore()
    row = {"lineage": "run:x", "run_id": "x", "stage": "lab_callback", "stage_order": 3, "attempt": 1, "input_digest": "0" * 64, "effect": "lab_callback", "idempotency_key": "lab:job-7:1"}
    await cps.start(row)
    assert (await cps.start(row)) is cps.rows[0] and len(cps.rows) == 1  # a repeated start is the same row
    first = await cps.commit("run:x", "lab_callback", "x", 1, {"evidenceId": "e1"})
    second = await cps.commit("run:x", "lab_callback", "x", 1, {"evidenceId": "e2"})  # the same callback, delivered twice
    assert first["duplicate"] is False and second["duplicate"] is True and second["output_ref"] == {"evidenceId": "e1"}
    # Another attempt making the same effect (same key): the first one stands, the second is reconciled to it.
    await cps.start({**row, "attempt": 2})
    assert (await cps.commit("run:x", "lab_callback", "x", 2, {"evidenceId": "e3"}))["output_ref"] == {"evidenceId": "e1"}
    # Through the ledger: a key already committed does not run the effect again.
    calls = []

    async def make_it() -> dict[str, Any]:
        calls.append(1)
        return {"evidenceId": "e4"}

    led = StageLedger(cps, run_id="y", lineage="run:y", attempt=1)
    assert await led.run("lab_callback", 3, {}, make_it, effect="lab_callback", key="lab:job-7:1") == {"evidenceId": "e1"} and calls == []
    assert sum(1 for r in cps.rows if r["status"] == COMMITTED) == 1


async def test_the_same_kickoff_twice_is_one_run() -> None:
    runner, store, _cps, _ = make(World())
    a = await runner.kickoff("draft_flow", idempotency_key="callback:abc")
    await settle(runner)
    b = await runner.kickoff("draft_flow", idempotency_key="callback:abc")
    assert b == {"run_id": a["run_id"], "status": "succeeded", "existing": True} and len(store.rows) == 1


# --- acceptance 2: replay ------------------------------------------------------------------------------------------------


async def test_a_replay_reruns_from_its_stage_and_changed_input_invalidates_downstream() -> None:
    world = World()
    runner, store, cps, _ = make(world)
    first = await runner.kickoff("draft_flow")
    await settle(runner)
    run_id = first["run_id"]
    lineage = f"run:{run_id}"
    assert store.rows[run_id]["status"] == "succeeded" and world.calls == Counter({"research": 1, "draft": 1, "check": 1})
    with pytest.raises(RunError, match="not found"):
        await runner.replay("nope", "draft", key="k")
    # The web app's replay route invalidated the draft stage and everything after it, then asks for the run.
    assert await cps.invalidate(lineage, 1, "replay") == 2
    replay = await runner.replay(run_id, "draft", key="rep1", actor="admin")
    await settle(runner)
    new = store.rows[replay["run_id"]]
    assert new["status"] == "succeeded" and new["trigger_run_id"] == run_id and new["idempotency_key"] == f"replay:{run_id}:rep1"
    assert lineage_of(new) == lineage  # the replay continues the run's lineage
    assert world.calls == Counter({"research": 1, "draft": 2, "check": 2})  # research reused, the rest ran again
    assert (await runner.replay(run_id, "draft", key="rep1"))["existing"] is True  # the same request: the same run
    # Replay with changed input: the brief changed, so research's digest differs; it and every later stage are
    # invalidated (kept, never deleted) and the Lab evidence of the article is marked invalidated too.
    world.brief = "dns timeouts, now with NodeLocal DNSCache"
    await cps.invalidate(lineage, 2, "replay")
    again = await runner.replay(run_id, "check", key="rep2")
    await settle(runner)
    assert store.rows[again["run_id"]]["status"] == "succeeded" and world.calls["research"] == 2 and world.calls["draft"] == 3
    assert (ARTICLE, "inputs_changed") in cps.lab_invalidated
    assert sum(1 for r in cps.rows if r["status"] == INVALIDATED) == 5 and len(cps.rows) == 8  # 3 + 2 + 3 rows, none deleted


# --- acceptance 3: retry budget, circuit breaker, unrelated flows ----------------------------------------------------------


async def test_a_run_that_used_its_retry_budget_fails_terminally_and_is_not_retried() -> None:
    def exhausted(_d: Any, _p: Any) -> Any:
        class F:
            state = State()

            async def kickoff_async(self, inputs: dict[str, Any]) -> None:
                raise RetryBudgetExhausted("this run used its 3 automatic retries")

        return F()

    world = World()
    runner, store, _cps, _ = make(world, retryable=True, flow_retry_attempts=3, extra={"spent_flow": exhausted})
    terminal = counter(metrics.FLOW_FAILURES, flow="other", kind="terminal")
    r = await runner.kickoff("spent_flow")
    await settle(runner)
    assert store.rows[r["run_id"]]["status"] == "failed" and store.rows[r["run_id"]]["attempt"] == 1  # never retried
    assert counter(metrics.FLOW_FAILURES, flow="other", kind="terminal") - terminal == 1
    # Without FLOW_RECOVERY the same failure is retried, as before D-411.
    runner2, store2, _c, _ = make(world, retryable=True, recovery=False, flow_retry_attempts=3, extra={"spent_flow": exhausted})
    r2 = await runner2.kickoff("spent_flow")
    await settle(runner2)
    assert store2.rows[r2["run_id"]]["status"] == "retrying"


@dataclass
class Providers:
    """LiteLLM stand-in per alias: ok, or an HTTP status. Counts requests per alias."""

    status: dict[str, int] = field(default_factory=dict)
    seen: Counter[str] = field(default_factory=Counter)

    def handler(self, req: httpx.Request) -> httpx.Response:
        model = json.loads(req.content)["model"]
        self.seen[model] += 1
        code = self.status.get(model, 200)
        if code != 200:
            return httpx.Response(code, json={"error": {"message": "upstream says no", "type": "upstream"}})
        usage = {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}
        return httpx.Response(200, headers={"x-litellm-model-name": model}, json={"id": "c", "model": model, "choices": [{"index": 0, "message": {"role": "assistant", "content": f"from {model}"}, "finish_reason": "stop"}], "usage": usage})


def gateway(p: Providers, resilience: Resilience, sleeps: list[float]) -> GatewayLlm:
    async def sleep(s: float) -> None:
        sleeps.append(s)

    gw = Gateway(base_url="http://litellm.test/v1", api_key="sk-test")
    return GatewayLlm(gw, UsageLedger(MemorySpendStore()), client=httpx.AsyncClient(transport=httpx.MockTransport(p.handler)), sleep=sleep, resilience=resilience)


def call(model: str, run_id: str = "run-1") -> CallSpec:
    return CallSpec(model=model, purpose="draft", prompt_version="v1", cached_system=[], user="Write it.", run_id=run_id)


async def test_throttling_is_retried_with_jittered_backoff_until_the_runs_budget_is_used() -> None:
    p = Providers(status={"model-a": 429})
    sleeps: list[float] = []
    llm = gateway(p, Resilience(budget=RetryBudget(3)), sleeps)
    with pytest.raises(GatewayError) as e:  # 429 three times: two retries, then the call's own limit
        await llm.text(call("model-a"))
    assert e.value.status == 429 and classify(e.value) == TRANSIENT and p.seen["model-a"] == 3
    assert len(sleeps) == 2 and 0.8 <= sleeps[0] <= 1.2 and 1.6 <= sleeps[1] <= 2.4  # 1 s, 2 s, each ±20 %
    assert llm.resilience is not None and llm.resilience.budget.used("run-1") == 2
    with pytest.raises(RetryBudgetExhausted) as spent:  # one retry left for this run, then none
        await llm.text(call("model-a"))
    assert classify(spent.value) == TERMINAL and p.seen["model-a"] == 5
    p.status.clear()
    assert (await llm.text(call("model-a", run_id="run-2")))[0] == "from model-a"  # another run has its own budget


async def test_the_circuit_opens_fails_fast_half_opens_and_recovers_for_one_provider_only() -> None:
    clock = [0.0]
    p = Providers(status={"model-a": 503})
    sleeps: list[float] = []
    breakers = CircuitBreakers(failures=2, window_s=60, cooldown_s=30, clock=lambda: clock[0])
    llm = gateway(p, Resilience(breakers=breakers), sleeps)
    for _ in range(2):
        with pytest.raises(GatewayError):
            await llm.text(call("model-a"))
    assert breakers.state("model-a") == OPEN and metrics.LLM_CIRCUIT_OPEN.labels(provider="model-a")._value.get() == 1
    sent = p.seen["model-a"]
    with pytest.raises(CircuitOpen):  # fails fast: no request reaches the provider
        await llm.text(call("model-a"))
    assert p.seen["model-a"] == sent
    assert (await llm.text(call("model-b")))[0] == "from model-b" and breakers.state("model-b") == CLOSED  # others go on
    clock[0] = 31.0
    assert breakers.state("model-a") == HALF_OPEN
    with pytest.raises(GatewayError):  # the probe fails: open again for another cooldown
        await llm.text(call("model-a"))
    assert breakers.state("model-a") == OPEN
    clock[0] = 62.0
    p.status.clear()  # the provider is back
    assert (await llm.text(call("model-a")))[0] == "from model-a"
    assert breakers.state("model-a") == CLOSED and metrics.LLM_CIRCUIT_OPEN.labels(provider="model-a")._value.get() == 0
    # A 4xx is the provider answering: it never opens the circuit.
    p.status["model-a"] = 400
    for _ in range(3):
        with pytest.raises(GatewayError):
            await llm.text(call("model-a"))
    assert breakers.state("model-a") == CLOSED


async def test_failover_only_to_an_approved_alias_and_it_is_recorded() -> None:
    clock = [0.0]
    p = Providers(status={"model-a": 503})
    breakers = CircuitBreakers(failures=1, window_s=60, cooldown_s=30, clock=lambda: clock[0])
    approved = gateway(p, Resilience(breakers=breakers, failover={"model-a": "model-b"}), [])
    with pytest.raises(GatewayError):
        await approved.text(call("model-a"))
    before = counter(metrics.LLM_FAILOVERS, provider="model-a", to="model-b")
    assert (await approved.text(call("model-a")))[0] == "from model-b"
    assert counter(metrics.LLM_FAILOVERS, provider="model-a", to="model-b") - before == 1
    # No approved pair: never a silent switch.
    unapproved = gateway(p, Resilience(breakers=CircuitBreakers(failures=1, clock=lambda: clock[0])), [])
    with pytest.raises(GatewayError):
        await unapproved.text(call("model-a"))
    with pytest.raises(CircuitOpen):
        await unapproved.text(call("model-a"))


async def test_an_open_circuit_stops_one_workflow_while_another_provider_flow_continues_then_it_recovers() -> None:
    clock = [0.0]
    p = Providers(status={"model-a": 503})
    breakers = CircuitBreakers(failures=2, window_s=60, cooldown_s=30, clock=lambda: clock[0])
    llm = gateway(p, Resilience(breakers=breakers), [])

    def calling(model: str) -> Any:
        def factory(_d: Any, _p: Any) -> Any:
            class F:
                state = State()

                async def kickoff_async(self, inputs: dict[str, Any]) -> None:
                    await llm.text(call(model, run_id=inputs["id"]))
                    self.state.outcome = "done"

            return F()

        return factory

    world = World()
    runner, store, _cps, _ = make(world, retryable=True, flow_retry_attempts=1, extra={"a_flow": calling("model-a"), "b_flow": calling("model-b")})
    for t in ("t1", "t2", "t3"):
        await runner.kickoff("a_flow", {"target": t})
        await settle(runner)
    a_rows = [r for r in store.rows.values() if r["flow_name"] == "a_flow"]
    assert breakers.state("model-a") == OPEN and p.seen["model-a"] == 6  # the third run failed fast: no request
    assert all(r["status"] == "retrying" for r in a_rows)  # transient: each waits for its next attempt
    b = await runner.kickoff("b_flow")
    await settle(runner)
    assert store.rows[b["run_id"]]["status"] == "succeeded"  # the unrelated provider's flow carries on
    clock[0] = 31.0
    p.status.clear()
    retry = await runner.kickoff("a_flow", {"target": "t4"})
    await settle(runner)
    assert store.rows[retry["run_id"]]["status"] == "succeeded" and breakers.state("model-a") == CLOSED


# --- rollback ------------------------------------------------------------------------------------------------------------


async def test_rollback_stops_automatic_retries_keeps_checkpoints_and_leaves_uncertain_effects_to_a_person() -> None:
    world = World(die_in="draft")
    runner, store, cps, now = make(world, retryable=True, flow_retry_attempts=3, flow_auto_retry=False)
    r = await runner.kickoff("draft_flow")
    await settle(runner)
    assert store.rows[r["run_id"]]["status"] == "failed" and store.rows[r["run_id"]]["attempt"] == 1  # not retried
    kept = [x["stage"] for x in cps.rows if x["status"] == COMMITTED]
    assert kept == ["research"]  # the checkpoint stays for a person's rerun
    orphan_id = await orphan(store, run_id="run-2")
    led = StageLedger(cps, run_id=orphan_id, lineage=f"run:{orphan_id}", attempt=1)
    await led.run("research", 0, {"brief": world.brief}, lambda: _research(world))
    await cps.start({"lineage": f"run:{orphan_id}", "run_id": orphan_id, "stage": "draft", "stage_order": 1, "attempt": 1, "input_digest": "0" * 64, "effect": "upload", "idempotency_key": "upload:1"})
    now[0] = T0 + timedelta(minutes=5)
    assert await runner.recover() == [orphan_id]
    assert store.rows[orphan_id]["status"] == "failed" and store.rows[orphan_id]["error_type"] == failures.NEEDS_RECONCILIATION
    assert next(x for x in cps.rows if x["idempotency_key"] == "upload:1")["status"] == UNCERTAIN
