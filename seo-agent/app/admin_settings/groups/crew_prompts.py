"""Settings group "Crew prompt review": the optional stage before every crew (app/crews/prompt_review.py, D-116).

Nothing here picks a model: the field is empty, and the stage off, until an admin names a LiteLLM alias.
"""

from __future__ import annotations

from ...config import ALIAS_RE
from ..registry import Field, Group

GROUP = Group(
    id="crew-prompts",
    title="Crew prompt review",
    description="Before a built-in or custom crew starts, one model call reads its tasks and adds notes that make them clearer. The tasks themselves are not rewritten. It costs one more model call per crew run.",
    fields=(
        Field(
            "CREW_PROMPT_REVIEW_MODEL",
            "crew_prompt_review_model",
            "Prompt review model",
            "A LiteLLM model alias, such as one that points at an OpenAI model. Add it in LiteLLM and allow it for the agent's key first. Empty: no review.",
            "text",
            pattern=ALIAS_RE,
        ),
    ),
)
