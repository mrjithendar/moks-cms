"""D-279 (KAN-119): drafts use the lab. The docker shim answers probes and forwards builds, the writer is told what the
lab can build and how to reach each emulator (from the lists), builds are tried instead of "can't verify", and a draft
whose shell blocks never ran in the lab gets a warning."""

from __future__ import annotations

from typing import Any

import pytest

from app.execution.lab_build import docker_to_buildctl, is_probe, main, probe_answer
from app.execution.lab_emulators import emulators
from app.execution.lab_emulators import select as select_emulators
from app.execution.lab_limits import DAEMON, needs_outside
from app.execution.lab_pool import POOL, pool_for
from app.flows.lab_verify import UNVERIFIED_CLAIM, lab_tag_note
from tests.conftest import FakeWebApp
from tests.test_drafting_and_lab import _lab_flow

BUILD_ON = {"SEO_LAB_BUILD_MEMORY_LIMIT": "1Gi", "SEO_LAB_BUILD_STATE_SIZE": "2Gi"}


# --- The docker shim -----------------------------------------------------------------------------------------------


@pytest.mark.parametrize("argv", [["version"], ["--version"], ["-v"], ["buildx", "version"], ["buildx", "--version"]])
def test_probes_are_answered_by_the_shim(argv: list[str], capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("BUILDKIT_HOST", raising=False)
    assert is_probe(argv)
    assert main(argv) == 0
    out = capsys.readouterr().out
    assert "shim" in out and "lab-shim" in out


def test_the_probe_says_whether_buildkit_is_attached() -> None:
    assert "not attached" in probe_answer(["buildx", "version"], "")
    attached = probe_answer(["buildx", "version"], "tcp://127.0.0.1:1234", "buildctl github.com/moby/buildkit v0.35.2")
    assert "attached at tcp://127.0.0.1:1234" in attached and "v0.35.2" in attached
    assert "Server: none (no Docker daemon)" in probe_answer(["version"], "")


@pytest.mark.parametrize("argv", [["run", "--rm", "alpine"], ["compose", "up"], ["buildx", "create", "--use"], ["ps"], ["pull", "alpine"]])
def test_other_subcommands_exit_non_zero_and_say_why(argv: list[str], capsys: pytest.CaptureFixture[str]) -> None:
    assert not is_probe(argv)
    assert main(argv) == 125
    assert "not available in the lab" in capsys.readouterr().err


def test_a_build_without_the_sidecar_says_so(capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("BUILDKIT_HOST", raising=False)
    assert main(["buildx", "build", "."]) == 125
    assert "BuildKit sidecar" in capsys.readouterr().err


def test_a_multi_platform_buildx_build_is_forwarded_to_buildctl(monkeypatch: pytest.MonkeyPatch) -> None:
    argv = ["buildx", "build", "--platform", "linux/amd64,linux/arm64", "-t", "t", "--load", "."]
    out = docker_to_buildctl(argv)
    assert isinstance(out, list) and out[:2] == ["buildctl", "build"] and ["--opt", "platform=linux/amd64,linux/arm64"] == out[-2:]
    calls: list[list[str]] = []
    monkeypatch.setenv("BUILDKIT_HOST", "tcp://127.0.0.1:1234")
    monkeypatch.setattr("os.execvp", lambda exe, args: calls.append(list(args)))
    assert main(argv) == 0
    assert calls == [out]


# --- What the lab tries --------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("command", "can_build", "need"),
    [
        ("docker buildx version", False, None),
        ("docker buildx build --platform linux/amd64,linux/arm64 -t t .", True, None),
        ("docker buildx build --platform linux/amd64,linux/arm64 -t t .", False, DAEMON),
        ("docker build -t x . && docker image build .", True, None),
        ("podman build .", True, None),
        ("docker build -t x . && docker run --rm x", True, DAEMON),
        ("docker buildx create --use", True, DAEMON),
    ],
)
def test_builds_are_tried_when_the_sidecar_is_on(command: str, can_build: bool, need: str | None) -> None:
    assert needs_outside(command, "sandbox", can_build=can_build) == need


# --- The writer's note ---------------------------------------------------------------------------------------------


def test_the_build_note_follows_the_live_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    for k in (*BUILD_ON, "SEO_LAB_FAILOVER", "SEO_LAB_TOOL_CACHE_URL"):
        monkeypatch.delenv(k, raising=False)
    assert "do not tag docker build" in lab_tag_note()
    for k, v in BUILD_ON.items():
        monkeypatch.setenv(k, v)
    monkeypatch.setenv("SEO_LAB_FAILOVER", "node,digest,qemu")
    monkeypatch.setenv("SEO_LAB_TOOL_CACHE_URL", "http://lab-tool-cache:8080")
    note = lab_tag_note()
    assert "do not tag docker build" not in note and "do not tag docker run/build" not in note
    assert "`docker buildx build --platform …`" in note and "`buildctl build`" in note
    assert "tool cache registry mirror" in note and "qemu" in note
    assert "`docker run`" in note and "not available in the lab" in note and "`docker version`" in note
    monkeypatch.setenv("SEO_LAB_FAILOVER", "node")
    assert "own CPU type only" in lab_tag_note()


def test_the_note_gives_each_emulator_its_env_and_a_connect_example(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SEO_LAB_EMULATORS", "all")
    monkeypatch.setenv("SEO_LAB_POOL_EMULATORS", ",".join(POOL))
    note = lab_tag_note()
    assert "KEYCLOAK_URL=http://lab-pool-keycloak:8080" in note and "KEYCLOAK_REALM=lab-<run>" in note and "KEYCLOAK_ADMIN_PASSWORD=admin" in note
    assert "PGHOST=127.0.0.1" in note and "lab:emulators=name" in note and "never start one with docker" in note
    assert "AZURE_STORAGE_CONNECTION_STRING" in note and "AccountKey" not in note  # a long value is named only
    for e in [*emulators().values(), *POOL.values()]:
        assert e.example and f"`{e.example}`" in note, e.name


@pytest.mark.parametrize("name", list(emulators()))
def test_each_sidecar_example_selects_its_emulator(name: str) -> None:
    started, off = select_emulators(emulators()[name].example, [], list(emulators()))
    assert name in [e.name for e in started] and not off


@pytest.mark.parametrize("name", list(POOL))
def test_each_pool_example_selects_its_emulator(name: str) -> None:
    assert name in pool_for(POOL[name].example, tuple(POOL))


def test_a_pool_tag_in_the_command_starts_no_sidecar() -> None:
    started, off = select_emulators("curl -s $KEYCLOAK_URL  # lab:emulators=keycloak,valkey", [], list(emulators()))
    assert [e.name for e in started] == ["valkey"] and off == []


# --- Nothing verified: a warning -----------------------------------------------------------------------------------


async def test_a_draft_with_unmarked_shell_blocks_gets_the_warning(web: FakeWebApp) -> None:
    flow = _lab_flow(web, "## Build\n\n```bash\ndocker buildx build --platform linux/amd64,linux/arm64 .\n```\n", lab_run=None)
    await flow.verify()
    flags = flow.state.document["fact_check_flags"]
    assert flags[0]["claim"] == UNVERIFIED_CLAIM and flags[0]["severity"] == "warning" and "1 shell block" in flags[0]["reason"]


async def test_marked_commands_that_never_pass_get_the_warning_too(web: FakeWebApp) -> None:
    async def lab(blk: Any) -> dict[str, Any]:
        return {"exit_code": 0, "stdout": "", "stderr": ""}

    body = '```bash verify="sandbox"\ndocker run --rm alpine true\n```\n'
    flow = _lab_flow(web, body, lab_run=lab)
    await flow.verify()
    flags = flow.state.document["fact_check_flags"]
    assert flags[0]["claim"] == UNVERIFIED_CLAIM and all(f["severity"] == "warning" for f in flags)


async def test_one_verified_command_means_no_warning(web: FakeWebApp) -> None:
    async def lab(blk: Any) -> dict[str, Any]:
        return {"exit_code": 0, "stdout": "ok", "stderr": ""}

    body = '```bash verify="sandbox"\njq --version\n```\n\n```bash\necho not marked\n```\n'
    flow = _lab_flow(web, body, lab_run=lab)
    await flow.verify()
    assert all(f["claim"] != UNVERIFIED_CLAIM for f in flow.state.document.get("fact_check_flags") or [])


async def test_a_draft_without_shell_blocks_gets_no_warning(web: FakeWebApp) -> None:
    flow = _lab_flow(web, "## Prose only\n\nNo commands here.\n")
    await flow.verify()
    assert all(f["claim"] != UNVERIFIED_CLAIM for f in flow.state.document.get("fact_check_flags") or [])
