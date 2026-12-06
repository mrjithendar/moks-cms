"""Specialized agents in three logical crews (Phase 3): see catalogue.py (who they are), schemas.py (their input and
output), aliases.py (the LiteLLM model tiers) and runner.py (how one runs). Workflows call `run_agent`."""

from .aliases import ModelAlias, resolve_alias, tier_alias
from .catalogue import AGENTS, CREWS, EDITORIAL, PERFORMANCE, VISUAL, AgentSpec, CrewSpec, UnknownAgent, crew_agents, get_agent
from .runner import AgentBudgetExceeded, AgentDeps, AgentError, AgentResult, ExecutionMetadata, run_agent

__all__ = [
    "AGENTS",
    "CREWS",
    "EDITORIAL",
    "PERFORMANCE",
    "VISUAL",
    "AgentBudgetExceeded",
    "AgentDeps",
    "AgentError",
    "AgentResult",
    "AgentSpec",
    "CrewSpec",
    "ExecutionMetadata",
    "ModelAlias",
    "UnknownAgent",
    "crew_agents",
    "get_agent",
    "resolve_alias",
    "run_agent",
    "tier_alias",
]
