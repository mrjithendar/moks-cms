"""News discovery flows (unified with Editorial Calendar):

    news_job_flow     finds trending news topics from configured sources (ingest → dedupe/cluster → classify →
                      score/select), adds each selected topic to the Editorial Calendar with a publish schedule,
                      and the calendar drafts it at once, research first (`content_research_agent_flow` →
                      `draft_topic_flow` → `add_images_to_draft_flow`, D-197).
    news_ingest_flow  manual "fetch now" / test sources outside a content flow.
    news_train_flow   retrains the topic classifier that ingest uses (and the ranker, given enough review decisions);
                      a new model serves only when it scores better. Editorial → Settings → Library → Topic categories → Retrain now / Bootstrap labels.

Legacy per-story news flows (`news_dispatch_flow`, `news_draft_flow`, `news_image_flow`, `news_style_review_flow`,
`news_playground_flow`) have been removed: all drafting runs through the Editorial Calendar's research-first flows
(new_article_flow too was removed, D-197), and all scheduling/publishing runs through the Editorial Calendar.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any, ClassVar, Literal

from crewai.flow import persist, start
from pydantic import BaseModel, ConfigDict, Field

from .. import metrics
from ..llm import BudgetExceeded
from ..news import desk as nd
from ..news.budget import NewsBudget
from ..news.config import Job, load_news_settings
from ..news.runlog import RunRecorder
from ..runs import INSTANCE_ONLY
from ..state import UUID, RunState, _In
from .base import SeoFlow

log = logging.getLogger("seo_agent.flows.news")

# --- inputs ---------------------------------------------------------------------------------------------------------


class NewsJobInput(_In):
    job_id: str = Field(pattern=UUID)
    slot: str | None = Field(default=None, max_length=80, pattern=r"^[0-9A-Za-z:_.+-]+$")
    dry_run: bool = False
    llm: bool = True
    trigger: Literal["cron", "manual", "dry_run", "mcp", "retry"] = "manual"
    retry_of: str | None = Field(default=None, pattern=UUID)
    actor: str | None = Field(default=None, max_length=200)


class NewsIngestInput(_In):
    source_ids: list[str] = Field(default_factory=list, max_length=200)
    force: bool = True
    actor: str | None = Field(default=None, max_length=200)


class NewsTrainInput(_In):
    bootstrap: bool = False  # Claude labels up to 1,000 unlabelled items first (the only model calls this flow makes)
    actor: str | None = Field(default=None, max_length=200)


# --- states ---------------------------------------------------------------------------------------------------------


class NewsState(RunState):
    model_config = ConfigDict(extra="ignore")
    news_run_id: str = ""
    job_id: str = ""
    counters: dict[str, int] = Field(default_factory=dict)
    result: dict[str, Any] = Field(default_factory=dict)
    children: list[dict[str, Any]] = Field(default_factory=list)


class NewsJobState(NewsState):
    slot: str | None = None
    dry_run: bool = False
    llm: bool = True
    trigger: str = "manual"
    retry_of: str | None = None
    actor: str | None = None
    selected: list[dict[str, Any]] = Field(default_factory=list)


class NewsIngestState(NewsState):
    source_ids: list[str] = Field(default_factory=list)
    force: bool = True
    actor: str | None = None


class NewsTrainState(NewsState):
    bootstrap: bool = False
    actor: str | None = None


INGEST_WAIT_S = 2.0


# --- helpers --------------------------------------------------------------------------------------------------------


class NewsHelpers:
    """Shared plumbing for news discovery flows."""

    if TYPE_CHECKING:
        state: Any
        deps: Any

    @asynccontextmanager
    async def _ingest_turn(self, d: nd.DeskDeps) -> AsyncIterator[None]:
        """One ingest at a time, across run pods too (two at once clustered the same items twice). Waits its turn."""
        local: asyncio.Lock = d.extra.setdefault("news_ingest_lock", asyncio.Lock())
        async with local:
            locks, handle = getattr(self.deps.runner, "locks", None), None
            if locks is not None:
                while (handle := await locks.acquire("news_ingest")) is None:
                    await self.deps.sleep(INGEST_WAIT_S)
            try:
                yield
            finally:
                if handle is not None and locks is not None:
                    await locks.release(handle)

    async def desk(self) -> nd.DeskDeps:
        x = self.deps.extra
        store = x["news_store"]
        news = load_news_settings(await store.settings_row(), x.get("env"))
        return nd.DeskDeps(
            store=store,
            web=self.deps.web,
            llm=self.deps.llm,
            embed=x["news_embed"],
            retriever=self.deps.retriever,
            settings=self.deps.settings,
            news=news,
            clock=x.get("clock") or (lambda: datetime.now(UTC)),
            crew_factory=x.get("news_crew"),
            extra=x,
        )

    async def open_run(
        self,
        d: nd.DeskDeps,
        *,
        kind: str,
        job: Job | None,
        trigger: str,
        slot: str | None = None,
        dry_run: bool = False,
        llm: bool = True,
        parent: str | None = None,
        actor: str | None = None,
    ) -> tuple[RunRecorder, bool]:
        rid = self.state.id
        row, created = await d.store.create_run(
            {
                "id": rid,
                "job_id": job.id if job else None,
                "job_version": job.version if job else None,
                "kind": kind,
                "flow_run_id": rid,
                "parent_run_id": parent,
                "trigger": trigger,
                "slot": slot,
                "status": "running",
                "dry_run": dry_run,
                "llm_enabled": llm,
                "correlation_id": rid,
                "actor": actor,
            }
        )
        self.state.news_run_id = str(row.get("id") or rid)
        return RunRecorder(d.store, self.state.news_run_id), created

    async def close_run(self, d: nd.DeskDeps, rec: RunRecorder, status: str, error: str | None = None, job: Job | None = None, started: float | None = None) -> None:
        rec.counters.update(self.state.counters)
        await rec.flush()
        run = await d.store.get_run(rec.run_id) or {}
        await d.store.update_run(rec.run_id, status=status, finished_at=d.clock(), counters=rec.counters, error_summary=(error or "")[:1000] or None)
        self.state.counters = rec.counters
        self.state.add_cost(0)
        metrics.NEWS_COST.labels(kind="llm").inc(float(run.get("cost_usd") or 0))
        if job:
            metrics.NEWS_RUNS.labels(news_job=job.id[:36], status=status).inc()
            if started is not None:
                metrics.NEWS_RUN_DURATION.labels(news_job=job.id[:36]).observe(time.monotonic() - started)


# --- news_job_flow --------------------------------------------------------------------------------------------------


@persist(INSTANCE_ONLY)
class NewsJobFlow(NewsHelpers, SeoFlow[NewsJobState]):
    FLOW: ClassVar[str] = "news_job_flow"

    @start()
    async def run_job(self) -> None:
        async with self.step("run_job"):
            s: NewsJobState = self.state
            started = time.monotonic()
            d = await self.desk()
            row = await d.store.get_job(s.job_id)
            if not row:
                s.outcome, s.errors = "failed", [*s.errors, "job not found"]
                return
            job = nd.as_job(row)
            trigger = "dry_run" if s.dry_run and s.trigger == "manual" else s.trigger
            rec, created = await self.open_run(d, kind="job", job=job, trigger=trigger, slot=s.slot, dry_run=s.dry_run, llm=s.llm, parent=s.retry_of, actor=s.actor)
            if not created:
                s.outcome = "skipped"
                s.result = {"reason": f"slot {s.slot} already ran (run {s.news_run_id})"}
                return
            if not d.news.enabled:
                rec.log("warning", 'content flows are switched off (AI & SEO → Flows: "Content flows on", or NEWS_DESK_ENABLED=false in the deployment); nothing ran', outcome="disabled")
                await self.close_run(d, rec, "skipped", "news desk disabled", job, started)
                s.outcome = "skipped"
                return
            if s.trigger == "cron" and not job.enabled:
                await self.close_run(d, rec, "skipped", "job is paused", job, started)
                s.outcome = "skipped"
                return
            try:
                budget = NewsBudget(d.store, d.news, job, rec.run_id, d.clock, s.dry_run)
                ratios = await budget.ratios()
                for k, v in ratios.items():
                    metrics.NEWS_BUDGET_RATIO.labels(scope=k).set(v)
                ing: dict[str, Any] = {"new": 0}
                selected: list[Any] = []
                if "sources" in job.config.intake:
                    async with self._ingest_turn(d):
                        ing_d = nd.with_news_llm(d, [rec.run_id], job=None, dry_run=s.dry_run, enabled=s.llm and not s.dry_run)
                        ing = await nd.ingest(ing_d, rec, source_ids=job.config.source_ids, llm_ok=s.llm and not s.dry_run)
                    if s.retry_of:
                        selected = await self._retry_selection(d, rec, job)
                    else:
                        selected = await nd.select_for_job(d, rec, job, dry_run=s.dry_run)
                s.selected = [{"cluster_id": c.cluster_id, "score": c.score, "rank": c.rank, "title": c.title} for c in selected]
                singles = [c for c in selected if (c.rank or 0) < 100] if job.mode != "daily_digest" else []
                digest = [c for c in selected if (c.rank or 0) >= 100] if job.mode == "both" else (selected if job.mode == "daily_digest" else [])
                work = [{"cluster_ids": [c.cluster_id], "mode": "single", "score": c.score, "title": c.title, "topics": list(c.topics)} for c in singles]
                if digest:
                    work.append(
                        {
                            "cluster_ids": [c.cluster_id for c in digest][: job.config.digest_size],
                            "mode": "digest",
                            "score": max(c.score for c in digest),
                            "title": f"{job.name}: {digest[0].title}"[:180],
                            "topics": list(digest[0].topics),
                        }
                    )
                s.children = await self._schedule_to_calendar(d, rec, job, work) if work else []
                if "ideas" in job.config.intake and not s.retry_of:
                    s.children.extend(await self._ideas(d, rec, job, limit=max(0, job.config.max_articles_per_run - len(work))))
                for ch in s.children:
                    rec.count(ch.get("outcome") or "failed")
                rec.count("scheduled", sum(1 for ch in s.children if ch.get("outcome") in ("scheduled", "drafting")))
                rec.count("failed", sum(1 for ch in s.children if ch.get("outcome") in ("failed", None)))
                await self._notify(d, rec, job)
                status = "paused_budget" if any(ch.get("outcome") == "paused_budget" for ch in s.children) else ("failed" if s.children and all(ch.get("outcome") in ("failed", None) for ch in s.children) else "succeeded")
                await self.close_run(d, rec, status, "; ".join(s.errors[-3:]) or None, job, started)
                await d.store.set_job_schedule(job.id, last_run_at=d.clock())
                s.result = {"new_items": ing["new"], "selected": len(selected), "children": len(s.children)}
                s.outcome = "paused_budget" if status == "paused_budget" else ("failed" if status == "failed" else "done")
            except BudgetExceeded as e:
                rec.log("warning", f"paused: {e.detail}", outcome="paused_budget")
                rec.count("skipped_budget")
                await self.close_run(d, rec, "paused_budget", e.detail, job, started)
                s.outcome = "paused_budget"
                s.errors.append(e.detail)
            except asyncio.CancelledError:
                await self.close_run(d, rec, "failed", "the run was cancelled or took too long", job, started)
                raise
            except Exception as e:
                s.errors.append(f"{type(e).__name__}: {str(e)[:300]}")
                await self.close_run(d, rec, "failed", s.errors[-1], job, started)
                s.outcome = "failed"
                try:
                    await self.once(f"notify:job_failed:{job.id}", lambda: d.web.news_notify({"kind": "job_failed", "jobId": job.id, "jobName": job.name, "runId": rec.run_id, "error": s.errors[-1]}), retry=False)
                except Exception:  # noqa: S110 - notification is best effort
                    pass

    async def _retry_selection(self, d: nd.DeskDeps, rec: RunRecorder, job: Job) -> list[Any]:
        """Retry failed step: only the parent run's selected stories that were not scheduled yet."""
        from ..news.select import Candidate

        async with rec.step("select") as o:
            parent = await d.store.candidates(self.state.retry_of or "")
            covered = await d.store.covered_clusters(job.id, d.clock() - timedelta(days=job.config.dedupe_window_days))
            out = [
                Candidate(
                    cluster_id=str(c["cluster_id"]),
                    title="",
                    score=float(c["score"]),
                    breakdown=c["breakdown"],
                    features=c["features"],
                    model_version=c["model_version"],
                    topics=[],
                    source_ids=[],
                    text="",
                    decision="selected",
                    reason="retry of a failed run",
                    rank=c.get("rank"),
                )
                for c in parent
                if c["decision"] == "selected" and str(c["cluster_id"]) not in covered
            ]
            await d.store.save_candidates(
                rec.run_id,
                job.id,
                [{"cluster_id": c.cluster_id, "features": c.features, "score": c.score, "breakdown": c.breakdown, "model_version": c.model_version, "decision": "selected", "reason": c.reason, "rank": c.rank} for c in out],
            )
            o["output"] = len(out)
        return out

    async def _schedule_to_calendar(self, d: nd.DeskDeps, rec: RunRecorder, job: Job, work: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """Send each selected news story to the editorial topics (D-353): the web app stores it as a topic, validates
        it, and schedule_topic_flow ranks it with every other valid topic under the per-run cap, gives it a date and
        starts its draft. This flow never picks a date or a publish delay (D-148).
        """
        s: NewsJobState = self.state
        all_cids = [cid for w in work for cid in w["cluster_ids"]]
        by_cluster = await d.store.items_by_cluster(all_cids) if all_cids else {}
        topics_map = {t.slug: t for t in await nd.load_topics(d)}
        out: list[dict[str, Any]] = []

        async with rec.step("schedule_calendar", len(work)) as step_rec:
            for w in work:
                cids: list[str] = w["cluster_ids"]
                items = [i for cid in cids for i in by_cluster.get(cid, [])][:10]
                cluster_row = await d.store.get_cluster(cids[0]) if cids else None
                title = str(w.get("title") or (cluster_row or {}).get("title") or (items[0].get("title") if items else "") or "Tech news update").strip()[:180]
                if len(title) < 5:
                    title = f"News: {title}"
                sources = [
                    {
                        "title": str(i.get("title") or i.get("url") or "")[:200],
                        "url": str(i.get("url") or ""),
                        "publisher": str(i.get("source_name") or ""),
                    }
                    for i in items
                    if str(i.get("url") or "").startswith("https://")
                ][:8]
                summary_lines = [str(i.get("summary") or i.get("title") or "").strip() for i in items[:4] if i.get("summary") or i.get("title")]
                summary = " ".join(summary_lines)[:900] or f"News story discovered by {job.name}."
                topic_slugs = list(w.get("topics") or [])
                category = None
                tags: list[str] = []
                for slug in topic_slugs:
                    t = topics_map.get(slug)
                    if t:
                        if not category and t.category_slug:
                            category = t.category_slug
                        tags.extend(t.tags or [slug])
                tags = list(dict.fromkeys([tg for tg in tags if tg]))[:6]
                if s.dry_run or not s.llm:
                    out.append({"cluster_ids": cids, "mode": w["mode"], "title": title, "outcome": "dry_run", "result": {"category": category, "sources": len(sources)}})
                    continue
                try:
                    res = await d.web.news_schedule_calendar(
                        {
                            "jobId": job.id,
                            "jobName": job.name,
                            "runId": rec.run_id,
                            "clusterIds": cids,
                            "mode": w["mode"],
                            "output": job.config.output,
                            "author": job.config.author,
                            "title": title,
                            "summary": summary,
                            "category": category,
                            "tags": tags,
                            "sources": sources,
                            "score": float(w.get("score") or 0.7),
                        }
                    )
                    # D-353: the web app stores the story as a topic and validates it ("validating"); ranking and the
                    # per-run cap then decide its date. An older web app answers with a calendar entry instead.
                    given = res.get("outcome")
                    outcome = given if given in ("validating", "existing", "invalid", "skipped") else ("existing" if res.get("existing") else ("drafting" if res.get("runId") else "scheduled"))
                    out.append({"cluster_ids": cids, "mode": w["mode"], "title": title, "run_id": res.get("runId"), "outcome": outcome, "result": res})
                except Exception as e:
                    err = f"{type(e).__name__}: {str(e)[:250]}"
                    s.errors.append(f"calendar {cids[0] if cids else 'item'}: {err}")
                    out.append({"cluster_ids": cids, "mode": w["mode"], "title": title, "outcome": "failed", "result": {"error": err}})
            step_rec["output"] = sum(1 for o in out if o.get("outcome") in ("drafting", "scheduled", "validating", "dry_run"))
        return out

    async def _ideas(self, d: nd.DeskDeps, rec: RunRecorder, job: Job, *, limit: int) -> list[dict[str, Any]]:
        """The content ideas intake: puts matching ideas on the editorial calendar with a schedule and starts drafting them (research first)."""
        s: NewsJobState = self.state
        if limit <= 0:
            rec.log("info", "no room for content ideas in this run (max articles per run is used up)", outcome="skipped")
            return []
        async with rec.step("ideas") as o:
            try:
                r = await d.web.jobs_draft_ideas({"jobId": job.id, "runId": rec.run_id, "limit": limit, "dryRun": s.dry_run or not s.llm})
            except Exception as e:
                s.errors.append(f"ideas: {type(e).__name__}: {str(e)[:200]}")
                rec.log("warning", f"content ideas could not be started: {type(e).__name__}", outcome="failed")
                o["output"] = 0
                return []
            picked = [i for i in (r.get("ideas") or []) if isinstance(i, dict)]
            o["output"] = len(picked)
            o["detail"] = {"reason": r.get("reason"), "considered": r.get("considered")}
        out: list[dict[str, Any]] = []
        for i in picked:
            outcome = "dry_run" if (s.dry_run or not s.llm) else ("drafting" if i.get("runId") else "failed")
            out.append({"cluster_ids": [], "mode": "idea", "idea_id": i.get("ideaId"), "title": i.get("title"), "run_id": i.get("runId"), "status": None, "outcome": outcome, "result": {"calendar_id": i.get("calendarId"), "draft_id": i.get("draftId"), "error": i.get("error")}})
        if out:
            rec.log("info", f"{len(out)} content idea(s) {'would be drafted' if s.dry_run or not s.llm else 'sent to the Editorial crew'}", outcome="ideas")
        return out

    async def _notify(self, d: nd.DeskDeps, rec: RunRecorder, job: Job) -> None:
        s: NewsJobState = self.state
        if s.dry_run or not job.config.notify or not s.children:
            return
        async with rec.step("notify") as o:
            ready = sum(1 for c in s.children if c.get("outcome") in ("scheduled", "drafting"))
            try:
                r = await self.once(
                    f"notify:run_summary:{job.id}",
                    lambda: d.web.news_notify({"kind": "run_summary", "jobId": job.id, "jobName": job.name, "runId": rec.run_id, "ready": ready, "failedQuality": 0, "other": len(s.children) - ready}),
                    retry=False,
                )
                o["detail"] = {"sent": bool(r.get("sent"))}
            except Exception as e:
                o["detail"] = {"error": type(e).__name__}
            o["output"] = ready


# --- news_ingest_flow -----------------------------------------------------------------------------------------------


@persist(INSTANCE_ONLY)
class NewsIngestFlow(NewsHelpers, SeoFlow[NewsIngestState]):
    FLOW: ClassVar[str] = "news_ingest_flow"

    @start()
    async def ingest(self) -> None:
        async with self.step("ingest"):
            s = self.state
            d = await self.desk()
            rec, _ = await self.open_run(d, kind="ingest", job=None, trigger="manual", actor=s.actor)
            try:
                async with self._ingest_turn(d):
                    ing_d = nd.with_news_llm(d, [rec.run_id], job=None, enabled=d.news.enabled)
                    r = await nd.ingest(ing_d, rec, source_ids=list(s.source_ids) or None, force=s.force, llm_ok=d.news.enabled)
                s.result = {"new": r["new"], "clusters": len(r["clusters"])}
                await self.close_run(d, rec, "succeeded")
                s.outcome = "done"
            except Exception as e:
                s.errors.append(f"{type(e).__name__}: {str(e)[:300]}")
                await self.close_run(d, rec, "failed", s.errors[-1])
                s.outcome = "failed"


# --- news_train_flow ------------------------------------------------------------------------------------------------


@persist(INSTANCE_ONLY)
class NewsTrainFlow(NewsHelpers, SeoFlow[NewsTrainState]):
    """Retrains the topic classifier ingest uses to file stories under topics (desk.train_models). Without a serving
    classifier, ingest falls back to keyword rules and then Claude for every cluster the rules miss."""

    FLOW: ClassVar[str] = "news_train_flow"

    @start()
    async def train(self) -> None:
        async with self.step("train"):
            s = self.state
            d = await self.desk()
            rec, _ = await self.open_run(d, kind="train", job=None, trigger="cron" if s.triggered_by == "cron" else "manual", actor=s.actor)
            # Bootstrap labelling is booked to this run under the global news budget, like ingest's topic fallback.
            d = nd.with_news_llm(d, [rec.run_id], job=None, enabled=d.news.enabled)
            try:
                s.result = await nd.train_models(d, rec, bootstrap=s.bootstrap)
                await self.close_run(d, rec, "succeeded")
                s.outcome = "done"
            except BudgetExceeded as e:
                await self.close_run(d, rec, "paused_budget", e.detail)
                s.outcome = "paused_budget"
            except Exception as e:
                s.errors.append(f"{type(e).__name__}: {str(e)[:300]}")
                await self.close_run(d, rec, "failed", s.errors[-1])
                s.outcome = "failed"


NEWS_INPUTS: dict[str, type[BaseModel]] = {
    "news_job_flow": NewsJobInput,
    "news_ingest_flow": NewsIngestInput,
    "news_train_flow": NewsTrainInput,
}
