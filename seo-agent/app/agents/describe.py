"""The three crews and seven agents as the admin's AI & automation → Agents shows them (GET /agents, D-183).

Read-only: who each agent is (role, goal, responsibilities), what it may use (read-only tools, model tier and the
LiteLLM alias it resolves to here, and where that alias comes from), its limits (time-out, retries, output tokens),
its input and output schemas, and its skills (the YAML's, an admin's changes, see app/skill_registry). Execution
history, errors, tokens and cost are the web app's reads of the seo_agent_executions table, not here. Nothing in this
module or in the admin changes an agent's definition: that is code (app/agents/catalogue.py), reviewed in a PR.
"""

from __future__ import annotations

from typing import Any

from .aliases import tier_alias
from .catalogue import AGENTS, CREWS, AgentSpec
from .runner import _max_tokens, agent_retries, agent_timeout


def alias_source(spec: AgentSpec, settings: Any) -> str:
    """Where this agent's alias comes from: SEO_CREW_MODELS (one agent), CMS_MODEL_* (the tier) or the service default."""
    if (getattr(settings, "crew_models", None) or {}).get(spec.ref):
        return "SEO_CREW_MODELS"
    attr = {"cms-primary": "agent_model_primary", "cms-fast": "agent_model_fast", "cms-vision": "agent_model_vision"}[spec.tier.value]
    if str(getattr(settings, attr, "") or "").strip():
        return f"CMS_MODEL_{spec.tier.value.removeprefix('cms-').upper()}"
    return "LITELLM_MODEL_FAST" if spec.tier.value == "cms-fast" else "LITELLM_MODEL"


def agent_entry(spec: AgentSpec, settings: Any) -> dict[str, Any]:
    from .aliases import resolve_alias

    return {
        "ref": spec.ref,
        "key": spec.key,
        "crew": spec.crew,
        "name": spec.name,
        "role": spec.role,
        "goal": spec.goal,
        "responsibilities": list(spec.responsibilities),
        "tools": list(spec.tools),
        "mode": spec.mode,
        "tier": spec.tier.value,
        "tier_alias": tier_alias(spec.tier, settings),
        "model_alias": resolve_alias(spec.ref, spec.tier, settings),
        "alias_source": alias_source(spec, settings),
        "timeout_s": agent_timeout(spec, settings),
        "retries": agent_retries(spec, settings),
        "max_tokens": _max_tokens(spec, settings),
        "prompt_version": spec.prompt_version,
        "input_model": spec.input_model.__name__,
        "output_model": spec.output_model.__name__,
        "input_schema": spec.input_model.model_json_schema(),
        "output_schema": spec.output_model.model_json_schema(),
    }


async def describe(settings: Any, registry: Any = None) -> dict[str, Any]:
    """{crews: [...], agents: [...]} with each agent's skills when the skill registry is there."""
    overrides = None
    if registry is not None:
        try:
            overrides = await registry._overrides()
        except Exception:
            overrides = None
    agents = []
    for spec in AGENTS.values():
        e = agent_entry(spec, settings)
        if registry is not None:
            try:
                e["skills"] = await registry.agent_view(spec.ref, overrides)
            except Exception as ex:  # the page still shows the agent; the skills panel says why it is empty
                e["skills"] = {"agent": spec.ref, "error": f"{type(ex).__name__}: {str(ex)[:200]}"}
        agents.append(e)
    return {
        "crews": [{"key": c.key, "name": c.name, "description": c.description, "agents": [AGENTS[k].ref for k in c.agents]} for c in CREWS.values()],
        "agents": agents,
        "skills_available": registry is not None and overrides is not None,
    }
