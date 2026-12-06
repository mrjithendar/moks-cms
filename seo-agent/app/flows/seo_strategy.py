"""seo_strategist_flow (D-182): the site's SEO strategy, as recommendations a person reviews.

    gather      (POST /performance/strategy/data: numbered facts from Search Console, GA4, DataForSEO and the published
                 content, each number marked actual, estimate or missing; the existing recommendation rules' strongest
                 findings; query clusters; cannibalization; how fresh each source is)
      → strategize  the SEO Strategist on cms-primary: new topics and changes to existing articles (metadata, refresh,
                    expansion, internal links, cannibalization, intent), each citing the facts it rests on, and the data
                    gaps it sees
      → check       deterministic: an item that cites no fact it was given, targets a path that is not a published
                    article, or writes a number its facts do not contain is left out, with the reason
      → store       (POST /performance/strategy: the report and the kept items as pending recommendations)

Recommendation-only: no article, metadata, canonical URL, date or sitewide SEO setting is changed. Keyword refresh, rank
tracking and backlink monitoring stay separate flows (keywords_refresh_flow, serp_ranks_flow, backlinks_flow); this flow
only reads what they stored.
"""

from __future__ import annotations

import logging
from typing import Any, ClassVar

from crewai.flow import listen, persist, start
from pydantic import Field, PrivateAttr

from ..agents import AgentDeps, run_agent
from ..agents.performance import SEO_STRATEGY, Fact, SiteStrategyInput, StrategyItem, as_dicts, check_strategy, evidence_rows, metric_fact
from ..llm import BudgetExceeded
from ..logs import RUN_ONLY
from ..narrate import count
from ..runs import INSTANCE_ONLY
from ..state import RunState, _In
from .base import SeoFlow

log = logging.getLogger("seo_agent.flows.seo_strategy")

TAGS = ("task:seo",)


class SeoStrategyInput(_In):
    actor: str | None = Field(default=None, max_length=200)


class SeoStrategyState(RunState):
    actor: str | None = None
    result: dict[str, Any] = Field(default_factory=dict)


def _facts(d: dict[str, Any]) -> list[Fact]:
    out = []
    for f in d.get("facts") or []:
        if not isinstance(f, dict) or not f.get("id"):
            continue
        metrics = [metric_fact(str(m.get("name") or "value"), m, str(m.get("period") or "")) for m in f.get("metrics") or [] if isinstance(m, dict)]
        out.append(Fact(id=str(f["id"]), kind=str(f.get("kind") or ""), subject=str(f.get("subject") or "")[:300], text=str(f.get("text") or "")[:600], path=f.get("path"), query=f.get("query"), article_id=f.get("articleId"), metrics=metrics))
    return out


@persist(INSTANCE_ONLY)
class SeoStrategistFlow(SeoFlow[SeoStrategyState]):
    FLOW: ClassVar[str] = "seo_strategist_flow"
    _data: dict[str, Any] = PrivateAttr(default_factory=dict)
    _input: SiteStrategyInput | None = PrivateAttr(default=None)
    _kept: list[StrategyItem] = PrivateAttr(default_factory=list)
    _removed: list[dict[str, Any]] = PrivateAttr(default_factory=list)
    _analysis: dict[str, Any] = PrivateAttr(default_factory=dict)
    _usage: dict[str, Any] = PrivateAttr(default_factory=dict)
    _problem: str | None = PrivateAttr(default=None)

    @start()
    async def gather(self) -> None:
        s = self.state
        async with self.step("gather") as rec:
            self._data = await self.retry(lambda: self.deps.web.performance_strategy_data({"runId": s.id}))
            d = self._data
            rec.detail.update({"as_of": d.get("asOf"), "facts": len(d.get("facts") or []), "articles": len(d.get("articles") or [])})
            for r in d.get("freshness") or []:
                if isinstance(r, dict):
                    log.info(f"Data freshness: {r.get('label')}: {r.get('note')} [{r.get('state')}]", extra={"event": "strategy_freshness"})

    @listen(gather)
    async def strategize(self) -> None:
        d = self._data
        if d.get("status") == "no_data":
            self._problem = "no Search Console data has been synced"
            log.warning("No strategy: no Search Console data has been synced; the report records how fresh each source is", extra={"event": "strategy_no_data"})
            return
        async with self.step("strategize") as rec:
            periods = d.get("periods") or {}
            cur, prev = periods.get("current") or [], periods.get("previous") or []
            self._input = SiteStrategyInput(
                as_of=str(d.get("asOf") or ""),
                periods=f"{'..'.join(cur)} vs {'..'.join(prev)}" if cur and prev else "",
                freshness=[f"{r.get('label')}: {r.get('note')} [{r.get('state')}]" for r in d.get("freshness") or [] if isinstance(r, dict)],
                facts=_facts(d),
                site_paths=[str(a.get("path")) for a in d.get("articles") or [] if isinstance(a, dict) and a.get("path")],
            )
            deps = AgentDeps(settings=self.deps.settings, llm=self.deps.llm, web=self.deps.web, retriever=self.deps.retriever, sleep=self.deps.sleep)
            try:
                r = await run_agent(SEO_STRATEGY, self._input, deps, tags=TAGS)
            except BudgetExceeded as e:
                meta = getattr(e, "metadata", None)
                if meta is not None:
                    self.state.add_cost(float(meta.cost_usd or 0), int(meta.total_tokens or 0))
                self._problem = f"the LLM budget refused the strategist: {e.detail}"
                log.warning(f"No strategy: {self._problem}", extra={"event": "strategy_budget"})
                return
            m = r.metadata
            self.state.add_cost(float(m.cost_usd or 0), int(m.total_tokens or 0))
            self._usage = {"executions": 1, "models": {m.model_alias: 1}, "tokens": m.total_tokens, "cost_usd": m.cost_usd, "skills": m.skills, "tool_calls": m.tool_calls}
            if not r.ok or r.output is None:
                self._problem = f"the strategist failed: {r.error.code if r.error else 'unknown'}: {r.error.message if r.error else ''}"[:400]
                log.warning(f"No strategy: {self._problem}", extra={"event": "strategy_failed"})
                return
            out = r.output
            self._kept, self._removed = check_strategy(self._input, out)
            self._analysis = {"summary": out.summary, "data_gaps": out.data_gaps[:20], "recommendations": as_dicts(self._kept)}
            rec.detail.update({"proposed": len(out.recommendations), "kept": len(self._kept), "removed": len(self._removed), "model": m.model_alias})
            log.log(
                logging.WARNING if self._removed else logging.INFO,
                f"Strategy: {count(len(out.recommendations), 'recommendation')} proposed, {len(self._kept)} kept"
                + (f", {len(self._removed)} left out (no fact behind them, a path the site does not have, or a number not in their facts)" if self._removed else ""),
                extra={"event": "strategy_checked", RUN_ONLY: {"removed": self._removed[:30], "summary": out.summary[:2000]}},
            )

    @listen(strategize)
    async def store(self) -> None:
        s = self.state
        d = self._data
        async with self.step("store") as rec:
            ids = {str(a.get("path")): str(a.get("id")) for a in d.get("articles") or [] if isinstance(a, dict) and a.get("id")}
            facts = {f.id: f for f in (self._input.facts if self._input else [])}
            recs: list[dict[str, Any]] = []
            for it in self._kept:
                metrics = [(f.id, m) for i in it.evidence_ids if (f := facts.get(i)) for m in f.metrics]
                evidence = [row for fid, m in metrics[:12] for row in evidence_rows([m], fact_id=fid)]
                if not evidence:  # a fact without numbers (e.g. a pattern found in the text): its text is the evidence
                    evidence = [{"metric": facts[i].kind or "fact", "period": d.get("asOf") or "", "value": None, "valueText": facts[i].text[:300], "source": "cms", "basis": "actual", "detail": {"fact": i}} for i in it.evidence_ids if i in facts][:5]
                problem = it.problem.strip() if len(it.problem.strip()) >= 10 else f"{it.kind.replace('_', ' ')}: {it.target_path or it.query or it.title}"
                action = it.action.strip() if len(it.action.strip()) >= 10 else f"{it.action.strip()} ({it.target_path or it.query or it.title})"
                recs.append(
                    {
                        "kind": it.kind,
                        "articleId": ids.get(it.target_path.rstrip("/") or "", None) if it.kind != "new_topic" else None,
                        "query": it.query or None,
                        "title": it.title[:200] or None,
                        "problem": problem[:1500],
                        "action": action[:1500],
                        "rationale": (it.rationale + (f" Search intent: {it.search_intent}." if it.search_intent else ""))[:2000],
                        "expectedImpact": it.expected_impact[:600],
                        "priority": it.priority,
                        "evidence": evidence,
                    }
                )
            no_data = d.get("status") == "no_data"
            status = "no_data" if no_data else ("partial" if self._problem else "complete")
            body = {
                "runId": s.id,
                "status": status,
                "asOf": d.get("asOf"),
                "periods": d.get("periods"),
                "freshness": [f for f in d.get("freshness") or [] if isinstance(f, dict)],
                "summary": {"facts": len(d.get("facts") or []), "counts": d.get("counts") or {}, "problem": self._problem},
                "analysis": self._analysis,
                "check": {"kept": len(self._kept), "removed": self._removed[:100]},
                "usage": self._usage,
                "recommendations": [r for r in recs if r["kind"] == "new_topic" or r["articleId"]],
            }
            res = await self.retry(lambda: self.deps.web.performance_strategy_store(body))
            got = res.get("recommendations") or {}
            s.result = {"report_id": res.get("reportId"), "status": status, **{k: got.get(k) for k in ("created", "refreshed", "reviewed", "dropped")}}
            s.outcome = {"complete": "done", "partial": "partial", "no_data": "no_data"}[status]
            if self._problem:
                s.errors.append(self._problem)
            rec.detail.update({"report": res.get("reportId"), "status": status, "new": got.get("created")})
            log.info(
                f"Report {res.get('reportId')} stored ({status}): {count(int(got.get('created') or 0), 'new recommendation')}, {int(got.get('refreshed') or 0)} refreshed, "
                f"{int(got.get('reviewed') or 0)} already reviewed by a person (left as they are). Nothing was changed on the site.",
                extra={"event": "strategy_stored"},
            )
