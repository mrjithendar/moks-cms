"""`brew install` runs in the install time, before the command (D-271, KAN-94). Unpacking ~11 bottles at 500m CPU ran
past the command's own 50 s (`brew install wget`, `brew install yq k9s`); the cache served the bottles in seconds."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

import app.lab_runner as runner
from app.lab_packages import Packages, brew_installs_in
from app.lab_runner import run_sandbox


def test_the_runner_finds_plain_brew_installs() -> None:
    assert brew_installs_in("brew install wget && wget --version | head -1") == ["wget"]
    assert brew_installs_in("brew install yq k9s && yq --version") == ["yq", "k9s"]
    assert brew_installs_in("set -e\nbrew install jq; sudo brew install jq openssl@3 && (brew install python-tk@3.12)") == ["jq", "openssl@3", "python-tk@3.12"]
    assert brew_installs_in("if true; then brew install tree; fi") == ["tree"]
    # Flags, taps, files, quotes, redirects and variables are left to the command itself.
    for cmd in (
        "brew install -s jq",
        "brew install --cask x",
        "brew install a/b/c",
        "brew install ./x.rb",
        'brew install "jq"',
        "brew install jq 2>&1",
        "brew install $F",
        "echo brew install jq",
        "brew info jq",
        "brew install",
        "brew reinstall jq",
    ):
        assert brew_installs_in(cmd) == [], cmd


def _fake_brew(tmp_path: Path, body: str) -> str:
    log = tmp_path / "brew.log"
    script = tmp_path / "brew"
    script.write_text(f'#!/bin/bash\necho "$*" >> {log}\n{body}\n', encoding="utf-8")
    script.chmod(0o755)
    return str(script)


def _pkgs(tmp_path: Path, brew: str) -> Packages:
    return Packages("http://cache", "amd64", tmp_path / "scratch", sets_dir=tmp_path / "no-sets", npm_dir=tmp_path / "no-npm", brew=brew)


def _runs(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> list[tuple[int, list[str]]]:
    """Record each command run's time limit and what brew had done by then."""
    seen: list[tuple[int, list[str]]] = []

    def fake(mode: str, command: str, timeout_s: int, *a: Any, **kw: Any) -> tuple[int, str, str]:
        log = tmp_path / "brew.log"
        seen.append((timeout_s, log.read_text(encoding="utf-8").splitlines() if log.exists() else []))
        return 0, "ok", ""

    monkeypatch.setattr(runner, "_run_command", fake)
    return seen


def test_brew_installs_before_the_command_in_the_install_time(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    (tmp_path / "scratch").mkdir()
    pkgs = _pkgs(tmp_path, _fake_brew(tmp_path, "exit 0"))
    seen = _runs(monkeypatch, tmp_path)
    rc, out, _, report = run_sandbox("brew install yq k9s && yq --version", 50, "http://cache", str(tmp_path / "scratch"), packages=pkgs, install_timeout_s=180)
    assert (rc, out) == (0, "ok")
    assert seen == [(50, ["install yq k9s"])]  # installed before the command, which keeps its whole 50 s
    assert report["installed"] == ["brew yq", "brew k9s"] and report["install_errors"] == []
    assert pkgs.need_brew(["yq"]) is False  # once per run


def test_a_failed_brew_install_is_reported_and_retried(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    (tmp_path / "scratch").mkdir()
    monkeypatch.setenv("LAB_INSTALL_ATTEMPTS", "3")
    pkgs = _pkgs(tmp_path, _fake_brew(tmp_path, 'echo "Error: Failed to download resource" >&2; exit 1'))
    seen = _runs(monkeypatch, tmp_path)
    rc, _, _, report = run_sandbox("brew install wget && wget --version", 50, "http://cache", str(tmp_path / "scratch"), packages=pkgs, install_timeout_s=180)
    assert rc == 0 and seen[0][1] == ["install wget"] * 3  # the command still runs, with its own brew install
    assert report["install_errors"] == ["brew wget: Error: Failed to download resource"] and report["installed"] == []


def test_a_refusal_is_not_tried_again(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    (tmp_path / "scratch").mkdir()
    monkeypatch.setenv("LAB_INSTALL_ATTEMPTS", "3")
    msg = "brew: no x86_64_linux bottle for: argp-standalone. The lab installs bottles from homebrew/core only and never builds from source (D-269)."
    pkgs = _pkgs(tmp_path, _fake_brew(tmp_path, f'echo "{msg}" >&2; exit 1'))
    assert pkgs.need_brew(["argp-standalone"]) is False
    assert (tmp_path / "brew.log").read_text(encoding="utf-8").splitlines() == ["install argp-standalone"]
    assert pkgs.errors == [f"brew argp-standalone: {msg}"]


def test_a_brew_install_past_the_install_time_says_so(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    (tmp_path / "scratch").mkdir()
    pkgs = _pkgs(tmp_path, _fake_brew(tmp_path, "sleep 5"))
    _runs(monkeypatch, tmp_path)
    _, _, _, report = run_sandbox("brew install wget", 50, "http://cache", str(tmp_path / "scratch"), packages=pkgs, install_timeout_s=1)
    assert report["install_errors"] == ["installing brew wget took longer than 1 s (the lab's install time, SEO_LAB_START_TIMEOUT_SECONDS)"]


def test_no_brew_on_path_installs_nothing(tmp_path: Path) -> None:
    pkgs = _pkgs(tmp_path, str(tmp_path / "missing-brew"))
    assert pkgs.need_brew(["jq"]) is False and pkgs.errors == [] and pkgs.installed == []
