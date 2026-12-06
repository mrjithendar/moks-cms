"""The three LiteLLM model tiers the specialized agents ask for (Phase 3).

An agent names a tier, never a provider or a model: `cms-primary` (reasoning and writing), `cms-fast` (short structured
analysis) and `cms-vision` (looking at images). Each tier is a LiteLLM alias. Which provider and model answer for it is
set in LiteLLM's Admin UI, by hand (docs/LLM_GATEWAY.md "Models: aliases"); nothing here creates one.

Which alias a call asks for, first match wins:

1. the `model` passed to run_agent for that one execution;
2. SEO_CREW_MODELS {"<crew>.<agent>": "<alias>"} (the same per-agent setting the other crews read);
3. the tier's alias: CMS_MODEL_PRIMARY / CMS_MODEL_FAST / CMS_MODEL_VISION, default the tier's own name.
"""

from __future__ import annotations

from enum import StrEnum
from typing import Any


class ModelAlias(StrEnum):
    PRIMARY = "cms-primary"
    FAST = "cms-fast"
    VISION = "cms-vision"


def tier_alias(tier: ModelAlias, settings: Any) -> str:
    """The LiteLLM alias a tier resolves to in this deployment (CMS_MODEL_* env), the tier's own name when unset."""
    configured = {
        ModelAlias.PRIMARY: getattr(settings, "agent_model_primary", ""),
        ModelAlias.FAST: getattr(settings, "agent_model_fast", ""),
        ModelAlias.VISION: getattr(settings, "agent_model_vision", ""),
    }[tier]
    return str(configured or "").strip() or tier.value


def resolve_alias(ref: str, tier: ModelAlias, settings: Any, override: str | None = None) -> str:
    """The alias one execution of agent `ref` ("<crew>.<agent>") asks LiteLLM for."""
    if override and override.strip():
        return override.strip()
    per_agent = (getattr(settings, "crew_models", None) or {}).get(ref)
    if per_agent:
        return str(per_agent)
    return tier_alias(tier, settings)
