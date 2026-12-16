"""Structured output of the news desk's topic labeller (Claude's labels when the topic classifier has no model yet or
is unsure). D-365 removed the News Desk crew's draft, fact sheet, fact check and image schemas with the crew."""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class _M(BaseModel):
    model_config = ConfigDict(extra="ignore")


class TopicLabel(_M):
    i: int = Field(ge=0, le=999)
    topics: list[str] = Field(default_factory=list, max_length=3)


class TopicLabels(_M):
    """Claude's topic labels (bootstrap and low-confidence fallback).

    Typed items, never `dict[str, Any]`: structured outputs send a strict schema, where a free-form object becomes
    `{"properties": {}, "additionalProperties": false}`, so the model can only answer `{}`. Until 2026-11-24 every item
    came back empty, no label was ever stored and the topic classifier never trained (tests/test_structured_schemas.py).
    """

    items: list[TopicLabel] = Field(default_factory=list, max_length=50)
