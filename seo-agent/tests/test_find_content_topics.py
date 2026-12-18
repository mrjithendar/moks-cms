"""find_content_topics_flow (D-178, was editorial_discovery_flow D-150): every source into new topics, each source on its
own rate limit, one failing source never stopping the others.

The web app (moks-cms src/lib/editorial/discovery.ts) holds the X token, keeps each source's state and stores the topics
idempotently; this flow plans, gathers, merges and stores. These tests drive it against an in-memory web app.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

from app.flows import CRON_FLOWS, FLOW_INFO, MCP_KICKOFF_ALLOWLIST, SPECS, check_kickoff
from app.flows.find_content_topics import (
    DECISIONS,
    accounting_of,
    clean_keywords,
    clean_title,
    decision_counts,
    decision_of,
    enabled_sources,
    funnel_of,
    ledger_of,
    title_versions,
    versions_differ,
)
from app.main import memory_container
from app.webapp import WebAppError
from tests.conftest import FakeWebApp, settings

SOURCES = ("x", "dataforseo", "news", "gsc", "ideas")


@dataclass
class DiscoveryWeb(FakeWebApp):
    enabled: bool = True
    x_configured: bool = True
    caps: dict[str, bool] = field(default_factory=lambda: {"trends": True, "search": True, "counts": True})
    woeids: list[int] = field(default_factory=lambda: [1])
    queries: list[dict[str, str]] = field(default_factory=lambda: [{"label": "Kubernetes", "query": "kubernetes -is:retweet"}, {"label": "Terraform", "query": "terraform"}])
    news_enabled: bool = True
    news_sources: int | None = None
    use_spike_topics: bool | None = None
    spike_topics: int = 0
    gaps: list[dict[str, Any]] | None = None
    ideas: list[dict[str, Any]] | None = None
    seo_notes: dict[str, str] = field(default_factory=dict)
    seo_errors: list[str] = field(default_factory=list)
    seo_raises: Exception | None = None
    dfs_enabled: bool = False
    dfs_why: str = "No seed keywords are set (Topic discovery → DataForSEO)."
    dfs_answer: Any = None  # dict, or an Exception to raise
    due: dict[str, bool] = field(default_factory=lambda: dict.fromkeys(SOURCES, True))
    restricted: dict[str, str] = field(default_factory=dict)  # source -> why its provider asked to wait (Phase 04)
    open_topics: list[dict[str, str]] = field(default_factory=list)
    x_answers: dict[str, Any] = field(default_factory=dict)  # "<kind>:<label or woeid>" -> Exception or dict
    pending: int = 0
    valid_waiting: int = 0
    x_calls: list[dict[str, Any]] = field(default_factory=list)
    dfs_calls: int = 0
    seo_calls: int = 0
    stored: list[dict[str, Any]] = field(default_factory=list)
    finished: list[dict[str, Any]] = field(default_factory=list)
    # KAN-169: the web app's decision for each stored candidate; False = an older web app that returns none.
    decide: bool = True
    lose_decision: bool = False  # the web app drops one decision (a forced accounting mismatch)

    async def editorial_discovery_plan(self) -> dict[str, Any]:
        return {
            "enabled": self.enabled,
            "sources": {k: {"due": v, "reason": None if v else "Not due until 2026-12-06 10:00 UTC (its interval in Topic discovery).", "restricted": self.restricted.get(k)} for k, v in self.due.items()},
            "x": {"configured": self.x_configured, **self.caps, "woeids": self.woeids, "queries": self.queries, "remainingThisMonth": 100, **({"useSpikeTopics": self.use_spike_topics, "spikeTopics": self.spike_topics} if self.use_spike_topics is not None else {})},
            "dataforseo": {"enabled": self.dfs_enabled, "why": None if self.dfs_enabled else self.dfs_why, "seeds": ["kubernetes operator"], "maxIdeas": None},
            "news": {"enabled": self.news_enabled, "since": "2026-12-01T00:00:00+00:00", **({"sources": self.news_sources} if self.news_sources is not None else {})},
            "seo": {"contentGaps": True, "contentIdeas": True},
            "open": self.open_topics,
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

    async def editorial_discovery_dataforseo(self, body: dict[str, Any]) -> dict[str, Any]:
        self.dfs_calls += 1
        if isinstance(self.dfs_answer, Exception):
            raise self.dfs_answer
        return self.dfs_answer or {"ideas": [{"keyword": "kubernetes operator tutorial", "searchVolume": 1900, "keywordDifficulty": 31, "mainIntent": "informational"}, {"keyword": "kubernetes operator nobody searches", "searchVolume": 0}], "costUsd": 0.0102, "seeds": 1}

    async def editorial_discovery_seo_signals(self) -> dict[str, Any]:
        self.seo_calls += 1
        if self.seo_raises:
            raise self.seo_raises
        return {
            "gaps": self.gaps if self.gaps is not None else [{"topic": "terraform state locking", "queries": ["terraform state lock", "dynamodb lock terraform"], "impressions": 4200, "clicks": 12, "bestPosition": 24.0}],
            "ideas": self.ideas if self.ideas is not None else [{"id": "i1", "title": "Debugging CoreDNS timeouts", "angle": "ndots and search domains", "targetQuery": "coredns timeout", "score": 82, "source": "crew"}],
            "notes": self.seo_notes,
            "errors": self.seo_errors,
        }

    async def editorial_discovery_candidates(self, body: dict[str, Any]) -> dict[str, Any]:
        self.stored.extend(body["candidates"])
        out: dict[str, Any] = {"created": len(body["candidates"]), "updated": 0, "repeated": 0, "dropped": {"published": 0, "covered": 0, "known": 0}}
        if self.decide:
            decisions = [{"candidateKey": c["candidateKey"], "title": c["title"], "source": "", "decision": "created", "rule": "new_topic"} for c in body["candidates"]]
            out["decisions"] = decisions[1:] if self.lose_decision else decisions
        return out

    async def editorial_discovery_finish(self, body: dict[str, Any]) -> dict[str, Any]:
        self.finished.append(body)
        return {"ok": True, "pendingValidation": self.pending, "validWaiting": self.valid_waiting}


async def run(c: Any, inputs: dict[str, Any] | None = None) -> dict[str, Any]:
    r = await c.runner.kickoff("find_content_topics_flow", inputs or {}, triggered_by="manual")
    return await c.runner.wait(r["run_id"], 30)


async def seed_cluster(c: Any, title: str = "Kubernetes 1.36 deprecates in-tree volume plugins") -> None:
    store = c.deps.extra["news_store"]
    now = datetime.now(UTC)
    await store.save_cluster({"id": "00000000-0000-4000-8000-000000000001", "title": title, "status": "new", "source_count": 3, "item_count": 5, "burst": 1.5, "severity": None, "topics": [{"slug": "kubernetes", "p": 0.9}], "site_match": None, "first_seen": now, "last_seen": now})


def test_registered_schedulable_not_from_mcp_and_the_old_names_are_gone() -> None:
    assert "find_content_topics_flow" in SPECS and "find_content_topics_flow" in CRON_FLOWS and "find_content_topics_flow" not in MCP_KICKOFF_ALLOWLIST
    check_kickoff("find_content_topics_flow", "cron")
    assert FLOW_INFO["find_content_topics_flow"]["label"] == "Find content topics"
    SPECS["find_content_topics_flow"].input_model.model_validate({"slot": "2026-12-04T06:00", "force": True})
    for old in ("editorial_discovery_flow", "editorial_selection_flow", "topic_validation_flow"):
        assert old not in SPECS and old not in CRON_FLOWS and old not in FLOW_INFO


def test_normalizes_titles_and_keywords() -> None:
    assert clean_title('  "Kubernetes  1.36   released."  ') == "Kubernetes 1.36 released"
    assert clean_title("Terraform state — ") == "Terraform state"
    assert clean_keywords(["#K8s", "k8s", " Kubernetes  Operator ", ""]) == ["k8s", "kubernetes operator"]


async def test_does_nothing_while_switched_off(llm: Any) -> None:
    web = DiscoveryWeb(enabled=False, pending=3)
    c = memory_container(settings(), llm=llm, web=web)
    r = await run(c)
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "disabled"
    assert web.x_calls == [] and web.stored == [] and web.seo_calls == 0
    assert web.finished[0]["status"] == "skipped" and web.finished[0]["sources"] == {}
    assert "pending_validation" not in r["outputs"]["result"]


async def test_gathers_every_due_source_merges_the_same_story_and_stores_topics(llm: Any) -> None:
    web = DiscoveryWeb()
    c = memory_container(settings(), llm=llm, web=web)
    await seed_cluster(c)
    r = await run(c)
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "topics_found"
    assert [x["kind"] for x in web.x_calls] == ["trends", "counts", "search", "counts", "search"]
    by_title = {t["title"]: t for t in web.stored}
    k8s = next(t for t in web.stored if t["title"] in ("#Kubernetes", "Kubernetes"))
    assert {s["kind"] for s in k8s["sources"]} == {"x_trend", "x_search"}
    assert k8s["signals"]["x_trend_posts"] == 52000 and k8s["signals"]["x_velocity"] == 4.0 and k8s["signals"]["x_likes"] == 120
    assert k8s["timeSensitive"] is True
    assert all(s.get("at") for s in k8s["sources"] if s["kind"] == "x_trend")  # timestamps preserved
    news = by_title["Kubernetes 1.36 deprecates in-tree volume plugins"]
    assert news["signals"]["news_source_count"] == 3 and news["sources"][0]["kind"] == "news"
    assert by_title["terraform state locking"]["signals"]["gsc_impressions"] == 4200
    assert by_title["Debugging CoreDNS timeouts"]["signals"]["idea_score"] == 82
    fin = web.finished[0]
    assert fin["status"] == "succeeded" and fin["topics"] == len(web.stored)
    assert fin["sources"]["x"]["status"] == "succeeded" and fin["sources"]["news"]["status"] == "succeeded" and fin["sources"]["gsc"]["status"] == "succeeded" and fin["sources"]["ideas"]["status"] == "succeeded"
    assert fin["sources"]["dataforseo"]["status"] == "skipped" and "seed keywords" in fin["sources"]["dataforseo"]["note"]


# --- Source failure isolation ------------------------------------------------------------------------------------


async def test_one_failing_source_never_stops_the_others(llm: Any) -> None:
    web = DiscoveryWeb(dfs_enabled=True, dfs_answer=WebAppError(502, "DataForSEO 50000: internal error", "dataforseo_api"), seo_raises=WebAppError(503, "web app restarting", "unavailable"))
    c = memory_container(settings(), llm=llm, web=web)
    await seed_cluster(c)
    r = await run(c)
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "topics_found"
    src = web.finished[0]["sources"]
    assert src["dataforseo"]["status"] == "failed" and "internal error" in src["dataforseo"]["error"]
    assert src["gsc"]["status"] == "failed" and src["ideas"]["status"] == "failed"
    assert src["x"]["status"] == "succeeded" and src["news"]["status"] == "succeeded"
    kinds = {s["kind"] for t in web.stored for s in t["sources"]}
    assert kinds == {"x_trend", "x_search", "news"}
    assert web.finished[0]["status"] == "partial"


async def test_a_news_desk_crash_fails_news_only(llm: Any, monkeypatch: Any) -> None:
    from app.news import desk as nd

    async def boom(*_a: Any, **_k: Any) -> dict[str, Any]:
        raise RuntimeError("feed parser exploded")

    monkeypatch.setattr(nd, "ingest", boom)
    web = DiscoveryWeb(woeids=[])
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert r["status"] == "succeeded"
    src = web.finished[0]["sources"]
    assert src["news"]["status"] == "failed" and "feed parser exploded" in src["news"]["error"]
    assert src["x"]["status"] == "succeeded" and src["gsc"]["status"] == "succeeded"
    assert web.stored and web.finished[0]["status"] == "partial"


async def test_an_x_refusal_stops_x_backs_it_off_and_keeps_what_it_answered(llm: Any) -> None:
    web = DiscoveryWeb(x_answers={"counts:Kubernetes": WebAppError(422, "No credits left on the developer account", "x_quota")})
    c = memory_container(settings(), llm=llm, web=web)
    await seed_cluster(c)
    r = await run(c)
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "topics_found"
    assert [x["kind"] for x in web.x_calls] == ["trends", "counts"]  # nothing after the refusal
    assert web.finished[0]["sources"]["x"]["status"] == "failed" and web.finished[0]["sources"]["x"]["found"] == 2
    assert any(s["kind"] == "x_trend" for t in web.stored for s in t["sources"])  # the trends it answered are kept
    assert web.finished[0]["status"] == "partial" and "credits" in (web.finished[0]["error"] or "")


async def test_every_asked_source_failing_fails_the_run(llm: Any) -> None:
    web = DiscoveryWeb(x_configured=False, news_enabled=False, seo_raises=WebAppError(503, "down", "unavailable"))
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert r["status"] == "succeeded"
    assert web.finished[0]["status"] == "failed"
    assert web.finished[0]["sources"]["x"]["status"] == "skipped"


# --- Rate limits -------------------------------------------------------------------------------------------------


async def test_asks_only_the_sources_that_are_due(llm: Any) -> None:
    web = DiscoveryWeb(due={"x": False, "dataforseo": False, "news": False, "gsc": True, "ideas": False})
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert r["status"] == "succeeded"
    assert web.x_calls == [] and web.dfs_calls == 0
    assert set(web.finished[0]["sources"]) == {"gsc"}
    assert {s["kind"] for t in web.stored for s in t["sources"]} == {"gsc_gap"}


async def test_nothing_due_asks_nothing_and_leaves_no_history_row(llm: Any) -> None:
    web = DiscoveryWeb(due=dict.fromkeys(SOURCES, False))
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert r["outputs"]["outcome"] == "nothing_due"
    assert r["outputs"]["result"]["notes"]["dataforseo"]
    assert "gaps" in r["outputs"]["result"]["notes"]
    assert web.x_calls == [] and web.seo_calls == 0 and web.stored == []
    assert web.finished[0]["status"] == "skipped" and web.finished[0]["sources"] == {}


async def test_run_now_asks_every_source_whatever_its_interval(llm: Any) -> None:
    web = DiscoveryWeb(due=dict.fromkeys(SOURCES, False), dfs_enabled=True)
    r = await run(memory_container(settings(), llm=llm, web=web), {"force": True})
    assert r["status"] == "succeeded"
    assert web.x_calls and web.dfs_calls == 1 and web.seo_calls == 1


# --- DataForSEO ----------------------------------------------------------------------------------------------------


async def test_dataforseo_ideas_with_search_volume_become_topics(llm: Any) -> None:
    web = DiscoveryWeb(dfs_enabled=True, x_configured=False, news_enabled=False, gaps=[], ideas=[])
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert r["status"] == "succeeded"
    dfs = [t for t in web.stored if t["sources"][0]["kind"] == "dataforseo"]
    assert [t["title"] for t in dfs] == ["kubernetes operator tutorial"]  # the zero-volume idea is dropped, never estimated
    assert dfs[0]["signals"]["dfs_search_volume"] == 1900 and dfs[0]["signals"]["dfs_keyword_difficulty"] == 31
    assert web.finished[0]["sources"]["dataforseo"] == {"status": "succeeded", "found": 1}



# --- The run's funnel (D-304) -------------------------------------------------------------------------------------

FUNNEL_PARTS = ("unusable", "noDemand", "exactDuplicates", "semanticDuplicates", "seenBefore", "alreadyCovered", "created")


def test_funnel_of_puts_every_raw_candidate_in_one_bucket() -> None:
    f = funnel_of(
        {"raw": 20, "unusable": 1, "no_demand": 2, "exact_duplicates": 3, "semantic_duplicates": 4, "merged_into_open": 2},
        10,
        created=4,
        updated=2,
        repeated=1,
        dropped={"published": 1, "covered": 1, "known": 1},
        drops=[{"title": f"t{i}", "reason": "r"} for i in range(30)],
    )
    assert f["raw"] == 20 and f["seenBefore"] == 4 and f["alreadyCovered"] == 2 and f["alreadyPublished"] == 1 and f["siteCovers"] == 1
    assert f["stored"] == 10 and f["mergedIntoOpen"] == 2 and len(f["drops"]) == 20
    assert sum(f[k] for k in FUNNEL_PARTS) == f["raw"]


async def test_finish_carries_a_funnel_that_adds_up(llm: Any) -> None:
    web = DiscoveryWeb(dfs_enabled=True)
    c = memory_container(settings(), llm=llm, web=web)
    await seed_cluster(c)
    r = await run(c)
    assert r["status"] == "succeeded"
    f = web.finished[0]["funnel"]
    assert f["noDemand"] == 1  # DataForSEO's zero-volume keyword: a candidate, dropped for no demand
    assert f["created"] == len(web.stored) == f["stored"]
    assert f["raw"] > f["stored"] and f["exactDuplicates"] + f["semanticDuplicates"] >= 1  # #Kubernetes from trends and search
    assert sum(f[k] for k in FUNNEL_PARTS) == f["raw"]


# --- Merging, hand-over ------------------------------------------------------------------------------------------


async def test_merges_into_an_open_topic_found_before(llm: Any) -> None:
    web = DiscoveryWeb(news_enabled=False, woeids=[], queries=[{"label": "Debugging CoreDNS timeouts", "query": "coredns"}], open_topics=[{"id": "11111111-1111-4111-8111-111111111111", "title": "Debugging CoreDNS timeouts", "fingerprint": "x"}])
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert r["status"] == "succeeded"
    t = next(t for t in web.stored if t["title"] == "Debugging CoreDNS timeouts")
    assert t["mergeInto"] == "11111111-1111-4111-8111-111111111111"
    assert {s["kind"] for s in t["sources"]} == {"x_search", "content_idea"}


async def test_the_engine_starts_validation_when_topics_are_waiting_and_discovery_never_ranks_or_schedules(llm: Any) -> None:
    import asyncio

    from app.workflows.catalogue import validate_after_discovery

    web = DiscoveryWeb(news_enabled=False, pending=4)
    c = memory_container(settings(), llm=llm, web=web)
    r = await run(c)
    assert r["outputs"]["result"]["pending_validation"] == 4
    assert validate_after_discovery({"outputs": r["outputs"]}) == {}
    async with asyncio.timeout(5):
        while not (v := [x for x in c.store.rows.values() if x["flow_name"] == "validate_calendar_topic_flow"]):  # noqa: ASYNC110 - the event fires in a task
            await asyncio.sleep(0.01)
    assert v[0]["triggered_by"] == "event" and v[0]["trigger_run_id"] == r["run_id"]
    assert not [x for x in c.store.rows.values() if x["flow_name"] == "schedule_topic_flow"]
    web2 = DiscoveryWeb(news_enabled=False, pending=0)
    r2 = await run(memory_container(settings(), llm=llm, web=web2))
    assert "pending_validation" not in r2["outputs"]["result"]
    assert validate_after_discovery({"outputs": r2["outputs"]}) is None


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
    assert notes["news"] == "Content sources are off for discovery."
    assert web.finished[0]["sources"]["gsc"]["status"] == "empty" and web.finished[0]["sources"]["gsc"]["note"].startswith("No query cluster")
    assert web.finished[0]["status"] == "succeeded"


async def test_a_search_console_failure_fails_that_source_instead_of_a_silent_zero(llm: Any) -> None:
    web = DiscoveryWeb(news_enabled=False, gaps=[], seo_errors=["Search Console gaps failed: relation missing"])
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert r["status"] == "succeeded"
    assert web.finished[0]["status"] == "partial"
    assert web.finished[0]["sources"]["gsc"]["status"] == "failed" and web.finished[0]["sources"]["ideas"]["status"] == "succeeded"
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


async def test_dataforseo_skip_reason_is_logged_and_recorded_in_notes(llm: Any, caplog: Any) -> None:
    import logging

    why = "DataForSEO is asked only when its interval is set (Topic discovery → Rate limits)."
    web = DiscoveryWeb(x_configured=False, news_enabled=False, gaps=[], ideas=[], dfs_enabled=False, dfs_why=why)
    with caplog.at_level(logging.INFO, logger="seo_agent.flows.find_content_topics"):
        r = await run(memory_container(settings(), llm=llm, web=web))
    assert r["outputs"]["result"]["notes"]["dataforseo"] == why
    assert web.finished[0]["notes"]["dataforseo"] == why
    assert web.finished[0]["sources"]["dataforseo"] == {"status": "skipped", "found": 0, "note": why}
    assert any("DataForSEO" in rec.getMessage() and why in rec.getMessage() for rec in caplog.records)


async def test_news_skips_empty_ingest_run_when_no_sources_are_due_and_reads_unconsumed_clusters(llm: Any, monkeypatch: Any) -> None:
    from datetime import timedelta

    from app.news import desk as nd

    now = datetime(2026, 12, 6, 10, 0, tzinfo=UTC)
    web = DiscoveryWeb(x_configured=False, news_sources=1, gaps=[], ideas=[], due={"x": False, "dataforseo": False, "news": True, "gsc": False, "ideas": False})
    c = memory_container(settings(), llm=llm, web=web)
    store = c.deps.extra["news_store"]
    c.deps.extra["clock"] = lambda: now
    store.clock = lambda: now
    store.srcs["s1"] = {"id": "s1", "name": "K8s blog", "type": "rss", "url": "https://kubernetes.io/feed.xml", "enabled": True, "fetch_interval_minutes": 60, "last_fetch_at": now - timedelta(minutes=15)}

    async def should_not_run(*_a: Any, **_k: Any) -> dict[str, Any]:
        raise AssertionError("nd.ingest must not run when no content sources are due and no backlog exists")

    monkeypatch.setattr(nd, "ingest", should_not_run)
    r = await run(c)
    assert r["status"] == "succeeded"
    assert store.runs == {}  # no pointless news_runs row created
    assert web.finished[0]["sources"]["news"]["status"] == "empty"
    assert "no content sources were due for fetching" in web.finished[0]["notes"]["news"]

    # An unconsumed cluster created/updated after `since` (even with an older published_at / last_seen) is still picked up.
    cid = "00000000-0000-4000-8000-000000000099"
    await store.save_cluster(
        {
            "id": cid,
            "title": "Cilium 1.18 adds native Gateway API conformance",
            "status": "new",
            "source_count": 2,
            "item_count": 2,
            "burst": 1.0,
            "severity": None,
            "topics": [{"slug": "kubernetes", "p": 0.9}],
            "site_match": None,
            "first_seen": datetime(2026, 11, 30, 23, 0, tzinfo=UTC),
            "last_seen": datetime(2026, 11, 30, 23, 0, tzinfo=UTC),
            "updated_at": now - timedelta(minutes=15),
        }
    )
    r2 = await run(c)
    assert r2["status"] == "succeeded" and r2["outputs"]["outcome"] == "topics_found"
    assert store.runs == {}
    assert any(t["title"] == "Cilium 1.18 adds native Gateway API conformance" for t in web.stored)


async def test_run_now_fetches_content_sources_whatever_their_interval_and_reports_when_it_read(llm: Any, monkeypatch: Any) -> None:
    # D-340: Run now (force) used to skip a content source fetched recently; and the news cursor advanced to the finish
    # time, skipping stories a concurrent ingest added between the read and the finish.
    from datetime import timedelta

    from app.flows.find_content_topics import NEWS_READ_OVERLAP
    from app.news import desk as nd

    now = datetime(2026, 12, 6, 10, 0, tzinfo=UTC)
    web = DiscoveryWeb(x_configured=False, news_sources=1, gaps=[], ideas=[], due={"x": False, "dataforseo": False, "news": True, "gsc": False, "ideas": False})
    c = memory_container(settings(), llm=llm, web=web)
    store = c.deps.extra["news_store"]
    c.deps.extra["clock"] = lambda: now
    store.clock = lambda: now
    store.srcs["s1"] = {"id": "s1", "name": "K8s blog", "type": "rss", "url": "https://kubernetes.io/feed.xml", "enabled": True, "fetch_interval_minutes": 60, "last_fetch_at": now - timedelta(minutes=15)}
    seen: list[bool] = []

    async def ingest(_d: Any, _rec: Any, **k: Any) -> dict[str, Any]:
        seen.append(bool(k.get("force")))
        return {"new": 0, "clusters": []}

    monkeypatch.setattr(nd, "ingest", ingest)
    r = await run(c, {"force": True})
    assert r["status"] == "succeeded" and seen == [True]
    news = web.finished[0]["sources"]["news"]
    assert news["status"] == "empty"
    assert datetime.fromisoformat(news["readAt"].replace("Z", "+00:00")) == now - NEWS_READ_OVERLAP


async def test_a_run_with_nothing_to_validate_starts_scheduling_when_valid_topics_wait_for_a_date(llm: Any) -> None:
    """Phase 5: the valid backlog is reconsidered after every discovery run, even one that found nothing new."""
    import asyncio

    from app.workflows.catalogue import schedule_after_discovery

    web = DiscoveryWeb(news_enabled=False, due=dict.fromkeys(SOURCES, False), valid_waiting=3)
    c = memory_container(settings(), llm=llm, web=web)
    r = await run(c)
    assert r["status"] == "succeeded"
    assert r["outputs"]["result"]["valid_waiting"] == 3
    assert "pending_validation" not in r["outputs"]["result"]
    assert schedule_after_discovery({"outputs": r["outputs"]}) == {}
    async with asyncio.timeout(5):
        while not (v := [x for x in c.store.rows.values() if x["flow_name"] == "schedule_topic_flow"]):  # noqa: ASYNC110 - the event fires in a task
            await asyncio.sleep(0.01)
    assert v[0]["triggered_by"] == "event" and v[0]["trigger_run_id"] == r["run_id"]


async def test_validation_comes_first_and_nothing_waiting_starts_no_scheduling(llm: Any) -> None:
    from app.workflows.catalogue import schedule_after_discovery

    r = await run(memory_container(settings(), llm=llm, web=DiscoveryWeb(news_enabled=False, pending=2, valid_waiting=5)))
    assert r["outputs"]["result"]["pending_validation"] == 2
    assert "valid_waiting" not in r["outputs"]["result"]  # validation runs first; scheduling follows it
    assert schedule_after_discovery({"outputs": r["outputs"]}) is None
    r = await run(memory_container(settings(), llm=llm, web=DiscoveryWeb(news_enabled=False, due=dict.fromkeys(SOURCES, False))))
    assert "valid_waiting" not in r["outputs"]["result"]
    assert schedule_after_discovery({"outputs": r["outputs"]}) is None
    assert schedule_after_discovery({"outputs": {}}) is None


def test_schedule_topic_flow_listens_to_both_validation_and_discovery() -> None:
    from app.workflows.catalogue import DECLARED

    d = next(d for d in DECLARED if d.name == "schedule_topic_flow")
    assert {t.on for t in d.after} == {"validate_calendar_topic_flow", "find_content_topics_flow"}


# --- Phase 04: the run ledger, Run now and provider restrictions, new versions ---------------------------------------


def test_ledger_of_names_every_source_and_marks_unplaced_candidates_unaccounted() -> None:
    funnel = {"raw": 10, "unusable": 1, "noDemand": 1, "exactDuplicates": 2, "semanticDuplicates": 1, "seenBefore": 2, "alreadyCovered": 0, "created": 2}
    sources = {"dataforseo": {"status": "succeeded", "found": 4}, "news": {"status": "failed", "found": 0, "error": "fetch timed out"}, "x": {"status": "skipped", "found": 0, "note": "No X bearer token."}}
    led = ledger_of(forced=False, enabled=["dataforseo", "news", "x"], due=["dataforseo", "news", "x"], sources=sources, notes={"gaps": "Not due until 2026-12-16 00:00 UTC."}, funnel=funnel, costs={"dataforseo": 0.0102, "news": None}, news={"fetched": 40, "new": 0, "source_errors": 11, "sources_robots_blocked": 11}, errors=["news: fetch timed out"])
    assert led["sourcesAsked"] == ["dataforseo", "news"]
    assert set(led["sourcesSkipped"]) == {"x", "gsc", "ideas"}
    assert led["sourcesSkipped"]["x"] == "No X bearer token." and led["sourcesSkipped"]["gsc"].startswith("Not due until")
    assert led["costUsd"] == 0.0102 and led["costs"] == {"dataforseo": 0.0102}  # a cost no provider reported is left out, never estimated
    assert led["failures"] == {"news": "fetch timed out"}  # partial success: one source failed, the others counted
    assert led["unaccounted"] == 1  # 10 raw, 9 placed
    assert led["news"] == {"fetched": 40, "new": 0, "notModified": 0, "skippedInterval": 0, "sourceErrors": 11, "robotsBlocked": 11}


def test_enabled_sources_reads_the_plan_switches() -> None:
    plan = {"enabled": True, "x": {"configured": True, "woeids": [], "queries": []}, "dataforseo": {"enabled": True}, "news": {"enabled": True}, "seo": {"contentGaps": False, "contentIdeas": True}}
    assert enabled_sources(plan) == ["dataforseo", "news", "ideas"]  # X has a token but nothing to ask
    assert enabled_sources({**plan, "enabled": False}) == []


async def test_a_zero_result_run_records_its_ledger(llm: Any) -> None:
    web = DiscoveryWeb(x_configured=False, news_enabled=False, gaps=[], ideas=[])
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert r["outputs"]["outcome"] == "nothing_found"
    led = web.finished[0]["ledger"]
    assert r["outputs"]["result"]["ledger"] == led
    assert led["sourcesDue"] == list(SOURCES) and led["sourcesAsked"] == ["gsc", "ideas"]
    assert set(led["sourcesSkipped"]) == {"x", "dataforseo", "news"}
    assert led["unaccounted"] == 0 and led["costUsd"] is None


async def test_a_run_with_nothing_due_still_records_its_ledger(llm: Any) -> None:
    web = DiscoveryWeb(due=dict.fromkeys(SOURCES, False))
    r = await run(memory_container(settings(), llm=llm, web=web))
    led = r["outputs"]["result"]["ledger"]
    assert led["sourcesDue"] == [] and led["sourcesAsked"] == []
    assert set(led["sourcesSkipped"]) == set(SOURCES) and all(v.startswith("Not due until") for v in led["sourcesSkipped"].values())
    assert web.finished[0]["ledger"] == led


async def test_partial_success_records_the_failure_and_the_cost(llm: Any) -> None:
    web = DiscoveryWeb(dfs_enabled=True, seo_raises=WebAppError(503, "seo signals unavailable", "unavailable"))
    r = await run(memory_container(settings(), llm=llm, web=web))
    led = web.finished[0]["ledger"]
    assert web.finished[0]["status"] == "partial"
    assert set(led["failures"]) == {"gsc", "ideas"} and "dataforseo" in led["sourcesAsked"]
    assert led["costs"]["dataforseo"] == 0.0102 and led["costUsd"] == round(sum(led["costs"].values()), 6)  # news reports its own (here $0) LLM cost
    assert r["outputs"]["result"]["created"] >= 1


async def test_run_now_leaves_a_source_its_provider_asked_to_wait(llm: Any) -> None:
    why = "Its provider asked to wait (last: x_rate_limited); not asked until 2026-12-15 16:00 UTC, also on Run now."
    web = DiscoveryWeb(due=dict.fromkeys(SOURCES, False), dfs_enabled=True, restricted={"x": why})
    r = await run(memory_container(settings(), llm=llm, web=web), {"force": True})
    assert r["status"] == "succeeded"
    assert web.x_calls == []  # the rate-limited provider is not asked, even by a person's Run now
    assert web.dfs_calls == 1 and web.seo_calls == 1  # every other source that is on is
    led = web.finished[0]["ledger"]
    assert led["forced"] is True and "x" not in led["sourcesDue"] and led["sourcesSkipped"]["x"] == why
    assert "x" not in web.finished[0]["sources"]  # not asked, so its back-off is left as it is


async def test_run_now_with_every_source_restricted_asks_nothing(llm: Any) -> None:
    web = DiscoveryWeb(restricted=dict.fromkeys(SOURCES, "Its provider asked to wait."))
    r = await run(memory_container(settings(), llm=llm, web=web), {"force": True})
    assert r["outputs"]["outcome"] == "nothing_due"
    assert web.x_calls == [] and web.seo_calls == 0 and web.dfs_calls == 0


def test_title_versions_and_versions_differ() -> None:
    assert title_versions("Kubernetes v1.35.0 released") == [(1, 35, 0)]
    assert title_versions("Python 3.13 in 2026: 10 changes") == [(3, 13)]  # a year or a count is not a version
    assert title_versions("Argo CD v3 is out") == [(3,)]
    assert versions_differ("Kubernetes 1.35 release notes", "Kubernetes 1.34 release notes")
    assert not versions_differ("Kubernetes v1.35", "Kubernetes 1.35.0 is out")  # one release, two spellings
    assert not versions_differ("Kubernetes 1.35 release", "Kubernetes networking explained")  # only one names a version


async def test_new_technology_versions_stay_new_topics_while_true_duplicates_still_merge(llm: Any) -> None:
    web = DiscoveryWeb(
        x_configured=False,
        news_enabled=False,
        gaps=[],
        ideas=[{"id": "k1", "title": "Kubernetes 1.35 released", "angle": "what changed", "targetQuery": "kubernetes 1.35", "score": 80, "source": "crew"}, {"id": "k2", "title": "Kubernetes 1.36 released", "angle": "what changed", "targetQuery": "kubernetes 1.36", "score": 80, "source": "crew"}, {"id": "i1", "title": "Istio ambient mesh explained", "angle": "what changed", "targetQuery": "istio ambient", "score": 80, "source": "crew"}, {"id": "i2", "title": "Istio ambient mesh, explained simply", "angle": "what changed", "targetQuery": "istio ambient mesh", "score": 80, "source": "crew"}],
        open_topics=[{"id": "22222222-2222-4222-8222-222222222222", "title": "Kubernetes 1.34 released", "fingerprint": "y"}],
    )
    c = memory_container(settings(), llm=llm, web=web)

    async def same_meaning(texts: list[str]) -> list[list[float]]:  # every Kubernetes title "means the same": only the version rule keeps them apart
        return [[0.0, 1.0, 0.0] if "istio" in t.lower() else [1.0, 0.0, 0.0] for t in texts]

    c.deps.extra["news_embed"] = same_meaning
    r = await run(c)
    assert r["status"] == "succeeded"
    titles = sorted(t["title"] for t in web.stored)
    assert "Kubernetes 1.35 released" in titles and "Kubernetes 1.36 released" in titles
    assert all("mergeInto" not in t for t in web.stored if t["title"].startswith("Kubernetes"))  # not merged into 1.34
    assert len([t for t in titles if t.startswith("Istio")]) == 1  # the same story twice is still one topic
    f = web.finished[0]["funnel"]
    assert f["semanticDuplicates"] >= 1 and sum(f[k] for k in FUNNEL_PARTS) == f["raw"]


async def test_two_runs_at_once_each_account_for_every_candidate(llm: Any) -> None:
    """Concurrent starts (a person's Run now during the hourly run) join the run already going: one ledger, nothing counted twice."""
    import asyncio

    web = DiscoveryWeb(dfs_enabled=True, news_enabled=False)
    c = memory_container(settings(), llm=llm, web=web)
    first, second = await asyncio.gather(run(c), run(c, {"force": True}))
    assert first["status"] == "succeeded" and second["status"] == "succeeded"
    assert first["run_id"] == second["run_id"] and len(web.finished) == 1
    for fin in web.finished:
        f = fin["funnel"]
        assert sum(f[k] for k in FUNNEL_PARTS) == f["raw"] and fin["ledger"]["unaccounted"] == 0
        assert fin["ledger"]["costs"] == {"dataforseo": 0.0102}


# --- KAN-169: complete candidate decision accounting ---------------------------------------------------------------


def _every_raw_has_one_decision(web: DiscoveryWeb) -> list[dict[str, Any]]:
    """The decisions a run recorded: the flow's own (sent to /finish) and the web app's for what it stored."""
    own = web.finished[0]["decisions"]
    stored = [{"candidateKey": t["candidateKey"], "decision": "created"} for t in web.stored]
    keys = [d["candidateKey"] for d in own] + [d["candidateKey"] for d in stored]
    assert len(keys) == len(set(keys)), "a candidate has more than one decision"
    assert len(keys) == web.finished[0]["funnel"]["raw"], "decisions do not add up to the raw candidates"
    return own


async def test_every_raw_candidate_gets_exactly_one_decision(llm: Any) -> None:
    web = DiscoveryWeb(dfs_enabled=True)
    c = memory_container(settings(), llm=llm, web=web)
    await seed_cluster(c)
    r = await run(c)
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "topics_found"
    own = _every_raw_has_one_decision(web)
    assert all(d["decision"] in DECISIONS and d["rule"] for d in own)
    no_demand = [d for d in own if d["decision"] == "no_demand"]
    assert len(no_demand) == 1 and no_demand[0]["source"] == "dataforseo" and no_demand[0]["detail"] == {"metric": "dfs_search_volume", "value": 0}
    # #Kubernetes from X trends and from X search: one kept, the other a duplicate of it, naming a stored candidate
    dups = [d for d in own if d["decision"] == "duplicate_of"]
    stored_keys = {t["candidateKey"] for t in web.stored}
    assert dups and all(d["target"] in stored_keys for d in dups)
    led = web.finished[0]["ledger"]
    assert led["accounting"] == {"ok": True, "problems": []} and led["unaccounted"] == 0
    assert led["decisions"]["created"] == len(web.stored) and led["decisions"]["no_demand"] == 1 and sum(led["decisions"].values()) == web.finished[0]["funnel"]["raw"]
    assert "zeroResult" not in led


async def test_a_duplicate_across_two_sources_is_decided_once(llm: Any) -> None:
    # The same idea from Search Console and from the content ideas: one stored topic, one duplicate_of decision.
    web = DiscoveryWeb(x_configured=False, news_enabled=False, gaps=[{"topic": "Debugging CoreDNS timeouts", "queries": ["coredns timeout"], "impressions": 10}])
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert r["outputs"]["outcome"] == "topics_found"
    own = _every_raw_has_one_decision(web)
    assert len(web.stored) == 1 and {s["kind"] for s in web.stored[0]["sources"]} == {"gsc_gap", "content_idea"}
    assert [(d["decision"], d["rule"], d["target"]) for d in own] == [("duplicate_of", "exact_title", web.stored[0]["candidateKey"])]


async def test_a_candidate_merged_into_an_open_topic_keeps_its_decision_and_key(llm: Any) -> None:
    web = DiscoveryWeb(news_enabled=False, woeids=[], queries=[{"label": "Debugging CoreDNS timeouts", "query": "coredns"}], open_topics=[{"id": "11111111-1111-4111-8111-111111111111", "title": "Debugging CoreDNS timeouts", "fingerprint": "x"}])
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert r["status"] == "succeeded"
    _every_raw_has_one_decision(web)
    t = next(t for t in web.stored if t["title"] == "Debugging CoreDNS timeouts")
    assert t["mergeInto"] == "11111111-1111-4111-8111-111111111111" and t["candidateKey"]


async def test_a_forced_accounting_mismatch_fails_the_run_as_accounting_error(llm: Any) -> None:
    web = DiscoveryWeb(x_configured=False, news_enabled=False, lose_decision=True)
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert r["outputs"]["outcome"] == "accounting_error"  # never topics_found / succeeded
    fin = web.finished[0]
    assert fin["status"] == "failed" and fin["error"].startswith("Accounting error: 1 raw candidate has no decision")
    assert fin["ledger"]["accounting"]["ok"] is False


def test_the_accounting_check_is_signed() -> None:
    funnel = {"raw": 3, "unusable": 1, "noDemand": 0, "exactDuplicates": 1, "semanticDuplicates": 0, "seenBefore": 1, "alreadyCovered": 0, "created": 1}
    acc = accounting_of(["a", "b", "c"], None, funnel)
    assert acc["remainder"] == -1 and not acc["ok"] and "add up to 4 for 3 raw candidates" in acc["problems"][0]
    led = ledger_of(forced=False, enabled=[], due=[], sources={}, notes={}, funnel=funnel, costs={}, news=None, errors=[])
    assert led["unaccounted"] == -1  # counted twice: shown, never clamped to 0
    ok = {"raw": 2, "unusable": 1, "created": 1}
    decided = [decision_of("a", title="a", source="x", decision="unusable", rule="r"), decision_of("b", title="b", source="x", decision="created", rule="r")]
    assert accounting_of(["a", "b"], decided, ok)["ok"]
    assert accounting_of(["a", "b"], [*decided, decided[0]], ok)["problems"] == ["1 candidate has more than one decision"]
    assert accounting_of(["a", "b"], [*decided, decision_of("z", title="z", source="x", decision="created", rule="r")], ok)["problems"] == ["1 decision names no raw candidate"]


def test_decision_of_rejects_an_unknown_decision_and_counts_every_kind() -> None:
    import pytest

    with pytest.raises(ValueError):
        decision_of("a", title="a", source="x", decision="rejected", rule="r")
    d = decision_of("a" * 700, title="t" * 400, source="news", decision="already_covered", rule="site_covers", target="/blog/x", detail={"score": 0.9})
    assert len(d["candidateKey"]) == 600 and len(d["title"]) == 300 and d["target"] == "/blog/x" and d["detail"] == {"score": 0.9}
    counts = decision_counts([d, d])
    assert set(counts) == set(DECISIONS) and counts["already_covered"] == 2 and counts["created"] == 0


async def test_more_than_twenty_rejections_are_each_decided(llm: Any) -> None:
    # The funnel keeps 20 example drops; the decisions keep every one.
    ideas = [{"keyword": f"kubernetes question {i}", "searchVolume": 0} for i in range(30)]
    web = DiscoveryWeb(x_configured=False, news_enabled=False, gaps=[], ideas=[], dfs_enabled=True, dfs_answer={"ideas": ideas, "costUsd": 0.01, "seeds": 1})
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert r["outputs"]["outcome"] == "nothing_found"
    own = _every_raw_has_one_decision(web)
    assert len(own) == 30 and {d["decision"] for d in own} == {"no_demand"}


async def test_a_zero_result_run_says_why_for_every_source(llm: Any) -> None:
    ideas = [{"keyword": f"kubernetes question {i}", "searchVolume": 0} for i in range(3)]
    web = DiscoveryWeb(
        due={**dict.fromkeys(SOURCES, True), "gsc": False},
        x_answers={"trends:1": WebAppError(429, "X asked to wait (rate limit)", "x_rate_limited")},
        queries=[],
        news_enabled=False,
        ideas=[],
        dfs_enabled=True,
        dfs_answer={"ideas": ideas, "costUsd": 0.01, "seeds": 1},
    )
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert r["outputs"]["outcome"] == "nothing_found"
    why = web.finished[0]["ledger"]["zeroResult"]
    assert set(why) == set(SOURCES)
    assert why["x"].startswith("Provider limit:")  # rate-limited mid-run
    assert why["dataforseo"] == "Found 3 candidates, all filtered: 3 no demand."
    assert why["gsc"].startswith("Not due:")
    assert why["news"].startswith("Off:")
    assert why["ideas"].startswith("Asked; returned nothing.")
    _every_raw_has_one_decision(web)


async def test_an_older_web_app_without_decisions_still_checks_the_funnel(llm: Any) -> None:
    web = DiscoveryWeb(x_configured=False, news_enabled=False, decide=False)
    r = await run(memory_container(settings(), llm=llm, web=web))
    assert r["outputs"]["outcome"] == "topics_found"
    led = web.finished[0]["ledger"]
    assert led["accounting"]["ok"] is True and "decisions" not in led


async def test_a_replayed_run_sends_the_same_candidate_keys(llm: Any) -> None:
    # The web app makes (run_id, candidate_key) idempotent; a replay must reproduce the same keys to be deduplicated.
    a, b = DiscoveryWeb(x_configured=False, news_enabled=False), DiscoveryWeb(x_configured=False, news_enabled=False)
    await run(memory_container(settings(), llm=llm, web=a))
    await run(memory_container(settings(), llm=llm, web=b))
    assert [t["candidateKey"] for t in a.stored] == [t["candidateKey"] for t in b.stored]


async def test_mcp_flow_run_views_carry_the_decision_counts(llm: Any) -> None:
    from app.runs import view

    web = DiscoveryWeb(x_configured=False, news_enabled=False)
    r = await run(memory_container(settings(), llm=llm, web=web))
    v = view({"run_id": r["run_id"], "flow_name": "find_content_topics_flow", "status": "succeeded", "outputs": r["outputs"]})
    assert v["discovery_decisions"]["created"] == len(web.stored) and set(v["discovery_decisions"]) == set(DECISIONS)
    assert v["discovery_accounting"] == {"ok": True, "problems": []}
    assert "discovery_decisions" not in view({"run_id": "x", "flow_name": "report_flow", "outputs": {"result": {"x": 1}}})


# --- KAN-239: discovery validates the topics it found in the same run ------------------------------------------------


def _topic(i: int) -> dict[str, Any]:
    tid = f"00000000-0000-4000-8000-{i:012d}"
    return {"id": tid, "title": f"Kubernetes topic {i}", "summary": "What happened.", "keywords": ["k8s"], "sources": [{"kind": "news", "url": "https://kubernetes.io/blog/x"}], "signals": {}, "keywordMetrics": [], "searchConsole": {"outcome": "valid"}}


@dataclass
class ValidatingWeb(DiscoveryWeb):
    """The web app's validation queue: each claim takes the next `limit` topics; the store answers what it stored."""

    queue: list[dict[str, Any]] = field(default_factory=list)
    claim_raises: Exception | None = None
    claims: list[dict[str, Any]] = field(default_factory=list)
    results: list[dict[str, Any]] = field(default_factory=list)
    unscheduled: int = 2

    async def editorial_validation_claim(self, body: dict[str, Any]) -> dict[str, Any]:
        self.claims.append(body)
        if self.claim_raises:
            raise self.claim_raises
        took, self.queue = self.queue[: body["limit"]], self.queue[body["limit"] :]
        return {"topics": took, "exhausted": 0, "existingTitles": [], "categories": ["kubernetes"]}

    async def editorial_validation_store(self, body: dict[str, Any]) -> dict[str, Any]:
        self.results.extend(body["results"])
        return {"results": [{"candidateId": r["candidateId"], "stored": True, "outcome": r["outcome"], "status": "new"} for r in body["results"]], "validUnscheduled": self.unscheduled}


@dataclass
class Strategist:
    verdicts: dict[str, str] = field(default_factory=dict)
    raises: Exception | None = None
    calls: int = 0
    omit: set[str] = field(default_factory=set)  # topics it gives no decision for (they fail)

    async def __call__(self, topics: list[dict[str, Any]], site: str, existing: list[str], notes: str) -> Any:
        from app.flows.topic_validation import StrategistRun

        self.calls += 1
        if self.raises:
            raise self.raises
        return StrategistRun("completed", [{"topic_id": t["id"], "verdict": self.verdicts.get(t["id"], "valid"), "explanation": "Checked."} for t in topics if t["id"] not in self.omit], cost_usd=0.01, tokens=100)


def _validating(llm: Any, web: ValidatingWeb, strategist: Strategist) -> Any:
    c = memory_container(settings(), llm=llm, web=web)
    c.deps.extra["strategist"] = strategist
    return c


async def test_kan239_discovery_validates_what_it_found_and_hands_valid_topics_to_scheduling(llm: Any) -> None:
    from app.workflows.catalogue import schedule_after_discovery, validate_after_discovery

    topics = [_topic(i) for i in range(1, 4)]
    web = ValidatingWeb(news_enabled=False, pending=3, queue=topics, unscheduled=2)
    strat = Strategist(verdicts={topics[1]["id"]: "invalid"})
    r = await run(_validating(llm, web, strat))
    assert r["status"] == "succeeded", r
    res = r["outputs"]["result"]
    assert web.claims[0] == {"runId": r["run_id"], "candidateIds": [], "limit": 10}
    assert {x["outcome"] for x in web.results} == {"valid", "invalid"} and len(web.results) == 3
    assert res["validation"] == {"claimed": 3, "rounds": 1, "valid": 2, "invalid": 1, "held": 0, "failed": 0}
    assert "pending_validation" not in res and res["valid_waiting"] == 2
    assert validate_after_discovery({"outputs": r["outputs"]}) is None  # nothing left for the separate validator
    assert schedule_after_discovery({"outputs": r["outputs"]}) == {}  # ranking and scheduling follow as before
    assert r["cost_usd"] > 0 or r.get("total_cost_usd", 0) > 0


async def test_kan239_more_topics_than_its_rounds_take_are_left_to_the_validation_flow(llm: Any) -> None:
    from app.flows.find_content_topics import VALIDATE_ROUNDS
    from app.workflows.catalogue import schedule_after_discovery, validate_after_discovery

    web = ValidatingWeb(news_enabled=False, pending=35, queue=[_topic(i) for i in range(1, 36)])
    r = await run(_validating(llm, web, Strategist()))
    res = r["outputs"]["result"]
    assert len(web.claims) == VALIDATE_ROUNDS and len(web.results) == VALIDATE_ROUNDS * 10
    assert res["pending_validation"] == 35 - VALIDATE_ROUNDS * 10 and "valid_waiting" not in res
    assert validate_after_discovery({"outputs": r["outputs"]}) == {}
    assert schedule_after_discovery({"outputs": r["outputs"]}) is None  # validation first, then scheduling


async def test_kan239_the_llm_budget_stops_validation_and_leaves_the_rest_waiting(llm: Any) -> None:
    from app.llm import BudgetExceeded

    web = ValidatingWeb(news_enabled=False, pending=3, queue=[_topic(i) for i in range(1, 4)])
    r = await run(_validating(llm, web, Strategist(raises=BudgetExceeded("team", "moks-cms budget reached"))))
    assert r["status"] in ("succeeded", "partial"), r
    res = r["outputs"]["result"]
    assert {x["outcome"] for x in web.results} == {"failed"}  # never let through
    assert res["validation"]["stopped"] == "budget" and res["validation"]["failed"] == 3
    assert len(web.claims) == 1  # no second round after the budget stop
    # KAN-188 finding 11: the failed topics are still waiting, so the validation flow's trigger takes them.
    assert res["pending_validation"] == 3 and "valid_waiting" not in res


async def test_kan188_a_topic_that_fails_in_a_short_claim_is_left_for_the_validation_flow(llm: Any) -> None:
    from app.workflows.catalogue import validate_after_discovery

    topics = [_topic(i) for i in range(1, 4)]
    web = ValidatingWeb(news_enabled=False, pending=3, queue=topics, unscheduled=1)
    r = await run(_validating(llm, web, Strategist(omit={topics[2]["id"]})))
    res = r["outputs"]["result"]
    assert res["validation"] == {"claimed": 3, "rounds": 1, "valid": 2, "invalid": 0, "held": 0, "failed": 1}
    assert res["pending_validation"] == 1
    assert validate_after_discovery({"outputs": r["outputs"]}) == {}


async def test_kan239_a_validation_failure_never_fails_discovery(llm: Any) -> None:
    from app.workflows.catalogue import validate_after_discovery

    web = ValidatingWeb(news_enabled=False, pending=4, claim_raises=WebAppError(503, "unavailable"))
    strat = Strategist()
    r = await run(_validating(llm, web, strat))
    assert r["outputs"]["outcome"] == "topics_found"
    res = r["outputs"]["result"]
    assert res["pending_validation"] == 4 and res["validation"]["stopped"] == "error" and strat.calls == 0
    assert validate_after_discovery({"outputs": r["outputs"]}) == {}  # the validation flow takes them


async def test_kan239_nothing_waiting_validates_nothing(llm: Any) -> None:
    web = ValidatingWeb(news_enabled=False, pending=0, queue=[_topic(1)])
    strat = Strategist()
    r = await run(_validating(llm, web, strat))
    assert web.claims == [] and strat.calls == 0 and "validation" not in r["outputs"]["result"]
