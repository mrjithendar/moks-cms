"""Phase 9 (D-182): seo_strategist_flow and content_performance_audit_flow. Recommendation-only flows on two Phase 3
agents: every label and number is checked against the data before it is stored, actual / estimate / missing numbers
stay apart, and nothing on the site is changed."""

from __future__ import annotations

import json
from dataclasses import dataclass, field, replace
from typing import Any

import pytest
from pydantic import ValidationError

from app.agents import UnknownAgent, run_agent
from app.agents.performance import (
    CLASSIFY,
    DEEP_AUDIT,
    SEO_STRATEGY,
    ArticleAuditInput,
    ArticleAuditOutput,
    ArticleLabels,
    ClassifyArticle,
    ClassifyInput,
    Fact,
    MetricFact,
    QueryLine,
    SiteStrategyInput,
    SiteStrategyOutput,
    check_audit,
    check_labels,
    check_strategy,
    evidence_rows,
    metric_fact,
)
from app.flows import CRON_FLOWS, FLOW_INFO, MCP_KICKOFF_ALLOWLIST, SPECS, check_kickoff
from app.flows.performance_audit import PerformanceAuditInput
from app.llm import BudgetExceeded, FakeLlm
from app.main import memory_container
from tests.conftest import FakeWebApp, settings
from tests.test_agents_runner import deps, fake, final

FLOWS = ("seo_strategist_flow", "content_performance_audit_flow")
# Tier aliases as a deployment sets them (CMS_MODEL_PRIMARY / CMS_MODEL_FAST).
TIERS = {"agent_model_primary": "cms-primary", "agent_model_fast": "cms-fast"}
CUR, PREV = ["2026-11-05", "2026-12-04"], ["2026-10-06", "2026-11-04"]


def m(value: float | None, previous: float | None = None, *, basis: str = "actual", source: str = "gsc", unit: str = "count", note: str = "") -> dict[str, Any]:
    return {"value": value, "previous": previous, "basis": basis, "source": source, "unit": unit, "note": note}


MISSING = m(None, None, basis="missing", note="no data for the period")
FRESHNESS = [
    {"source": "gsc", "label": "Search Console", "state": "ok", "latestDate": "2026-12-04", "ageDays": 2, "note": "latest day 2026-12-04, 30 of 30 days covered"},
    {"source": "ga4", "label": "Google Analytics", "state": "last_sync_failed", "latestDate": "2026-12-01", "ageDays": 5, "note": "the last sync failed"},
    {"source": "dataforseo_keywords", "label": "DataForSEO keywords", "state": "not_configured", "latestDate": None, "ageDays": None, "note": "not configured"},
]


def audit_data() -> dict[str, Any]:
    """What POST /performance/audit/data answers for a 30-day window (src/lib/seo-intel/performance/metrics.ts)."""
    declining = {
        "articleId": "a1",
        "path": "/blog/cert-manager",
        "title": "Debugging cert-manager",
        "seoTitle": "cert-manager guide",
        "description": "How cert-manager issues certificates.",
        "publishedAt": "2025-03-01T09:00:00Z",
        "metrics": {
            "clicks": m(40, 80),
            "impressions": m(2000, 2100),
            "ctr": m(0.02, 0.0381, unit="ratio"),
            "position": m(6.2, 5.1, unit="position"),
            "expected_ctr": m(0.05, None, basis="estimate", source="rule", unit="ratio", note="the CTR yardstick for position 6.2"),
            "sessions": m(55, 90, source="ga4"),
            "age_days": m(645, None, source="cms", unit="days"),
        },
        "signals": [{"key": "high_impressions_low_ctr", "detail": "2000 impressions at CTR 2.0%, expected 5.0%"}],
        "queries": [{"query": "cert-manager troubleshooting", "clicks": 20, "impressions": 900, "ctr": 0.0222, "position": 5.4, "intent": "informational", "searchVolume": 1300}],
    }
    new = {
        "articleId": "a2",
        "path": "/blog/new-post",
        "title": "A new post",
        "publishedAt": "2026-11-20T09:00:00Z",
        "metrics": {"clicks": m(10, None, note="not published in the previous window"), "impressions": m(300, None, note="not published in the previous window")},
        "signals": [],
        "queries": [],
    }
    unmeasured = {"articleId": "a3", "path": "/blog/no-data", "title": "No data yet", "publishedAt": "2026-12-03T09:00:00Z", "metrics": {"clicks": MISSING, "impressions": MISSING}, "signals": [], "queries": []}
    return {
        "status": "ok",
        "windowDays": 30,
        "asOf": "2026-12-04",
        "periods": {"current": CUR, "previous": PREV},
        "coverage": {"gsc": {"current": 30, "previous": 30, "days": 30}, "ga4": {"current": 27, "previous": 30, "days": 30}},
        "site": {"clicks": m(400, 500), "impressions": m(20000, 19000)},
        "distribution": [{"metric": "clicks", "n": 3, "p25": 10, "median": 25, "p75": 40}],
        "thresholds": {"minImpressions": 100},
        "freshness": FRESHNESS,
        "articles": [declining, new, unmeasured],
    }


def strategy_data() -> dict[str, Any]:
    """What POST /performance/strategy/data answers (src/lib/seo-intel/performance/strategy.ts)."""
    return {
        "status": "ok",
        "asOf": "2026-12-04",
        "periods": {"current": ["2026-11-07", "2026-12-04"], "previous": ["2026-10-10", "2026-11-06"]},
        "freshness": FRESHNESS,
        "facts": [
            {
                "id": "F1",
                "kind": "rule:low_ctr",
                "subject": "/blog/cert-manager",
                "text": "CTR below the yardstick for its position",
                "path": "/blog/cert-manager",
                "articleId": "a1",
                "metrics": [
                    {**m(40, 80), "name": "clicks"},
                    {**m(0.02, 0.0381, unit="ratio"), "name": "ctr"},
                    {**m(0.05, None, basis="estimate", source="rule", unit="ratio"), "name": "expected_ctr"},
                ],
            },
            {
                "id": "F2",
                "kind": "query",
                "subject": "gateway api migration",
                "text": "a query with no article on the site",
                "query": "gateway api migration",
                "metrics": [{**m(1200, 400), "name": "impressions"}, {**m(2400, None, basis="estimate", source="dataforseo"), "name": "search_volume"}],
            },
            {"id": "F3", "kind": "cannibalization", "subject": "cert-manager issuer", "text": "Two articles get impressions for cert-manager issuer: /blog/cert-manager and /blog/issuers", "query": "cert-manager issuer", "metrics": []},
        ],
        "articles": [
            {"id": "a1", "path": "/blog/cert-manager", "title": "Debugging cert-manager", "clicks": 40, "impressions": 2000},
            {"id": "a2", "path": "/blog/issuers", "title": "cert-manager issuers", "clicks": 5, "impressions": 700},
        ],
        "counts": {"articles": 2, "queries": 2},
    }


@dataclass
class PerfWeb(FakeWebApp):
    audit: dict[str, Any] = field(default_factory=audit_data)
    strategy: dict[str, Any] = field(default_factory=strategy_data)
    asked: list[tuple[str, dict[str, Any]]] = field(default_factory=list)
    stored: list[tuple[str, dict[str, Any]]] = field(default_factory=list)

    async def performance_audit_data(self, body: dict[str, Any]) -> dict[str, Any]:
        self.asked.append(("audit", body))
        return self.audit

    async def performance_audit_store(self, body: dict[str, Any]) -> dict[str, Any]:
        self.stored.append(("audit", body))
        return {"reportId": "rep-1", "recommendations": {"created": len(body["recommendations"]), "refreshed": 0, "reviewed": 0, "dropped": 0}}

    async def performance_strategy_data(self, body: dict[str, Any]) -> dict[str, Any]:
        self.asked.append(("strategy", body))
        return self.strategy

    async def performance_strategy_store(self, body: dict[str, Any]) -> dict[str, Any]:
        self.stored.append(("strategy", body))
        return {"reportId": "rep-2", "recommendations": {"created": len(body["recommendations"]), "refreshed": 0, "reviewed": 0, "dropped": 0}}


def nothing_changed_on_the_site(web: PerfWeb) -> None:
    """No article context, draft, validation, publish, submission or link plan: only the four performance routes."""
    assert web.calls == [] and web.published == [] and web.submitted == [] and web.drafts == {} and web.links_planned == [] and web.approvals == {}


async def kickoff(c: Any, flow: str, inputs: dict[str, Any]) -> dict[str, Any]:
    r = await c.runner.kickoff(flow, inputs, triggered_by="manual")
    return await c.runner.wait(r["run_id"], 60)


def crew(answer: dict[str, Any]) -> str:
    return final(json.dumps(answer))


# --- registration -------------------------------------------------------------------------------------------------------


def test_registered_schedulable_and_not_for_mcp() -> None:
    for flow in FLOWS:
        assert flow in SPECS and flow in CRON_FLOWS and flow not in MCP_KICKOFF_ALLOWLIST
        check_kickoff(flow, "cron")
    assert FLOW_INFO["seo_strategist_flow"]["label"] == "SEO strategy"
    assert FLOW_INFO["content_performance_audit_flow"]["label"] == "Content performance audit"
    # One audit per window at a time; different windows may run side by side.
    target = SPECS["content_performance_audit_flow"].target
    assert target({"window_days": 7}) != target({"window_days": 90})


def test_the_audit_takes_7_30_60_or_90_days_and_the_deep_cap_defaults_to_the_setting() -> None:
    for days in (7, 30, 60, 90):
        assert PerformanceAuditInput(window_days=days).window_days == days  # type: ignore[arg-type]
    for bad in (0, 14, 28, 365):
        with pytest.raises(ValidationError):
            PerformanceAuditInput(window_days=bad)  # type: ignore[arg-type]
    assert PerformanceAuditInput(window_days=30).deep_max is None  # empty = the agent's performance_deep_max (G-AI-5)
    with pytest.raises(ValidationError):
        PerformanceAuditInput(window_days=30, deep_max=-1)


def test_task_variants_keep_the_agents_identity_and_change_the_tier() -> None:
    assert SEO_STRATEGY.ref == "editorial_intelligence.seo_strategist" and SEO_STRATEGY.tier.value == "cms-primary"
    assert CLASSIFY.ref == DEEP_AUDIT.ref == "performance_intelligence.performance_analyst"
    assert (CLASSIFY.tier.value, DEEP_AUDIT.tier.value) == ("cms-fast", "cms-primary")
    assert CLASSIFY.tools == () and DEEP_AUDIT.tools  # labelling reads only its input; the audit may read the article
    assert len({SEO_STRATEGY.prompt_version, CLASSIFY.prompt_version, DEEP_AUDIT.prompt_version}) == 3


# --- numbers: actual, estimate, missing ---------------------------------------------------------------------------------


def test_metric_fact_keeps_missing_empty_and_estimates_without_a_change() -> None:
    f = metric_fact("clicks", m(40, 80))
    assert (f.value, f.previous, f.change_pct, f.basis) == (40.0, 80.0, -50.0, "actual")
    gone = metric_fact("clicks", MISSING)
    assert gone.value is None and gone.previous is None and gone.change_pct is None and gone.basis == "missing"  # never 0
    est = metric_fact("search_volume", m(2400, 1200, basis="estimate", source="dataforseo"))
    assert est.change_pct is None and est.basis == "estimate"  # no "growth" of an estimate
    assert metric_fact("clicks", m(10, 0)).change_pct is None  # no percentage of a zero
    assert metric_fact("clicks", m(10, None)).change_pct is None  # not published in the previous window
    assert metric_fact("x", {"value": float("nan"), "basis": "bogus"}).value is None and metric_fact("x", {"basis": "bogus"}).basis == "actual"


def test_evidence_rows_carry_the_basis_and_the_comparison() -> None:
    rows = evidence_rows([metric_fact("clicks", m(40, 80)), metric_fact("expected_ctr", m(0.05, basis="estimate", source="rule", unit="ratio", note="yardstick")), metric_fact("sessions", MISSING | {"source": "ga4"})], fact_id="F1")
    assert [(r["metric"], r["basis"], r["source"]) for r in rows] == [("clicks", "actual", "gsc"), ("expected_ctr", "estimate", "rule"), ("sessions", "missing", "ga4")]
    assert rows[0]["detail"] == {"previous": 80.0, "change_pct": -50.0, "fact": "F1"} and rows[0]["value"] == 40.0
    assert rows[1]["valueText"] == "yardstick" and rows[2]["value"] is None


# --- classification check -----------------------------------------------------------------------------------------------


def article(metrics: dict[str, dict[str, Any]], queries: list[QueryLine] | None = None) -> ClassifyArticle:
    return ClassifyArticle(article_id="a", path="/blog/a", metrics=[metric_fact(k, v) for k, v in metrics.items()], queries=queries or [])


def test_declining_and_growing_need_a_measured_change() -> None:
    falling = article({"clicks": m(40, 80), "impressions": m(2000, 2100)})
    labels, _deep, removed = check_labels(falling, ArticleLabels(article_id="a", labels=["declining", "growing"]), [])
    assert labels == ["declining"] and [r["label"] for r in removed] == ["growing"]

    new = article({"clicks": m(10, None), "impressions": m(300, None)})  # no previous window: no trend either way
    labels, _deep, removed = check_labels(new, ArticleLabels(article_id="a", labels=["declining", "growing"]), [])
    assert labels == [] and {r["label"] for r in removed} == {"declining", "growing"}

    estimate = article({"clicks": m(40, 80, basis="estimate")})  # an estimate is not a measured drop
    assert check_labels(estimate, ArticleLabels(article_id="a", labels=["declining"]), [])[0] == []


def test_signal_labels_are_kept_when_the_model_leaves_them_out() -> None:
    a = article({"clicks": m(40, 80), "ctr": m(0.02, 0.03, unit="ratio")})
    labels, deep, _removed = check_labels(a, ArticleLabels(article_id="a", labels=["high_performing"]), ["decay", "outdated_references", "striking_distance"])
    assert labels == ["high_performing", "content_decay", "outdated_references"] and deep is True  # decay asks for a closer look


def test_labels_without_their_evidence_are_left_out() -> None:
    a = article({"clicks": MISSING, "impressions": MISSING})
    out = ArticleLabels(article_id="a", labels=["high_performing", "outdated_references", "intent_mismatch", "high_impressions_low_ctr", "not-a-label"])
    labels, deep, removed = check_labels(a, out, [])
    assert labels == [] and deep is False
    assert {r["label"] for r in removed} == {"high_performing", "outdated_references", "intent_mismatch", "high_impressions_low_ctr"}  # unknown labels never get in


def test_low_ctr_by_the_yardstick_and_intent_with_queries() -> None:
    a = article({"ctr": m(0.02, unit="ratio"), "expected_ctr": m(0.05, basis="estimate", source="rule", unit="ratio")}, [QueryLine(query="cert-manager errors", impressions=100)])
    labels, deep, _ = check_labels(a, ArticleLabels(article_id="a", labels=["high_impressions_low_ctr", "intent_mismatch"]), [])
    assert labels == ["high_impressions_low_ctr", "intent_mismatch"] and deep is True


def test_an_article_the_model_skipped_without_numbers_is_insufficient_data() -> None:
    assert check_labels(article({"clicks": MISSING}), None, []) == (["insufficient_data"], False, [])
    # Skipped but measured: no label invented for it.
    assert check_labels(article({"clicks": m(40, 80)}), None, []) == ([], False, [])
    # The model's own flag asks for the deep audit even without an attention label.
    assert check_labels(article({"clicks": m(40, 80)}), ArticleLabels(article_id="a", labels=[], deep_analysis=True), [])[1] is True


# --- deep audit check ---------------------------------------------------------------------------------------------------


def audit_input() -> ArticleAuditInput:
    a = audit_data()["articles"][0]
    return ArticleAuditInput(
        article_id="a1",
        path=a["path"],
        title=a["title"],
        window_days=30,
        periods=f"{'..'.join(CUR)} vs {'..'.join(PREV)}",
        metrics=[metric_fact(k, v) for k, v in a["metrics"].items()],
        queries=[QueryLine(query="cert-manager troubleshooting", clicks=20, impressions=900, ctr=0.0222, position=5.4, search_volume=1300)],
    )


def deep_answer() -> dict[str, Any]:
    return {
        "health": "declining",
        "findings": [
            {"metric": "clicks", "observation": "Clicks fell from 80 to 40 (-50.0%) between 2026-10-06 and 2026-12-04.", "evidence": "clicks 40 vs 80", "basis": "actual"},
            {"metric": "ctr", "observation": "CTR is 2% where the yardstick expects 5% (an estimate).", "evidence": "ctr 0.02, expected_ctr 0.05", "basis": "estimate"},
            {"metric": "traffic", "observation": "Traffic will reach 500 clicks next month.", "evidence": "forecast", "basis": "actual"},
            {"metric": "date", "observation": "It dropped on 2026-09-01.", "evidence": "", "basis": "actual"},
        ],
        "recommendations": [
            {"kind": "metadata", "problem": "CTR is 2% against an expected 5% at position 6.2.", "action": "Rewrite the title so it promises the troubleshooting steps the queries ask for.", "reason": "The top query is cert-manager troubleshooting with 900 impressions.", "priority": "high"},
            {"kind": "refresh", "problem": "Add 12 new sections to win back 900 clicks.", "action": "Rewrite every section.", "priority": "medium"},
            {"kind": "publish", "problem": "Republish it today to reset the date.", "action": "Republish the article now.", "priority": "high"},
        ],
        "refresh_needed": True,
        "summary": "Clicks halved to 40 while impressions held at 2000 over 30 days.",
    }


def test_audit_keeps_only_findings_and_changes_whose_numbers_are_in_the_input() -> None:
    out, removed = check_audit(audit_input(), ArticleAuditOutput.model_validate(deep_answer()))
    assert [f.metric for f in out.findings] == ["clicks", "ctr"]
    assert [r.kind for r in out.recommendations] == ["metadata"]  # "publish" is not a kind the analyst may recommend
    assert out.summary.startswith("Clicks halved to 40")
    reasons = {(r["item"], r.get("metric") or r.get("kind") or ""): r["reason"] for r in removed}
    assert "500" in reasons[("finding", "traffic")] and "2026-09-01" in reasons[("finding", "date")]
    assert "12" in reasons[("recommendation", "refresh")] and reasons[("recommendation", "")] == "no kind or no action"


def test_period_dates_are_matched_whole_not_as_numbers() -> None:
    """The window ends 2026-12-04: its dates may be written, but "12" or "4" are not facts because a date contains them."""
    ok = {**deep_answer()["findings"][0], "observation": "Clicks fell between 2026-10-06 and 2026-12-04."}
    leak = {**ok, "observation": "Clicks fell for 12 days.", "evidence": ""}
    out, removed = check_audit(audit_input(), ArticleAuditOutput.model_validate({**deep_answer(), "findings": [ok, leak]}))
    assert [f.observation for f in out.findings] == [ok["observation"]] and "12" in removed[0]["reason"]


def test_audit_blanks_a_summary_with_an_invented_number() -> None:
    out, _ = check_audit(audit_input(), ArticleAuditOutput.model_validate({**deep_answer(), "summary": "Expect 3x more clicks after the rewrite."}))
    assert out.summary == ""


# --- strategy check -----------------------------------------------------------------------------------------------------


def strategy_input() -> SiteStrategyInput:
    d = strategy_data()
    facts = [Fact(id=f["id"], kind=f["kind"], subject=f["subject"], text=f["text"], path=f.get("path"), query=f.get("query"), article_id=f.get("articleId"), metrics=[metric_fact(x["name"], x) for x in f["metrics"]]) for f in d["facts"]]
    return SiteStrategyInput(as_of=d["asOf"], periods="2026-11-07..2026-12-04 vs 2026-10-10..2026-11-06", facts=facts, site_paths=[a["path"] for a in d["articles"]])


GOOD_METADATA = {"kind": "metadata", "target_path": "/blog/cert-manager/", "query": "cert-manager troubleshooting", "problem": "CTR is 2% against the 5% yardstick (an estimate) while clicks fell from 80 to 40.", "action": "Rewrite the title and description around troubleshooting.", "rationale": "Measured clicks halved; the yardstick is an estimate.", "priority": "high", "evidence_ids": ["F1", "F99"]}
GOOD_TOPIC = {"kind": "new_topic", "title": "Migrating from Ingress to Gateway API", "query": "gateway api migration", "problem": "The query got 1,200 impressions, up from 400, and no article answers it.", "action": "Write a migration guide for the query.", "rationale": "DataForSEO estimates 2,400 monthly searches (an estimate).", "priority": "high", "evidence_ids": ["F2"], "search_intent": "informational"}
GOOD_CANNIBAL = {"kind": "cannibalization", "target_path": "/blog/issuers", "query": "cert-manager issuer", "problem": "Two articles compete for cert-manager issuer.", "action": "Make /blog/issuers the article for issuers and link to it from /blog/cert-manager.", "priority": "medium", "evidence_ids": ["F3"]}


def strategy_answer() -> dict[str, Any]:
    return {
        "summary": "Clicks fell on the cert-manager guide; one query has no article.",
        "recommendations": [
            GOOD_METADATA,
            GOOD_TOPIC,
            GOOD_CANNIBAL,
            {**GOOD_METADATA, "kind": "internal_linking", "target_path": "/blog/does-not-exist"},
            {**GOOD_METADATA, "kind": "content_expansion", "problem": "Expanding it would add 300 clicks a month."},
            {**GOOD_METADATA, "kind": "refresh", "evidence_ids": ["F9"]},
            {**GOOD_METADATA, "target_path": "/blog/cert-manager"},  # the same change again
            {**GOOD_TOPIC, "title": "", "query": "", "problem": "A topic with no title.", "evidence_ids": ["F2"]},
            {**GOOD_METADATA, "kind": "rewrite_now"},
        ],
        "data_gaps": ["GA4: the last sync failed", "DataForSEO keywords are not configured"],
    }


def test_strategy_keeps_items_with_evidence_a_real_target_and_its_facts_numbers() -> None:
    kept, removed = check_strategy(strategy_input(), SiteStrategyOutput.model_validate(strategy_answer()))
    assert [(k.kind, k.target_path or k.title) for k in kept] == [("metadata", "/blog/cert-manager/"), ("new_topic", "Migrating from Ingress to Gateway API"), ("cannibalization", "/blog/issuers")]
    assert kept[0].evidence_ids == ["F1"]  # the invented fact id is dropped
    why = [r["reason"] for r in removed]
    assert why[0] == "target /blog/does-not-exist is not a published article"
    assert why[1].startswith("numbers not in the facts it cites") and "300" in why[1]
    assert why[2] == "cites no fact it was given"
    assert why[3] == "duplicate"
    assert why[4] == "a new topic without a title or query"
    assert why[5] == "unknown kind" and len(removed) == 6


def test_strategy_numbers_must_come_from_the_facts_the_item_cites() -> None:
    # 2,400 is in F2, not in F1: citing only F1 is not enough to write it.
    borrowed = {**GOOD_METADATA, "problem": "CTR is 2% while 2,400 people search for it.", "evidence_ids": ["F1"]}
    kept, removed = check_strategy(strategy_input(), SiteStrategyOutput.model_validate({"recommendations": [borrowed]}))
    assert kept == [] and "2,400" in removed[0]["reason"]


# --- run_agent with a task variant --------------------------------------------------------------------------------------


async def test_run_agent_takes_a_variant_and_resolves_its_tier() -> None:
    llm = fake()
    llm.queue("crew", crew({"articles": [{"article_id": "a", "labels": ["declining"], "deep_analysis": True, "reason": "clicks halved"}]}))
    d, _ = deps(llm, **TIERS)
    r = await run_agent(CLASSIFY, ClassifyInput(window_days=30, articles=[article({"clicks": m(40, 80)})]), d)
    assert r.ok and r.output is not None and r.output.articles[0].labels == ["declining"]
    assert (r.metadata.agent_ref, r.metadata.model_alias) == ("performance_intelligence.performance_analyst", "cms-fast")
    assert {c.model for c in llm.calls} == {"cms-fast"}
    with pytest.raises(UnknownAgent):
        await run_agent(replace(CLASSIFY, key="invented_agent"), ClassifyInput(window_days=30), d)


async def test_each_task_gets_the_skills_its_agent_is_assigned() -> None:
    """skill_assignments.yaml (D-177) binds the skills; the flows' task tags keep all of them."""
    for spec, inp, tags, answer, skills in [
        (SEO_STRATEGY, SiteStrategyInput(), ("task:seo",), {"summary": "", "recommendations": []}, ["internal-linking@1.0.0", "seo-content-optimization@1.1.0", "seo-performance-analysis@1.0.0"]),
        (CLASSIFY, ClassifyInput(window_days=7), ("task:performance-analysis",), {"articles": []}, ["content-performance-analysis@1.0.0", "seo-performance-analysis@1.0.0"]),
        (DEEP_AUDIT, audit_input(), ("task:performance-analysis",), {"health": "stable"}, ["content-performance-analysis@1.0.0", "seo-performance-analysis@1.0.0"]),
    ]:
        llm = fake()
        llm.queue("crew", crew(answer))
        r = await run_agent(spec, inp, deps(llm)[0], tags=tags)
        assert r.ok and r.metadata.skills == skills, spec.prompt_version


# --- content_performance_audit_flow end to end --------------------------------------------------------------------------


def classify_answer() -> dict[str, Any]:
    return {
        "articles": [
            {"article_id": "a1", "labels": ["declining", "high_impressions_low_ctr"], "deep_analysis": True, "reason": "Clicks halved."},
            {"article_id": "a2", "labels": ["declining", "growing"], "deep_analysis": False, "reason": "New."},
            # a3 left out by the model
        ]
    }


async def test_audit_flow_labels_analyses_and_stores_recommendations_only(llm: FakeLlm) -> None:
    web = PerfWeb()
    llm.queue("crew", crew(classify_answer()), crew(deep_answer()))
    r = await kickoff(memory_container(settings(**TIERS), llm=llm, web=web), "content_performance_audit_flow", {"window_days": 30})
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "done"
    assert web.asked == [("audit", {"runId": r["run_id"], "windowDays": 30})]
    # Classification on the fast tier, the in-depth audit on the primary tier.
    assert [c.model for c in llm.calls] == ["cms-fast", "cms-primary"]

    kind, body = web.stored[0]
    assert kind == "audit" and body["status"] == "complete" and body["windowDays"] == 30 and body["asOf"] == "2026-12-04"
    assert body["freshness"] == FRESHNESS and body["periods"] == {"current": CUR, "previous": PREV}
    rows = {a["articleId"]: a for a in body["articles"]}
    assert rows["a1"]["labels"] == ["declining", "high_impressions_low_ctr"] and rows["a1"]["deep"] is True and rows["a1"]["health"] == "declining"
    assert [f["metric"] for f in rows["a1"]["findings"]] == ["clicks", "ctr"] and rows["a1"]["refreshNeeded"] is True
    assert rows["a2"]["labels"] == [] and rows["a2"]["deep"] is False  # no previous window: neither declining nor growing
    assert rows["a3"]["labels"] == ["insufficient_data"] and rows["a3"]["metrics"]["clicks"]["value"] is None  # missing stays empty
    assert body["summary"]["labels"] == {"declining": 1, "high_impressions_low_ctr": 1, "insufficient_data": 1} and body["summary"]["analysed"] == 1
    assert body["check"]["removed_count"] == 6  # 2 labels, 2 findings, 2 recommendations
    assert body["usage"]["executions"] == 2 and body["usage"]["models"] == {"cms-fast": 1, "cms-primary": 1}

    (rec,) = body["recommendations"]
    assert (rec["kind"], rec["articleId"], rec["query"], rec["priority"]) == ("metadata", "a1", "cert-manager troubleshooting", "high")
    basis = {e["metric"]: (e["basis"], e["value"]) for e in rec["evidence"]}
    assert basis["clicks"] == ("actual", 40.0) and basis["expected_ctr"] == ("estimate", 0.05) and basis["sessions"] == ("actual", 55.0)
    assert set(rec) == {"kind", "articleId", "query", "problem", "action", "rationale", "expectedImpact", "priority", "evidence"}  # no field that edits a post
    assert r["outputs"]["result"]["report_id"] == "rep-1" and r["outputs"]["result"]["created"] == 1
    nothing_changed_on_the_site(web)


async def test_audit_deep_max_zero_keeps_the_labels_and_skips_the_primary_model(llm: FakeLlm) -> None:
    web = PerfWeb()
    llm.queue("crew", crew(classify_answer()))
    r = await kickoff(memory_container(settings(**TIERS), llm=llm, web=web), "content_performance_audit_flow", {"window_days": 7, "deep_max": 0})
    assert r["status"] == "succeeded" and [c.model for c in llm.calls] == ["cms-fast"]
    body = web.stored[0][1]
    assert body["status"] == "complete" and body["recommendations"] == [] and body["summary"]["deep_max"] == 0
    assert next(a for a in body["articles"] if a["articleId"] == "a1")["labels"] == ["declining", "high_impressions_low_ctr"]


async def test_audit_deep_max_picks_the_flagged_articles_with_most_impressions(llm: FakeLlm) -> None:
    data = audit_data()
    data["articles"][1]["signals"] = [{"key": "decay", "detail": "clicks fell"}]  # a2 flagged too, with fewer impressions
    web = PerfWeb(audit=data)
    llm.queue("crew", crew(classify_answer()), crew(deep_answer()))
    await kickoff(memory_container(settings(**TIERS), llm=llm, web=web), "content_performance_audit_flow", {"window_days": 30, "deep_max": 1})
    body = web.stored[0][1]
    assert [a["articleId"] for a in body["articles"] if a["deep"]] == ["a1"] and body["analysis"]["attention"] == ["/blog/cert-manager"]


async def test_audit_without_deep_max_uses_the_settings_cap_not_every_flagged_article(llm: FakeLlm) -> None:
    # G-AI-5 (Phase 01 row 29): a run that names no deep_max used to analyse every flagged article on cms-primary.
    data = audit_data()
    data["articles"][1]["signals"] = [{"key": "decay", "detail": "clicks fell"}]  # a1 and a2 flagged
    web = PerfWeb(audit=data)
    llm.queue("crew", crew(classify_answer()), crew(deep_answer()))
    await kickoff(memory_container(settings(**TIERS, performance_deep_max=1), llm=llm, web=web), "content_performance_audit_flow", {"window_days": 30})
    body = web.stored[0][1]
    assert [c.model for c in llm.calls] == ["cms-fast", "cms-primary"]  # one in-depth call, not two
    assert [a["articleId"] for a in body["articles"] if a["deep"]] == ["a1"] and body["summary"]["deep_max"] == 1


async def test_audit_budget_refusal_stores_a_partial_report_with_the_measurements(llm: FakeLlm) -> None:
    web = PerfWeb()
    llm.queue("crew", *[BudgetExceeded("litellm_team", "LiteLLM refused the call: the team budget is used up.")] * 5)
    r = await kickoff(memory_container(settings(**TIERS), llm=llm, web=web), "content_performance_audit_flow", {"window_days": 60})
    assert r["outputs"]["outcome"] == "partial"
    body = web.stored[0][1]
    assert body["status"] == "partial" and "budget" in (body["summary"]["stopped"] or "")
    rows = {a["articleId"]: a for a in body["articles"]}
    # The deterministic signal still labels a1; nothing was analysed in depth and nothing is recommended.
    assert rows["a1"]["labels"] == ["high_impressions_low_ctr"] and rows["a1"]["deep"] is False and rows["a1"]["metrics"]["clicks"]["value"] == 40
    assert body["recommendations"] == [] and all(c.model == "cms-fast" for c in llm.calls)  # no in-depth call after the refusal
    nothing_changed_on_the_site(web)


async def test_audit_without_synced_data_records_freshness_and_calls_no_model(llm: FakeLlm) -> None:
    gone = [{"source": "gsc", "label": "Search Console", "state": "no_data", "latestDate": None, "ageDays": None, "note": "no rows synced yet"}]
    web = PerfWeb(audit={"status": "no_data", "windowDays": 30, "asOf": None, "periods": None, "coverage": None, "site": {}, "distribution": [], "articles": [], "thresholds": {}, "freshness": gone})
    r = await kickoff(memory_container(settings(**TIERS), llm=llm, web=web), "content_performance_audit_flow", {"window_days": 30})
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "no_data" and llm.calls == []
    body = web.stored[0][1]
    assert body["status"] == "no_data" and body["freshness"] == gone and body["articles"] == [] and body["recommendations"] == []


# --- seo_strategist_flow end to end -------------------------------------------------------------------------------------


async def test_strategy_flow_stores_checked_recommendations_with_their_evidence(llm: FakeLlm) -> None:
    web = PerfWeb()
    llm.queue("crew", crew(strategy_answer()))
    r = await kickoff(memory_container(settings(**TIERS), llm=llm, web=web), "seo_strategist_flow", {"actor": "admin@example.com"})
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "done"
    assert [c.model for c in llm.calls] == ["cms-primary"]

    kind, body = web.stored[0]
    assert kind == "strategy" and body["status"] == "complete" and body["asOf"] == "2026-12-04" and body["freshness"] == FRESHNESS
    assert body["check"]["kept"] == 3 and len(body["check"]["removed"]) == 6
    assert body["analysis"]["data_gaps"] == ["GA4: the last sync failed", "DataForSEO keywords are not configured"]
    meta, topic, cannibal = body["recommendations"]
    assert (meta["kind"], meta["articleId"], meta["query"]) == ("metadata", "a1", "cert-manager troubleshooting")  # trailing slash matched
    assert {(e["metric"], e["basis"], e["detail"]["fact"]) for e in meta["evidence"]} == {("clicks", "actual", "F1"), ("ctr", "actual", "F1"), ("expected_ctr", "estimate", "F1")}
    assert (topic["kind"], topic["articleId"], topic["title"]) == ("new_topic", None, "Migrating from Ingress to Gateway API")
    assert {(e["metric"], e["basis"], e["source"]) for e in topic["evidence"]} == {("impressions", "actual", "gsc"), ("search_volume", "estimate", "dataforseo")}
    assert "Search intent: informational." in topic["rationale"]
    assert cannibal["articleId"] == "a2" and cannibal["evidence"][0]["valueText"].startswith("Two articles get impressions")
    assert r["outputs"]["result"]["report_id"] == "rep-2" and r["outputs"]["result"]["created"] == 3
    nothing_changed_on_the_site(web)


async def test_strategy_budget_refusal_stores_a_partial_report(llm: FakeLlm) -> None:
    web = PerfWeb()
    llm.queue("crew", *[BudgetExceeded("litellm_team", "LiteLLM refused the call: the team budget is used up.")] * 5)
    r = await kickoff(memory_container(settings(**TIERS), llm=llm, web=web), "seo_strategist_flow", {})
    assert r["outputs"]["outcome"] == "partial"
    body = web.stored[0][1]
    assert body["status"] == "partial" and body["recommendations"] == [] and "budget" in body["summary"]["problem"]
    nothing_changed_on_the_site(web)


async def test_strategy_without_search_console_data_calls_no_model(llm: FakeLlm) -> None:
    web = PerfWeb(strategy={"status": "no_data", "asOf": None, "periods": None, "facts": [], "articles": [], "counts": {}, "freshness": FRESHNESS[:1]})
    r = await kickoff(memory_container(settings(**TIERS), llm=llm, web=web), "seo_strategist_flow", {})
    assert r["outputs"]["outcome"] == "no_data" and llm.calls == []
    body = web.stored[0][1]
    assert body["status"] == "no_data" and body["recommendations"] == [] and body["freshness"] == FRESHNESS[:1]


async def test_a_per_agent_alias_overrides_both_analyst_tiers(llm: FakeLlm) -> None:
    """SEO_CREW_MODELS names one alias for the agent: it wins over the tier for every task (documented precedence)."""
    web = PerfWeb()
    llm.queue("crew", crew(classify_answer()), crew(deep_answer()))
    s = settings(**TIERS, crew_models={"performance_intelligence.performance_analyst": "moks-cms-analyst"})
    await kickoff(memory_container(s, llm=llm, web=web), "content_performance_audit_flow", {"window_days": 30})
    assert [c.model for c in llm.calls] == ["moks-cms-analyst", "moks-cms-analyst"]


def test_metric_fact_names_are_bounded() -> None:
    assert len(MetricFact(name="x" * 160).name) == 160 and len(metric_fact("y" * 400, m(1)).name) == 160
