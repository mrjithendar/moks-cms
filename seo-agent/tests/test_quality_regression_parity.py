"""The web app's quality regression dataset, judged by the Python side too (KAN-176, D-400).

tests/fixtures/quality-regression/ holds the labelled cases the web app runs in CI (tests/quality-regression.test.ts).
Its claim cases about figures, contradictions and what a figure belongs to have one plain source excerpt as evidence,
which is exactly what research_evidence.check_support judges for the crews. This test runs those cases through
check_support and requires the same outcome, so the two implementations cannot drift apart:

- supported in the web app is supported here;
- contradicted is contradicted;
- unsupported, outdated or needs review is never supported here (partial or unsupported).

Cases whose evidence carries web-app-only flags (stale, versionMismatch, scope) or no expected verdict are left out.
"""

import json
from pathlib import Path

import pytest

from app.research_evidence import CONTRADICTED, SUPPORTED, check_support

DATASET = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "quality-regression"
CATEGORIES = ("contradiction", "numerical", "association")


def _cases() -> list[dict]:
    out = []
    for category in CATEGORIES:
        for case in json.loads((DATASET / f"{category}.json").read_text())["cases"]:
            given, verdict = case["input"], case["expected"].get("verdict")
            evidence = given.get("evidence") or []
            if given["kind"] != "claim" or not verdict or len(evidence) != 1:
                continue
            if evidence[0]["kind"] != "excerpt" or set(evidence[0]) - {"kind", "text", "ref"}:
                continue
            out.append(case)
    return out


CASES = _cases()


def test_the_shared_cases_are_found() -> None:
    assert len(CASES) >= 60
    assert {c["category"] for c in CASES} == set(CATEGORIES)


@pytest.mark.parametrize("case", CASES, ids=[c["id"] for c in CASES])
def test_python_agrees_with_the_web_app(case: dict) -> None:
    verdict = case["expected"]["verdict"]
    got = check_support(case["input"]["body"], "", case["input"]["evidence"][0]["text"]).status
    if verdict == "supported":
        assert got == SUPPORTED, (case["id"], case["title"], got)
    elif verdict == "contradicted":
        assert got == CONTRADICTED, (case["id"], case["title"], got)
    else:
        assert got != SUPPORTED, (case["id"], case["title"], got)
