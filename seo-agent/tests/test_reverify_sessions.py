"""D-299 (KAN-138): the weekly re-verification runs a post's `# lab:session=NAME` blocks together, as the draft lab ran
them, with their KAN-125 markers; older recordings still run one at a time, and the run log says so.

REAL: the draft lab (_verify_in_lab), the lab runner (lab_runner.run_sandbox, a local bash), the re-verification flow.
FAKE: the web app (FakeWebApp): what /editorial/reverify/next hands out is built from the draft's recordings here.
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

import pytest

from app import lab_runner
from app.execution.lab import extract_verifiable_blocks, session_results
from app.flows.lab_verify import body_from_recordings
from app.flows.reverify import from_transcript, has_recipe
from tests.conftest import FakeWebApp
from tests.test_drafting_and_lab import _lab_flow
from tests.test_reverify_flow import POST, _flow


def _local_lab(tmp_path: Path, sent: list[str]) -> Any:
    async def lab(blk: Any) -> dict[str, Any]:
        sent.append(blk.command)
        rc, out, err, report = lab_runner.run_sandbox(blk.command, 20, "", scratch_root=str(tmp_path))
        return {"exit_code": rc, "stdout": out, "stderr": err, **({"blocks": session_results(lab_runner.session_blocks(report["blocks"]))} if report.get("blocks") else {})}

    return lab


async def _drafted(web: FakeWebApp, body: str, tmp_path: Path) -> list[dict[str, Any]]:
    """The draft lab's `verify` recordings of `body`, as the web app hands them out (the commands of a passing block)."""
    flow = _lab_flow(web, body, lab_run=_local_lab(tmp_path, []))
    await flow.verify()
    ev = [e for e in flow.state.document.get("lab_evidence") or [] if e["via"] == "verify"]
    return [{"evidenceId": e["id"], "mode": e["mode"], "command": e["command"], "lab": e["lab"]} for e in ev]


SESSION = (
    '```bash verify="sandbox"\n# lab:session=demo\nmkdir -p app && cd app\nexport NAME=lab\n```\n\n'
    '```bash verify="sandbox"\necho alone\n```\n\n'
    '```bash verify="sandbox"\n# lab:session=demo\ntest -d ../app && echo "hi $NAME from ${PWD##*/}"\n```'
)


async def test_the_draft_lab_records_each_block_s_place_session_and_outcome(web: FakeWebApp, tmp_path: Path) -> None:
    cmds = await _drafted(web, SESSION, tmp_path)
    assert [(c["lab"]["block"], c["lab"]["session"], c["lab"]["outcome"]) for c in cmds] == [(1, "demo", "passed"), (2, None, "passed"), (3, "demo", "passed")]
    assert all(has_recipe(c) for c in cmds) and cmds[0]["lab"]["attrs"] == 'verify="sandbox"'


async def test_a_session_s_blocks_run_together_again_and_each_is_reported(web: FakeWebApp, tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    cmds = await _drafted(web, SESSION, tmp_path)
    sent: list[str] = []
    web.reverify_answers = [{"post": POST, "commands": cmds, "reason": "it was never re-verified"}]
    flow = _flow(web, _local_lab(tmp_path, sent))
    with caplog.at_level(logging.INFO, logger="seo_agent.flows.reverify"):
        await flow.reverify()
    # One lab run for the session (blocks 1 and 3 joined), one for the block on its own.
    assert len(sent) == 2 and "# lab:block=1\n" in sent[0] and "# lab:block=3\n" in sent[0]
    [report] = web.reverify_reports
    got = [(r["block"], r["session"], r["outcome"]) for r in report["results"]]
    assert got == [(1, "demo", "passed"), (2, None, "passed"), (3, "demo", "passed")]
    assert report["note"] is None and flow.state.outcome == "checked"
    assert "run again as the draft lab ran them (a session's blocks together)" in caplog.text
    assert "Command 3 of 3 (block 3, session demo) `test -d ../app && echo \"hi $NAME from ${PWD##*/}\"` still works" in caplog.text


async def test_the_same_recordings_run_alone_are_what_broke_before(web: FakeWebApp, tmp_path: Path) -> None:
    """The gap D-299 closes: block 3 on its own has no app folder to stand in."""
    cmds = [{k: v for k, v in c.items() if k != "lab"} for c in await _drafted(web, SESSION, tmp_path)]
    web.reverify_answers = [{"post": POST, "commands": cmds, "reason": "x"}]
    flow = _flow(web, _local_lab(tmp_path, []))
    await flow.reverify()
    [report] = web.reverify_reports
    assert [r["outcome"] for r in report["results"]] == ["passed", "passed", "broken"]


async def test_a_session_that_breaks_now_stops_at_its_first_failing_block(web: FakeWebApp, tmp_path: Path) -> None:
    cmds = await _drafted(web, SESSION, tmp_path)
    cmds[0] = {**cmds[0], "command": "# lab:session=demo\nexit 3"}  # the tool behind block 1 changed
    web.reverify_answers = [{"post": POST, "commands": cmds, "reason": "x"}]
    flow = _flow(web, _local_lab(tmp_path, []))
    await flow.reverify()
    [report] = web.reverify_reports
    by = {r["block"]: r for r in report["results"]}
    assert by[1]["outcome"] == "broken" and by[1]["exitCode"] == 3
    assert by[3]["outcome"] == "unchecked" and "did not run because block 1" in by[3]["reason"]
    assert flow.state.outcome == "broken"


MARKED = (
    '```bash lab="setup"\nexport GREETING=hello\n```\n\n'
    '```bash verify="sandbox" lab="should_fail"\nls /no/such/path\n```\n\n'
    '```bash verify="sandbox"\necho "$GREETING world"\n```\n\n'
    '```output expect="exact"\nhello world\n```'
)


async def test_markers_setup_and_expected_output_mean_what_they_meant_in_the_draft(web: FakeWebApp, tmp_path: Path) -> None:
    cmds = await _drafted(web, MARKED, tmp_path)
    assert [c["lab"]["outcome"] for c in cmds] == ["passed", "passed"]
    assert cmds[1]["lab"]["setup"] == ["export GREETING=hello"] and cmds[1]["lab"]["expect"] == {"mode": "exact", "text": "hello world\n"}
    web.reverify_answers = [{"post": POST, "commands": cmds, "reason": "x"}]
    flow = _flow(web, _local_lab(tmp_path, []))
    await flow.reverify()
    [report] = web.reverify_reports
    # should_fail: the non-zero exit passes; the hidden setup gives the second block its variable.
    assert [r["outcome"] for r in report["results"]] == ["passed", "passed"] and report["results"][0]["exitCode"] != 0


async def test_other_output_than_expected_still_works_with_the_difference_said(web: FakeWebApp, tmp_path: Path) -> None:
    cmds = await _drafted(web, MARKED, tmp_path)
    cmds[1]["lab"]["expect"] = {"mode": "exact", "text": "hello there\n"}
    web.reverify_answers = [{"post": POST, "commands": cmds, "reason": "x"}]
    flow = _flow(web, _local_lab(tmp_path, []))
    await flow.reverify()
    [report] = web.reverify_reports
    r = report["results"][1]
    assert r["outcome"] == "passed" and "expected output" in r["reason"]


def test_the_rebuilt_body_reads_as_the_draft_did() -> None:
    recs = [
        {"mode": "sandbox", "command": "# lab:session=s\nexport A=1", "lab": {"block": 2, "session": "s", "lang": "bash", "attrs": 'verify="sandbox" env="X=1"', "expect": None, "setup": ["true"], "teardown": []}},
        {"mode": "sandbox", "command": "printf '```\\n'", "lab": {"block": 5, "session": None, "lang": "sh", "attrs": 'verify="sandbox" exit="0,2"', "expect": {"mode": "ellipsis", "text": "```\n"}}},
    ]
    blocks = extract_verifiable_blocks(body_from_recordings(recs), max_commands=10)
    assert [(b.index, b.lang, b.command) for b in blocks] == [(1, "bash", "# lab:session=s\nexport A=1"), (2, "sh", "printf '```\\n'")]
    assert blocks[0].markers.env == (("X", "1"),) and blocks[1].markers.exit_codes == (0, 2)
    assert blocks[1].markers.expect is not None and blocks[1].markers.expect.text == "```\n"


async def test_older_recordings_run_one_at_a_time_and_the_log_says_so(web: FakeWebApp, caplog: pytest.LogCaptureFixture) -> None:
    async def lab(blk: Any) -> dict[str, Any]:
        return {"exit_code": 0} if "export" in blk.command else {"exit_code": 1, "stderr": "NAME: unbound variable"}

    old = [{"evidenceId": "ev_1", "mode": "sandbox", "command": "# lab:session=demo\nexport NAME=x"}, {"evidenceId": "ev_2", "mode": "sandbox", "command": "echo $NAME  # lab:session=demo"}]
    web.reverify_answers = [{"post": POST, "commands": old, "reason": "x"}]
    flow = _flow(web, lab)
    with caplog.at_level(logging.INFO, logger="seo_agent.flows.reverify"):
        await flow.reverify()
    [report] = web.reverify_reports
    assert [r["outcome"] for r in report["results"]] == ["passed", "broken"]
    assert "recorded before D-299" in caplog.text and "each runs on its own, as before" in caplog.text
    assert "recorded before D-299" in report["note"] and "(demo)" in report["note"]


@pytest.mark.parametrize(
    ("t", "outcome"),
    [
        ({"outcome": "passed", "exit_code": 0}, "passed"),
        ({"outcome": "output_mismatch", "exit_code": 0, "notes": ["Output does not match"]}, "passed"),
        ({"outcome": "failed", "exit_code": 2, "notes": ["Ephemeral lab (sandbox) failed with exit 2: x"]}, "broken"),
        ({"outcome": "not_verified", "exit_code": 127, "notes": ["Not verified: the lab has no terraform"]}, "unchecked"),
        ({"outcome": "not_run", "exit_code": None}, "unchecked"),
        (None, "unchecked"),
    ],
)
def test_only_a_block_the_draft_lab_would_fail_is_a_break(t: dict[str, Any] | None, outcome: str) -> None:
    assert from_transcript(t)[0] == outcome
