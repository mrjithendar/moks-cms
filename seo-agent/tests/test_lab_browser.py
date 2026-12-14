"""The lab's browser (D-259, KAN-111): a pool emulator with internet access, Playwright's run-server. One version
everywhere, picked from the command or the `emulators` list, LAB_BROWSER_WS for the run, and a screenshot the command
saves comes back as the run's PNG."""

from __future__ import annotations

import base64
import json
import re
import tomllib
from pathlib import Path
from typing import Any

import pytest

from app.execution.lab import LabManager
from app.execution.lab_pool import POOL, pool_env, pool_for
from app.lab_packages import Packages, load_npm_modules, mirror_env, npm_modules_in

LAB = Path(__file__).resolve().parents[1] / "lab"
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 16


def test_the_server_image_and_both_clients_are_one_version() -> None:
    """run-server refuses a client whose major.minor differs; the build pins every one to the same release."""
    image = re.search(r"^FROM mcr\.microsoft\.com/playwright:v(\d+\.\d+\.\d+)-noble@sha256:[0-9a-f]{64}$", (LAB / "browser" / "Dockerfile").read_text(), re.M)
    assert image, "the browser image is Microsoft's Playwright image, pinned by digest"
    version = image.group(1)
    for pkg in (LAB / "browser", LAB / "npm" / "playwright-core"):
        assert json.loads((pkg / "package.json").read_text())["dependencies"] == {"playwright-core": version}, pkg
        lock = json.loads((pkg / "package-lock.json").read_text())["packages"]["node_modules/playwright-core"]
        assert lock["version"] == version and lock["integrity"].startswith("sha512-"), pkg
    assert (LAB / "sets" / "browser.in").read_text().split() == [f"playwright=={version}"]
    assert f"\nplaywright=={version} \\\n" in (LAB / "sets" / "browser.txt").read_text()


def test_the_python_set_and_the_npm_tool_are_listed() -> None:
    sets = tomllib.loads((LAB / "python-sets.toml").read_text())["sets"]
    assert sets["browser"]["modules"] == ["playwright"]
    assert load_npm_modules(LAB / "npm") == {"playwright-core": "playwright-core"}
    assert mirror_env("http://cache:8080", Path("/tmp"))["PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD"] == "1"


@pytest.mark.parametrize(
    ("command", "want"),
    [
        ("python3 -c 'from playwright.sync_api import sync_playwright'", ["browser"]),
        ("node -e \"const { chromium } = require('playwright-core')\"", ["browser"]),
        ("python3 shot.py  # uses $LAB_BROWSER_WS", ["browser"]),
        ("curl -s https://example.com", []),
    ],
)
def test_a_playwright_command_gets_the_browser(command: str, want: list[str]) -> None:
    assert pool_for(command, tuple(POOL)) == want


def test_the_emulators_list_asks_for_a_pool_emulator() -> None:
    assert pool_for("python3 shot.py", tuple(POOL), ("browser",)) == ["browser"]
    assert pool_for("python3 shot.py", ("redpanda",), ("browser",)) == []  # not switched on: no browser


def test_the_run_gets_the_browsers_address_and_nothing_else() -> None:
    env = pool_env(["browser"], "r1", "jithendar")
    assert env == {"LAB_POOL": "browser", "LAB_RUN_ID": "r1", "LAB_BROWSER_WS": "ws://lab-pool-browser.jithendar.svc.cluster.local:3000/"}


def test_npm_modules_a_command_loads() -> None:
    cmd = """node -e "require('playwright-core'); import('@scope/pkg/sub')" && node t.mjs  # import { a } from "x/y\""""
    assert npm_modules_in(cmd) == ["playwright-core", "@scope/pkg", "x"]


def test_require_playwright_core_installs_the_npm_tool_on_node_path(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    p = Packages("http://cache:8080", "amd64", tmp_path / "scratch", sets_dir=tmp_path / "no-sets", npm_dir=LAB / "npm", npm="npm")
    ran: list[str] = []
    monkeypatch.setattr(p, "_npm_ci", lambda tool: ran.append(tool) or p.npm_paths.append(f"/x/{tool}/node_modules") or True)
    assert p.need_npm_modules(npm_modules_in("node -e \"require('playwright-core')\"")) is True
    assert p.need_commands(["playwright-core"]) is False  # once per run
    assert ran == ["playwright-core"] and p.npm_paths == ["/x/playwright-core/node_modules"]


# --- The run's screenshot ---------------------------------------------------------------------------------------


def _main(monkeypatch: pytest.MonkeyPatch, tmp_path, writes: bytes | None, capture: str = "png") -> dict[str, Any]:
    from app import lab_runner

    sent: list[dict[str, Any]] = []

    def run(command: str, *a: Any, **k: Any) -> tuple[int, str, str, dict[str, Any]]:
        if writes is not None:
            Path(lab_runner.os.environ["LAB_SCREENSHOT"]).write_bytes(writes)
        return 0, "saved", "", {}

    monkeypatch.setattr(lab_runner, "SCRATCH_ROOT", str(tmp_path))
    monkeypatch.setattr(lab_runner, "run_sandbox", run)
    monkeypatch.setattr(lab_runner, "_render_png", lambda *a: b"terminal")
    monkeypatch.setattr(lab_runner, "_post_callback", lambda url, token, payload: sent.append(payload))
    for k, v in {"LAB_MODE": "sandbox", "LAB_COMMAND": "python3 shot.py", "LAB_CAPTURE": capture, "LAB_CALLBACK_URL": "http://cb", "LAB_CALLBACK_TOKEN": "t"}.items():
        monkeypatch.setenv(k, v)
    assert lab_runner.main() == 0
    return sent[0]


def test_a_saved_screenshot_is_the_runs_png(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    got = _main(monkeypatch, tmp_path, PNG)
    assert (got["media_mime"], base64.b64decode(got["media_b64"])) == ("image/png", PNG)


def test_without_a_screenshot_the_png_is_the_terminal(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    assert base64.b64decode(_main(monkeypatch, tmp_path, None)["media_b64"]) == b"terminal"
    assert base64.b64decode(_main(monkeypatch, tmp_path, b"not a png")["media_b64"]) == b"terminal"


def test_no_capture_returns_no_screenshot(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    assert _main(monkeypatch, tmp_path, PNG, capture="none")["media_b64"] is None


# --- The manager: `emulators: ["browser"]` wakes the pool, it is not a sidecar ------------------------------------


async def test_the_emulators_list_wakes_the_browser_and_sets_its_address(tmp_path) -> None:
    from tests.test_lab_pool_fallbacks import _Kube, _template

    ref: list[LabManager] = []
    kube = _Kube(ref, {"lab-pool-browser"})
    mgr = LabManager(
        kube, namespace="jithendar", sandbox_template_path=_template(tmp_path), k3s_ro_template_path="",  # type: ignore[arg-type]
        callback_base_url="http://cb", timeout_s=5, pool_emulators=("browser",), pool_wake_s=1, wake_poll_s=0,
    )
    ref.append(mgr)
    res = await mgr.run(mode="sandbox", command="python3 shot.py", emulators=["browser"])
    assert res["exit_code"] == 0 and "emulators_off" not in res
    assert kube.demand_at_job["lab-pool-browser"] == 1 and mgr.demand()["lab-pool-browser"] == 0
    env = {e["name"]: e.get("value") for e in kube.jobs[0]["spec"]["template"]["spec"]["containers"][0]["env"]}
    assert env["LAB_BROWSER_WS"] == "ws://lab-pool-browser.jithendar.svc.cluster.local:3000/"
    assert not [c for c in kube.jobs[0]["spec"]["template"]["spec"].get("initContainers", []) if "browser" in c["name"]]


async def test_a_pool_emulator_that_is_off_is_reported(tmp_path) -> None:
    from tests.test_lab_pool_fallbacks import _Kube, _template

    ref: list[LabManager] = []
    kube = _Kube(ref, set())
    mgr = LabManager(
        kube, namespace="jithendar", sandbox_template_path=_template(tmp_path), k3s_ro_template_path="",  # type: ignore[arg-type]
        callback_base_url="http://cb", timeout_s=5, pool_emulators=("redpanda",), pool_wake_s=1, wake_poll_s=0,
    )
    ref.append(mgr)
    res = await mgr.run(mode="sandbox", command="python3 shot.py", emulators=["browser"])
    assert res["emulators_off"] == ["browser"]


# --- The browser cap (D-268, owner 2026-12-14: SEO_LAB_BROWSER_MAX_PARALLEL) --------------------------------------


def _capped(tmp_path, cap: int) -> tuple[LabManager, Any]:
    from tests.test_lab_pool_fallbacks import _Kube, _template

    ref: list[LabManager] = []
    kube = _Kube(ref, {"lab-pool-browser", "lab-pool-redpanda"})
    mgr = LabManager(
        kube, namespace="jithendar", sandbox_template_path=_template(tmp_path), k3s_ro_template_path="",  # type: ignore[arg-type]
        callback_base_url="http://cb", timeout_s=1, start_timeout_s=1, pool_emulators=("browser", "redpanda"), pool_wake_s=1, wake_poll_s=0,
        browser_max_parallel=cap,
    )
    ref.append(mgr)
    return mgr, kube


def test_the_cap_is_a_setting_unset_means_no_cap() -> None:
    from app.config import load_settings

    assert load_settings({}).lab_browser_max_parallel == 0
    assert load_settings({"SEO_LAB_BROWSER_MAX_PARALLEL": "2"}).lab_browser_max_parallel == 2
    assert load_settings({"SEO_LAB_BROWSER_MAX_PARALLEL": "-1"}).lab_browser_max_parallel == 0


async def test_a_browser_run_over_the_cap_waits_for_a_slot(tmp_path) -> None:
    import asyncio

    mgr, kube = _capped(tmp_path, 1)
    await mgr._browser_slots.acquire()  # type: ignore[union-attr]  # another run holds the only slot
    run = asyncio.create_task(mgr.run(mode="sandbox", command="python3 shot.py", emulators=["browser"]))
    await asyncio.sleep(0.1)
    assert not run.done() and kube.jobs == []  # waiting, no Job yet
    mgr._browser_slots.release()  # type: ignore[union-attr]
    res = await run
    assert res["exit_code"] == 0 and len(kube.jobs) == 1
    assert mgr._browser_slots._value == 1  # type: ignore[union-attr]  # given back after the run


async def test_a_browser_slot_still_busy_after_the_start_timeout_is_a_run_that_did_not_start(tmp_path) -> None:
    mgr, kube = _capped(tmp_path, 1)
    await mgr._browser_slots.acquire()  # type: ignore[union-attr]
    res = await mgr.run(mode="sandbox", command="python3 -c 'from playwright.sync_api import sync_playwright'")
    assert res["not_started"] is True and "SEO_LAB_BROWSER_MAX_PARALLEL" in res["stderr"] and kube.jobs == []
    # Runs without the browser never wait for it, pool or not.
    assert (await mgr.run(mode="sandbox", command="echo hi"))["exit_code"] == 0
    assert (await mgr.run(mode="sandbox", command="rpk topic list"))["exit_code"] == 0


async def test_two_browser_runs_fit_under_a_cap_of_two(tmp_path) -> None:
    import asyncio

    mgr, kube = _capped(tmp_path, 2)
    got = await asyncio.gather(*(mgr.run(mode="sandbox", command="python3 shot.py", emulators=["browser"]) for _ in range(2)))
    assert [r["exit_code"] for r in got] == [0, 0] and len(kube.jobs) == 2


def test_the_runner_hints_the_default_viewport(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    from app import lab_runner

    assert lab_runner.MAX_MEDIA_BYTES == 4 * 1024 * 1024
    _main(monkeypatch, tmp_path, PNG)
    assert lab_runner.os.environ["LAB_SCREENSHOT_VIEWPORT"] == "1280x720"


def test_a_screenshot_over_4_mib_is_not_the_runs_png(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    from app import lab_runner

    big = PNG + b"\x00" * lab_runner.MAX_MEDIA_BYTES
    assert base64.b64decode(_main(monkeypatch, tmp_path, big)["media_b64"]) == b"terminal"


# --- The writer and the fact-check flags ---------------------------------------------------------------------------


def test_the_writer_is_told_about_the_browser_when_it_is_on(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.flows.lab_verify import _pool_note

    monkeypatch.setenv("SEO_LAB_POOL_EMULATORS", "redpanda")
    assert "LAB_BROWSER_WS" not in _pool_note()
    monkeypatch.setenv("SEO_LAB_POOL_EMULATORS", "redpanda,browser")
    note = _pool_note()
    assert "LAB_BROWSER_WS" in note and "screenshots" in note and "LAB_SCREENSHOT" in note


async def test_a_browser_run_is_not_flagged_as_verified_on_an_emulator(web, monkeypatch: pytest.MonkeyPatch) -> None:
    from tests.test_drafting_and_lab import _lab_flow

    async def lab(blk: Any) -> dict[str, Any]:
        return {"exit_code": 0, "stdout": "", "stderr": "", "emulators": ["browser"]}

    monkeypatch.setenv("SEO_LAB_POOL_EMULATORS", "browser")
    flow = _lab_flow(web, '```bash verify="sandbox"\npython3 shot.py  # lab:emulators=browser\n```', lab_run=lab)
    await flow.verify()
    assert not [f for f in flow.state.document.get("fact_check_flags") or [] if "emulator" in f["reason"]]
