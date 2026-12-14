"""The pool wait in the run time (D-260, KAN-98): a run waits up to SEO_LAB_POOL_WAKE_SECONDS for the pool, and the same
again for a fallback (D-251), before its Job is made. The flow's HTTP timeout and the longest-run figure include it."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any, ClassVar

import pytest

from app.execution.lab import LabManager, pool_wait_s
from app.flows.lab_verify import LabVerification


def test_pool_wait_is_the_wake_and_again_for_a_fallback() -> None:
    assert pool_wait_s([], 120) == 0
    assert pool_wait_s(["keycloak"], 0) == 0
    assert pool_wait_s(["keycloak"], 120) == 120
    assert pool_wait_s(["redpanda"], 120) == 240
    assert pool_wait_s(["keycloak", "opensearch"], 120) == 240


def _mgr(**kw: Any) -> LabManager:
    return LabManager(None, namespace="jithendar", sandbox_template_path="", k3s_ro_template_path="", callback_base_url="http://cb", timeout_s=45, start_timeout_s=180, **kw)  # type: ignore[arg-type]


def test_longest_run_takes_the_worst_pool_wait() -> None:
    base = 180 * 2 + 45 + 15
    assert _mgr().longest_run_s == base
    assert _mgr(pool_emulators=("keycloak",), pool_wake_s=120).longest_run_s == base + 120
    assert _mgr(pool_emulators=("keycloak", "redpanda"), pool_wake_s=120).longest_run_s == base + 240
    assert _mgr(pool_emulators=("redpanda",), pool_wake_s=0).longest_run_s == base


class _Client:
    timeouts: ClassVar[list[float]] = []

    def __init__(self, timeout: float) -> None:
        _Client.timeouts.append(timeout)

    async def __aenter__(self) -> _Client:
        return self

    async def __aexit__(self, *a: Any) -> None:
        return None

    async def post(self, *a: Any, **kw: Any) -> Any:
        return SimpleNamespace(is_error=False, status_code=200, json=lambda: {"exit_code": 0})


@pytest.mark.parametrize(
    ("mode", "command", "pool_wait"),
    [
        ("sandbox", "echo hi", 0),  # no pool emulator in the command
        ("sandbox", "echo hi # lab:emulators=keycloak", 120),  # no fallback: one wake
        ("sandbox", "rpk topic list", 240),  # redpanda → kafka: the wake twice
        ("k3s-ro", "kubectl get pods # lab:emulators=redpanda", 0),  # the pool is for sandbox runs only
    ],
)
async def test_the_flow_waits_for_the_pool_of_its_own_run(monkeypatch: pytest.MonkeyPatch, mode: str, command: str, pool_wait: int) -> None:
    import httpx

    monkeypatch.setattr(httpx, "AsyncClient", _Client)
    _Client.timeouts = []
    st = SimpleNamespace(
        callback_token="", agent_token="t", lab_manager_url="http://agent", lab_start_timeout_s=180, lab_job_timeout_s=45,
        lab_failover=("node",), lab_pool_emulators=("keycloak", "redpanda"), lab_pool_wake_s=120,
    )
    flow = LabVerification()
    flow.deps = SimpleNamespace(settings=st)
    flow.state = SimpleNamespace(id="run-1")
    blk = SimpleNamespace(mode=mode, command=command, capture="none", emulators=())
    assert await flow._call_lab_manager(blk) == {"exit_code": 0}
    assert _Client.timeouts == [pool_wait + 180 * 2 + 180 + 45 + 20]


@pytest.mark.parametrize(
    ("command", "emulators", "max_runs", "extra"),
    [
        ("psql -c 'select 1'", (), 4, 180),  # a sidecar emulator under SEO_LAB_EMULATOR_MAX_RUNS: one more start
        ("echo hi", ("postgres",), 4, 180),  # asked for in the emulators list
        ("psql -c 'select 1'", (), 0, 0),  # no cap: no slot wait
        ("echo hi", (), 4, 0),  # no emulator
    ],
)
async def test_the_flow_waits_for_an_emulator_slot(monkeypatch: pytest.MonkeyPatch, command: str, emulators: tuple[str, ...], max_runs: int, extra: int) -> None:
    import httpx

    monkeypatch.setattr(httpx, "AsyncClient", _Client)
    _Client.timeouts = []
    st = SimpleNamespace(
        callback_token="", agent_token="t", lab_manager_url="http://agent", lab_start_timeout_s=180, lab_job_timeout_s=45,
        lab_failover=(), lab_pool_emulators=(), lab_pool_wake_s=120, lab_emulator_max_runs=max_runs, lab_emulators=("postgres",),
    )
    flow = LabVerification()
    flow.deps = SimpleNamespace(settings=st)
    flow.state = SimpleNamespace(id="run-1")
    blk = SimpleNamespace(mode="sandbox", command=command, capture="none", emulators=emulators)
    assert await flow._call_lab_manager(blk) == {"exit_code": 0}
    assert _Client.timeouts == [extra + 180 + 180 + 45 + 20]
