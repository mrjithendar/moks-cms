"""Quantities with units (KAN-164, D-377): extraction, exact normalisation and comparison, shared with the web app.

tests/fixtures/quantities.json is read by this test and by moks-cms tests/quality-claims.test.ts: a change to
app/quantities.py or src/lib/editorial/quality/quantities.ts fails whichever side was not changed.
"""

import json
import pathlib

from app.flows.writing import writing_issues
from app.quantities import compare_quantities, quantities_of, quantity_claim, strip_quantities
from app.research_evidence import CONTRADICTED, PARTIAL, SUPPORTED, check_support, missing_figures, version_mismatch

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
    # Before KAN-164 a single digit was not a number to check, so "16 GB" supported "8 GB".
    got = check_support(claim, "", "The database requires 16 GB of memory for the index.")
    assert got.status == PARTIAL and got.missing_numbers == ["8 GB"]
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
