"""The install step waits for the tool cache (D-276). The cache is one pod (strategy Recreate, an RWO volume) that is
recreated on every release and restart; a lab run that installed while no pod was ready failed with pip's
"Could not find a version that satisfies the requirement cloudpickle==… (from versions: none)", and passed on retry."""

from __future__ import annotations

import io
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest

import app.lab_runner as runner
from app.execution.lab_tools import InstallClock
from app.lab_packages import Packages, mirror_unreachable
from app.lab_runner import RunLog, run_sandbox

real_wait = runner.wait_for_cache  # conftest makes the cache answer at once for every other test


class Clock:
    def __init__(self) -> None:
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t

    def sleep(self, s: float) -> None:
        self.t += s


def _log() -> tuple[RunLog, io.StringIO]:
    out = io.StringIO()
    return RunLog({"LAB_RUN_ID": "run-1"}, out), out


def _lines(out: io.StringIO) -> list[dict[str, Any]]:
    return [json.loads(line) for line in out.getvalue().splitlines()]


def test_a_cache_that_answers_at_once_is_not_waited_for() -> None:
    clock = Clock()
    log, out = _log()
    asked: list[str] = []
    err = real_wait("http://cache", InstallClock(180, clock), log, check=lambda u, t: asked.append(u) or "", sleep=clock.sleep, now=clock)
    assert err == "" and asked == ["http://cache"] and out.getvalue() == ""


def test_the_install_step_waits_until_the_cache_answers_and_logs_the_wait() -> None:
    clock = Clock()
    log, out = _log()
    answers = iter(["HTTP 503", "Connection refused", "HTTP 503", ""])
    err = real_wait("http://cache", InstallClock(180, clock), log, check=lambda u, t: next(answers), sleep=clock.sleep, now=clock)
    assert err == ""
    lines = _lines(out)
    assert [ln["event"] for ln in lines] == ["lab_install_wait", "lab_install_wait"]
    assert lines[0]["msg"].startswith("lab_install waiting for the tool cache at http://cache") and lines[0]["reason"] == "HTTP 503"
    assert lines[1]["seconds"] == 3.0 and lines[1]["ready"] is True and "waited 3.0 s" in lines[1]["msg"]
    assert log.steps[-1]["name"] == "lab.tool_cache_wait"


def test_the_wait_is_bounded_by_the_install_time() -> None:
    clock = Clock()
    log, out = _log()
    asked: list[float] = []
    err = real_wait("http://cache", InstallClock(30, clock), log, check=lambda u, t: asked.append(clock.t) or "HTTP 503", sleep=clock.sleep, now=clock)
    assert err == "the tool cache at http://cache did not answer for 30 s (last: HTTP 503); nothing could be installed"
    assert len(asked) == 30 and clock.t == 1030.0  # every second, never past the install time
    last = _lines(out)[-1]
    assert last["level"] == "error" and last["ready"] is False and last["seconds"] == 30.0


def test_run_sandbox_does_not_install_or_run_when_the_cache_never_answers(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(runner, "wait_for_cache", lambda url, clock, log=None: f"the tool cache at {url} did not answer for 180 s (last: HTTP 503); nothing could be installed")
    monkeypatch.setattr(runner, "_run_command", lambda *a, **k: pytest.fail("the command must not run"))
    pkgs = Packages("http://cache", "amd64", tmp_path / "scratch", sets_dir=tmp_path / "no-sets", npm_dir=tmp_path / "no-npm")
    pkgs.need_modules = lambda m: pytest.fail("nothing may install")  # type: ignore[method-assign]
    rc, out, err, report = run_sandbox("python3 -c 'import sklearn'", 45, "http://cache", str(tmp_path / "scratch"), packages=pkgs, install_timeout_s=180)
    assert (rc, out) == (1, "")
    assert err == "[lab] the tool cache at http://cache did not answer for 180 s (last: HTTP 503); nothing could be installed"
    assert report["install_errors"] == [err.removeprefix("[lab] ")]


def test_the_real_check_asks_healthz() -> None:
    seen: list[str] = []

    class H(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            seen.append(self.path)
            self.send_response(200 if self.path == "/healthz" else 404)
            self.end_headers()

        def log_message(self, *a: Any) -> None:
            pass

    srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        url = f"http://127.0.0.1:{srv.server_address[1]}/"
        assert runner._cache_answers(url, 2) == ""
        assert seen == ["/healthz"]
    finally:
        srv.shutdown()
    assert runner._cache_answers(url, 1) != ""  # nothing listening now


def _sets(tmp_path: Path, script: str) -> tuple[Packages, Path]:
    sets = tmp_path / "sets"
    sets.mkdir()
    (sets / "python-sets.toml").write_text('[sets.ml]\nmodules = ["sklearn"]\n', encoding="utf-8")
    (sets / "ml.txt").write_text("cloudpickle==3.1.1\n", encoding="utf-8")
    calls = tmp_path / "calls"
    py = tmp_path / "py"
    py.write_text(f"#!/bin/sh\necho x >> {calls}\nn=$(wc -l < {calls})\n{script}\n", encoding="utf-8")
    py.chmod(0o755)
    return Packages("http://cache:8080", "amd64", tmp_path / "scratch", sets_dir=sets, python=str(py)), calls


NONE = "ERROR: Could not find a version that satisfies the requirement cloudpickle==3.1.1 (from versions: none)"


def test_a_python_set_is_tried_again_when_the_mirror_did_not_answer(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LAB_INSTALL_ATTEMPTS", "3")
    monkeypatch.setenv("LAB_INSTALL_WAIT_SECONDS", "0")
    pkgs, calls = _sets(tmp_path, f'[ "$n" -lt 2 ] && {{ echo "{NONE}" >&2; exit 1; }}; exit 0')
    seen: list[tuple[str, bool, int, str]] = []
    pkgs.on_install = lambda what, ok, s, attempt, reason: seen.append((what, ok, attempt, reason))
    assert pkgs.need_modules(["sklearn"]) is True
    assert len(calls.read_text().splitlines()) == 2 and pkgs.installed == ["python set ml"] and pkgs.errors == []
    assert [(w, ok, a) for w, ok, a, _ in seen] == [("python set ml", False, 1), ("python set ml", True, 2)]
    assert seen[0][3].endswith("(trying again)")


def test_another_python_set_failure_is_not_tried_again(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LAB_INSTALL_ATTEMPTS", "3")
    pkgs, calls = _sets(tmp_path, 'echo "ERROR: THESE PACKAGES DO NOT MATCH THE HASHES" >&2; exit 1')
    assert pkgs.need_modules(["sklearn"]) is False
    assert len(calls.read_text().splitlines()) == 1
    assert pkgs.errors == ["python set ml: ERROR: THESE PACKAGES DO NOT MATCH THE HASHES"]


def test_the_last_attempt_reports_the_error(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LAB_INSTALL_ATTEMPTS", "2")
    pkgs, calls = _sets(tmp_path, f'echo "{NONE}" >&2; exit 1')
    assert pkgs.need_modules(["sklearn"]) is False
    assert len(calls.read_text().splitlines()) == 2 and pkgs.errors == [f"python set ml: {NONE}"]


@pytest.mark.parametrize(
    ("text", "retry"),
    [
        (NONE, True),
        ("WARNING: Retrying ... NewConnectionError('Failed to establish a new connection: [Errno 111] Connection refused')", True),
        ("upstream connect error or disconnect/reset before headers. no healthy upstream", True),
        ("ERROR: THESE PACKAGES DO NOT MATCH THE HASHES FROM THE REQUIREMENTS FILE", False),
        ("ERROR: No space left on device", False),
    ],
)
def test_mirror_unreachable(text: str, retry: bool) -> None:
    assert mirror_unreachable(text) is retry
