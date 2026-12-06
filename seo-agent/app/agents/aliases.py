"""The three model tiers the specialized agents ask for (Phase 3, D-175).

An agent names a tier, never a provider or a model: `cms-primary` (reasoning and writing), `cms-fast` (short structured
analysis) and `cms-vision` (looking at images). A tier is a logical role, not a LiteLLM model: it resolves to one of the
LiteLLM aliases the service already uses (owner, 2026-12-06), so no alias has to be added in LiteLLM for the agents.
Which provider and model answer behind an alias is set in LiteLLM (docs/LLM_GATEWAY.md "Models: aliases").

Which alias a call asks for, first match wins:

1. the `model` passed to run_agent for that one execution;
2. SEO_CREW_MODELS {"<crew>.<agent>": "<alias>"} (the same per-agent setting the other crews read);
3. the tier's own setting: CMS_MODEL_PRIMARY / CMS_MODEL_FAST / CMS_MODEL_VISION (empty by default);
4. the service's aliases: primary and vision → LITELLM_MODEL, fast → LITELLM_MODEL_FAST.
"""

from __future__ import annotations

from enum import StrEnum
from typing import Any


class ModelAlias(StrEnum):
    """The tiers, by their logical names."""

    PRIMARY = "cms-primary"
    FAST = "cms-fast"
    VISION = "cms-vision"


def tier_alias(tier: ModelAlias, settings: Any) -> str:
    """The LiteLLM alias a tier resolves to in this deployment: its CMS_MODEL_* setting, else the service's alias."""
    configured = {
        ModelAlias.PRIMARY: getattr(settings, "agent_model_primary", ""),
        ModelAlias.FAST: getattr(settings, "agent_model_fast", ""),
        ModelAlias.VISION: getattr(settings, "agent_model_vision", ""),
    }[tier]
    if str(configured or "").strip():
        return str(configured).strip()
    service = getattr(settings, "llm_model_fast", "") if tier is ModelAlias.FAST else getattr(settings, "llm_model", "")
    return str(service or "").strip() or tier.value


def resolve_alias(ref: str, tier: ModelAlias, settings: Any, override: str | None = None) -> str:
    """The alias one execution of agent `ref` ("<crew>.<agent>") asks LiteLLM for."""
    if override and override.strip():
        return override.strip()
    per_agent = (getattr(settings, "crew_models", None) or {}).get(ref)
    if per_agent:
        return str(per_agent)
    return tier_alias(tier, settings)
