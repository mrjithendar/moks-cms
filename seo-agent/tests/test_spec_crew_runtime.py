"""Crews made in the admin or in crewconfig (spec crews) at run time: their objective and their skills.

A spec crew runs as `custom_<key>` (metrics, logs, the run's crew name), but its skills name its agents by its key
(`<key>.<agent>`, `<key>.*`), as they do in the admin and in crewconfig/skills. Its objective (the catalogue row's,
served inside the spec by GET /custom-crews) is one line in every agent's system prompt.
"""

from __future__ import annotations

from typing import Any

from app.crews import config as crew_config
from app.crews import custom as cc
from app.index import MemoryRetriever
from app.llm import FakeLlm, MemorySpendStore, UsageLedger
from tests.conftest import FakeWebApp, hits, settings

SPEC: dict[str, Any] = {
    "key": "postmortem",
    "label": "Postmortem",
    "inputs": ["notes"],
    "agents": [
        {"key": "investigator", "role": "Investigator", "goal": "Order the facts.", "backstory": "Careful.", "tools": []},
        {"key": "writer", "role": "Writer", "goal": "Write it.", "backstory": "Plain.", "tools": []},
    ],
    "tasks": [
        {"key": "timeline", "agent": "investigator", "label": "Timeline", "instructions": "Order {notes}.", "expected_output": "A timeline."},
        {"key": "write", "agent": "writer", "label": "Write", "instructions": "Write the postmortem.", "expected_output": "MDX."},
    ],
}
FINAL = ["Thought: I now know the final answer\nFinal Answer: the timeline", "Thought: I now know the final answer\nFinal Answer: the article"]


def skill(name: str, agents: list[str]) -> dict[str, Any]:
    return {"name": name, "description": f"{name} description", "instructions": f"{name.upper()}-INSTRUCTIONS", "agents": agents, "tags": [], "version": 1}


async def run(spec: dict[str, Any], web: FakeWebApp) -> tuple[Any, FakeLlm]:
    llm = FakeLlm(UsageLedger(MemorySpendStore()))
    llm.queue("custom.postmortem", *FINAL)
    out = await cc.run_custom_crew(cc.validate_crew(spec), {"notes": "the pod restarted"}, settings=settings(), llm=llm, web=web, retriever=MemoryRetriever(hits()))
    return out, llm


def systems(llm: FakeLlm) -> dict[str, str]:
    return {str(c.agent): "\n".join(c.cached_system) for c in llm.calls}


async def test_skills_name_a_spec_crews_agents_by_its_key() -> None:
    web = FakeWebApp(skills=[skill("timeline-rules", ["postmortem.investigator"]), skill("whole-crew", ["postmortem.*"]), skill("by-run-name", ["custom_postmortem.writer"]), skill("other-crew", ["editorial.writer"])])
    out, llm = await run(SPEC, web)
    assert out.status == "completed"
    s = systems(llm)
    assert '<skill name="timeline-rules">' in s["investigator"] and '<skill name="timeline-rules">' not in s["writer"]
    assert '<skill name="whole-crew">' in s["investigator"] and '<skill name="whole-crew">' in s["writer"]
    assert all('<skill name="by-run-name">' not in x and '<skill name="other-crew">' not in x for x in s.values())
    assert out.skills == {"investigator": ["timeline-rules@v1", "whole-crew@v1"], "writer": ["whole-crew@v1"]}


async def test_a_spec_crews_objective_is_one_line_in_every_agents_system_prompt() -> None:
    _, llm = await run({**SPEC, "objective": "Explain what failed\nand what changed."}, FakeWebApp())
    assert all("Crew objective: Explain what failed and what changed." in x for x in systems(llm).values())
    _, llm = await run(SPEC, FakeWebApp())
    assert all("Crew objective" not in x for x in systems(llm).values())


def test_an_empty_objective_is_left_out_of_the_spec_it_dumps() -> None:
    # Specs the web app stores and compares (POST /custom/validate) look as they did before objectives existed.
    assert "objective" not in cc.validate_crew(SPEC).model_dump()
    assert cc.validate_crew({**SPEC, "objective": "Be precise."}).model_dump()["objective"] == "Be precise."
    assert cc.validate_crew({**SPEC, "objective": "x" * 1500}).objective
    try:
        cc.validate_crew({**SPEC, "objective": "x" * 1501})
    except cc.SpecError as e:
        assert any("objective" in i for i in e.issues)
    else:
        raise AssertionError("a 1,501-character objective was accepted")


def test_a_code_crew_run_as_a_flow_step_keeps_its_objective() -> None:
    eff = crew_config.Effective(crew_config.registry()["report"], objective="Weekly numbers.")
    spec = cc.validate_crew(cc.materialize(eff), code_crew=True)
    assert spec.objective == "Weekly numbers." and all(a.objective == "Weekly numbers." for a in cc.agent_defs(spec))
    assert "objective" not in cc.materialize(crew_config.Effective(crew_config.registry()["report"]))
