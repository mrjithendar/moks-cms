"""Claim-verification pilot (KAN-238): moks-rag's claim verifier inside the CrewAI verification step.

Default off. The web app's switch CLAIM_VERIFICATION_PILOT (Settings → AI & SEO → ML & retrieval) turns the pilot on,
and an editor opts a draft in from its review page (moks-cms src/lib/editorial/claim-pilot.ts). Only an opted-in draft
is ever sent, and only while the switch is on: the web app answers GET /editorial/claims/{draft} with
{enabled, optedIn, revision, title, text} and gives the text only then.

    claim_verification_flow (an editor's Opt in / Verify again on the review page)
      check  GET /editorial/claims/{draft}: the switch, the opt-in, the draft's article text and its revision
        → moks-rag POST /internal/v1/claims/verify (KAN-235 contract v1; the KAN-237 LangGraph verifier): every claim
          extracted from the text gets supported | contradicted | insufficient_evidence, with cited passages
        → POST /editorial/claims/{draft}/result: the result, bound to the revision that was checked

    draft_topic_flow's verify step (the existing CrewAI verification step) does the same for a draft that is already
    opted in when it is written again (Improve, Regenerate), and reports after the draft is saved.

The revision is "sha256:" + the SHA-256 of the draft's body_mdx, computed the same way on both sides
(claim-pilot.ts claimRevision): the web app marks a result stale when the draft's text changed after it was checked.

A failure of the verifier is never an evidence gap: moks-rag answers a dependency error (LiteLLM, Qdrant, bge-m3) with
502/503/504, which is stored as status `unavailable` or `timeout`; the switch off in moks-rag (CLAIM_VERIFICATION_ENABLED)
is `disabled`. The request is sent once (the verifier spends LiteLLM tokens). Nothing here edits, approves or publishes a
draft; an opted-in draft cannot be published while it is in the pilot (eligibility.ts, reason claim_pilot).
"""

from __future__ import annotations

import hashlib
import logging
import time
from typing import Any, ClassVar

from crewai.flow import persist, start
from pydantic import Field

from ..moks_rag import RagClient, RagError
from ..narrate import count
from ..runs import INSTANCE_ONLY
from ..state import UUID, RunState, _In
from ..webapp import WebAppError
from .base import SeoFlow

log = logging.getLogger("seo_agent.flows.claim_verification")

FLOW_NAME = "claim_verification_flow"
VERDICTS = ("supported", "contradicted", "insufficient_evidence")


def claim_revision(body_mdx: str) -> str:
    """The draft revision a result is bound to (moks-cms claim-pilot.ts claimRevision)."""
    return "sha256:" + hashlib.sha256(body_mdx.encode("utf-8")).hexdigest()


def failure_status(e: RagError) -> str:
    """How a verifier request that failed is reported: never as a verdict."""
    if e.status == 503 and "disabled" in e.message.lower():
        return "disabled"
    if e.status in (0, 504) and ("timeout" in e.message.lower() or e.status == 504):
        return "timeout"
    if e.status == 0 or e.status in (429, 502, 503, 504):
        return "unavailable"
    return "error"


def _usage(u: Any) -> dict[str, Any]:
    if not isinstance(u, dict):
        return {}
    out: dict[str, Any] = {}
    for k in ("llm_calls", "tokens"):
        if isinstance(u.get(k), (int, float)):
            out[k] = int(u[k])
    if isinstance(u.get("cost_usd"), (int, float)):
        out["cost_usd"] = round(float(u["cost_usd"]), 6)
    return out


def _coverage(c: Any, claims: list[dict[str, Any]]) -> dict[str, Any] | None:
    """KAN-251: moks-rag's coverage of the selected claims, passed on only when it agrees with the claims kept here.

    An older moks-rag sends none; the CMS then counts the stored claims and says the extraction cap is unknown.
    """
    if not isinstance(c, dict):
        return None
    ints = {k: c.get(k) for k in ("selected", "checked", "unchecked", "limit", "over_cap", "duplicates")}
    if any(v is not None and (not isinstance(v, int) or isinstance(v, bool) or v < 0) for v in ints.values()):
        return None
    selected, checked, unchecked = ints["selected"], ints["checked"], ints["unchecked"]
    if not isinstance(c.get("cap_reached"), bool) or selected is None or checked is None or unchecked is None:
        return None
    if checked + unchecked != selected or selected != len(claims):
        return None
    if ints["limit"] is not None and ints["limit"] < 1:
        return None
    if ints["over_cap"] and not c["cap_reached"]:
        return None
    source = c.get("source") if c.get("source") in ("request", "model") else None
    return {"source": source, **{k: v for k, v in ints.items() if v is not None}, "cap_reached": c["cap_reached"]}


async def verify_claims(rag: RagClient | None, *, draft_id: str, revision: str, text: str) -> dict[str, Any]:
    """One verification of one draft revision: the body POST /editorial/claims/{draft}/result takes."""
    started = time.monotonic()
    base: dict[str, Any] = {"revision": revision, "claims": [], "summary": {}}
    if rag is None:
        return {**base, "status": "unavailable", "error": "moks-rag is not configured (RAG_API_URL, RAG_BEARER_TOKEN)", "latencyMs": 0}
    try:
        r = await rag.verify_claims(draft_id=draft_id, revision=revision, text=text)
    except RagError as e:
        return {**base, "status": failure_status(e), "error": f"{e.status or 'no answer'} {e.message}"[:500], "requestId": e.request_id or None, "latencyMs": int((time.monotonic() - started) * 1000)}
    latency = int((time.monotonic() - started) * 1000)
    if str(r.get("revision") or "") != revision:
        # The contract echoes the revision; anything else is not this draft's result.
        return {**base, "status": "error", "error": "moks-rag answered for another revision", "latencyMs": latency}
    claims = [c for c in r.get("claims") or [] if isinstance(c, dict) and c.get("verdict") in VERDICTS]
    summary = {k: int(v) for k, v in (r.get("summary") or {}).items() if isinstance(v, (int, float))}
    coverage = _coverage(r.get("coverage"), claims)
    return {
        **base,
        "status": "partial" if r.get("partial") else "complete",
        "verifier": str(r.get("verifier") or "")[:80] or None,
        "model": str(r.get("model") or "")[:120] or None,
        "requestId": str(r.get("request_id") or "")[:120] or None,
        "claims": claims,
        "summary": summary,
        "latencyMs": latency,
        "usage": _usage(r.get("usage")),
        **({"coverage": coverage} if coverage else {}),
    }


def describe(result: dict[str, Any]) -> str:
    """The run log's words for one result."""
    status = result.get("status")
    if status not in ("complete", "partial"):
        return f"the verifier did not answer ({status}: {result.get('error') or 'no reason'}); the editor sees it as unavailable, not as missing evidence"
    s = result.get("summary") or {}
    words = f"{count(len(result.get('claims') or []), 'claim')}: {s.get('supported', 0)} supported, {s.get('contradicted', 0)} contradicted, {s.get('insufficient_evidence', 0)} without enough evidence"
    words += " (the time budget ended before every claim was checked)" if status == "partial" else ""
    cov = result.get("coverage")
    if isinstance(cov, dict):
        words += f"; checked {cov.get('checked', 0)} of {count(cov.get('selected', 0), 'selected claim')}"
        if cov.get("cap_reached"):
            words += ", the extraction limit was reached so the article may hold claims that were not selected"
    return words


class ClaimVerificationInput(_In):
    draft_id: str = Field(pattern=UUID)


class ClaimVerificationState(RunState):
    draft_id: str = ""
    result: dict[str, Any] = Field(default_factory=dict)


def lock_target(i: dict[str, Any]) -> str:
    return f"claims:{i['draft_id']}"


async def pilot_text(web: Any, draft_id: str) -> tuple[str, str, str]:
    """(why not, revision, text): the draft's text and revision when the pilot is on and the draft opted in."""
    try:
        p = await web.claim_pilot(draft_id)
    except WebAppError as e:
        if e.status == 404:
            return ("the draft does not exist", "", "")
        raise
    if not p.get("enabled"):
        return ("the pilot is switched off (CLAIM_VERIFICATION_PILOT)", "", "")
    if not p.get("optedIn"):
        return ("the draft is not opted in to the pilot", "", "")
    text = str(p.get("text") or "")
    if not text.strip():
        return ("the draft has no article text", "", "")
    return ("", claim_revision(text), text)


@persist(INSTANCE_ONLY)
class ClaimVerificationFlow(SeoFlow[ClaimVerificationState]):
    FLOW: ClassVar[str] = FLOW_NAME

    @start()
    async def check(self) -> None:
        s = self.state
        async with self.step("check") as rec:
            why, revision, text = await pilot_text(self.deps.web, s.draft_id)
            if why:
                s.outcome = "skipped"
                rec.detail["skipped"] = why
                log.info(f"Claim verification skipped: {why}", extra={"event": "claim_pilot_skipped", "draft_id": s.draft_id})
                return
            result = await verify_claims(self.deps.extra.get("rag"), draft_id=s.draft_id, revision=revision, text=text)
            s.result = result
            s.add_cost(float((result.get("usage") or {}).get("cost_usd") or 0), int((result.get("usage") or {}).get("tokens") or 0))
            stored = await self.retry(lambda: self.deps.web.claim_result(s.draft_id, result))
            s.outcome = "verified" if result["status"] in ("complete", "partial") else "unavailable"
            rec.detail.update({"status": result["status"], "claims": len(result["claims"]), "summary": result["summary"], "latency_ms": result.get("latencyMs"), "stale": bool(stored.get("stale"))})
            log.log(
                logging.INFO if s.outcome == "verified" else logging.WARNING,
                f"Claim verification of the draft ({revision[:19]}): {describe(result)}" + ("; the draft changed meanwhile, so the result shows as stale" if stored.get("stale") else ""),
                extra={"event": "claim_pilot_result", "draft_id": s.draft_id, "status": result["status"], "latency_ms": result.get("latencyMs")},
            )


async def report_after_save(web: Any, draft_id: str, result: dict[str, Any]) -> None:
    """draft_topic_flow: the result of its verify step, once the draft it checked is saved. A refusal (the pilot was
    switched off or the draft taken out meanwhile) or a failure is logged; it never fails the draft."""
    try:
        stored = await web.claim_result(draft_id, result)
    except WebAppError as e:
        log.warning(f"Claim verification result not stored ({e.code}: {e.message[:200]})", extra={"event": "claim_pilot_not_stored", "draft_id": draft_id, "status": e.status})
        return
    log.info(f"Claim verification of the new draft stored: {describe(result)}" + ("; it shows as stale" if stored.get("stale") else ""), extra={"event": "claim_pilot_stored", "draft_id": draft_id})
