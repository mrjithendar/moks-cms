"""Lab runs across a seo-agent restart (D-247): the runner exits cleanly when nobody waits for its result, and the new
seo-agent deletes the lab Jobs the previous process started."""

from __future__ import annotations

import io
import json
import urllib.error
import urllib.request
from datetime import timedelta
from typing import Any

import pytest

from app import lab_runner
from app.execution.lab import LAB_JOB_LABEL, MANAGED_BY, MANAGER, LabManager


def _template(tmp_path) -> str:
    p = tmp_path / "sandbox.yaml"
    p.write_text(json.dumps({"spec": {"template": {"spec": {"containers": [{"name": "lab", "image": "moks-cms-lab:test"}]}}}}), encoding="utf-8")
    return str(p)


def _http_error(code: int) -> urllib.error.HTTPError:
    return urllib.error.HTTPError("http://cb", code, "x", {}, io.BytesIO(b""))  # type: ignore[arg-type]


class _Resp:
    def __enter__(self):
        return self

    def __exit__(self, *a: Any) -> None:
        return None

    def read(self) -> bytes:
        return b"{}"


def _opener(answers: list[Any]):
    calls: list[int] = []

    def opener(req, timeout):
        calls.append(1)
        a = answers.pop(0)
        if isinstance(a, Exception):
            raise a
        return _Resp()

    opener.calls = calls  # type: ignore[attr-defined]
    return opener


@pytest.mark.parametrize("code", [401, 403, 404])
def test_a_callback_nobody_waits_for_logs_one_line_and_is_not_retried(code: int, capsys: pytest.CaptureFixture[str]) -> None:
    opener = _opener([_http_error(code)])
    assert lab_runner._post_callback("http://cb", "t", {"exit_code": 0}, opener=opener, sleep=lambda s: None) is False
    assert len(opener.calls) == 1  # type: ignore[attr-defined]
    line = json.loads(capsys.readouterr().out.strip())
    assert line["event"] == "lab_callback_unclaimed" and line["status"] == code and "restarted" in line["message"]


def test_5xx_and_connection_errors_are_retried_with_pauses() -> None:
    pauses: list[float] = []
    opener = _opener([_http_error(503), urllib.error.URLError("refused"), _Resp()])
    assert lab_runner._post_callback("http://cb", "t", {}, opener=opener, sleep=pauses.append, pause_s=2) is True
    assert pauses == [2, 2]


def test_a_5xx_that_never_ends_is_raised_after_the_last_try() -> None:
    opener = _opener([_http_error(502)] * 3)
    with pytest.raises(urllib.error.HTTPError):
        lab_runner._post_callback("http://cb", "t", {}, opener=opener, sleep=lambda s: None, attempts=3)


def test_the_runner_exits_with_the_runs_own_code_when_seo_agent_restarted(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(lab_runner, "_run_command", lambda *a, **k: (3, "", "boom"))
    monkeypatch.setattr(urllib.request, "urlopen", _opener([_http_error(401)]))
    for k, v in {"LAB_MODE": "k3s-ro", "LAB_COMMAND": "kubectl get pods", "LAB_CALLBACK_URL": "http://cb", "LAB_CALLBACK_TOKEN": "t"}.items():
        monkeypatch.setenv(k, v)
    monkeypatch.delenv("LAB_EMULATORS", raising=False)
    assert lab_runner.main() == 3


class _Kube:
    def __init__(self, jobs: list[dict[str, Any]]):
        self.jobs, self.selectors, self.deleted = jobs, [], []

    async def list_jobs(self, namespace: str, selector: str) -> list[dict[str, Any]]:
        self.selectors.append(selector)
        return self.jobs

    async def delete_job(self, namespace: str, name: str) -> None:
        self.deleted.append(name)


def _job(name: str, created: str) -> dict[str, Any]:
    return {"metadata": {"name": name, "creationTimestamp": created}}


async def test_startup_deletes_only_lab_jobs_older_than_this_process(tmp_path) -> None:
    kube = _Kube([])
    mgr = LabManager(kube, namespace="jithendar", sandbox_template_path=_template(tmp_path), k3s_ro_template_path="", callback_base_url="http://cb")  # type: ignore[arg-type]
    ts = lambda d: (mgr.started_at + timedelta(seconds=d)).strftime("%Y-%m-%dT%H:%M:%SZ")  # noqa: E731
    kube.jobs = [_job("seo-lab-old", ts(-90)), _job("seo-lab-same-second", ts(0)), _job("seo-lab-new", ts(5)), _job("seo-lab-bad", "")]
    assert await mgr.delete_leftovers() == ["seo-lab-old"]
    assert kube.deleted == ["seo-lab-old"]
    # Flow-run Jobs share the managed-by label but carry no lab-job label, so they are never listed.
    assert kube.selectors == [f"{MANAGED_BY}={MANAGER},{LAB_JOB_LABEL}"]


async def test_startup_cleanup_never_fails_the_agent(tmp_path) -> None:
    class _Down(_Kube):
        async def list_jobs(self, namespace: str, selector: str) -> list[dict[str, Any]]:
            raise RuntimeError("api down")

    mgr = LabManager(_Down([]), namespace="jithendar", sandbox_template_path=_template(tmp_path), k3s_ro_template_path="", callback_base_url="http://cb")  # type: ignore[arg-type]
    assert await mgr.delete_leftovers() == []
