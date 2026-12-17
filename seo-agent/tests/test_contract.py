"""Contract: every call HttpWebApp makes matches a route of the web app's callback server (internal-server.ts).

The route table is parsed from the TypeScript source, so a renamed path or changed method on either side fails here
instead of in production.
"""

from __future__ import annotations

import re

import httpx
import pytest

from app.webapp import HttpWebApp
from tests.moks_cms import www

SERVER = "src/lib/seo-agent/internal-server.ts"
UUID = "11111111-1111-4111-8111-111111111111"


def routes() -> list[tuple[str, re.Pattern[str]]]:
    src = www(SERVER).read_text()
    out = []
    for method, pattern in re.findall(r'\["(GET|POST)", /(\^[^,]+\$)/,', src):
        out.append((method, re.compile(pattern.replace("\\/", "/"))))
    assert len(out) >= 10, "could not parse the route table"
    return out


async def test_every_client_call_hits_a_server_route() -> None:
    seen: list[tuple[str, str, str | None]] = []

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append((req.method, req.url.path, req.headers.get("authorization")))
        return httpx.Response(200, json={"articles": [], "queries": [], "items": [], "articleIds": [], "topics": []})

    web = HttpWebApp("http://web:9465", "c" * 40, transport=httpx.MockTransport(handler))
    await web.article_context(UUID, {})
    await web.validate(UUID, {})
    await web.save_draft(UUID, {})
    await web.store_draft_media(UUID, {})
    await web.set_draft_status(UUID, "generation_failed")
    await web.publish(UUID, UUID, [])
    await web.verify(UUID, 1, False)
    await web.submit(UUID)
    await web.read_article("/blog/x")
    await web.published_articles()
    await web.gsc_queries(topic="istio")
    await web.fetch_docs("https://kubernetes.io/")
    await web.fetch_docs("https://openai.com/", run_id="r")
    await web.check_links({"urls": ["https://kubernetes.io/"], "runId": "r"})
    await web.weekly_candidates(5)
    await web.plan_links(UUID, [])
    await web.calendar_brief(UUID)
    await web.save_sections(UUID, {})  # D-346
    # D-179 research briefs and draft images
    await web.save_research({})
    await web.research_search({})
    await web.web_search("r", "q")
    await web.official_site("r", "n")
    await web.latest_research(UUID)
    await web.latest_research(UUID, UUID)
    await web.plan_draft_images(UUID, {})
    await web.settle_draft_images(UUID, {})
    await web.git_lab_source(UUID, {})  # D-201
    await web.git_lab_report(UUID, {})
    await web.lab_evidence({})  # D-408: the CMS countersigns a run's signed Lab evidence
    await web.lab_media(UUID, {})  # KAN-215: the Lab Manager sends a run's captures and renders
    await web.lab_media_brand({})  # D-432: the FFmpeg pass that brands clips and recordings
    await web.claim_pilot(UUID)  # KAN-238: the claim-verification pilot's source and result callbacks
    await web.claim_result(UUID, {})
    await web.reverify_next({"runId": "r"})  # D-291
    await web.reverify_report({"runId": "r", "postId": UUID, "results": []})
    # v4
    await web.run_job("gsc_sync", "2026-11-10", "schedule")
    await web.queue_next("rag_sync")  # D-171
    await web.draft_summary(UUID)
    # Calendar publication (D-181): publish_flow's calendar mode
    await web.claim_publication(UUID, UUID)
    await web.publish_publication(UUID)
    await web.publish_publication(UUID, "run-1")  # D-340: the run that holds the claim
    await web.verify_publication(UUID, 1, False)
    await web.reconcile_drafts(2100)  # the sweep's drafts left generating without a run
    await web.reject_draft(UUID, "r", "admin")
    await web.add_review_note(UUID, "n", "admin")
    # The content calendar for the admin MCP tools
    await web.calendar_list({"from": "2026-12-01", "to": None, "limit": 50})
    await web.calendar_inventory({"category": None, "limit": 20})  # KAN-170
    await web.calendar_add({"title": "A topic", "actor": "mcp:t"})
    await web.calendar_update(UUID, {"notes": "n", "actor": "mcp:t"})
    # The admin MCP server's site areas (D-210): each names the grant
    await web.mcp_posts("g", {"status": "draft", "type": None})
    await web.mcp_post("g", {"id": UUID})
    await web.mcp_update_post_metadata("g", UUID, {"version": 1, "title": "t"})
    await web.mcp_mark_draft_flag_fixed("g", UUID, {"version": 1, "incomplete": True})
    await web.mcp_improve_calendar_item("g", UUID, {"comments": "c"})  # KAN-120
    await web.mcp_backup_status("g")
    await web.mcp_backups("g", {"limit": 10})  # D-375
    await web.mcp_backup("g", UUID)
    await web.mcp_start_backup("g", "full")
    await web.mcp_settings_groups("g")
    await web.mcp_settings("g", "editorial")
    await web.mcp_media_jobs("g", {"limit": 5})
    await web.mcp_purge_cache("g", ["/"])
    await web.mcp_users("g", {"role": None})
    await web.review_queue({"sort": "priority"})
    await web.draft_diff(UUID)
    await web.open_draft_articles(10)
    for name in ("overview", "traffic-change", "keywords", "page-report", "audit-issues", "llm-usage", "ai-visibility", "backlinks", "tracked-keywords"):
        await web.data(name, {})
    await web.topics()
    await web.report_generate("weekly")
    await web.report_narrative(UUID, "text", {"ok": True})
    await web.report_notify(UUID)
    await web.report_pdf(UUID, b"%PDF-1.4")
    # CrewAI console reports (D-102)
    await web.site_report_data(UUID)
    await web.site_report_analysis(UUID, {}, {}, {})
    await web.site_report_pdf(UUID, b"%PDF-1.4")
    await web.site_report_notify(UUID)
    await web.cluster_ask_gaps()
    await web.agent_skills()
    await web.crew_configs()
    await web.run_history_settings()
    # Hybrid RAG reindex (D-107)
    await web.rag_posts()
    await web.rag_sync_post("blog", "x")
    await web.rag_queue_posts([{"collection": "blog", "slug": "x"}])
    # X topic spikes (D-140)
    await web.x_topics_plan()
    await web.x_topics_check("Kubernetes", "kubernetes")
    await web.x_topics_finish({"spikes": [], "requestsSent": 0, "checked": 0, "refused": [], "notChecked": 0, "status": "succeeded"})
    # topic discovery (D-150)
    await web.editorial_discovery_plan()
    await web.editorial_discovery_x({"kind": "trends", "runId": "run-1", "woeid": 1})
    await web.editorial_discovery_seo_signals()
    await web.editorial_discovery_candidates({"runId": "run-1", "candidates": []})
    await web.editorial_discovery_finish({"runId": "run-1", "status": "succeeded", "sources": {"x": {"status": "empty", "found": 0}}})
    await web.editorial_discovery_dataforseo({"runId": "run-1"})
    # topic validation and scheduling (D-178)
    await web.editorial_validation_claim({"runId": "run-1", "candidateIds": [], "limit": 10})
    await web.editorial_validation_store({"runId": "run-1", "results": [{"candidateId": UUID, "outcome": "held", "explanation": "Held."}]})
    await web.editorial_schedule_candidates({"runId": "run-1", "candidateIds": []})
    await web.editorial_schedule_commit({"runId": "run-1", "method": "weights-v1", "ranked": [], "selected": []})
    await web.quality_images(UUID)  # D-180
    await web.quality_image_data(UUID, "body:1")
    await web.quality_visual_result(UUID, {"flowRunId": "run-1", "audits": []})
    await web.quality_article(UUID)
    await web.quality_editorial_result(UUID, {"flowRunId": "run-1", "error": "x"})
    # SEO feedback loop (D-156)
    await web.editorial_feedback_training({"runId": "run-1"})
    await web.editorial_feedback_model({"runId": "run-1", "passed": False, "coefficients": {"freshness": 0.5}, "intercept": -0.2, "means": {"freshness": 0.4}, "metrics": {"auc_model": 0.55, "ci_low": -0.1}, "nSamples": 40, "note": "not better than the weights"})
    # performance intelligence (D-182)
    await web.performance_audit_data({"runId": "run-1", "windowDays": 30})
    await web.performance_audit_store({"runId": "run-1", "windowDays": 30, "status": "complete"})
    await web.performance_strategy_data({"runId": "run-1"})
    await web.performance_strategy_store({"runId": "run-1", "status": "complete"})
    # promotion
    await web.promo_collect(UUID, 3)
    await web.promo_save_drafts(UUID, [], "run-1")
    await web.promo_idea_signals()
    await web.promo_save_ideas([], "run-1")
    # image and video generation (D-112)
    await web.media_create({})
    await web.media_job(UUID, "run-1")
    await web.media_progress(UUID, {})
    await web.media_generate(UUID, {})
    await web.media_poll(UUID, {})
    await web.media_output(UUID, UUID, "run-1")
    await web.media_complete(UUID, {})
    await web.media_fail(UUID, {})
    # news desk
    await web.news_fetch({"url": "https://e.org/f", "purpose": "feed"})
    await web.news_schedule_calendar({})
    await web.news_site_signals()
    await web.news_notify({})
    await web.news_collect_performance()
    # KAN-206 / D-411 stage ledger
    await web.stage_checkpoint({"op": "count_uncertain"})
    await web.close()
    called = {m for m in dir(HttpWebApp) if not m.startswith("_") and m != "close"}
    assert len(seen) >= len(called), "a client method is not exercised by this contract test"
    table = routes()
    for method, path, auth in seen:
        assert path.startswith("/internal/seo-agent/"), path
        rel = path.removeprefix("/internal/seo-agent")
        assert any(m == method and p.match(rel) for m, p in table), f"{method} {rel} has no route in internal-server.ts"
        assert auth == f"Bearer {'c' * 40}"


async def test_web_app_errors_carry_status_and_transience() -> None:
    from app.webapp import WebAppError

    web = HttpWebApp("http://web:9465", "t", transport=httpx.MockTransport(lambda r: httpx.Response(403, json={"error": "No valid admin approval", "code": "approval_required"})))
    with pytest.raises(WebAppError) as e:
        await web.publish(UUID, "x", [])
    assert e.value.status == 403 and e.value.code == "approval_required" and not e.value.transient
    web2 = HttpWebApp("http://web:9465", "t", transport=httpx.MockTransport(lambda r: httpx.Response(503)))
    with pytest.raises(WebAppError) as e2:
        await web2.submit(UUID)
    assert e2.value.transient


async def test_site_area_calls_name_the_grant() -> None:
    """D-210: the web app checks the grant's scopes and admin itself, so every site-area call must carry it."""
    seen: list[tuple[str, str | None]] = []

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append((req.url.path, req.headers.get("x-mcp-grant")))
        return httpx.Response(200, json={})

    web = HttpWebApp("http://web:9465", "c" * 40, transport=httpx.MockTransport(handler))
    await web.mcp_posts("grant-7", {})
    await web.mcp_update_post_metadata("grant-7", UUID, {"version": 1, "title": "t"})
    await web.mcp_purge_cache("grant-7", ["/"])
    await web.mcp_users("grant-7", {})
    await web.close()
    assert len(seen) == 4 and all(g == "grant-7" for _p, g in seen)
