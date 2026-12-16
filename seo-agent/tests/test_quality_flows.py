"""Article quality validation (D-180): visual_auditor_flow and editorial_quality_flow report to the web app; an image or
an article the agent could not judge is reported as such (unverified on the web side), never as a pass."""

from __future__ import annotations

import base64
from dataclasses import dataclass, field
from typing import Any

import pytest

from app.agents import AgentBudgetExceeded, AgentError, AgentResult, ExecutionMetadata
from app.agents import schemas as s
from app.flows import CRON_FLOWS, FLOW_INFO, MCP_KICKOFF_ALLOWLIST, SPECS, check_kickoff
from app.flows import quality as q
from app.llm import BudgetExceeded
from app.main import memory_container
from app.runs import RunError
from app.webapp import IDEMPOTENCY_KEY, WebAppError
from tests.conftest import FakeWebApp, settings

RUN = "11111111-1111-4111-8111-111111111111"
POST = "22222222-2222-4222-8222-222222222222"
CAL = "33333333-3333-4333-8333-333333333333"
JPEG = b"\xff\xd8\xff\xe0fake-jpeg"
INPUTS = {"quality_run_id": RUN, "post_id": POST, "calendar_id": CAL}

IMAGES = [
    {"key": "featured", "src": "/media/a.png", "role": "featured", "purpose": "featured", "alt": "A gateway", "caption": "", "section": None, "sectionText": "", "available": True, "infographic": False},
    {"key": "body:1", "src": "/media/b.png", "role": "infographic", "purpose": "infographic", "alt": "Request flow", "caption": "", "section": "How requests flow", "sectionText": "Client → Gateway → Service.", "available": True, "infographic": True},
    {"key": "body:2", "src": "/images/missing.png", "role": "inline", "purpose": "inline", "alt": "", "caption": "", "section": "Setup", "sectionText": "", "available": False, "infographic": False},
]


@dataclass
class QualityWeb(FakeWebApp):
    status: str = "running"
    pending: list[str] = field(default_factory=lambda: ["visual", "editorial"])
    images: list[dict[str, Any]] = field(default_factory=lambda: [dict(i) for i in IMAGES])
    unreadable_keys: set[str] = field(default_factory=set)
    visual: list[dict[str, Any]] = field(default_factory=list)
    editorial: list[dict[str, Any]] = field(default_factory=list)
    fetched: list[str] = field(default_factory=list)
    keys: list[str | None] = field(default_factory=list)
    refuse: bool = False

    async def quality_images(self, quality_run_id: str) -> dict[str, Any]:
        return {"runId": quality_run_id, "status": self.status, "pending": self.pending, "article": {"title": "Gateway API", "summary": "Migrating from Ingress.", "path": "/blog/gateway"}, "requirements": ["relevance: fits", "alt_text: true"], "diagramRequirements": ["diagram: matches the article"], "images": self.images}

    async def quality_image_data(self, quality_run_id: str, key: str) -> dict[str, Any]:
        self.fetched.append(key)
        if key in self.unreadable_keys:
            raise WebAppError(404, "The file could not be read from storage.", "not_found")
        return {"key": key, "contentType": "image/jpeg", "data": base64.b64encode(JPEG).decode(), "width": 1280, "height": 720}

    async def quality_visual_result(self, quality_run_id: str, body: dict[str, Any]) -> dict[str, Any]:
        self.keys.append(IDEMPOTENCY_KEY.get())
        if self.refuse:
            raise WebAppError(409, "This check run is cancelled: a newer one replaced it.", "conflict")
        self.visual.append(body)
        return {"runId": quality_run_id, "images": len(self.images), "status": "running", "readiness": None}

    async def quality_article(self, quality_run_id: str) -> dict[str, Any]:
        return {"runId": quality_run_id, "status": self.status, "pending": self.pending, "title": "Gateway API", "body": "Gateway API is GA since v1.0.\n\n## Setup\n\nInstall it.", "facts": [{"claim": "Gateway API v1.0 is GA", "source_url": "https://gateway-api.sigs.k8s.io/", "source_title": "Gateway API"}], "styleGuide": "Plain words.", "checklist": ["Report each problem."], "technical": True}

    async def quality_editorial_result(self, quality_run_id: str, body: dict[str, Any]) -> dict[str, Any]:
        self.keys.append(IDEMPOTENCY_KEY.get())
        if self.refuse:
            raise WebAppError(409, "This check run already has its editorial result.", "conflict")
        self.editorial.append(body)
        return {"runId": quality_run_id, "checks": 7, "status": "complete", "readiness": "blocked"}


def meta(**over: Any) -> ExecutionMetadata:
    return ExecutionMetadata(**{"execution_id": "e1", "crew": "visual_quality", "agent": "visual_auditor", "agent_ref": "visual_quality.visual_auditor", "model_alias": "cms-vision", "models": ["gemini-vision"], "cost_usd": 0.002, "total_tokens": 900, **over})


def ok(output: Any) -> AgentResult[Any]:
    return AgentResult(output, "completed", meta())


def failed(code: str, message: str) -> AgentResult[Any]:
    return AgentResult(None, "failed", meta(status="failed"), AgentError(code=code, message=message))


class FakeRunAgent:
    """Stands in for app.agents.run_agent: answers per image name (visual) or once (reviewer), records what it got."""

    def __init__(self, answers: dict[str, Any] | None = None, review: Any = None):
        self.answers = answers or {}
        self.review = review
        self.calls: list[tuple[str, Any, tuple[str, ...]]] = []

    async def __call__(self, agent: str, payload: Any, deps: Any, *, tags: Any = (), **_: Any) -> AgentResult[Any]:
        self.calls.append((agent, payload, tuple(tags)))
        a = self.review if agent == "quality_reviewer" else self.answers.get(payload.assets[0].name)
        if isinstance(a, BaseException):
            raise a
        return a


async def run(web: QualityWeb, name: str, fake: FakeRunAgent, monkeypatch: Any, llm: Any, **settings_over: Any) -> dict[str, Any]:
    monkeypatch.setattr(q, "run_agent", fake)
    c = memory_container(settings(**settings_over), llm=llm, web=web)
    r = await c.runner.kickoff(name, dict(INPUTS), triggered_by="manual")
    return await c.runner.wait(r["run_id"], 30)


def audit(name: str, verdict: str = "pass", **over: Any) -> s.VisualAuditOutput:
    return s.VisualAuditOutput(audits=[s.AssetAudit(**{"name": name, "verdict": verdict, "score": 0.9, "alt_text_ok": True, **over})], summary="")


# --- registration -----------------------------------------------------------------------------------------------------


def test_registered_as_internal_flows_locked_per_check_run() -> None:
    for name in ("visual_auditor_flow", "editorial_quality_flow"):
        assert name in SPECS and name not in CRON_FLOWS and name not in MCP_KICKOFF_ALLOWLIST
        assert FLOW_INFO[name]["start"] == "internal"
        check_kickoff(name, "manual")
        with pytest.raises(RunError):
            check_kickoff(name, "cron")
        spec = SPECS[name].input_model
        assert spec.model_validate(INPUTS).quality_run_id == RUN
        with pytest.raises(ValueError):
            spec.model_validate({"quality_run_id": "x", "post_id": POST})
    assert SPECS["visual_auditor_flow"].target(INPUTS) != SPECS["visual_auditor_flow"].target({**INPUTS, "quality_run_id": CAL})
    assert SPECS["visual_auditor_flow"].target(INPUTS) != SPECS["editorial_quality_flow"].target(INPUTS)


# --- visual_auditor_flow ----------------------------------------------------------------------------------------------


def test_a_diagram_drawn_from_a_drawio_file_is_audited_against_the_file_in_words() -> None:
    """D-209: the web app marks a diagram it drew from a draw.io file (drawio, diagramText); the auditor gets a "diagram"
    requirement with every part and arrow, so a missing one counts against diagram accuracy."""
    text = "Certificate renewal\n\nParts:\n- cert-manager\n- Secret\n\nArrows:\n- cert-manager → Secret"
    [req] = q.drawio_requirements({"drawio": True, "diagramText": text})
    assert req.startswith("diagram: this diagram was drawn by the site from a draw.io file") and req.endswith(text)
    assert q.drawio_requirements({"infographic": True}) == [] and q.drawio_requirements({"drawio": False, "diagramText": text}) == []


async def test_each_image_file_is_audited_with_its_section_and_the_diagram_requirements(monkeypatch: Any, llm: Any) -> None:
    web = QualityWeb()
    fake = FakeRunAgent({"featured": ok(audit("featured")), "body:1": ok(audit("body:1", "fail", issues=["The arrow points from Service to Gateway."], missing_requirements=["diagram: matches the article"]))})
    r = await run(web, "visual_auditor_flow", fake, monkeypatch, llm)
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "audited"
    # The broken reference is never fetched nor shown to the model: the web app fails it.
    assert web.fetched == ["featured", "body:1"] and [c[1].assets[0].name for c in fake.calls] == ["featured", "body:1"]
    agent, payload, tags = fake.calls[1]
    assert agent == "visual_auditor" and tags == ("task:visual-audit",)
    assert payload.assets[0].data == JPEG and payload.assets[0].purpose == "infographic" and payload.assets[0].alt_text == "Request flow"
    assert "diagram: matches the article" in payload.requirements and "Client → Gateway → Service." in payload.article_summary
    assert "diagram: matches the article" not in fake.calls[0][1].requirements
    body = web.visual[0]
    assert body["flowRunId"] == r["run_id"] and body["error"] is None and body["model"] == "gemini-vision"
    assert [(a["key"], a["verdict"]) for a in body["audits"]] == [("featured", "pass"), ("body:1", "fail")]
    assert body["audits"][1]["missing"] == ["diagram: matches the article"] and body["unreadable"] == []
    assert r["outputs"]["result"]["fail"] == 1
    # The report is a step done once per run (D-184): a retried attempt gets the first answer back, not a 409.
    assert web.keys == [f"{r['run_id']}:visual_auditor_flow:visual:{RUN}"]


async def test_a_vision_failure_is_reported_as_the_error_never_as_a_pass(monkeypatch: Any, llm: Any) -> None:
    web = QualityWeb()
    down = failed("not_configured", "LiteLLM is not configured")
    r = await run(web, "visual_auditor_flow", FakeRunAgent({"featured": down, "body:1": down}), monkeypatch, llm)
    assert r["status"] == "failed" and r["outputs"]["outcome"] == "unverified"  # G-EV-1: not a success in run history
    body = web.visual[0]
    assert body["audits"] == [] and body["error"] == "not_configured: LiteLLM is not configured"
    assert {u["key"] for u in body["unreadable"]} == {"featured", "body:1"}


async def test_one_image_not_judged_is_unreadable_the_others_still_count(monkeypatch: Any, llm: Any) -> None:
    web = QualityWeb(unreadable_keys={"featured"})
    r = await run(web, "visual_auditor_flow", FakeRunAgent({"body:1": ok(s.VisualAuditOutput(audits=[], summary=""))}), monkeypatch, llm)
    body = web.visual[0]
    assert r["outputs"]["outcome"] == "unverified" and body["audits"] == []
    reasons = {u["key"]: u["reason"] for u in body["unreadable"]}
    assert "could not be read" in reasons["featured"] and "returned no audit" in reasons["body:1"]


async def test_the_budget_stops_the_audit_and_the_rest_is_not_judged(monkeypatch: Any, llm: Any) -> None:
    web = QualityWeb()
    stop = AgentBudgetExceeded(BudgetExceeded("monthly", "spent"), meta(cost_usd=0.01, total_tokens=10))
    r = await run(web, "visual_auditor_flow", FakeRunAgent({"featured": stop, "body:1": ok(audit("body:1"))}), monkeypatch, llm)
    assert r["status"] == "failed" and r["error_type"] == "outcome"  # reported, not paused: the check run must not wait on a budget
    body = web.visual[0]
    assert body["audits"] == [] and body["error"].startswith("budget:") and {u["key"] for u in body["unreadable"]} == {"featured", "body:1"}


async def test_the_run_token_cap_stops_further_vision_calls(monkeypatch: Any, llm: Any) -> None:
    """Phase 07, G-AI-4 (D-352): each image is one vision call outside any crew, so the run's token cap stops them. The
    first audit (900 tokens) reaches a 500-token cap; the second image is not judged, never passed."""
    web = QualityWeb()
    fake = FakeRunAgent({"featured": ok(audit("featured")), "body:1": ok(audit("body:1"))})
    r = await run(web, "visual_auditor_flow", fake, monkeypatch, llm, crew_max_tokens_per_run=500)
    assert [c[1].assets[0].name for c in fake.calls] == ["featured"]
    body = web.visual[0]
    assert [a["key"] for a in body["audits"]] == ["featured"]
    assert [(u["key"], "token cap" in u["reason"]) for u in body["unreadable"]] == [("body:1", True)]
    assert r["outputs"]["outcome"] == "partly_audited"


async def test_a_replaced_check_run_is_not_audited_and_a_late_result_is_superseded(monkeypatch: Any, llm: Any) -> None:
    web = QualityWeb(status="cancelled", pending=[])
    fake = FakeRunAgent()
    r = await run(web, "visual_auditor_flow", fake, monkeypatch, llm)
    assert r["outputs"]["outcome"] == "not_needed" and fake.calls == [] and web.visual == []
    web = QualityWeb(refuse=True)
    r = await run(web, "visual_auditor_flow", FakeRunAgent({"featured": ok(audit("featured")), "body:1": ok(audit("body:1"))}), monkeypatch, llm)
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "superseded"


# --- editorial_quality_flow -------------------------------------------------------------------------------------------


async def test_the_review_is_reported_with_its_unsupported_claims(monkeypatch: Any, llm: Any) -> None:
    web = QualityWeb()
    out = s.QualityReviewOutput(verdict="revise", score=0.6, issues=[s.ReviewIssue(severity="major", category="unsupported_claim", location="Intro", problem="“GA since v1.0” has no source in the text.")], unsupported_claims=["Gateway API is GA since v1.0."], summary="Source the GA claim.")
    fake = FakeRunAgent(review=AgentResult(out, "completed", meta(agent="quality_reviewer", models=["claude"])))
    r = await run(web, "editorial_quality_flow", fake, monkeypatch, llm)
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "reviewed"
    agent, payload, tags = fake.calls[0]
    assert agent == "quality_reviewer" and tags == ("task:quality-review",)
    assert payload.facts[0].source_url == "https://gateway-api.sigs.k8s.io/" and payload.checklist == ["Report each problem."]
    body = web.editorial[0]
    assert body["flowRunId"] == r["run_id"] and body["verdict"] == "revise" and body["unsupportedClaims"] == ["Gateway API is GA since v1.0."]
    assert body["issues"][0]["category"] == "unsupported_claim" and "error" not in body
    assert web.keys == [f"{r['run_id']}:editorial_quality_flow:editorial:{RUN}"]


async def test_no_review_is_reported_as_the_error(monkeypatch: Any, llm: Any) -> None:
    web = QualityWeb()
    r = await run(web, "editorial_quality_flow", FakeRunAgent(review=failed("timeout", "the model took too long")), monkeypatch, llm)
    assert r["outputs"]["outcome"] == "unverified"
    assert web.editorial[0]["error"] == "timeout: the model took too long" and "verdict" not in web.editorial[0]
