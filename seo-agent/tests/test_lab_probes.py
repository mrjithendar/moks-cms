"""Capability probes in the Lab image (KAN-202, D-407): ported from the retired runner (lab-runner/, D-405) and made
functional. A probe tells a missing tool from a broken, slow or wrong-version one; the report is bounded; nothing in
the probes or the recipe runner polls, listens or reaches the host."""

from __future__ import annotations

import ast
import json
import os
import re
import shutil
import time
from collections.abc import Sequence
from pathlib import Path

import pytest

from app.execution import lab_probes as probes

ROOT = Path(__file__).resolve().parents[1]
MODULES = [ROOT / "app" / "execution" / f"{name}.py" for name in ("lab_probes", "lab_recipes", "lab_recipe_runner")]
CLEAN_ENV = {"PATH": "/usr/bin:/bin", "HOME": "/tmp"}


def fake_runner(answers: dict[str, tuple[int, str]]):
    def runner(argv: Sequence[str], timeout_s: float) -> tuple[int, str]:
        return answers.get(argv[0], (0, ""))

    return runner


@pytest.fixture
def on_path(monkeypatch: pytest.MonkeyPatch):
    """Pretend every tool is installed, unless its name is in the returned set."""
    absent: set[str] = set()
    monkeypatch.setattr(probes, "_which", lambda name: None if name in absent else f"/usr/bin/{name}")
    return absent


def by_id(results) -> dict[str, probes.ProbeResult]:
    return {r.id: r for r in results}


def test_probes_tell_missing_broken_timeout_mismatch_and_working_apart(on_path: set[str]) -> None:
    on_path.add("absent")
    runner = fake_runner({"good": (0, "good v1.2.3"), "bad": (2, "segfault"), "slow": (124, "timed out"), "old": (0, "old 1.0.0"), "mute": (0, "")})
    got = by_id(probes.run_probe(p, runner) for p in [
        probes.Probe("tool.good", ("good", "--version"), "v1.2.3"),
        probes.Probe("tool.absent", ("absent", "--version")),
        probes.Probe("tool.bad", ("bad", "--version")),
        probes.Probe("tool.slow", ("slow", "--version")),
        probes.Probe("tool.old", ("old", "--version"), "2.0.0"),
        probes.Probe("tool.mute", ("mute", "--version"), "1.0.0"),
    ])
    assert {k: v.status for k, v in got.items()} == {
        "tool.good": "working", "tool.absent": "missing", "tool.bad": "broken", "tool.slow": "timeout", "tool.old": "mismatch", "tool.mute": "broken",
    }
    assert got["tool.good"].version == "1.2.3" and got["tool.good"].ok
    assert got["tool.old"].version == "1.0.0" and got["tool.old"].expected == "2.0.0" and not got["tool.old"].ok
    assert "exited 2" in got["tool.bad"].detail


def test_probes_never_raise_for_missing_tools(on_path: set[str]) -> None:
    """Ported from lab-runner/tests/test_runner.py: with nothing installed every probe is `missing`, never an error."""
    on_path.update({"python3", "node", "git", "Xvfb", "claude", "helm"})
    results = by_id(probes.run_probe(p, fake_runner({})) for p in probes.default_probes(["cli", "gui", "claude"], ["helm"], {}, {}))
    assert results["linux.cli"].status == "working"
    for pid in ("tool.python3", "tool.node", "tool.git", "gui.display", "tool.claude", "tool.helm"):
        assert results[pid].status == "missing", pid


def test_browser_probe_reads_missing_and_broken(on_path: set[str]) -> None:
    missing = probes.run_probe(probes.Probe("browser.firefox", kind="browser"), fake_runner({"node": (3, "Error: browserType.launch: Executable doesn't exist at /ms")}))
    broken = probes.run_probe(probes.Probe("browser.chromium", kind="browser"), fake_runner({"node": (3, "Error: crashed\n at x")}))
    works = probes.run_probe(probes.Probe("browser.chromium", kind="browser"), fake_runner({"node": (0, "chromium 159.0.8154.6")}))
    assert (missing.status, broken.status, works.status) == ("missing", "broken", "working")
    assert works.version == "159.0.8154.6" and broken.detail == "chromium: Error: crashed"


def test_catalogue_tools_use_their_pinned_check_and_version() -> None:
    import tomllib

    cat = tomllib.loads((ROOT / "app" / "data" / "lab_tools.toml").read_text())
    p = probes.tool_probe("claude", cat, {})
    assert p.argv == ("claude", "--version") and p.expect == cat["tools"]["claude"]["version"]
    assert probes.tool_probe("helm", cat).expect == cat["tools"]["helm"]["version"]
    assert probes.tool_probe("playwright", {}, {"playwright": "1.65.1"}).expect == "1.65.1"
    assert probes.tool_probe("xvfb").kind == "present"


def test_report_is_bounded_by_its_budget(on_path: set[str]) -> None:
    ticks = iter([0.0, 0.0, 10.0, 10.0, 10.0])
    budget = probes.Budget(total_s=5, clock=lambda: next(ticks, 10.0))
    body = probes.report([probes.Probe("tool.a", ("a",)), probes.Probe("tool.b", ("b",))], fake_runner({}), budget, environ=CLEAN_ENV)
    got = {p["id"]: p for p in body["probes"]}
    assert got["tool.a"]["status"] == "working"
    assert got["tool.b"]["status"] == "timeout" and "budget" in got["tool.b"]["detail"]


def test_run_kills_the_whole_process_group_on_timeout(tmp_path: Path) -> None:
    if not shutil.which("python3"):
        pytest.skip("python3 not on PATH")
    marker = tmp_path / "child-alive"
    child = tmp_path / "child.py"
    child.write_text(f"import pathlib, time\ntime.sleep(1.5)\npathlib.Path({str(marker)!r}).write_text('x')\n")
    script = tmp_path / "spawn.py"
    script.write_text(f"import subprocess, sys, time\nsubprocess.Popen([sys.executable, {str(child)!r}])\ntime.sleep(30)\n")
    t0 = time.monotonic()
    code, out = probes.run(["python3", str(script)], 0.5)
    assert code == 124 and out == "timed out" and time.monotonic() - t0 < 5
    time.sleep(2)
    assert not marker.exists(), "the step's child kept running after the timeout"


def test_run_reports_a_missing_binary_without_raising() -> None:
    assert probes.run(["/nonexistent/tool-xyz"], 1) == (127, "not installed")


def test_run_passes_no_inherited_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GITHUB_TOKEN", "should-not-leak")
    monkeypatch.setenv("DISPLAY", ":0")
    code, out = probes.run(["python3", "-c", "import os; print(sorted(os.environ))"], 10)
    assert code == 0
    names = set(json.loads(out.replace("'", '"')))
    assert "GITHUB_TOKEN" not in names and "DISPLAY" not in names
    assert {"PATH", "HOME", "LANG"} <= names


def test_isolation_findings_flag_tokens_sockets_displays_credentials_and_personal_home() -> None:
    clean = by_id(probes.isolation_findings({"HOME": "/tmp", "PATH": "/usr/bin"}, exists=lambda p: False, uid=10001))
    assert all(r.ok for r in clean.values()) and len(clean) == 6
    dirty = by_id(probes.isolation_findings(
        {"HOME": "/home/owner", "DISPLAY": ":10", "SSH_AUTH_SOCK": "/run/x", "KUBECONFIG": "/k", "ANTHROPIC_API_KEY": "k"},
        exists=lambda p: p in (probes.SA_TOKEN, "/var/run/docker.sock", "/home/owner/.claude/.credentials.json"), uid=0,
    ))
    assert not any(r.ok for r in dirty.values())
    assert "DISPLAY" in dirty["isolation.no_host_display"].detail and "SSH_AUTH_SOCK" in dirty["isolation.no_host_display"].detail
    assert "KUBECONFIG" in dirty["isolation.no_credentials"].detail and "ANTHROPIC_API_KEY" in dirty["isolation.no_credentials"].detail
    # A value is never copied into the report, only the variable's name.
    assert "/home/owner/.claude" not in json.dumps([r.as_dict() for r in dirty.values()]).replace("HOME is /home/owner", "")


def test_report_health_needs_isolation_and_every_required_probe(on_path: set[str]) -> None:
    ok = probes.report([probes.Probe("tool.a", ("a",))], fake_runner({}), required=["tool.a"], environ=CLEAN_ENV)
    assert ok["schema"] == probes.SCHEMA and ok["isolated"] in (True, False)
    on_path.add("a")
    bad = probes.report([probes.Probe("tool.a", ("a",))], fake_runner({}), required=["tool.a"], environ=CLEAN_ENV)
    assert bad["failedRequired"] == ["tool.a"] and not bad["healthy"]
    assert re.fullmatch(r"sha256:[0-9a-f]{64}", bad["digest"])
    assert probes.statuses(bad)["tool.a"] == "missing"


def test_host_facts_carry_no_address_or_names() -> None:
    """Ported from the retired runner's tests."""
    facts = probes.host_facts("/")
    assert set(facts) == {"kernel", "arch", "cpus", "memoryBytes", "diskFreeBytes"}


@pytest.mark.skipif(shutil.which("Xvfb") is None, reason="Xvfb not installed here; CI's GUI image smoke test runs it")
def test_the_virtual_display_starts_and_always_stops() -> None:
    with probes.virtual_display() as display:
        number = display.lstrip(":")
        assert Path(f"/tmp/.X11-unix/X{number}").exists()
    for _ in range(50):
        if not Path(f"/tmp/.X11-unix/X{number}").exists():
            break
        time.sleep(0.05)
    assert not Path(f"/tmp/.X11-unix/X{number}").exists()
    assert probes.run_probe(probes.Probe("gui.display", kind="display"), lambda argv, t: (0, "")).status == "working"


def test_no_poller_daemon_listener_or_shell_in_the_probes_and_runner() -> None:
    """KAN-202: the probes and the recipe runner are one-shot Job steps. They open no listening socket, run no loop that
    polls a server, start no shell and never use shell=True."""
    forbidden_imports = {"socket", "socketserver", "http.server", "asyncio", "sched", "threading", "urllib.request", "http.client"}
    for path in MODULES:
        tree = ast.parse(path.read_text())
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                assert not {a.name for a in node.names} & forbidden_imports, f"{path.name} imports {[a.name for a in node.names]}"
            if isinstance(node, ast.ImportFrom):
                assert node.module not in forbidden_imports, f"{path.name} imports {node.module}"
            if isinstance(node, ast.While):
                assert not (isinstance(node.test, ast.Constant) and node.test.value is True), f"{path.name}: while True"
            if isinstance(node, ast.keyword) and node.arg == "shell":
                pytest.fail(f"{path.name}: shell= passed to a subprocess")
        text = path.read_text()
        assert "/bin/bash" not in text and '"bash", "-c"' not in text


def test_the_gui_image_runs_one_shot_as_a_non_root_user() -> None:
    dockerfile = (ROOT / "lab" / "gui" / "Dockerfile").read_text()
    assert re.search(r'^CMD \["python3", "-m", "app\.execution\.lab_probes"', dockerfile, re.M)
    assert re.search(r"^USER 1001:1001$", dockerfile, re.M)
    assert "EXPOSE" not in dockerfile and "systemd" not in dockerfile.replace("nothing here", "")


def test_the_retired_runner_records_where_its_probes_went() -> None:
    retired = (ROOT.parent / "lab-runner" / "RETIRED.md").read_text()
    assert "lab_probes.py" in retired and "D-407" in retired


def test_cli_prints_one_json_report(capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch) -> None:
    for name in probes.CREDENTIAL_VARS + probes.HOST_DISPLAY_VARS:
        monkeypatch.delenv(name, raising=False)
    code = probes.main(["--tool", "definitely-not-a-tool-xyz", "--require", "tool.definitely-not-a-tool-xyz", "--budget", "60"])
    body = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert code == 1 and body["failedRequired"] == ["tool.definitely-not-a-tool-xyz"]
    assert {p["id"]: p["status"] for p in body["probes"]}["tool.definitely-not-a-tool-xyz"] == "missing"
    assert os.environ.get("PATH")  # the probe ran with its own environment; ours is untouched
