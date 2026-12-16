"""weekly_recommendations_flow: rules → scoring → top N auto-eligible → one optimize_article_flow per article.

`prepare` calls the web app, which checks Search Console/GA4 freshness, refreshes the v1 rules and scores, picks the
top N articles with auto-eligible recommendations and **no open draft**, and reserves one draft per article (a
partial unique index guarantees one open draft per article). `fan_out` kicks off `optimize_article_flow` per draft
through the run manager with at most SEO_AGENT_FANOUT_CONCURRENCY (2) running at once; each child ends at its own
draft. A rerun is safe: articles with an open draft are not picked again, and a child already running for a draft
is reported as existing, not started twice.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any, ClassVar

from crewai.flow import listen, persist, start

from ..logs import log_fields
from ..narrate import count
from ..runs import INSTANCE_ONLY
from ..state import WeeklyState
from .base import SeoFlow

log = logging.getLogger("seo_agent.flows.weekly")


@persist(INSTANCE_ONLY)
class WeeklyRecommendationsFlow(SeoFlow[WeeklyState]):
    FLOW: ClassVar[str] = "weekly_recommendations_flow"

    @start()
    async def prepare(self) -> None:
        async with self.step("prepare"):
            limit = int(self.state.limit or self.deps.settings.weekly_max_articles)
            log.info(f"Asking the web app for up to {count(limit, 'article')} with recommendations that can be applied automatically and no open draft", extra={"event": "weekly_request", "limit": limit})
            self.state.prepared = p = await self.retry(lambda: self.deps.web.weekly_candidates(limit))
            items = p.get("items") or []
            try:
                recs = p.get("recommendations") or {}
                if not p.get("fresh", True):
                    log.info("Search Console data is older than 3 days: the web app queued a Search Console sync (this run uses what is there)", extra={"event": "weekly_stale_data"})
                if recs:
                    log.info(f"Recommendations refreshed: {recs.get('created', 0)} new, {recs.get('refreshed', 0)} updated", extra={"event": "weekly_recommendations", **log_fields({k: v for k, v in recs.items() if isinstance(v, int)}, "recommendations")})
                log.info(
                    f"Picked {count(len(items), 'article')}; a draft was reserved for each" if items else "Nothing to do: no article has recommendations that can be applied automatically without an open draft",
                    extra={"event": "weekly_picked", "articles": len(items)},
                )
                for it in items:
                    log.info(f"Article {it.get('articleId')}: draft {it.get('draftId')}, {count(len(it.get('recommendationIds') or []), 'recommendation')}", extra={"event": "weekly_item", "article_id": it.get("articleId"), "draft_id": it.get("draftId")})
            except Exception:
                # The web app reserved a draft per item: if the run stops before fan_out, nothing would ever take them
                # out of "generating" (the 8 drafts of 2026-11-30's run). Release them for Regenerate, then fail.
                for it in items:
                    await self._release(str(it.get("draftId")))
                raise

    @listen(prepare)
    async def fan_out(self) -> None:
        async with self.step("fan_out"):
            items = self.state.prepared.get("items", [])
            runner = self.deps.runner
            sem = asyncio.Semaphore(self.deps.settings.fanout_concurrency)
            if items:
                log.info(f"Starting optimize_article_flow for each of the {count(len(items), 'article')}, {self.deps.settings.fanout_concurrency} at a time; each one ends at its draft in the review queue", extra={"event": "weekly_fan_out", "articles": len(items)})
            kicked_off: set[str] = set()  # drafts whose run exists; the others still wait for their turn

            async def one(it: dict[str, Any]) -> dict[str, Any]:
                async with sem:
                    started = await runner.kickoff("optimize_article_flow", {"article_id": it["articleId"], "draft_id": it["draftId"], "recommendation_ids": it.get("recommendationIds", []), "trigger": "weekly"}, triggered_by="flow", correlation_id=self.state.id,
                        # Phase 02 G-RUN-9: a retried attempt of this run gets the child it already started, not a second one.
                        idempotency_key=self.once_key(f"optimize:{it['draftId']}"))
                    kicked_off.add(str(it["draftId"]))
                    done = started if started.get("existing") else await runner.wait(started["run_id"])
                    child_state = done.get("outputs") if isinstance(done.get("outputs"), dict) else {}
                    log.info(
                        f"Article {it['articleId']}: optimize_article_flow run {done.get('run_id') or started.get('run_id')} "
                        + ("was already running" if started.get("existing") else f"{done.get('status')}, outcome {(child_state or {}).get('outcome') or 'none'}"),
                        extra={"event": "weekly_child", "article_id": it["articleId"], "child_run_id": str(done.get("run_id") or started.get("run_id")), "status": done.get("status")},
                    )
                    # Children's cost stays on the children's own runs (summing runs must not count it twice).
                    return {"article_id": it["articleId"], "draft_id": it["draftId"], "run_id": str(done.get("run_id") or started.get("run_id")), "status": done.get("status"), "outcome": (child_state or {}).get("outcome"), "cost_usd": float(done.get("cost_usd") or 0)}

            try:
                results = await asyncio.gather(*(one(it) for it in items), return_exceptions=True)
            except BaseException:
                # This run was cancelled or reached its wall-clock limit (a run waits for each child, so ten articles
                # two at a time can take longer than one run may) while some children were still waiting for their
                # turn: their drafts would stay "generating" with no run behind them. Release them for Regenerate.
                waiting = [str(it["draftId"]) for it in items if str(it["draftId"]) not in kicked_off]
                if waiting:
                    log.warning(f"Stopped before starting {count(len(waiting), 'drafting run')}: their drafts are marked failed (Regenerate starts them)", extra={"event": "weekly_released", "drafts": len(waiting)})
                for draft_id in waiting:
                    await self._release(draft_id)
                raise
            children = []
            for it, r in zip(items, results, strict=True):
                if isinstance(r, BaseException):
                    log.warning(f"Article {it['articleId']}: could not run optimize_article_flow: {type(r).__name__}: {str(r)[:200]}", extra={"event": "weekly_child_failed", "article_id": it["articleId"]})
                    self.state.errors.append(f"{it['draftId']}: {type(r).__name__}")
                    await self._release(str(it["draftId"]))
                    children.append({"article_id": it["articleId"], "draft_id": it["draftId"], "status": "failed"})
                else:
                    children.append(r)
            self.state.children = children
            self.state.outcome = "done"

    async def _release(self, draft_id: str) -> None:
        """A reserved draft without a run would stay "generating": mark it generation_failed (Regenerate starts it)."""
        try:
            await self.deps.web.set_draft_status(draft_id, "generation_failed", "The drafting run could not be started; regenerate to try again.")
        except Exception:  # noqa: S110 - best effort; the failure is recorded on this run
            pass
