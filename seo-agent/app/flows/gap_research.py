"""Gap research (D-205, KAN-53): the researcher checks the claims the writer could not support, before a draft is saved.

draft_topic_flow writes from the research brief's verified facts only; what the article needs beyond them the writer
lists as `unsupported` fact-check items (D-203). Once per run, those claims go back to the Editorial Researcher, who
checks each against official documentation (fetch_allowlisted_docs, and web search when the owner switched it on). The
facts it can source are added to the brief, which is stored again as a new brief of the same item (the web app checks
its sources and minimum as for any brief), and the writer writes once more from it. What stays unverified stays flagged.

Pure functions here; the step itself is DraftTopicFlow.gap_research.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from ..agents import schemas as a
from ..research_evidence import SUPPORTED
from .content_research import BRIEF_LIMITS, EVIDENCE_RECORDS_MAX, MAX_GIVEN, _is_url, _str

GAP_QUESTIONS_MAX = 10  # = researcher_input's questions; the rest stay flagged
GAP_NOTES = (
    "Gap check (D-205): the article is already planned and researched. The writer needs the claims under questions and "
    "could not support them from the research brief. For each one, read the official documentation for it "
    "(fetch_allowlisted_docs; release_versions for a version number or release date; web_search and official_site "
    "only when you have them) and return it as a fact with the "
    "source you read, worded as the source says it: corrected when the source says otherwise. A claim no official "
    "source confirms goes under open_questions, never under facts. Do not research anything else; summary, scope, "
    "outline and internal_links may stay empty."
)


def unsupported_claims(items: list[a.FactCheckItem]) -> list[str]:
    """The writer's unsupported claims, in order, once each: what the gap check asks the researcher about."""
    out: list[str] = []
    for it in items:
        c = " ".join(it.claim.split())
        if it.kind == "unsupported" and c and c not in out:
            out.append(c)
    return out


def gap_researcher_input(brief: dict[str, Any], research: dict[str, Any], claims: list[str]) -> a.ResearcherInput:
    """The researcher's input for a gap check: the claims as questions and the brief's own sources as given sources."""
    given: list[a.GivenSource] = []
    for s in research.get("sources") or []:
        url = str((s or {}).get("url") or "").strip() if isinstance(s, dict) else ""
        if url and (_is_url(url) or url.startswith("/")) and len(given) < MAX_GIVEN:
            given.append(a.GivenSource(url=url, title=_str(s.get("title"), 300), publisher=_str(s.get("publisher"), 300), kind=_str(s.get("kind"), 40) or "other"))
    keywords = [str(k) for k in [brief.get("targetKeyword") or brief.get("primaryKeyword")] if isinstance(k, str) and k.strip()]
    return a.ResearcherInput(
        topic=_str(brief.get("title"), 300) or _str(research.get("topic"), 300) or "untitled",
        angle=_str(research.get("scope"), 1000),
        questions=[_str(c, 300) for c in claims[:GAP_QUESTIONS_MAX]],
        keywords=keywords,
        notes=GAP_NOTES,
        audience=_str(brief.get("audience"), 300),
        given_sources=given,
        existing_paths=[g.url for g in given if g.url.startswith("/")][:30],
        time_sensitive=str(brief.get("collection") or "") == "news" or bool(brief.get("timeSensitive")),
    )


def merge_gap_facts(
    research: dict[str, Any], out: a.ResearcherOutput, *, run_id: str, model: dict[str, Any], evidence: dict[str, Any] | None = None
) -> tuple[dict[str, Any], int]:
    """The stored brief plus the gap check's sourced facts, as a new brief to store (POST /editorial/research), and how
    many facts were added. A fact without a source, or one the brief already has, is not added; the brief's limits hold.

    Phase 07: only a fact the retrieved text supports is added (`evidence`, content_research.evidence_assessment), with
    the sources that support it; the brief's details (research questions, evidence records, freshness) are kept and the
    new evidence records are added to them."""
    sources = [dict(s) for s in research.get("sources") or [] if isinstance(s, dict) and s.get("url")]
    claims = [dict(c) for c in research.get("claims") or [] if isinstance(c, dict) and c.get("claim")]
    by_url = {str(s["url"]).rstrip("/"): str(s.get("id")) for s in sources}
    known_claims = {" ".join(str(c["claim"]).lower().split()) for c in claims}
    next_source = len(sources) + 1
    next_claim = len(claims) + 1
    listed = {s.url.strip().rstrip("/"): s for s in out.sources}

    def source_id(url: str, title: str = "") -> str | None:
        nonlocal next_source
        u = url.strip().split("#", 1)[0]
        if not u or not (_is_url(u) or u.startswith("/")):
            return None
        key = u.rstrip("/")
        if key in by_url:
            return by_url[key]
        if len(sources) >= BRIEF_LIMITS["sources"]:
            return None
        src = listed.get(key)
        sid = f"g{next_source}"  # g: added by a gap check; never the same as the brief's s1, s2…
        while any(str(s.get("id")) == sid for s in sources):
            next_source += 1
            sid = f"g{next_source}"
        next_source += 1
        sources.append(
            {
                "id": sid,
                "url": u,
                "title": _str(title or (src.title if src else ""), 300),
                "publisher": _str(src.publisher if src else "", 200),
                "publishedAt": _str(src.published_at if src else "", 40) or None,
                "reliability": (src.reliability if src else "") or "high",
                "kind": (src.kind if src and src.kind in a.SOURCE_KINDS else "official_docs"),
                "note": "Added by the gap check (D-205).",
            }
        )
        by_url[key] = sid
        return sid

    assessed = {int(c["index"]): c for c in (evidence or {}).get("claims") or []}
    records = {str(r["id"]): r for r in (evidence or {}).get("records") or []}
    details = dict(research.get("details") or {}) if isinstance(research.get("details"), dict) else {}
    kept_records = list(details.get("evidence") or [])
    added = 0
    for i, f in enumerate(out.facts, 1):
        text = " ".join(f.claim.split())
        if not text or " ".join(text.lower().split()) in known_claims or len(claims) >= BRIEF_LIMITS["facts"]:
            continue
        got = assessed.get(i) or {}
        if got.get("support") != SUPPORTED:
            continue  # a URL alone is not evidence (Phase 07): what the retrieved text does not say stays flagged
        ids = [x for x in (source_id(u) for u in got.get("supportingUrls") or []) if x]
        if not ids:
            continue
        cid = f"gc{next_claim}"
        mine = [records[e] for e in got.get("evidenceIds") or [] if e in records]
        excerpt = next((str(r.get("excerpt") or "") for r in mine if r.get("status") == SUPPORTED and r.get("excerpt")), "")
        eids = []
        for r in mine:
            eid = f"g{r['id']}"
            eids.append(eid)
            if len(kept_records) < EVIDENCE_RECORDS_MAX:
                kept_records.append(
                    {
                        "id": eid,
                        "claimId": cid,
                        "sourceId": by_url.get(str(r["url"]).split("#", 1)[0].rstrip("/")),
                        "url": str(r["url"])[:2000],
                        "status": r["status"],
                        "excerpt": _str(r.get("excerpt"), 600),
                        "score": r.get("score"),
                        "method": r.get("method") or "",
                        "retrievedAt": r.get("retrievedAt"),
                        "version": r.get("version") or "",
                    }
                )
        claims.append(
            {
                "id": cid,
                "claim": _str(text, 1000),
                "evidence": _str(excerpt or f.evidence, 1500),
                "sourceIds": list(dict.fromkeys(ids)),
                "citedSourceIds": list(dict.fromkeys(ids)),
                "verified": True,
                "support": SUPPORTED,
                "evidenceIds": eids[:10],
                "confidence": f.confidence,
                "note": "Added by the gap check (D-205).",
            }
        )
        known_claims.add(text.lower())
        next_claim += 1
        added += 1
    gaps = [_str(g, 500) for g in [*(research.get("gaps") or []), *out.open_questions] if str(g or "").strip()]
    sd = research.get("searchData")
    search: dict[str, Any] = sd if isinstance(sd, dict) else {}
    body = {
        "calendarId": research.get("calendarId"),
        "topicId": research.get("topicId"),
        "runId": run_id,
        "status": "complete",
        "topic": _str(research.get("topic"), 300),
        "scope": _str(research.get("scope"), 1000),
        "searchIntent": _str(research.get("searchIntent"), 40),
        "summary": _str(research.get("summary"), 3000),
        "findings": (research.get("findings") or [])[: BRIEF_LIMITS["findings"]],
        "claims": claims[: BRIEF_LIMITS["facts"]],
        "sources": sources[: BRIEF_LIMITS["sources"]],
        "conflicts": (research.get("conflicts") or [])[: BRIEF_LIMITS["conflicts"]],
        "gaps": list(dict.fromkeys(gaps))[: BRIEF_LIMITS["open_questions"]],
        "outline": (research.get("outline") or [])[: BRIEF_LIMITS["outline"]],
        "internalLinks": (research.get("internalLinks") or [])[: BRIEF_LIMITS["internal_links"]],
        "searchData": {k: v for k, v in search.items() if k != "attribution"} | {"gapCheck": {"from": research.get("id"), "added": added}},
        "model": model,
        "error": None,
        "researchedAt": datetime.now(UTC).isoformat(),
        "details": {**details, "evidence": kept_records} if details or kept_records else {},
    }
    return body, added
