"""Installs have their own time in a lab run (D-254, KAN-94). Before, install time (tool cache, Python sets, npm) was
taken out of the command's 45 s: `python3 -c "import boto3"` timed out every time, and `aws --version && wrangler
--version && …` had 5 s left after 40 s of installs. The install time is the pod start time (SEO_LAB_START_TIMEOUT_SECONDS)."""

from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Any

import pytest

import app.execution.lab as lab_mod
import app.lab_runner as runner
from app.execution.lab import LabManager, build_lab_job
from app.execution.lab_tools import InstallClock, fetch_from_cache
from app.lab_packages import Packages
from app.lab_runner import Installer, run_sandbox
from tests.test_drafting_and_lab import _lab_template, _pod
from tests.test_lab_tool_cache import FAKE, _cat


class Clock:
    def __init__(self) -> None:
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t


def _runs(monkeypatch: pytest.MonkeyPatch, clock: Clock, results: list[tuple[int, str, str]], took: float = 0.0) -> list[int]:
    """Fake command runs: record each run's time limit, return the next result."""
    limits: list[int] = []

    def fake(mode: str, command: str, timeout_s: int, *a: Any, **kw: Any) -> tuple[int, str, str]:
        limits.append(timeout_s)
        clock.t += took
        return results[len(limits) - 1]

    monkeypatch.setattr(runner, "_run_command", fake)
    return limits


def _slow_fetch(clock: Clock, seconds: float, tries: list[str]):  # type: ignore[no-untyped-def]
    def fetch(tool, arch, cache, dest):  # type: ignore[no-untyped-def]
        tries.append(tool.name)
        clock.t += seconds
        return fetch_from_cache(tool, arch, cache, dest, download=lambda u: FAKE)

    return fetch


def _pkgs(tmp_path: Path) -> Packages:
    return Packages("http://cache", "amd64", tmp_path / "scratch", sets_dir=tmp_path / "no-sets", npm_dir=tmp_path / "no-npm")


def test_install_time_is_not_taken_out_of_the_command(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The live case: 40 s of installs, then the command had 5 s. Now it gets its whole time."""
    clock, tries = Clock(), []
    (tmp_path / "scratch").mkdir()
    inst = Installer(_cat(tmp_path), "http://cache", "amd64", tmp_path / "scratch" / "tools", fetch=_slow_fetch(clock, 40, tries))
    limits = _runs(monkeypatch, clock, [(0, "ok", "")])
    rc, out, _, report = run_sandbox("faketool x", 45, "http://cache", str(tmp_path / "scratch"), inst, _pkgs(tmp_path), install_timeout_s=180, clock=clock)
    assert (rc, out, limits) == (0, "ok", [45])
    assert report["installed"] == ["faketool 1.0.0"] and report["install_errors"] == []


def test_installs_past_their_time_say_so(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    clock, tries = Clock(), []
    (tmp_path / "scratch").mkdir()

    def fetch(tool, arch, cache, dest):  # type: ignore[no-untyped-def]
        tries.append(tool.name)
        clock.t += 200
        raise TimeoutError("timed out")

    inst = Installer(_cat(tmp_path), "http://cache", "amd64", tmp_path / "scratch" / "tools", attempts=3, fetch=fetch)
    limits = _runs(monkeypatch, clock, [(127, "", "bash: faketool: command not found"), (127, "", "bash: faketool: command not found")])
    rc, _, err, report = run_sandbox("faketool x", 45, "http://cache", str(tmp_path / "scratch"), inst, _pkgs(tmp_path), install_timeout_s=180, clock=clock)
    assert tries == ["faketool"]  # no more tries and no fallbacks once the time is over
    msg = "installing faketool 1.0.0 took longer than 180 s (the lab's install time, SEO_LAB_START_TIMEOUT_SECONDS)"
    assert report["install_errors"] == [msg]
    assert rc == 127 and limits == [45]  # nothing new installed: no second run
    assert err.endswith(f"[lab] {msg}")


def test_the_second_pass_counts_against_the_install_time(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Exit 127: the scan missed a tool. Its install is the second pass, on the same install clock; the command's two
    runs share the command's time."""
    clock, tries = Clock(), []
    (tmp_path / "scratch").mkdir()
    inst = Installer(_cat(tmp_path), "http://cache", "amd64", tmp_path / "scratch" / "tools", fetch=_slow_fetch(clock, 100, tries))
    limits = _runs(monkeypatch, clock, [(127, "", "bash: faketool: command not found"), (0, "ran", "")], took=10)
    rc, out, _, report = run_sandbox('t=faketool; "$t" x', 45, "http://cache", str(tmp_path / "scratch"), inst, _pkgs(tmp_path), install_timeout_s=180, clock=clock)
    assert (rc, out, tries, limits) == (0, "ran", ["faketool"], [45, 35])
    assert report["installed"] == ["faketool 1.0.0"]

    # The same, with the first pass using up the install time: the tool the scan missed is not installed.
    clock2, tries2 = Clock(), []
    inst2 = Installer(_cat(tmp_path), "http://cache", "amd64", tmp_path / "scratch" / "tools2", fetch=_slow_fetch(clock2, 200, tries2))
    _runs(monkeypatch, clock2, [(127, "", "bash: alttool: command not found")])
    rc, _, err, report = run_sandbox('t=alttool; faketool x; "$t"', 45, "http://cache", str(tmp_path / "scratch"), inst2, _pkgs(tmp_path), install_timeout_s=180, clock=clock2)
    assert tries2 == ["faketool"] and rc == 127
    assert report["install_errors"] == ["installing alttool 2.0.0 took longer than 180 s (the lab's install time, SEO_LAB_START_TIMEOUT_SECONDS)"]
    assert err.endswith("[lab] installing alttool 2.0.0 took longer than 180 s (the lab's install time, SEO_LAB_START_TIMEOUT_SECONDS)")


def test_without_an_install_time_the_installs_get_the_command_time(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """An old manager sets no LAB_INSTALL_TIMEOUT_SECONDS: the installs get the command's time, the command still its own."""
    clock, tries = Clock(), []
    (tmp_path / "scratch").mkdir()
    inst = Installer(_cat(tmp_path), "http://cache", "amd64", tmp_path / "scratch" / "tools", fetch=_slow_fetch(clock, 30, tries))
    limits = _runs(monkeypatch, clock, [(0, "ok", "")])
    run_sandbox("faketool x", 45, "http://cache", str(tmp_path / "scratch"), inst, _pkgs(tmp_path), clock=clock)
    assert inst.clock is not None and inst.clock.limit_s == 45 and limits == [45]


def test_a_python_set_install_past_the_install_time_says_so(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    pkgs = _pkgs(tmp_path)
    clock = Clock()
    pkgs.clock = InstallClock(180, clock)
    seen: list[float] = []

    def slow(argv: list[str], **kw: Any) -> Any:
        seen.append(kw["timeout"])
        raise subprocess.TimeoutExpired(argv, kw["timeout"])

    monkeypatch.setattr(subprocess, "run", slow)
    assert pkgs._run("python set cloud", ["pip"], 600) is None
    assert seen == [180.0]  # at most what is left of the install time, not the set's own 600 s
    assert pkgs.errors == ["installing python set cloud took longer than 180 s (the lab's install time, SEO_LAB_START_TIMEOUT_SECONDS)"]
    clock.t += 181
    assert pkgs._run("npm tool wrangler", ["npm"], 600) is None and len(seen) == 1  # no time left: not started
    assert pkgs.errors[-1].startswith("installing npm tool wrangler took longer than 180 s")


def test_the_job_carries_the_install_time() -> None:
    kw: dict[str, Any] = {"job_name": "seo-lab-x", "namespace": "jithendar", "command": "aws --version", "capture": "none", "callback_url": "http://cb", "callback_token": "t", "deadline_s": 60, "ttl_s": 60}
    tpl = {"spec": {"template": {"spec": {"containers": [{"name": "lab", "image": "lab:{build}"}]}}}}

    def env(job: dict[str, Any]) -> dict[str, Any]:
        return {e["name"]: e.get("value") for e in job["spec"]["template"]["spec"]["containers"][0]["env"]}

    assert env(build_lab_job(tpl, mode="sandbox", tool_cache_url="http://cache", install_timeout_s=180, **kw))["LAB_INSTALL_TIMEOUT_SECONDS"] == "180"
    assert "LAB_INSTALL_TIMEOUT_SECONDS" not in env(build_lab_job(tpl, mode="sandbox", tool_cache_url="", install_timeout_s=180, **kw))
    assert "LAB_INSTALL_TIMEOUT_SECONDS" not in env(build_lab_job(tpl, mode="k3s-ro", tool_cache_url="http://cache", install_timeout_s=180, **kw))


async def test_the_manager_waits_for_start_installs_and_command(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    jobs: list[dict[str, Any]] = []
    waits: list[float] = []

    class Kube:
        async def create_job(self, namespace: str, job: dict[str, Any]) -> None:
            jobs.append(job)

        async def delete_job(self, namespace: str, name: str) -> None:
            return None

        async def list_pods(self, namespace: str, selector: str) -> list[dict[str, Any]]:
            return [_pod("running")]

    mgr = LabManager(Kube(), namespace="jithendar", sandbox_template_path=_lab_template(tmp_path), k3s_ro_template_path="", callback_base_url="http://cb", timeout_s=45, start_timeout_s=180, tool_cache_url="http://cache")  # type: ignore[arg-type]

    async def wait_for(fut: Any, timeout: float) -> Any:  # noqa: ASYNC109 - stands in for asyncio.wait_for
        waits.append(timeout)
        raise TimeoutError

    monkeypatch.setattr(lab_mod.asyncio, "wait_for", wait_for)
    res = await mgr.run(mode="sandbox", command="python3 -c 'import boto3'")
    spec = jobs[0]["spec"]
    env = {e["name"]: e.get("value") for e in spec["template"]["spec"]["containers"][0]["env"]}
    assert env["LAB_INSTALL_TIMEOUT_SECONDS"] == "180" and env["LAB_TIMEOUT_SECONDS"] == "50"
    assert spec["activeDeadlineSeconds"] == 180 + 180 + 45 + 15  # pull + installs + command
    assert waits[-1] == 50 + 180  # after the pod started: installs + the runner's command time
    assert res["stderr"] == "ephemeral lab job timed out after 230s (180s for installs, 50s for the command)"
    assert mgr.longest_run_s == 180 * 2 + 180 + 45 + 15
