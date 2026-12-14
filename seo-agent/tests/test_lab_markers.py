"""KAN-125: per-block lab markers, expected-output assertions, hidden setup/teardown and the negative control."""

from __future__ import annotations

import shutil
import subprocess
from typing import Any

import pytest

from app.execution.evidence import output_provenance
from app.execution.lab import extract_verifiable_blocks, strip_verify_fence_attrs
from app.execution.lab_markers import (
    Expectation,
    Markers,
    check_results,
    check_script,
    compare,
    effective_timeout,
    hidden_blocks,
    parse_markers,
    step_script,
)
from app.flows.lab_verify import lab_tag_note
from tests.conftest import FakeWebApp
from tests.test_drafting_and_lab import _lab_flow

BASH = shutil.which("bash")


def _bash(script: str) -> tuple[int, str, str]:
    p = subprocess.run([BASH or "bash", "-c", 'cd "$(mktemp -d)" && {\n' + script + "\n}"], capture_output=True, text=True, timeout=30, check=False)  # noqa: S603
    return p.returncode, p.stdout, p.stderr


def test_markers_are_parsed_and_bad_ones_named() -> None:
    mk = parse_markers('verify="sandbox" lab="should_fail" exit="0, 2" env="A=1 B=two" cwd="app/src" timeout="20s"')
    assert mk.should_fail and mk.exit_codes == (0, 2) and mk.env == (("A", "1"), ("B", "two")) and mk.cwd == "app/src" and mk.timeout_s == 20
    assert mk.passes(2) and not mk.passes(1)  # exit codes win over should_fail
    assert parse_markers('lab="should_fail"').passes(1) and not parse_markers('lab="should_fail"').passes(0)
    assert parse_markers('lab="ignore"').skip and parse_markers('lab="no_run"').no_run
    bad = parse_markers('lab="sometimes" exit="x" env="1A=b" cwd="../etc" timeout="soon"')
    assert len(bad.problems) == 5 and not bad.cwd and not bad.exit_codes and not bad.env and not bad.timeout_s
    assert parse_markers('cwd="/etc"').problems


def test_a_block_timeout_only_lowers_the_lab_limit() -> None:
    assert effective_timeout(Markers(timeout_s=10), 45) == 10
    assert effective_timeout(Markers(timeout_s=45), 45) == 0
    assert effective_timeout(Markers(timeout_s=600), 45) == 0


@pytest.mark.parametrize(
    ("mode", "expected", "out", "ok"),
    [
        ("exact", "hello\nworld\n", "hello\nworld  \n\n", True),
        ("exact", "hello\nworld", "hello\nWorld\n", False),
        ("regex", r"^v\d+\.\d+", "tool\nv1.17.3\n", True),
        ("regex", r"^v2\.", "v1.17.3\n", False),
        ("ellipsis", "Terraform v...\non linux_...", "Terraform   v1.9.8\non linux_arm64\n", True),
        ("ellipsis", "...\nPASS", "ran 3 tests\n\nPASS\n", True),
        ("ellipsis", "Terraform v...\non darwin", "Terraform v1.9.8\non linux_arm64", False),
    ],
)
def test_expected_output_modes(mode: str, expected: str, out: str, ok: bool) -> None:
    assert compare(Expectation(mode, expected), out)[0] is ok


def test_similarity_is_used_only_when_the_owner_sets_it() -> None:
    exp = Expectation("exact", "Applied 3 changes in 1.2s")
    assert compare(exp, "Applied 3 changes in 1.4s") == (False, "exact", None)
    ok, how, ratio = compare(exp, "Applied 3 changes in 1.4s", 0.9)
    assert ok and how == "similarity" and ratio is not None and ratio >= 0.9
    assert not compare(exp, "Nothing to do", 0.9)[0]
    assert compare(Expectation("regex", "x+"), "y", 0.1)[2] is None  # regex is never compared by similarity


def test_blocks_carry_markers_and_their_expected_output() -> None:
    body = (
        '```bash lab="setup"\nexport GREETING=hi\n```\n\n'
        '```bash verify="sandbox" lab="skip"\nrm -rf /\n```\n\n'
        '```bash verify="sandbox"\necho "$GREETING"\n```\n\n```output expect="exact"\nhi\n```\n\n'
        '```bash verify="sandbox" exit="3"\nexit 3\n```\n'
    )
    blocks = extract_verifiable_blocks(body, max_commands=2)
    assert [b.command for b in blocks] == ["rm -rf /", 'echo "$GREETING"', "exit 3"]  # a skipped block is not in the cap
    assert blocks[0].markers.skip and blocks[1].markers.expect == Expectation("exact", "hi\n") and blocks[2].markers.exit_codes == (3,)
    assert hidden_blocks(body)["setup"] == ["export GREETING=hi"]


def test_readers_never_see_hidden_blocks_or_lab_attributes() -> None:
    body = (
        "Intro.\n\n"
        '```bash lab="setup"\nexport X=1\n```\n\n'
        '```bash verify="sandbox" env="A=1" timeout="5" title="run.sh"\necho $X\n```\n\n'
        '```output expect="ellipsis"\n1...\n```\n\n'
        '```text expect="regex"\n^\\d+$\n```\n\n'
        '```bash lab="check"\ntest -f done\n```\n\n'
        '```bash lab="teardown"\nrm -f done\n```\n\nEnd.\n'
    )
    out = strip_verify_fence_attrs(body)
    assert out == 'Intro.\n\n```bash title="run.sh"\necho $X\n```\n\n```output\n1...\n```\n\nEnd.\n'


@pytest.mark.skipif(BASH is None, reason="no bash")
def test_step_script_runs_setup_env_cwd_and_teardown_around_the_block() -> None:
    hidden = {"setup": ["export GREETING=hello", "echo setup-noise"], "teardown": ["echo teardown-noise"], "check": []}
    mk = parse_markers('env="NAME=lab" cwd="a/b"' + (' timeout="10"' if shutil.which("timeout") else ""))
    rc, out, _ = _bash(step_script('echo "$GREETING $NAME from ${PWD##*/}"\nexit 4', "bash", mk, hidden, 45))
    assert rc == 4 and out == "hello lab from b\n"  # only the block prints; its exit code is kept


@pytest.mark.skipif(BASH is None, reason="no bash")
def test_step_script_reports_a_failed_setup_and_a_block_timeout() -> None:
    rc, _, err = _bash(step_script("echo never", "bash", Markers(), {"setup": ["false", "echo later lines do not hide it"]}, 45))
    assert rc == 97 and "hidden setup block failed" in err
    if shutil.which("timeout"):
        rc, _, _ = _bash(step_script("sleep 5", "bash", Markers(timeout_s=1), {}, 45))
        assert rc == 124


@pytest.mark.skipif(BASH is None, reason="no bash")
def test_no_run_is_a_syntax_check_only() -> None:
    assert _bash(step_script("rm -rf /tmp/nothing-here; echo ran", "bash", Markers(no_run=True), {}, 45))[1] == "syntax ok (bash -n)\n"
    assert _bash(step_script("if then fi (", "bash", Markers(no_run=True), {}, 45))[0] != 0
    if shutil.which("python3"):
        assert _bash(step_script("print(", "python", Markers(no_run=True), {}, 45))[0] != 0
        assert _bash(step_script('{"a": 1}', "json", Markers(no_run=True), {}, 45))[0] == 0


@pytest.mark.skipif(BASH is None, reason="no bash")
def test_negative_control_script_checks_before_and_after() -> None:
    hidden = {"setup": [], "teardown": [], "check": []}
    script = check_script("test -f done.txt", [("echo hi > done.txt", Markers())], hidden, 45)
    rc, out, _ = _bash(script)
    assert rc == 0 and check_results(out) == {"before": 1, "after": 0}


def test_asserted_output_blocks_are_not_unrecorded() -> None:
    body = '```bash\nterraform version\n```\n\n```output\nTerraform v...\n```\n'
    entry = {"id": "ev_1", "command": "terraform version", "stdout": "Terraform v1.9.8\n", "expected_output": "Terraform v...\n"}
    flags, counts = output_provenance(body, [entry], [])
    assert flags == [] and counts["asserted"] == 1


def test_writer_note_teaches_the_markers() -> None:
    note = lab_tag_note()
    for marker in ('lab="no_run"', 'lab="should_fail"', 'exit="0,2"', 'lab="skip"', 'env="KEY=value', 'cwd="sub/dir"', 'timeout="20"', 'expect="exact"', 'expect="ellipsis"', 'expect="regex"', 'lab="setup"', 'lab="teardown"', 'lab="check"'):
        assert marker in note


async def test_draft_flags_report_each_outcome(web: FakeWebApp) -> None:
    body = (
        '```bash lab="setup"\nexport X=1\n```\n\n'
        '```bash verify="sandbox" lab="skip"\necho skipped\n```\n\n'
        '```bash verify="sandbox" lab="no_run"\necho syntax\n```\n\n'
        '```bash verify="sandbox"\necho match\n```\n\n```output expect="exact"\nmatch\n```\n\n'
        '```bash verify="sandbox"\necho other\n```\n\n```output expect="exact"\nsomething else\n```\n\n'
        '```bash verify="sandbox" lab="should_fail"\nfalse-but-ok\n```\n\n'
        '```bash verify="sandbox" exit="2"\nexit 0\n```\n\n'
        '```bash lab="check"\ntest -f done\n```\n'
    )
    sent: list[Any] = []

    async def lab(blk: Any) -> dict[str, Any]:
        sent.append(blk)
        cmd = blk.command
        if "::lab-check" in cmd:
            return {"exit_code": 0, "stdout": "::lab-check before=1\n::lab-check after=0\n", "stderr": ""}
        if "no_run" in cmd:
            return {"exit_code": 0, "stdout": "syntax ok (bash -n)\n", "stderr": ""}
        if "false-but-ok" in cmd:
            return {"exit_code": 1, "stdout": "", "stderr": "failed as it should"}
        if "echo match" in cmd:
            return {"exit_code": 0, "stdout": "match\n", "stderr": ""}
        if "echo other" in cmd:
            return {"exit_code": 0, "stdout": "other\n", "stderr": ""}
        return {"exit_code": 0, "stdout": "", "stderr": ""}

    flow = _lab_flow(web, body, lab_run=lab)
    await flow.verify()
    doc = flow.state.document
    flags = [(f["claim"], f["reason"], f["severity"]) for f in doc["fact_check_flags"] if f["claim"] != "No command was verified in the lab"]
    reasons = {c: (r, sev) for c, r, sev in flags}
    assert reasons["echo skipped"] == ('Skipped in the lab (lab="skip"): this block was not run, so it is not verified', "warning")
    assert reasons["echo syntax"][0].startswith('Syntax checked only (lab="no_run")') and reasons["echo syntax"][1] == "warning"
    assert reasons["echo other"][1] == "warning" and "does not match its expected output" in reasons["echo other"][0]
    assert reasons["exit 0"] == ("Ephemeral lab (sandbox) exited 0, but the block expects exit 2: it succeeded", "error")
    assert "echo match" not in reasons and "false-but-ok" not in reasons  # verified: no flag
    # D-299: a mismatched recording is marked, so it never becomes the command's golden output; a matched one is not.
    marked = {e["command"]: e.get("output_mismatch") for e in doc["lab_evidence"] if e.get("expected_output")}
    assert marked == {"echo other": True, "echo match": None}
    assert not any(c.startswith("Negative control") for c in reasons)  # the control passed
    # Every sandbox step got the hidden setup; the negative control ran the steps between its two checks.
    assert all("export X=1" in b.command for b in sent if "no_run" not in b.command)
    assert "test -f done" in sent[-1].command and "echo match" in sent[-1].command and "echo skipped" not in sent[-1].command
    # Readers get neither the hidden blocks nor the lab's attributes.
    assert 'lab="' not in doc["body_mdx"] and "export X=1" not in doc["body_mdx"] and "expect=" not in doc["body_mdx"]
    # The expected-output blocks were checked against the run: not "Unrecorded output".
    assert [e.get("expected_output") for e in doc["lab_evidence"] if e.get("expected_output")] == ["match\n", "something else\n"]


async def test_negative_control_that_passes_before_or_fails_after(web: FakeWebApp) -> None:
    body = '```bash verify="sandbox"\ntouch done\n```\n\n```bash lab="check"\ntest -f done\n```\n'

    def flow_for(before: int, after: int) -> Any:
        async def lab(blk: Any) -> dict[str, Any]:
            if "::lab-check" in blk.command:
                return {"exit_code": 0, "stdout": f"::lab-check before={before}\n::lab-check after={after}\n", "stderr": ""}
            return {"exit_code": 0, "stdout": "", "stderr": ""}

        return _lab_flow(web, body, lab_run=lab)

    f1 = flow_for(0, 0)
    await f1.verify()
    assert [(x["severity"], "already passes before" in x["reason"]) for x in f1.state.document["fact_check_flags"]] == [("warning", True)]
    f2 = flow_for(1, 1)
    await f2.verify()
    assert [(x["severity"], "still fails after" in x["reason"]) for x in f2.state.document["fact_check_flags"]] == [("error", True)]


async def test_only_skipped_blocks_mean_nothing_verified(web: FakeWebApp) -> None:
    async def lab(blk: Any) -> dict[str, Any]:
        raise AssertionError("a skipped block is never sent")

    flow = _lab_flow(web, '```bash verify="sandbox" lab="skip"\necho hi\n```\n', lab_run=lab)
    await flow.verify()
    assert flow.state.document["fact_check_flags"][0]["claim"] == "No command was verified in the lab"


@pytest.mark.skipif(BASH is None, reason="no bash")
def test_negative_control_steps_share_one_shell() -> None:
    steps = [("export A=1\nmkdir -p out", Markers()), ('cd out && echo "$A" > done.txt', Markers())]
    rc, out, _ = _bash(check_script("grep -q 1 out/done.txt", steps, {}, 45))
    assert rc == 0 and check_results(out) == {"before": 2, "after": 0}


async def test_session_blocks_keep_their_assertions_but_not_env(web: FakeWebApp) -> None:
    body = (
        '```bash verify="sandbox" env="A=1"\n# lab:session=s\necho one\n```\n\n```output expect="exact"\none\n```\n\n'
        '```bash verify="sandbox" lab="no_run"\n# lab:session=s\necho two\n```\n'
    )
    sent: list[str] = []

    async def lab(blk: Any) -> dict[str, Any]:
        sent.append(blk.command)
        if "lab:block=" in blk.command:
            return {"exit_code": 0, "stdout": "", "stderr": "", "blocks": [{"block": 1, "exit_code": 0, "stdout": "one\n", "stderr": ""}]}
        return {"exit_code": 0, "stdout": "syntax ok (bash -n)\n", "stderr": ""}

    flow = _lab_flow(web, body, lab_run=lab)
    await flow.verify()
    reasons = [f["reason"] for f in flow.state.document["fact_check_flags"]]
    assert any("ignored in a # lab:session block" in r for r in reasons)
    assert not any("does not match" in r for r in reasons)
    assert "echo two" not in sent[0]  # the no_run block is not part of the session run
