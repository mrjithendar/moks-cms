"""D-202 (KAN-47): no output block in a crew draft without a recording.

MOCKED: the web app (FakeWebApp), the lab (deps.extra["lab_run"] / LAB_CAPTURE) and the writer (an `run_agent`
stand-in that calls capture_output the way a CrewAI agent would, through a ToolContext built inside the run).
REAL: the provenance rules, the tool, draft_topic_flow's steps and the flags saved on the draft.
"""

from __future__ import annotations

import json
from typing import Any

from app.agents import AgentDeps, AgentResult
from app.execution.evidence import EVIDENCE_SINK, LAB_CAPTURE, matches_recording, output_blocks, output_provenance
from app.tools import ALLOWED_TOOLS, ToolContext
from tests.test_research_drafting import BODY, CAL, DOC, DRAFT, INPUTS, BriefWeb, container, meta, settle_all, stored_brief, writer_output

ARS = "kubectl -n runners get autoscalingrunnerset"
REAL = "NAME          MINIMUM RUNNERS   MAXIMUM RUNNERS   PHASE\ncontabo-k3s                                       Running\n"
INVENTED = "NAME   MINIMUM RUNNERS   MAXIMUM RUNNERS   CURRENT RUNNERS   STATE\nmk4    0                 4                 1                 Running\n"


def entry(stdout: str = REAL, command: str = ARS, id: str = "ev_abc") -> dict[str, Any]:
    return {"id": id, "via": "capture_output", "mode": "k3s-ro", "command": command, "exit_code": 0, "stdout": stdout, "stderr": "", "captured_at": "2026-12-13T07:39:21+00:00"}


def block(code: str, info: str = "output") -> str:
    return f"```{info}\n{code.rstrip()}\n```"


# --- which blocks are output ------------------------------------------------------------------------------------------


def test_output_blocks_are_output_languages_prompts_with_output_and_plain_blocks_right_after_a_command() -> None:
    body = "\n\n".join(
        [
            block(ARS, "bash"),  # a command alone: not output
            block(REAL, "text"),  # right after the command: its output
            "Some prose.",
            block("apiVersion: v1\nkind: Pod", "yaml"),  # configuration: not output
            block("just a note", "text"),  # plain block after prose: not output
            block(f"$ {ARS}\n{REAL}", "bash"),  # prompt and output in one shell block
            block("$ echo a\n$ echo b", "bash"),  # prompts only: commands
            block("hello", "console"),
            block("echo hi", 'bash verify="sandbox"'),  # a lab-checked command: not output
        ]
    )
    got = [b["first_line"] for b in output_blocks(body)]
    assert got == [REAL.splitlines()[0], f"$ {ARS}", "hello"]


def test_a_recorded_block_may_leave_lines_out_but_never_add_or_change_one() -> None:
    long = "a\nb\nc\nd\n"
    assert matches_recording("a\n...\nd", entry(long)) is None
    assert matches_recording("b\nc", entry(long)) is None
    assert matches_recording(f"$ {ARS}\n{REAL}", entry()) is None  # the block may start with its command
    assert matches_recording("a\nz", entry(long)) == "z"
    assert matches_recording("c\nb", entry(long)) == "b"  # out of order


# --- the check --------------------------------------------------------------------------------------------------------


def test_an_output_block_without_a_recording_is_an_error_and_the_invented_ars_block_is_caught() -> None:
    body = BODY + "\n\n" + block(ARS, "bash") + "\n\n" + block(INVENTED, "text")
    flags, counts = output_provenance(body, [], [])
    assert counts["unrecorded"] == 1 and len(flags) == 1
    assert flags[0]["severity"] == "error" and flags[0]["claim"].startswith("NAME") and "Unrecorded output" in flags[0]["reason"]


def test_recorded_output_passes_and_changed_output_names_the_line() -> None:
    ok = BODY + "\n\n" + block(ARS, "bash") + "\n\n" + block(REAL, 'output evidence="ev_abc"')
    assert output_provenance(ok, [entry()], [])[0] == []
    bad = BODY + "\n\n" + block(INVENTED, 'output evidence="ev_abc"')
    flags, counts = output_provenance(bad, [entry()], [])
    assert counts["differs"] == 1 and "ev_abc" in flags[0]["reason"] and "is not in it" in flags[0]["reason"]
    unknown = BODY + "\n\n" + block(REAL, 'output evidence="ev_nope"')
    assert "no recording of" in output_provenance(unknown, [entry()], [])[0][0]["reason"]


def test_output_quoted_from_one_of_the_draft_s_sources_passes_and_from_any_other_page_does_not() -> None:
    quoted = block(REAL, f'output source="{DOC}"')
    assert output_provenance(quoted, [], [DOC + "/"])[1]["quoted"] == 1
    other = block(REAL, 'output source="https://blog.example.com/post"')
    assert output_provenance(other, [], [DOC])[1]["unrecorded"] == 1


def test_a_revision_keeps_the_person_s_own_output_blocks() -> None:
    mine = block(REAL, "text")
    body = block(ARS, "bash") + "\n\n" + mine
    flags, counts = output_provenance(body, [], [], exempt="intro\n\n" + body)
    assert flags == [] and counts["exempt"] == 1


# --- the tool ---------------------------------------------------------------------------------------------------------


async def test_capture_output_records_kubectl_read_only_and_refuses_what_the_lab_must_not_run() -> None:
    assert "capture_output" in ALLOWED_TOOLS
    sink: list[dict[str, Any]] = []
    asked: list[tuple[str, str]] = []

    async def lab(mode: str, command: str) -> dict[str, Any]:
        asked.append((mode, command))
        return {"exit_code": 0, "stdout": REAL, "stderr": ""}

    t1, t2 = EVIDENCE_SINK.set(sink), LAB_CAPTURE.set(lab)
    try:
        ctx = ToolContext(None, None, (), run_id="run-1")
    finally:
        EVIDENCE_SINK.reset(t1)
        LAB_CAPTURE.reset(t2)
    out = await ctx.capture_output(f"$ {ARS}")
    again = await ctx.capture_output(ARS)
    assert asked == [("k3s-ro", ARS)] and out == again  # the same command is recorded once
    (ev,) = sink
    assert ev["mode"] == "k3s-ro" and ev["stdout"] == REAL and ev["run_id"] == "run-1" and ev["id"] in out
    assert json.loads(out.split("\n", 1)[1].rsplit("\n", 1)[0])["use"] == f'```output evidence="{ev["id"]}"'
    refused = await ctx.capture_output("kubectl -n jithendar get secrets")
    assert "capture_refused" in refused and asked == [("k3s-ro", ARS)]
    await ctx.capture_output("openssl version")
    assert asked[-1] == ("sandbox", "openssl version")


async def test_capture_output_without_a_lab_says_to_describe_the_result_in_prose() -> None:
    out = await ToolContext(None, None, ()).capture_output(ARS)
    assert "capture_refused" in out and "prose" in out


# --- the flow ---------------------------------------------------------------------------------------------------------


class CapturingWriter:
    """The writer, as CrewAI would run it: a ToolContext is built inside the run and the model calls capture_output."""

    def __init__(self, body_for: Any):
        self.body_for = body_for
        self.tool_out = ""

    async def __call__(self, agent: Any, payload: Any, deps: AgentDeps, *, tags: Any = (), **_kw: Any) -> AgentResult[Any]:
        ctx = ToolContext(deps.web, deps.retriever, ())
        self.tool_out = await ctx.capture_output(ARS)
        ev = json.loads(self.tool_out.split("\n", 1)[1].rsplit("\n", 1)[0])["evidence"] if "captured_output" in self.tool_out else ""
        return AgentResult(writer_output(body_mdx=self.body_for(ev)), "completed", meta("writer"))


async def _draft(body_for: Any) -> tuple[dict[str, Any], dict[str, Any], CapturingWriter]:
    web = BriefWeb()
    await web.save_research({"runId": "r0", "calendarId": CAL, "status": "complete", **{k: v for k, v in stored_brief().items() if k not in ("id", "status")}})
    writer = CapturingWriter(body_for)
    c = container(web, writer, lab_verification_enabled=True)  # type: ignore[arg-type]

    async def lab(blk: Any) -> dict[str, Any]:
        return {"exit_code": 0, "stdout": REAL if blk.command == ARS else "ok\n", "stderr": ""}

    c.deps.extra["lab_run"] = lab
    await c.runner.kickoff("draft_topic_flow", {**INPUTS, "research_id": None}, triggered_by="manual")
    run = (await settle_all(c, 1))["draft_topic_flow"]
    return run, web.drafts[DRAFT]["document"], writer


async def test_a_draft_that_copies_its_recording_is_saved_with_the_evidence_and_no_error() -> None:
    run, doc, writer = await _draft(lambda ev: BODY + "\n\n" + block(ARS, "bash") + "\n\n" + block(REAL, f'output evidence="{ev}"') + "\n\n" + block("openssl version", 'bash verify="sandbox"'))
    assert "captured_output" in writer.tool_out and run["outputs"]["outcome"] == "draft_ready"
    vias = sorted(e["via"] for e in doc["lab_evidence"])
    assert vias == ["capture_output", "verify"]  # the writer's recording and the marked command's run
    assert not [f for f in doc["fact_check_flags"] if f["severity"] == "error"]


async def test_a_draft_with_output_written_from_memory_gets_an_error_flag_so_it_stops_at_validation() -> None:
    run, doc, _ = await _draft(lambda _ev: BODY + "\n\n" + block(ARS, "bash") + "\n\n" + block(INVENTED, "text"))
    assert run["outputs"]["outcome"] == "draft_ready"
    errors = [f for f in doc["fact_check_flags"] if f["severity"] == "error"]
    assert len(errors) == 1 and "Unrecorded output" in errors[0]["reason"]


def test_the_namespace_may_come_before_the_verb_and_everything_is_still_checked() -> None:
    import pytest

    from app.execution.lab import LabValidationError, validate_k3s_ro_command

    assert validate_k3s_ro_command(ARS) == ["kubectl", "-n", "runners", "get", "autoscalingrunnerset"]
    assert validate_k3s_ro_command("kubectl --namespace=runners get pods")[-1] == "pods"
    assert validate_k3s_ro_command("kubectl -A get scaledobjects")[-1] == "scaledobjects"
    for bad in ("kubectl -n runners delete pod x", "kubectl -n secrets", "kubectl -n x get secrets", "kubectl --namespace=x get cm", "kubectl -n x --token=t get pods", "kubectl -o yaml get pods"):
        with pytest.raises(LabValidationError):
            validate_k3s_ro_command(bad)
