"""Lab runs across a seo-agent restart (D-247): the runner exits cleanly when nobody waits for its result, and the new
seo-agent deletes the lab Jobs nobody waits for: only those whose starter pod is gone (D-250)."""

from __future__ import annotations

import asyncio
import io
import json
import urllib.error
import urllib.request
from datetime import timedelta
from typing import Any

import pytest

from app import lab_runner
from app.execution.lab import LAB_JOB_LABEL, LAB_STARTER_LABEL, MANAGED_BY, MANAGER, LabManager, build_lab_job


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
    def __init__(self, jobs: list[dict[str, Any]], pods: dict[str, Any] | None = None):
        self.jobs, self.selectors, self.deleted, self.pods, self.pod_gets = jobs, [], [], pods or {}, []

    async def list_jobs(self, namespace: str, selector: str) -> list[dict[str, Any]]:
        self.selectors.append(selector)
        return self.jobs

    async def delete_job(self, namespace: str, name: str) -> None:
        self.deleted.append(name)

    async def get_pod(self, namespace: str, name: str) -> dict[str, Any] | None:
        self.pod_gets.append(name)
        pod = self.pods.get(name)
        if isinstance(pod, Exception):
            raise pod
        return pod


def _job(name: str, created: str, starter: str = "") -> dict[str, Any]:
    return {"metadata": {"name": name, "creationTimestamp": created, "labels": {LAB_STARTER_LABEL: starter} if starter else {}}}


def _mgr(tmp_path, kube: _Kube) -> LabManager:
    return LabManager(kube, namespace="jithendar", sandbox_template_path=_template(tmp_path), k3s_ro_template_path="", callback_base_url="http://cb", starter="seo-agent-new-abc12")  # type: ignore[arg-type]


def _ts(mgr: LabManager, d: float) -> str:
    return (mgr.started_at + timedelta(seconds=d)).strftime("%Y-%m-%dT%H:%M:%SZ")


async def test_this_pods_jobs_from_before_a_container_restart_are_deleted(tmp_path) -> None:
    kube = _Kube([])
    mgr = _mgr(tmp_path, kube)
    me = mgr.starter
    kube.jobs = [_job("seo-lab-old", _ts(mgr, -90), me), _job("seo-lab-same-second", _ts(mgr, 0), me), _job("seo-lab-new", _ts(mgr, 5), me), _job("seo-lab-bad", "", me)]
    assert await mgr.delete_leftovers() == ["seo-lab-old"]
    assert kube.deleted == ["seo-lab-old"] and kube.pod_gets == []
    # Flow-run Jobs share the managed-by label but carry no lab-job label, so they are never listed.
    assert kube.selectors == [f"{MANAGED_BY}={MANAGER},{LAB_JOB_LABEL}"]


async def test_a_running_starter_pods_jobs_are_kept(tmp_path) -> None:
    kube = _Kube([], pods={"seo-agent-old-xyz": {"status": {"phase": "Running"}}})
    mgr = _mgr(tmp_path, kube)
    kube.jobs = [_job("seo-lab-a", _ts(mgr, -30), "seo-agent-old-xyz"), _job("seo-lab-b", _ts(mgr, -3600), "seo-agent-old-xyz")]
    assert await mgr.delete_leftovers() == []
    assert kube.pod_gets == ["seo-agent-old-xyz"]  # one GET per starter


async def test_a_gone_starter_pods_jobs_are_deleted(tmp_path) -> None:
    kube = _Kube([], pods={"seo-agent-evicted": {"status": {"phase": "Failed"}}})
    mgr = _mgr(tmp_path, kube)
    kube.jobs = [_job("seo-lab-a", _ts(mgr, -30), "seo-agent-old-xyz"), _job("seo-lab-b", _ts(mgr, 30), "seo-agent-old-xyz"), _job("seo-lab-c", _ts(mgr, -30), "seo-agent-evicted")]
    assert await mgr.delete_leftovers() == ["seo-lab-a", "seo-lab-b", "seo-lab-c"]


async def test_unlabelled_jobs_go_only_when_older_than_the_longest_run(tmp_path) -> None:
    kube = _Kube([])
    mgr = _mgr(tmp_path, kube)
    old, recent = -mgr.longest_run_s - 1, -mgr.longest_run_s + 10
    kube.jobs = [_job("seo-lab-old", _ts(mgr, old)), _job("seo-lab-recent", _ts(mgr, recent))]
    assert await mgr.delete_leftovers() == ["seo-lab-old"]
    assert kube.pod_gets == []


async def test_api_errors_are_survived(tmp_path) -> None:
    class _Flaky(_Kube):
        async def delete_job(self, namespace: str, name: str) -> None:
            if name == "seo-lab-del-fails":
                raise RuntimeError("api down")
            await super().delete_job(namespace, name)

    kube = _Flaky([], pods={"seo-agent-unknown": RuntimeError("forbidden")})
    mgr = _mgr(tmp_path, kube)
    kube.jobs = [_job("seo-lab-pod-check-fails", _ts(mgr, -30), "seo-agent-unknown"), _job("seo-lab-del-fails", _ts(mgr, -30), "seo-agent-gone"), _job("seo-lab-ok", _ts(mgr, -30), "seo-agent-gone")]
    assert await mgr.delete_leftovers() == ["seo-lab-ok"]  # the pod we could not check keeps its Job

    class _Down(_Kube):
        async def list_jobs(self, namespace: str, selector: str) -> list[dict[str, Any]]:
            raise RuntimeError("api down")

    assert await _mgr(tmp_path, _Down([])).delete_leftovers() == []


async def test_the_cleanup_runs_again_every_start_time(tmp_path) -> None:
    kube = _Kube([])
    mgr = _mgr(tmp_path, kube)
    waits: list[float] = []

    async def sleep(s: float) -> None:
        waits.append(s)
        if len(waits) == 3:
            raise asyncio.CancelledError

    with pytest.raises(asyncio.CancelledError):
        await mgr.delete_leftovers_forever(sleep=sleep)
    assert len(kube.selectors) == 3 and waits == [mgr.start_timeout_s] * 3


def test_lab_jobs_carry_the_starter_pod(tmp_path) -> None:
    job = build_lab_job({"spec": {"template": {"spec": {"containers": [{"name": "lab"}]}}}}, job_name="seo-lab-x", namespace="jithendar", mode="sandbox", command="echo", capture="none",
                        callback_url="http://cb", callback_token="t", deadline_s=60, ttl_s=60, starter="seo-agent-abc")
    assert job["metadata"]["labels"][LAB_STARTER_LABEL] == "seo-agent-abc"
    assert job["spec"]["template"]["metadata"]["labels"][LAB_STARTER_LABEL] == "seo-agent-abc"
    assert LAB_STARTER_LABEL not in build_lab_job({"spec": {"template": {"spec": {"containers": [{"name": "lab"}]}}}}, job_name="seo-lab-y", namespace="jithendar", mode="sandbox",
                                                  command="echo", capture="none", callback_url="http://cb", callback_token="t", deadline_s=60, ttl_s=60)["metadata"]["labels"]


def test_the_starter_defaults_to_hostname_and_skips_invalid_label_values(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("HOSTNAME", "seo-agent-7d9f-abcde")
    mk = lambda **k: LabManager(_Kube([]), namespace="jithendar", sandbox_template_path=_template(tmp_path), k3s_ro_template_path="", callback_base_url="http://cb", **k)  # type: ignore[arg-type]  # noqa: E731
    assert mk().starter == "seo-agent-7d9f-abcde"
    assert mk(starter="not a label!").starter == ""
