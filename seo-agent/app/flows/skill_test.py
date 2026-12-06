"""skill_test_flow: one agent, one registry skill, an input the admin typed (the Skills page's Test, D-183).

An admin picks a skill and one of the seven agents (app/agents) on AI & automation → Skills, writes the agent's input
(validated against the agent's own input model), and runs that agent once with the skill added for this run only
(app/skill_registry FORCED), even while the skill is deactivated or not assigned to the agent. Nothing is saved: no
assignment, no activation change, no topic, draft or calendar entry; the agent's output stays on this run
(outputs.result) for the admin to read, with what the agent was given (skills, model, tokens, cost).

What a test run does and does not do:
- It runs the agent through run_agent with the same tier, time-out, retries, budget guard, run history, transcripts and
  execution record as any workflow, and records the registry's crew_skill_executions rows.
- It does not change the skill: the text comes from the package files in the image like every run (the integrity
  check applies). No one can edit a skill's text or code from the admin.
- Only a person in the admin starts one (MANUAL_ONLY): never a schedule, a flow or MCP.

One test run per skill at a time (the lock target is the skill).
"""

from __future__ import annotations

import json
import logging
from typing import Any, ClassVar

from crewai.flow import persist, start
from pydantic import Field, model_validator

from ..agents import AgentBudgetExceeded, AgentDeps, UnknownAgent, get_agent, run_agent
from ..runs import INSTANCE_ONLY
from ..skill_registry import registry as skill_registry
from ..state import RunState, _In
from .base import SeoFlow
from .crew_test import _cut

log = logging.getLogger("seo_agent.flows")

SKILL_NAME = r"^[a-z0-9]+(?:-[a-z0-9]+)*$"  # app/skill_registry/package.py NAME_RE


class SkillTestInput(_In):
    skill: str = Field(max_length=64, pattern=SKILL_NAME)
    agent: str = Field(min_length=1, max_length=80)  # "<crew>.<agent>" (or the agent's key)
    input: dict[str, Any] = Field(default_factory=dict)
    note: str | None = Field(default=None, max_length=500)

    @model_validator(mode="after")
    def _fits(self) -> SkillTestInput:
        try:
            spec = get_agent(self.agent)
        except UnknownAgent as e:
            raise ValueError(f"unknown agent {self.agent}") from e
        self.agent = spec.ref
        agent_input(spec, self.input)  # a ValidationError is a ValueError: 422 before a run exists
        return self


def agent_input(spec: Any, data: dict[str, Any]) -> Any:
    """The typed input as JSON gives it (so an image's bytes arrive as base64, as the API sends them)."""
    return spec.input_model.model_validate_json(json.dumps(data))


class SkillTestState(RunState):
    skill: str = ""
    agent: str = ""
    input: dict[str, Any] = Field(default_factory=dict)
    note: str | None = None
    preview: dict[str, Any] = Field(default_factory=dict)
    loaded: bool = False
    result: dict[str, Any] = Field(default_factory=dict)


@persist(INSTANCE_ONLY)
class SkillTestFlow(SeoFlow[SkillTestState]):
    FLOW: ClassVar[str] = "skill_test_flow"

    @start()
    async def test(self) -> None:
        s = self.state
        reg = skill_registry.runtime()
        async with self.step("preview"):
            try:
                p = await reg.preview(s.skill, s.agent)
            except (skill_registry.UnknownSkill, skill_registry.AssignmentError, KeyError) as e:
                s.errors.append(f"cannot test {s.skill} on {s.agent}: {e}")
                s.outcome = "failed"
                log.warning(s.errors[-1], extra={"event": "skill_test_refused", "skill": s.skill, "agent": s.agent})
                return
            s.preview = {k: p.get(k) for k in ("skill", "agent", "version", "assigned", "decision", "chars", "issues")}
            if not p.get("valid"):
                s.errors.append(f"{s.skill} is not installed: {'; '.join(i.get('message', '') for i in p.get('issues') or []) or 'it did not load'}")
                s.outcome = "failed"
                log.warning(s.errors[-1], extra={"event": "skill_test_invalid", "skill": s.skill})
                return
            log.info(
                f"Testing {s.skill}@{p.get('version')} on {s.agent}"
                + ("" if p.get("assigned") else " (not assigned to it: added for this run only)")
                + f". Right now the agent's runs {'load' if (p.get('decision') or {}).get('status') == 'loaded' else 'do not load'} it"
                + (f" ({(p.get('decision') or {}).get('reason')})" if (p.get("decision") or {}).get("reason") else "")
                + ". A test run saves nothing",
                extra={"event": "skill_test_start", "skill": s.skill, "agent": s.agent},
            )
        spec = get_agent(s.agent)
        token = skill_registry.FORCED.set(((spec.ref, s.skill),))
        try:
            async with self.step(f"agent_{spec.key}"):
                d = self.deps
                deps = AgentDeps(settings=d.settings, llm=d.llm, web=d.web, retriever=d.retriever, sleep=d.sleep)
                try:
                    r = await run_agent(spec.ref, agent_input(spec, s.input), deps)
                except AgentBudgetExceeded as e:
                    s.add_cost(e.metadata.cost_usd, e.metadata.total_tokens)
                    s.result = {"status": "budget", "metadata": e.metadata.model_dump()}
                    s.errors.append(f"budget: {e.detail}")
                    s.outcome = "paused_budget"
                    return
                m = r.metadata
                s.add_cost(m.cost_usd, m.total_tokens)
                s.loaded = any(x.startswith(f"{s.skill}@") for x in m.skills)
                s.result = _cut(
                    {
                        "status": r.status,
                        "output": r.output.model_dump(mode="json") if r.output is not None else None,
                        "error": r.error.model_dump() if r.error is not None else None,
                        "metadata": m.model_dump(),
                    }
                )
                if r.ok and s.loaded:
                    s.outcome = "done"
                elif r.ok:
                    s.outcome = "incomplete"
                    s.errors.append(f"the agent ran without {s.skill}: see the run's skill decisions (files changed, a requirement missing, or the per-agent limit)")
                else:
                    s.outcome = "failed"
                    s.errors.append(f"the agent failed: {r.error.code if r.error else 'no result'}: {r.error.message if r.error else ''}")
                log.info(
                    f"Test result: agent {r.status}; {s.skill} {'was' if s.loaded else 'was NOT'} in its instructions"
                    + (f"; error {r.error.code}" if r.error else "")
                    + f"; {m.total_tokens:,} tokens, ${m.cost_usd:.4f}. See Outputs",
                    extra={"event": "skill_test_result", "skill": s.skill, "agent": s.agent, "loaded": s.loaded, "status": r.status},
                )
        finally:
            skill_registry.FORCED.reset(token)
