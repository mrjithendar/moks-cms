"""x_topic_spikes_flow (D-140): daily X API post counts per configured topic, with detailed run logs.

The web app (moks-cms src/lib/seo-intel/x-topics-callbacks.ts) holds X_BEARER_TOKEN and queries X API one topic at a
time; this flow orchestrates plan → check → finish and writes detailed per-topic logs to CrewAI run history.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Any

import pytest

from app.flows import CRON_FLOWS, FLOW_INFO, MCP_KICKOFF_ALLOWLIST, SPECS, check_kickoff
from app.main import memory_container
from app.runs import RunError
from app.webapp import QUIET_PATHS, WebAppError
from tests.conftest import FakeWebApp, settings

TOPICS = [
    {"label": "Kubernetes & EKS", "query": "kubernetes OR eks -is:retweet lang:en"},
    {"label": "MCP & AI Agents", "query": '"Model Context Protocol" -is:retweet lang:en'},
    {"label": "Terraform & OpenTofu", "query": "terraform OR opentofu -is:retweet lang:en"},
]


@dataclass
class XTopicsWeb(FakeWebApp):
    enabled: bool = True
    configured: bool = True
    token_source: str | None = "admin"
    topics: list[dict[str, str]] = field(default_factory=lambda: [dict(t) for t in TOPICS])
    spike_ratio: float | None = 2.0
    min_posts: int | None = 25
    monthly_cap: int | None = 500
    used_this_month: int = 10
    # label → Exception or override dict
    answers: dict[str, Any] = field(default_factory=dict)
    checked: list[tuple[str, str]] = field(default_factory=list)
    finished: list[dict[str, Any]] = field(default_factory=list)

    async def x_topics_plan(self) -> dict[str, Any]:
        remaining = None if self.monthly_cap is None else max(0, self.monthly_cap - self.used_this_month)
        return {
            "enabled": self.enabled,
            "configured": self.configured,
            "tokenSource": self.token_source if self.configured else None,
            "topics": self.topics,
            "hourUtc": 1,
            "spikeRatio": self.spike_ratio,
            "minPosts": self.min_posts,
            "monthlyRequestCap": self.monthly_cap,
            "usedThisMonth": self.used_this_month,
            "remainingThisMonth": remaining,
        }

    async def x_topics_check(self, label: str, query: str) -> dict[str, Any]:
        self.checked.append((label, query))
        ans = self.answers.get(label)
        if isinstance(ans, Exception):
            raise ans
        out = {
            "topic": label,
            "query": query,
            "day": "2026-12-02",
            "posts": 40,
            "baseline": 25.0,
            "ratio": 1.6,
            "spike": False,
            "days": [{"start": "2026-12-02T00:00:00.000Z", "end": "2026-12-03T00:00:00.000Z", "posts": 40}],
            "ms": 210,
        }
        out.update(ans or {})
        return out

    async def x_topics_finish(self, body: dict[str, Any]) -> dict[str, Any]:
        self.finished.append(body)
        return {"ideas": len(body.get("spikes") or []), "usedThisMonth": self.used_this_month + int(body.get("requestsSent") or 0)}


async def run(c: Any, inputs: dict[str, Any] | None = None, *, trigger: str = "manual") -> dict[str, Any]:
    r = await c.runner.kickoff("x_topic_spikes_flow", inputs or {}, triggered_by=trigger)
    return await c.runner.wait(r["run_id"], 30)


async def logged_run(c: Any, inputs: dict[str, Any] | None = None) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    from app.run_history import install, uninstall

    root = logging.getLogger()
    level = root.level
    root.setLevel(logging.INFO)
    install(c.history)
    try:
        r = await run(c, inputs)
        await c.history.flush()
    finally:
        uninstall()
        root.setLevel(level)
    return r, [ln for ln in c.history.sink.logs if ln["run_id"] == str(r["run_id"])]


def test_registered_schedulable_and_quiet_check_path() -> None:
    assert "x_topic_spikes_flow" in SPECS and "x_topic_spikes_flow" in CRON_FLOWS and "x_topic_spikes_flow" not in MCP_KICKOFF_ALLOWLIST
    check_kickoff("x_topic_spikes_flow", "manual")
    check_kickoff("x_topic_spikes_flow", "cron")
    with pytest.raises(RunError):
        check_kickoff("x_topic_spikes_flow", "mcp")
    assert FLOW_INFO["x_topic_spikes_flow"]["label"] == "X topic spikes"
    assert "/x-topics/check" in QUIET_PATHS
    SPECS["x_topic_spikes_flow"].input_model.model_validate({})
    SPECS["x_topic_spikes_flow"].input_model.model_validate({"slot": "2026-12-03"})


async def test_skips_cleanly_when_disabled_unconfigured_empty_or_capped(llm: Any) -> None:
    cases: list[tuple[dict[str, Any], str]] = [
        ({"enabled": False}, "disabled"),
        ({"configured": False}, "not_configured"),
        ({"topics": []}, "no_topics"),
        ({"monthly_cap": 10, "used_this_month": 10}, "budget"),
    ]
    for overrides, outcome in cases:
        web = XTopicsWeb(**overrides)
        r = await run(memory_container(settings(), llm=llm, web=web))
        assert r["status"] == "succeeded" and r["outputs"]["outcome"] == outcome
        assert web.checked == []
        assert len(web.finished) == 1 and web.finished[0]["status"] == "skipped" and web.finished[0]["errorCode"] == outcome


async def test_logs_every_topic_counts_spikes_and_records_calendar_ideas(llm: Any) -> None:
    web = XTopicsWeb(
        answers={
            "MCP & AI Agents": {"posts": 120, "baseline": 20.0, "ratio": 6.0, "spike": True, "ms": 340},
        }
    )
    r, logs = await logged_run(memory_container(settings(), llm=llm, web=web, history=True), {"slot": "2026-12-03"})
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "spikes_found"
    assert len(web.checked) == 3
    assert web.finished[0]["status"] == "succeeded"
    assert web.finished[0]["requestsSent"] == 3 and web.finished[0]["checked"] == 3
    assert web.finished[0]["slot"] == "2026-12-03" and web.finished[0]["trigger"] == "schedule"
    assert [s["topic"] for s in web.finished[0]["spikes"]] == ["MCP & AI Agents"]

    messages = "\n".join(ln["message"] for ln in logs)
    assert "Admin settings (encrypted)" in messages
    assert "[1/3] Kubernetes & EKS: 2026-12-02 UTC had 40 posts vs median 25/day (1.6×)" in messages
    assert "[2/3] MCP & AI Agents: 2026-12-02 UTC had 120 posts vs median 20/day (6.0×) — SPIKE" in messages
    assert "1 editorial calendar idea added" in messages


async def test_bad_query_continues_while_auth_error_stops_and_fails(llm: Any) -> None:
    web_bad = XTopicsWeb(answers={"Kubernetes & EKS": WebAppError(422, "X did not accept the query: bad syntax", "x_bad_query")})
    r = await run(memory_container(settings(), llm=llm, web=web_bad))
    assert r["status"] == "succeeded"
    assert len(web_bad.checked) == 3
    assert web_bad.finished[0]["status"] == "partial" and web_bad.finished[0]["errorCode"] == "bad_query"
    assert web_bad.finished[0]["requestsSent"] == 3 and web_bad.finished[0]["checked"] == 2

    web_auth = XTopicsWeb(answers={"Kubernetes & EKS": WebAppError(422, "X refused the bearer token (HTTP 401)", "x_auth")})
    r2 = await run(memory_container(settings(), llm=llm, web=web_auth))
    assert r2["status"] == "failed"
    assert len(web_auth.checked) == 1  # stopped immediately without calling topics 2 and 3
    assert web_auth.finished[0]["status"] == "failed" and web_auth.finished[0]["errorCode"] == "auth"
    assert web_auth.finished[0]["requestsSent"] == 1 and web_auth.finished[0]["notChecked"] == 2


async def test_respects_remaining_monthly_cap_mid_run(llm: Any) -> None:
    web = XTopicsWeb(monthly_cap=12, used_this_month=10)
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert r["status"] == "succeeded"
    assert len(web.checked) == 2
    assert web.finished[0]["status"] == "partial" and web.finished[0]["errorCode"] == "budget" and web.finished[0]["notChecked"] == 1
