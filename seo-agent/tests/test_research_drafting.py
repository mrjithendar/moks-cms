"""D-179 research-first drafting: content_research_agent_flow → draft_topic_flow → add_images_to_draft_flow.

Mocked vs live, so nobody mistakes a pass here for a live check:
- MOCKED: the web app (FakeWebApp in tests/conftest.py: research briefs, drafts, image plan/settle, validation), moks-rag
  (FakeRag below), LiteLLM (FakeLlm: deterministic model answers) and, in the flow tests, the agents themselves
  (`run_agent` injected through deps.extra, returning fixed structured outputs).
- REAL: the flows, the workflow engine's event triggers that chain them, the runner, the agents' schemas and their
  post-processing, and CrewAI itself in the two structured-output tests (a real CrewAI agent and task with FakeLlm).
- NOT COVERED HERE (live only): real model output quality, real moks-rag answers, real image generation, the web app's
  database (its rules are tested in moks-cms: tests/editorial-research-briefs.test.ts, tests/draft-images.test.ts).
"""

from __future__ import annotations

import asyncio
import json
from typing import Any

import pytest

from app.agents import AgentBudgetExceeded, AgentDeps, AgentError, AgentResult, ExecutionMetadata, run_agent
from app.agents import schemas as a
from app.agents.catalogue import AGENTS, AgentSpec
from app.agents.runner import task_text
from app.flows import CRON_FLOWS, DRAFTING_FLOWS, FLOW_INFO, MCP_KICKOFF_ALLOWLIST, SPECS, check_kickoff
from app.flows.content_research import BRIEF_LIMITS, brief_body, evidence_assessment, researcher_input, researcher_max_tokens, researcher_spec
from app.flows.draft_images import outcome_of
from app.flows.draft_topic import FACT_CHECK_REASONS, check_document, draft_requirements, fact_check_flags, linked_sources, slugify, writer_input
from app.flows.gap_research import merge_gap_facts, unsupported_claims
from app.index import MemoryRetriever
from app.llm import BudgetExceeded, FakeLlm, MemorySpendStore, UsageLedger
from app.main import memory_container
from app.moks_rag import RagChunk
from app.research_evidence import RETRIEVAL_SINK, Retrievals
from app.runs import RunError
from app.state import ContentResearchState
from app.workflows.catalogue import DECLARED
from tests.conftest import FakeWebApp, settings

CAL = "33333333-3333-4333-8333-333333333333"
DRAFT = "44444444-4444-4444-8444-444444444444"
POST = "55555555-5555-4555-8555-555555555555"
DOC = "https://cert-manager.io/docs/usage/certificate/"
NEWS = "https://news.example.com/cert-manager-1-16"
INVENTED = "https://invented.example.com/stats"
SITE = "https://jithendar.com"
BODY = "cert-manager renews a certificate before it expires.\n\n## Why rotate\n\nShort-lived certificates limit damage.\n\n## How cert-manager renews\n\nIt renews at two thirds of the lifetime by default.\n\n## Verify\n\nCheck the Certificate's status."
INPUTS = {"calendar_id": CAL, "draft_id": DRAFT, "article_id": POST}
HC = "https://developer.hashicorp.com/terraform/language/backend/s3"
# Phase 07: what the researcher's tools "read" in these tests (the stand-in records it as the real tools do). A claim is
# verified only when this text supports it.
PAGES = {
    DOC: "Certificate resource. The renewBefore field sets when a certificate is renewed: renewBefore defaults to 1/3 of the duration, so cert-manager renews it at two thirds of the duration by default.",
    NEWS: "cert-manager 1.16 is out. Version 1.16 changed renewal logging: each renewal is now logged once.",
    HC: "use_lockfile - (Optional) Whether to use a lockfile for locking the state file. Defaults to false.",
}


def retrieved(pages: dict[str, str] | None = None) -> Retrievals:
    r = Retrievals()
    for url, text in (PAGES if pages is None else pages).items():
        r.add(url, text, via="docs")
    return r


def evidence_for(out: a.ResearcherOutput, pages: dict[str, str] | None = None, brief: dict[str, Any] | None = None) -> dict[str, Any]:
    return evidence_assessment(out, retrieved(pages), settings(), brief or {}, [])


class BriefWeb(FakeWebApp):
    """The fake web app with a planned calendar brief (sources, keyword, collection) like the selection flow writes."""

    async def calendar_brief(self, calendar_id: str) -> dict[str, Any]:
        return {
            "postId": POST,
            "title": "Rotating cert-manager certificates",
            "angle": "What renewal really does",
            "outline": ["Why rotate", "How", "Verify"],
            "targetKeyword": "cert-manager renew",
            "secondaryKeywords": ["cert-manager renewal", "certificate rotation"],
            "collection": "blog",
            "category": "kubernetes",
            "sources": [{"title": "cert-manager 1.16", "url": NEWS, "publisher": "News"}],
            "styleGuide": "STYLE",
            "examples": [{"title": "x"}],
        }


class FakeRag:
    def __init__(self, fail: bool = False):
        self.fail = fail

    async def query_seo(self, query: str, *, top_k: int = 5) -> list[RagChunk]:
        if self.fail:
            raise RuntimeError("moks-rag down")
        return [RagChunk("s1", "seo:1", 0.9, "Readers search for cert-manager renew errors.", {"type": "keyword_cluster", "target_keyword": "cert-manager renew"})]

    async def query_cms(self, query: str, *, top_k: int = 5) -> list[RagChunk]:
        return [RagChunk("c1", "post:1", 0.9, "Issuing certificates with cert-manager and Let's Encrypt.", {"path": "/blog/cert-manager-lets-encrypt", "title": "cert-manager and Let's Encrypt", "status": "published"})]


def research_output(**over: Any) -> a.ResearcherOutput:
    return a.ResearcherOutput(
        **{
            "summary": "cert-manager renews certificates before expiry.",
            "scope": "Renewal and verification; not issuer setup.",
            "search_intent": "informational",
            "facts": [
                a.ResearchFact(claim="cert-manager renews at two thirds of the duration by default", evidence="renewBefore defaults to 1/3 of the duration", source_url=DOC, source_title="Certificate", confidence=0.9),
                a.ResearchFact(claim="Version 1.16 changed renewal logging", source_url=NEWS, more_source_urls=[DOC]),
                a.ResearchFact(claim="Most clusters rotate weekly", source_url=""),
            ],
            "findings": [a.ResearchFinding(statement="Renewal is automatic", source_urls=[DOC])],
            "conflicts": [a.ResearchConflict(topic="Default renewal window", positions=[a.ConflictPosition(claim="1/3 of duration", source_url=DOC), a.ConflictPosition(claim="30 days", source_url=NEWS)], note="Docs win for current versions")],
            "outline": ["Why rotate", "How cert-manager renews", "Verify"],
            "internal_links": [a.InternalLink(target_path="/blog/cert-manager-lets-encrypt", anchor="cert-manager and Let's Encrypt", reason="setup")],
            "open_questions": ["How often clusters rotate in practice"],
            "sources": [a.ResearchSource(url=DOC, title="Certificate resource", publisher="cert-manager", reliability="high", kind="official_docs"), a.ResearchSource(url=NEWS, title="cert-manager 1.16", publisher="News", published_at="2026-11-30", reliability="medium", kind="topic_source")],
            **over,
        }
    )


def writer_output(**over: Any) -> a.WriterOutput:
    return a.WriterOutput(
        **{
            "title": "How cert-manager renews certificates",
            "body_mdx": BODY,
            "summary": "Renewal explained.",
            "seo_title": "cert-manager renew: how certificate renewal works",
            "meta_description": "How cert-manager renew works: when certificates are renewed, what changes in 1.16, and how to verify a renewal in your cluster.",
            "slug": "cert-manager-renew-certificates",
            "focus_keyword": "cert-manager renew",
            "secondary_keywords": ["certificate rotation", "cert-manager renew"],
            "excerpt": "When cert-manager renews a certificate, what decides the moment, and how to check it worked.",
            "og_title": "How cert-manager renews certificates",
            "og_description": "When cert-manager renews a certificate and how to check that it worked in your own cluster.",
            "content_type": "tutorial",
            "category": "kubernetes",
            "tags": ["cert-manager", "tls"],
            "source_references": [a.SourceReference(url=DOC, title="Certificate resource", publisher="cert-manager"), a.SourceReference(url=INVENTED, title="Stats")],
            # An editor note: an unsupported claim would start the gap check (D-205), tested on its own below.
            "needs_fact_check": [{"claim": "No keyword data for this topic", "kind": "editor_note"}],
            **over,
        }
    )


def meta(agent: str) -> ExecutionMetadata:
    return ExecutionMetadata(execution_id=f"exec-{agent}", crew="editorial_intelligence", agent=agent, agent_ref=f"editorial_intelligence.{agent}", model_alias="cms-primary", models=["claude-test"], prompt_version="agents-v2", total_tokens=1000, cost_usd=0.01)


class Agents:
    """`run_agent` stand-in: answers per agent from a queue (an output, an AgentError, or an exception), records inputs."""

    def __init__(self, pages: dict[str, str] | None = None, **answers: list[Any]):
        self.answers = answers
        self.pages = PAGES if pages is None else pages
        self.calls: list[tuple[str, Any, tuple[str, ...]]] = []
        self.specs: list[AgentSpec] = []  # the AgentSpec variants the flows passed (the researcher's output limit)

    async def __call__(self, agent: str | AgentSpec, payload: Any, deps: AgentDeps, *, tags: Any = (), **_kw: Any) -> AgentResult[Any]:
        if isinstance(agent, AgentSpec):
            self.specs.append(agent)
            agent = agent.key
        self.calls.append((agent, payload, tuple(tags)))
        sink = RETRIEVAL_SINK.get()
        if agent == "researcher" and sink is not None:  # what its tools would have read
            for url, text in self.pages.items():
                sink.add(url, text, via="docs")
        nxt = self.answers[agent].pop(0)
        if isinstance(nxt, BaseException):
            raise nxt
        if isinstance(nxt, AgentError):
            return AgentResult(None, "failed", meta(agent), nxt)
        return AgentResult(nxt, "completed", meta(agent))


def container(web: FakeWebApp, agents: Agents, rag: Any = None, **settings_over: Any) -> Any:
    c = memory_container(settings(**settings_over), llm=FakeLlm(UsageLedger(MemorySpendStore())), web=web)
    c.deps.extra["run_agent"] = agents
    if rag is not None:
        c.deps.extra["rag"] = rag
    return c


async def settle_all(c: Any, n: int) -> dict[str, dict[str, Any]]:
    """Wait until `n` runs exist and none is still going (event-started runs included); runs by flow name."""
    async with asyncio.timeout(10):
        while len(c.store.rows) < n or any(r["status"] in ("queued", "running", "retrying") for r in c.store.rows.values()):  # noqa: ASYNC110 - polls rows other tasks write
            await asyncio.sleep(0.01)
        await asyncio.sleep(0.05)  # an event fired by the last end
    return {r["flow_name"]: r for r in c.store.rows.values()}


# --- registration -----------------------------------------------------------------------------------------------------


def test_registered_chained_never_scheduled_and_only_research_from_mcp() -> None:
    names = ("content_research_agent_flow", "draft_topic_flow", "add_images_to_draft_flow")
    # D-197: the MCP kickoff_flow starts a calendar draft with research (it replaced new_article_flow there).
    assert "content_research_agent_flow" in MCP_KICKOFF_ALLOWLIST and not {"draft_topic_flow", "add_images_to_draft_flow"} & MCP_KICKOFF_ALLOWLIST
    for n in names:
        assert n in SPECS and n in FLOW_INFO and n not in CRON_FLOWS
        check_kickoff(n, "manual")
        check_kickoff(n, "event")
        with pytest.raises(RunError):
            check_kickoff(n, "cron")
    assert {"content_research_agent_flow", "draft_topic_flow"} <= set(DRAFTING_FLOWS)  # a review decision cancels them
    assert SPECS["draft_topic_flow"].input_model.model_validate({**INPUTS, "research_id": None}).research_id is None
    with pytest.raises(ValueError):
        SPECS["content_research_agent_flow"].input_model.model_validate({"calendar_id": "x", "draft_id": DRAFT})
    wf = {d.name: d for d in DECLARED}
    assert wf["content_research_agent_flow"].credentials == frozenset({"llm", "rag"})
    assert wf["draft_topic_flow"].credentials == frozenset({"llm"}) and wf["add_images_to_draft_flow"].credentials == frozenset()
    assert not any(wf[n].retry.retryable for n in names)  # model calls and image jobs: never repeated automatically
    to_draft, to_images = wf["draft_topic_flow"].after[0], wf["add_images_to_draft_flow"].after[0]
    assert (to_draft.on, to_images.on) == ("content_research_agent_flow", "draft_topic_flow")
    rid = "66666666-6666-4666-8666-666666666666"
    assert to_draft.inputs({"inputs": INPUTS, "outputs": {"outcome": "research_complete", "result": {"research_id": rid}}}) == {**INPUTS, "research_id": rid}
    assert to_draft.inputs({"inputs": INPUTS, "outputs": {"outcome": "research_insufficient"}}) is None
    # D-197: a revision's feedback goes on to the writer.
    fb = {**INPUTS, "feedback": "Add a troubleshooting section."}
    assert to_draft.inputs({"inputs": fb, "outputs": {"outcome": "research_complete", "result": {"research_id": rid}}}) == {**fb, "research_id": rid}
    assert SPECS["content_research_agent_flow"].input_model.model_validate(fb).feedback == "Add a troubleshooting section."
    with pytest.raises(ValueError):
        SPECS["content_research_agent_flow"].input_model.model_validate({**INPUTS, "feedback": "x" * 2001})
    assert to_images.inputs({"inputs": INPUTS, "outputs": {"outcome": "draft_ready"}}) == INPUTS
    assert to_images.inputs({"inputs": INPUTS, "outputs": {"outcome": "generation_failed"}}) is None


# --- research brief: inputs, attribution, persistence body (pure) ---------------------------------------------------


def test_the_researcher_gets_the_topic_sources_the_knowledge_base_and_search_data_as_given_sources() -> None:
    brief = {"title": "Rotating certs", "sources": [{"url": NEWS, "title": "News"}, {"url": "javascript:alert(1)"}], "targetKeyword": "cert-manager renew", "collection": "news"}
    gathered = {
        "site_articles": [{"path": "/blog/cert-manager-lets-encrypt", "title": "cert-manager and LE", "excerpt": "Issuing certificates"}],
        "internal_links": [{"path": "/blog/cert-manager-lets-encrypt"}],
        "search": {"keyword": "cert-manager renew", "gsc": [{"query": "cert-manager renew", "impressions": 120, "clicks": 3, "position": 8.2}], "serp": {"keyword": "cert-manager renew", "checkedOn": "2026-12-05", "top": [{"position": 1, "domain": "cert-manager.io", "url": DOC, "title": "Certificate"}]}},
    }
    inp = researcher_input(brief, gathered)
    assert [(g.url, g.kind) for g in inp.given_sources] == [(NEWS, "topic_source"), ("/blog/cert-manager-lets-encrypt", "site"), (DOC, "search_result")]  # the javascript: URL never reaches the agent
    assert inp.source_urls == [NEWS] and inp.existing_paths == ["/blog/cert-manager-lets-encrypt"] and inp.time_sensitive is True
    assert "120 impressions" in inp.search_data and "1. cert-manager.io" in inp.search_data


def test_the_brief_body_attributes_every_claim_and_never_verifies_one_without_a_source() -> None:
    st = ContentResearchState(id="run-1", calendar_id=CAL, draft_id=DRAFT, brief={"title": "Rotating certs", "topic": {"candidateId": "77777777-7777-4777-8777-777777777777"}}, gathered={"search": {"keyword": "k", "gsc": [{}], "notes": ["n"]}, "rag_status": "ok"})
    given = [a.GivenSource(url=NEWS, title="cert-manager 1.16", publisher="News", kind="topic_source")]
    out = research_output()
    b = brief_body(st, out, error=None, model={"agent": "editorial_intelligence.researcher"}, given=given, evidence=evidence_for(out))
    by_url = {s["url"]: s for s in b["sources"]}
    assert set(by_url) == {DOC, NEWS} and by_url[DOC]["reliability"] == "high" and by_url[NEWS]["publishedAt"] == "2026-11-30"
    c1, c2, c3 = b["claims"]
    assert c1["sourceIds"] == [by_url[DOC]["id"]] and c1["verified"] and c1["support"] == "supported" and c1["evidence"].startswith("renewBefore")
    # Phase 07: cited to two sources, supported by one: the supporting source is the claim's source, both stay cited.
    assert c2["verified"] and c2["sourceIds"] == [by_url[NEWS]["id"]] and set(c2["citedSourceIds"]) == {by_url[NEWS]["id"], by_url[DOC]["id"]}
    assert c3["verified"] is False and c3["sourceIds"] == [] and c3["support"] == "no_source" and "not verified" in c3["note"]
    assert b["status"] == "complete" and b["topicId"] == "77777777-7777-4777-8777-777777777777" and b["runId"] == "run-1"
    assert b["conflicts"][0]["positions"][1]["sourceIds"] == [by_url[NEWS]["id"]] and b["gaps"] == ["How often clusters rotate in practice"]
    assert b["internalLinks"][0]["path"] == "/blog/cert-manager-lets-encrypt" and b["searchIntent"] == "informational" and b["researchedAt"]
    # Nothing sourced: insufficient, never complete. The researcher failing: failed, with why.
    unsourced = brief_body(st, research_output(facts=[a.ResearchFact(claim="x")], sources=[]), error=None, model={}, given=[])
    assert unsourced["status"] == "insufficient" and unsourced["error"].startswith("Research insufficient:")
    assert brief_body(st, None, error="researcher timeout: no answer", model={}, given=[])["status"] == "failed"


def test_a_brief_whose_official_documentation_could_not_be_read_is_insufficient() -> None:
    st = ContentResearchState(id="run-1", calendar_id=CAL, draft_id=DRAFT, brief={"title": "Terraform state"}, gathered={})
    state_page = "https://developer.hashicorp.com/terraform/language/state"
    # KAN-57: the researcher tried the docs, every page failed even after the tool's retry, and it read none.
    b = brief_body(st, research_output(), error=None, model={"docs_read": 0, "docs_failed": [state_page]}, given=[], evidence=evidence_for(research_output()))
    assert b["status"] == "insufficient" and b["error"].startswith("Research insufficient: no official documentation could be read")
    assert state_page in b["error"] and "Regenerate" in b["error"]
    # One page read is enough; a researcher that never tried the docs is not held back either.
    ev = evidence_for(research_output())
    assert brief_body(st, research_output(), error=None, model={"docs_read": 1, "docs_failed": [state_page]}, given=[], evidence=ev)["status"] == "complete"
    assert brief_body(st, research_output(), error=None, model={"docs_read": 0, "docs_failed": []}, given=[], evidence=ev)["status"] == "complete"
    many = brief_body(
        st,
        research_output(),
        error=None,
        model={"docs_failed": [f"https://kubernetes.io/{i}" for i in range(5)]},
        given=[],
        evidence=evidence_for(research_output()),
    )
    assert "and 2 more" in many["error"]


async def test_the_researcher_s_structured_output_on_real_crewai_drops_sources_it_never_had() -> None:
    """Real CrewAI agent + task, FakeLlm answering (mocked model). The invented URL is dropped by post-processing."""
    llm = FakeLlm(UsageLedger(MemorySpendStore()))
    answer = {
        "summary": "s",
        "scope": "renewal only",
        "search_intent": "Informational",
        "facts": [{"claim": "renews at 2/3", "source_url": NEWS, "evidence": "says so"}, {"claim": "invented", "source_url": INVENTED, "more_source_urls": [INVENTED, NEWS]}],
        "findings": [{"statement": "f", "source_urls": [INVENTED, NEWS]}],
        "internal_links": [{"target_path": "/blog/not-given"}, {"target_path": "/blog/cert-manager-lets-encrypt"}],
        "sources": [{"url": NEWS, "reliability": "HIGH", "kind": "news"}, {"url": INVENTED}],
    }
    llm.queue("crew", f"Thought: I now know the final answer\nFinal Answer: {json.dumps(answer)}")
    inp = researcher_input({"title": "Rotating certs", "sources": [{"url": NEWS}]}, {"internal_links": [{"path": "/blog/cert-manager-lets-encrypt"}]})
    r = await run_agent("researcher", inp, AgentDeps(settings(), llm, FakeWebApp(), MemoryRetriever()), tags=("task:research", "task:fact-check"))
    assert r.ok and isinstance(r.output, a.ResearcherOutput) and r.metadata.prompt_version == "agents-v5"
    o = r.output
    assert [s.url for s in o.sources] == [NEWS] and (o.sources[0].reliability, o.sources[0].kind) == ("high", "other")
    assert (o.facts[1].source_url, o.facts[1].more_source_urls) == ("", [NEWS]) and o.findings[0].source_urls == [NEWS]
    assert [x.target_path for x in o.internal_links] == ["/blog/cert-manager-lets-encrypt"] and o.search_intent == "informational"


# --- the draft: writer input and structured output validation (pure) ------------------------------------------------


def stored_brief(**over: Any) -> dict[str, Any]:
    return {
        "id": "66666666-6666-4666-8666-666666666666",
        "status": "complete",
        "summary": "cert-manager renews certificates before expiry.",
        "scope": "Renewal and verification",
        "searchIntent": "informational",
        "claims": [{"id": "c1", "claim": "renews at 2/3", "evidence": "docs", "sourceIds": ["s1"], "verified": True}, {"id": "c2", "claim": "unsourced", "sourceIds": [], "verified": False}],
        "sources": [{"id": "s1", "url": DOC, "title": "Certificate resource", "publisher": "cert-manager"}, {"id": "s2", "url": NEWS, "title": "cert-manager 1.16", "publisher": "News"}],
        "conflicts": [{"topic": "Default window", "note": "docs win"}],
        "gaps": ["rotation frequency"],
        "outline": ["Why rotate", "How cert-manager renews", "Verify"],
        "internalLinks": [{"path": "/blog/cert-manager-lets-encrypt", "anchor": "cert-manager and LE", "reason": "setup"}],
        **over,
    }


def test_the_writer_gets_only_verified_claims_and_the_brief_s_sources() -> None:
    brief = {"title": "Rotating certs", "targetKeyword": "cert-manager renew", "collection": "news", "category": "kubernetes"}
    w = writer_input(brief, stored_brief(), ["meta_description: 20 characters; it must be 50-160"])
    assert [f.claim for f in w.facts] == ["renews at 2/3"] and w.facts[0].source_url == DOC
    assert [s.url for s in w.sources] == [DOC, NEWS] and w.content_types == ["news", "analysis"] and w.categories == ["kubernetes"]
    assert "Where the sources disagree" in w.notes and "rotation frequency" in w.notes and "meta_description: 20 characters" in w.notes
    assert w.outline == ["Why rotate", "How cert-manager renews", "Verify"] and w.internal_links[0].target_path == "/blog/cert-manager-lets-encrypt"


def test_the_writer_gets_the_style_guide_through_its_tool_and_the_official_docs_sites() -> None:
    # D-203: the style guide was stripped from the brief and never reached the writer, so style_guide returned "".
    w = writer_input({"title": "Rotating certs"}, stored_brief(), [], style_guide="Write plainly.", official_docs=("Kubernetes.io", "kubernetes.io", " developer.hashicorp.com "))
    assert w.style_guide == "Write plainly." and w.official_docs == ["kubernetes.io", "developer.hashicorp.com"]
    text = task_text(AGENTS["writer"], w)
    assert "Write plainly." not in text and "developer.hashicorp.com" in text  # the tool serves the guide, not the input block
    assert "author_confirm" in AGENTS["writer"].instructions and AGENTS["writer"].prompt_version == "agents-v8"
    assert "never fold" in AGENTS["writer"].instructions  # KAN-58: each removed claim is an unsupported item


def test_fact_check_items_keep_their_kind_and_get_its_reason() -> None:
    out = writer_output(
        needs_fact_check=[
            "A plain string from an older answer",
            {"claim": "use_lockfile defaults to false", "kind": "unsupported"},
            {"claim": "The S3 example was not run", "kind": "NOT_RUN"},
            {"claim": "'I name it tfplan'", "kind": "author_confirm"},
            {"claim": "No keyword data was given", "kind": "editor_note"},
            {"claim": "Odd kind", "kind": "whatever"},
            {"claim": "   ", "kind": "editor_note"},
        ]
    )
    flags = fact_check_flags(out.needs_fact_check)
    assert [(f["claim"], f["kind"]) for f in flags] == [
        ("A plain string from an older answer", "unsupported"),
        ("use_lockfile defaults to false", "unsupported"),
        ("The S3 example was not run", "not_run"),
        ("'I name it tfplan'", "author_confirm"),
        ("No keyword data was given", "editor_note"),
        ("Odd kind", "unsupported"),
    ]
    assert [f["reason"] for f in flags] == [FACT_CHECK_REASONS[k] for k in ("unsupported", "unsupported", "not_run", "author_confirm", "editor_note", "unsupported")]
    assert len({f["reason"] for f in flags}) == 4 and all(f["severity"] == "warning" for f in flags)
    assert len(fact_check_flags([a.FactCheckItem(claim=f"c{i}") for i in range(30)])) == 20
    # KAN-59: the agent no longer cuts at 300 (mid-word); the web app cuts what it shows at a word, with "…".
    long = "The previous draft's HashiCorp-documentation claims were removed: " + "plan modes and sensitive values " * 40
    assert fact_check_flags([a.FactCheckItem(claim=long)])[0]["claim"] == " ".join(long.split())[:1000]


def test_a_good_draft_passes_with_derived_fields_and_both_topic_versions() -> None:
    brief = {"title": "Rotating cert-manager certificates", "angle": "What renewal does", "targetKeyword": "cert-manager renew", "collection": "blog", "outline": ["Why rotate", "How", "Verify"]}
    doc, problems = check_document(writer_output(og_title="", og_description=""), brief, stored_brief(), site_url=SITE, research_id="66666666-6666-4666-8666-666666666666")
    assert problems == []
    assert doc["flow"] == "draft_topic_flow" and doc["canonical_url"] == f"{SITE}/blog/cert-manager-renew-certificates" and doc["schema_type"] == "BlogPosting"
    assert [r["url"] for r in doc["source_references"]] == [DOC] and doc["sources"] == doc["source_references"]  # the invented one is gone
    assert doc["og_title"] == doc["seo_title"] and doc["og_description"] == doc["meta_description"]  # derived, not invented
    assert doc["secondary_keywords"] == ["certificate rotation"]  # the focus keyword is not repeated
    assert doc["topic"]["original"]["title"] == "Rotating cert-manager certificates" and doc["topic"]["improved"]["title"] == "How cert-manager renews certificates"
    assert doc["topic"]["improved"]["outline"] == ["Why rotate", "How cert-manager renews", "Verify"] and doc["fact_check_flags"][0]["severity"] == "warning"


def test_a_person_s_title_is_kept_as_written_and_the_writer_s_is_only_a_suggestion() -> None:
    # D-280 (KAN-118): the drafting crew may not reword a person's title; the code keeps it whatever the writer returns.
    brief = {"title": "Rotating cert-manager certificates without downtime", "titleFixed": True, "targetKeyword": "cert-manager renew", "collection": "blog"}
    doc, problems = check_document(writer_output(), brief, stored_brief(), site_url=SITE, research_id=None)
    assert problems == []
    assert doc["title"] == "Rotating cert-manager certificates without downtime" and doc["slug"] == "rotating-cert-manager-certificates-without-downtime"
    assert doc["topic"]["improved"]["title"] == doc["title"]
    first = doc["fact_check_flags"][0]
    assert first == {"claim": "Suggested title: How cert-manager renews certificates", "kind": "editor_note", "reason": FACT_CHECK_REASONS["editor_note"], "severity": "warning"}
    # The same title from the writer: no suggestion. Without titleFixed the writer's title is the article's.
    same, _ = check_document(writer_output(title=brief["title"]), brief, stored_brief(), site_url=SITE, research_id=None)
    assert not any(f["claim"].startswith("Suggested title") for f in same["fact_check_flags"])
    free, _ = check_document(writer_output(), {**brief, "titleFixed": False}, stored_brief(), site_url=SITE, research_id=None)
    assert free["title"] == "How cert-manager renews certificates"
    # The writer is told to keep it.
    assert "kept exactly as written" in writer_input(brief, stored_brief(), []).notes


def test_a_source_that_is_one_of_the_site_s_own_articles_becomes_a_full_url() -> None:
    # A brief cites the site's own articles by path; the CMS accepts only http(s) source URLs ("sources.0.url: Invalid URL").
    research = stored_brief()
    research["sources"] = [{"id": "s0", "url": "/blog/cert-manager-lets-encrypt", "title": "cert-manager and Let's Encrypt", "publisher": "This site"}, *research["sources"]]
    out = writer_output(source_references=[a.SourceReference(url="/blog/cert-manager-lets-encrypt", title="cert-manager and Let's Encrypt"), a.SourceReference(url=DOC)])
    doc, problems = check_document(out, {"collection": "blog"}, research, site_url=SITE + "/", research_id=None)
    assert problems == []
    assert [r["url"] for r in doc["source_references"]] == [f"{SITE}/blog/cert-manager-lets-encrypt", DOC]


def test_a_bad_draft_lists_every_problem_and_derives_what_it_can() -> None:
    out = writer_output(title="Short", meta_description="Too short.", slug="Not A Slug!", content_type="news", focus_keyword="vault rotation", excerpt="x", source_references=[])
    doc, problems = check_document(out, {"collection": "blog"}, stored_brief(), site_url=SITE, research_id=None)
    joined = " | ".join(problems)
    assert "title: 5 characters" in joined and "meta_description: 10 characters" in joined and "content_type: “news” is not one of analysis, tutorial, opinion, curated" in joined
    assert "focus_keyword: “vault rotation” appears in neither the title nor the article" in joined
    assert doc["slug"] == "short" and doc["excerpt"] == "Too short."  # the malformed slug and short excerpt are derived, not errors
    news, problems = check_document(writer_output(content_type="news", source_references=[a.SourceReference(url=INVENTED)]), {"collection": "news"}, stored_brief(), site_url=SITE, research_id=None)
    assert news["schema_type"] == "NewsArticle" and any("needs at least one source" in p for p in problems)
    assert slugify("Rotating cert-manager’s Certificates: a Guide") == "rotating-cert-manager-s-certificates-a-guide"


async def test_the_writer_s_structured_output_on_real_crewai_keeps_only_given_sources_and_allowed_types() -> None:
    llm = FakeLlm(UsageLedger(MemorySpendStore()))
    answer = writer_output(content_type="Interview", category="Recipes", tags=["TLS", "tls", " cert-manager "]).model_dump()
    llm.queue("crew", f"Thought: I now know the final answer\nFinal Answer: {json.dumps(answer)}")
    inp = writer_input({"title": "Rotating certs", "collection": "blog", "category": "kubernetes"}, stored_brief(), [])
    r = await run_agent("writer", inp, AgentDeps(settings(), llm, FakeWebApp(), MemoryRetriever()), tags=("task:writing", "task:seo", "task:internal-linking", "task:image"))
    assert r.ok and isinstance(r.output, a.WriterOutput)
    o = r.output
    assert [x.url for x in o.source_references] == [DOC] and (o.content_type, o.category) == ("", "") and o.tags == ["tls", "cert-manager"]
    assert o.seo_title.startswith("cert-manager renew") and o.slug == "cert-manager-renew-certificates"


# --- the chain, end to end (mocked web app, moks-rag and agents; real flows and triggers) ---------------------------


async def test_research_then_draft_then_images_each_started_by_the_one_before() -> None:
    web = BriefWeb(planned_images=[{"id": "i0", "position": 0, "assetType": "featured_image", "placement": "featured", "status": "requested"}, {"id": "i1", "position": 1, "assetType": "technical_diagram", "placement": "inline", "status": "requested", "section": {"heading": "How cert-manager renews"}}])
    web.image_settles = [{"images": [], "pending": 2, "inserted": 0, "failed": 0}]
    agents = Agents(researcher=[research_output()], writer=[writer_output()])
    c = container(web, agents, FakeRag())
    await c.runner.kickoff("content_research_agent_flow", INPUTS, triggered_by="manual")
    runs = await settle_all(c, 3)

    research, draft, images = runs["content_research_agent_flow"], runs["draft_topic_flow"], runs["add_images_to_draft_flow"]
    assert [r["status"] for r in (research, draft, images)] == ["succeeded"] * 3
    assert (research["outputs"]["outcome"], draft["outputs"]["outcome"], images["outputs"]["outcome"]) == ("research_complete", "draft_ready", "images_ready")
    assert draft["triggered_by"] == "event" and draft["trigger_run_id"] == research["run_id"] and images["trigger_run_id"] == draft["run_id"]
    # Research persisted with its sources; the draft written from exactly that brief.
    stored = next(iter(web.research_rows.values()))
    assert stored["status"] == "complete" and stored["calendarId"] == CAL and {s["url"] for s in stored["sources"]} == {DOC, NEWS}
    assert draft["inputs"]["research_id"] == stored["id"] == web.drafts[DRAFT]["researchId"]
    saved = web.drafts[DRAFT]["document"]
    assert saved["research_id"] == stored["id"] and saved["slug"] == "cert-manager-renew-certificates" and [r["url"] for r in saved["source_references"]] == [DOC]
    assert saved["topic"]["original"]["targetKeyword"] == "cert-manager renew" and saved["topic"]["improved"]["focus_keyword"] == "cert-manager renew"
    # The agents got their skills' task tags and only what the research established.
    (r_agent, r_inp, r_tags), (_w_agent, w_inp, w_tags) = agents.calls
    assert (r_agent, r_tags) == ("researcher", ("task:research", "task:fact-check")) and w_tags == ("task:writing", "task:seo", "task:internal-linking", "task:image", "task:architecture", "task:examples", "format:deep_dive")
    assert {g.url for g in r_inp.given_sources} >= {NEWS, "/blog/cert-manager-lets-encrypt"} and "Readers search" in r_inp.search_data
    assert [f.claim for f in w_inp.facts] == ["cert-manager renews at two thirds of the duration by default", "Version 1.16 changed renewal logging"]
    # D-203: the brief's style guide reaches the writer (its style_guide tool), with the official documentation sites.
    assert w_inp.style_guide == "STYLE" and "developer.hashicorp.com" in w_inp.official_docs
    assert saved["fact_check_flags"][0]["kind"] == "editor_note" and saved["fact_check_flags"][0]["reason"] == FACT_CHECK_REASONS["editor_note"]
    # Images: planned once, followed until nothing was pending; nothing published or scheduled anywhere in the chain.
    names = [n for n, _ in web.calls]
    assert names.count("plan_images") == 1 and names.count("settle_images") == 2 and "publish" not in names
    assert images["outputs"]["result"]["inserted"] == 2


class RevisionWeb(BriefWeb):
    """An item whose post already holds a written draft (Improve, Regenerate): the brief carries it as currentDraft."""

    async def calendar_brief(self, calendar_id: str) -> dict[str, Any]:
        return {**(await super().calendar_brief(calendar_id)), "currentDraft": "## Why rotate\n\nCURRENT-DRAFT-MARKER"}


async def test_improve_and_regenerate_research_again_and_revise_the_current_draft() -> None:
    """D-197: Improve (the web app) and Regenerate (the review queue) start content_research_agent_flow with feedback. The
    researcher gets the feedback; draft_topic_flow gets it with the current draft, which the writer revises."""
    web = RevisionWeb()
    agents = Agents(researcher=[research_output()], writer=[writer_output()])
    c = container(web, agents, FakeRag())
    await c.runner.kickoff("content_research_agent_flow", {**INPUTS, "feedback": "Add a troubleshooting section."}, triggered_by="manual")
    runs = await settle_all(c, 3)
    assert runs["draft_topic_flow"]["inputs"]["feedback"] == "Add a troubleshooting section." and runs["draft_topic_flow"]["outputs"]["outcome"] == "draft_ready"
    (_r, r_inp, _), (_w, w_inp, _) = agents.calls
    assert r_inp.feedback == "Add a troubleshooting section."
    assert w_inp.feedback == "Add a troubleshooting section." and "CURRENT-DRAFT-MARKER" in w_inp.current_draft
    assert web.drafts[DRAFT]["kind"] == "new_article" and "publish" not in [n for n, _ in web.calls]


class TaggedWeb(RevisionWeb):
    """An item from Ask the Blog with an intent and three supporting queries: every editorial tag has a value."""

    async def calendar_brief(self, calendar_id: str) -> dict[str, Any]:
        return {**(await super().calendar_brief(calendar_id)), "intent": "troubleshooting", "source": "ask", "calendarSource": "ai", "supportingQueries": ["cert-manager not renewing", "cert-manager renew", "certificate expired"]}


EDITORIAL = ("intent:troubleshooting", "queries:many", "source:ai", "source:ask")


async def test_the_researcher_and_writer_get_the_brief_s_editorial_skill_tags_and_revise_on_improve() -> None:
    """D-284: intent, source (the Calendar's rule, plus ask), queries:many and, with a person's feedback, revise."""
    for feedback, revise in ((None, ()), ("Add a troubleshooting section.", ("revise",))):
        agents = Agents(researcher=[research_output()], writer=[writer_output()])
        c = container(TaggedWeb(), agents, FakeRag())
        await c.runner.kickoff("content_research_agent_flow", {**INPUTS, "feedback": feedback}, triggered_by="manual")
        await settle_all(c, 3)
        (_r, _ri, r_tags), (_w, _wi, w_tags) = agents.calls
        assert r_tags == ("task:research", "task:fact-check", *sorted((*EDITORIAL, *revise)))
        # D-346: the brief's intent makes it a troubleshooting guide: that format's skill kinds and its format tag.
        assert w_tags == ("task:writing", "task:seo", "task:internal-linking", "task:image", "task:troubleshooting", "task:examples", *sorted((*EDITORIAL, *revise)), "format:troubleshooting")


async def test_without_feedback_the_writer_gets_no_current_draft() -> None:
    web = RevisionWeb()
    agents = Agents(researcher=[research_output()], writer=[writer_output()])
    c = container(web, agents, FakeRag())
    await c.runner.kickoff("content_research_agent_flow", INPUTS, triggered_by="manual")
    await settle_all(c, 3)
    (_r, r_inp, _), (_w, w_inp, _) = agents.calls
    assert r_inp.feedback == "" and w_inp.feedback == "" and w_inp.current_draft == ""


async def test_the_review_queue_regenerates_a_new_article_draft_through_research() -> None:
    from app.services import review

    web = RevisionWeb()
    web.draft_kind = "new_article"
    agents = Agents(researcher=[research_output()], writer=[writer_output()])
    c = container(web, agents, FakeRag())
    web.drafts[DRAFT] = {"status": "ready_for_review", "kind": "new_article", "calendarId": CAL, "articleId": POST}
    r = await review.decide(c.runner, web, DRAFT, "regenerate", feedback="Shorter intro.", actor="admin")
    runs = await settle_all(c, 3)
    assert runs["content_research_agent_flow"]["run_id"] == r["run_id"] and runs["content_research_agent_flow"]["inputs"]["feedback"] == "Shorter intro."
    assert agents.calls[1][1].feedback == "Shorter intro." and "CURRENT-DRAFT-MARKER" in agents.calls[1][1].current_draft


async def test_insufficient_research_stops_the_item_and_nothing_is_written() -> None:
    web = BriefWeb(research_min_sources=3)
    agents = Agents(researcher=[research_output()], writer=[])
    c = container(web, agents)
    await c.runner.kickoff("content_research_agent_flow", INPUTS, triggered_by="manual")
    runs = await settle_all(c, 1)
    assert set(runs) == {"content_research_agent_flow"} and runs["content_research_agent_flow"]["outputs"]["outcome"] == "research_insufficient"
    status = [args for n, args in web.calls if n == "status"][-1]
    assert status[1] == "generation_failed" and status[2].startswith("Research insufficient: 2 independent source(s)")
    assert next(iter(web.research_rows.values()))["status"] == "insufficient"  # persisted, so the owner sees why
    run = runs["content_research_agent_flow"]
    assert run["status"] == "failed" and run["error_type"] == "outcome" and run["error"].startswith("Research insufficient")  # G-EV-1


async def test_a_researcher_failure_is_stored_and_the_run_fails_without_research_wording() -> None:
    web = BriefWeb()
    agents = Agents(researcher=[AgentError(code="timeout", message="no answer in 600 s", retryable=True)])
    c = container(web, agents, FakeRag(fail=True))
    await c.runner.kickoff("content_research_agent_flow", INPUTS, triggered_by="manual")
    run = (await settle_all(c, 1))["content_research_agent_flow"]
    assert run["status"] == "failed" and run["outputs"]["outcome"] == "generation_failed"
    stored = next(iter(web.research_rows.values()))
    assert stored["status"] == "failed" and "timeout" in stored["error"] and stored["searchData"]["rag"].startswith("failed: RuntimeError")
    reason = [args for n, args in web.calls if n == "status"][-1][2]
    assert reason.startswith("The research did not finish: researcher timeout")


def test_the_researcher_s_output_limit_is_the_owner_s_when_valid_else_the_catalogue_s() -> None:
    # D-189: Research checks → Researcher output limit, sent in the calendar brief's researchRules.
    assert researcher_max_tokens({}) == 8192 and researcher_max_tokens({"researchRules": {"researcherMaxTokens": None}}) == 8192
    assert researcher_max_tokens({"researchRules": {"researcherMaxTokens": 16000}}) == 16000
    for bad in (100, 70_000, "16000", True, 1.5):
        assert researcher_max_tokens({"researchRules": {"researcherMaxTokens": bad}}) == 8192
    spec = researcher_spec({"researchRules": {"researcherMaxTokens": 12000}})
    assert spec.key == "researcher" and spec.max_tokens == 12000 and spec.prompt_version.endswith("+length")
    # The prompt states the limit and what a stored brief keeps, never a number of its own.
    assert "12,000 output tokens" in spec.instructions and f"at most {BRIEF_LIMITS['facts']} facts" in spec.instructions


async def test_the_flow_runs_the_researcher_with_the_owner_s_limit() -> None:
    class LimitWeb(BriefWeb):
        async def calendar_brief(self, calendar_id: str) -> dict[str, Any]:
            return {**await super().calendar_brief(calendar_id), "researchRules": {"minSources": None, "minSourcesNews": None, "researcherMaxTokens": 20000}}

    agents = Agents(researcher=[research_output()], writer=[writer_output()])
    c = container(LimitWeb(), agents)
    await c.runner.kickoff("content_research_agent_flow", INPUTS, triggered_by="manual")
    await settle_all(c, 2)
    assert agents.specs[0].key == "researcher" and agents.specs[0].max_tokens == 20000


async def test_a_truncated_researcher_fails_the_research_and_says_where_the_limit_is() -> None:
    web = BriefWeb()
    agents = Agents(researcher=[AgentError(code="truncated", message="output cut off at max_tokens=8192")])
    c = container(web, agents)
    await c.runner.kickoff("content_research_agent_flow", INPUTS, triggered_by="manual")
    run = (await settle_all(c, 1))["content_research_agent_flow"]
    assert run["status"] == "failed" and run["outputs"]["outcome"] == "generation_failed"
    stored = next(iter(web.research_rows.values()))  # stored as failed: no claim, no partial brief
    assert stored["status"] == "failed" and stored["claims"] == [] and "Research checks" in stored["error"]
    reason = [args for n, args in web.calls if n == "status"][-1][2]
    assert reason.startswith("The research did not finish: researcher truncated: output cut off at max_tokens=8192") and "8,192 tokens" in reason


async def test_the_budget_pauses_research() -> None:
    web = BriefWeb()
    agents = Agents(researcher=[AgentBudgetExceeded(BudgetExceeded("litellm_team", "team budget used up"), meta("researcher"))])
    c = container(web, agents)
    await c.runner.kickoff("content_research_agent_flow", INPUTS, triggered_by="manual")
    run = (await settle_all(c, 1))["content_research_agent_flow"]
    assert run["status"] == "paused_budget" and not web.research_rows
    assert [args for n, args in web.calls if n == "status"][-1][2].startswith("Paused:")


async def test_a_draft_with_problems_is_written_again_with_them_then_saved() -> None:
    web = BriefWeb()
    await web.save_research({"runId": "r0", "calendarId": CAL, "status": "complete", **{k: v for k, v in stored_brief().items() if k not in ("id", "status")}})
    agents = Agents(writer=[writer_output(meta_description="Too short."), writer_output()])
    c = container(web, agents)
    web.validate_errors = [["body: contains an H1 (the title is the H1)"]]  # the web app refuses the second one once…
    agents.answers["writer"].append(writer_output())  # …and the third attempt never comes: two attempts only
    await c.runner.kickoff("draft_topic_flow", {**INPUTS, "research_id": None}, triggered_by="manual")
    run = (await settle_all(c, 1))["draft_topic_flow"]
    assert run["outputs"]["outcome"] == "generation_failed" and run["status"] == "failed"
    first, second = (p for _, p, _ in agents.calls)
    assert "Fix these problems" not in first.notes and "meta_description: 10 characters" in second.notes
    assert [args for n, args in web.calls if n == "status"][-1][2].startswith("The draft did not pass its checks: body: contains an H1")
    assert DRAFT not in web.drafts or "document" not in web.drafts[DRAFT]  # nothing saved


async def test_one_retry_fixes_the_draft() -> None:
    web = BriefWeb()
    await web.save_research({"runId": "r0", "calendarId": CAL, "status": "complete", **{k: v for k, v in stored_brief().items() if k not in ("id", "status")}})
    agents = Agents(writer=[writer_output(slug="", title="x"), writer_output()])
    c = container(web, agents)
    await c.runner.kickoff("draft_topic_flow", {**INPUTS, "research_id": None}, triggered_by="manual")
    runs = await settle_all(c, 2)  # the saved draft starts add_images_to_draft_flow
    assert runs["draft_topic_flow"]["outputs"]["outcome"] == "draft_ready" and runs["draft_topic_flow"]["outputs"]["result"]["attempts"] == 2
    assert web.drafts[DRAFT]["document"]["title"] == "How cert-manager renews certificates" and runs["add_images_to_draft_flow"]["status"] == "succeeded"


# --- gap check (D-205, KAN-53) -----------------------------------------------------------------------------------------


def unsupported_draft(**over: Any) -> a.WriterOutput:
    return writer_output(needs_fact_check=[{"claim": "use_lockfile defaults to false", "kind": "unsupported"}, {"claim": "'I name it tfplan'", "kind": "author_confirm"}], **over)


def gap_answer(**over: Any) -> a.ResearcherOutput:
    return a.ResearcherOutput(
        **{
            "facts": [
                a.ResearchFact(claim="use_lockfile defaults to false", evidence="Defaults to false.", source_url=HC, source_title="Backend Type: s3", confidence=0.9),
                a.ResearchFact(claim="An unsourced guess", source_url=""),
                a.ResearchFact(claim="Renews at  2/3", source_url=DOC),  # the brief has it (case and spaces aside)
            ],
            "sources": [a.ResearchSource(url=HC, title="Backend Type: s3", publisher="HashiCorp", reliability="high", kind="official_docs")],
            "open_questions": ["Whether dynamodb_table is removed in 1.12"],
            **over,
        }
    )


async def stored_web() -> BriefWeb:
    web = BriefWeb()
    await web.save_research({"runId": "r0", "calendarId": CAL, "status": "complete", **{k: v for k, v in stored_brief().items() if k not in ("id", "status")}})
    return web


async def test_the_gap_check_sources_the_writer_s_unsupported_claims_and_the_writer_writes_again() -> None:
    web = await stored_web()
    first_brief = next(iter(web.research_rows.values()))["id"]
    agents = Agents(writer=[unsupported_draft(), writer_output()], researcher=[gap_answer()])
    c = container(web, agents)
    await c.runner.kickoff("draft_topic_flow", {**INPUTS, "research_id": None}, triggered_by="manual")
    runs = await settle_all(c, 2)
    run = runs["draft_topic_flow"]
    assert run["outputs"]["outcome"] == "draft_ready" and run["outputs"]["result"]["attempts"] == 2
    # The researcher was asked only about the unsupported claim, with the brief's sources, in gap-check mode.
    (_w1, w1, _), (r_agent, r_inp, r_tags), (_w2, w2, _) = agents.calls
    assert r_agent == "researcher" and r_tags == ("task:research", "task:fact-check")
    assert r_inp.questions == ["use_lockfile defaults to false"] and "Gap check" in r_inp.notes and DOC in {g.url for g in r_inp.given_sources}
    # A new brief of the item, stored under this run: the sourced fact added once, the unsourced one and the repeat not.
    gap = web.research_rows[run["run_id"]]  # stored under this draft run's id, so a new brief of the item
    added = [x for x in gap["claims"] if x["id"].startswith("gc")]
    assert [x["claim"] for x in added] == ["use_lockfile defaults to false"] and added[0]["verified"] is True
    assert {x["url"] for x in gap["sources"] if x["id"] in added[0]["sourceIds"]} == {HC} and len(gap["claims"]) == len(stored_brief()["claims"]) + 1
    assert "Whether dynamodb_table is removed in 1.12" in gap["gaps"] and gap["searchData"]["gapCheck"] == {"from": first_brief, "added": 1}
    # The writer wrote again from it; the draft points at the new brief and can cite the documentation page.
    assert "use_lockfile defaults to false" in [f.claim for f in w2.facts] and HC in [x.url for x in w2.sources]
    assert "use_lockfile defaults to false" not in [f.claim for f in w1.facts]
    assert web.drafts[DRAFT]["document"]["research_id"] == gap["id"] != first_brief


async def test_a_gap_check_that_sources_nothing_keeps_the_first_draft_with_its_flags() -> None:
    web = await stored_web()
    agents = Agents(writer=[unsupported_draft()], researcher=[gap_answer(facts=[a.ResearchFact(claim="An unsourced guess")], sources=[])])
    c = container(web, agents)
    await c.runner.kickoff("draft_topic_flow", {**INPUTS, "research_id": None}, triggered_by="manual")
    run = (await settle_all(c, 2))["draft_topic_flow"]
    assert run["outputs"]["outcome"] == "draft_ready" and run["outputs"]["result"]["attempts"] == 1
    assert len(web.research_rows) == 1  # nothing stored
    flags = web.drafts[DRAFT]["document"]["fact_check_flags"]
    assert [(f["claim"], f["kind"]) for f in flags] == [("use_lockfile defaults to false", "unsupported"), ("'I name it tfplan'", "author_confirm")]


async def test_the_gap_check_runs_once_and_its_rewrite_is_not_one_of_the_two_attempts() -> None:
    web = await stored_web()
    agents = Agents(writer=[unsupported_draft(meta_description="Too short."), unsupported_draft(meta_description="Too short."), writer_output()], researcher=[gap_answer()])
    c = container(web, agents)
    await c.runner.kickoff("draft_topic_flow", {**INPUTS, "research_id": None}, triggered_by="manual")
    run = (await settle_all(c, 2))["draft_topic_flow"]
    assert run["outputs"]["outcome"] == "draft_ready" and run["outputs"]["result"]["attempts"] == 3
    assert [n for n, _, _ in agents.calls] == ["writer", "researcher", "writer", "writer"]
    # The rewrite after the gap check starts clean; the next one fixes the problems that rewrite had.
    assert "Fix these problems" not in agents.calls[2][1].notes and "meta_description: 10 characters" in agents.calls[3][1].notes


async def test_a_failed_gap_check_lets_the_draft_go_on() -> None:
    web = await stored_web()
    agents = Agents(writer=[unsupported_draft()], researcher=[AgentError(code="timeout", message="slow", retryable=True)])
    c = container(web, agents)
    await c.runner.kickoff("draft_topic_flow", {**INPUTS, "research_id": None}, triggered_by="manual")
    run = (await settle_all(c, 2))["draft_topic_flow"]
    assert run["outputs"]["outcome"] == "draft_ready" and len(web.research_rows) == 1


def test_merge_gap_facts_keeps_the_brief_s_limits_and_never_reuses_a_source_id() -> None:
    research = {**stored_brief(), "id": "b1", "calendarId": CAL, "searchData": {"attribution": {"x": 1}, "keyword": "k"}}
    research["sources"] = [*research["sources"], {"id": "g3", "url": "https://example.org/a", "title": "A"}]
    out = gap_answer()
    body, added = merge_gap_facts(research, out, run_id="run-9", model={"purpose": "gap_check"}, evidence=evidence_for(out))
    ids = [x["id"] for x in body["sources"]]
    assert added == 1 and len(ids) == len(set(ids)) and body["runId"] == "run-9" and body["status"] == "complete"
    assert "attribution" not in body["searchData"] and body["searchData"]["keyword"] == "k"
    full = {**research, "claims": [{"id": f"c{i}", "claim": f"claim {i}", "sourceIds": ["s1"], "verified": True} for i in range(80)]}
    assert merge_gap_facts(full, out, run_id="r", model={}, evidence=evidence_for(out))[1] == 0  # 80 claims: the brief is full
    assert merge_gap_facts(research, out, run_id="r", model={})[1] == 0  # Phase 07: nothing retrieved, nothing added
    assert merge_gap_facts(research, out, run_id="r", model={}, evidence=evidence_for(out, {HC: "use_lockfile enables S3 native locking."}))[1] == 0
    assert unsupported_claims([a.FactCheckItem(claim="x"), a.FactCheckItem(claim=" x "), a.FactCheckItem(claim="y", kind="not_run")]) == ["x"]


async def test_no_complete_brief_means_no_draft() -> None:
    web = BriefWeb()
    agents = Agents(writer=[])
    c = container(web, agents)
    await c.runner.kickoff("draft_topic_flow", {**INPUTS, "research_id": None}, triggered_by="manual")
    run = (await settle_all(c, 1))["draft_topic_flow"]
    assert run["outputs"]["outcome"] == "research_failed" and not agents.calls
    assert run["status"] == "failed" and run["error_type"] == "outcome"  # G-EV-1: run history and metrics see it
    assert [args for n, args in web.calls if n == "status"][-1][2].startswith("Research insufficient: the latest research brief is missing")


async def test_a_failed_cover_is_reported_and_the_run_still_ends() -> None:
    web = BriefWeb(planned_images=[{"id": "i0", "position": 0, "assetType": "featured_image", "placement": "featured", "status": "requested"}])
    web.image_settles = [{"images": [{"id": "i0", "position": 0, "assetType": "featured_image", "status": "failed", "note": "No image model is configured."}], "pending": 0, "inserted": 0, "failed": 1}]
    c = container(web, Agents())
    await c.runner.kickoff("add_images_to_draft_flow", INPUTS, triggered_by="manual")
    run = (await settle_all(c, 1))["add_images_to_draft_flow"]
    assert run["status"] == "failed" and run["outputs"]["outcome"] == "images_failed" and run["outputs"]["result"]["failed"] == 1  # G-EV-1
    assert outcome_of([{"assetType": "featured_image", "status": "inserted"}, {"assetType": "supporting_illustration", "status": "failed"}]) == "images_partial"


async def test_an_article_pushed_from_git_has_its_marked_commands_run_before_its_images() -> None:
    """D-201 (KAN-45): the author wrote it, so no draft_topic_flow ran its lab check; the images flow runs it first."""
    web = BriefWeb(planned_images=[{"id": "i0", "position": 0, "assetType": "featured_image", "placement": "featured", "status": "requested"}])
    web.git_lab_body = '## Check\n\n```bash verify="sandbox"\nsshd -t\n```\n\n```bash verify="sandbox"\nsshd --bad\n```\n'

    async def fake_lab(blk: Any) -> dict[str, Any]:
        if "--bad" in blk.command:
            return {"exit_code": 2, "stdout": "", "stderr": "unknown flag --bad"}
        return {"exit_code": 0, "stdout": "ok", "stderr": ""}

    c = container(web, Agents(), lab_verification_enabled=True)
    c.deps.extra["lab_run"] = fake_lab
    await c.runner.kickoff("add_images_to_draft_flow", INPUTS, triggered_by="manual")
    run = (await settle_all(c, 1))["add_images_to_draft_flow"]
    assert run["status"] == "succeeded" and run["outputs"]["outcome"] == "images_ready"
    names = [n for n, _ in web.calls if n in ("git_lab_source", "git_lab_report", "plan_images")]
    assert names == ["git_lab_source", "git_lab_report", "plan_images"]  # the lab first, then the images
    [report] = web.git_lab_reports
    assert report["draftId"] == DRAFT and 'verify="' not in report["body"]
    assert [f["severity"] for f in report["flags"]] == ["error"] and "unknown flag --bad" in report["flags"][0]["reason"]
    assert report["detail"]["verified"] == 1 and report["detail"]["failed"] == 1
    # KAN-127: the per-block transcript goes with the report, so the Review page shows why block 2 failed.
    assert [(t["block"], t["outcome"], t["exit_code"], t["stderr"]) for t in report["transcript"]] == [(1, "passed", 0, ""), (2, "failed", 2, "unknown flag --bad")]


async def test_a_draft_that_is_not_from_git_has_no_lab_step_in_the_images_flow() -> None:
    web = BriefWeb(planned_images=[{"id": "i0", "position": 0, "assetType": "featured_image", "placement": "featured", "status": "requested"}])
    c = container(web, Agents())
    await c.runner.kickoff("add_images_to_draft_flow", INPUTS, triggered_by="manual")
    run = (await settle_all(c, 1))["add_images_to_draft_flow"]
    assert run["outputs"]["outcome"] == "images_ready" and not web.git_lab_reports
    assert [n for n, _ in web.calls if n.startswith("git_lab")] == ["git_lab_source"]


async def test_paused_with_images_stopped_plans_nothing_and_ends_held() -> None:
    web = BriefWeb(images_held=True)
    c = container(web, Agents())
    await c.runner.kickoff("add_images_to_draft_flow", INPUTS, triggered_by="manual")
    run = (await settle_all(c, 1))["add_images_to_draft_flow"]
    assert run["status"] == "succeeded" and run["outputs"]["outcome"] == "images_held" and run["outputs"]["result"]["held"] is True
    assert [n for n, _ in web.calls if n.endswith("_images")] == ["plan_images"]  # never follows: the tick plans after Resume


async def test_a_pause_during_the_images_stops_following_once_nothing_is_being_made() -> None:
    web = BriefWeb(planned_images=[{"id": "i0", "position": 0, "assetType": "featured_image", "placement": "featured", "status": "requested", "jobId": "j0"}, {"id": "i1", "position": 1, "assetType": "supporting_illustration", "placement": "section", "status": "requested"}])
    web.image_settles = [
        {"images": [{"id": "i0", "position": 0, "assetType": "featured_image", "status": "inserted", "jobId": "j0"}, {"id": "i1", "position": 1, "assetType": "supporting_illustration", "status": "requested", "jobId": None}], "pending": 1, "waiting": 1, "inserted": 1, "failed": 0, "held": True},
    ]
    c = container(web, Agents())
    await c.runner.kickoff("add_images_to_draft_flow", INPUTS, triggered_by="manual")
    run = (await settle_all(c, 1))["add_images_to_draft_flow"]
    assert run["outputs"]["outcome"] == "images_held" and run["outputs"]["result"]["inserted"] == 1
    assert [n for n, _ in web.calls if n == "settle_images"] == ["settle_images"]
    assert outcome_of([{"assetType": "featured_image", "status": "inserted"}], held=True) == "images_ready"


async def test_the_lab_checks_marked_commands_and_a_failed_one_is_an_error_flag_that_keeps_the_item_from_being_scheduled() -> None:
    """The owner's spec (content.txt): draft_topic uses the lab to check facts; a failed check means no scheduling. The
    lab is mocked (deps.extra["lab_run"]); the error flag is what the editorial pipeline's validation stops on."""
    web = BriefWeb()
    await web.save_research({"runId": "r0", "calendarId": CAL, "status": "complete", **{k: v for k, v in stored_brief().items() if k not in ("id", "status")}})
    body = BODY + '\n\n## Check the certificate\n\n```bash verify="sandbox"\nopenssl version\n```\n\n```bash verify="sandbox"\nopenssl x509 --bad\n```\n'
    agents = Agents(writer=[writer_output(body_mdx=body)])
    ran: list[str] = []

    async def lab(blk: Any) -> dict[str, Any]:
        ran.append(blk.command)
        if "--bad" in blk.command:
            return {"exit_code": 1, "stdout": "", "stderr": "unknown option --bad"}
        return {"exit_code": 0, "stdout": "OpenSSL 3.4", "stderr": ""}

    c = container(web, agents, lab_verification_enabled=True)
    c.deps.extra["lab_run"] = lab
    await c.runner.kickoff("draft_topic_flow", {**INPUTS, "research_id": None}, triggered_by="manual")
    run = (await settle_all(c, 1))["draft_topic_flow"]
    assert run["outputs"]["outcome"] == "draft_ready" and ran == ["openssl version", "openssl x509 --bad"]
    (_, inp, _), = agents.calls
    assert 'verify="sandbox"' in inp.notes  # the writer was told how to mark commands for the lab
    saved = web.drafts[DRAFT]["document"]
    assert 'verify="sandbox"' not in saved["body_mdx"]  # the fence attributes are removed once the lab has run
    errors = [f for f in saved["fact_check_flags"] if f["severity"] == "error"]
    assert len(errors) == 1 and errors[0]["claim"] == "openssl x509 --bad" and "unknown option --bad" in errors[0]["reason"]


def test_a_focus_keyword_missing_from_the_text_falls_back_to_a_brief_keyword_the_article_uses() -> None:
    # BuildKit (2026-12-14): a person's title (D-280) cannot carry the writer's keyword, so the draft failed twice.
    out = writer_output(focus_keyword="vault rotation")
    brief = {"collection": "blog", "targetKeyword": "vault rotation", "secondaryKeywords": ["cert-manager"]}
    doc, problems = check_document(out, brief, stored_brief(), site_url=SITE, research_id=None)
    assert not any(p.startswith("focus_keyword") for p in problems)
    assert doc["focus_keyword"] == "cert-manager"  # in the writer's title
    assert any("“vault rotation” is not in the title or the article" in f["claim"] for f in doc["fact_check_flags"])
    # No keyword of the brief in the text: still a problem.
    _, problems = check_document(out, {"collection": "blog", "targetKeyword": "vault rotation"}, stored_brief(), site_url=SITE, research_id=None)
    assert "focus_keyword: “vault rotation” appears in neither the title nor the article" in " | ".join(problems)


def test_a_fixed_title_without_the_keyword_tells_the_writer_to_use_it_in_the_opening() -> None:
    brief = {"title": "Testing a multi-arch container image locally", "titleFixed": True, "targetKeyword": "test multi-arch docker image locally", "collection": "blog"}
    notes = writer_input(brief, stored_brief(), []).notes
    assert "“test multi-arch docker image locally” is not in the title" in notes and "first paragraph" in notes
    with_kw = {**brief, "title": "How to test multi-arch docker image locally"}
    assert "is not in the title" not in writer_input(with_kw, stored_brief(), []).notes


async def test_notes_without_feedback_are_a_fresh_run_the_researcher_reads_them_as_notes() -> None:
    """KAN-141: Improve on an item with no draft sends the person's comments as `notes`: the researcher gets them first in
    its notes, nothing is a revision (no feedback, no current draft, no revise tag)."""
    web = RevisionWeb()
    agents = Agents(researcher=[research_output()], writer=[writer_output()])
    c = container(web, agents, FakeRag())
    await c.runner.kickoff("content_research_agent_flow", {**INPUTS, "notes": "Cover kwokctl on macOS."}, triggered_by="manual")
    await settle_all(c, 3)
    (_r, r_inp, r_tags), (_w, w_inp, _) = agents.calls
    assert r_inp.notes.startswith("Cover kwokctl on macOS.") and r_inp.feedback == ""
    assert w_inp.feedback == "" and w_inp.current_draft == "" and "revise" not in r_tags
    with pytest.raises(ValueError):
        SPECS["content_research_agent_flow"].input_model.model_validate({**INPUTS, "notes": "x" * 2001})


class LabAgents(Agents):
    """The researcher asks the lab twice through its lab_research tool before answering, as the crew would."""

    async def __call__(self, agent: str | AgentSpec, payload: Any, deps: AgentDeps, *, tags: Any = (), **kw: Any) -> AgentResult[Any]:
        from app.tools import LAB_RESEARCH

        ask = LAB_RESEARCH.get()
        if ask is not None and (agent.key if isinstance(agent, AgentSpec) else agent) == "researcher":
            await ask("What changed in cert-manager 1.16?")
            await ask("How does renewBefore work?")
        return await super().__call__(agent, payload, deps, tags=tags, **kw)


async def test_lab_research_cost_and_tokens_count_in_the_research_run() -> None:
    """Phase 07, G-AI-3: what each lab research run cost (LiteLLM's price, as the CLI reported it) and its tokens go into
    the research run's cost and tokens, beside the researcher's own model calls."""
    web = BriefWeb()
    agents = LabAgents(researcher=[research_output()], writer=[writer_output()])
    c = container(web, agents, FakeRag(), lab_research_crew=True, lab_manager_url="http://seo-agent:8080", lab_research_job_template="/t.yaml", lab_research_llm_base_url="http://litellm:4000", lab_research_model="lab-research", lab_research_max_turns=5, lab_research_timeout_s=60)
    asked: list[str] = []

    async def lab(_settings: Any, question: str, _run_id: str, _hint: str = "") -> dict[str, Any]:
        asked.append(question)
        return {"status": "answered", "cost_usd": 0.25, "usage": {"input_tokens": 3000, "output_tokens": 500}, "sources": []}

    c.deps.extra["lab_research"] = lab
    await c.runner.kickoff("content_research_agent_flow", INPUTS, triggered_by="manual")
    runs = await settle_all(c, 2)
    research = runs["content_research_agent_flow"]
    assert research["status"] == "succeeded" and len(asked) == 2
    assert research["cost_usd"] == pytest.approx(0.01 + 0.5) and research["tokens"] == 1000 + 7000


def test_the_researcher_sees_the_results_page_features_and_which_link_here() -> None:
    # D-358: the stored rank check's features (no extra DataForSEO request), marked when they link to this site.
    from app.flows.content_research import search_text

    serp = {"keyword": "cert-manager renew", "checkedOn": "2026-12-05", "features": ["featured_snippet", "people_also_ask"], "ownedFeatures": ["people_also_ask"], "top": []}
    text = search_text({"serp": serp}, [])
    assert "Results-page features: featured snippet, people also ask (links to this site)" in text
    assert "Results-page features" not in search_text({"serp": {"keyword": "k", "checkedOn": "2026-12-05", "top": []}}, [])


def test_the_writer_is_told_the_cms_limits_before_its_first_attempt_but_not_on_a_section_rewrite() -> None:
    # Phase 01 follow-up (backlog 20): the same limits check_document enforces, given upfront.
    plan = {"title": "Rotating certs", "collection": "blog", "targetKeyword": "cert-manager renew"}
    note = draft_requirements(plan)
    assert "title 10-110 characters" in note and "meta_description 50-160 characters" in note and "seo_title at most 110" in note
    assert "“cert-manager renew”" in note and "word for word" in note and "source_references" in note
    assert draft_requirements({**plan, "titleFixed": True}).count("title 10-110") == 0  # the author's title is not the writer's to fit
    assert note in writer_input(plan, stored_brief(), []).notes
    assert note not in writer_input(plan, stored_brief(), [], sections=["Verify"]).notes


def test_a_news_draft_that_lists_no_source_but_links_to_the_research_sources_keeps_them_as_its_references() -> None:
    body = BODY + f"\n\nSee [the docs]({DOC.rstrip("/")}) and [the release]({NEWS}), [the docs again]({DOC}) and [a stranger]({INVENTED})."
    doc, problems = check_document(writer_output(content_type="news", body_mdx=body, source_references=[]), {"collection": "news"}, stored_brief(), site_url=SITE, research_id=None)
    assert not any("source_references" in p for p in problems)
    # Only the research brief's sources, once each, in the order the article links them, with the research's titles.
    assert [(r["url"], r["title"]) for r in doc["source_references"]] == [(DOC.rstrip("/"), "Certificate resource"), (NEWS, "cert-manager 1.16")]


def test_links_to_sources_the_research_never_gave_do_not_count_as_references() -> None:
    body = BODY + f"\n\nSee [a stranger]({INVENTED}) and [a page](/blog/unknown)."
    _, problems = check_document(writer_output(content_type="news", body_mdx=body, source_references=[]), {"collection": "news"}, stored_brief(), site_url=SITE, research_id=None)
    assert any("needs at least one source" in p for p in problems)
    assert linked_sources("[own](/blog/x)", {"sources": [{"url": "/blog/x", "title": "Own"}]}, SITE + "/") == [{"title": "Own", "url": f"{SITE}/blog/x", "publisher": ""}]
