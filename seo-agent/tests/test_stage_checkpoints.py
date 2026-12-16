"""KAN-177 (D-391): stage checkpoints and "Resume from failed stage" for research-first drafting.

A complete research brief is a checkpoint: (calendar item, stage "research", hash of the research inputs) → the stored
brief. A resumed run (`resume: true`, the Calendar's "Resume from failed stage") asks the web app for that checkpoint
and, when the inputs are unchanged, goes straight to draft_topic_flow with the stored brief: no researcher call, no
model spend. Changed inputs, or no checkpoint, mean a normal research run.

Mocked vs live, so nobody mistakes a pass here for a live check:
- MOCKED: the web app (FakeWebApp in tests/conftest.py, which mirrors the checkpoint callbacks of moks-cms
  src/lib/editorial/checkpoints.ts), moks-rag and the agents (`run_agent` injected, as in test_research_drafting.py).
- REAL: the research and drafting flows, the workflow engine's event trigger between them, the run store and runner.
- The web app's checkpoint table and its rules (concurrent resume, a brief no longer complete) are tested in moks-cms
  tests/flow-checkpoints.test.ts.
"""

from __future__ import annotations

from typing import Any

from app import metrics
from app.flows.checkpoints import VOLATILE_BRIEF_KEYS, research_inputs_hash
from tests.test_research_drafting import CAL, INPUTS, Agents, BriefWeb, FakeRag, container, research_output, settle_all, writer_output


def researcher_calls(agents: Agents) -> int:
    return sum(1 for name, _p, _t in agents.calls if name == "researcher")


def counter(stage: str, result: str) -> float:
    return metrics.STAGE_CHECKPOINTS.labels(flow="content_research_agent_flow", stage=stage, result=result)._value.get()


class RetitledWeb(BriefWeb):
    """A brief the person can change between the failed run and the resume."""

    title = "Rotating cert-manager certificates"

    async def calendar_brief(self, calendar_id: str) -> dict[str, Any]:
        return {**(await super().calendar_brief(calendar_id)), "title": self.title}


async def research_then_failed_draft(web: BriefWeb, agents: Agents) -> tuple[Any, dict[str, dict[str, Any]]]:
    """Research completes, then the drafting run dies (its pod is lost mid-write): the item is left failed."""
    c = container(web, agents, FakeRag())
    await c.runner.kickoff("content_research_agent_flow", INPUTS, triggered_by="manual")
    runs = await settle_all(c, 2)
    assert runs["content_research_agent_flow"]["outputs"]["outcome"] == "research_complete"
    assert runs["draft_topic_flow"]["status"] == "failed"
    return c, runs


async def test_resume_after_a_failed_draft_reuses_the_research_with_no_new_researcher_call() -> None:
    """Acceptance: kill a drafting run after research; resume reuses the research with zero new research LLM calls."""
    web = BriefWeb()
    agents = Agents(researcher=[research_output()], writer=[RuntimeError("pod lost while writing"), writer_output()])
    c, first = await research_then_failed_draft(web, agents)
    stored = next(iter(web.research_rows.values()))
    # The complete brief was recorded as the research stage's checkpoint, keyed by the item and its inputs hash.
    [cp] = web.checkpoints.values()
    assert (cp["lineage"], cp["stage"], cp["outputRef"]["researchId"]) == (f"calendar:{CAL}", "research", stored["id"])
    assert cp["runId"] == first["content_research_agent_flow"]["run_id"] and len(cp["inputsHash"]) == 64
    reused_before = counter("research", "reused")

    await c.runner.kickoff("content_research_agent_flow", {**INPUTS, "resume": True}, triggered_by="manual")
    runs = sorted(c.store.rows.values(), key=lambda r: r["started_at"])
    await settle_all(c, 4)
    runs = sorted(c.store.rows.values(), key=lambda r: (r["started_at"], r["run_number"]))
    resumed = [r for r in runs if r["flow_name"] == "content_research_agent_flow"][-1]
    redraft = [r for r in runs if r["flow_name"] == "draft_topic_flow"][-1]

    assert researcher_calls(agents) == 1  # the researcher ran once, for the first run only
    assert resumed["status"] == "succeeded" and resumed["outputs"]["outcome"] == "research_complete"
    assert resumed["outputs"]["result"]["research_id"] == stored["id"] and resumed["outputs"]["result"]["reused"] is True
    assert resumed["tokens"] == 0 and resumed["cost_usd"] == 0  # no model spend for the reused stage
    assert [n for n, _ in web.calls].count("save_research") == 1  # nothing stored again
    # The drafting run that follows writes from exactly the stored brief and finishes.
    assert redraft["trigger_run_id"] == resumed["run_id"] and redraft["inputs"]["research_id"] == stored["id"]
    assert redraft["status"] == "succeeded" and redraft["outputs"]["outcome"] == "draft_ready"
    assert counter("research", "reused") == reused_before + 1
    assert web.checkpoints[next(iter(web.checkpoints))]["reusedCount"] == 1


async def test_resume_with_changed_inputs_researches_again_and_never_reuses_the_old_brief() -> None:
    web = RetitledWeb()
    agents = Agents(researcher=[research_output(), research_output()], writer=[RuntimeError("pod lost"), writer_output()])
    c, _ = await research_then_failed_draft(web, agents)
    web.title = "Rotating cert-manager certificates on EKS"  # the person changed the brief after the failure
    changed_before = counter("research", "inputs_changed")
    await c.runner.kickoff("content_research_agent_flow", {**INPUTS, "resume": True}, triggered_by="manual")
    await settle_all(c, 4)
    resumed = sorted((r for r in c.store.rows.values() if r["flow_name"] == "content_research_agent_flow"), key=lambda r: r["run_number"])[-1]
    assert researcher_calls(agents) == 2
    assert resumed["outputs"]["outcome"] == "research_complete" and not resumed["outputs"]["result"].get("reused")
    assert resumed["outputs"]["checkpoint"] == {"stage": "research", "reused": False, "reason": "inputs_changed"}
    assert counter("research", "inputs_changed") == changed_before + 1
    assert len(web.checkpoints) == 2  # the new brief is a checkpoint of its own inputs


async def test_resume_with_different_feedback_does_not_reuse() -> None:
    web = BriefWeb()
    agents = Agents(researcher=[research_output(), research_output()], writer=[RuntimeError("pod lost"), writer_output()])
    c, _ = await research_then_failed_draft(web, agents)
    await c.runner.kickoff("content_research_agent_flow", {**INPUTS, "resume": True, "notes": "Use the official docs only."}, triggered_by="manual")
    await settle_all(c, 4)
    assert researcher_calls(agents) == 2


async def test_resume_without_a_checkpoint_researches_and_a_normal_run_never_looks_one_up() -> None:
    web = BriefWeb()
    agents = Agents(researcher=[research_output(), research_output()], writer=[writer_output(), writer_output()])
    c = container(web, agents, FakeRag())
    await c.runner.kickoff("content_research_agent_flow", {**INPUTS, "resume": True}, triggered_by="manual")
    runs = await settle_all(c, 2)
    assert runs["content_research_agent_flow"]["outputs"]["checkpoint"] == {"stage": "research", "reused": False, "reason": "no_checkpoint"}
    assert researcher_calls(agents) == 1
    # "Generate draft" and Improve (no resume) always research afresh, even with a matching checkpoint.
    before = len(web.calls)
    c2 = container(web, agents, FakeRag())
    await c2.runner.kickoff("content_research_agent_flow", INPUTS, triggered_by="manual")
    await settle_all(c2, 2)
    assert researcher_calls(agents) == 2
    assert "reuse_checkpoint" not in [n for n, _ in web.calls[before:]]


async def test_a_brief_the_web_app_downgraded_to_insufficient_is_no_checkpoint() -> None:
    web = BriefWeb(research_min_sources=5)
    agents = Agents(researcher=[research_output()])
    c = container(web, agents, FakeRag())
    await c.runner.kickoff("content_research_agent_flow", INPUTS, triggered_by="manual")
    await settle_all(c, 1)
    assert web.checkpoints == {}


def test_the_inputs_hash_is_stable_and_covers_what_the_researcher_reads() -> None:
    brief = {"title": "T", "outline": ["A", "B"], "sources": [{"url": "https://x.test/a"}], "researchRules": {"webSearch": True}}
    h = research_inputs_hash(brief, None, None, lab_research=False)
    assert h == research_inputs_hash(dict(reversed(list(brief.items()))), None, None, lab_research=False)  # key order
    assert len(h) == 64 and all(ch in "0123456789abcdef" for ch in h)
    # Comments, image plans and the deferral flag are not research inputs; feedback and notes travel as their own fields.
    assert {"reviewComments", "images", "writingDeferred"} <= VOLATILE_BRIEF_KEYS
    assert h == research_inputs_hash({**brief, "reviewComments": [{"text": "x"}], "writingDeferred": True}, None, None, lab_research=False)
    for other in (
        research_inputs_hash({**brief, "title": "T2"}, None, None, lab_research=False),
        research_inputs_hash({**brief, "outline": ["B", "A"]}, None, None, lab_research=False),
        research_inputs_hash({**brief, "researchRules": {"webSearch": False}}, None, None, lab_research=False),
        research_inputs_hash(brief, "Add a section.", None, lab_research=False),
        research_inputs_hash(brief, None, "Notes.", lab_research=False),
        research_inputs_hash(brief, None, None, lab_research=True),
    ):
        assert other != h
