"""KAN-126: a shared shell session across a draft's lab blocks, values captured from a block's output, and background
blocks with readiness waits (app/execution/lab_session.py), in the runner and in the flow."""

from __future__ import annotations

import io
import json
import socket
import time
from pathlib import Path
from typing import Any

import pytest

from app import lab_runner
from app.execution.lab import session_results
from app.execution.lab_session import (
    Session,
    exports_from,
    is_session,
    join_blocks,
    parse_tags,
    parse_wait,
    session_of,
    split_blocks,
    strip_session_tags,
)
from app.flows.lab_verify import lab_tag_note, split_session
from tests.conftest import FakeWebApp
from tests.test_drafting_and_lab import _lab_flow


def _run(tmp_path: Path, blocks: list[tuple[int, str]], timeout_s: float = 20, log: Any = None) -> tuple[int, str, str, list[dict[str, Any]]]:
    work, state = tmp_path / "work", tmp_path / "state"
    work.mkdir()
    state.mkdir()
    env = {"PATH": "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin", "HOME": str(tmp_path)}
    return Session(timeout_s, work, state, env, log=log).run(blocks)


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def test_tags_are_read_from_comments() -> None:
    t = parse_tags("python3 -m http.server 8000  # lab:background lab:wait=8000\n# lab:session=demo\n# lab:export=TOKEN=token: (\\S+)\n# lab:emulators=moto")
    assert (t.session, t.background, t.wait, t.exports) == ("demo", True, "8000", ["TOKEN=token: (\\S+)"])
    assert session_of("echo hi") == "" and not is_session("echo hi  # lab:emulators=moto")
    assert is_session("# lab:session=a\necho") and is_session("sleep 1  # lab:background")
    assert parse_wait("8000") == ("tcp", ("127.0.0.1", 8000)) and parse_wait("tcp://db:5432") == ("tcp", ("db", 5432))
    assert parse_wait("http://127.0.0.1:8000/health") == ("http", "http://127.0.0.1:8000/health")
    assert parse_wait("soon")[0] == ""


def test_blocks_join_and_split_again() -> None:
    joined = join_blocks([(2, "export A=1"), (4, "echo $A\n")])
    assert joined == "# lab:block=2\nexport A=1\n# lab:block=4\necho $A"
    assert split_blocks(joined) == [(2, "export A=1"), (4, "echo $A")]
    assert split_blocks("echo plain") == [(1, "echo plain")]


def test_session_tags_are_removed_from_the_article() -> None:
    body = (
        "```bash\n# lab:session=demo\nexport A=1\npython3 -m http.server 8000  # lab:background lab:wait=8000\n"
        "./login  # lab:export=TOKEN=token: (\\S+)\naws s3 ls  # lab:emulators=moto\n```"
    )
    assert strip_session_tags(body) == "```bash\nexport A=1\npython3 -m http.server 8000\n./login\naws s3 ls  # lab:emulators=moto\n```"


def test_exports_take_a_named_group_or_group_one() -> None:
    out = "created user 42\ntoken: abc123\n"
    assert exports_from(["TOKEN=token: (\\S+)", "(?P<USER_ID>\\d+)$"], out) == ({"TOKEN": "abc123", "USER_ID": "42"}, "")
    assert exports_from(["WHOLE=user \\d+"], out) == ({"WHOLE": "user 42"}, "")
    assert "did not match" in exports_from(["X=nope (\\d+)"], out)[1]
    assert "named group" in exports_from(["token: \\S+"], out)[1]


def test_exported_variables_and_the_folder_carry_over_but_plain_variables_do_not(tmp_path: Path) -> None:
    rc, out, _, blocks = _run(tmp_path, [
        (1, "export GREETING=hello\nLOCAL=gone\nmkdir -p app/sub && cd app"),
        (2, 'echo "$GREETING [${LOCAL:-unset}] $(basename "$PWD")"\ncd sub'),
        (3, "basename \"$PWD\""),
    ])
    assert rc == 0, blocks
    assert [b["stdout"].strip() for b in blocks] == ["", "hello [unset] app", "sub"]
    assert out.splitlines() == ["hello [unset] app", "sub"]


def test_an_exported_path_survives_the_login_shell(tmp_path: Path) -> None:
    (tmp_path / "bin").mkdir()
    tool = tmp_path / "bin" / "mytool"
    tool.write_text("#!/bin/sh\necho mine\n")
    tool.chmod(0o755)
    rc, _, _, blocks = _run(tmp_path, [(1, f'export PATH="{tmp_path / "bin"}:$PATH"'), (2, "mytool")])
    assert rc == 0 and blocks[1]["stdout"].strip() == "mine"


def test_a_captured_value_reaches_the_later_blocks(tmp_path: Path) -> None:
    rc, _, _, blocks = _run(tmp_path, [(1, "echo 'token: s3cr3t-42'\n# lab:export=TOKEN=token: (\\S+)"), (2, 'echo "got $TOKEN"')])
    assert rc == 0 and blocks[0]["exported"] == ["TOKEN"] and blocks[1]["stdout"].strip() == "got s3cr3t-42"


def test_a_capture_that_does_not_match_fails_the_block_and_stops_the_session(tmp_path: Path) -> None:
    rc, _, err, blocks = _run(tmp_path, [(1, "echo nothing\n# lab:export=TOKEN=token: (\\S+)"), (2, "echo never")])
    assert rc == 1 and "did not match" in err
    assert blocks[1]["skipped"].startswith("block 1 before it in the same session failed") and blocks[1]["exit_code"] is None


def test_a_background_block_serves_the_next_block_and_is_stopped_at_the_end(tmp_path: Path) -> None:
    port = _free_port()
    rc, _, _, blocks = _run(tmp_path, [
        (1, "echo hi > index.html"),
        (2, f"python3 -m http.server {port} --bind 127.0.0.1  # lab:background lab:wait=http://127.0.0.1:{port}/"),
        (3, f"python3 -c \"import urllib.request as u; print(u.urlopen('http://127.0.0.1:{port}/index.html').read().decode())\""),
    ])
    assert rc == 0, blocks
    assert blocks[1]["background"] and blocks[1]["ready"] == f"http://127.0.0.1:{port}/" and blocks[1]["stopped"]
    assert blocks[2]["stdout"].strip() == "hi"
    assert "GET /index.html" in blocks[1]["stderr"]  # the server's own log is kept for the result
    with pytest.raises(OSError):  # reaped: nothing listens any more
        socket.create_connection(("127.0.0.1", port), timeout=1).close()


def test_the_readiness_wait_ends_with_the_command_time(tmp_path: Path) -> None:
    port = _free_port()
    t0 = time.monotonic()
    rc, _, err, blocks = _run(tmp_path, [(1, f"sleep 30  # lab:background lab:wait={port}"), (2, "echo never")], timeout_s=2)
    assert time.monotonic() - t0 < 10
    assert rc == 124 and "did not answer within" in err and blocks[1].get("skipped")


def test_a_background_block_that_exits_early_fails_its_wait(tmp_path: Path) -> None:
    rc, _, err, _ = _run(tmp_path, [(1, f"echo boom >&2; exit 3  # lab:background lab:wait={_free_port()}")])
    assert rc == 1 and "exited with code 3" in err


def test_a_block_over_the_command_time_is_stopped(tmp_path: Path) -> None:
    rc, _, err, blocks = _run(tmp_path, [(1, "sleep 30")], timeout_s=1)
    assert rc == 124 and blocks[0]["timed_out"] and "did not finish within" in err


def test_each_step_is_logged_in_words_and_recorded_as_a_span(tmp_path: Path) -> None:
    out = io.StringIO()
    log = lab_runner.RunLog({"LAB_RUN_ID": "r1"}, out=out)
    port = _free_port()
    _run(tmp_path, [(1, f"python3 -m http.server {port} --bind 127.0.0.1  # lab:background lab:wait={port}"), (2, "echo 'v=7'  # lab:export=V=v=(\\d)")], log=log)
    lines = [json.loads(x) for x in out.getvalue().splitlines()]
    events = [x["event"] for x in lines]
    for e in ("lab_session_started", "lab_background_started", "lab_ready_wait", "lab_block_finished", "lab_session_export", "lab_background_stopped", "lab_session_finished"):
        assert e in events, events
    assert all(x["lab_run_id"] == "r1" and x["msg"] for x in lines)
    assert not any("7" == str(x.get("names")) for x in lines)  # names only, never the value
    assert {s["name"] for s in log.steps} >= {"lab.background", "lab.ready_wait", "lab.block", "lab.background_stop"}


def test_the_runner_returns_one_result_per_block(tmp_path: Path) -> None:
    command = join_blocks([(3, "# lab:session=s\nexport N=5"), (5, "# lab:session=s\necho n=$N")])
    rc, out, _, report = lab_runner.run_sandbox(command, 20, "", scratch_root=str(tmp_path))
    assert rc == 0 and out.strip() == "n=5"
    assert [(b["block"], b["exit_code"]) for b in report["blocks"]] == [(3, 0), (5, 0)]
    first, rest = lab_runner.session_transcript(lab_runner.session_blocks(report["blocks"]), command)
    assert first == "export N=5" and rest == "$ echo n=$N\nn=5"


def test_a_plain_command_still_runs_as_before(tmp_path: Path) -> None:
    rc, out, _, report = lab_runner.run_sandbox("echo plain", 20, "", scratch_root=str(tmp_path))
    assert (rc, out.strip(), report) == (0, "plain", {})


def test_the_manager_checks_the_pods_block_results_again() -> None:
    got = session_results([{"block": 1, "exit_code": 0, "stdout": "Bearer abcdefghijklmnopqrstuvwxyz", "evil": "x", "exported": ["A"]}, {"block": "2"}, "junk"])
    assert got == [{"block": 1, "exit_code": 0, "stdout": "Bearer [redacted]", "stderr": "", "exported": ["A"]}]


def test_a_session_result_is_split_per_block() -> None:
    from types import SimpleNamespace

    group = [SimpleNamespace(index=1, capture="none"), SimpleNamespace(index=2, capture="png"), SimpleNamespace(index=3, capture="none")]
    res = {
        "exit_code": 1, "stdout": "all", "stderr": "", "installed": ["jq 1.7"], "media_b64": "AAA", "media_mime": "image/png",
        "blocks": [{"block": 1, "exit_code": 0, "stdout": "a", "stderr": ""}, {"block": 2, "exit_code": 1, "stdout": "", "stderr": "bad"}, {"block": 3, "exit_code": None, "skipped": "block 2 failed"}],
    }
    out = split_session(res, group)
    assert out[1] == ({"exit_code": 0, "stdout": "a", "stderr": "", "installed": ["jq 1.7"]}, True)
    assert out[2][0]["media_b64"] == "AAA" and out[2][0]["exit_code"] == 1 and not out[2][1]
    assert out[3][0]["skipped"] == "block 2 failed"
    # An older lab image ran the joined command as one script: every block gets the whole result.
    old = split_session({"exit_code": 0, "stdout": "x", "stderr": ""}, group)
    assert all(r["exit_code"] == 0 for r, _ in old.values()) and "media_b64" not in old[1][0]


async def test_a_session_runs_once_and_each_block_gets_its_own_verdict(web: FakeWebApp, tmp_path: Path) -> None:
    body = (
        '```bash verify="sandbox"\n# lab:session=demo\nexport NAME=lab\n```\n\n'
        '```bash verify="sandbox"\necho alone\n```\n\n'
        '```bash verify="sandbox"\n# lab:session=demo\necho "hi $NAME"  # lab:export=WHO=hi (\\w+)\n```\n\n'
        '```bash verify="sandbox"\n# lab:session=demo\ntest "$WHO" = nobody\n```\n\n'
        '```bash verify="sandbox"\n# lab:session=demo\necho after\n```'
    )
    sent: list[str] = []

    async def lab(blk: Any) -> dict[str, Any]:
        sent.append(blk.command)
        rc, out, err, report = lab_runner.run_sandbox(blk.command, 20, "", scratch_root=str(tmp_path))
        return {"exit_code": rc, "stdout": out, "stderr": err, **({"blocks": session_results(lab_runner.session_blocks(report["blocks"]))} if report.get("blocks") else {})}

    flow = _lab_flow(web, body, lab_run=lab)
    await flow.verify()
    assert len(sent) == 2 and sent[0].startswith("# lab:block=1\n") and "# lab:block=3\n" in sent[0] and "# lab:block=5\n" in sent[0]
    flags = [(f["claim"], f["reason"], f["severity"]) for f in flow.state.document["fact_check_flags"]]
    assert [c for c, _, sev in flags if sev == "error"] == ['# lab:session=demo\ntest "$WHO" = nobody']
    skipped = [r for c, r, _ in flags if c == "# lab:session=demo\necho after"]
    assert skipped and skipped[0].startswith("Not verified: it did not run because block 4 before it")
    assert "lab:" not in flow.state.document["body_mdx"]


def test_the_writer_hears_about_sessions_and_background_blocks() -> None:
    note = lab_tag_note()
    assert "# lab:session=NAME" in note and "# lab:export=VAR=REGEX" in note and "# lab:background" in note and "# lab:wait=8000" in note


async def test_session_blocks_get_their_own_transcript_entries(web: FakeWebApp, tmp_path: Path) -> None:
    body = '```bash verify="sandbox"\n# lab:session=s\nexit 2\n```\n\n```bash verify="sandbox"\n# lab:session=s\necho later\n```'

    async def lab(blk: Any) -> dict[str, Any]:
        rc, out, err, report = lab_runner.run_sandbox(blk.command, 20, "", scratch_root=str(tmp_path))
        return {"exit_code": rc, "stdout": out, "stderr": err, "blocks": session_results(lab_runner.session_blocks(report["blocks"]))}

    flow = _lab_flow(web, body, lab_run=lab)
    await flow.verify()
    entries = {e["block"]: e for e in flow.state.document["lab_transcript"]}
    assert entries[1]["outcome"] == "failed" and entries[1]["exit_code"] == 2
    assert entries[2]["outcome"] == "not_run" and "did not run because block 1" in entries[2]["notes"][0]
