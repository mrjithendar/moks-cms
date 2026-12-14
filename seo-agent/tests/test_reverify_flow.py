"""reverify_published_flow (D-291, KAN-131): a published post's lab-verified commands run again, one post at a time.

REAL: the flow, its classification of lab results, its log lines. FAKE: the web app (FakeWebApp) and the lab (a function).
"""

from __future__ import annotations

import logging
from typing import Any

import pytest

from app.execution.lab import LabCommandRefused, LabUnavailable
from app.flows import CRON_FLOWS, FLOW_INFO, MCP_KICKOFF_ALLOWLIST, SPECS
from app.flows.reverify import ReverifyPublishedFlow, classify
from app.index import MemoryRetriever
from app.workflows.catalogue import DECLARED
from tests.conftest import FakeWebApp, hits, settings

POST = {"id": "11111111-1111-4111-8111-111111111111", "title": "Rotating certificates", "path": "/blog/rotating-certificates"}


def _flow(web: FakeWebApp, lab: Any = None, **kw: Any) -> ReverifyPublishedFlow:
    from app.flows.base import Deps
    from app.llm import FakeLlm, MemorySpendStore, UsageLedger
    from app.runs import MemoryRunStore

    flow = ReverifyPublishedFlow()
    flow._deps = Deps(
        settings=settings(**{"lab_verification_enabled": True, **kw}),
        llm=FakeLlm(UsageLedger(MemorySpendStore())),
        web=web,
        retriever=MemoryRetriever(hits()),
        store=MemoryRunStore(),
        extra={"lab_run": lab} if lab else {},
    )
    flow.state.id = "run-1"
    return flow


def _answer(*commands: str, reason: str = "it was never re-verified") -> dict[str, Any]:
    return {"post": POST, "commands": [{"evidenceId": f"ev_{i}", "mode": "sandbox", "command": c} for i, c in enumerate(commands)], "reason": reason}


def test_registered_as_a_schedulable_site_wide_flow_one_run_at_a_time() -> None:
    assert "reverify_published_flow" in SPECS and "reverify_published_flow" in CRON_FLOWS
    assert "reverify_published_flow" not in MCP_KICKOFF_ALLOWLIST
    assert SPECS["reverify_published_flow"].target({}) == SPECS["reverify_published_flow"].target({"slot": "x"})
    d = next(w for w in DECLARED if w.name == "reverify_published_flow")
    assert d.max_concurrent == 1 and d.credentials == frozenset() and not d.retry.retryable
    assert "No model is called" in FLOW_INFO["reverify_published_flow"]["description"]


@pytest.mark.parametrize(
    ("res", "outcome"),
    [
        ({"exit_code": 0, "stdout": "ok"}, "passed"),
        ({"exit_code": 1, "stderr": "error: unknown flag --old"}, "broken"),
        ({"exit_code": 127, "stderr": "bash: terraform: command not found"}, "unchecked"),
        ({"exit_code": 1, "stderr": "mkdir: cannot create directory 'x': Read-only file system"}, "unchecked"),
        ({"exit_code": 1, "not_started": True, "stderr": "no pod"}, "unchecked"),
        ({"exit_code": 124, "timed_out": True}, "unchecked"),
        ({"exit_code": 1, "emulators_off": ["moto"]}, "unchecked"),
    ],
)
def test_only_a_command_that_ran_and_failed_is_a_break(res: dict[str, Any], outcome: str) -> None:
    assert classify(res)[0] == outcome


async def test_runs_each_post_s_commands_in_order_and_reports_a_break(web: FakeWebApp, caplog: pytest.LogCaptureFixture) -> None:
    ran: list[tuple[str, str, str]] = []

    async def lab(blk: Any) -> dict[str, Any]:
        ran.append((blk.mode, blk.command, blk.purpose))
        return {"exit_code": 0, "stdout": "v1"} if "version" in blk.command else {"exit_code": 2, "stderr": "Error: unknown command \"rotate\""}

    web.reverify_answers = [_answer("cmctl version --client", "cmctl rotate cert")]
    flow = _flow(web, lab)
    with caplog.at_level(logging.INFO, logger="seo_agent.flows.reverify"):
        await flow.reverify()
    assert [c[1] for c in ran] == ["cmctl version --client", "cmctl rotate cert"]
    assert all("re-verifying command" in p and POST["id"] in p for _, _, p in ran)
    [report] = web.reverify_reports
    assert report["runId"] == "run-1" and report["postId"] == POST["id"] and report["note"] is None
    assert [r["outcome"] for r in report["results"]] == ["passed", "broken"]
    assert report["results"][1]["exitCode"] == 2 and "unknown command" in report["results"][1]["reason"]
    assert report["results"][0]["evidenceId"] == "ev_0"
    assert flow.state.outcome == "broken" and flow.state.result["broken_posts"] == [POST["id"]]
    text = caplog.text
    assert "Re-verifying the live post “Rotating certificates” (/blog/rotating-certificates): 2 commands" in text
    assert "`cmctl version --client` still works" in text and "`cmctl rotate cert` broke: exit 2" in text
    assert "stays published as it is" in text
    # It asked again after the post and stopped when nothing more was handed out.
    assert [n for n, _ in web.calls if n.startswith("reverify")] == ["reverify_next", "reverify_report", "reverify_next"]


async def test_a_lab_that_is_down_leaves_every_command_unchecked_not_broken(web: FakeWebApp) -> None:
    calls = 0

    async def lab(blk: Any) -> dict[str, Any]:
        nonlocal calls
        calls += 1
        raise LabUnavailable("HTTP 503")

    web.reverify_answers = [_answer("a --version", "b --version")]
    flow = _flow(web, lab)
    await flow.reverify()
    [report] = web.reverify_reports
    assert calls == 1  # the second command is not tried against a lab that is down
    assert [r["outcome"] for r in report["results"]] == ["unchecked", "unchecked"]
    assert "HTTP 503" in report["note"] and flow.state.outcome == "checked"


async def test_a_command_the_lab_refuses_now_is_unchecked_and_the_rest_still_run(web: FakeWebApp) -> None:
    async def lab(blk: Any) -> dict[str, Any]:
        if "refused" in blk.command:
            raise LabCommandRefused("it fails the lab's safety rules")
        return {"exit_code": 0}

    web.reverify_answers = [_answer("refused --x", "fine --version")]
    await _flow(web, lab).reverify()
    assert [r["outcome"] for r in web.reverify_reports[0]["results"]] == ["unchecked", "passed"]


async def test_nothing_due_says_why_and_takes_no_post(web: FakeWebApp, caplog: pytest.LogCaptureFixture) -> None:
    web.reverify_answers = [{"post": None, "reason": "the next post is due in 1 h 10 min", "posts": 84}]
    flow = _flow(web, lambda blk: {"exit_code": 0})
    with caplog.at_level(logging.INFO, logger="seo_agent.flows.reverify"):
        await flow.reverify()
    assert flow.state.outcome == "nothing_due" and not web.reverify_reports
    assert "No published post to re-verify now: the next post is due in 1 h 10 min" in caplog.text


async def test_with_the_lab_off_no_post_is_taken(web: FakeWebApp, caplog: pytest.LogCaptureFixture) -> None:
    web.reverify_answers = [_answer("a --version")]
    flow = _flow(web, None, lab_verification_enabled=False)
    with caplog.at_level(logging.INFO, logger="seo_agent.flows.reverify"):
        await flow.reverify()
    assert flow.state.outcome == "lab_off" and not [n for n, _ in web.calls if n == "reverify_next"]
    assert "Re-verification skipped: the lab is off" in caplog.text


async def test_git_articles_send_their_lab_recordings_with_the_report(web: FakeWebApp) -> None:
    """D-291: the Git lab check keeps its recordings (D-202 evidence) so the live article can be re-verified."""
    from app.flows.draft_images import DraftImagesFlow

    async def lab(blk: Any) -> dict[str, Any]:
        return {"exit_code": 0, "stdout": "OpenSSH_9"}

    from app.flows.base import Deps
    from app.llm import FakeLlm, MemorySpendStore, UsageLedger
    from app.runs import MemoryRunStore

    web.git_lab_body = '## Check\n\n```bash verify="sandbox"\nssh -V\n```\n'
    flow = DraftImagesFlow()
    flow._deps = Deps(settings=settings(lab_verification_enabled=True), llm=FakeLlm(UsageLedger(MemorySpendStore())), web=web, retriever=MemoryRetriever(hits()), store=MemoryRunStore(), extra={"lab_run": lab})
    flow.state.calendar_id = "22222222-2222-4222-8222-222222222222"
    flow.state.draft_id = "33333333-3333-4333-8333-333333333333"
    await flow.lab()
    [report] = web.git_lab_reports
    assert [(e["via"], e["command"], e["exit_code"]) for e in report["evidence"]] == [("verify", "ssh -V", 0)]


def _golden(*pairs: tuple[str, str | None]) -> dict[str, Any]:
    return {"post": POST, "commands": [{"evidenceId": f"ev_{i}", "mode": "sandbox", "command": c, "expected": e} for i, (c, e) in enumerate(pairs)], "reason": "due"}


async def test_a_passing_command_that_prints_something_else_is_drift_a_warning_not_a_break(web: FakeWebApp, caplog: pytest.LogCaptureFixture) -> None:
    """D-299 (KAN-134): the golden output is the command's latest good output; a difference is a warning with the new output."""
    out = {"cmctl version --client": "Client Version: v1.16.2\n", "helm version --short": "v3.16.0\n", "kubectl version --client": "v1.31\n"}

    async def lab(blk: Any) -> dict[str, Any]:
        return {"exit_code": 0, "stdout": out[blk.command]}

    web.reverify_answers = [_golden(("cmctl version --client", "Client Version: v1.15.0"), ("helm version --short", "v3.16.0  \n\n"), ("kubectl version --client", None))]
    flow = _flow(web, lab)
    with caplog.at_level(logging.INFO, logger="seo_agent.flows.reverify"):
        await flow.reverify()
    [report] = web.reverify_reports
    first, second, third = report["results"]
    assert [r["outcome"] for r in report["results"]] == ["passed", "passed", "passed"]
    assert first["drift"] is True and first["output"] == "Client Version: v1.16.2\n"
    assert "v1.15.0" in first["driftReason"] and "v1.16.2" in first["driftReason"]
    assert "drift" not in second and "drift" not in third  # trailing spaces and blank lines are not a change; no golden: no comparison
    assert flow.state.outcome == "checked" and flow.state.result["drift"] == 1 and flow.state.result["broken_posts"] == []
    assert "`cmctl version --client` still works, but prints something else than its last good output" in caplog.text
    assert "1 prints something else than its last good output" in caplog.text


async def test_drift_uses_the_owner_s_similarity_only_when_it_is_set(web: FakeWebApp) -> None:
    async def lab(blk: Any) -> dict[str, Any]:
        return {"exit_code": 0, "stdout": "pod/web-7d9f ready 12s"}

    web.reverify_answers = [_golden(("kubectl get pod", "pod/web-7d9f ready 10s"))]
    await _flow(web, lab).reverify()
    assert web.reverify_reports[0]["results"][0]["drift"] is True  # unset: exact only
    web.reverify_answers = [_golden(("kubectl get pod", "pod/web-7d9f ready 10s"))]
    web.reverify_reports.clear()
    await _flow(web, lab, lab_expect_similarity=0.9).reverify()
    assert "drift" not in web.reverify_reports[0]["results"][0]


async def test_a_broken_command_is_never_compared(web: FakeWebApp) -> None:
    async def lab(blk: Any) -> dict[str, Any]:
        return {"exit_code": 1, "stderr": "error: unknown flag", "stdout": "other"}

    web.reverify_answers = [_golden(("cmctl x", "ok"))]
    await _flow(web, lab).reverify()
    [r] = web.reverify_reports[0]["results"]
    assert r["outcome"] == "broken" and "drift" not in r
