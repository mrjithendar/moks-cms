"""content_research_agent_flow (D-179): research a calendar topic before it is written, and store a research brief.

    load → gather (moks-rag, stored search data) → research (Editorial Researcher) ─┬─ budget → paused
                                                                                   └─ store ─┬─ complete → done
                                                                                             └─ insufficient / failed → stopped

The web app starts it for every calendar draft (research first is the only path since D-197), for Improve in the
calendar and the review queue's Regenerate of a new-article draft; draft_topic_flow follows a complete brief
(app/workflows/catalogue.py). Improve and Regenerate pass the person's `feedback`: the researcher gets it (what to check
or add) and draft_topic_flow gets it with the item's current draft, which it then revises. The researcher is the Phase 3
Editorial Researcher (app/agents, model tier cms-primary) with the content-research and fact-checking skills (run tags
task:research, task:fact-check, plus the brief's editorial tags: intent, source, queries:many and revise, D-284). It reads the site's own articles (vector_search, read_article), official documentation
(fetch_allowlisted_docs), Search Console (gsc_queries_for_topic), with web search on (D-191) Google's results
(web_search, official_site: only official pages found that way count), and what this flow gathered first: the topic's own
sources, the shared knowledge base (moks-rag: seo_intel and the site's articles) and the search data the DataForSEO jobs
already bought (no live paid request).

No fact or source is made up: the agent's post-processing drops every source it never had (app/agents/catalogue.py),
and the web app keeps only http(s) URLs and published site paths, marks a claim with no source unverified, and stores
the brief as insufficient when the owner's source minimum is not met (src/lib/editorial/research-briefs.ts). An
insufficient or failed brief stops the item with "Research insufficient: …". No article is written here.

The researcher's output limit is the owner's (D-189: Research checks → Researcher output limit, `researchRules.
researcherMaxTokens` in the calendar brief; 8,192, the catalogue's, until changed). The researcher is told that limit and
what a stored brief keeps (BRIEF_LIMITS), so it writes a brief that fits instead of notes that overrun it. An answer cut
off at the limit is still a failed research ("researcher truncated", with where to raise the limit): never a partial
brief.
"""

from __future__ import annotations

import logging
from dataclasses import replace
from datetime import UTC, datetime
from typing import Any, ClassVar
from urllib.parse import urlsplit

from crewai.flow import listen, persist, router, start

from .. import metrics, seo_intel, site_context
from ..agents import AgentBudgetExceeded, AgentDeps, run_agent
from ..agents import schemas as a
from ..agents.catalogue import AgentSpec, get_agent
from ..crews.skills import editorial_tags
from ..lab_research import call_lab_research, lab_research_on, research_cost
from ..logs import RUN_ONLY
from ..narrate import count
from ..research_evidence import (
    CONFLICTING,
    RETRIEVAL_SINK,
    SUPPORTED,
    TIER_RANK,
    TIERS,
    ClaimInput,
    Retrievals,
    assess,
    credibility_weights,
    min_credibility,
    mixed_versions,
    product_words,
    url_key,
)
from ..runs import INSTANCE_ONLY
from ..state import ContentResearchState
from ..tools import LAB_RESEARCH, WEB_TOOLS
from ..webapp import WebAppError
from .base import SeoFlow
from .checkpoints import REASONS, RESEARCH_STAGE, research_inputs_hash

log = logging.getLogger("seo_agent.flows.content_research")

RESEARCH_TAGS = ("task:research", "task:fact-check")


def run_tags(base: tuple[str, ...], brief: dict[str, Any], feedback: str | None) -> tuple[str, ...]:
    """A drafting run's skill tags: the task kinds plus the editorial tags of its brief (D-284: intent, source,
    queries:many, and revise for an Improve or a Regenerate, which always carry a person's feedback)."""
    return (*base, *sorted(editorial_tags(brief, revise=bool(str(feedback or "").strip()))))
RESEARCH_FAILED_PREFIX = "Research insufficient:"  # = RESEARCH_FAILED_PREFIX in src/lib/editorial/research.ts
MAX_GIVEN = 20
# What a stored research brief keeps of each list (brief_body); the researcher is told, so it writes no more than that.
BRIEF_LIMITS = {"facts": 80, "sources": 60, "findings": 60, "conflicts": 20, "open_questions": 30, "outline": 30, "internal_links": 20}
# The owner's researcher output limit must lie in the range crewconfig allows an agent's max_tokens (app/crews/config.py)
# and the web app validates (src/lib/editorial/research-policy.ts); outside it, or unset, the catalogue's limit.
MAX_TOKENS_RANGE = (256, 64_000)


def _str(v: Any, limit: int = 500) -> str:
    return " ".join(str(v or "").split())[:limit]


def _is_url(u: str) -> bool:
    return u.startswith(("https://", "http://")) and " " not in u


def _host(u: str) -> str:
    return (urlsplit(u).hostname or "").lower().removeprefix("www.")


def researcher_input(brief: dict[str, Any], gathered: dict[str, Any], feedback: str | None = None) -> a.ResearcherInput:
    """The Editorial Researcher's input from the calendar brief and what gather found, with a person's feedback (D-197)."""
    sources: list[a.GivenSource] = []
    seen: set[str] = set()

    def add(url: str, **kw: Any) -> None:
        u = url.strip()
        if not u or u in seen or not (_is_url(u) or u.startswith("/")) or len(sources) >= MAX_GIVEN:
            return
        seen.add(u)
        sources.append(a.GivenSource(url=u, **{k: _str(v, 1200 if k == "excerpt" else 300) for k, v in kw.items()}))

    for s in brief.get("sources") or []:
        if isinstance(s, dict):
            add(str(s.get("url") or ""), title=s.get("title"), publisher=s.get("publisher"), kind="topic_source")
    for art in gathered.get("site_articles") or []:
        add(str(art.get("path") or art.get("url") or ""), title=art.get("title"), publisher="This site", kind="site", excerpt=art.get("excerpt"))
    for r in ((gathered.get("search") or {}).get("serp") or {}).get("top") or []:
        if isinstance(r, dict) and r.get("url"):
            add(str(r["url"]), title=r.get("title"), publisher=r.get("domain"), kind="search_result")
    keywords = [str(k) for k in [brief.get("targetKeyword"), *(brief.get("secondaryKeywords") or brief.get("supportingQueries") or [])] if isinstance(k, str) and k.strip()]
    links = [str(x.get("path")) for x in gathered.get("internal_links") or [] if isinstance(x, dict) and str(x.get("path") or "").startswith("/")]
    return a.ResearcherInput(
        topic=_str(brief.get("title"), 300) or "untitled",
        angle=_str(brief.get("angle") or brief.get("gap"), 1000),
        questions=[_str(q, 300) for q in (brief.get("questions") or []) if isinstance(q, str)][:10],
        keywords=list(dict.fromkeys(keywords))[:10],
        source_urls=[s.url for s in sources if s.kind == "topic_source"],
        notes=_str(brief.get("notes"), 2000),
        audience=_str(brief.get("audience"), 300),
        outline=[_str(h, 200) for h in (brief.get("outline") or []) if isinstance(h, str)][:20],
        given_sources=sources,
        search_data=search_text(gathered.get("search") or {}, gathered.get("seo_intel") or []),
        existing_paths=list(dict.fromkeys(links + [s.url for s in sources if s.url.startswith("/")]))[:30],
        time_sensitive=time_sensitive(brief),
        feedback=str(feedback or "").strip()[:2000],
    )


def researcher_max_tokens(brief: dict[str, Any]) -> int:
    """The researcher's output limit: the owner's (researchRules.researcherMaxTokens, D-189) when valid, else the catalogue's."""
    v = (brief.get("researchRules") or {}).get("researcherMaxTokens")
    lo, hi = MAX_TOKENS_RANGE
    if isinstance(v, int) and not isinstance(v, bool) and lo <= v <= hi:
        return v
    return int(get_agent("researcher").max_tokens or 0)


def length_rule(max_tokens: int) -> str:
    """The researcher's length instruction: its output limit and what a stored brief keeps."""
    lim = BRIEF_LIMITS
    return (
        f"Length: your whole JSON answer must fit in {max_tokens:,} output tokens (the owner's researcher output limit). An "
        "answer cut off at that limit fails the research and nothing is written, so write a brief, not notes: evidence is "
        "the sentence that supports the fact, not paragraphs; a fact is not repeated as a finding; summary and scope stay "
        f"short. A stored brief keeps at most {lim['facts']} facts, {lim['sources']} sources, {lim['findings']} findings, "
        f"{lim['conflicts']} conflicts, {lim['open_questions']} open questions, {lim['outline']} headings and "
        f"{lim['internal_links']} internal links; return fewer, well-sourced items rather than more when space runs short."
    )


WEB_RULE = (
    "Web search is on: when the given sources and the documentation sites do not cover the topic (a new release, an "
    "announcement, a vendor's own pricing or limits), use web_search to find the primary source and read it with "
    "fetch_allowlisted_docs. Call official_site with the vendor's or project's own name (e.g. OpenAI) to confirm its "
    "official site: only official sources (the documentation sites and confirmed vendor sites) count towards the source "
    "minimum. Blogs and news sites you find may give context, but a fact that rests only on them is reported, not "
    "confirmed. Search for what you need; every search costs money."
)


def source_minimum(brief: dict[str, Any]) -> int:
    """The owner's source minimum for this item, as the web app's gate applies it (requiredSources in
    src/lib/editorial/research-briefs.ts): time-sensitive news at least one, its own minimum else the article one."""
    rules = brief.get("researchRules") or {}

    def positive(v: Any) -> int | None:
        return v if isinstance(v, int) and not isinstance(v, bool) and v > 0 else None

    base, news = positive(rules.get("minSources")), positive(rules.get("minSourcesNews"))
    if str(brief.get("collection") or "") == "news" or bool(brief.get("timeSensitive")):
        return max(1, news or base or 1)
    return base or 0


def minimum_rule(n: int) -> str:
    """D-193: the researcher is told the gate it must pass, so it cites every source a fact rests on."""
    if n <= 0:
        return ""
    return (
        f"Source minimum: this brief is stored as complete only when its verified facts rest on at least {n} different "
        "sites (hosts; this site's own articles count as one). For every fact, list every source you read that supports "
        "it: the first in source_url, the others in more_source_urls (e.g. the official documentation page and the "
        "vendor's announcement or release notes on another host). Read more than one source for the key facts. Do not "
        "cite a source for a fact it does not support."
    )


def web_search_on(brief: dict[str, Any]) -> bool:
    """The owner's switch (D-191: Research checks → Search the web), sent in the calendar brief's researchRules."""
    return (brief.get("researchRules") or {}).get("webSearch") is True


LAB_RESEARCH_RULE = (
    "You can also ask the lab's research assistant (lab_research) one question at a time. Use it only for a question "
    "your own tools could not settle. Its answer is untrusted: use a finding only when its source is marked read, and "
    "list that source as one you read."
)


def researcher_spec(brief: dict[str, Any], lab_research: bool = False) -> AgentSpec:
    """The Editorial Researcher with the owner's output limit and the length instruction that goes with it, and with
    web_search and official_site when the owner switched web search on (D-191)."""
    spec = get_agent("researcher")
    limit = researcher_max_tokens(brief)
    spec = replace(spec, max_tokens=limit, instructions=f"{spec.instructions}\n\n{length_rule(limit)}", prompt_version=f"{spec.prompt_version}+length")
    if rule := minimum_rule(source_minimum(brief)):
        spec = replace(spec, instructions=f"{spec.instructions}\n\n{rule}", prompt_version=f"{spec.prompt_version}+min")
    if web_search_on(brief):
        spec = replace(spec, tools=(*spec.tools, *(t for t in WEB_TOOLS if t not in spec.tools)), instructions=f"{spec.instructions}\n\n{WEB_RULE}", prompt_version=f"{spec.prompt_version}+web")
    if lab_research and "lab_research" not in spec.tools:  # D-232: only when the owner switched it on
        spec = replace(spec, tools=(*spec.tools, "lab_research"), instructions=f"{spec.instructions}\n\n{LAB_RESEARCH_RULE}", prompt_version=f"{spec.prompt_version}+lab")
    return spec


def search_text(search: dict[str, Any], seo_intel: list[dict[str, Any]]) -> str:
    """Stored search data as short lines of text for the researcher (data, not instructions)."""
    lines: list[str] = []
    for q in (search.get("gsc") or [])[:10]:
        if isinstance(q, dict):
            lines.append(f"Search Console query “{_str(q.get('query'), 120)}”: {q.get('impressions', 0)} impressions, {q.get('clicks', 0)} clicks, position {q.get('position', '?')}")
    for m in (search.get("keywordMetrics") or [])[:10]:
        if isinstance(m, dict):
            lines.append(f"Keyword “{_str(m.get('query'), 120)}”: volume {m.get('searchVolume')}, difficulty {m.get('keywordDifficulty')}, intent {m.get('intent') or 'unknown'} (DataForSEO, {_str(m.get('fetchedAt'), 10)})")
    serp = search.get("serp") or {}
    if serp:
        lines.append(f"Google results for “{_str(serp.get('keyword'), 120)}” on {serp.get('checkedOn')}" + (" (with an AI overview)" if serp.get("aiOverview") else "") + ":")
        # D-358: the other results-page features, so the brief can plan for a featured snippet or the questions people ask.
        feats = [_str(f, 40) for f in serp.get("features") or [] if isinstance(f, str)][:12]
        if feats:
            mine = {f for f in serp.get("ownedFeatures") or [] if isinstance(f, str)}
            lines.append("  Results-page features: " + ", ".join(f.replace("_", " ") + (" (links to this site)" if f in mine else "") for f in feats))
        for r in (serp.get("top") or [])[:10]:
            if isinstance(r, dict):
                lines.append(f"  {r.get('position')}. {_str(r.get('domain'), 80)} {_str(r.get('title'), 160)}")
    for c in seo_intel[:6]:
        lines.append(f"Knowledge base ({_str(c.get('type'), 40) or 'seo_intel'}): {_str(c.get('excerpt'), 400)}")
    return "\n".join(lines)[:6000]


def time_sensitive(brief: dict[str, Any]) -> bool:
    return str(brief.get("collection") or "") == "news" or bool(brief.get("timeSensitive"))


def seed_retrievals(given: list[a.GivenSource]) -> Retrievals:
    """The ledger a researcher's run starts with: the text the flow already retrieved for it (moks-rag passages of this
    site's articles). A given source with no text (a topic's URL, a search result) is only a lead until it is read."""
    r = Retrievals()
    for g in given:
        if g.excerpt.strip() and g.kind == "site":
            r.add(g.url, g.excerpt, title=g.title, via="rag")
    return r


def fact_claims(out: a.ResearcherOutput) -> list[ClaimInput]:
    """Each fact with the sources it cites and the words it quotes from each (Phase 07)."""
    claims: list[ClaimInput] = []
    for i, f in enumerate(out.facts, 1):
        if not f.claim.strip():
            continue
        quotes = {url_key(q.source_url): q.quote for q in f.quotes if url_key(q.source_url)}
        srcs: list[tuple[str, str]] = []
        if f.source_url:
            srcs.append((f.source_url, f.evidence or quotes.get(url_key(f.source_url), "")))
        for u in [*f.more_source_urls, *(q.source_url for q in f.quotes)]:
            if url_key(u) and url_key(u) not in {url_key(x) for x, _ in srcs}:
                srcs.append((u, quotes.get(url_key(u), "")))
        claims.append(ClaimInput(i, f.claim, srcs))
    return claims


def evidence_assessment(
    out: a.ResearcherOutput, retrievals: Retrievals, settings: Any, brief: dict[str, Any], given: list[a.GivenSource], *, now: datetime | None = None
) -> dict[str, Any]:
    """Phase 07: which facts the retrieved text supports, with the sources' tier, version, retrieval time and freshness
    (app/research_evidence.py). Kept in the flow state, so a restart between research and store keeps it."""
    published = {url_key(g.url): g.published_at for g in given if g.published_at}
    published |= {url_key(x.url): x.published_at for x in out.sources if x.published_at and url_key(x.url)}
    official = tuple(getattr(settings, "docs_allowlist", ()) or ()) + tuple(sorted(retrievals.official_hosts))
    rules = brief.get("researchRules") or {}
    return assess(
        fact_claims(out),
        retrievals,
        official_hosts=official,
        published=published,
        time_sensitive=time_sensitive(brief),
        now=now,
        product=product_words(str(brief.get("title") or ""), str(brief.get("targetKeyword") or "")),
        weights=credibility_weights(rules.get("credibilityWeights")),
        minimum=min_credibility(rules.get("minCredibility")),
    )


def credibility_line(c: dict[str, Any]) -> str:
    """KAN-172: the run log's words for the sources' credibility scores."""
    if not c.get("sources"):
        return ""
    below = int(c.get("belowMinimum") or 0)
    return f"; source credibility {c['min']} to {c['max']} (median {c['median']})" + (
        f", {count(below, 'source')} below the minimum of {c['minimum']}" if below else ""
    )


def docs_unread(model: dict[str, Any]) -> list[str]:
    """The documentation pages the researcher could not read, when it read none at all (KAN-57); else nothing."""
    failed = [str(u) for u in model.get("docs_failed") or []]
    return failed if failed and not int(model.get("docs_read") or 0) else []


def brief_body(
    state: ContentResearchState,
    out: a.ResearcherOutput | None,
    *,
    error: str | None,
    model: dict[str, Any],
    given: list[a.GivenSource],
    evidence: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """The research brief the web app stores (POST /editorial/research), from the researcher's output.

    Sources get ids (s1, s2, …); a fact's source that the agent did not list under sources is added with what the fact
    or the given source says about it.

    Phase 07: a fact is a verified claim only when `evidence` (evidence_assessment) found the text of a source this run
    retrieved supporting it. A URL alone, or a quote the page does not contain, leaves it unverified ("support" says
    why); its sourceIds are then the sources it cited, kept for an editor to inspect. A verified claim's sourceIds are
    the sources that support it, the highest-priority source first. Sources carry their tier, the version their page
    documents, when they were retrieved and whether they are stale; `details` holds the research questions, audience,
    the evidence records (e1, e2, …) and the freshness warnings.

    KAN-57: when the researcher tried official documentation and not one page could be read (each failed with a
    timeout, 429 or 5xx after the tool's own retry), the brief is insufficient, not complete: its facts then rest on the
    site's own articles alone, and the writer drops every claim the docs would have backed."""
    b = state.brief
    by_url: dict[str, dict[str, Any]] = {}
    given_by_url = {g.url: g for g in given}

    def source_id(url: str, title: str = "", **kw: Any) -> str | None:
        u = url.strip().split("#", 1)[0]
        if u.startswith("/"):
            u = u.rstrip("/") or u
        if not u or not (_is_url(u) or u.startswith("/")):
            return None
        key = u.rstrip("/")  # one source however the agent wrote its trailing slash
        if key in by_url:
            return str(by_url[key]["id"])
        if key not in by_url:
            g = given_by_url.get(u) or given_by_url.get(key) or given_by_url.get(key + "/")
            kind = "site" if u.startswith("/") else (g.kind if g else kw.get("kind") or "other")
            by_url[key] = {
                "id": f"s{len(by_url) + 1}",
                "url": u,
                "title": _str(title or (g.title if g else ""), 300),
                "publisher": _str(kw.get("publisher") or (g.publisher if g else "") or ("This site" if u.startswith("/") else _host(u)), 200),
                "publishedAt": _str(kw.get("published_at") or (g.published_at if g else ""), 40) or None,
                "reliability": kw.get("reliability") or ("high" if kind in ("site", "official_docs") else "medium" if kind == "topic_source" else "low"),
                "kind": kind if kind in a.SOURCE_KINDS else "other",
                "note": _str(kw.get("note"), 500),
            }
        return str(by_url[key]["id"])

    claims: list[dict[str, Any]] = []
    findings: list[dict[str, Any]] = []
    conflicts: list[dict[str, Any]] = []
    ev = evidence or {}
    assessed = {int(c["index"]): c for c in ev.get("claims") or []}
    disagree = {int(d["claimIndex"]): str(d.get("detail") or "") for d in reversed(ev.get("conflicts") or []) if d.get("claimIndex")}
    records = {str(r["id"]): r for r in ev.get("records") or []}
    if out is not None:
        for src in out.sources:
            source_id(src.url, src.title, publisher=src.publisher, published_at=src.published_at, reliability=src.reliability, kind=src.kind, note=src.note)
        for i, f in enumerate(out.facts, 1):
            if not f.claim.strip():
                continue
            cited = [
                x
                for x in (
                    source_id(f.source_url, f.source_title) if f.source_url else None,
                    *(source_id(u) for u in f.more_source_urls),
                    *(source_id(q.source_url) for q in f.quotes),
                )
                if x
            ]
            cited = list(dict.fromkeys(cited))
            got = assessed.get(i) or {}
            support = str(got.get("support") or ("not_retrieved" if cited else "no_source"))
            ok = support == SUPPORTED
            supporting = list(dict.fromkeys(x for x in (source_id(u) for u in got.get("supportingUrls") or []) if x)) if ok else []
            evidence_ids = [str(e) for e in got.get("evidenceIds") or []]
            excerpt = next(
                (str(records[e]["excerpt"]) for e in evidence_ids if e in records and records[e].get("status") == SUPPORTED and records[e].get("excerpt")), ""
            )
            claims.append(
                {
                    "id": f"c{i}",
                    "claim": _str(f.claim, 1000),
                    "evidence": _str(excerpt or f.evidence, 1500),
                    "sourceIds": supporting or cited,
                    "citedSourceIds": cited,
                    "verified": ok,
                    "support": support,
                    "evidenceIds": evidence_ids[:10],
                    "confidence": f.confidence,
                    "note": _support_note(support, [records[e] for e in evidence_ids if e in records], disagree.get(i, "")),
                }
            )
        for g in out.findings:
            if g.statement.strip():
                findings.append({"statement": _str(g.statement, 1000), "sourceIds": [x for x in (source_id(u) for u in g.source_urls) if x], "confidence": g.confidence})
        # KAN-175: the conflicts the evidence check found between sources first (the writer must resolve them), then the
        # researcher's own, marked model_reported: a model's word is never a resolution.
        for d in ev.get("conflicts") or []:
            sides = [x for x in d.get("sides") or [] if isinstance(x, dict)]
            conflicts.append(
                {
                    "topic": _str(out.facts[int(d["claimIndex"]) - 1].claim if 0 < int(d.get("claimIndex") or 0) <= len(out.facts) else d.get("detail"), 300),
                    "positions": [{"claim": _str(x.get("excerpt"), 600), "sourceIds": [y for y in [source_id(str(x.get("url") or ""))] if y]} for x in sides][:6],
                    "note": _str(d.get("reason"), 500),
                    "origin": "deterministic",
                    "kind": _str(d.get("kind"), 40),
                    "claimId": f"c{d.get('claimIndex')}",
                    "evidenceIds": [str(x.get("evidenceId")) for x in sides if x.get("evidenceId")][:6],
                }
            )
        for c in out.conflicts:
            if c.topic.strip() or c.positions:
                conflicts.append(
                    {
                        "topic": _str(c.topic, 300),
                        "positions": [{"claim": _str(p.claim, 600), "sourceIds": [x for x in [source_id(p.source_url)] if x]} for p in c.positions][:6],
                        "note": _str(c.note, 500),
                        "origin": "model_reported",
                    }
                )
    verified = sum(1 for c in claims if c["verified"])
    sources = enrich_sources(list(by_url.values()), ev)
    if error:
        status = "failed"
    elif verified == 0:
        sourced = sum(1 for c in claims if c["citedSourceIds"])
        why = (
            "no claim in the research has a source."
            if not sourced
            else f"no claim is supported by the text of a source the research read ({count(sourced, 'claim')} cited a source whose text did not say it, or that was never read)."
        )
        status, error = "insufficient", f"{RESEARCH_FAILED_PREFIX} {why}"
    elif (failed := docs_unread(model)):
        status = "insufficient"
        error = (
            f"{RESEARCH_FAILED_PREFIX} no official documentation could be read: {', '.join(failed[:3])}"
            + (f" and {len(failed) - 3} more" if len(failed) > 3 else "")
            + " failed (timeout or server error) even after a retry. Regenerate the draft to research it again."
        )
    else:
        status = "complete"
    search = state.gathered.get("search") or {}
    return {
        "calendarId": state.calendar_id,
        "topicId": ((b.get("topic") or {}).get("candidateId") if isinstance(b.get("topic"), dict) else None) or None,
        "runId": state.id,
        "status": status,
        "topic": _str(b.get("title"), 300),
        "scope": _str(out.scope if out else "", 1000),
        "searchIntent": (out.search_intent if out else "") or _str(b.get("intent"), 40),
        "summary": _str(out.summary if out else "", 3000),
        "findings": findings[: BRIEF_LIMITS["findings"]],
        "claims": claims[: BRIEF_LIMITS["facts"]],
        "sources": sources[: BRIEF_LIMITS["sources"]],
        "conflicts": conflicts[: BRIEF_LIMITS["conflicts"]],
        "gaps": [_str(q, 500) for q in (out.open_questions if out else [])][: BRIEF_LIMITS["open_questions"]],
        "outline": [_str(h, 200) for h in (out.outline if out else [])][: BRIEF_LIMITS["outline"]],
        "internalLinks": [{"path": x.target_path, "title": "", "anchor": _str(x.anchor, 120), "reason": _str(x.reason, 300)} for x in (out.internal_links if out else [])][: BRIEF_LIMITS["internal_links"]],
        "searchData": {
            "keyword": search.get("keyword"),
            "gscQueries": len(search.get("gsc") or []),
            "keywordMetrics": (search.get("keywordMetrics") or [])[:10],
            "serp": {k: (search.get("serp") or {}).get(k) for k in ("keyword", "checkedOn", "aiOverview", "features", "ownedFeatures")} if search.get("serp") else None,
            "notes": (search.get("notes") or [])[:6],
            "rag": state.gathered.get("rag_status"),
            "siteArticles": len(state.gathered.get("site_articles") or []),
            "givenSources": len(given),
        },
        "model": model,
        "error": (error or None) and str(error)[:1000],
        "researchedAt": datetime.now(UTC).isoformat(),
        "details": brief_details(b, out, ev, sources, claims),
    }


SUPPORT_NOTES = {
    "supported": "",
    "contradicted": "A source this run read states the opposite: not verified.",
    "conflicting_sources": "Two sources this run read state this differently: not verified until a person decides which is right.",
    "partial": "The source's text shares part of this claim but not all of it (or not its numbers): not verified.",
    "unsupported": "The text of the cited source does not say this: not verified.",
    "not_retrieved": "The cited source was never read in this run (a URL alone is not evidence): not verified.",
    "no_source": "No source: not verified.",
}
EVIDENCE_RECORDS_MAX = 200


def _support_note(support: str, records: list[dict[str, Any]], disagreement: str = "") -> str:
    """The claim's note: why it is not verified, with the source's words when a source contradicts it (KAN-161) or what
    differs between two sources (KAN-175)."""
    note = SUPPORT_NOTES.get(support, "")
    if support == CONFLICTING:
        reason = f"They differ: {disagreement}." if disagreement else ""
    else:
        reason = next((str(r["conflict"].get("reason") or "") for r in records if r.get("status") == "contradicted" and isinstance(r.get("conflict"), dict)), "")
    return f"{note} {reason}".strip()[:500] if reason else note


def enrich_sources(sources: list[dict[str, Any]], ev: dict[str, Any]) -> list[dict[str, Any]]:
    """Each source with its priority tier, the version its page documents, when this run retrieved it and whether it is
    stale; listed in priority order (official documentation first). The ids stay as assigned."""
    meta = {url_key(str(m["url"])): m for m in ev.get("sources") or [] if isinstance(m, dict) and m.get("url")}
    out = []
    for src in sources:
        m = meta.get(url_key(str(src["url"]))) or {}
        tier = str(m.get("tier") or ("site_article" if str(src["url"]).startswith("/") else "other"))
        extra = {
            "tier": tier,
            "tierRank": TIER_RANK.get(tier, len(TIERS)),
            "version": str(m.get("version") or ""),
            "retrieved": bool(m.get("retrieved")),
            "stale": bool(m.get("stale")),
        }
        if isinstance(m.get("credibility"), dict):
            extra["credibility"] = m["credibility"]  # KAN-172: score, factor points and the hosts that agree
        if m.get("retrievedAt"):
            extra["accessedAt"] = str(m["retrievedAt"])
        if tier in ("official_docs", "release_notes"):
            extra["reliability"] = "high"
            if src.get("kind") in ("other", "search_result"):
                extra["kind"] = "official_docs"
        out.append({**src, **extra})
    return sorted(out, key=lambda x: x["tierRank"])  # stable: within a tier, the order the research listed them


def brief_details(
    b: dict[str, Any], out: a.ResearcherOutput | None, ev: dict[str, Any], sources: list[dict[str, Any]], claims: list[dict[str, Any]]
) -> dict[str, Any]:
    """Phase 07: the parts of a structured research brief beyond the D-179 columns (stored in seo_editorial_research.
    details): research questions, audience, the evidence records with their excerpts, and freshness warnings."""
    by_url = {url_key(str(x["url"])): str(x["id"]) for x in sources}
    records = []
    for r in (ev.get("records") or [])[:EVIDENCE_RECORDS_MAX]:
        records.append(
            {
                "id": str(r["id"]),
                "claimId": f"c{r['claimIndex']}",
                "sourceId": by_url.get(url_key(str(r["url"]))),
                "url": str(r["url"])[:2000],
                "status": str(r["status"]),
                "excerpt": _str(r.get("excerpt"), 600),
                "score": r.get("score"),
                "method": r.get("method") or "",
                "retrievedAt": r.get("retrievedAt"),
                "version": r.get("version") or "",
                **({"versionMismatch": _str(r["versionMismatch"], 200)} if r.get("versionMismatch") else {}),
                **({"duplicateOf": r["duplicateOf"]} if r.get("duplicateOf") else {}),
            }
        )
    questions = [*(out.research_questions if out else []), *(q for q in b.get("questions") or [] if isinstance(q, str))]
    stale = [{"sourceId": str(x["id"]), "url": str(x["url"]), "publishedAt": x.get("publishedAt")} for x in sources if x.get("stale")]
    mismatches = [{"claimId": r["claimId"], "sourceId": r["sourceId"], "note": r["versionMismatch"]} for r in records if r.get("versionMismatch")]
    return {
        "version": 1,
        "audience": _str(b.get("audience"), 300),
        "researchQuestions": list(dict.fromkeys(_str(q, 300) for q in questions if str(q).strip()))[:20],
        "sourcePriority": list(TIERS),
        "evidence": records,
        "evidenceSummary": {**(ev.get("summary") or {}), "verified": sum(1 for c in claims if c["verified"])} if ev else {"assessed": False},
        "freshness": {
            "staleSources": stale[:30],
            "versionMismatches": mismatches[:30],
            "mixedVersions": mixed_versions(sources)[:10],
            "staleAfterMonths": (ev.get("summary") or {}).get("staleAfterMonths"),
        },
        "assessedAt": ev.get("assessedAt"),
    }


@persist(INSTANCE_ONLY)
class ContentResearchFlow(SeoFlow[ContentResearchState]):
    FLOW: ClassVar[str] = "content_research_agent_flow"

    @start()
    async def load(self) -> None:
        async with self.step("load") as rec:
            s, web = self.state, self.deps.web
            await self.retry(lambda: web.set_draft_status(s.draft_id, "generating", None))
            b = await self.retry(lambda: web.calendar_brief(s.calendar_id))
            s.brief = {k: v for k, v in b.items() if k not in ("examples", "currentDraft", "styleGuide")}
            s.article_id = b.get("postId") or s.article_id
            s.gathered["style_guide"] = str(b.get("styleGuide") or "")  # sent to seo_intel in gather, then dropped
            rec.detail.update({"title": _str(b.get("title"), 120), "sources": len(b.get("sources") or []), "outline": len(b.get("outline") or []), "feedback": bool(s.feedback)})
            if s.notes and not s.feedback:
                # KAN-141: no draft to revise; the person's comments lead the brief's notes (the researcher reads 2,000).
                s.brief["notes"] = "\n\n".join(x for x in (s.notes.strip(), str(s.brief.get("notes") or "").strip()) if x)
                log.info(f"A fresh run: there is no draft yet, so the person's comments ({len(s.notes):,} characters) go to the researcher as notes", extra={"event": "research_notes", RUN_ONLY: {"notes": s.notes[:2000]}})
            if s.feedback:
                log.info(f"A revision: the person's feedback ({len(s.feedback):,} characters) is researched and passed on to draft_topic_flow, which revises the current draft", extra={"event": "research_feedback", RUN_ONLY: {"feedback": s.feedback[:2000]}})
            log.info(f"Researching “{_str(b.get('title'), 200)}”: {count(len(b.get('sources') or []), 'source')} from the topic, {count(len(b.get('outline') or []), 'planned heading')}", extra={"event": "research_brief_loaded", "calendar_id": s.calendar_id})
            # KAN-177: the brief as the web app served it (before the notes above were added), the person's feedback and
            # notes, and whether Lab research is on: the research checkpoint's key.
            s.inputs_hash = research_inputs_hash(b, s.feedback, s.notes, lab_research=lab_research_on(self.deps.settings))
            rec.detail["resume"] = s.resume

    @router(load)
    def after_load(self) -> str:
        return "to_reuse" if self.state.resume else "to_gather"

    @listen("to_reuse")
    async def reuse_research(self) -> None:
        """KAN-177 (D-391): "Resume from failed stage". The item's complete brief for exactly these inputs is used as it
        is: no gathering, no researcher, no model spend. Anything else (no checkpoint, changed inputs, the brief no longer
        complete, the web app could not answer) researches again as a normal run."""
        async with self.step("reuse_research") as rec:
            s = self.state
            try:
                r = await self.retry(lambda: self.deps.web.reuse_checkpoint(s.calendar_id, {"stage": RESEARCH_STAGE, "inputsHash": s.inputs_hash, "runId": str(s.id)}))
            except WebAppError as e:  # an older web app (no route yet) or a refusal: research as before
                r = {"reused": False, "reason": "unavailable", "error": f"{e.status}: {str(e)[:200]}"}
            reused = bool(r.get("reused")) and bool(r.get("researchId"))
            reason = None if reused else (str(r.get("reason")) if r.get("reason") in REASONS else "no_checkpoint")
            s.checkpoint = {"stage": RESEARCH_STAGE, "reused": reused, **({"reason": reason} if reason else {"research_id": r.get("researchId"), "from_run": r.get("runId")})}
            metrics.STAGE_CHECKPOINTS.labels(flow=metrics.flow_label(self.FLOW), stage=RESEARCH_STAGE, result="reused" if reused else str(reason)).inc()
            rec.detail.update({"reused": reused, **({"reason": reason} if reason else {"research_id": r.get("researchId")})})
            if reused:
                s.result = {"research_id": r.get("researchId"), "status": "complete", "reused": True, "claims": r.get("claims"), "verified": r.get("verified"), "sources": r.get("sources")}
                log.info(
                    f"Resumed from the failed stage: research brief {r.get('researchId')} (run {r.get('runId') or 'unknown'}) has exactly these inputs, so it is used again with no new research or model call",
                    extra={"event": "research_reused", "research_id": r.get("researchId"), "inputs_hash": s.inputs_hash},
                )
            else:
                words = {
                    "no_checkpoint": "this item has no complete research to resume from",
                    "inputs_changed": "the brief, the feedback or the notes changed since the last complete research, so it is not reused",
                    "brief_not_complete": "the last complete research is no longer complete",
                    "unavailable": "the web app could not look the research up",
                }
                log.info(f"Researching again: {words[str(reason)]}", extra={"event": "research_not_reused", "reason": reason})

    @router(reuse_research)
    def after_reuse(self) -> str:
        return "to_done" if self.state.checkpoint.get("reused") else "to_gather"

    @listen("to_gather")
    async def gather(self) -> None:
        async with self.step("gather") as rec:
            s, extra, st, web = self.state, self.deps.extra, self.deps.settings, self.deps.web
            b = s.brief
            keyword = site_context.target_keyword(b)
            rag = extra.get("rag")
            if rag is None:
                s.gathered["rag_status"] = "not_configured"
                log.info("The shared knowledge base (moks-rag) is not configured: the researcher searches the site's own index instead", extra={"event": "research_rag_skipped"})
            else:
                try:
                    exclude = [str(v) for v in (b.get("path"), b.get("url")) if isinstance(v, str) and v]
                    g = await site_context.grounding(rag, b, site_url=st.site_url, exclude=exclude)
                    links = await site_context.internal_links(rag, title=str(b.get("title") or ""), headings=[str(h) for h in (b.get("outline") or []) if isinstance(h, str)], site_url=st.site_url, exclude=exclude)
                    s.gathered.update({"rag_status": "ok", "seo_intel": g["seo_intel"], "site_articles": g["site_articles"], "internal_links": [x.out() for x in links]})
                except Exception as e:  # moks-rag down or refused: research without it
                    s.gathered["rag_status"] = f"failed: {type(e).__name__}: {str(e)[:200]}"
                    log.warning(f"moks-rag failed ({s.gathered['rag_status']}): the researcher works without the knowledge base", extra={"event": "research_rag_failed"})
            style = s.gathered.pop("style_guide", "")
            if rag is not None and style.strip() and extra.get("rag_docs") is not None:
                # The site's style guide stays current in seo_intel (new_article_flow did this until D-197). Best effort.
                try:
                    rec.detail["style_guide_sent"] = sent = await seo_intel.put_if_changed(rag, extra["rag_docs"], seo_intel.site_style_guide_doc(style, st.site_url))
                    log.info("Site style guide sent to seo_intel (it changed)" if sent else "Site style guide unchanged in seo_intel", extra={"event": "style_guide"})
                except Exception as e:
                    rec.detail["style_guide_error"] = f"{type(e).__name__}: {str(e)[:200]}"
                    log.warning(f"Site style guide not sent to seo_intel: {rec.detail['style_guide_error']}", extra={"event": "style_guide_failed"})
            try:
                queries = [str(q) for q in (b.get("secondaryKeywords") or b.get("supportingQueries") or []) if isinstance(q, str)][:20]
                s.gathered["search"] = await self.retry(lambda: web.research_search({"calendarId": s.calendar_id, "keyword": keyword, "queries": queries}))
            except Exception as e:  # stored search data is a help, never a requirement
                s.gathered["search"] = {"keyword": keyword, "notes": [f"Search data not read: {type(e).__name__}: {str(e)[:200]}"]}
            search = s.gathered["search"]
            rec.detail.update({"rag": s.gathered["rag_status"], "site_articles": len(s.gathered.get("site_articles") or []), "link_candidates": len(s.gathered.get("internal_links") or []), "gsc_queries": len(search.get("gsc") or []), "keyword_metrics": len(search.get("keywordMetrics") or []), "serp": bool(search.get("serp"))})
            log.info(
                f"Gathered for “{keyword}”: {count(len(s.gathered.get('site_articles') or []), 'related site article')} and {count(len(s.gathered.get('seo_intel') or []), 'knowledge passage')} from moks-rag, "
                f"{count(len(search.get('gsc') or []), 'Search Console query', 'Search Console queries')}, {count(len(search.get('keywordMetrics') or []), 'stored keyword metric')}"
                + (", stored Google results" if search.get("serp") else ""),
                extra={"event": "research_gathered", RUN_ONLY: {"notes": search.get("notes")}},
            )

    @listen(gather)
    async def research(self) -> None:
        async with self.step("research") as rec:
            s, d = self.state, self.deps
            inp = researcher_input(s.brief, s.gathered, s.feedback)
            s.gathered["given"] = [g.model_dump() for g in inp.given_sources]
            runner = d.extra.get("run_agent") or run_agent
            lab_on = lab_research_on(d.settings)
            spec = researcher_spec(s.brief, lab_research=lab_on)
            rec.detail["max_tokens"] = spec.max_tokens
            rec.detail["lab_research"] = lab_on

            lab_spend: list[tuple[float, int]] = []  # G-AI-3: each lab research run's cost and tokens, for the run's total

            async def ask_lab(question: str) -> dict[str, Any]:
                r = await (d.extra.get("lab_research") or call_lab_research)(d.settings, question, str(s.id), str(s.id)[:12])
                usd, used = research_cost(r)
                lab_spend.append((usd, sum(used.values())))
                return r

            def add_lab_spend() -> None:
                usd, tokens = sum(c for c, _ in lab_spend), sum(t for _, t in lab_spend)
                s.add_cost(usd, tokens)
                if lab_spend:
                    rec.detail["lab_research_runs"] = len(lab_spend)
                    rec.detail["lab_research_cost_usd"] = round(usd, 6)
                    rec.detail["lab_research_tokens"] = tokens

            reset = LAB_RESEARCH.set(ask_lab if lab_on else None)
            retrievals = seed_retrievals(inp.given_sources)
            reset_sink = RETRIEVAL_SINK.set(retrievals)
            try:
                r = await runner(spec, inp, AgentDeps(d.settings, d.llm, d.web, d.retriever), tags=run_tags(RESEARCH_TAGS, s.brief, s.feedback))
            except AgentBudgetExceeded as e:
                s.add_cost(e.metadata.cost_usd, e.metadata.total_tokens)
                s.outcome = "paused_budget"
                s.errors.append(f"budget: {e.detail}")
                log.warning(f"Paused: the LLM budget is reached ({e.detail})", extra={"event": "research_budget"})
                return
            finally:
                LAB_RESEARCH.reset(reset)
                RETRIEVAL_SINK.reset(reset_sink)
                add_lab_spend()
            m = r.metadata
            s.add_cost(m.cost_usd, m.total_tokens)
            s.agent = {"agent": m.agent_ref, "model_alias": m.model_alias, "models": m.models, "prompt_version": m.prompt_version, "execution_id": m.execution_id, "attempts": m.attempts, "tokens": m.total_tokens, "cost_usd": m.cost_usd, "tool_calls": len(m.tool_calls), "skills": list(getattr(m, "skills", []) or []), "docs_read": int(getattr(m, "docs_read", 0) or 0), "docs_failed": list(getattr(m, "docs_failed", []) or [])}
            o = r.output
            if not r.ok or not isinstance(o, a.ResearcherOutput):
                code = r.error.code if r.error else "internal"
                # A truncated brief is a failure, never stored in part; the reason says where its limit is set.
                hint = f" (the researcher output limit is {spec.max_tokens:,} tokens: raise it in Editorial → Settings → Research & writing → Research checks)" if code == "truncated" else ""
                s.errors.append(f"researcher {code}: {r.error.message if r.error else 'no result'}{hint}"[:500])
                rec.detail.update({"status": "failed", "code": code})
                log.warning(f"The researcher did not finish ({code}): {s.errors[-1]}", extra={"event": "research_agent_failed"})
                return
            s.research = o.model_dump()
            ev = s.gathered["evidence"] = evidence_assessment(o, retrievals, d.settings, s.brief, inp.given_sources)
            es = ev["summary"]
            rec.detail.update(
                {
                    "facts": len(o.facts),
                    "sourced": sum(1 for f in o.facts if f.source_url),
                    "sources": len(o.sources),
                    "conflicts": len(o.conflicts),
                    "gaps": len(o.open_questions),
                    "evidence": {
                        k: es[k]
                        for k in (
                            "supported",
                            "contradicted",
                            "partial",
                            "unsupported",
                            "not_retrieved",
                            "no_source",
                            "retrievedSources",
                            "duplicateEvidenceRate",
                            "staleSources",
                            "versionMismatches",
                        )
                    }
                    | {"sourceConflicts": es.get("sourceConflicts", 0)},
                    "credibility": es.get("credibility") or {},
                }
            )
            log.log(
                logging.INFO if es["supported"] else logging.WARNING,
                f"Evidence check: {es['supported']} of {count(es['claims'], 'fact')} supported by the text of a source this run read"
                + (f", {es['contradicted']} contradicted by a source" if es["contradicted"] else "")
                + (f", {es.get('conflicting_sources', 0)} where the sources disagree" if es.get("conflicting_sources") else "")
                + (f", {es['partial']} partly" if es["partial"] else "")
                + (f", {es['unsupported']} not said by the source cited" if es["unsupported"] else "")
                + (f", {es['not_retrieved']} cited to a source never read" if es["not_retrieved"] else "")
                + (f", {es['no_source']} with no source" if es["no_source"] else "")
                + (f"; {count(es['staleSources'], 'stale source')}" if es["staleSources"] else "")
                + (f"; {count(es['versionMismatches'], 'version mismatch', 'version mismatches')}" if es["versionMismatches"] else "")
                + credibility_line(es.get("credibility") or {}),
                extra={
                    "event": "research_evidence",
                    **{k: es.get(k, 0) for k in ("supported", "contradicted", "conflicting_sources", "partial", "unsupported", "not_retrieved", "no_source", "sourceConflicts")},
                    "credibility": es.get("credibility") or {},
                },
            )
            log.info(
                f"The researcher returned {count(len(o.facts), 'fact')} ({sum(1 for f in o.facts if f.source_url)} with a source), {count(len(o.sources), 'source')}, {count(len(o.conflicts), 'conflict')} and {count(len(o.open_questions), 'open question')}",
                extra={"event": "research_agent_done", RUN_ONLY: {"summary": o.summary[:1000]}},
            )

    @router(research)
    def after_research(self) -> str:
        return "to_paused" if self.state.outcome == "paused_budget" else "to_store"

    @listen("to_store")
    async def store(self) -> None:
        async with self.step("store") as rec:
            s = self.state
            out = a.ResearcherOutput.model_validate(s.research) if s.research else None
            given = [a.GivenSource.model_validate(g) for g in s.gathered.get("given") or []]
            body = brief_body(
                s,
                out,
                error=None if out else (s.errors[-1] if s.errors else "the researcher returned nothing"),
                model=s.agent,
                given=given,
                evidence=s.gathered.get("evidence"),
            )
            if out and s.inputs_hash:  # KAN-177: the web app records a complete brief as the research checkpoint
                body["checkpoint"] = {"inputsHash": s.inputs_hash}
            saved = await self.retry(lambda: self.deps.web.save_research(body))
            if saved.get("status") == "complete" and s.inputs_hash and saved.get("checkpoint"):
                metrics.STAGE_CHECKPOINTS.labels(flow=metrics.flow_label(self.FLOW), stage=RESEARCH_STAGE, result="written").inc()
            s.result = {"research_id": saved.get("researchId"), "status": saved.get("status"), "required": saved.get("required"), "independent": saved.get("independent"), "sources": saved.get("sources"), "claims": saved.get("claims"), "verified": saved.get("verified"), "error": saved.get("error")}
            rec.detail.update({k: v for k, v in s.result.items() if k != "error"})
            dropped = (saved.get("attribution") or {}).get("dropped") or {}
            log.log(
                logging.INFO if saved.get("status") == "complete" else logging.WARNING,
                f"Research brief stored ({saved.get('status')}): {count(int(saved.get('verified') or 0), 'verified claim')} of {saved.get('claims')}, "
                f"{count(int(saved.get('independent') or 0), 'independent source')} (minimum {saved.get('required')})"
                + (f"; {count(len(dropped.get('sources') or []), 'source')} dropped by the web app" if dropped.get("sources") else "")
                + (f". {saved.get('error')}" if saved.get("error") else ""),
                extra={"event": "research_stored", "research_id": saved.get("researchId"), RUN_ONLY: {"dropped": dropped}},
            )

    @router(store)
    def after_store(self) -> str:
        return "to_done" if self.state.result.get("status") == "complete" else "to_stop"

    @listen("to_done")
    async def done(self) -> None:
        async with self.step("done"):
            s = self.state
            s.outcome = "research_complete"
            log.info("Research complete: draft_topic_flow writes the article from this brief", extra={"event": "research_complete", "research_id": s.result.get("research_id")})

    @listen("to_stop")
    async def stopped(self) -> None:
        async with self.step("stopped"):
            s = self.state
            why = str(s.result.get("error") or (s.errors[-1] if s.errors else "the research found nothing to write from"))
            if s.result.get("status") == "insufficient":
                # The item shows "research failed" and nothing is written.
                reason = why if why.startswith(RESEARCH_FAILED_PREFIX) else f"{RESEARCH_FAILED_PREFIX} {why}"
                s.outcome = "research_insufficient"
                hint = "Add sources (or documentation sites, or switch on web search in Research checks) and generate it again"
            else:  # the researcher did not finish (time-out, model error): a failed run, generated again like any other
                reason = f"The research did not finish: {why}"
                s.outcome = "generation_failed"
                hint = "Generate it again"
            await self.retry(lambda: self.deps.web.set_draft_status(s.draft_id, "generation_failed", reason[:1000]))
            s.errors.append(reason[:500])
            log.warning(f"Nothing will be written from this research: {reason}. {hint}", extra={"event": "research_stopped"})

    @listen("to_paused")
    async def paused(self) -> None:
        async with self.step("paused"):
            s = self.state
            await self.retry(lambda: self.deps.web.set_draft_status(s.draft_id, "generation_failed", f"Paused: {s.errors[-1] if s.errors else 'LLM budget reached'}"[:1000]))
