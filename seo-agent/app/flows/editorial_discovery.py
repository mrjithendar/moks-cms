"""editorial_discovery_flow (D-150): find topics for the editorial calendar from every configured source.

    plan   (GET /editorial/discovery/plan: switch, X token and capabilities, budget, sources, open topics)
      → x      trends for each configured place and a search (plus post counts for velocity) per query, through the web
               app (POST /editorial/discovery/x); only endpoints the last capability probe found open are called
      → news   fetch the content sources and read their story clusters (the same work as news_ingest_flow)
      → seo    Search Console gaps and content ideas (GET /editorial/discovery/seo-signals)
      → merge  the same story found in several places becomes one topic: titles compared by meaning with the
               embeddings model's own "same story" cutoff (app/calibration.py cluster_join_cosine), against this
               run's topics and the open ones found before; each topic is checked against the site's articles
      → store  POST /editorial/discovery/candidates, then /finish

Nothing is ranked, written, scheduled or published here: topic ranking decides what reaches the calendar. The web app
holds the X bearer token; this agent never sees it. An X error stops the X part (no more credits are spent on it) and
the run goes on with the other sources.

A source that is on but finds nothing says why (D-174): no X searches or places, no content source switched on, no
new story since the last run, no Search Console cluster above the gap minimum, no content idea waiting. The notes go
into the run log and onto the run's row (`/finish`, `notes`), so the discovery history shows them.
"""

from __future__ import annotations

import logging
import math
import re
from datetime import UTC, datetime, timedelta
from functools import partial
from typing import Any, ClassVar

from crewai.flow import listen, persist, start
from pydantic import Field, PrivateAttr

from .. import metrics
from ..calibration import calibration_for
from ..news import desk as nd
from ..runs import INSTANCE_ONLY
from ..state import RunState, _In
from ..webapp import WebAppError
from .base import SeoFlow
from .news import NewsHelpers

log = logging.getLogger("seo_agent.flows.editorial_discovery")

# The news desk's rule for "the site already covers this" (desk.py classify_and_novelty: update_candidate).
SITE_COVERED_SCORE = 0.86
# X errors after which no more X requests are made in this run (the request reached X and was refused or charged).
X_STOP_CODES = frozenset({"x_auth", "x_quota", "x_rate_limited", "x_budget", "x_off", "x_not_permitted", "discovery_off"})
# Run-log labels of the sources a note can be about (the web app's discovery history uses the same keys).
NOTE_LABELS = {"x": "X", "news": "News", "gaps": "Search Console gaps", "ideas": "Content ideas"}


class EditorialDiscoveryInput(_In):
    slot: str | None = Field(default=None, max_length=80, pattern=r"^[0-9A-Za-z:_.+-]+$")


class EditorialDiscoveryState(RunState):
    slot: str | None = None
    result: dict[str, Any] = Field(default_factory=dict)
    # The news ingest's run row and counters (NewsHelpers.open_run / close_run).
    news_run_id: str = ""
    counters: dict[str, int] = Field(default_factory=dict)


def _norm(text: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^\w\s]", " ", text.replace("#", " ").lower())).strip()


def _cos(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b, strict=False))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0


def _merge_signals(into: dict[str, Any], add: dict[str, Any]) -> None:
    """Signals from several sources of one story: numbers keep the largest, lists are joined, the rest is kept."""
    for k, v in add.items():
        if k not in into:
            into[k] = v
        elif isinstance(v, (int, float)) and isinstance(into[k], (int, float)):
            into[k] = max(into[k], v)
        elif isinstance(v, list) and isinstance(into[k], list):
            into[k] = (into[k] + [x for x in v if x not in into[k]])[:20]


@persist(INSTANCE_ONLY)
class EditorialDiscoveryFlow(NewsHelpers, SeoFlow[EditorialDiscoveryState]):
    FLOW: ClassVar[str] = "editorial_discovery_flow"
    _plan: dict[str, Any] = PrivateAttr(default_factory=dict)
    _topics: list[dict[str, Any]] = PrivateAttr(default_factory=list)
    _counts: dict[str, int] = PrivateAttr(default_factory=dict)
    _x_stopped: str | None = PrivateAttr(default=None)
    _notes: dict[str, str] = PrivateAttr(default_factory=dict)

    def _tally(self, key: str, n: int = 1) -> None:
        self._counts[key] = self._counts.get(key, 0) + n

    def _note(self, source: str, text: str) -> None:
        """Why a source found nothing, in words: the run log now, the run's row on finish."""
        text = text.strip()[:600]
        if not text:
            return
        self._notes[source] = text
        log.info("%s: %s", NOTE_LABELS.get(source, source), text, extra={"event": "discovery_source_empty", "source": source})

    def _add(self, title: str, *, summary: str = "", keywords: list[str] | None = None, category: str | None = None, time_sensitive: bool = False, source: dict[str, Any], signals: dict[str, Any], site_match: dict[str, Any] | None = None) -> None:
        title = title.strip()[:300]
        if len(title) < 3:
            return
        self._topics.append(
            {
                "title": title,
                "summary": summary[:2000],
                "keywords": [k for k in (keywords or []) if k][:30],
                "category": category,
                "timeSensitive": time_sensitive,
                "sources": [source],
                "signals": dict(signals),
                "siteMatch": site_match,
            }
        )

    @start()
    async def plan(self) -> None:
        async with self.step("plan") as rec:
            self._plan = await self.retry(lambda: self.deps.web.editorial_discovery_plan())
            p = self._plan
            rec.detail.update({"enabled": bool(p.get("enabled")), "x": {k: (p.get("x") or {}).get(k) for k in ("configured", "trends", "search", "counts", "remainingThisMonth")}, "open_topics": len(p.get("open") or [])})
            if not p.get("enabled"):
                self.state.outcome = "disabled"
                log.info("Topic discovery is switched off (Settings → Editorial calendar → Topic discovery); nothing ran", extra={"event": "discovery_disabled"})

    @listen(plan)
    async def x(self) -> None:
        if self.state.outcome == "disabled":
            return
        async with self.step("x") as rec:
            x = self._plan.get("x") or {}
            if not x.get("configured"):
                rec.detail["skipped"] = "no X bearer token"
                self._note("x", "No X bearer token (X_BEARER_TOKEN) is set, so X was not asked.")
                return
            if not x.get("woeids") and not x.get("queries"):
                rec.detail["skipped"] = "no searches or places"
                why = "No searches and no places are set in Topic discovery"
                spikes = int(x.get("spikeTopics") or 0)
                if spikes and x.get("useSpikeTopics") is False:
                    why += f', and "Also search the X topic spikes topics" is off ({spikes} topics there)'
                self._note("x", why + ": there was nothing to ask X.")
                return
            run_id = self.state.id
            if x.get("trends"):
                for woeid in x.get("woeids") or []:
                    if not await self._x_call({"kind": "trends", "runId": run_id, "woeid": int(woeid)}, f"trends {woeid}"):
                        break
            elif x.get("woeids"):
                rec.detail["trends"] = "trends are not open to this account (last capability check)"
            for q in x.get("queries") or []:
                if self._x_stopped:
                    break
                label, query = str(q.get("label") or q.get("query")), str(q.get("query"))
                counts = await self._x_call({"kind": "counts", "runId": run_id, "label": label, "query": query}, f"counts {label}") if x.get("counts") else None
                search = await self._x_call({"kind": "search", "runId": run_id, "label": label, "query": query}, f"search {label}") if x.get("search") and not self._x_stopped else None
                if not search and not counts:
                    continue
                signals: dict[str, Any] = {}
                if counts:
                    signals.update({"x_posts_day": counts.get("posts"), "x_baseline": counts.get("baseline"), "x_velocity": counts.get("velocity")})
                if search:
                    signals.update({"x_sampled": search.get("sampled"), "x_kept": search.get("posts"), "x_likes": search.get("likes"), "x_reposts": search.get("reposts"), "x_replies": search.get("replies"), "x_quotes": search.get("quotes"), "x_impressions": search.get("impressions"), "x_dropped": search.get("dropped")})
                tags = [str(h.get("tag")) for h in (search or {}).get("hashtags") or []][:10]
                # A search topic is a standing interest, not news: how fast it grows (velocity) is a signal for ranking.
                self._add(
                    label,
                    keywords=tags,
                    time_sensitive=False,
                    source={"kind": "x_search", "ref": query, "title": label, "url": ((search or {}).get("top") or [{}])[0].get("url") if search and search.get("top") else None},
                    signals={k: v for k, v in signals.items() if v is not None},
                )
                self._tally("x_topics")
            rec.detail.update({"topics": self._counts.get("x_topics", 0), "trends": self._counts.get("x_trends", 0), "stopped": self._x_stopped})
            if not self._x_stopped and not self._counts.get("x_topics") and not self._counts.get("x_trends"):
                closed = []
                if x.get("woeids") and not x.get("trends"):
                    closed.append("trends")
                if x.get("queries") and not x.get("search") and not x.get("counts"):
                    closed.append("recent search and post counts")
                if closed:
                    self._note("x", f"X does not open {' or '.join(closed)} to this account (last Check X access), so nothing was asked.")
                else:
                    self._note("x", f"X answered {self._counts.get('x_requests', 0)} requests, but no topic came back from them.")

    async def _x_call(self, body: dict[str, Any], what: str) -> dict[str, Any] | None:
        if self._x_stopped:
            return None
        try:
            r = await self.deps.web.editorial_discovery_x(body)
        except WebAppError as e:
            self._tally("x_errors")
            if e.code in X_STOP_CODES:
                self._x_stopped = f"{e.code}: {e.message}"[:300]
                log.warning("X stopped for this run (%s): %s", what, e.message, extra={"event": "discovery_x_stopped"})
                self.state.errors.append(f"X {what}: {e.message}"[:300])
            else:
                log.warning("X %s failed: %s", what, e.message, extra={"event": "discovery_x_failed"})
            return None
        self._tally("x_requests")
        if body["kind"] == "trends":
            for t in r.get("trends") or []:
                self._add(
                    str(t.get("name") or ""),
                    time_sensitive=True,
                    source={"kind": "x_trend", "ref": f"woeid:{body['woeid']}", "title": str(t.get("name") or "")},
                    signals={k: v for k, v in {"x_trend_rank": t.get("rank"), "x_trend_posts": t.get("postCount"), "x_trend_woeid": body["woeid"]}.items() if v is not None},
                )
                self._tally("x_trends")
        return dict(r)

    @listen(x)
    async def news(self) -> None:
        if self.state.outcome == "disabled":
            return
        async with self.step("news") as rec:
            n = self._plan.get("news") or {}
            if not n.get("enabled"):
                rec.detail["skipped"] = "news sources are off for discovery"
                return
            if n.get("sources") == 0:
                self._note("news", "No content source is switched on (Editorial calendar → Content sources).")
            ingested: int | None = None
            try:
                d = await self.desk()
                news_rec, _ = await self.open_run(d, kind="ingest", job=None, trigger="flow", actor="editorial_discovery_flow")
                try:
                    async with self._ingest_turn(d):
                        ing_d = nd.with_news_llm(d, [news_rec.run_id], job=None, enabled=d.news.enabled)
                        r = await nd.ingest(ing_d, news_rec, force=False, llm_ok=d.news.enabled)
                    await self.close_run(d, news_rec, "succeeded")
                    rec.detail["ingest"] = {"new": r.get("new"), "clusters": len(r.get("clusters") or [])}
                    ingested = int(r.get("new") or 0)
                except Exception as e:
                    await self.close_run(d, news_rec, "failed", f"{type(e).__name__}: {str(e)[:300]}")
                    raise
                since = datetime.fromisoformat(n["since"]) if n.get("since") else d.clock() - timedelta(days=1)
                clusters = [c for c in await d.store.recent_clusters(since) if c.get("status") in ("new", "update_candidate")]
            except Exception as e:  # news must not stop the other sources
                self.state.errors.append(f"news: {type(e).__name__}: {str(e)[:300]}")
                log.warning("News discovery failed: %s", e, extra={"event": "discovery_news_failed"})
                return
            items = await d.store.items_by_cluster([str(c["id"]) for c in clusters]) if clusters else {}
            for c in clusters:
                cid = str(c["id"])
                cluster_items = items.get(cid, [])[:8]
                topics = c.get("topics") or []
                site = c.get("site_match") or None
                self._add(
                    str(c.get("title") or ""),
                    summary=" ".join(str(i.get("summary") or "") for i in cluster_items[:2]).strip(),
                    keywords=[str(t.get("slug")) for t in topics if isinstance(t, dict) and t.get("slug")],
                    time_sensitive=True,
                    source={"kind": "news", "ref": cid, "title": str(c.get("title") or ""), "url": str(cluster_items[0].get("url")) if cluster_items else None, "publisher": str(cluster_items[0].get("source_name") or "") if cluster_items else None},
                    signals={
                        k: v
                        for k, v in {
                            "news_source_count": c.get("source_count"),
                            "news_item_count": c.get("item_count"),
                            "news_burst": c.get("burst"),
                            "news_severity": c.get("severity"),
                            "news_first_seen": str(c.get("first_seen")) if c.get("first_seen") else None,
                            "news_topic_slugs": [t.get("slug") for t in topics if isinstance(t, dict)],
                            "news_urls": [str(i.get("url")) for i in cluster_items if i.get("url")][:8],
                        }.items()
                        if v not in (None, [])
                    },
                    site_match={"path": site.get("path"), "title": site.get("title"), "score": float(site.get("score") or 0)} if isinstance(site, dict) and site.get("path") else None,
                )
                self._tally("news_found")
            rec.detail["topics"] = self._counts.get("news_found", 0)
            if not clusters and "news" not in self._notes:
                fetched = f" ({ingested} new {'item' if ingested == 1 else 'items'} fetched in this run)" if ingested is not None else ""
                self._note("news", f"No new or updated story in the content sources since {(since.astimezone(UTC) if since.tzinfo else since):%Y-%m-%d %H:%M} UTC{fetched}.")

    @listen(news)
    async def seo(self) -> None:
        if self.state.outcome == "disabled":
            return
        async with self.step("seo") as rec:
            s = self._plan.get("seo") or {}
            if not s.get("contentGaps") and not s.get("contentIdeas"):
                rec.detail["skipped"] = "Search Console gaps and content ideas are off for discovery"
                return
            try:
                sig = await self.retry(lambda: self.deps.web.editorial_discovery_seo_signals())
            except WebAppError as e:
                self.state.errors.append(f"seo: {e.message}"[:300])
                return
            for err in sig.get("errors") or []:
                self.state.errors.append(f"seo: {err}"[:300])
                log.warning("%s", err, extra={"event": "discovery_seo_failed"})
            for key, text in (sig.get("notes") or {}).items():
                if key in ("gaps", "ideas") and isinstance(text, str):
                    self._note(key, text)
            for g in sig.get("gaps") or []:
                self._add(
                    str(g.get("topic") or ""),
                    keywords=[str(q) for q in g.get("queries") or []][:10],
                    source={"kind": "gsc_gap", "ref": str(g.get("topic") or ""), "title": str(g.get("topic") or "")},
                    signals={k: v for k, v in {"gsc_impressions": g.get("impressions"), "gsc_clicks": g.get("clicks"), "gsc_best_position": g.get("bestPosition"), "gsc_queries": g.get("queries")}.items() if v is not None},
                )
                self._tally("gsc_topics")
            for i in sig.get("ideas") or []:
                self._add(
                    str(i.get("title") or ""),
                    summary=str(i.get("angle") or ""),
                    keywords=[str(i["targetQuery"])] if i.get("targetQuery") else [],
                    source={"kind": "content_idea", "ref": str(i.get("id")), "title": str(i.get("title") or "")},
                    signals={k: v for k, v in {"idea_score": i.get("score"), "idea_source": i.get("source"), "idea_target_query": i.get("targetQuery")}.items() if v is not None},
                )
                self._tally("idea_topics")
            rec.detail.update({"gaps": self._counts.get("gsc_topics", 0), "ideas": self._counts.get("idea_topics", 0)})

    @listen(seo)
    async def merge(self) -> None:
        if self.state.outcome == "disabled":
            return
        async with self.step("merge") as rec:
            topics = self._topics
            rec.detail["found"] = len(topics)
            if not topics:
                return
            # 1. Exact: the same words.
            by_key: dict[str, dict[str, Any]] = {}
            for t in topics:
                k = _norm(t["title"])
                if k in by_key:
                    self._fold(by_key[k], t)
                else:
                    by_key[k] = t
            merged = list(by_key.values())
            # 2. By meaning, with the embeddings model's own "same story" cutoff; then against open topics found before.
            embed = self.deps.extra.get("news_embed")
            open_rows = list(self._plan.get("open") or [])
            if embed is not None:
                model = str(self.deps.extra.get("news_embedding_model") or getattr(embed, "model", "") or getattr(embed, "name", "") or "")
                cutoff = calibration_for(model).cluster_join_cosine
                vecs = await embed([t["title"] for t in merged])
                kept: list[tuple[dict[str, Any], list[float]]] = []
                for t, v in zip(merged, vecs, strict=True):
                    match = next((k for k in kept if _cos(k[1], v) >= cutoff), None)
                    if match:
                        self._fold(match[0], t)
                    else:
                        kept.append((t, v))
                merged = [k[0] for k in kept]
                if open_rows:
                    ovecs = await embed([str(o.get("title") or "") for o in open_rows])
                    for t, v in kept:
                        best = max(((o, _cos(ov, v)) for o, ov in zip(open_rows, ovecs, strict=True)), key=lambda x: x[1], default=(None, 0.0))
                        if best[0] is not None and best[1] >= cutoff:
                            t["mergeInto"] = str(best[0]["id"])
                rec.detail["cutoff"] = cutoff
            # 3. Is the site already covering it? (news clusters bring their own site match)
            retriever = self.deps.retriever
            if retriever is not None and getattr(retriever, "available", True):
                for t in merged:
                    if t.get("siteMatch"):
                        continue
                    try:
                        hits = await retriever.search(t["title"], k=1, rerank=False)
                    except Exception:  # the index being down never stops discovery
                        break
                    if hits:
                        h = hits[0]
                        t["siteMatch"] = {"path": h.path, "title": h.title, "score": round(float(h.score), 4)}
            for t in merged:
                sm = t.get("siteMatch") or {}
                t["signals"]["site_similarity"] = sm.get("score")
                t["signals"]["site_covered"] = bool(sm.get("score") is not None and float(sm["score"]) >= SITE_COVERED_SCORE)
                t["signals"]["source_kinds"] = sorted({s["kind"] for s in t["sources"]})
            self._topics = merged
            rec.detail.update({"topics": len(merged), "merged_into_open": sum(1 for t in merged if t.get("mergeInto"))})

    def _fold(self, into: dict[str, Any], t: dict[str, Any]) -> None:
        into["sources"] = (into["sources"] + [s for s in t["sources"] if s not in into["sources"]])[:40]
        into["keywords"] = list(dict.fromkeys(into["keywords"] + t["keywords"]))[:30]
        into["timeSensitive"] = into["timeSensitive"] or t["timeSensitive"]
        if not into.get("summary") and t.get("summary"):
            into["summary"] = t["summary"]
        if not into.get("siteMatch") and t.get("siteMatch"):
            into["siteMatch"] = t["siteMatch"]
        _merge_signals(into["signals"], t["signals"])

    @listen(merge)
    async def store(self) -> None:
        s = self.state
        async with self.step("store") as rec:
            created = updated = 0
            if s.outcome != "disabled" and self._topics:
                for i in range(0, len(self._topics), 100):
                    r = await self.retry(partial(self.deps.web.editorial_discovery_candidates, {"runId": s.id, "candidates": [{k: v for k, v in t.items() if v is not None} for t in self._topics[i : i + 100]]}))
                    created += int(r.get("created") or 0)
                    updated += int(r.get("updated") or 0)
            if s.outcome != "disabled":
                s.outcome = "topics_found" if self._topics else "nothing_found"
                for t in self._topics:
                    for kind in {str(src.get("kind") or "") for src in t.get("sources") or [] if isinstance(src, dict)}:
                        metrics.EDITORIAL_TOPICS_FOUND.labels(source=metrics.topic_source_label(kind)).inc()
            status = "skipped" if s.outcome == "disabled" else ("partial" if s.errors else "succeeded")
            await self.retry(lambda: self.deps.web.editorial_discovery_finish({"runId": s.id, "status": status, "topics": len(self._topics), "created": created, "updated": updated, "error": (s.errors[0] if s.errors else None), "counts": self._counts, "notes": dict(self._notes)}))
            s.result = {"topics": len(self._topics), "created": created, "updated": updated, **self._counts, **({"x_stopped": self._x_stopped} if self._x_stopped else {}), **({"notes": dict(self._notes)} if self._notes else {})}
            # Topic ranking (D-151): "select after discovery" starts selection (score, plan, calendar) as a child run.
            if s.outcome == "topics_found" and self._plan.get("selectAfter"):
                try:
                    child = await self.deps.runner.kickoff("editorial_selection_flow", {}, triggered_by="flow", actor="editorial_discovery_flow")
                    s.result["selection_run"] = child.get("run_id")
                except Exception as e:  # selection can always be started by hand
                    s.errors.append(f"selection not started: {type(e).__name__}: {str(e)[:200]}")
            rec.detail.update(s.result)
            log.info("Topic discovery: %d topics (%d new, %d seen before)", len(self._topics), created, updated, extra={"event": "discovery_done"})

