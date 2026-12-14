"""KAN-127: a plain-text transcript of each marked block (command, stdout, stderr, exit code, time) kept with the draft."""

from __future__ import annotations

from typing import Any

from app.execution.evidence import STDERR_MAX, STDOUT_MAX
from tests.conftest import FakeWebApp
from tests.test_drafting_and_lab import TWO_COMMANDS, _lab_flow

THREE = TWO_COMMANDS + '\n\n```bash verify="sandbox"\ndocker run --rm alpine true\n```'


async def test_each_block_gets_its_command_output_exit_code_and_time(web: FakeWebApp) -> None:
    async def lab(blk: Any) -> dict[str, Any]:
        if blk.command == "sshd -t":
            return {"exit_code": 0, "stdout": "ok\n", "stderr": "", "timing": {"command_s": 0.42}}
        return {"exit_code": 2, "stdout": "partial", "stderr": "<b>key.pub: No such file</b>"}

    flow = _lab_flow(web, THREE, lab_run=lab)
    await flow.verify()
    t = flow.state.document["lab_transcript"]
    assert [(e["block"], e["command"], e["outcome"], e["exit_code"]) for e in t] == [
        (1, "sshd -t", "passed", 0),
        (2, "ssh-keygen -l -f key.pub", "failed", 2),
        (3, "docker run --rm alpine true", "not_run", None),
    ]
    assert t[0]["stdout"] == "ok\n" and t[0]["seconds"] == 0.42 and "notes" not in t[0]
    # Output is kept as text, as the lab printed it: escaping is the page's job.
    assert t[1]["stdout"] == "partial" and t[1]["stderr"] == "<b>key.pub: No such file</b>" and t[1]["seconds"] >= 0
    assert t[1]["notes"] == [next(f["reason"] for f in flow.state.document["fact_check_flags"] if f["claim"] == "ssh-keygen -l -f key.pub")]
    assert t[2]["notes"][0].startswith("Can't verify in the lab")
    # The flags keep their shape.
    assert all(set(f) == {"claim", "reason", "severity"} for f in flow.state.document["fact_check_flags"])


async def test_output_keeps_the_existing_caps(web: FakeWebApp) -> None:
    async def lab(blk: Any) -> dict[str, Any]:
        return {"exit_code": 1, "stdout": "o" * (STDOUT_MAX + 50), "stderr": "e" * (STDERR_MAX + 50)}

    flow = _lab_flow(web, TWO_COMMANDS, lab_run=lab)
    await flow.verify()
    e = flow.state.document["lab_transcript"][0]
    assert len(e["stdout"]) == STDOUT_MAX and len(e["stderr"]) == STDERR_MAX


async def test_blocks_after_the_lab_went_away_were_not_run(web: FakeWebApp) -> None:
    from app.execution.lab import LabUnavailable

    async def down(blk: Any) -> dict[str, Any]:
        raise LabUnavailable("HTTP 401: unauthorized")

    flow = _lab_flow(web, TWO_COMMANDS, lab_run=down)
    await flow.verify()
    t = flow.state.document["lab_transcript"]
    assert [(e["block"], e["outcome"]) for e in t] == [(1, "not_run"), (2, "not_run")]
    assert all(e["notes"] == ["The lab did not run (see the Lab verification flag)."] for e in t)
