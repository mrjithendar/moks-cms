"""KAN-175 (D-380): conflicting research sources are found by code, not left to the researcher model.

For each claim, the excerpts the run retrieved from different sources are compared pairwise: the opposite meaning
(KAN-161's polarity rules), another value of the same quantity (KAN-164) or another version makes the claim
"conflicting_sources", never verified; the writer gets a must-resolve note; the model's own conflicts are kept, marked
model_reported. The page texts are short excerpts written for these tests; nothing here reaches the network.
"""

from __future__ import annotations

from app.agents import schemas as a
from app.flows.content_research import brief_body, evidence_assessment
from app.flows.draft_topic import writer_input
from app.research_evidence import (
    MAX_CONFLICT_EXCERPTS,
    ClaimInput,
    Retrievals,
    assess,
    check_support,
    source_conflicts,
    version_mismatch,
)
from app.state import ContentResearchState
from tests.conftest import settings

DOCS = "https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/"
BLOG = "https://someones-blog.example.net/k8s-tips"
AWS = "https://docs.aws.amazon.com/AmazonS3/latest/userguide/Versioning.html"
AWS_BLOG = "https://cloud-notes.example.org/s3-versioning"
API_V1 = "https://docs.example-api.dev/v1/reference/pagination"
API_V2 = "https://docs.example-api.dev/v2/reference/pagination"
PY_DOCS = "https://docs.python.org/3/library/asyncio-task.html"
PY_BLOG = "https://py-weekly.example.com/taskgroup"
OFFICIAL = settings().docs_allowlist

PAGES = {
    # Known failure case 1: the docs say a default of 30 s, a blog says 60 s.
    DOCS: "Pod lifetime. The default termination grace period is 30 seconds. After the grace period expires, the kubelet sends SIGKILL.",
    BLOG: "Kubernetes tips. The default termination grace period is 60 seconds, so plan your shutdown hooks for that.",
    # Known failure case 3: the same claim, paraphrased by two sources: no conflict.
    AWS: "S3 Versioning. Once you version-enable a bucket, it can never return to an unversioned state.",
    AWS_BLOG: "Notes. After versioning is enabled on a bucket, the bucket cannot return to an unversioned state; you can only suspend it.",
    # Known failure case 2: the v1 docs against the v2 docs.
    API_V1: "Pagination. The list endpoint returns at most 100 items per page.",
    API_V2: "Pagination. The list endpoint returns at most 500 items per page.",
    # Opposite meaning.
    PY_DOCS: "asyncio.TaskGroup cancels the remaining tasks when one task fails.",
    PY_BLOG: "asyncio.TaskGroup does not cancel the remaining tasks when one task fails.",
}


def ledger(pages: dict[str, str] = PAGES) -> Retrievals:
    r = Retrievals()
    for url, text in pages.items():
        r.add(url, text, via="docs")
    return r


def one(claim: str, *urls: str) -> dict:
    return assess([ClaimInput(1, claim, [(u, "") for u in urls])], ledger(), official_hosts=OFFICIAL)


# --- the comparison ------------------------------------------------------------------------------------------------------


def test_two_sources_stating_different_quantities_are_a_conflict() -> None:
    ev = one("The default termination grace period is 30 seconds", DOCS, BLOG)
    c = ev["claims"][0]
    assert c["support"] == "conflicting_sources" and c["supportingUrls"] == []  # the docs agreeing does not verify it
    (d,) = ev["conflicts"]
    assert d["kind"] == "quantity" and d["detail"] == "30 seconds against 60 seconds"
    assert [s["url"] for s in d["sides"]] == [DOCS, BLOG] and [s["evidenceId"] for s in d["sides"]] == ["e1", "e2"]
    assert "30 seconds" in d["sides"][0]["excerpt"] and "60 seconds" in d["sides"][1]["excerpt"]
    assert DOCS in d["reason"] and BLOG in d["reason"]
    assert ev["summary"]["conflicting_sources"] == 1 and ev["summary"]["sourceConflicts"] == 1 and ev["summary"]["supported"] == 0


def test_two_sources_stating_the_opposite_meaning_are_a_conflict() -> None:
    ev = one("asyncio.TaskGroup cancels the remaining tasks when one task fails", PY_DOCS, PY_BLOG)
    assert ev["claims"][0]["support"] == "conflicting_sources"
    assert ev["conflicts"][0]["kind"] == "negation"


def test_v1_and_v2_docs_disagreeing_are_a_version_conflict() -> None:
    ev = one("The list endpoint returns at most 100 items per page", API_V1, API_V2)
    (d,) = ev["conflicts"]
    assert ev["claims"][0]["support"] == "conflicting_sources"
    assert d["kind"] == "version" and d["detail"] == "100 against 500; the pages document versions 1 and 2"


def test_the_same_claim_in_two_paraphrases_is_no_conflict() -> None:
    ev = one("A version-enabled S3 bucket can never return to an unversioned state", AWS, AWS_BLOG)
    assert ev["conflicts"] == [] and ev["summary"]["sourceConflicts"] == 0
    assert ev["claims"][0]["support"] == "supported"


def test_one_source_only_is_never_a_conflict() -> None:
    ev = one("The default termination grace period is 30 seconds", DOCS)
    assert ev["claims"][0]["support"] == "supported" and ev["conflicts"] == []


def test_the_comparison_is_bounded_per_claim() -> None:
    records = [{"id": f"e{i}", "url": f"https://s{i}.example.com/p", "excerpt": f"The default termination grace period is {30 + i} seconds.", "status": "partial"} for i in range(9)]
    got = source_conflicts("The default termination grace period is 30 seconds", records)
    assert len(got) == MAX_CONFLICT_EXCERPTS * (MAX_CONFLICT_EXCERPTS - 1) // 2  # 5 excerpts → 10 pairs, never 36
    assert {x.a.id for x in got} | {x.b.id for x in got} == {f"e{i}" for i in range(MAX_CONFLICT_EXCERPTS)}


def test_excerpts_of_one_source_are_not_compared_with_each_other() -> None:
    records = [
        {"id": "e1", "url": DOCS, "excerpt": "The default termination grace period is 30 seconds.", "status": "supported"},
        {"id": "e2", "url": DOCS + "#grace", "excerpt": "The default termination grace period is 60 seconds.", "status": "partial"},
    ]
    assert source_conflicts("The default termination grace period is 30 seconds", records) == []


# --- unrelated evidence is not support -----------------------------------------------------------------------------------


def test_another_major_version_is_not_support() -> None:
    assert version_mismatch("The v2 list endpoint returns at most 100 items per page", "1") == "the claim names version 2; the source documents 1"
    assert version_mismatch("The v1 list endpoint returns at most 100 items per page", "1") == ""
    ev = one("The v2 list endpoint returns at most 100 items per page", API_V1)
    assert ev["claims"][0]["support"] == "partial" and ev["records"][0]["versionMismatch"]


def test_another_product_s_page_is_not_support() -> None:
    page = "Docker runs containers through a long-running daemon, dockerd, that the CLI talks to."
    assert check_support("Podman runs containers without a long-running daemon", "", page).status != "supported"


# --- research → brief → writer ---------------------------------------------------------------------------------------------


def research(**over: object) -> a.ResearcherOutput:
    return a.ResearcherOutput(
        **{
            "summary": "Pod termination.",
            "facts": [
                a.ResearchFact(claim="The default termination grace period is 30 seconds", source_url=DOCS, more_source_urls=[BLOG]),
                a.ResearchFact(claim="After the grace period expires, the kubelet sends SIGKILL", source_url=DOCS),
            ],
            "sources": [a.ResearchSource(url=DOCS, title="Pod Lifecycle"), a.ResearchSource(url=BLOG, title="Tips")],
            "conflicts": [a.ResearchConflict(topic="Shutdown hooks", positions=[a.ConflictPosition(claim="run first", source_url=DOCS)], note="the model says so")],
            **over,
        }
    )


def test_the_brief_records_the_conflict_with_its_sources_and_the_writer_must_resolve_it() -> None:
    st = ContentResearchState(id="run-1", calendar_id="c", draft_id="d", brief={"title": "Pod termination"})
    out = research()
    ev = evidence_assessment(out, ledger(), settings(), st.brief, [])
    b = brief_body(st, out, error=None, model={}, given=[], evidence=ev)
    c1, c2 = b["claims"]
    assert (c1["verified"], c1["support"]) == (False, "conflicting_sources") and "30 seconds against 60 seconds" in c1["note"]
    assert (c2["verified"], c2["support"]) == (True, "supported")
    found, reported = b["conflicts"]
    ids = {s["url"]: s["id"] for s in b["sources"]}
    assert found["origin"] == "deterministic" and found["kind"] == "quantity" and found["claimId"] == "c1"
    assert found["topic"] == "The default termination grace period is 30 seconds"
    assert [p["sourceIds"] for p in found["positions"]] == [[ids[DOCS]], [ids[BLOG]]] and found["evidenceIds"] == ["e1", "e2"]
    assert reported["origin"] == "model_reported" and reported["topic"] == "Shutdown hooks"
    assert b["details"]["evidenceSummary"]["sourceConflicts"] == 1 and b["status"] == "complete"

    inp = writer_input({"title": "Pod termination"}, b, [])
    assert [f.claim for f in inp.facts] == ["After the grace period expires, the kubelet sends SIGKILL"]  # the conflicting claim is no fact
    assert "Must resolve" in inp.notes and "“The default termination grace period is 60 seconds" in inp.notes
    assert "Shutdown hooks (the model says so)" in inp.notes  # the model's own conflict, kept as a plain note


def test_a_model_reported_conflict_alone_resolves_nothing() -> None:
    st = ContentResearchState(id="run-1", calendar_id="c", draft_id="d", brief={"title": "Pod termination"})
    out = research(facts=[a.ResearchFact(claim="The default termination grace period is 30 seconds", source_url=DOCS)])
    b = brief_body(st, out, error=None, model={}, given=[], evidence=evidence_assessment(out, ledger(), settings(), st.brief, []))
    assert [c["origin"] for c in b["conflicts"]] == ["model_reported"] and b["claims"][0]["support"] == "supported"
    assert "Must resolve" not in writer_input({"title": "x"}, b, []).notes


def test_a_disputed_claim_corroborates_no_source_kan_172() -> None:
    mirror = "https://k8s-mirror.example.io/pod-lifecycle"
    pages = {**PAGES, mirror: "Pod lifetime. The default termination grace period is 30 seconds for every pod."}
    claim = "The default termination grace period is 30 seconds"
    agreed = assess([ClaimInput(1, claim, [(DOCS, ""), (mirror, "")])], ledger(pages), official_hosts=OFFICIAL)
    by_url = {s["url"]: s for s in agreed["sources"]}
    assert agreed["claims"][0]["support"] == "supported" and by_url[DOCS]["credibility"]["corroboratingHosts"]
    disputed = assess([ClaimInput(1, claim, [(DOCS, ""), (mirror, ""), (BLOG, "")])], ledger(pages), official_hosts=OFFICIAL)
    by_url = {s["url"]: s for s in disputed["sources"]}
    assert disputed["claims"][0]["support"] == "conflicting_sources"
    assert by_url[DOCS]["credibility"]["corroboratingHosts"] == []  # the blog disagrees: the mirror backs nothing yet


# --- KAN-175 follow-up: a rewording that keeps the same numbers is no conflict ---------------------------------------------

CERTS = "https://cert-manager.io/docs/usage/certificate/"
CERTS_BLOG = "https://ops-notes.example.org/cert-renewal"
RENEWAL = "Certificates rotate every 90 days, with renewal at 60 days, which leaves 30 days to notice a failure"


def renewal(blog: str) -> dict:
    pages = {CERTS: RENEWAL + ".", CERTS_BLOG: blog}
    return assess([ClaimInput(1, RENEWAL, [(CERTS, ""), (CERTS_BLOG, "")])], ledger(pages), official_hosts=OFFICIAL)


def test_the_same_numbers_written_another_way_are_no_conflict() -> None:
    for blog in (
        "Renewing 60 days into a 90-day lifetime leaves a 30-day window to notice a failure.",  # "90-day" is 90 days
        "Certificates rotate every 90 days, with renewal on day 60, which leaves 30 days to notice a failure.",  # "day 60"
        "Certificates rotate every 90 days and renew at the 60th day, which leaves 30 days to notice a failure.",
    ):
        ev = renewal(blog)
        assert (blog, ev["conflicts"]) == (blog, [])
        assert ev["claims"][0]["support"] == "supported"


def test_the_same_rewording_with_another_number_is_still_a_conflict() -> None:
    ev = renewal("Renewing 60 days into a 90-day lifetime leaves a 20-day window to notice a failure.")
    assert ev["claims"][0]["support"] == "conflicting_sources" and len(ev["conflicts"]) == 1
    ev = renewal("Certificates rotate every 90 days, with renewal at 45 days, which leaves 45 days to notice a failure.")
    assert ev["claims"][0]["support"] == "conflicting_sources" and len(ev["conflicts"]) == 1


# --- KAN-175 Case 2: a source with an old and a current value -------------------------------------------------------------

TIMEOUT_DOCS = "https://docs.example-proxy.dev/server/timeouts"
TIMEOUT_OLD_BLOG = "https://proxy-notes.example.org/timeouts"
TIMEOUT_NEW_BLOG = "https://proxy-weekly.example.net/timeouts"


def test_a_claim_of_the_old_value_corroborates_no_source() -> None:
    pages = {
        TIMEOUT_DOCS: "The server timeout was 30 seconds before the update. The server timeout is now 60 seconds.",
        TIMEOUT_OLD_BLOG: "The server timeout is 30 seconds.",
        TIMEOUT_NEW_BLOG: "The server timeout is now 60 seconds.",
    }

    def run(claim: str, *urls: str) -> dict:
        return assess([ClaimInput(1, claim, [(u, "") for u in urls])], ledger(pages), official_hosts=())

    old = run("The server timeout is 30 seconds", TIMEOUT_DOCS, TIMEOUT_OLD_BLOG)
    assert old["claims"][0]["support"] == "conflicting_sources" and old["claims"][0]["supportingUrls"] == []
    new = run("The server timeout is 60 seconds", TIMEOUT_DOCS, TIMEOUT_NEW_BLOG)
    assert new["claims"][0]["support"] == "supported" and new["conflicts"] == []
    assert set(new["claims"][0]["supportingUrls"]) == {TIMEOUT_DOCS, TIMEOUT_NEW_BLOG}
