"""KAN-196 (Phase 23, D-409): one Lab planner for every CrewAI source, real Lab results back to the writer within a
bounded number of corrections, changed evidence invalidated, and the CMS countersign of signed evidence (D-408).
Nothing here publishes, schedules or changes queued work: the only web calls are the ones the flow already made and
lab_evidence."""

from __future__ import annotations

import base64
import hashlib
import logging
from types import SimpleNamespace
from typing import Any

import pytest

from app.execution.lab_tools import catalogue
from app.execution.verification_record import verify_checksum
from app.flows.lab_plan import (
    BASE_COMMANDS,
    FLOW_SOURCES,
    MAX_FEEDBACK,
    SOURCES,
    TARGET,
    Budget,
    accept_result,
    countersign_runs,
    invalidate_changed,
    media_ref,
    plan_blocks,
    writer_feedback,
)
from tests.conftest import FakeWebApp
from tests.test_drafting_and_lab import TWO_COMMANDS, _lab_flow

DRAFT = "00000000-0000-0000-0000-000000000001"
LOG = logging.getLogger("test")
# Web calls that would change editorial state: none may happen in these checks.
EDITORIAL_WRITES = {"save_draft", "set_draft_status", "publish_publication", "claim_publication", "schedule", "approve", "queue"}


def blk(index: int, command: str, mode: str = "sandbox", skip: bool = False) -> SimpleNamespace:
    return SimpleNamespace(index=index, command=command, mode=mode, markers=SimpleNamespace(skip=skip))


def envelope(revision: str = DRAFT, uid: str = "uid-1") -> dict[str, Any]:
    return {"v": 3, "kid": {"scheme": "run-hmac-sha256", "target": TARGET, "job_uid": uid, "attempt": 1}, "subject": {"article_id": "post-1", "revision_id": revision}, "lab_sig": "x" * 64}


# --- the planner ---------------------------------------------------------------------------------------------------


def test_every_source_gets_the_same_plan_on_the_lab_target() -> None:
    cat = catalogue()
    blocks = [blk(1, "echo hi | wc -c"), blk(2, "kubectl get pods", mode="k3s-ro"), blk(3, "echo x", skip=True)]
    plans = [plan_blocks(blocks, source=src, revision_id=DRAFT, catalogue=cat, budget=Budget(5, 1)) for src in SOURCES]  # type: ignore[arg-type]
    assert {p["target"] for p in plans} == {TARGET} == {"linux-lab"}
    assert len({repr(p["steps"]) for p in plans}) == 1  # the source does not change what is planned
    steps = plans[0]["steps"]
    assert [s["action"] for s in steps] == ["run", "run", "skip"]
    assert steps[0]["recipe"] == "base" and steps[1]["recipe"] == "k3s-ro:read-only"
    assert set(FLOW_SOURCES.values()) | {"capture_output"} == set(SOURCES)
    with pytest.raises(ValueError):
        plan_blocks(blocks, source="publish", revision_id=DRAFT, catalogue=cat, budget=Budget(5, 1))  # type: ignore[arg-type]


def test_a_tool_on_the_lab_list_matches_its_recipe_and_an_unknown_one_is_unsupported() -> None:
    cat = catalogue()
    listed = next(t for t in cat.tools if t.name not in BASE_COMMANDS)
    plan = plan_blocks([blk(1, f"{listed.name} --version"), blk(2, "frobnicate-xyz --all")], source="draft", revision_id=DRAFT, catalogue=cat, budget=Budget(5, 1))
    ok, bad = plan["steps"]
    assert ok["action"] == "run" and ok["recipe"] == f"tool:{listed.name}@{listed.version}"
    assert bad["action"] == "unsupported" and "frobnicate-xyz" in bad["reason"] and plan["unsupported"] == 1


def test_shell_builtins_and_coreutils_are_never_unsupported() -> None:
    plan = plan_blocks([blk(1, "cd /tmp && mkdir -p a && echo ok > a/f && cat a/f | sort | uniq")], source="draft", revision_id=DRAFT, catalogue=catalogue(), budget=Budget(1, 0))
    assert plan["steps"][0]["action"] == "run" and plan["unsupported"] == 0


def test_runs_over_the_budget_are_planned_as_over_budget() -> None:
    plan = plan_blocks([blk(i, "echo hi") for i in range(1, 5)], source="reverify", revision_id=DRAFT, catalogue=catalogue(), budget=Budget(2, 0))
    assert [s["action"] for s in plan["steps"]] == ["run", "run", "over_budget", "over_budget"]
    assert plan["runs"] == 2 and plan["over_budget"] == 2


# --- writer feedback -----------------------------------------------------------------------------------------------

TRANSCRIPT = [
    {"block": 1, "command": "sshd -t", "outcome": "passed", "exit_code": 0, "stdout": "ok", "stderr": ""},
    {"block": 2, "command": "# lab: setup\nssh-keygen -l -f key.pub", "outcome": "failed", "exit_code": 2, "stdout": "", "stderr": "key.pub: No such file"},
    {"block": 3, "command": "docker run --rm alpine true", "outcome": "not_run", "exit_code": None, "stdout": "", "stderr": ""},
]


def test_a_wrong_command_gives_the_writer_the_lab_s_real_result() -> None:
    got = writer_feedback(TRANSCRIPT, attempt=1, max_attempts=2)
    assert len(got) == 1
    assert "block 2" in got[0] and "`ssh-keygen -l -f key.pub`" in got[0] and "exited 2" in got[0] and "key.pub: No such file" in got[0]
    assert "# lab:" not in got[0]


def test_feedback_is_bounded_and_never_invented() -> None:
    many = [{"block": i, "command": f"false {i}", "outcome": "failed", "exit_code": 1, "stdout": "", "stderr": "e" * 5000} for i in range(20)]
    got = writer_feedback(many, attempt=1, max_attempts=2)
    assert len(got) == MAX_FEEDBACK and all(len(x) < 1000 for x in got)
    # A block without a recorded exit code (the Lab never ran it) gives nothing.
    assert writer_feedback([TRANSCRIPT[2]], attempt=1, max_attempts=2) == []


def test_an_exhausted_budget_sends_nothing_back() -> None:
    assert writer_feedback(TRANSCRIPT, attempt=2, max_attempts=2) == []


async def test_validate_sends_lab_results_back_only_while_attempts_remain(web: FakeWebApp) -> None:
    flow = _lab_flow(web, TWO_COMMANDS)
    flow.state.document["lab_transcript"] = TRANSCRIPT
    flow.state.attempts = 1
    web.validate_errors = [["fact check: a lab command failed"], ["fact check: a lab command failed"]]
    await flow.validate_draft()
    assert flow.state.problems[0] == "fact check: a lab command failed" and any("Lab result for block 2" in p for p in flow.state.problems)
    assert flow.after_validate() == "to_retry"  # a retry with the real result
    flow.state.attempts = 2
    await flow.validate_draft()
    assert flow.state.problems == ["fact check: a lab command failed"]  # budget used up: no more feedback
    assert flow.after_validate() == "to_fail"
    assert not {c for c, _ in web.calls} & EDITORIAL_WRITES


# --- stale revisions and changed evidence --------------------------------------------------------------------------


def test_a_result_signed_for_another_revision_is_stale() -> None:
    assert accept_result({"evidence": envelope()}, DRAFT)
    assert not accept_result({"evidence": envelope(revision="draft-old")}, DRAFT)
    assert accept_result({}, DRAFT) and accept_result({"evidence": envelope()}, "")


def test_a_changed_command_loses_its_pass_and_gets_a_new_checksum() -> None:
    from app.execution.verification_record import build_record

    rec = build_record(article_id="post-1", revision_id=DRAFT, block=1, lang="bash", mode="sandbox", command="sshd -t", transcript={"outcome": "passed", "exit_code": 0, "stdout": "ok"}, lab_class=None, exit_ok=True, expected="exit 0", expected_output=None, result={"exit_code": 0, "stdout": "ok"}, tool_versions={}, conditions=[], collector="lab-manager")
    assert rec["outcome"] == "passed"
    kept, = invalidate_changed([rec], "## T\n\n```bash\nsshd -t\n```")
    assert kept == rec
    changed, = invalidate_changed([rec], "## T\n\n```bash\nsshd -T -f /etc/ssh/other\n```")
    assert changed["outcome"] == "needs_human_verification" and "verify it again" in changed["reason"]
    assert verify_checksum(changed) and changed["checksum"] != rec["checksum"]
    assert invalidate_changed(None, "x") == []


async def test_the_flow_drops_evidence_signed_for_a_stale_revision(web: FakeWebApp) -> None:
    async def lab(b: Any) -> dict[str, Any]:
        return {"exit_code": 0, "stdout": "ok\n", "stderr": "", "evidence": envelope(revision="an-older-draft")}

    flow = _lab_flow(web, TWO_COMMANDS, lab_run=lab)
    await flow.verify()
    assert not [c for c, _ in web.calls if c == "lab_evidence"]
    assert all("lab_evidence_id" not in r for r in flow.state.document["verification_records"])


async def test_records_of_a_command_the_writer_changed_are_invalidated_even_when_nothing_runs(web: FakeWebApp) -> None:
    from app.execution.verification_record import build_record

    flow = _lab_flow(web, "## T\n\nNo commands any more.")
    rec = build_record(article_id=None, revision_id=DRAFT, block=1, lang="bash", mode="sandbox", command="sshd -t", transcript={"outcome": "passed", "exit_code": 0}, lab_class=None, exit_ok=True, expected="exit 0", expected_output=None, result={"exit_code": 0}, tool_versions={}, conditions=[], collector="lab-manager")
    flow.state.document["verification_records"] = [rec]
    await flow.verify()
    assert flow.state.document["verification_records"][0]["outcome"] == "needs_human_verification"


# --- countersigning signed evidence (D-408) ------------------------------------------------------------------------


async def test_a_passing_draft_gets_its_evidence_countersigned_once_per_run(web: FakeWebApp) -> None:
    ev = envelope()

    async def lab(b: Any) -> dict[str, Any]:
        return {"exit_code": 0, "stdout": "ok\n", "stderr": "", "evidence": ev}

    flow = _lab_flow(web, TWO_COMMANDS, lab_run=lab)
    await flow.verify()
    sent = [b for c, b in web.calls if c == "lab_evidence"]
    assert len(sent) == 1 and sent[0]["draftId"] == DRAFT and sent[0]["envelope"] == ev and sent[0]["media"] == []
    recs = flow.state.document["verification_records"]
    assert [r["outcome"] for r in recs] == ["passed", "passed"]
    assert {r["lab_evidence_id"] for r in recs} == {"00000000-0000-4000-8000-000000000001"}
    assert all(verify_checksum(r) for r in recs)
    assert not {c for c, _ in web.calls} & EDITORIAL_WRITES


async def test_a_refused_or_unreachable_countersign_leaves_records_without_an_evidence_id() -> None:
    class Refusing(FakeWebApp):
        async def lab_evidence(self, body: dict[str, Any]) -> dict[str, Any]:
            self.calls.append(("lab_evidence", body))
            return {"ok": False, "reason": "replayed"}

    class Down(FakeWebApp):
        async def lab_evidence(self, body: dict[str, Any]) -> dict[str, Any]:
            raise RuntimeError("HTTP 503")

    results: list[dict[str, Any]] = [{"evidence": envelope()}]
    assert await countersign_runs(Refusing(), DRAFT, results, LOG) == {"sent": 1, "accepted": 0, "rejected": 1, "failed": 0}
    assert "evidence_id" not in results[0]
    assert await countersign_runs(Down(), DRAFT, results, LOG) == {"sent": 1, "accepted": 0, "rejected": 0, "failed": 1}
    assert "evidence_id" not in results[0]
    # No draft, or no evidence: nothing is sent.
    web = FakeWebApp()
    assert (await countersign_runs(web, "", results, LOG))["sent"] == 0
    assert (await countersign_runs(web, DRAFT, [{"exit_code": 0}], LOG))["sent"] == 0 and not web.calls


async def test_a_retry_is_a_new_run_with_its_own_evidence() -> None:
    web = FakeWebApp()
    first, second = envelope(uid="uid-1"), envelope(uid="uid-2")
    results: list[dict[str, Any]] = [{"evidence": first}, {"evidence": second}, {"evidence": second}]
    got = await countersign_runs(web, DRAFT, results, LOG)
    assert got["sent"] == 2 and got["accepted"] == 2
    assert results[0]["evidence_id"] != results[1]["evidence_id"] == results[2]["evidence_id"]


async def test_the_capture_s_checksum_goes_with_the_evidence() -> None:
    png = b"\x89PNG\r\n\x1a\nfake"
    data = base64.b64encode(png).decode()
    ref = media_ref(data, {"mediaId": "m-1", "src": "/media/x.png"})
    assert ref == {"sha256": hashlib.sha256(png).hexdigest(), "mediaId": "m-1"}
    assert media_ref(data, {}) is None and media_ref("%%%", {"mediaId": "m-1"}) is None
    web = FakeWebApp()
    ev = envelope()
    await countersign_runs(web, DRAFT, [{"evidence": ev}, {"evidence": ev, "evidence_media": ref}], LOG)
    (_, body), = web.calls
    assert body["media"] == [ref]
