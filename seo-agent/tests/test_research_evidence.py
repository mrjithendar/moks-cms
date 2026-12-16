"""Phase 07: evidence-driven research. A claim is verified only when the text the run retrieved supports it.

Representative topics (Kubernetes, AWS, Terraform, Python, AI): the page texts below are short excerpts written for these
tests in the style of each vendor's documentation, not live copies; nothing here reaches the network.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import pytest

from app.agents import schemas as a
from app.flows.content_research import brief_body, evidence_assessment, seed_retrievals
from app.flows.gap_research import merge_gap_facts
from app.research_evidence import (
    RETRIEVAL_SINK,
    ClaimInput,
    Retrievals,
    assess,
    check_support,
    doc_version,
    mixed_versions,
    normalize,
    numbers,
    source_tier,
    url_key,
    version_mismatch,
)
from app.state import ContentResearchState
from app.tools import ToolContext, registry_text
from tests.conftest import FakeWebApp, settings

K8S = "https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/"
K8S_OLD = "https://v1-27.docs.kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/"
AWS = "https://docs.aws.amazon.com/AmazonS3/latest/userguide/Versioning.html"
TF = "https://developer.hashicorp.com/terraform/language/backend/s3"
TF_REGISTRY = "https://registry.terraform.io/providers/hashicorp/aws/6.69.1"
PY = "https://docs.python.org/3.12/library/asyncio-task.html"
PY_OLD = "https://docs.python.org/3.9/library/asyncio-task.html"
AI = "https://arxiv.org/abs/2005.11401"
BLOG = "https://someones-blog.example.net/k8s-tips"

PAGES = {
    K8S: "Pod lifetime. Pods are only scheduled once in their lifetime; assigning a Pod to a specific node is called binding. "
    "The default termination grace period is 30 seconds. After the grace period expires, the kubelet sends SIGKILL to any remaining processes.",
    AWS: "S3 Versioning. Once you version-enable a bucket, it can never return to an unversioned state. You can, however, suspend versioning on that bucket.",
    TF: "use_lockfile - (Optional) Whether to use a lockfile for locking the state file. Defaults to false. dynamodb_table is deprecated.",
    PY: "asyncio.TaskGroup was added in version 3.11. An asynchronous context manager holding a group of tasks.",
    AI: "We explore a general-purpose fine-tuning recipe for retrieval-augmented generation (RAG), models which combine pre-trained parametric and non-parametric memory for language generation.",
}


def ledger(pages: dict[str, str] = PAGES) -> Retrievals:
    r = Retrievals()
    for url, text in pages.items():
        r.add(url, text, via="docs")
    return r


OFFICIAL = settings().docs_allowlist


# --- the support check ---------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("claim", "quote", "url", "status"),
    [
        # Kubernetes: the quote is on the page (typographic quotes and case aside), and it carries the claim.
        ("The default Pod termination grace period is 30 seconds", "The default termination grace period is 30 seconds.", K8S, "supported"),
        # The claim's number is not the page's: never verified, whatever the quote says.
        ("The default Pod termination grace period is 60 seconds", "The default termination grace period is 30 seconds.", K8S, "partial"),
        # AWS: no quote given; the page's own sentence carries the claim's words.
        ("A version-enabled S3 bucket can never return to an unversioned state", "", AWS, "supported"),
        # Terraform: a quote the page does not contain (invented), and a page that does not say the claim.
        ("use_lockfile defaults to true", "use_lockfile defaults to true", TF, "partial"),
        ("Terraform state is encrypted with KMS by default", "", TF, "unsupported"),
        # Python: a quote with an omission is checked part by part.
        ("asyncio.TaskGroup was added in Python 3.11", "asyncio.TaskGroup was added in version 3.11 ... holding a group of tasks", PY, "supported"),
        # AI research: an abstract supports a claim about what the paper proposes.
        ("The RAG paper combines parametric and non-parametric memory for language generation", "", AI, "supported"),
    ],
)
def test_a_claim_is_supported_only_by_retrieved_text_that_says_it(claim: str, quote: str, url: str, status: str) -> None:
    got = check_support(claim, quote, PAGES[url])
    assert got.status == status, got
    if status == "supported":
        assert got.excerpt and normalize(got.excerpt.split(" … ")[0]) in normalize(PAGES[url])


def test_normalisation_and_numbers() -> None:
    assert normalize("It’s “fast” — **5,000** rps") == 'it\'s "fast" - 5000 rps'
    assert numbers("Kubernetes 1.30 adds 2 things in v1.30.1, about 5,000 nodes and 99.9%") == {"1.30", "1.30.1", "5000", "99.9"}


def test_a_known_url_alone_is_not_evidence() -> None:
    claims = [
        ClaimInput(1, "Pods are only scheduled once in their lifetime", [(K8S, "")]),
        ClaimInput(2, "Use node affinity for spread", [(BLOG, "")]),
        ClaimInput(3, "Nobody said this", []),
    ]
    ev = assess(claims, ledger(), official_hosts=OFFICIAL)
    assert [c["support"] for c in ev["claims"]] == ["supported", "not_retrieved", "no_source"]
    assert ev["summary"]["supported"] == 1 and ev["summary"]["not_retrieved"] == 1 and ev["summary"]["no_source"] == 1
    assert ev["records"][1]["status"] == "not_retrieved" and ev["records"][1]["retrievedAt"] is None
    # No ledger at all (state from before this check): nothing counts as verified.
    assert assess(claims, None, official_hosts=OFFICIAL)["summary"]["supported"] == 0


def test_supporting_sources_are_ordered_by_priority_and_duplicates_counted() -> None:
    same = "Once you version-enable a bucket, it can never return to an unversioned state."
    pages = {**PAGES, BLOG: same}
    claims = [ClaimInput(1, "A version-enabled bucket can never return to an unversioned state", [(BLOG, same), (AWS, same)])]
    ev = assess(claims, ledger(pages), official_hosts=OFFICIAL)
    assert ev["claims"][0]["supportingUrls"] == [AWS, BLOG]  # official documentation first, whatever the citing order
    assert ev["summary"]["duplicateEvidence"] == 1 and ev["summary"]["duplicateEvidenceRate"] == 0.5


# --- tiers, versions, freshness --------------------------------------------------------------------------------------


def test_source_tiers_follow_the_priority_order() -> None:
    t = lambda u, **kw: source_tier(u, official_hosts=OFFICIAL, **kw)  # noqa: E731
    assert t(K8S) == "official_docs" and t(AWS) == "official_docs" and t(PY) == "official_docs"
    assert (
        t("https://kubernetes.io/releases/notes/") == "release_notes"
        and t("https://docs.aws.amazon.com/eks/latest/userguide/doc-history.html") == "official_docs"
    )
    assert t(TF_REGISTRY) == "release_notes" and t("https://pypi.org/project/crewai/") == "release_notes"
    assert t(AI) == "original_research" and t("https://lwn.net/Articles/1/") == "publication"
    assert t("/blog/x") == "site_article" and t(BLOG) == "other"
    assert t("https://openai.com/index/x", via="") == "other" and source_tier("https://openai.com/index/x", official_hosts={"openai.com"}) == "official_docs"
    assert source_tier("https://cncf.io/blog", official_hosts=(), publication_hosts=("cncf.io",)) == "publication"


def test_versions_are_read_from_the_address_and_mismatches_flagged() -> None:
    assert doc_version(K8S_OLD) == "1.27" and doc_version(PY_OLD) == "3.9" and doc_version(TF_REGISTRY) == "6.69.1" and doc_version(K8S) == ""
    assert version_mismatch("TaskGroup arrived in Python 3.11", "3.9") and not version_mismatch("TaskGroup arrived in Python 3.11", "3.11")
    assert not version_mismatch("TaskGroup groups tasks", "3.9")  # the claim names no version
    assert mixed_versions(
        [{"url": K8S_OLD, "version": "1.27"}, {"url": "https://v1-30.docs.kubernetes.io/docs/x", "version": "1.30"}, {"url": PY, "version": "3.12"}]
    ) == ["docs.kubernetes.io: 1.27, 1.30"]
    # A claim about 3.11 cited to the 3.9 documentation is not verified, even though the page has the sentence.
    ev = assess(
        [ClaimInput(1, "asyncio.TaskGroup was added in version 3.11", [(PY_OLD, "asyncio.TaskGroup was added in version 3.11")])],
        ledger({PY_OLD: PAGES[PY]}),
        official_hosts=OFFICIAL,
    )
    assert ev["claims"][0]["support"] == "partial" and ev["records"][0]["versionMismatch"] and ev["summary"]["versionMismatches"] == 1


def test_stale_sources_are_flagged_with_a_shorter_window_for_news() -> None:
    now = datetime(2026, 12, 15, tzinfo=UTC)
    claims = [ClaimInput(1, "Pods are only scheduled once in their lifetime", [(K8S, "")])]
    old = {url_key(K8S): "2025-03-01"}
    assert assess(claims, ledger(), official_hosts=OFFICIAL, published=old, now=now)["sources"][0]["stale"] is False  # 21 months, under 24
    news = assess(claims, ledger(), official_hosts=OFFICIAL, published=old, time_sensitive=True, now=now)
    assert news["sources"][0]["stale"] is True and news["summary"]["staleSources"] == 1 and news["summary"]["staleAfterMonths"] == 6


# --- the brief ---------------------------------------------------------------------------------------------------------


def k8s_output(**over: Any) -> a.ResearcherOutput:
    return a.ResearcherOutput(
        **{
            "summary": "Pod termination.",
            "research_questions": ["How long does Kubernetes wait before killing a Pod?"],
            "facts": [
                a.ResearchFact(
                    claim="The default termination grace period is 30 seconds", evidence="The default termination grace period is 30 seconds.", source_url=K8S
                ),
                a.ResearchFact(claim="Kubernetes waits 5 minutes before SIGKILL", evidence="waits 5 minutes", source_url=K8S),
                a.ResearchFact(claim="Most teams raise the grace period", source_url=BLOG),
            ],
            "sources": [
                a.ResearchSource(url=BLOG, title="Tips", published_at="2020-01-01"),
                a.ResearchSource(url=K8S, title="Pod Lifecycle", reliability="medium", kind="other"),
            ],
            "open_questions": ["Whether the default changed recently"],
            **over,
        }
    )


def test_the_brief_holds_the_structured_evidence_and_verifies_only_supported_claims() -> None:
    st = ContentResearchState(
        id="run-1", calendar_id="c", draft_id="d", brief={"title": "Pod termination", "audience": "Platform engineers", "questions": ["What is SIGKILL?"]}
    )
    out = k8s_output()
    ev = evidence_assessment(out, ledger(), settings(), st.brief, [])
    b = brief_body(st, out, error=None, model={}, given=[], evidence=ev)
    c1, c2, c3 = b["claims"]
    assert (c1["verified"], c1["support"]) == (True, "supported") and c1["evidence"] == "The default termination grace period is 30 seconds."
    assert (c2["verified"], c2["support"]) == (False, "unsupported") and "does not say" in c2["note"]
    assert (c3["verified"], c3["support"]) == (False, "not_retrieved") and "URL alone" in c3["note"]
    # Sources: official documentation first and marked high, with when it was read; the blog last, never read.
    first, second = b["sources"]
    assert (
        first["url"] == K8S and first["tier"] == "official_docs" and first["reliability"] == "high" and first["kind"] == "official_docs" and first["accessedAt"]
    )
    assert second["url"] == BLOG and second["tier"] == "other" and second["retrieved"] is False and second["stale"] is True
    d = b["details"]
    assert d["audience"] == "Platform engineers" and d["researchQuestions"] == ["How long does Kubernetes wait before killing a Pod?", "What is SIGKILL?"]
    assert (
        [r["status"] for r in d["evidence"]] == ["supported", "unsupported", "not_retrieved"]
        and d["evidence"][0]["claimId"] == "c1"
        and d["evidence"][0]["sourceId"] == first["id"]
    )
    assert d["evidenceSummary"]["verified"] == 1 and d["freshness"]["staleSources"][0]["url"] == BLOG and d["sourcePriority"][0] == "official_docs"
    assert b["status"] == "complete"


def test_a_brief_with_sources_but_no_supported_claim_is_insufficient() -> None:
    st = ContentResearchState(id="run-1", calendar_id="c", draft_id="d", brief={"title": "Pod termination"})
    out = k8s_output(facts=[a.ResearchFact(claim="Most teams raise the grace period", source_url=BLOG)])
    b = brief_body(st, out, error=None, model={}, given=[], evidence=evidence_assessment(out, ledger(), settings(), st.brief, []))
    assert b["status"] == "insufficient" and "no claim is supported by the text of a source the research read" in b["error"]
    # Without an assessment (a run stored before this check): the same, never a URL-only "verified".
    assert brief_body(st, k8s_output(), error=None, model={}, given=[])["status"] == "insufficient"


def test_the_flow_seeds_the_ledger_with_knowledge_base_passages_only() -> None:
    given = [
        a.GivenSource(url="/blog/pods", kind="site", excerpt="Pods are only scheduled once in their lifetime."),
        a.GivenSource(url=BLOG, kind="search_result", excerpt="snippet"),
    ]
    r = seed_retrievals(given)
    assert r.get("/blog/pods") is not None and r.get("/blog/pods").via == "rag" and r.get(BLOG) is None


def test_the_gap_check_keeps_the_brief_s_details_and_adds_only_supported_facts() -> None:
    research = {
        "id": "b1",
        "calendarId": "c",
        "claims": [],
        "sources": [{"id": "s1", "url": K8S}],
        "details": {"version": 1, "audience": "SREs", "evidence": [{"id": "e1", "claimId": "c1"}]},
    }
    out = a.ResearcherOutput(
        facts=[
            a.ResearchFact(claim="use_lockfile defaults to false", evidence="Defaults to false.", source_url=TF),
            a.ResearchFact(claim="dynamodb_table is removed", evidence="dynamodb_table is removed", source_url=TF),
        ]
    )
    body, added = merge_gap_facts(research, out, run_id="r", model={}, evidence=evidence_assessment(out, ledger(), settings(), {}, []))
    assert added == 1 and body["claims"][0]["support"] == "supported" and body["claims"][0]["evidence"] == "Defaults to false."
    assert body["details"]["audience"] == "SREs" and [(r["id"], r["claimId"]) for r in body["details"]["evidence"]] == [("e1", "c1"), ("ge1", "gc1")]
    assert body["claims"][0]["evidenceIds"] == ["ge1"] and body["details"]["evidence"][1]["sourceId"] == body["claims"][0]["sourceIds"][0]


# --- the tools record what they read ---------------------------------------------------------------------------------


class DocsWeb(FakeWebApp):
    async def fetch_docs(self, url: str, **_kw: Any) -> dict[str, Any]:
        return {"status": 200, "finalUrl": url, "title": "Pod Lifecycle", "body": f"<main><h2 id='x'>Pod lifetime</h2><p>{PAGES[K8S]}</p></main>"}

    async def read_article(self, ref: str) -> dict[str, Any]:
        return {"title": "Pods", "path": "/blog/pods", "body": "Pods are only scheduled once in their lifetime."}

    async def release_versions(self, ecosystem: str, name: str, version: str | None) -> dict[str, Any]:
        return {
            "name": name,
            "sourceUrl": TF_REGISTRY,
            "latest": {"version": "6.69.1", "publishedAt": "2026-12-01"},
            "recent": [{"version": "6.69.0", "publishedAt": "2026-11-20"}],
        }


async def test_the_research_tools_record_the_text_they_returned() -> None:
    r = Retrievals()
    token = RETRIEVAL_SINK.set(r)
    try:
        ctx = ToolContext(DocsWeb(), None, settings().docs_allowlist)
        await ctx.fetch_allowlisted_docs(K8S + "#x")
        await ctx.read_article("/blog/pods")
        await ctx.release_versions("terraform-provider hashicorp/aws")
    finally:
        RETRIEVAL_SINK.reset(token)
    assert r.get(K8S) is not None and "30 seconds" in r.get(K8S).text and r.get(K8S).via == "docs"
    assert r.get("/blog/pods").via == "article" and r.get(TF_REGISTRY).via == "registry"
    assert check_support("The latest hashicorp/aws provider version is 6.69.1", "", r.get(TF_REGISTRY).text).status == "supported"
    assert check_support("The latest hashicorp/aws provider version is 6.70.0", "", r.get(TF_REGISTRY).text).status != "supported"
    # Outside content research nothing is recorded.
    ctx = ToolContext(DocsWeb(), None, settings().docs_allowlist)
    assert ctx.retrievals is None


def test_registry_text_states_what_the_registry_said() -> None:
    text = registry_text(
        {
            "name": "crewai",
            "ecosystem": "pypi",
            "latest": {"version": "1.6.0", "publishedAt": "2026-11-02"},
            "requested": {"version": "9.9", "exists": False},
            "recent": ["1.5.0"],
        }
    )
    assert "latest version 1.6.0 published 2026-11-02" in text and "requested version 9.9 does not exist" in text and "version 1.5.0" in text


def test_only_published_site_articles_are_evidence() -> None:
    """D-347: a chunk whose metadata says it is not published (a draft, generated text in review) is never a source."""
    from app.moks_rag import RagChunk
    from app.site_context import site_articles

    def chunk(slug: str, status: str | None) -> RagChunk:
        meta = {"path": f"/blog/{slug}", "title": slug, **({"status": status} if status else {})}
        return RagChunk(id=slug, doc_id=f"blog:{slug}", score=1.0, text=f"{slug} text", metadata=meta)

    found = site_articles([chunk("draft", "draft"), chunk("live", "published"), chunk("older", None), chunk("review", "review")], "https://example.com")
    assert [a.path for a in found] == ["/blog/live", "/blog/older"]


# --- KAN-172: source credibility --------------------------------------------------------------------------------------

K8S_PRODUCT = ("kubernetes", "pod", "lifecycle")


def cred(ev: dict[str, Any], url: str) -> dict[str, Any]:
    return next(s["credibility"] for s in ev["sources"] if url_key(s["url"]) == url_key(url))


def test_credibility_scores_follow_the_documented_table() -> None:
    """The worked numbers in D-379: official docs read 85, official docs that could not be read 55, an off-topic web page
    48, a vendor page about the product 58. Each factor's points are stored so the score can be recomputed."""
    vendor = "https://kubernetes-tips.example.com/pods"
    farm = "https://best-content-farm.example.org/top-10"
    pages = {K8S: PAGES[K8S], vendor: "Pods are only scheduled once in their lifetime.", farm: "Pods are only scheduled once in their lifetime."}
    claims = [
        ClaimInput(1, "Pods are only scheduled once in their lifetime", [(K8S, "")]),
        ClaimInput(2, "Use binding to place a Pod", [(vendor, "")]),
        ClaimInput(3, "Pods restart forever", [(farm, "")]),
        ClaimInput(4, "Pod lifetime is fixed", [("https://kubernetes.io/docs/missing/", "")]),
    ]
    ev = assess(claims, ledger(pages), official_hosts=OFFICIAL, product=K8S_PRODUCT)
    assert cred(ev, K8S)["score"] == 85
    assert cred(ev, K8S)["factors"] == {"tier": 30, "domain": 10, "version": 10, "freshness": 5, "retrieval": 30, "corroboration": 0}
    assert cred(ev, "https://kubernetes.io/docs/missing/")["score"] == 55  # official, but never read: below the minimum
    assert cred(ev, vendor)["score"] == 58
    assert cred(ev, farm)["score"] == 48
    c = ev["summary"]["credibility"]
    assert c["minimum"] == 60 and c["belowMinimum"] == 3 and c["min"] == 48 and c["max"] == 85 and c["buckets"]["80-100"] == 1


def test_a_page_for_another_major_version_loses_its_version_points() -> None:
    claims = [ClaimInput(1, "asyncio.TaskGroup was added in version 3.11", [(PY_OLD, "asyncio.TaskGroup was added in version 3.11")])]
    ev = assess(claims, ledger({PY_OLD: PAGES[PY]}), official_hosts=OFFICIAL, product=("python", "asyncio"))
    assert cred(ev, PY_OLD)["factors"]["version"] == 0 and cred(ev, PY_OLD)["score"] == 75


def test_corroboration_rewards_agreeing_hosts_and_a_disagreeing_vendor_blog_scores_lower() -> None:
    blog = "https://kubernetes-vendor.example.com/blog/grace"
    lwn = "https://lwn.net/Articles/grace/"
    pages = {
        K8S: "The default termination grace period is 30 seconds.",
        blog: "The default termination grace period is not 30 seconds.",
        lwn: "The default termination grace period is 30 seconds.",
    }
    agree = assess(
        [ClaimInput(1, "The default termination grace period is 30 seconds", [(K8S, ""), (lwn, "")])],
        ledger(pages),
        official_hosts=OFFICIAL,
        product=K8S_PRODUCT,
    )
    assert cred(agree, K8S)["corroboratingHosts"] == ["lwn.net"] and cred(agree, K8S)["factors"]["corroboration"] == 5
    # The vendor blog says the claim; the official docs say otherwise: the sources disagree (KAN-175: a person decides,
    # nothing verifies it) and the blog loses points.
    pages[blog] = "The default termination grace period is 30 seconds."
    pages[K8S] = "The default termination grace period is not 30 seconds."
    clash = assess(
        [ClaimInput(1, "The default termination grace period is 30 seconds", [(blog, ""), (K8S, "")])],
        ledger(pages),
        official_hosts=OFFICIAL,
        product=K8S_PRODUCT,
    )
    assert clash["claims"][0]["support"] == "conflicting_sources" and clash["claims"][0]["supportingUrls"] == []
    assert cred(clash, blog)["contradictingHosts"] == ["kubernetes.io"] and cred(clash, blog)["factors"]["corroboration"] == 0
    assert cred(clash, blog)["score"] < cred(clash, K8S)["score"]


def test_owner_weights_and_minimum_are_validated_with_a_fallback() -> None:
    from app.research_evidence import CREDIBILITY_WEIGHTS, credibility_weights, min_credibility, product_words

    assert credibility_weights({"tier": 50, "domain": 0, "version": 10, "freshness": 10, "retrieval": 30, "corroboration": 0})["tier"] == 50
    assert credibility_weights({"tier": 90}) == CREDIBILITY_WEIGHTS  # a partial set
    assert credibility_weights({**CREDIBILITY_WEIGHTS, "tier": 31}) == CREDIBILITY_WEIGHTS  # adds up to 101
    assert credibility_weights({**CREDIBILITY_WEIGHTS, "tier": True}) == CREDIBILITY_WEIGHTS
    assert min_credibility(70) == 70 and min_credibility(101) == 60 and min_credibility("70") == 60 and min_credibility(None) == 60
    assert product_words("How to use Terraform S3 backends", "terraform backend") == ("terraform", "backends", "backend")


def test_the_brief_stores_each_source_s_credibility_and_the_run_summary_its_distribution() -> None:
    out = a.ResearcherOutput(
        summary="s",
        facts=[a.ResearchFact(claim="Pods are only scheduled once in their lifetime", source_url=K8S)],
        sources=[a.ResearchSource(url=K8S, title="Pod lifecycle")],
    )
    brief = {"title": "Kubernetes Pod lifecycle", "targetKeyword": "pod lifecycle", "researchRules": {"minCredibility": 90}}
    ev = evidence_assessment(out, ledger(), settings(), brief, [])
    assert ev["summary"]["credibility"]["minimum"] == 90 and ev["summary"]["credibility"]["belowMinimum"] == 1
    body = brief_body(ContentResearchState(id="r", calendar_id="c", draft_id="d", brief=brief), out, error=None, model={}, given=[], evidence=ev)
    assert body["sources"][0]["credibility"]["score"] == 85
    assert body["details"]["evidenceSummary"]["credibility"]["median"] == 85
