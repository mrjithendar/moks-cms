"""Every agent a built-in crew or the specialized-agent catalogue runs has its own metric label (G-EV-5, Phase 15)."""

from __future__ import annotations

import pytest

from app import metrics
from app.agents.catalogue import AGENTS
from app.crews import optimization, promotion, report, visual
from app.news import crew as news

CREWS = (optimization.CREW, promotion.CREW, report.CREW, visual.CREW, news.CREW)


@pytest.mark.parametrize("crew", CREWS, ids=[c.crew for c in CREWS])
def test_every_crew_agent_has_its_own_label(crew) -> None:
    keys = {a.key for a in crew.agents} | {t.agent for t in crew.tasks}
    assert {k: metrics.agent_label(k) for k in keys} == {k: k for k in keys}


def test_every_specialized_agent_and_crew_has_its_own_label() -> None:
    assert all(metrics.agent_label(k) == k for k in AGENTS)
    assert all(metrics.crew_label(a.crew) == a.crew for a in AGENTS.values())


def test_an_unknown_agent_is_still_bounded() -> None:
    assert metrics.agent_label("made_up_by_a_prompt") == "other"
    assert metrics.agent_label(None) == "agent"
