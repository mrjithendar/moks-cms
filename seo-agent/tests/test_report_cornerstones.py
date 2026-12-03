"""D-127: the weekly/monthly briefing lists cornerstone articles due for a substantive update (web app buildReport →
staleCornerstones); the agent's facts let the narrative cite them and the PDF shows them."""

from __future__ import annotations

from app.crews.report import check_numbers, facts, names
from app.reports_pdf import render
from tests.conftest import sample_report
from tests.test_site_report import _pdf_text


def test_the_facts_carry_each_stale_cornerstone_so_the_narrative_may_cite_it() -> None:
    report = sample_report()
    f = {x["label"]: x["value"] for x in facts(report)}
    assert f["cornerstone articles to refresh"] == "1" and f["cornerstone reminder after days"] == "180"
    assert f["cornerstone article 1: Kubernetes 1.30 upgrade guide days since substantive update"] == "252"
    assert f["cornerstone article 1: Kubernetes 1.30 upgrade guide last substantive update"] == "2026-03-01"
    known = names(report)
    assert "Kubernetes 1.30 upgrade guide" in known  # its digits are part of the name, not a figure
    said = 'One cornerstone article is due for a refresh: "Kubernetes 1.30 upgrade guide" has had no substantive update for 252 days (since 2026-03-01); the reminder comes after 180 days.'
    assert check_numbers(said, facts(report), known)["ok"]
    bad = check_numbers('"Kubernetes 1.30 upgrade guide" was last updated 300 days ago.', facts(report), known)
    assert not bad["ok"] and bad["mismatches"] == ["300"]


def test_a_briefing_made_before_cornerstones_has_no_such_facts() -> None:
    report = sample_report()
    del report["staleCornerstones"], report["cornerstoneStaleDays"]
    assert not [x for x in facts(report) if x["label"].startswith("cornerstone")]
    empty = {**sample_report(), "staleCornerstones": []}
    assert {x["label"]: x["value"] for x in facts(empty)}["cornerstone articles to refresh"] == "0"


def test_the_briefing_pdf_lists_the_cornerstone_articles_to_refresh() -> None:
    text = _pdf_text(render(sample_report()))
    assert "Cornerstone articles to refresh" in text and "Kubernetes 1.30 upgrade guide" in text and "2026-03-01" in text and "252" in text
    none = {**sample_report(), "staleCornerstones": []}
    assert "Cornerstone articles to refresh" not in _pdf_text(render(none))
