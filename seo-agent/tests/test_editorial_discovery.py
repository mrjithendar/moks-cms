"""editorial_discovery_flow (D-150): X, news, Search Console and ideas into merged topic candidates.

The web app (moks-cms src/lib/editorial/discovery.ts) holds the X token and stores the candidates; this flow plans,
gathers, merges by meaning and stores. These tests drive it against an in-memory web app and news store.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

from app.flows import CRON_FLOWS, FLOW_INFO, MCP_KICKOFF_ALLOWLIST, SPECS, check_kickoff
from app.main import memory_container
from app.webapp import WebAppError
from tests.conftest import FakeWebApp, settings


@dataclass
class DiscoveryWeb(FakeWebApp):
    enabled: bool = True
    x_configured: bool = True
    caps: dict[str, bool] = field(default_factory=lambda: {"trends": True, "search": True, "counts": True})
    woeids: list[int] = field(default_factory=lambda: [1])
    queries: list[dict[str, str]] = field(default_factory=lambda: [{"label": "Kubernetes", "query": "kubernetes -is:retweet"}, {"label": "Terraform", "query": "terraform"}])
    news_enabled: bool = True
    news_sources: int | None = None  # content sources switched on; None = an older web app that does not say
    use_spike_topics: bool | None = None
    spike_topics: int = 0
    gaps: list[dict[str, Any]] | None = None
    ideas: list[dict[str, Any]] | None = None
    seo_notes: dict[str, str] = field(default_factory=dict)
    seo_errors: list[str] = field(default_factory=list)
    select_after: bool = False
    open_topics: list[dict[str, str]] = field(default_factory=list)
    x_answers: dict[str, Any] = field(default_factory=dict)  # "<kind>:<label or woeid>" -> Exception or dict
    x_calls: list[dict[str, Any]] = field(default_factory=list)
    stored: list[dict[str, Any]] = field(default_factory=list)
    finished: list[dict[str, Any]] = field(default_factory=list)

    async def editorial_discovery_plan(self) -> dict[str, Any]:
        return {
            "enabled": self.enabled,
            "x": {"configured": self.x_configured, **self.caps, "woeids": self.woeids, "queries": self.queries, "remainingThisMonth": 100, **({"useSpikeTopics": self.use_spike_topics, "spikeTopics": self.spike_topics} if self.use_spike_topics is not None else {})},
            "news": {"enabled": self.news_enabled, "since": "2026-12-01T00:00:00+00:00", **({"sources": self.news_sources} if self.news_sources is not None else {})},
            "seo": {"contentGaps": True, "contentIdeas": True},
            "open": self.open_topics,
            "selectAfter": self.select_after,
        }

    async def editorial_discovery_x(self, body: dict[str, Any]) -> dict[str, Any]:
        self.x_calls.append(body)
        key = f"{body['kind']}:{body.get('label') or body.get('woeid')}"
        ans = self.x_answers.get(key)
        if isinstance(ans, Exception):
            raise ans
        if body["kind"] == "trends":
            return ans or {"kind": "trends", "trends": [{"name": "#Kubernetes", "postCount": 52000, "rank": 1}, {"name": "Champions League", "postCount": 900000, "rank": 2}]}
        if body["kind"] == "counts":
            return ans or {"kind": "counts", "posts": 400, "baseline": 100.0, "velocity": 4.0}
        return ans or {"kind": "search", "sampled": 10, "posts": 8, "likes": 120, "reposts": 30, "replies": 12, "quotes": 3, "impressions": 9000, "dropped": {"promotional": 2}, "hashtags": [{"tag": "k8s", "posts": 4}], "top": [{"id": "1", "url": "https://x.com/i/web/status/1", "engagement": 80}]}

    async def editorial_discovery_seo_signals(self) -> dict[str, Any]:
        return {
            "gaps": self.gaps if self.gaps is not None else [{"topic": "terraform state locking", "queries": ["terraform state lock", "dynamodb lock terraform"], "impressions": 4200, "clicks": 12, "bestPosition": 24.0}],
            "ideas": self.ideas if self.ideas is not None else [{"id": "i1", "title": "Debugging CoreDNS timeouts", "angle": "ndots and search domains", "targetQuery": "coredns timeout", "score": 82, "source": "crew"}],
            "notes": self.seo_notes,
            "errors": self.seo_errors,
        }

    async def editorial_discovery_candidates(self, body: dict[str, Any]) -> dict[str, Any]:
        self.stored.extend(body["candidates"])
        return {"created": len(body["candidates"]), "updated": 0}

    async def editorial_discovery_finish(self, body: dict[str, Any]) -> dict[str, Any]:
        self.finished.append(body)
        return {"ok": True}


async def run(c: Any) -> dict[str, Any]:
    r = await c.runner.kickoff("editorial_discovery_flow", {}, triggered_by="manual")
    return await c.runner.wait(r["run_id"], 30)


async def seed_cluster(c: Any, title: str = "Kubernetes 1.36 deprecates in-tree volume plugins") -> None:
    store = c.deps.extra["news_store"]
    now = datetime.now(UTC)
    await store.save_cluster({"id": "00000000-0000-4000-8000-000000000001", "title": title, "status": "new", "source_count": 3, "item_count": 5, "burst": 1.5, "severity": None, "topics": [{"slug": "kubernetes", "p": 0.9}], "site_match": None, "first_seen": now, "last_seen": now})


def test_registered_schedulable_not_from_mcp() -> None:
    assert "editorial_discovery_flow" in SPECS and "editorial_discovery_flow" in CRON_FLOWS and "editorial_discovery_flow" not in MCP_KICKOFF_ALLOWLIST
    check_kickoff("editorial_discovery_flow", "cron")
    assert FLOW_INFO["editorial_discovery_flow"]["label"] == "Topic discovery"
    SPECS["editorial_discovery_flow"].input_model.model_validate({"slot": "2026-12-04T06:00"})


async def test_does_nothing_while_switched_off(llm: Any) -> None:
    web = DiscoveryWeb(enabled=False)
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "disabled"
    assert web.x_calls == [] and web.stored == []
    assert web.finished[0]["status"] == "skipped"


async def test_gathers_every_source_merges_the_same_story_and_stores_topics(llm: Any) -> None:
    web = DiscoveryWeb()
    c = memory_container(settings(), llm=llm, web=web)
    await seed_cluster(c)
    r = await run(c)
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "topics_found"
    kinds = [x["kind"] for x in web.x_calls]
    assert kinds == ["trends", "counts", "search", "counts", "search"]
    by_title = {t["title"]: t for t in web.stored}
    # "#Kubernetes" (trend) and "Kubernetes" (search) are the same words: one topic with both sources and signals.
    k8s = next(t for t in web.stored if t["title"] in ("#Kubernetes", "Kubernetes"))
    assert {s["kind"] for s in k8s["sources"]} == {"x_trend", "x_search"}
    assert k8s["signals"]["x_trend_posts"] == 52000 and k8s["signals"]["x_velocity"] == 4.0 and k8s["signals"]["x_likes"] == 120
    assert k8s["timeSensitive"] is True  # a trend is news
    assert by_title["Kubernetes 1.36 deprecates in-tree volume plugins"]["signals"]["news_source_count"] == 3
    assert "terraform state locking" in by_title and by_title["terraform state locking"]["signals"]["gsc_impressions"] == 4200
    assert by_title["Debugging CoreDNS timeouts"]["signals"]["idea_score"] == 82
    assert all("site_covered" in t["signals"] and t["signals"]["source_kinds"] for t in web.stored)
    assert web.finished[0]["status"] == "succeeded" and web.finished[0]["topics"] == len(web.stored)


async def test_an_x_refusal_stops_x_but_not_the_other_sources(llm: Any) -> None:
    web = DiscoveryWeb(x_answers={"counts:Kubernetes": WebAppError(422, "No credits left on the developer account", "x_quota")})
    c = memory_container(settings(), llm=llm, web=web)
    await seed_cluster(c)
    r = await run(c)
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "topics_found"
    assert [x["kind"] for x in web.x_calls] == ["trends", "counts"]  # nothing after the refusal
    assert any(t["sources"][0]["kind"] == "news" for t in web.stored)
    assert web.finished[0]["status"] == "partial" and "credits" in (web.finished[0]["error"] or "")
    assert r["outputs"]["result"]["x_stopped"].startswith("x_quota")


async def test_only_calls_endpoints_the_account_may_use(llm: Any) -> None:
    web = DiscoveryWeb(caps={"trends": False, "search": False, "counts": True}, news_enabled=False)
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert r["status"] == "succeeded"
    assert [x["kind"] for x in web.x_calls] == ["counts", "counts"]


async def test_merges_into_an_open_topic_found_before(llm: Any) -> None:
    web = DiscoveryWeb(news_enabled=False, woeids=[], queries=[{"label": "Debugging CoreDNS timeouts", "query": "coredns"}], open_topics=[{"id": "11111111-1111-4111-8111-111111111111", "title": "Debugging CoreDNS timeouts", "fingerprint": "x"}])
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert r["status"] == "succeeded"
    t = next(t for t in web.stored if t["title"] == "Debugging CoreDNS timeouts")
    assert t["mergeInto"] == "11111111-1111-4111-8111-111111111111"
    assert {s["kind"] for s in t["sources"]} == {"x_search", "content_idea"}


async def test_select_after_discovery_starts_selection_as_a_child_run(llm: Any) -> None:
    web = DiscoveryWeb(select_after=True, news_enabled=False)
    c = memory_container(settings(), llm=llm, web=web)
    r = await run(c)
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "topics_found"
    child = r["outputs"]["result"]["selection_run"]
    assert child and (await c.store.get(child))["flow_name"] == "editorial_selection_flow"


# --- D-174: a source that is on but finds nothing says why ---------------------------------------------------------


async def test_says_why_x_and_the_search_console_sources_found_nothing(llm: Any) -> None:
    web = DiscoveryWeb(
        woeids=[], queries=[], use_spike_topics=False, spike_topics=14, news_enabled=False, gaps=[], ideas=[],
        seo_notes={"gaps": "No query cluster has 50 impressions or more in the 28 days to 2026-12-03 while its best position is below 15.", "ideas": "No content idea is waiting (new or saved)."},
    )
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "nothing_found"
    assert web.x_calls == []
    notes = web.finished[0]["notes"]
    assert "No searches and no places are set" in notes["x"] and '"Also search the X topic spikes topics" is off (14 topics there)' in notes["x"]
    assert notes["gaps"].startswith("No query cluster has 50 impressions") and notes["ideas"].startswith("No content idea")
    assert "news" not in notes  # switched off: not a "found nothing"
    assert r["outputs"]["result"]["notes"] == notes
    assert web.finished[0]["status"] == "succeeded"


async def test_a_search_console_failure_makes_the_run_partial_instead_of_a_silent_zero(llm: Any) -> None:
    web = DiscoveryWeb(news_enabled=False, gaps=[], seo_errors=["Search Console gaps failed: relation missing"])
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert r["status"] == "succeeded"
    assert web.finished[0]["status"] == "partial"
    assert "Search Console gaps failed: relation missing" in (web.finished[0]["error"] or "")


async def test_news_says_when_no_source_is_on_or_no_story_is_new(llm: Any) -> None:
    web = DiscoveryWeb(x_configured=False, news_sources=0, gaps=[], ideas=[])
    await run(memory_container(settings(), llm=llm, web=web))
    notes = web.finished[0]["notes"]
    assert notes["news"].startswith("No content source is switched on")
    assert notes["x"].startswith("No X bearer token")

    web = DiscoveryWeb(x_configured=False, news_sources=5, gaps=[], ideas=[])
    await run(memory_container(settings(), llm=llm, web=web))
    assert web.finished[0]["notes"]["news"].startswith("No new or updated story in the content sources since 2026-12-01 00:00 UTC")


async def test_x_says_which_endpoints_are_closed_to_the_account(llm: Any) -> None:
    web = DiscoveryWeb(caps={"trends": False, "search": False, "counts": False}, news_enabled=False)
    await run(memory_container(settings(), llm=llm, web=web))
    assert web.x_calls == []
    assert web.finished[0]["notes"]["x"] == "X does not open trends or recent search and post counts to this account (last Check X access), so nothing was asked."


async def test_no_notes_when_every_source_found_something(llm: Any) -> None:
    web = DiscoveryWeb(news_sources=3)
    c = memory_container(settings(), llm=llm, web=web)
    await seed_cluster(c)
    await run(c)
    assert web.finished[0]["notes"] == {}
