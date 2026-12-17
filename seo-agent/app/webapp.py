"""Client for the web app's internal callback API (moks-cms/src/lib/seo-agent/internal-server.ts).

Everything that already exists in v2 is called, not reimplemented: article context, the change-set validators, draft
storage, the link planner, publish/verify/submit, the SSRF-safe fetcher and the weekly rules/scoring. v4 adds the
existing sync/audit job runner, reports, ask-gap clustering, the review queue/diff and the dashboard read models (for
the admin MCP tools), all as thin wrappers over the same TypeScript functions the admin UI uses. The callback API
listens on a separate, cluster-internal port of the web pods (never routed by the ingress) and requires
SEO_AGENT_CALLBACK_TOKEN. Publishing additionally requires a human approval recorded by the web app (see publish()).
"""

from __future__ import annotations

import logging
import time
from contextvars import ContextVar
from typing import Any, Protocol
from urllib.parse import quote

import httpx

from . import lineage, narrate, tracing
from .runs import CURRENT_RUN_ID

# D-184: the Idempotency-Key for the one call being made now (SeoFlow.once). The web app does a callback with a key once
# per route and key and answers a repeat from the first time (src/lib/seo-agent/idempotency.ts). GET calls never carry it.
IDEMPOTENCY_KEY: ContextVar[str | None] = ContextVar("seo_callback_idempotency_key", default=None)

log = logging.getLogger("seo_agent.webapp")
# Housekeeping reads (cached settings), and rag_reindex_flow's per-post sync (the flow writes its own line for each
# post, with what came back): no line of their own in a run's log.
# backup_flow polls its backup every 15 s and says itself what changed: no line per poll either.
# The queue flows ask for one job at a time and write their own line per job (D-171).
QUIET_PATHS = ("/run-history/settings", "/flow-switches", "/rag/posts/sync", "/x-topics/check", "/backups/runs/", "/media-gen/", "/queue/")
# One queued job per call: an export with its media files can take a long time; the rest are minutes at most.
QUEUE_TIMEOUT_S = {"content_export": 1800.0}
QUEUE_DEFAULT_TIMEOUT_S = 900.0
# One post's sync waits for rag-api to embed it (30 s to minutes); the web app's own fetch gives up after 5 minutes.
RAG_SYNC_TIMEOUT_S = 330.0
# media_generate waits for the image model: up to four requests of 280 s each.
MEDIA_TIMEOUT_S = 1200.0


class WebAppError(Exception):
    def __init__(self, status: int, message: str, code: str = "error"):
        super().__init__(f"{status} {code}: {message}")
        self.status = status
        self.code = code
        self.message = message

    @property
    def transient(self) -> bool:
        return self.status in (0, 408, 425, 429, 500, 502, 503, 504)


class WebApp(Protocol):
    async def article_context(self, article_id: str, body: dict[str, Any]) -> dict[str, Any]: ...
    async def validate(self, article_id: str, body: dict[str, Any]) -> dict[str, Any]: ...
    async def save_draft(self, draft_id: str, body: dict[str, Any]) -> dict[str, Any]: ...
    async def store_draft_media(self, draft_id: str, body: dict[str, Any]) -> dict[str, Any]: ...
    async def set_draft_status(self, draft_id: str, status: str, reason: str | None = None) -> dict[str, Any]: ...
    async def publish(self, draft_id: str, approval_id: str, accepted_change_ids: list[str], edits: dict[str, str] | None = None) -> dict[str, Any]: ...
    async def verify(self, draft_id: str, attempt: int, final: bool) -> dict[str, Any]: ...
    async def submit(self, draft_id: str) -> dict[str, Any]: ...
    async def read_article(self, ref: str) -> dict[str, Any]: ...
    async def published_articles(self) -> list[dict[str, Any]]: ...
    async def gsc_queries(self, *, topic: str | None = None, article_id: str | None = None, limit: int = 20) -> list[dict[str, Any]]: ...
    # Phase 01 row 29 (G-PERF-4): the same queries for up to 100 articles in one call, by article id.
    async def gsc_queries_for_articles(self, article_ids: list[str], limit: int = 20) -> dict[str, list[dict[str, Any]]]: ...
    # KAN-109: documents=True (research mode with Docling) returns a PDF or Office file whole, base64, under "document".
    async def fetch_docs(self, url: str, run_id: str | None = None, *, documents: bool = False) -> dict[str, Any]: ...
    async def check_links(self, body: dict[str, Any]) -> dict[str, Any]: ...
    # D-191: the researcher's live Google searches (DataForSEO), recorded for the run.
    async def web_search(self, run_id: str, query: str) -> dict[str, Any]: ...
    async def official_site(self, run_id: str, name: str) -> dict[str, Any]: ...
    # D-214: release versions from the official registries' APIs (Terraform Registry, HashiCorp releases, PyPI, npm).
    async def release_versions(self, ecosystem: str, name: str, version: str | None = None) -> dict[str, Any]: ...
    async def weekly_candidates(self, limit: int) -> dict[str, Any]: ...
    async def plan_links(self, article_id: str, candidates: list[dict[str, Any]]) -> dict[str, Any]: ...
    async def calendar_brief(self, calendar_id: str) -> dict[str, Any]: ...
    # D-346: rewritten sections of a calendar item's post, spliced into the post as it is now (dry_run: only checked).
    async def save_sections(self, calendar_id: str, body: dict[str, Any]) -> dict[str, Any]: ...
    # D-179: research briefs and the images of drafts written from them.
    async def save_research(self, body: dict[str, Any]) -> dict[str, Any]: ...
    async def research_search(self, body: dict[str, Any]) -> dict[str, Any]: ...
    async def latest_research(self, calendar_id: str, research_id: str | None = None) -> dict[str, Any]: ...
    # KAN-177 (D-391): a resumed run asks for the item's research checkpoint with these inputs ({stage, inputsHash, runId}).
    async def reuse_checkpoint(self, calendar_id: str, body: dict[str, Any]) -> dict[str, Any]: ...
    # KAN-206 (D-411): the stage ledger (app/workflows/stages.py WebCheckpointStore): {op, ...} → {result}.
    async def stage_checkpoint(self, body: dict[str, Any]) -> dict[str, Any]: ...
    async def plan_draft_images(self, calendar_id: str, body: dict[str, Any]) -> dict[str, Any]: ...
    async def settle_draft_images(self, calendar_id: str, body: dict[str, Any]) -> dict[str, Any]: ...
    async def git_lab_source(self, calendar_id: str, body: dict[str, Any]) -> dict[str, Any]: ...
    async def git_lab_report(self, calendar_id: str, body: dict[str, Any]) -> dict[str, Any]: ...
    async def lab_evidence(self, body: dict[str, Any]) -> dict[str, Any]: ...
    async def lab_media(self, experiment_id: str, body: dict[str, Any]) -> dict[str, Any]: ...
    async def lab_media_brand(self, body: dict[str, Any]) -> dict[str, Any]: ...
    async def reverify_next(self, body: dict[str, Any]) -> dict[str, Any]: ...
    async def reverify_report(self, body: dict[str, Any]) -> dict[str, Any]: ...
    async def claim_pilot(self, draft_id: str) -> dict[str, Any]: ...
    async def claim_result(self, draft_id: str, body: dict[str, Any]) -> dict[str, Any]: ...
    async def run_job(self, job_type: str, slot: str | None, trigger: str) -> dict[str, Any]: ...
    async def queue_next(self, kind: str) -> dict[str, Any]: ...
    async def draft_summary(self, draft_id: str) -> dict[str, Any]: ...
    async def claim_publication(self, publication_id: str, run_id: str) -> dict[str, Any]: ...
    async def publish_publication(self, publication_id: str, run_id: str | None = None) -> dict[str, Any]: ...
    async def verify_publication(self, publication_id: str, attempt: int, final: bool) -> dict[str, Any]: ...
    async def reconcile_drafts(self, older_than_s: float) -> dict[str, Any]: ...
    async def reject_draft(self, draft_id: str, reason: str | None, actor: str) -> dict[str, Any]: ...
    async def add_review_note(self, draft_id: str, note: str, actor: str) -> dict[str, Any]: ...
    # The content calendar for the admin MCP tools (app/mcp/calendar_tools.py). A topic is added without a date.
    async def calendar_list(self, params: dict[str, Any]) -> dict[str, Any]: ...
    async def calendar_inventory(self, params: dict[str, Any]) -> dict[str, Any]: ...
    async def calendar_add(self, body: dict[str, Any]) -> dict[str, Any]: ...
    async def calendar_update(self, item_id: str, body: dict[str, Any]) -> dict[str, Any]: ...
    # The admin MCP server's content, CMS and user areas (app/mcp/site_tools.py, D-210). `grant` is the OAuth grant of the
    # client's token: the web app checks its scopes and its admin again (src/lib/seo-agent/callbacks-mcp.ts).
    async def mcp_posts(self, grant: str, params: dict[str, Any]) -> dict[str, Any]: ...
    async def mcp_post(self, grant: str, params: dict[str, Any]) -> dict[str, Any]: ...
    async def mcp_update_post_metadata(self, grant: str, post_id: str, body: dict[str, Any]) -> dict[str, Any]: ...
    async def mcp_mark_draft_flag_fixed(self, grant: str, post_id: str, body: dict[str, Any]) -> dict[str, Any]: ...
    async def mcp_improve_calendar_item(self, grant: str, item_id: str, body: dict[str, Any]) -> dict[str, Any]: ...
    async def mcp_backup_status(self, grant: str) -> dict[str, Any]: ...
    async def mcp_backups(self, grant: str, params: dict[str, Any]) -> dict[str, Any]: ...
    async def mcp_backup(self, grant: str, backup_id: str) -> dict[str, Any]: ...
    async def mcp_start_backup(self, grant: str, type: str) -> dict[str, Any]: ...
    async def mcp_settings_groups(self, grant: str) -> dict[str, Any]: ...
    async def mcp_settings(self, grant: str, group: str) -> dict[str, Any]: ...
    async def mcp_media_jobs(self, grant: str, params: dict[str, Any]) -> dict[str, Any]: ...
    async def mcp_purge_cache(self, grant: str, paths: list[str]) -> dict[str, Any]: ...
    async def mcp_users(self, grant: str, params: dict[str, Any]) -> dict[str, Any]: ...
    async def review_queue(self, params: dict[str, Any]) -> dict[str, Any]: ...
    async def draft_diff(self, draft_id: str) -> dict[str, Any]: ...
    async def open_draft_articles(self, limit: int) -> list[str]: ...
    async def data(self, name: str, params: dict[str, Any]) -> dict[str, Any]: ...
    async def topics(self) -> list[dict[str, Any]]: ...
    async def report_generate(self, period: str) -> dict[str, Any]: ...
    async def report_narrative(self, report_id: str, narrative: str, check: dict[str, Any]) -> dict[str, Any]: ...
    async def report_notify(self, report_id: str) -> dict[str, Any]: ...
    async def report_pdf(self, report_id: str, pdf: bytes) -> dict[str, Any]: ...
    # CrewAI console reports (moks-cms/src/lib/reports/callbacks.ts, D-102)
    async def site_report_data(self, report_id: str) -> dict[str, Any]: ...
    async def site_report_analysis(self, report_id: str, analysis: dict[str, Any], check: dict[str, Any], crew: dict[str, Any]) -> dict[str, Any]: ...
    async def site_report_pdf(self, report_id: str, pdf: bytes) -> dict[str, Any]: ...
    async def site_report_notify(self, report_id: str) -> dict[str, Any]: ...
    async def cluster_ask_gaps(self) -> dict[str, Any]: ...
    # Promotion (moks-cms/src/lib/seo-agent/callbacks-promotion.ts)
    async def promo_collect(self, article_id: str | None, limit: int | None) -> dict[str, Any]: ...
    async def promo_save_drafts(self, article_id: str, posts: list[dict[str, Any]], run_id: str | None) -> dict[str, Any]: ...
    async def promo_idea_signals(self) -> dict[str, Any]: ...
    async def promo_save_ideas(self, ideas: list[dict[str, Any]], run_id: str | None) -> dict[str, Any]: ...
    # News desk (moks-cms/src/lib/news/callbacks.ts)
    async def news_fetch(self, body: dict[str, Any]) -> dict[str, Any]: ...
    async def news_schedule_calendar(self, body: dict[str, Any]) -> dict[str, Any]: ...
    async def jobs_draft_ideas(self, body: dict[str, Any]) -> dict[str, Any]: ...
    async def custom_crews(self) -> list[dict[str, Any]]: ...
    async def custom_flows(self) -> list[dict[str, Any]]: ...
    async def custom_save_draft(self, body: dict[str, Any]) -> dict[str, Any]: ...
    async def news_site_signals(self) -> dict[str, Any]: ...
    async def news_notify(self, body: dict[str, Any]) -> dict[str, Any]: ...
    async def news_collect_performance(self) -> dict[str, Any]: ...
    async def agent_skills(self) -> list[dict[str, Any]]: ...
    async def crew_configs(self) -> list[dict[str, Any]]: ...
    async def run_history_settings(self) -> dict[str, Any]: ...
    async def flow_switches(self) -> dict[str, Any]: ...
    # Hybrid RAG reindex (moks-cms src/lib/rag/callbacks.ts, D-107): the web app writes cms_content, never this agent.
    async def rag_posts(self) -> dict[str, Any]: ...
    async def rag_sync_post(self, collection: str, slug: str) -> dict[str, Any]: ...
    async def rag_queue_posts(self, posts: list[dict[str, str]]) -> dict[str, Any]: ...
    # X topic spikes (moks-cms src/lib/seo-intel/x-topics-callbacks.ts, D-140): the web app holds X_BEARER_TOKEN.
    async def x_topics_plan(self) -> dict[str, Any]: ...
    async def x_topics_check(self, label: str, query: str) -> dict[str, Any]: ...
    async def x_topics_finish(self, body: dict[str, Any]) -> dict[str, Any]: ...
    # Topic discovery (moks-cms src/lib/editorial/discovery.ts, D-150): the web app holds X_BEARER_TOKEN.
    async def editorial_discovery_plan(self) -> dict[str, Any]: ...
    async def editorial_discovery_x(self, body: dict[str, Any]) -> dict[str, Any]: ...
    async def editorial_discovery_seo_signals(self) -> dict[str, Any]: ...
    async def editorial_discovery_candidates(self, body: dict[str, Any]) -> dict[str, Any]: ...
    async def editorial_discovery_finish(self, body: dict[str, Any]) -> dict[str, Any]: ...
    async def editorial_discovery_dataforseo(self, body: dict[str, Any]) -> dict[str, Any]: ...
    # Topic validation and scheduling (moks-cms src/lib/editorial/topic-flows.ts, D-178)
    async def editorial_validation_claim(self, body: dict[str, Any]) -> dict[str, Any]: ...
    async def editorial_validation_store(self, body: dict[str, Any]) -> dict[str, Any]: ...
    async def editorial_schedule_candidates(self, body: dict[str, Any]) -> dict[str, Any]: ...
    async def editorial_schedule_commit(self, body: dict[str, Any]) -> dict[str, Any]: ...
    # Article quality validation (moks-cms src/lib/editorial/quality/callbacks.ts, D-180): reads and reports, never edits.
    async def quality_images(self, quality_run_id: str) -> dict[str, Any]: ...
    async def quality_image_data(self, quality_run_id: str, key: str) -> dict[str, Any]: ...
    async def quality_visual_result(self, quality_run_id: str, body: dict[str, Any]) -> dict[str, Any]: ...
    async def quality_article(self, quality_run_id: str) -> dict[str, Any]: ...
    async def quality_editorial_result(self, quality_run_id: str, body: dict[str, Any]) -> dict[str, Any]: ...
    # SEO feedback loop (moks-cms src/lib/editorial/feedback.ts, D-156)
    async def editorial_feedback_training(self, body: dict[str, Any]) -> dict[str, Any]: ...
    async def editorial_feedback_model(self, body: dict[str, Any]) -> dict[str, Any]: ...
    # SEO strategy and content performance intelligence (moks-cms src/lib/seo-intel/performance/callbacks.ts, D-182)
    async def performance_audit_data(self, body: dict[str, Any]) -> dict[str, Any]: ...
    async def performance_audit_store(self, body: dict[str, Any]) -> dict[str, Any]: ...
    async def performance_strategy_data(self, body: dict[str, Any]) -> dict[str, Any]: ...
    async def performance_strategy_store(self, body: dict[str, Any]) -> dict[str, Any]: ...
    # Site backups (moks-cms/src/lib/backup/callbacks.ts, D-108)
    async def backup_start(self, backup_type: str, flow_run_id: str | None) -> dict[str, Any]: ...
    async def backup_run(self, backup_id: str) -> dict[str, Any]: ...
    async def backup_notify(self, backup_id: str, flow_run_id: str | None) -> dict[str, Any]: ...
    # Image and video generation (moks-cms/src/lib/media-gen/callbacks.ts, D-112)
    async def media_create(self, body: dict[str, Any]) -> dict[str, Any]: ...
    async def media_job(self, job_id: str, run_id: str) -> dict[str, Any]: ...
    async def media_progress(self, job_id: str, body: dict[str, Any]) -> dict[str, Any]: ...
    async def media_generate(self, job_id: str, body: dict[str, Any]) -> dict[str, Any]: ...
    async def media_poll(self, job_id: str, body: dict[str, Any]) -> dict[str, Any]: ...
    async def media_output(self, output_id: str, job_id: str, run_id: str) -> dict[str, Any]: ...
    async def media_complete(self, job_id: str, body: dict[str, Any]) -> dict[str, Any]: ...
    async def media_fail(self, job_id: str, body: dict[str, Any]) -> dict[str, Any]: ...


# How long a call to the web app may take unless the call sets its own; a documentation fetch uses it.
WEBAPP_TIMEOUT_S = 60


class HttpWebApp:
    def __init__(self, base_url: str, token: str, timeout_s: float = WEBAPP_TIMEOUT_S, transport: httpx.AsyncBaseTransport | None = None):
        self.client = httpx.AsyncClient(
            base_url=f"{base_url.rstrip('/')}/internal/seo-agent",
            headers={"Authorization": f"Bearer {token}", "User-Agent": "seo-agent/4"},
            timeout=timeout_s,
            transport=transport,
            follow_redirects=False,
        )

    async def close(self) -> None:
        await self.client.aclose()

    async def _req(self, method: str, path: str, **kw: Any) -> Any:
        started = time.monotonic()
        try:
            # traceparent: the web app's handling of this call joins the flow run's trace. X-Flow-Run-Id: which run
            # asked (D-170), so what the web app records for it (an SEO job's row) can point back to the run.
            headers = lineage.headers(tracing.inject(dict(kw.pop("headers", None) or {})))  # KAN-205: + lineage baggage
            if (run_id := CURRENT_RUN_ID.get()) is not None:
                headers.setdefault("X-Flow-Run-Id", str(run_id))
            if method != "GET" and (key := IDEMPOTENCY_KEY.get()):
                headers.setdefault("Idempotency-Key", key)
            r = await self.client.request(method, path, headers=headers, **kw)
        except httpx.HTTPError as e:
            _said(method, path, 0, started, error=f"unreachable ({type(e).__name__})")
            raise WebAppError(0, f"{type(e).__name__}", "unreachable") from e
        if r.status_code >= 400:
            try:
                j = r.json()
            except ValueError:
                j = {}
            err = WebAppError(r.status_code, str(j.get("error", r.reason_phrase))[:300], str(j.get("code", "error")))
            _said(method, path, r.status_code, started, error=f"{err.status} {err.code}: {err.message}")
            raise err
        data = r.json() if r.content else {}
        _said(method, path, r.status_code, started, answer=data)
        return data

    async def article_context(self, article_id: str, body: dict[str, Any]) -> dict[str, Any]:
        return await self._req("POST", f"/articles/{article_id}/context", json=body)

    async def validate(self, article_id: str, body: dict[str, Any]) -> dict[str, Any]:
        return await self._req("POST", f"/articles/{article_id}/validate", json=body)

    async def save_draft(self, draft_id: str, body: dict[str, Any]) -> dict[str, Any]:
        return await self._req("POST", f"/drafts/{draft_id}/save", json=body)

    async def store_draft_media(self, draft_id: str, body: dict[str, Any]) -> dict[str, Any]:
        return await self._req("POST", f"/drafts/{draft_id}/media", json=body)

    async def set_draft_status(self, draft_id: str, status: str, reason: str | None = None) -> dict[str, Any]:
        return await self._req("POST", f"/drafts/{draft_id}/status", json={"status": status, "reason": reason})

    async def publish(self, draft_id: str, approval_id: str, accepted_change_ids: list[str], edits: dict[str, str] | None = None) -> dict[str, Any]:
        # Idempotency-Key = the approval id: if a publish commits and its response is lost, the retry gets the earlier
        # success back instead of a 403 for the now-used approval (moks-cms/src/lib/seo-intel/publish.ts).
        return await self._req("POST", f"/drafts/{draft_id}/publish", json={"approvalId": approval_id, "acceptedChangeIds": accepted_change_ids, "edits": edits or {}}, headers={"Idempotency-Key": approval_id})

    async def verify(self, draft_id: str, attempt: int, final: bool) -> dict[str, Any]:
        return await self._req("POST", f"/drafts/{draft_id}/verify", json={"attempt": attempt, "final": final})

    async def submit(self, draft_id: str) -> dict[str, Any]:
        return await self._req("POST", f"/drafts/{draft_id}/submit", json={})

    # Calendar publication (D-181, moks-cms lib/editorial/publication-callbacks.ts): publish_flow's calendar mode. The
    # web app checks eligibility at the claim and again at the publish; a retried publish replays its result.
    async def claim_publication(self, publication_id: str, run_id: str) -> dict[str, Any]:
        return await self._req("POST", f"/editorial/publications/{publication_id}/claim", json={"runId": run_id})

    async def publish_publication(self, publication_id: str, run_id: str | None = None) -> dict[str, Any]:
        # D-340: the run that holds the claim says so; the web app refuses an attempt another run holds.
        body = {"runId": run_id} if run_id else {}
        return await self._req("POST", f"/editorial/publications/{publication_id}/publish", json=body, headers={"Idempotency-Key": f"publication:{publication_id}"})

    async def verify_publication(self, publication_id: str, attempt: int, final: bool) -> dict[str, Any]:
        return await self._req("POST", f"/editorial/publications/{publication_id}/verify", json={"attempt": attempt, "final": final})

    async def read_article(self, ref: str) -> dict[str, Any]:
        return await self._req("GET", "/articles/read", params={"ref": ref})

    async def published_articles(self) -> list[dict[str, Any]]:
        return (await self._req("GET", "/articles/published"))["articles"]

    async def gsc_queries(self, *, topic: str | None = None, article_id: str | None = None, limit: int = 20) -> list[dict[str, Any]]:
        params = {k: v for k, v in {"topic": topic, "articleId": article_id, "limit": str(limit)}.items() if v}
        return (await self._req("GET", "/gsc/queries", params=params))["queries"]

    async def gsc_queries_for_articles(self, article_ids: list[str], limit: int = 20) -> dict[str, list[dict[str, Any]]]:
        """Phase 01 row 29 (G-PERF-4): one call for up to 100 articles; an unknown id comes back with no queries."""
        return dict((await self._req("POST", "/gsc/queries/articles", json={"articleIds": article_ids, "limit": limit})).get("byArticle") or {})

    async def fetch_docs(self, url: str, run_id: str | None = None, *, documents: bool = False) -> dict[str, Any]:
        return await self._req("POST", "/fetch-docs", json={"url": url, **({"runId": run_id} if run_id else {}), **({"documents": True} if documents else {})})

    async def check_links(self, body: dict[str, Any]) -> dict[str, Any]:
        """KAN-133: a draft's links, each checked by the web app with a HEAD request. The answer takes as long as the
        links do (the admin's crawler timeout per request, links.check.draftConcurrency at a time), so only the
        connection has a time limit here; the flow run's own time limit bounds the rest."""
        return await self._req("POST", "/editorial/link-check", json=body, timeout=httpx.Timeout(None, connect=WEBAPP_TIMEOUT_S))

    async def web_search(self, run_id: str, query: str) -> dict[str, Any]:
        return await self._req("POST", "/editorial/research/web-search", json={"runId": run_id, "query": query}, timeout=60)

    async def official_site(self, run_id: str, name: str) -> dict[str, Any]:
        return await self._req("POST", "/editorial/research/official-site", json={"runId": run_id, "name": name}, timeout=60)

    async def release_versions(self, ecosystem: str, name: str, version: str | None = None) -> dict[str, Any]:
        return await self._req("POST", "/editorial/research/release-versions", json={"ecosystem": ecosystem, "name": name, **({"version": version} if version else {})}, timeout=45)

    async def weekly_candidates(self, limit: int) -> dict[str, Any]:
        return await self._req("POST", "/weekly/candidates", json={"limit": limit})

    async def plan_links(self, article_id: str, candidates: list[dict[str, Any]]) -> dict[str, Any]:
        return await self._req("POST", f"/articles/{article_id}/links", json={"candidates": candidates})

    async def calendar_brief(self, calendar_id: str) -> dict[str, Any]:
        return await self._req("GET", f"/calendar/{calendar_id}/brief")

    async def save_sections(self, calendar_id: str, body: dict[str, Any]) -> dict[str, Any]:
        return await self._req("POST", f"/calendar/{calendar_id}/sections", json=body)

    async def save_research(self, body: dict[str, Any]) -> dict[str, Any]:
        return await self._req("POST", "/editorial/research", json=body)

    async def research_search(self, body: dict[str, Any]) -> dict[str, Any]:
        return await self._req("POST", "/editorial/research/search", json=body)

    async def latest_research(self, calendar_id: str, research_id: str | None = None) -> dict[str, Any]:
        return await self._req("GET", f"/editorial/research/{calendar_id}/latest", params={"id": research_id} if research_id else None)

    async def reuse_checkpoint(self, calendar_id: str, body: dict[str, Any]) -> dict[str, Any]:
        return await self._req("POST", f"/editorial/research/{calendar_id}/checkpoint", json=body)

    async def stage_checkpoint(self, body: dict[str, Any]) -> dict[str, Any]:
        return await self._req("POST", "/flows/stage-checkpoints", json=body)

    async def plan_draft_images(self, calendar_id: str, body: dict[str, Any]) -> dict[str, Any]:
        return await self._req("POST", f"/editorial/calendar/{calendar_id}/images/plan", json=body, timeout=120)

    async def settle_draft_images(self, calendar_id: str, body: dict[str, Any]) -> dict[str, Any]:
        return await self._req("POST", f"/editorial/calendar/{calendar_id}/images/settle", json=body, timeout=120)

    # A Git article's lab check (D-201, KAN-45): its marked commands, run before its images are planned.
    async def git_lab_source(self, calendar_id: str, body: dict[str, Any]) -> dict[str, Any]:
        return await self._req("POST", f"/editorial/calendar/{calendar_id}/git-lab/source", json=body)

    async def git_lab_report(self, calendar_id: str, body: dict[str, Any]) -> dict[str, Any]:
        return await self._req("POST", f"/editorial/calendar/{calendar_id}/git-lab/report", json=body, timeout=120)

    # KAN-195 (D-408): the CMS checks a Lab run's signed evidence (v3) and countersigns it; the answer names the row.
    async def lab_evidence(self, body: dict[str, Any]) -> dict[str, Any]:
        return await self._req("POST", "/lab/evidence", json=body, timeout=30)

    # KAN-215 (D-420): a recipe run's captures and the clip/GIF rendered from a recording; the CMS checks them again.
    async def lab_media(self, experiment_id: str, body: dict[str, Any]) -> dict[str, Any]:
        return await self._req("POST", f"/lab/experiments/{experiment_id}/media", json=body, timeout=120)

    # D-432 (KAN-194, KAN-215): the FFmpeg pass that puts the MOKS-Labs mark on clips and recordings
    async def lab_media_brand(self, body: dict[str, Any]) -> dict[str, Any]:
        return await self._req("POST", "/lab/media/brand", json=body, timeout=120)

    # D-291: weekly re-verification of published posts (reverify_published_flow)
    async def reverify_next(self, body: dict[str, Any]) -> dict[str, Any]:
        return await self._req("POST", "/editorial/reverify/next", json=body)

    async def reverify_report(self, body: dict[str, Any]) -> dict[str, Any]:
        return await self._req("POST", "/editorial/reverify/report", json=body)

    # KAN-238: the claim-verification pilot (moks-cms src/lib/editorial/claim-pilot.ts). Whether the switch is on and the
    # draft opted in, with its text and revision; then the verifier's result, bound to the revision it checked.
    async def claim_pilot(self, draft_id: str) -> dict[str, Any]:
        return await self._req("GET", f"/editorial/claims/{draft_id}")

    async def claim_result(self, draft_id: str, body: dict[str, Any]) -> dict[str, Any]:
        return await self._req("POST", f"/editorial/claims/{draft_id}/result", json=body)

    # --- v4 ---------------------------------------------------------------------------------------------------

    async def run_job(self, job_type: str, slot: str | None, trigger: str) -> dict[str, Any]:
        return await self._req("POST", "/jobs/run", json={"type": job_type, "slot": slot, "trigger": trigger}, timeout=900)

    async def queue_next(self, kind: str) -> dict[str, Any]:
        """D-171: the web app runs the next due job of this kind and says what happened ({empty: true} when none)."""
        return dict(await self._req("POST", f"/queue/{kind}/next", json={}, timeout=QUEUE_TIMEOUT_S.get(kind, QUEUE_DEFAULT_TIMEOUT_S)))

    async def draft_summary(self, draft_id: str) -> dict[str, Any]:
        return await self._req("GET", f"/drafts/{draft_id}")

    async def reconcile_drafts(self, older_than_s: float) -> dict[str, Any]:
        """The web app marks generation_failed the drafts this agent owns that are "generating", untouched for
        `older_than_s`, with no queued or running run (moks-cms src/lib/seo-intel/stuck-drafts.ts)."""
        return await self._req("POST", "/drafts/reconcile", json={"olderThanSeconds": max(1, int(older_than_s))})

    async def reject_draft(self, draft_id: str, reason: str | None, actor: str) -> dict[str, Any]:
        return await self._req("POST", f"/drafts/{draft_id}/reject", json={"reason": reason, "actor": actor})

    async def add_review_note(self, draft_id: str, note: str, actor: str) -> dict[str, Any]:
        return await self._req("POST", f"/drafts/{draft_id}/notes", json={"note": note, "actor": actor})

    async def calendar_list(self, params: dict[str, Any]) -> dict[str, Any]:
        return await self._req("GET", "/mcp-calendar", params={k: str(v) for k, v in params.items() if v is not None})

    async def calendar_inventory(self, params: dict[str, Any]) -> dict[str, Any]:
        """KAN-170: the web app's read-only editorial inventory (counts, dry-run plan, capped findings)."""
        return await self._req("GET", "/mcp-calendar/inventory", params={k: str(v) for k, v in params.items() if v is not None})

    async def calendar_add(self, body: dict[str, Any]) -> dict[str, Any]:
        return await self._req("POST", "/mcp-calendar", json=body)

    async def calendar_update(self, item_id: str, body: dict[str, Any]) -> dict[str, Any]:
        return await self._req("POST", f"/mcp-calendar/{item_id}", json=body)

    @staticmethod
    def _grant(grant: str) -> dict[str, str]:
        return {"X-MCP-Grant": grant}

    @staticmethod
    def _params(params: dict[str, Any]) -> dict[str, str]:
        return {k: str(v) for k, v in params.items() if v is not None}

    async def mcp_posts(self, grant: str, params: dict[str, Any]) -> dict[str, Any]:
        return await self._req("GET", "/mcp-content/posts", params=self._params(params), headers=self._grant(grant))

    async def mcp_post(self, grant: str, params: dict[str, Any]) -> dict[str, Any]:
        return await self._req("GET", "/mcp-content/post", params=self._params(params), headers=self._grant(grant))

    async def mcp_update_post_metadata(self, grant: str, post_id: str, body: dict[str, Any]) -> dict[str, Any]:
        return await self._req("POST", f"/mcp-content/posts/{post_id}/metadata", json=body, headers=self._grant(grant))

    async def mcp_mark_draft_flag_fixed(self, grant: str, post_id: str, body: dict[str, Any]) -> dict[str, Any]:
        return await self._req("POST", f"/mcp-content/posts/{post_id}/draft-flags", json=body, headers=self._grant(grant))

    async def mcp_improve_calendar_item(self, grant: str, item_id: str, body: dict[str, Any]) -> dict[str, Any]:
        """The Calendar → Improve button for an MCP client (KAN-120): the web app runs improveCalendarDraft."""
        return await self._req("POST", f"/mcp-content/calendar/{item_id}/improve", json=body, headers=self._grant(grant), timeout=60)

    async def mcp_backup_status(self, grant: str) -> dict[str, Any]:
        return await self._req("GET", "/mcp-cms/backup", headers=self._grant(grant))

    async def mcp_backups(self, grant: str, params: dict[str, Any]) -> dict[str, Any]:
        return await self._req("GET", "/mcp-cms/backups", params=self._params(params), headers=self._grant(grant))

    async def mcp_backup(self, grant: str, backup_id: str) -> dict[str, Any]:
        return await self._req("GET", f"/mcp-cms/backups/{backup_id}", headers=self._grant(grant))

    async def mcp_start_backup(self, grant: str, type: str) -> dict[str, Any]:
        """Admin → Backups → Back up now for an MCP client (D-375): the web app runs startManualBackup."""
        return await self._req("POST", "/mcp-cms/backups", json={"type": type}, headers=self._grant(grant), timeout=60)

    async def mcp_settings_groups(self, grant: str) -> dict[str, Any]:
        return await self._req("GET", "/mcp-cms/settings", headers=self._grant(grant))

    async def mcp_settings(self, grant: str, group: str) -> dict[str, Any]:
        return await self._req("GET", f"/mcp-cms/settings/{group}", headers=self._grant(grant))

    async def mcp_media_jobs(self, grant: str, params: dict[str, Any]) -> dict[str, Any]:
        return await self._req("GET", "/mcp-cms/media-jobs", params=self._params(params), headers=self._grant(grant))

    async def mcp_purge_cache(self, grant: str, paths: list[str]) -> dict[str, Any]:
        return await self._req("POST", "/mcp-cms/cache/purge", json={"paths": paths}, headers=self._grant(grant))

    async def mcp_users(self, grant: str, params: dict[str, Any]) -> dict[str, Any]:
        return await self._req("GET", "/mcp-users", params=self._params(params), headers=self._grant(grant))

    async def review_queue(self, params: dict[str, Any]) -> dict[str, Any]:
        return await self._req("GET", "/review/queue", params={k: str(v) for k, v in params.items() if v is not None})

    async def draft_diff(self, draft_id: str) -> dict[str, Any]:
        return await self._req("GET", f"/drafts/{draft_id}/diff")

    async def open_draft_articles(self, limit: int) -> list[str]:
        return (await self._req("GET", "/drafts/open-articles", params={"limit": str(limit)}))["articleIds"]

    async def data(self, name: str, params: dict[str, Any]) -> dict[str, Any]:
        return await self._req("GET", f"/data/{name}", params={k: str(v) for k, v in params.items() if v is not None})

    async def topics(self) -> list[dict[str, Any]]:
        return (await self._req("GET", "/articles/topics"))["topics"]

    async def report_generate(self, period: str) -> dict[str, Any]:
        return await self._req("POST", "/reports/generate", json={"period": period})

    async def report_narrative(self, report_id: str, narrative: str, check: dict[str, Any]) -> dict[str, Any]:
        return await self._req("POST", f"/reports/{report_id}/narrative", json={"narrative": narrative, "check": check})

    async def report_notify(self, report_id: str) -> dict[str, Any]:
        return await self._req("POST", f"/reports/{report_id}/notify", json={})

    async def report_pdf(self, report_id: str, pdf: bytes) -> dict[str, Any]:
        """The rendered PDF → the web app, which stores it in R2 with its existing storage client (D-61)."""
        import base64

        return await self._req("POST", f"/reports/{report_id}/pdf", json={"pdf": base64.b64encode(pdf).decode()}, timeout=120)

    # --- CrewAI console reports (D-102): the web app owns the data, R2 and email; the agent analyses and renders ---

    async def site_report_data(self, report_id: str) -> dict[str, Any]:
        """The report the web app built (every category, its sources' status, findings, facts, untrusted error text)."""
        return await self._req("POST", f"/site-reports/{report_id}/data", json={}, timeout=120)

    async def site_report_analysis(self, report_id: str, analysis: dict[str, Any], check: dict[str, Any], crew: dict[str, Any]) -> dict[str, Any]:
        return await self._req("POST", f"/site-reports/{report_id}/analysis", json={"analysis": analysis, "check": check, "crew": crew})

    async def site_report_pdf(self, report_id: str, pdf: bytes) -> dict[str, Any]:
        """The rendered PDF → the web app, which stores it (and the HTML, JSON and CSV) in R2 and completes the report."""
        import base64

        return await self._req("POST", f"/site-reports/{report_id}/pdf", json={"pdf": base64.b64encode(pdf).decode()}, timeout=180)

    async def site_report_notify(self, report_id: str) -> dict[str, Any]:
        return await self._req("POST", f"/site-reports/{report_id}/notify", json={})

    async def cluster_ask_gaps(self) -> dict[str, Any]:
        return await self._req("POST", "/ask-gaps/cluster", json={})

    # --- promotion ------------------------------------------------------------------------------------------------
    # The web app reads Reddit (the agent has no internet egress except the Anthropic API), scores channels with its
    # deterministic rules and stores drafts and ideas for a person to review. Nothing here posts to a channel.

    async def promo_collect(self, article_id: str | None, limit: int | None) -> dict[str, Any]:
        return await self._req("POST", "/promotion/collect", json={"articleId": article_id, "limit": limit}, timeout=180)

    async def promo_save_drafts(self, article_id: str, posts: list[dict[str, Any]], run_id: str | None) -> dict[str, Any]:
        return await self._req("POST", f"/promotion/articles/{article_id}/drafts", json={"runId": run_id or None, "posts": posts})

    async def promo_idea_signals(self) -> dict[str, Any]:
        return await self._req("POST", "/promotion/ideas/signals", json={}, timeout=180)

    async def promo_save_ideas(self, ideas: list[dict[str, Any]], run_id: str | None) -> dict[str, Any]:
        return await self._req("POST", "/promotion/ideas", json={"runId": run_id or None, "ideas": ideas})

    # --- news desk ------------------------------------------------------------------------------------------------
    # The web app fetches (v1 SSRF-safe fetcher, robots.txt, conditional GET), creates the CMS draft post + review draft,
    # stores covers in the existing media library and sends notifications. The agent itself has no internet egress
    # except the Anthropic API (and the OpenAI Images API only if that provider is configured).

    async def news_fetch(self, body: dict[str, Any]) -> dict[str, Any]:
        return await self._req("POST", "/news/fetch", json=body, timeout=45)

    async def news_schedule_calendar(self, body: dict[str, Any]) -> dict[str, Any]:
        """Add a discovered news topic to the Editorial Calendar with a schedule; the calendar drafts it research-first (D-197)."""
        return await self._req("POST", "/news/schedule-calendar", json=body, timeout=120)

    async def jobs_draft_ideas(self, body: dict[str, Any]) -> dict[str, Any]:
        """A crew job's content ideas intake (moks-cms src/lib/news/callbacks.ts jobsDraftIdeas)."""
        return await self._req("POST", "/jobs/ideas", json=body, timeout=120)

    async def custom_crews(self) -> list[dict[str, Any]]:
        """The enabled custom crews ({key, version, spec}; moks-cms src/lib/crewai/custom.ts)."""
        r = await self._req("GET", "/custom-crews")
        return list(r.get("items") or []) if isinstance(r, dict) else []

    async def custom_flows(self) -> list[dict[str, Any]]:
        r = await self._req("GET", "/custom-flows")
        return list(r.get("items") or []) if isinstance(r, dict) else []

    async def custom_save_draft(self, body: dict[str, Any]) -> dict[str, Any]:
        """A custom flow's draft step: a CMS draft post and its review draft. Never published from here."""
        return await self._req("POST", "/custom/drafts", json=body, timeout=60)

    async def news_site_signals(self) -> dict[str, Any]:
        return await self._req("GET", "/news/site-signals")

    async def agent_skills(self) -> list[dict[str, Any]]:
        """The enabled agent skills (D-96, app/crews/skills.py), read before every crew run."""
        return list((await self._req("GET", "/skills")).get("skills") or [])

    async def crew_configs(self) -> list[dict[str, Any]]:
        """The active crew configuration versions (D-98, app/crews/config.py): [{crew, version, config}], before every crew run."""
        return list((await self._req("GET", "/crew-configs")).get("crews") or [])

    async def run_history_settings(self) -> dict[str, Any]:
        """Run history settings (app/run_history.py): {"transcripts", "logs", "step_io": bool}."""
        return dict(await self._req("GET", "/run-history/settings"))

    async def flow_switches(self) -> dict[str, Any]:
        """Flows switched off in the admin (app/flows/switches.py): {"disabled": [{flow, reason}]}."""
        return dict(await self._req("GET", "/flow-switches"))

    async def rag_posts(self) -> dict[str, Any]:
        """rag_reindex_flow's plan: {configured, destination: {url, collection, serviceName}, posts: [{collection, slug,
        docId, title, action: index|remove, reason, membersOnly, characters, publishedAt, updatedAt}]}. Never the token."""
        return dict(await self._req("GET", "/rag/posts"))

    async def rag_sync_post(self, collection: str, slug: str) -> dict[str, Any]:
        """The web app syncs one post now (its own token and document): {docId, operation: ingest|delete, reason, title,
        chunks, unchanged, deleted, membersOnly, characters, passes, ms}. WebAppError codes: rag_unavailable (503),
        rag_token_refused / rag_refused (422), rag_off (409)."""
        return dict(await self._req("POST", "/rag/posts/sync", json={"collection": collection, "slug": slug}, timeout=RAG_SYNC_TIMEOUT_S))

    async def rag_queue_posts(self, posts: list[dict[str, str]]) -> dict[str, Any]:
        """Hand posts to the web app's background sync jobs: {queued}."""
        return dict(await self._req("POST", "/rag/posts/queue", json={"posts": posts}))

    async def x_topics_plan(self) -> dict[str, Any]:
        """x_topic_spikes_flow's plan: {enabled, configured, tokenSource, topics, hourUtc, spikeRatio, minPosts,
        monthlyRequestCap, usedThisMonth, remainingThisMonth}. Never the token."""
        return dict(await self._req("GET", "/x-topics/plan"))

    async def x_topics_check(self, label: str, query: str) -> dict[str, Any]:
        """The web app queries X API recent counts for one topic and stores its latest complete UTC day."""
        return dict(await self._req("POST", "/x-topics/check", json={"label": label, "query": query}, timeout=45.0))

    async def x_topics_finish(self, body: dict[str, Any]) -> dict[str, Any]:
        """Finalise x_topic_spikes_flow: create calendar ideas for spikes and record one seo_sync_jobs row."""
        return dict(await self._req("POST", "/x-topics/finish", json=body))

    async def editorial_discovery_plan(self) -> dict[str, Any]:
        """Topic discovery's plan: switch, X token presence and capabilities (never the token), budget, sources, open topics."""
        return dict(await self._req("GET", "/editorial/discovery/plan"))

    async def editorial_discovery_x(self, body: dict[str, Any]) -> dict[str, Any]:
        """One X request made by the web app (trends for a place, a search, or post counts), stored as a snapshot."""
        return dict(await self._req("POST", "/editorial/discovery/x", json=body, timeout=45.0))

    async def editorial_discovery_seo_signals(self) -> dict[str, Any]:
        """Search Console gaps and content ideas, as the discovery settings allow."""
        return dict(await self._req("GET", "/editorial/discovery/seo-signals"))

    async def editorial_discovery_candidates(self, body: dict[str, Any]) -> dict[str, Any]:
        """Store the run's merged topics, idempotently: {created, updated, repeated, dropped, createdIds}."""
        return dict(await self._req("POST", "/editorial/discovery/candidates", json=body, timeout=60.0))

    async def editorial_discovery_finish(self, body: dict[str, Any]) -> dict[str, Any]:
        """Close the discovery run on the web side (each source's state, sync row, X request row): {pendingValidation, validWaiting}."""
        return dict(await self._req("POST", "/editorial/discovery/finish", json=body))

    async def editorial_discovery_dataforseo(self, body: dict[str, Any]) -> dict[str, Any]:
        """DataForSEO keyword ideas for topic discovery's seed keywords (D-178), within the monthly DataForSEO budget."""
        return dict(await self._req("POST", "/editorial/discovery/dataforseo", json=body, timeout=90.0))

    async def editorial_validation_claim(self, body: dict[str, Any]) -> dict[str, Any]:
        """Atomically claim topics to validate (new ones, then recoverable ones), with their evidence (D-178)."""
        return dict(await self._req("POST", "/editorial/topics/validation/claim", json=body, timeout=60.0))

    async def editorial_validation_store(self, body: dict[str, Any]) -> dict[str, Any]:
        """Store each claimed topic's verdict and release its claim (D-178)."""
        return dict(await self._req("POST", "/editorial/topics/validation/result", json=body, timeout=60.0))

    async def editorial_schedule_candidates(self, body: dict[str, Any]) -> dict[str, Any]:
        """The valid unscheduled topics, with what the ranking needs (D-178)."""
        return dict(await self._req("POST", "/editorial/topics/schedule/candidates", json=body, timeout=60.0))

    async def editorial_schedule_commit(self, body: dict[str, Any]) -> dict[str, Any]:
        """Store the ranking; claim at most five (a request) and give them calendar dates (D-178)."""
        return dict(await self._req("POST", "/editorial/topics/schedule/commit", json=body, timeout=90.0))

    async def quality_images(self, quality_run_id: str) -> dict[str, Any]:
        """The images of a check run's post: {article, requirements, diagramRequirements, images: [{key, purpose, alt, caption, section, sectionText, available}]}."""
        return dict(await self._req("GET", f"/editorial/quality/runs/{quote(quality_run_id, safe='')}/images", timeout=60.0))

    async def quality_image_data(self, quality_run_id: str, key: str) -> dict[str, Any]:
        """One image's actual file as a downscaled JPEG: {contentType, data (base64), width, height}."""
        return dict(await self._req("GET", f"/editorial/quality/runs/{quote(quality_run_id, safe='')}/images/{quote(key, safe='')}", timeout=60.0))

    async def quality_visual_result(self, quality_run_id: str, body: dict[str, Any]) -> dict[str, Any]:
        """The Visual Auditor's result (or why there is none): {runId, images, status, readiness}."""
        return dict(await self._req("POST", f"/editorial/quality/runs/{quote(quality_run_id, safe='')}/visual", json=body, timeout=60.0))

    async def quality_article(self, quality_run_id: str) -> dict[str, Any]:
        """The article to review: {title, body, facts, styleGuide, checklist, technical}."""
        return dict(await self._req("GET", f"/editorial/quality/runs/{quote(quality_run_id, safe='')}/article", timeout=60.0))

    async def quality_editorial_result(self, quality_run_id: str, body: dict[str, Any]) -> dict[str, Any]:
        """The Editorial Quality Reviewer's result (or why there is none): {runId, checks, status, readiness}."""
        return dict(await self._req("POST", f"/editorial/quality/runs/{quote(quality_run_id, safe='')}/editorial", json=body, timeout=60.0))

    async def editorial_feedback_training(self, body: dict[str, Any]) -> dict[str, Any]:
        """Record due outcomes, then the training rows: {tracked, added, measured, factors, weights, rows}."""
        return dict(await self._req("POST", "/editorial/feedback/training", json=body, timeout=120.0))

    async def editorial_feedback_model(self, body: dict[str, Any]) -> dict[str, Any]:
        """Store a trained topic model (active only when it passed): {version, active, previous}."""
        return dict(await self._req("POST", "/editorial/feedback/model", json=body, timeout=60.0))

    async def performance_audit_data(self, body: dict[str, Any]) -> dict[str, Any]:
        """Per-article metrics for one window and the one before (each marked actual, estimate or missing), signals, site
        totals, distribution and freshness: {windowDays, asOf, periods, coverage, site, distribution, articles,
        thresholds, freshness, status}."""
        return dict(await self._req("POST", "/performance/audit/data", json=body, timeout=180.0))

    async def performance_audit_store(self, body: dict[str, Any]) -> dict[str, Any]:
        """Store a content performance report, its articles and its recommendations (pending): {reportId, articles,
        recommendations: {created, refreshed, reviewed, dropped}}."""
        return dict(await self._req("POST", "/performance/audit", json=body, timeout=120.0))

    async def performance_strategy_data(self, body: dict[str, Any]) -> dict[str, Any]:
        """The SEO Strategist's numbered facts, the published articles and freshness: {asOf, periods, facts, articles,
        counts, freshness, status}."""
        return dict(await self._req("POST", "/performance/strategy/data", json=body, timeout=180.0))

    async def performance_strategy_store(self, body: dict[str, Any]) -> dict[str, Any]:
        """Store an SEO strategy report and its recommendations (pending): {reportId, recommendations: {...}}."""
        return dict(await self._req("POST", "/performance/strategy", json=body, timeout=120.0))

    async def backup_start(self, backup_type: str, flow_run_id: str | None) -> dict[str, Any]:
        """Queue a site backup in the web app (backup_flow, D-108): {started: true, backup} or {started: false, reason:
        "busy", active}. WebAppError backup_not_configured (409) when no backup destination is on."""
        body: dict[str, Any] = {"type": backup_type}
        if flow_run_id:
            body["flowRunId"] = flow_run_id
        return dict(await self._req("POST", "/backups/start", json=body))

    async def backup_run(self, backup_id: str) -> dict[str, Any]:
        """A backup's state: status, phase, progress; once finished the archive, its contents' counts, verification, storage."""
        return dict(await self._req("GET", f"/backups/runs/{backup_id}"))

    async def backup_notify(self, backup_id: str, flow_run_id: str | None) -> dict[str, Any]:
        """Email the backup report to the SEO report recipients (if email is set up): {sent, subject}."""
        body: dict[str, Any] = {"backupId": backup_id}
        if flow_run_id:
            body["flowRunId"] = flow_run_id
        return dict(await self._req("POST", "/backups/notify", json=body))

    async def media_create(self, body: dict[str, Any]) -> dict[str, Any]:
        """A run started without a job (console, schedule, flow step) records it from its inputs: {jobId}."""
        return dict(await self._req("POST", "/media-gen/jobs", json=body))

    async def media_job(self, job_id: str, run_id: str) -> dict[str, Any]:
        return dict(await self._req("GET", f"/media-gen/jobs/{job_id}", params={"runId": run_id}))

    async def media_progress(self, job_id: str, body: dict[str, Any]) -> dict[str, Any]:
        return dict(await self._req("POST", f"/media-gen/jobs/{job_id}/progress", json=body))

    async def media_generate(self, job_id: str, body: dict[str, Any]) -> dict[str, Any]:
        """The web app calls LiteLLM's image (or video) model now: up to a few minutes for several large images."""
        return dict(await self._req("POST", f"/media-gen/jobs/{job_id}/generate", json=body, timeout=MEDIA_TIMEOUT_S))

    async def media_poll(self, job_id: str, body: dict[str, Any]) -> dict[str, Any]:
        return dict(await self._req("POST", f"/media-gen/jobs/{job_id}/poll", json=body, timeout=180))

    async def media_output(self, output_id: str, job_id: str, run_id: str) -> dict[str, Any]:
        """One result as a downscaled JPEG: {contentType, data (base64), width, height}."""
        return dict(await self._req("GET", f"/media-gen/outputs/{output_id}/data", params={"jobId": job_id, "runId": run_id}, timeout=60))

    async def media_complete(self, job_id: str, body: dict[str, Any]) -> dict[str, Any]:
        return dict(await self._req("POST", f"/media-gen/jobs/{job_id}/complete", json=body, timeout=180))

    async def media_fail(self, job_id: str, body: dict[str, Any]) -> dict[str, Any]:
        return dict(await self._req("POST", f"/media-gen/jobs/{job_id}/fail", json=body))

    async def news_notify(self, body: dict[str, Any]) -> dict[str, Any]:
        return await self._req("POST", "/news/notify", json=body)

    async def news_collect_performance(self) -> dict[str, Any]:
        return await self._req("POST", "/news/performance", json={}, timeout=120)


def _said(method: str, path: str, status: int, started: float, *, answer: Any = None, error: str | None = None) -> None:
    """One line per call to the web app: in a flow run's log (info) it says what was asked and what came back
    ("web app POST /jobs/run: status succeeded, rows 1,234"); outside a run (MCP tools, the API) it is debug only.
    Never the request body; the answer only as its shape (app/narrate.shape: states and counts, no content)."""
    if path.startswith(QUIET_PATHS):
        return
    in_run = CURRENT_RUN_ID.get() is not None
    level = logging.WARNING if error and in_run else (logging.INFO if in_run else logging.DEBUG)
    if not log.isEnabledFor(level):
        return
    said = error or narrate.shape(answer) or "done"
    log.log(level, f"web app {method} {path.split('?', 1)[0]}: {said}", extra={"event": "webapp_call", "method": method, "path": path.split("?", 1)[0], "status": status, "seconds": round(time.monotonic() - started, 3)})
