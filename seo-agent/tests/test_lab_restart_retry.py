"""KAN-188 (review finding 7): a flow's lab run that the seo-agent dropped while restarting (a rollout) is asked once
more after SEO_LAB_RESTART_RETRY_SECONDS, so the block ends verified instead of "not checked". Timeouts and other errors
are not retried, and a second drop gives up."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any, ClassVar

import httpx
import pytest

from app.config import load_settings
from app.execution.lab import LabRestarting, LabUnavailable
from app.flows.lab_verify import LabVerification


class _Client:
    answers: ClassVar[list[Any]] = []
    posts: ClassVar[int] = 0

    def __init__(self, timeout: float) -> None:
        pass

    async def __aenter__(self) -> _Client:
        return self

    async def __aexit__(self, *a: Any) -> None:
        return None

    async def post(self, *a: Any, **kw: Any) -> Any:
        _Client.posts += 1
        a = _Client.answers.pop(0)
        if isinstance(a, Exception):
            raise a
        # The mesh answers a rollout with a body of its own (no detail); the seo-agent's own errors carry one.
        body = {"exit_code": 0} if a < 400 else ({} if a in (502, 503, 504) else {"detail": "refused"})
        return SimpleNamespace(is_error=a >= 400, status_code=a, json=lambda: body)


@pytest.fixture
def flow(monkeypatch: pytest.MonkeyPatch) -> LabVerification:
    monkeypatch.setattr(httpx, "AsyncClient", _Client)
    slept: list[float] = []

    async def sleep(s: float) -> None:
        slept.append(s)

    import asyncio

    monkeypatch.setattr(asyncio, "sleep", sleep)
    _Client.posts = 0
    st = SimpleNamespace(
        callback_token="", agent_token="t", lab_manager_url="http://agent", lab_start_timeout_s=60, lab_job_timeout_s=45,
        lab_failover=(), lab_pool_emulators=(), lab_pool_wake_s=0, lab_restart_retry_s=20,
    )
    f = LabVerification()
    f.deps = SimpleNamespace(settings=st)
    f.state = SimpleNamespace(id="run-1")
    f.slept = slept  # type: ignore[attr-defined]
    return f


def _blk() -> Any:
    return SimpleNamespace(mode="sandbox", command="echo hi", capture="none", emulators=())


@pytest.mark.parametrize(
    "first",
    [httpx.ConnectError("refused"), httpx.RemoteProtocolError("dropped"), httpx.ReadError("reset"), 502, 503, 504],
)
async def test_a_run_the_restart_dropped_is_asked_once_more(flow: LabVerification, first: Any) -> None:
    _Client.answers = [first, 200]
    assert await flow._call_lab_manager(_blk()) == {"exit_code": 0}
    assert _Client.posts == 2
    assert flow.slept == [20]  # type: ignore[attr-defined]


async def test_a_second_drop_gives_up_as_unavailable(flow: LabVerification) -> None:
    _Client.answers = [httpx.ConnectError("refused"), 503]
    with pytest.raises(LabUnavailable):
        await flow._call_lab_manager(_blk())
    assert _Client.posts == 2


@pytest.mark.parametrize("first", [httpx.ReadTimeout("slow"), httpx.ConnectTimeout("slow"), 401, 500])
async def test_timeouts_and_other_errors_are_not_retried(flow: LabVerification, first: Any) -> None:
    _Client.answers = [first, 200]
    with pytest.raises(LabUnavailable) as e:
        await flow._call_lab_manager(_blk())
    assert not isinstance(e.value, LabRestarting)
    assert _Client.posts == 1
    assert flow.slept == []  # type: ignore[attr-defined]


async def test_the_seo_agents_own_503_is_not_a_restart(flow: LabVerification, monkeypatch: pytest.MonkeyPatch) -> None:
    async def post(self: Any, *a: Any, **kw: Any) -> Any:
        _Client.posts += 1
        return SimpleNamespace(is_error=True, status_code=503, json=lambda: {"detail": "ephemeral lab verification is not configured"})

    monkeypatch.setattr(_Client, "post", post)
    with pytest.raises(LabUnavailable, match="not configured"):
        await flow._call_lab_manager(_blk())
    assert _Client.posts == 1


async def test_a_refused_command_is_not_retried(flow: LabVerification) -> None:
    from app.execution.lab import LabCommandRefused

    _Client.answers = [422, 200]
    with pytest.raises(LabCommandRefused):
        await flow._call_lab_manager(_blk())
    assert _Client.posts == 1


def test_the_wait_is_a_setting() -> None:
    assert load_settings({}).lab_restart_retry_s == 20
    assert load_settings({"SEO_LAB_RESTART_RETRY_SECONDS": "0"}).lab_restart_retry_s == 0
    assert load_settings({"SEO_LAB_RESTART_RETRY_SECONDS": "999"}).lab_restart_retry_s == 120
