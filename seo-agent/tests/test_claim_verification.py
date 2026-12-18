"""KAN-238: the claim-verification pilot (moks-rag's verifier in the CrewAI verification step).

Covers the enabled, disabled, timeout, unavailable and stale-result paths of claim_verification_flow, the hook in
draft_topic_flow's verify step, the moks-rag client call (sent once: the verifier spends LiteLLM tokens) and the flow's
registration (started by an editor, never on a schedule)."""

from __future__ import annotations

import json
import logging
from typing import Any

import httpx
import pytest

from app.flows import CRON_FLOWS, FLOW_INFO, SPECS
from app.flows.base import Deps
from app.flows.claim_verification import ClaimVerificationFlow, claim_revision, failure_status, verify_claims
from app.flows.draft_topic import DraftTopicFlow
from app.index import MemoryRetriever
from app.llm import FakeLlm, MemorySpendStore, UsageLedger
from app.moks_rag import RagClient, RagError
from app.runs import MemoryRunStore
from app.schemas import NewArticleDraft
from tests.conftest import FakeWebApp, hits, settings

DRAFT_ID = "00000000-0000-0000-0000-0000000002a8"
TOKEN = "rag-test-token-0123456789"
BODY = "## cert-manager\n\ncert-manager renews a certificate 30 days before it expires by default.\n"


class FakeVerifier:
    """moks-rag's POST /internal/v1/claims/verify (contract v1): a scripted answer, every request kept."""

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.status = 200
        self.detail = ""
        self.timeout = False
        self.partial = False
        self.revision: str | None = None  # the revision to echo; None echoes the request's
        self.coverage: Any = None  # KAN-251: moks-rag's coverage object; None sends none (an older moks-rag)

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.timeout:
            raise httpx.ReadTimeout("read timed out", request=request)
        if self.status != 200:
            return httpx.Response(self.status, json={"detail": self.detail})
        body = json.loads(request.content)
        claims = [
            {"claim_id": "c1", "text": "cert-manager renews a certificate 30 days before it expires", "span": [17, 77], "verdict": "supported", "reason": None, "rationale": "The renewal page says so.", "citations": [{"citation_id": "e1", "doc_id": "post-1", "chunk_id": "post-1:0", "collection": "cms_content", "title": "Renew", "source_url": "https://jithendar.com/blog/renew", "excerpt": "renews 30 days before", "stance": "supports"}], "retrieval_attempts": 1},
            {"claim_id": "c2", "text": "by default", "span": [78, 88], "verdict": "insufficient_evidence", "reason": "no_evidence", "rationale": "", "citations": [], "retrieval_attempts": 2},
        ]
        return httpx.Response(
            200,
            json={
                "contract_version": "1",
                "draft_id": body["draft_id"],
                "revision": self.revision if self.revision is not None else body["revision"],
                "collection": body["collection"],
                "request_id": "req-1",
                "verifier": "langgraph-v1",
                "model": "claims-verifier",
                "claims": claims,
                "summary": {"supported": 1, "contradicted": 0, "insufficient_evidence": 1},
                "partial": self.partial,
                "stages": {},
                "usage": {"llm_calls": 3, "tokens": 1200, "cost_usd": 0.0042},
                **({"coverage": self.coverage} if self.coverage is not None else {}),
            },
        )


@pytest.fixture
def verifier() -> FakeVerifier:
    return FakeVerifier()


@pytest.fixture
def rag(verifier: FakeVerifier) -> RagClient:
    async def sleep(_s: float) -> None:
        return None

    return RagClient("http://rag-api.rag.svc.cluster.local:8000", TOKEN, transport=httpx.MockTransport(verifier.handler), sleep=sleep)


def opt_in(web: FakeWebApp, *, text: str = BODY, enabled: bool = True, opted_in: bool = True) -> None:
    web.claim_pilots[DRAFT_ID] = {"enabled": enabled, "optedIn": opted_in, "draftId": DRAFT_ID, "revision": claim_revision(text) if enabled and opted_in else None, "title": "Renew", "text": text if enabled and opted_in else None}


def deps(web: FakeWebApp, rag: RagClient | None) -> Deps:
    return Deps(settings=settings(), llm=FakeLlm(UsageLedger(MemorySpendStore())), web=web, retriever=MemoryRetriever(hits()), store=MemoryRunStore(), extra={"rag": rag} if rag is not None else {})


def claim_flow(web: FakeWebApp, rag: RagClient | None) -> ClaimVerificationFlow:
    flow = ClaimVerificationFlow()
    flow._deps = deps(web, rag)
    flow.state.draft_id = DRAFT_ID
    return flow


# --- the revision and the failure statuses ---------------------------------------------------------------------------


def test_the_revision_is_the_sha256_of_the_article_text() -> None:
    import hashlib

    assert claim_revision(BODY) == "sha256:" + hashlib.sha256(BODY.encode()).hexdigest()
    assert claim_revision(BODY) != claim_revision(BODY + " ")


@pytest.mark.parametrize(
    ("status", "message", "expected"),
    [
        (503, "claim verification is disabled (CLAIM_VERIFICATION_ENABLED)", "disabled"),
        (504, "verifier deadline exceeded", "timeout"),
        (0, "ReadTimeout", "timeout"),
        (0, "ConnectError", "unavailable"),
        (503, "Qdrant unavailable", "unavailable"),
        (502, "LiteLLM error", "unavailable"),
        (429, "rate limited", "unavailable"),
        (422, "invalid revision", "error"),
    ],
)
def test_a_failed_request_is_a_status_never_a_verdict(status: int, message: str, expected: str) -> None:
    assert failure_status(RagError(status, message, op="verify")) == expected


# --- the client -----------------------------------------------------------------------------------------------------


async def test_the_client_sends_the_contract_body_once(rag: RagClient, verifier: FakeVerifier) -> None:
    verifier.status, verifier.detail = 503, "Qdrant unavailable"
    with pytest.raises(RagError) as e:
        await rag.verify_claims(draft_id=DRAFT_ID, revision=claim_revision(BODY), text=BODY)
    assert e.value.status == 503
    assert len(verifier.requests) == 1  # never retried: each attempt spends LiteLLM tokens
    r = verifier.requests[0]
    assert r.method == "POST" and r.url.path == "/internal/v1/claims/verify"
    assert r.headers["authorization"] == f"Bearer {TOKEN}"
    body = json.loads(r.content)
    assert body == {"draft_id": DRAFT_ID, "revision": claim_revision(BODY), "collection": "cms_content", "text": BODY, "deadline_seconds": 60.0}


async def test_the_client_caps_the_text_at_the_contract_limit(rag: RagClient, verifier: FakeVerifier) -> None:
    await rag.verify_claims(draft_id=DRAFT_ID, revision=claim_revision(BODY), text="x" * 70_000)
    assert len(json.loads(verifier.requests[0].content)["text"]) == 60_000


# --- claim_verification_flow: the enabled path ------------------------------------------------------------------------


async def test_an_opted_in_draft_is_verified_and_the_result_bound_to_its_revision(web: FakeWebApp, rag: RagClient, verifier: FakeVerifier) -> None:
    opt_in(web)
    flow = claim_flow(web, rag)
    await flow.check()
    assert flow.state.outcome == "verified"
    assert len(verifier.requests) == 1
    [(draft_id, stored)] = web.claim_results
    assert draft_id == DRAFT_ID
    assert stored["revision"] == claim_revision(BODY) and stored["status"] == "complete"
    assert [c["verdict"] for c in stored["claims"]] == ["supported", "insufficient_evidence"]
    assert stored["claims"][0]["citations"][0]["doc_id"] == "post-1"
    assert stored["summary"] == {"supported": 1, "contradicted": 0, "insufficient_evidence": 1}
    assert stored["usage"] == {"llm_calls": 3, "tokens": 1200, "cost_usd": 0.0042}
    assert stored["verifier"] == "langgraph-v1" and stored["requestId"] == "req-1"
    assert flow.state.cost_usd == pytest.approx(0.0042)


async def test_a_time_budget_that_ends_early_is_a_partial_result(web: FakeWebApp, rag: RagClient, verifier: FakeVerifier) -> None:
    opt_in(web)
    verifier.partial = True
    flow = claim_flow(web, rag)
    await flow.check()
    assert web.claim_results[0][1]["status"] == "partial" and flow.state.outcome == "verified"


# --- the disabled paths -----------------------------------------------------------------------------------------------


async def test_the_pilot_switched_off_sends_nothing(web: FakeWebApp, rag: RagClient, verifier: FakeVerifier) -> None:
    opt_in(web, enabled=False)
    flow = claim_flow(web, rag)
    await flow.check()
    assert flow.state.outcome == "skipped"
    assert verifier.requests == [] and web.claim_results == []


async def test_a_draft_not_opted_in_sends_nothing(web: FakeWebApp, rag: RagClient, verifier: FakeVerifier) -> None:
    opt_in(web, opted_in=False)
    flow = claim_flow(web, rag)
    await flow.check()
    assert flow.state.outcome == "skipped"
    assert verifier.requests == [] and web.claim_results == []


async def test_a_draft_the_web_app_does_not_know_is_skipped(web: FakeWebApp, rag: RagClient, verifier: FakeVerifier) -> None:
    from app.webapp import WebAppError

    async def missing(_draft_id: str) -> dict[str, Any]:
        raise WebAppError(404, "not_found", "not_found")

    web.claim_pilot = missing  # type: ignore[method-assign]
    flow = claim_flow(web, rag)
    await flow.check()
    assert flow.state.outcome == "skipped" and verifier.requests == []


async def test_the_verifier_switched_off_in_moks_rag_is_stored_as_disabled(web: FakeWebApp, rag: RagClient, verifier: FakeVerifier) -> None:
    opt_in(web)
    verifier.status, verifier.detail = 503, "claim verification is disabled (CLAIM_VERIFICATION_ENABLED)"
    flow = claim_flow(web, rag)
    await flow.check()
    stored = web.claim_results[0][1]
    assert stored["status"] == "disabled" and stored["claims"] == [] and flow.state.outcome == "unavailable"


# --- timeout and unavailable: a failure, never an evidence gap -------------------------------------------------------


async def test_a_verifier_timeout_is_stored_as_timeout_not_as_missing_evidence(web: FakeWebApp, rag: RagClient, verifier: FakeVerifier) -> None:
    opt_in(web)
    verifier.status, verifier.detail = 504, "verifier deadline exceeded"
    flow = claim_flow(web, rag)
    await flow.check()
    stored = web.claim_results[0][1]
    assert stored["status"] == "timeout"
    assert stored["claims"] == [] and stored["summary"] == {}
    assert "504" in stored["error"]
    assert flow.state.outcome == "unavailable"
    assert len(verifier.requests) == 1


async def test_no_answer_in_time_is_a_timeout(web: FakeWebApp, rag: RagClient, verifier: FakeVerifier) -> None:
    opt_in(web)
    verifier.timeout = True
    flow = claim_flow(web, rag)
    await flow.check()
    assert web.claim_results[0][1]["status"] == "timeout" and len(verifier.requests) == 1


async def test_a_dependency_failure_is_unavailable(web: FakeWebApp, rag: RagClient, verifier: FakeVerifier) -> None:
    opt_in(web)
    verifier.status, verifier.detail = 502, "LiteLLM error"
    flow = claim_flow(web, rag)
    await flow.check()
    assert web.claim_results[0][1]["status"] == "unavailable"


async def test_no_moks_rag_configured_is_unavailable(web: FakeWebApp) -> None:
    opt_in(web)
    flow = claim_flow(web, None)
    await flow.check()
    stored = web.claim_results[0][1]
    assert stored["status"] == "unavailable" and "not configured" in stored["error"]


async def test_an_answer_for_another_revision_is_an_error(web: FakeWebApp, rag: RagClient, verifier: FakeVerifier) -> None:
    opt_in(web)
    verifier.revision = "sha256:" + "0" * 64
    flow = claim_flow(web, rag)
    await flow.check()
    stored = web.claim_results[0][1]
    assert stored["status"] == "error" and stored["claims"] == []


# --- stale results ----------------------------------------------------------------------------------------------------


async def test_a_draft_edited_while_it_was_checked_shows_the_result_as_stale(web: FakeWebApp, rag: RagClient, verifier: FakeVerifier, caplog: pytest.LogCaptureFixture) -> None:
    opt_in(web)
    real = web.claim_pilot

    async def edited_meanwhile(draft_id: str) -> dict[str, Any]:
        answer = await real(draft_id)
        web.claim_pilots[DRAFT_ID] = {**web.claim_pilots[DRAFT_ID], "revision": claim_revision(BODY + "edited")}
        return answer

    web.claim_pilot = edited_meanwhile  # type: ignore[method-assign]
    flow = claim_flow(web, rag)
    with caplog.at_level(logging.INFO, logger="seo_agent.flows.claim_verification"):
        await flow.check()
    assert web.claim_results[0][1]["revision"] == claim_revision(BODY)
    assert any(r.__dict__.get("event") == "claim_pilot_result" and "stale" in r.getMessage() for r in caplog.records)


async def test_the_result_names_the_revision_it_checked(rag: RagClient) -> None:
    r = await verify_claims(rag, draft_id=DRAFT_ID, revision=claim_revision(BODY), text=BODY)
    assert r["revision"] == claim_revision(BODY)


# --- KAN-251: coverage of the selected claims ------------------------------------------------------------------------

COVERAGE = {"source": "model", "selected": 2, "checked": 2, "unchecked": 0, "limit": 2, "cap_reached": True, "over_cap": 3, "duplicates": 1}


async def test_the_coverage_of_the_selected_claims_is_passed_on(web: FakeWebApp, rag: RagClient, verifier: FakeVerifier, caplog: pytest.LogCaptureFixture) -> None:
    opt_in(web)
    verifier.coverage = COVERAGE
    flow = claim_flow(web, rag)
    with caplog.at_level("INFO"):
        await flow.check()
    assert web.claim_results[0][1]["coverage"] == COVERAGE
    assert "checked 2 of 2 selected claims" in caplog.text and "extraction limit was reached" in caplog.text


async def test_without_coverage_from_moks_rag_none_is_sent(rag: RagClient) -> None:
    r = await verify_claims(rag, draft_id=DRAFT_ID, revision=claim_revision(BODY), text=BODY)
    assert "coverage" not in r


@pytest.mark.parametrize(
    "bad",
    [
        {**COVERAGE, "selected": 3, "checked": 3},  # more selected claims than the answer holds
        {**COVERAGE, "checked": 1},  # checked + unchecked != selected
        {**COVERAGE, "cap_reached": "yes"},
        {**COVERAGE, "checked": -1, "unchecked": 3},
        {**COVERAGE, "cap_reached": False},  # over_cap without the cap reached
        "two of two",
    ],
)
async def test_a_coverage_that_disagrees_with_the_claims_is_dropped(rag: RagClient, verifier: FakeVerifier, bad: Any) -> None:
    verifier.coverage = bad
    r = await verify_claims(rag, draft_id=DRAFT_ID, revision=claim_revision(BODY), text=BODY)
    assert r["status"] == "complete" and "coverage" not in r


async def test_a_partial_run_keeps_its_unchecked_count(rag: RagClient, verifier: FakeVerifier) -> None:
    verifier.partial = True
    verifier.coverage = {"source": "request", "selected": 2, "checked": 1, "unchecked": 1, "limit": 25, "cap_reached": False}
    r = await verify_claims(rag, draft_id=DRAFT_ID, revision=claim_revision(BODY), text=BODY)
    assert r["status"] == "partial" and r["coverage"] == {"source": "request", "selected": 2, "checked": 1, "unchecked": 1, "limit": 25, "cap_reached": False}


async def test_a_failed_request_carries_no_coverage(rag: RagClient, verifier: FakeVerifier) -> None:
    verifier.status = 503
    verifier.coverage = COVERAGE
    r = await verify_claims(rag, draft_id=DRAFT_ID, revision=claim_revision(BODY), text=BODY)
    assert r["status"] == "unavailable" and "coverage" not in r


# --- draft_topic_flow's verify step -----------------------------------------------------------------------------------


def draft_flow(web: FakeWebApp, rag: RagClient | None, body: str = BODY) -> DraftTopicFlow:
    flow = DraftTopicFlow()
    flow._deps = deps(web, rag)
    flow.state.draft_id = DRAFT_ID
    flow.state.document = NewArticleDraft(title="Renew", slug_suggestion="renew", meta_description="How cert-manager renews certificates and when.", outline=["cert-manager"], body_mdx=body).model_dump()
    return flow


async def test_the_verify_step_checks_an_opted_in_draft_and_reuses_the_result(web: FakeWebApp, rag: RagClient, verifier: FakeVerifier) -> None:
    opt_in(web)
    flow = draft_flow(web, rag)
    await flow._check_claims(flow.state.document, type("Rec", (), {"detail": {}})())
    assert flow.state.claim_check["revision"] == claim_revision(BODY) and flow.state.claim_check["status"] == "complete"
    assert web.claim_results == []  # stored only once the draft is saved
    await flow._check_claims(flow.state.document, type("Rec", (), {"detail": {}})())
    assert len(verifier.requests) == 1  # the same text: the result is reused


async def test_the_verify_step_leaves_a_draft_that_is_not_opted_in_alone(web: FakeWebApp, rag: RagClient, verifier: FakeVerifier) -> None:
    opt_in(web, opted_in=False)
    flow = draft_flow(web, rag)
    await flow._check_claims(flow.state.document, type("Rec", (), {"detail": {}})())
    assert flow.state.claim_check == {} and verifier.requests == []


async def test_the_verify_step_with_the_pilot_off_sends_nothing(web: FakeWebApp, rag: RagClient, verifier: FakeVerifier) -> None:
    flow = draft_flow(web, rag)
    await flow.verify()
    assert flow.state.claim_check == {} and verifier.requests == []
    doc = flow.state.document
    assert not any("claim" in str(f.get("reason", "")).lower() for f in doc.get("fact_check_flags") or [])


async def test_a_web_app_error_on_the_pilot_check_never_fails_the_draft(web: FakeWebApp, rag: RagClient, verifier: FakeVerifier) -> None:
    from app.webapp import WebAppError

    async def broken(_draft_id: str) -> dict[str, Any]:
        raise WebAppError(500, "boom", "internal")

    web.claim_pilot = broken  # type: ignore[method-assign]
    flow = draft_flow(web, rag)
    await flow._check_claims(flow.state.document, type("Rec", (), {"detail": {}})())
    assert flow.state.claim_check == {} and verifier.requests == []


async def test_a_result_refused_after_save_is_logged_not_raised(web: FakeWebApp, caplog: pytest.LogCaptureFixture) -> None:
    from app.flows.claim_verification import report_after_save

    opt_in(web, enabled=False)
    with caplog.at_level(logging.WARNING, logger="seo_agent.flows.claim_verification"):
        await report_after_save(web, DRAFT_ID, {"revision": claim_revision(BODY), "status": "complete", "claims": [], "summary": {}})
    assert web.claim_results == []
    assert any(r.__dict__.get("event") == "claim_pilot_not_stored" for r in caplog.records)


async def test_a_result_reported_after_save_is_stored(web: FakeWebApp) -> None:
    from app.flows.claim_verification import report_after_save

    opt_in(web)
    await report_after_save(web, DRAFT_ID, {"revision": claim_revision(BODY), "status": "complete", "claims": [], "summary": {}})
    assert web.claim_results[0][1]["revision"] == claim_revision(BODY)


# --- registration -----------------------------------------------------------------------------------------------------


def test_the_flow_is_registered_and_started_by_an_editor_only() -> None:
    assert "claim_verification_flow" in SPECS
    assert FLOW_INFO["claim_verification_flow"]["start"] == "internal"
    assert "claim_verification_flow" not in CRON_FLOWS
    spec = SPECS["claim_verification_flow"]
    assert spec.target({"draft_id": DRAFT_ID}) == f"claims:{DRAFT_ID}"


# --- the evaluation report (baseline vs pilot on the same reviewed sample) ------------------------------------------


def _draft(i: int, *, pilot_status: str = "complete", pilot_catches: bool = True, base_catches: bool = False) -> dict[str, Any]:
    return {
        "draft_id": f"d{i}",
        "baseline": {"latency_ms": 0, "cost_usd": 0.0},
        "pilot": {"status": pilot_status, "latency_ms": 30_000 + i * 1000, "cost_usd": 0.01},
        "claims": [
            {"text": "a", "label": "supported", "baseline": {"flagged": False, "cited": False}, "pilot": {"verdict": "supported", "cited": True, "citation_ok": True}},
            {"text": "b", "label": "contradicted", "baseline": {"flagged": base_catches}, "pilot": {"verdict": "contradicted" if pilot_catches else "insufficient_evidence"}},
            {"text": "c", "label": "unsupported", "baseline": {}, "pilot": {"verdict": "insufficient_evidence"}},
        ],
    }


def test_a_small_sample_asks_for_more_drafts() -> None:
    from app.claim_pilot_eval import evaluate

    r = evaluate({"drafts": [_draft(i) for i in range(3)]})
    assert r.drafts == 3 and r.claims == 9
    assert r.recommendation == "extend the pilot"
    assert "too few" in r.limitations[0]


def test_a_pilot_that_catches_more_on_enough_drafts_is_adopted() -> None:
    from app.claim_pilot_eval import evaluate, markdown

    r = evaluate({"drafts": [_draft(i) for i in range(12)]})
    assert r.pilot.citation_support == 1.0 and r.baseline.citation_support == 0.0
    assert r.pilot.missed_contradictions == 0 and r.baseline.missed_contradictions == 12
    assert r.pilot.cost_usd == pytest.approx(0.12)
    assert r.pilot.latency_p50_ms is not None and r.pilot.latency_p95_ms is not None and r.pilot.latency_p95_ms >= r.pilot.latency_p50_ms
    assert r.recommendation == "adopt"
    text = markdown(r)
    assert "| Missed contradictions | 12 of 12 | 0 of 12 |" in text and "Recommendation: adopt" in text


def test_a_verifier_that_often_fails_is_not_adopted_and_failures_are_not_verdicts() -> None:
    from app.claim_pilot_eval import evaluate

    drafts = [_draft(i, pilot_status="timeout" if i < 4 else "complete") for i in range(12)]
    r = evaluate({"drafts": drafts})
    assert r.pilot.failures == 4
    assert r.pilot.missed_contradictions == 4  # a draft with no answer caught nothing
    assert r.recommendation == "do not adopt"


def test_the_report_cli_reads_a_sample_file(tmp_path: Any, capsys: pytest.CaptureFixture[str]) -> None:
    from app.claim_pilot_eval import main

    f = tmp_path / "sample.json"
    f.write_text(json.dumps({"drafts": [_draft(1)]}))
    assert main([str(f)]) == 0
    assert "Sample: 1 reviewed drafts, 3 labeled claims." in capsys.readouterr().out
    assert main([]) == 2
