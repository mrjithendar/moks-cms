"""Quantities with units (KAN-164, D-377): extraction, exact normalisation and comparison, shared with the web app.

tests/fixtures/quantities.json is read by this test and by moks-cms tests/quality-claims.test.ts: a change to
app/quantities.py or src/lib/editorial/quality/quantities.ts fails whichever side was not changed.
"""

import json
import pathlib

from app.flows.writing import writing_issues
from app.quantities import compare_quantities, match_quantities, quantities_of, quantity_claim, strip_quantities
from app.research_evidence import CONTRADICTED, PARTIAL, SUPPORTED, check_support, missing_figures, quantity_conflict, version_mismatch

FIXTURE = json.loads((pathlib.Path(__file__).parent / "fixtures" / "quantities.json").read_text())


def test_the_shared_fixture_extracts_the_same_quantities() -> None:
    assert len(FIXTURE["extract"]) + len(FIXTURE["compare"]) >= 60
    for case in FIXTURE["extract"]:
        got = [{"raw": q.raw, "family": q.family, "dimension": q.dimension, "base": q.base, "binary": q.binary} for q in quantities_of(case["text"])]
        assert got == case["quantities"], case["text"]


def test_the_shared_fixture_compares_quantities_both_ways() -> None:
    for case in FIXTURE["compare"]:
        (a,) = quantities_of(case["a"])
        (b,) = quantities_of(case["b"])
        assert compare_quantities(a, b) == case["result"], (case["a"], case["b"])
        assert compare_quantities(b, a) == case["result"], (case["b"], case["a"])


def test_exact_arithmetic_for_the_edge_cases() -> None:
    assert quantities_of("1.5 GiB")[0].base == "1610612736"
    assert quantities_of("1,024 MB")[0].binary == "1073741824"
    assert quantities_of("0.5 s")[0].base == quantities_of("500ms")[0].base == "500000000"
    assert quantities_of("2h30m")[0].base == quantities_of("150 minutes")[0].base
    assert quantities_of("0.1 s")[0].base == "100000000"


def test_factual_regression_tests_3_to_5_are_quantity_claims() -> None:
    for s in ("The database requires 8 GB of memory.", "The system retains backups for 7 days.", "The server timeout is 30 seconds."):
        assert quantity_claim(s), s
    assert quantities_of("The system retains backups for 7 days.")[0].dimension == "retention"
    assert not quantity_claim("Set the memory limit to 8 GB.")  # an instruction, not a fact


def test_strip_quantities_leaves_versions_and_plain_numbers() -> None:
    assert strip_quantities("Kubernetes 1.30 needs 8 GB of memory").split() == ["Kubernetes", "1.30", "needs", "of", "memory"]
    # "1.5 GiB" is a size, not the version 1.5 of the product the source documents
    assert version_mismatch("Redis needs 1.5 GiB of memory.", "7.2") == ""
    assert version_mismatch("Redis 6.2 needs 1.5 GiB of memory.", "7.2") != ""


def test_research_support_compares_quantities_by_value() -> None:
    claim = "The database requires 8 GB of memory for the index."
    assert check_support(claim, "", "The database requires 8192 MB of memory for the index.").status == SUPPORTED
    # Before KAN-164 a single digit was not a number to check, so "16 GB" supported "8 GB". Since the association
    # follow-up, another value of the same thing (the database's memory) contradicts it instead of leaving it partial.
    got = check_support(claim, "", "The database requires 16 GB of memory for the index.")
    assert got.status == CONTRADICTED and got.quantity == ("8 GB", "16 GB") and got.missing_numbers == ["8 GB"]
    assert check_support("The server timeout is 30 seconds by default.", "", "The server timeout is 0.5 minutes by default.").status == SUPPORTED
    assert check_support("Error rates fell by 5% last quarter.", "", "Error rates fell by 5 percentage points last quarter.").status != SUPPORTED
    assert missing_figures("Kubernetes 1.30 needs 8 GB of memory.", "Kubernetes 1.30 needs 8000 MB of memory.") == []
    assert missing_figures("Kubernetes 1.30 needs 8 GB of memory.", "Kubernetes 1.29 needs 8 GiB of memory.") == ["1.30", "8 GB"]
    # polarity still wins over figures
    assert check_support("The cache reduces memory use by 8 GB.", "", "The cache increases memory use by 8 GB.").status == CONTRADICTED


def test_writing_issues_flags_unsupported_quantities_and_accepts_converted_ones() -> None:
    body = "## Sizing\n\nThe database requires 8 GB of memory. The system retains backups for 7 days. Set the timeout to 30 seconds.\n"
    issues = [i for i in writing_issues(body, support="The database requires 8192 MB of memory.") if i.code == "number"]
    assert [i.claim for i in issues] == ["The system retains backups for 7 days."]
    issues = [i for i in writing_issues(body, support="Backups are retained for 1 week; the database needs 8 GB of memory.") if i.code == "number"]
    assert issues == []
    # seconds are not megabytes, percent is not percentage points
    flagged = [i.claim for i in writing_issues("The server timeout is 30 seconds. Errors fell by 5%.", support="The cache is 30 MB. Errors fell by 5 percentage points.") if i.code == "number"]
    assert flagged == ["The server timeout is 30 seconds.", "Errors fell by 5%."]


# --- KAN-164 follow-up: a figure supports a claim only when it is a figure of the same thing ---------------------------


def test_the_shared_fixture_associates_each_figure_with_what_it_is_of() -> None:
    cases = FIXTURE["associate"]
    assert len(cases) >= 30
    for case in cases:
        m = match_quantities(quantities_of(case["claim"]), quantities_of(case["evidence"]))
        got = {
            "ok": m.ok,
            "conflicts": [[c.raw, e.raw] for c, e in m.conflicts],
            "ambiguous": [[c.raw, e.raw] for c, e in m.ambiguous],
            "unclear": [[c.raw, *[e.raw for e in es], f] for c, es, f in m.unclear],
            "misplaced": [[c.raw, e.raw, f] for c, e, f in m.misplaced],
        }
        want = {k: case.get(k, []) for k in ("conflicts", "ambiguous", "unclear", "misplaced")} | {"ok": case["ok"]}
        assert got == want, (case["claim"], case["evidence"])


def test_the_three_reported_cases_never_support_by_matching_numbers_alone() -> None:
    # Case 1: the same figure for storage is no support for a figure for memory.
    one = check_support("The database requires 8 GB of memory.", "", "The database requires 8 GB of storage.")
    assert one.status != SUPPORTED and one.missing_numbers == ["8 GB"]
    # Case 2: another value for memory contradicts, whatever the same digits say about storage.
    two = check_support("The database requires 8 GB of memory.", "", "The database requires 16 GB of memory and 8 GB of storage.")
    assert two.status == CONTRADICTED and two.quantity == ("8 GB", "16 GB")
    # Case 3: the client's timeout is not the server's.
    three = check_support("The server timeout is 30 seconds.", "", "The server timeout is 60 seconds and the client timeout is 30 seconds.")
    assert three.status == CONTRADICTED and three.quantity == ("30 seconds", "60 seconds")
    # A figure the source gives for two things the claim does not tell apart is not verified.
    assert check_support("The timeout is 30 seconds.", "", "The server timeout is 60 seconds and the client timeout is 30 seconds.").status == PARTIAL
    # The right thing's figure still supports, in any unit of its dimension.
    assert check_support("The client timeout is 30 seconds.", "", "The server timeout is 60 seconds and the client timeout is 0.5 minutes.").status == SUPPORTED


def test_review_round_two_an_equal_figure_of_another_entity_role_metric_or_time_never_supports() -> None:
    # KAN-164 round 2: the four reported cases verbatim, then the listed variations in other words (mirrors quality-claims)
    assert check_support("The API uses 8 GB of memory.", "", "The worker uses 8 GB of memory.").status != SUPPORTED
    two = check_support("The server timeout is 30 seconds.", "", "The server timeout was 30 seconds before the update. The server timeout is now 60 seconds.")
    assert two.status == CONTRADICTED and two.quantity == ("30 seconds", "60 seconds")
    assert check_support("The primary database needs 8 GB of memory.", "", "The replica database needs 8 GB of memory.").status != SUPPORTED
    assert check_support("The API latency decreased by 20%.", "", "The API error rate decreased by 20%.").status != SUPPORTED
    for claim, evidence in (
        ("The production cluster runs 12 nodes.", "The staging cluster runs 12 nodes."),
        ("Background workers time out after 15 minutes.", "The API gateway times out after 15 minutes."),
        ("The destination bucket stores 2 TB of data.", "The source bucket stores 2 TB of data."),
        ("Each pod requests 2 CPU cores.", "Each pod requests 2 GB of memory."),
        ("The p99 latency of the checkout service is 300 ms.", "The checkout service has an average latency of 300 ms."),
        ("The p95 latency is 120 ms.", "The p99 latency is 120 ms."),
        ("The error rate dropped by 15%.", "Latency dropped by 15%."),
        ("Each node has 64 GB of memory.", "The cluster has 64 GB of memory in total."),
        ("The plan costs $20 per month.", "The plan costs $20 per year."),
        ("The container memory limit is 2 GiB.", "The container requests 2 GiB of memory."),
        ("PostgreSQL 16 supports 100 connections by default.", "PostgreSQL 15 supports 100 connections by default."),
        # ambiguous: a person decides
        ("The database needs 8 GB of memory.", "The primary database needs 16 GB of memory and the replica needs 8 GB."),
        ("The latency is 200 ms.", "The p50 latency is 200 ms and the p99 latency is 900 ms."),
    ):
        assert (claim, check_support(claim, "", evidence).status != SUPPORTED) == (claim, True)
    for claim, evidence in (
        ("The cache TTL is 10 minutes.", "The cache TTL was 10 minutes. It is now 5 minutes."),
        ("The job takes 40 minutes.", "Before the migration the job took 40 minutes; after the migration it takes 12 minutes."),
    ):
        assert (claim, check_support(claim, "", evidence).status) == (claim, CONTRADICTED)
    for claim, evidence in (
        ("The worker uses 8 GB of memory.", "Each worker consumes 8 GB of memory."),
        ("The server timeout is 60 seconds.", "The server timeout was 30 seconds before the update. The server timeout is now 60 seconds."),
        ("The API error rate decreased by 20%.", "After the release, the API's error rate fell by 20%."),
        ("The cluster has 64 GB of memory in total.", "Across the cluster there is 64 GB of memory in total."),
        ("The plan costs $240 per year.", "The plan is billed at $240 per year."),
    ):
        assert (claim, check_support(claim, "", evidence).status) == (claim, SUPPORTED)


def test_research_records_name_the_conflicting_figures() -> None:
    sup = check_support("The memory limit is 512Mi.", "", "The pod requests 512Mi of memory and is limited to 1Gi of memory.")
    assert sup.status == CONTRADICTED and sup.quantity == ("512Mi", "1Gi")
    assert quantity_conflict("Write throughput is 250 MB/s.", "Read throughput is 250 MB/s and write throughput is 100 MB/s.") == ("250 MB/s", "100 MB/s")
    assert quantity_conflict("Read throughput is 250 MB/s.", "Read throughput is 250 MB/s and write throughput is 100 MB/s.") is None


def test_writing_issues_do_not_accept_a_figure_of_something_else() -> None:
    body = "## Sizing\n\nThe database requires 8 GB of memory. The server timeout is 30 seconds.\n"
    flagged = [i.claim for i in writing_issues(body, support="The database requires 8 GB of storage. The client timeout is 30 seconds.") if i.code == "number"]
    assert flagged == ["The database requires 8 GB of memory.", "The server timeout is 30 seconds."]
    assert [i for i in writing_issues(body, support="The database requires 8 GB of memory. The server timeout is 0.5 minutes.") if i.code == "number"] == []


def test_a_rewording_with_the_same_numbers_is_not_a_contradiction_kan_175() -> None:
    from app.quantities import unread_figure

    assert [q.raw for q in quantities_of("a 90-day lifetime and a 512-MiB limit")] == ["90-day", "512-MiB"]
    claim = "Rotating every 90 days, with renewal at 60 days, leaves 30 days to notice a failure."
    same = "Renewing 60 days into a 90-day lifetime leaves a 30-day window to notice a failure."
    assert check_support(claim, "", same).status != CONTRADICTED and quantity_conflict(claim, same) is None
    # the same number in another form ("on day 60", "the 60th day"): a person checks it, it is never a contradiction
    for other in ("Certificates rotate every 90 days, with renewal on day 60, which leaves 30 days to notice a failure.",
                  "Certificates rotate every 90 days and renew at the 60th day, which leaves 30 days to notice a failure."):
        s = check_support(claim, "", other)
        assert (other, s.status) == (other, PARTIAL) and "60 days" in s.missing_numbers
    # a figure attached to another part of the sentence ("a 90-day certificate ... renewal at 60 days")
    assert check_support(claim, "", "Rotating a 90-day certificate with renewal at 60 days leaves a 30-day window to notice a failure.").status == PARTIAL
    sixty = quantities_of("renewal at 60 days")[0]
    assert unread_figure(sixty, "renewal on day 60") and not unread_figure(sixty, "renewal on day 45")
    # another number is still a contradiction
    for other, figures in (("Renewing 60 days into a 90-day lifetime leaves a 20-day window to notice a failure.", ("30 days", "20-day")),
                           ("Certificates rotate every 90 days, with renewal at 45 days, which leaves 45 days to notice a failure.", ("60 days", "45 days"))):
        s = check_support(claim, "", other)
        assert (other, s.status, s.quantity) == (other, CONTRADICTED, figures)


def test_an_old_value_is_never_support_and_before_and_after_are_two_states_kan_175() -> None:
    was = "The server timeout was 30 seconds before the update. The server timeout is now 60 seconds."
    for other in (
        was,
        "The server timeout was previously 30 seconds and is currently 60 seconds.",
        "The server timeout used to be 30 seconds, but it is 60 seconds since the 2.0 release.",
        "Before the update, the server timeout was 30 seconds. After the update, the server timeout is 60 seconds.",
    ):
        s = check_support("The server timeout is 30 seconds.", "", other)
        assert (other, s.status, s.quantity) == (other, CONTRADICTED, ("30 seconds", "60 seconds"))
    assert check_support("The server timeout is 30 seconds.", "", "The server timeout was 30 seconds before the update.").status != SUPPORTED
    assert check_support("The server timeout is 60 seconds.", "", was).status == SUPPORTED
    latency = "Before the migration, query latency was 120 ms; after the migration it is 45 ms."
    assert check_support("Query latency dropped from 120 ms to 45 ms after the migration.", "", latency).status == SUPPORTED
    order = check_support("Run the schema check after the migration.", "", "Run the schema check before the migration. After the migration, restart the pods.")
    assert order.status == CONTRADICTED and order.conflict is not None and order.conflict.kind == "order"
