"""Phase 38 (KAN-217, D-434): articles written from a Lab experiment's evidence.

The brief's `labExperiment` (src/lib/lab-experiments/article/evidence.ts) is the only source of measured figures. These
tests use a fixture evidence document (a simulated run): nothing here reaches a cloud account.
"""

from __future__ import annotations

from typing import Any

from app.flows import experiment_evidence as xe
from app.flows.draft_topic import writer_input
from app.flows.writing import support_text, writing_issues
from tests.test_research_drafting import CAL, DRAFT, INPUTS, Agents, BriefWeb, container, research_output, settle_all, stored_brief, writer_output

PR = "https://github.com/mrjithendar/moks-lab/pull/7"


def evidence(**over: Any) -> dict[str, Any]:
    return {
        "version": "lab-article-evidence/v1",
        "status": "ready",
        "experimentId": "py-vs-go-lambda",
        "title": "Python versus Go on Lambda",
        "runId": "r1",
        "summaryId": "s1",
        "mode": "live",
        "digest": "d" * 64,
        "blockers": [],
        "scope": ["Region eu-west-1, arm64, concurrency 1.", "Memory sizes measured: 128, 512 MB. Payloads: small."],
        "facts": [
            {"ref": "exp:s1:go-512-small-warm:billedMs", "claim": "Measured in the Lab (Go, 512 MB, payload small, warm start): median billed duration 2 ms, mean 2.4 ms, from 200 samples.", "evidence": "n=200, p50=2 ms"},
            {"ref": "exp:s1:py-512-small-warm:billedMs", "claim": "Measured in the Lab (Python, 512 MB, payload small, warm start): median billed duration 9 ms, mean 9.6 ms, from 200 samples.", "evidence": "n=200, p50=9 ms"},
            {"ref": "exp:s1:cmp-512-small-warm", "claim": "At 512 MB, small payload, warm start, Go's mean billed duration was 7.2 ms lower than Python's.", "evidence": "Go minus Python -7.2 ms, 95 % CI -7.9 to -6.5 ms."},
            {"ref": "exp:s1:spend", "claim": "Measured spend for the whole experiment: 0.0123 USD, from 3 billing lines.", "evidence": "3 lines, 0.0123 USD"},
        ],
        "projections": [{"ref": "exp:s1:est-go-512-small", "claim": "Projected (an estimate, not a measurement): about 0.87 USD per million warm requests for Go at 512 MB, payload small.", "evidence": "Price list 2026-12-01."}],
        "inconclusive": ["At 128 MB, small payload, cold start, the difference is inconclusive."],
        "methodology": ["Each runtime ran the same handler."],
        "limitations": ["One region only."],
        "charts": [{"assetId": "a1", "caption": "Billed duration by memory size", "altText": "Bar chart", "contentType": "image/svg+xml"}],
        "cost": {"measuredUsd": 0.0123, "billingLines": 3, "reconciled": True, "basis": "Price list 2026-12-01", "note": ""},
        "teardown": {"verifiedAt": "2026-12-17T08:00:00Z", "residualResources": 0},
        "reproduction": {"command": "./reproduce.sh", "publication": {"status": "merged", "prUrl": PR, "mergeSha": "abc"}},
        **over,
    }


GOOD = (
    "At 512 MB with a small payload and a warm start, Go was faster than Python: Go's median billed duration was 2 ms and Python's median billed duration was 9 ms.\n\n"
    "## Results\n\nThe estimated cost is about 0.87 USD per million warm requests for Go at 512 MB. At 128 MB the cold-start difference is inconclusive.\n\n"
    "## How we tested this\n\nEach runtime ran the same handler in one region.\n\n"
    "## Reproduce this experiment\n\nRun the published bundle with its reproduce script.\n\n"
    "## Limitations\n\nOne region only."
)


def codes(body: str, ev: dict[str, Any]) -> list[str]:
    return [i.code for i in xe.experiment_issues(body, ev)]


def test_the_writer_gets_the_measured_facts_first_the_projection_labelled_and_the_bundle_as_a_source() -> None:
    w = writer_input({"title": "Python versus Go on Lambda"}, stored_brief(), [], experiment=evidence())
    assert w.facts[0].claim.startswith("Measured in the Lab (Go, 512 MB") and w.facts[0].source_url == PR
    assert any(f.claim.startswith("Projected (an estimate") for f in w.facts)
    assert PR in [s.url for s in w.sources]
    assert "How we tested this" in w.notes and "Reproduce this experiment" in w.notes and "inconclusive" in w.notes.lower() and "estimate" in w.notes


def test_without_a_published_bundle_the_facts_have_no_source_and_no_source_is_invented() -> None:
    ev = evidence(reproduction={"command": "./reproduce.sh", "publication": None})
    w = writer_input({"title": "x"}, stored_brief(), [], experiment=ev)
    assert w.facts[0].source_url == "" and all("moks-lab" not in s.url for s in w.sources)


def test_a_good_draft_passes_every_experiment_check() -> None:
    assert codes(GOOD, evidence()) == []


def test_a_fabricated_number_is_flagged_by_the_number_check_with_the_evidence_as_support() -> None:
    ev = evidence()
    support = support_text(stored_brief(), [], xe.experiment_support(ev))
    body = GOOD.replace("One region only.", "One region only. Go cold starts took 41 ms on average.")
    issues = writing_issues(body, support=support, author_notes="", focus_keyword="", exempt="", recorded=False, section=False, sources=[])
    assert [i.code for i in issues if i.code == "number"] == ["number"] and "41 ms" in next(i.claim for i in issues if i.code == "number")
    assert not [i for i in writing_issues(GOOD, support=support, author_notes="", focus_keyword="", exempt="", recorded=False, section=False, sources=[]) if i.code == "number"]


def test_a_projection_written_as_measured_is_flagged() -> None:
    body = GOOD.replace("The estimated cost is about 0.87 USD", "It costs 0.87 USD")
    assert codes(body, evidence()) == ["lab_projection"]


def test_a_winner_without_a_conclusive_comparison_or_without_its_configuration_is_flagged() -> None:
    inconclusive = evidence(facts=[f for f in evidence()["facts"] if ":cmp-" not in f["ref"]])
    assert codes(GOOD, inconclusive) == ["lab_comparison"]
    unscoped = GOOD.replace("At 512 MB with a small payload and a warm start, Go was faster than Python", "Go is faster than Python")
    assert codes(unscoped, evidence()) == ["lab_comparison"]


def test_missing_sections_and_an_unstated_simulation_are_flagged() -> None:
    body = GOOD.split("## How we tested this")[0]
    assert codes(body, evidence(mode="simulated")) == ["lab_section", "lab_section", "lab_section", "lab_simulated"]
    assert codes(GOOD.replace("Each runtime", "In a simulated run, each runtime"), evidence(mode="simulated")) == []
    # A section rewrite is not asked for the whole article's sections.
    assert [i.code for i in xe.experiment_issues(body, evidence(), whole=False)] == []


def test_evidence_checks_left_after_the_last_attempt_block_the_draft() -> None:
    flags = xe.lab_flags([{"kind": "unsupported", "severity": "warning", "check": "writing:number"}, {"kind": "editor_note", "severity": "warning", "check": "writing:filler"}])
    assert [f["severity"] for f in flags] == ["error", "warning"]


class LabWeb(BriefWeb):
    def __init__(self, ev: dict[str, Any], **kw: Any):
        super().__init__(**kw)
        self.ev = ev

    async def calendar_brief(self, calendar_id: str) -> dict[str, Any]:
        return {**(await super().calendar_brief(calendar_id)), "labExperiment": self.ev}


async def test_blocked_or_disabled_evidence_writes_nothing() -> None:
    for ev in (evidence(status="blocked", blockers=["2 cloud resource(s) of this experiment are not deleted: cleanup is not verified."]), evidence(status="disabled", blockers=["Cloud-backed drafting is switched off"])):
        web = LabWeb(ev)
        agents = Agents(researcher=[research_output()], writer=[])
        c = container(web, agents)
        await c.runner.kickoff("content_research_agent_flow", INPUTS, triggered_by="manual")
        runs = await settle_all(c, 2)
        draft = runs["draft_topic_flow"]
        assert draft["status"] == "failed" and [a for a, *_ in agents.calls] == ["researcher"]
        status = [args for n, args in web.calls if n == "status"][-1]
        assert status[1] == "generation_failed" and "lab experiment py-vs-go-lambda" in status[2]
        assert "publish" not in [n for n, _ in web.calls]


async def test_a_ready_experiment_draft_keeps_its_evidence_reference_and_is_never_published() -> None:
    web = LabWeb(evidence())
    out = writer_output(body_mdx=GOOD, source_references=[*writer_output().source_references, *[]])
    agents = Agents(researcher=[research_output()], writer=[out])
    c = container(web, agents)
    await c.runner.kickoff("content_research_agent_flow", INPUTS, triggered_by="manual")
    await settle_all(c, 3)
    saved = web.drafts[DRAFT]["document"]
    assert saved["lab_experiment"] == {"experimentId": "py-vs-go-lambda", "runId": "r1", "summaryId": "s1", "digest": "d" * 64, "mode": "live"}
    assert not [f for f in saved.get("fact_check_flags") or [] if str(f.get("check") or "").startswith("writing:lab_")]
    assert "publish" not in [n for n, _ in web.calls] and CAL
