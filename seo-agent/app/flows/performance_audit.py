"""content_performance_audit_flow (D-182): how every published article performs over one window, and what to change.

    gather    (POST /performance/audit/data: each article's Search Console and GA4 numbers for the window and the window
               before, each marked actual, estimate or missing; the signals from the thresholds in SEO settings; the
               site's totals and distribution; how fresh each source is)
      → classify  the Content Performance Analyst on cms-fast, a batch of articles per call: labels (high or low
                  performing, growing, declining, high impressions with low CTR, decay, outdated references, intent
                  mismatch, insufficient data). Each label is checked against the article's numbers; the signals' own
                  labels are kept even when the model leaves them out
      → analyse   the same agent on cms-primary, one article at a time, for the articles that need a closer look
                  (`deep_max` caps how many; empty = the agent's SEO_PERFORMANCE_DEEP_MAX, 0 = none): findings and
                  recommended changes, each
                  number checked against the article's input
      → store     (POST /performance/audit: the report, every article's labels and metrics, and the recommendations as
                  pending recommendations a person reviews)

Recommendation-only: no article, metadata, canonical URL or date is changed, nothing is republished. A budget refusal
or a failed model call does not lose the measurements: the report is stored as partial, with the reason.
"""

from __future__ import annotations

import logging
from typing import Any, ClassVar, Literal

from crewai.flow import listen, persist, start
from pydantic import Field, PrivateAttr

from ..agents import AgentDeps, AgentResult, run_agent
from ..agents.performance import (
    CLASSIFY,
    DEEP_AUDIT,
    ArticleAuditInput,
    ArticleLabels,
    ClassifyArticle,
    ClassifyInput,
    MetricFact,
    QueryLine,
    as_dicts,
    check_audit,
    check_labels,
    evidence_rows,
    metric_fact,
)
from ..llm import BudgetExceeded
from ..logs import RUN_ONLY
from ..narrate import count
from ..runs import INSTANCE_ONLY
from ..state import RunState, _In
from .base import SeoFlow

log = logging.getLogger("seo_agent.flows.performance_audit")

BATCH = 20  # articles per classification call (keeps one answer well inside the fast tier's output limit)
TAGS = ("task:performance-analysis",)
CLASSIFY_METRICS = ("clicks", "impressions", "ctr", "position", "expected_ctr", "sessions", "engagement_rate", "avg_engagement_seconds", "age_days")
CLASSIFY_QUERIES = 5


class PerformanceAuditInput(_In):
    window_days: Literal[7, 30, 60, 90]
    # How many articles get the in-depth (cms-primary) analysis in one run: empty = the agent's performance_deep_max
    # (SEO_PERFORMANCE_DEEP_MAX, default 10; it used to be every flagged article, G-AI-5), 0 = none (labels only).
    # The owner sets it on the schedule.
    deep_max: int | None = Field(default=None, ge=0, le=1000)
    actor: str | None = Field(default=None, max_length=200)


class PerformanceAuditState(RunState):
    window_days: int = 0
    deep_max: int | None = None
    actor: str | None = None
    result: dict[str, Any] = Field(default_factory=dict)


def _freshness_lines(rows: list[Any]) -> list[str]:
    return [f"{r.get('label')}: {r.get('note')} [{r.get('state')}]" for r in rows if isinstance(r, dict)][:10]


def _metrics(a: dict[str, Any], names: tuple[str, ...] | None = None) -> list[MetricFact]:
    m = a.get("metrics") or {}
    keys = [k for k in (names or tuple(m)) if k in m]
    return [metric_fact(k, m[k]) for k in keys if isinstance(m[k], dict)]


def _queries(a: dict[str, Any], n: int) -> list[QueryLine]:
    out = []
    for q in (a.get("queries") or [])[:n]:
        if isinstance(q, dict) and q.get("query"):
            out.append(QueryLine(query=str(q["query"])[:300], clicks=float(q.get("clicks") or 0), impressions=float(q.get("impressions") or 0), ctr=q.get("ctr"), position=q.get("position"), intent=str(q.get("intent") or ""), search_volume=q.get("searchVolume")))
    return out


def _impressions(a: dict[str, Any]) -> float:
    v = ((a.get("metrics") or {}).get("impressions") or {}).get("value")
    return float(v) if isinstance(v, (int, float)) else -1.0


@persist(INSTANCE_ONLY)
class ContentPerformanceAuditFlow(SeoFlow[PerformanceAuditState]):
    FLOW: ClassVar[str] = "content_performance_audit_flow"
    _data: dict[str, Any] = PrivateAttr(default_factory=dict)
    _labels: dict[str, tuple[list[str], bool]] = PrivateAttr(default_factory=dict)
    _deep: dict[str, dict[str, Any]] = PrivateAttr(default_factory=dict)
    _recs: list[dict[str, Any]] = PrivateAttr(default_factory=list)
    _removed: list[dict[str, Any]] = PrivateAttr(default_factory=list)
    _problems: list[str] = PrivateAttr(default_factory=list)
    _usage: dict[str, Any] = PrivateAttr(default_factory=lambda: {"executions": 0, "failed": 0, "models": {}, "tokens": 0, "cost_usd": 0.0})
    _stopped: str | None = PrivateAttr(default=None)

    def _agent_deps(self) -> AgentDeps:
        d = self.deps
        return AgentDeps(settings=d.settings, llm=d.llm, web=d.web, retriever=d.retriever, sleep=d.sleep)

    def _count(self, r: AgentResult[Any] | None, meta: Any = None) -> None:
        m = meta if meta is not None else (r.metadata if r is not None else None)
        if m is None:
            return
        u = self._usage
        u["executions"] += 1
        u["models"][m.model_alias] = u["models"].get(m.model_alias, 0) + 1
        u["tokens"] += int(m.total_tokens or 0)
        u["cost_usd"] = round(u["cost_usd"] + float(m.cost_usd or 0), 6)
        self.state.add_cost(float(m.cost_usd or 0), int(m.total_tokens or 0))
        if r is not None and not r.ok:
            u["failed"] += 1

    async def _run(self, spec: Any, payload: Any) -> AgentResult[Any] | None:
        """One agent execution; a budget refusal stops every later model call of the run (the measurements still go in)."""
        if self._stopped:
            return None
        try:
            r = await run_agent(spec, payload, self._agent_deps(), tags=TAGS)
        except BudgetExceeded as e:
            self._count(None, getattr(e, "metadata", None))
            self._stopped = f"the LLM budget refused a call: {e.detail}"
            log.warning(f"No more model calls in this run: {self._stopped}", extra={"event": "performance_budget"})
            return None
        self._count(r)
        if not r.ok:
            self._problems.append(f"{spec.prompt_version}: {r.error.code if r.error else 'failed'}")
        return r

    @start()
    async def gather(self) -> None:
        s = self.state
        async with self.step("gather") as rec:
            self._data = await self.retry(lambda: self.deps.web.performance_audit_data({"runId": s.id, "windowDays": s.window_days}))
            d = self._data
            arts = [a for a in d.get("articles") or [] if isinstance(a, dict)]
            rec.detail.update({"window_days": s.window_days, "as_of": d.get("asOf"), "articles": len(arts)})
            for line in _freshness_lines(d.get("freshness") or []):
                log.info(f"Data freshness: {line}", extra={"event": "performance_freshness"})
            if d.get("status") == "no_data":
                log.warning("No Search Console or GA4 data has been synced: the report records only how fresh each source is", extra={"event": "performance_no_data"})

    @listen(gather)
    async def classify(self) -> None:
        s = self.state
        d = self._data
        arts = [a for a in d.get("articles") or [] if isinstance(a, dict)]
        if d.get("status") == "no_data" or not arts:
            return
        async with self.step("classify") as rec:
            periods = d.get("periods") or {}
            cur, prev = periods.get("current") or [], periods.get("previous") or []
            period_text = f"{'..'.join(cur)} vs {'..'.join(prev)}" if cur and prev else ""
            site = [metric_fact(k, v, "..".join(cur)) for k, v in (d.get("site") or {}).items() if isinstance(v, dict)]
            dist: list[MetricFact] = []
            for x in d.get("distribution") or []:
                for q in ("p25", "median", "p75"):
                    if isinstance(x, dict) and x.get(q) is not None:
                        dist.append(MetricFact(name=f"{x.get('metric')} {q} across {x.get('n')} articles", value=float(x[q]), unit="", basis="actual", source="gsc" if x.get("metric") in ("clicks", "impressions", "ctr") else "ga4", period="..".join(cur)))
            removed: list[dict[str, Any]] = []
            for i in range(0, len(arts), BATCH):
                batch = arts[i : i + BATCH]
                items = [
                    ClassifyArticle(
                        article_id=str(a["articleId"]),
                        path=str(a["path"]),
                        title=str(a.get("title") or ""),
                        published_at=str(a.get("publishedAt") or "")[:10],
                        metrics=_metrics(a, CLASSIFY_METRICS),
                        signals=[f"{g.get('key')}: {g.get('detail')}" for g in a.get("signals") or [] if isinstance(g, dict)],
                        queries=_queries(a, CLASSIFY_QUERIES),
                    )
                    for a in batch
                ]
                r = await self._run(CLASSIFY, ClassifyInput(window_days=s.window_days, periods=period_text, site=site, distribution=dist, articles=items))
                got: dict[str, ArticleLabels] = {o.article_id: o for o in (r.output.articles if r is not None and r.ok and r.output is not None else [])}
                for a, item in zip(batch, items, strict=True):
                    keys = [str(g.get("key")) for g in a.get("signals") or [] if isinstance(g, dict)]
                    labels, deep, gone = check_labels(item, got.get(item.article_id), keys)
                    removed += gone
                    self._labels[item.article_id] = (labels, deep)
            self._removed += removed
            flagged = sum(1 for _l, deep in self._labels.values() if deep)
            rec.detail.update({"classified": len(self._labels), "flagged": flagged, "labels_removed": len(removed)})
            log.log(
                logging.WARNING if removed else logging.INFO,
                f"Classification: {count(len(self._labels), 'article')} labelled, {count(flagged, 'article')} flagged for a closer look"
                + (f", {count(len(removed), 'label')} left out (the numbers do not show them)" if removed else ""),
                extra={"event": "performance_classified", RUN_ONLY: {"removed": removed[:30]}},
            )

    @listen(classify)
    async def analyse(self) -> None:
        s = self.state
        d = self._data
        arts = {str(a["articleId"]): a for a in d.get("articles") or [] if isinstance(a, dict) and a.get("articleId")}
        flagged = sorted((a for aid, a in arts.items() if self._labels.get(aid, ([], False))[1]), key=_impressions, reverse=True)
        if not flagged:
            return
        cap = s.deep_max if s.deep_max is not None else max(0, int(self.deps.settings.performance_deep_max))
        chosen = flagged[:cap]
        if not chosen:
            log.info(f"No in-depth analysis: the limit is 0 ({count(len(flagged), 'article')} flagged keep their labels)", extra={"event": "performance_no_deep"})
            return
        async with self.step("analyse") as rec:
            periods = d.get("periods") or {}
            cur, prev = periods.get("current") or [], periods.get("previous") or []
            fresh = _freshness_lines(d.get("freshness") or [])
            for a in chosen:
                aid = str(a["articleId"])
                metrics = _metrics(a)
                inp = ArticleAuditInput(
                    article_id=aid,
                    path=str(a["path"]),
                    title=str(a.get("title") or ""),
                    seo_title=str(a.get("seoTitle") or ""),
                    description=str(a.get("description") or ""),
                    published_at=str(a.get("publishedAt") or "")[:10],
                    window_days=s.window_days,
                    periods=f"{'..'.join(cur)} vs {'..'.join(prev)}" if cur and prev else "",
                    labels=self._labels.get(aid, ([], False))[0],
                    signals=[f"{g.get('key')}: {g.get('detail')}" for g in a.get("signals") or [] if isinstance(g, dict)],
                    metrics=metrics,
                    queries=_queries(a, 10),
                    freshness=fresh,
                )
                r = await self._run(DEEP_AUDIT, inp)
                if r is None or not r.ok or r.output is None:
                    if self._stopped:
                        break
                    continue
                out, gone = check_audit(inp, r.output)
                self._removed += gone
                self._deep[aid] = {"health": out.health, "summary": out.summary, "findings": as_dicts(out.findings), "refresh_needed": out.refresh_needed}
                top_query = inp.queries[0].query if inp.queries else None
                for x in out.recommendations:
                    problem = (x.problem or x.reason).strip()
                    self._recs.append(
                        {
                            "kind": x.kind,
                            "articleId": aid,
                            "query": top_query if x.kind in ("metadata", "content_expansion", "intent_alignment") else None,
                            "problem": problem if len(problem) >= 10 else f"{x.kind.replace('_', ' ')} for {inp.path}",
                            "action": x.action.strip() if len(x.action.strip()) >= 10 else f"{x.action.strip()} ({inp.path})",
                            "rationale": x.reason[:2000],
                            "expectedImpact": x.expected_impact[:600],
                            "priority": x.priority,
                            "evidence": evidence_rows(metrics),
                        }
                    )
            rec.detail.update({"analysed": len(self._deep), "chosen": len(chosen), "flagged": len(flagged), "recommendations": len(self._recs)})
            log.info(
                f"In-depth analysis: {count(len(self._deep), 'article')} of {len(chosen)} chosen"
                + (f" ({len(flagged) - len(chosen)} more flagged, over the limit of {cap})" if len(flagged) > len(chosen) else "")
                + f", {count(len(self._recs), 'recommendation')} kept after the number check",
                extra={"event": "performance_analysed"},
            )

    @listen(analyse)
    async def store(self) -> None:
        s = self.state
        d = self._data
        async with self.step("store") as rec:
            arts = [a for a in d.get("articles") or [] if isinstance(a, dict) and a.get("articleId")]
            no_data = d.get("status") == "no_data"
            status = "no_data" if no_data else ("partial" if self._stopped or self._problems else "complete")
            label_counts: dict[str, int] = {}
            rows = []
            for a in arts:
                aid = str(a["articleId"])
                labels, _deep = self._labels.get(aid, ([], False))
                for label in labels:
                    label_counts[label] = label_counts.get(label, 0) + 1
                deep = self._deep.get(aid)
                rows.append(
                    {
                        "articleId": aid,
                        "path": str(a["path"]),
                        "labels": labels,
                        "metrics": a.get("metrics") or {},
                        "deep": deep is not None,
                        "health": deep["health"] if deep else None,
                        "summary": (deep["summary"] or None) if deep else None,
                        "findings": deep["findings"] if deep else [],
                        "refreshNeeded": deep["refresh_needed"] if deep else None,
                    }
                )
            body = {
                "runId": s.id,
                "windowDays": s.window_days,
                "status": status,
                "asOf": d.get("asOf"),
                "periods": d.get("periods"),
                "freshness": [f for f in d.get("freshness") or [] if isinstance(f, dict)],
                "summary": {
                    "articles": len(arts),
                    "labels": label_counts,
                    "analysed": len(self._deep),
                    "coverage": d.get("coverage"),
                    "site": d.get("site") or {},
                    "distribution": d.get("distribution") or [],
                    "thresholds": d.get("thresholds") or {},
                    "deep_max": s.deep_max if s.deep_max is not None else max(0, int(self.deps.settings.performance_deep_max)),
                    "stopped": self._stopped,
                    "problems": self._problems[:20],
                },
                "analysis": {"attention": [r["path"] for r in rows if r["deep"]][:200]},
                "check": {"removed": self._removed[:200], "removed_count": len(self._removed)},
                "usage": self._usage,
                "articles": rows,
                "recommendations": self._recs,
            }
            res = await self.retry(lambda: self.deps.web.performance_audit_store(body))
            recs = res.get("recommendations") or {}
            s.result = {"report_id": res.get("reportId"), "status": status, "articles": len(rows), "analysed": len(self._deep), **{k: recs.get(k) for k in ("created", "refreshed", "reviewed", "dropped")}}
            s.outcome = {"complete": "done", "partial": "partial", "no_data": "no_data"}[status]
            if self._stopped:
                s.errors.append(self._stopped)
            rec.detail.update({"report": res.get("reportId"), "status": status, "new": recs.get("created"), "refreshed": recs.get("refreshed")})
            log.info(
                f"Report {res.get('reportId')} stored ({status}): {count(len(rows), 'article')}, {count(int(recs.get('created') or 0), 'new recommendation')}, "
                f"{int(recs.get('refreshed') or 0)} refreshed, {int(recs.get('reviewed') or 0)} already reviewed by a person (left as they are). Nothing was changed on the site.",
                extra={"event": "performance_stored"},
            )
