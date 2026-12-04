"""The research gate (D-152): the Editorial crew writes only when its research read enough independent sources."""

from __future__ import annotations

from typing import Any

from app.crews.editorial import CLAIMS_RULE_RESEARCH, CLAIMS_RULE_WRITE, CrewResult
from app.crews.research_gate import GATE_MARKER, check_research, independent_sources, make_guardrail, minimum
from app.main import memory_container
from app.schemas import NewArticleDraft
from tests.conftest import CALENDAR, DRAFT, FakeWebApp, settings

DOCS = ["https://kubernetes.io/docs/concepts/storage/volumes/", "https://kubernetes.io/blog/2027/06/csi/"]


def test_no_minimum_for_evergreen_without_a_setting_one_for_news_and_the_owners_when_set() -> None:
    assert check_research("notes", [], {})[0] is True  # evergreen, no minimum set: as before
    assert check_research("notes", [], {"collection": "news"})[0] is False  # news is never written from nothing
    assert check_research("notes", DOCS, {"collection": "news"})[0] is True
    ok, why = check_research("notes", DOCS, {"researchRules": {"minSources": 2}})
    assert ok is False and why.startswith(GATE_MARKER) and "1 independent source(s) read (kubernetes.io); at least 2" in why
    assert check_research("notes", [*DOCS, "https://github.com/kubernetes/enhancements/issues/1"], {"researchRules": {"minSources": 2}})[0] is True


def test_news_counts_the_outlets_that_reported_it_and_has_its_own_minimum() -> None:
    brief = {"collection": "news", "researchRules": {"minSources": 1, "minSourcesNews": 3}, "sources": [{"url": "https://www.theregister.com/x"}, {"url": "https://kubernetes.io/blog/y"}, {"url": "http://insecure.example/z"}]}
    assert minimum(brief) == 3
    assert independent_sources(DOCS, brief) == ["kubernetes.io", "theregister.com"]
    ok, why = check_research("notes", DOCS, brief)
    assert ok is False and "for time-sensitive news" in why
    brief["sources"].append({"url": "https://lwn.net/Articles/1"})
    assert check_research("notes", DOCS, brief)[0] is True


def test_empty_notes_always_fail_and_first_hand_or_revision_skip_the_minimum() -> None:
    assert check_research("  ", DOCS, {"authorNotes": "I ran it"})[0] is False
    assert check_research("notes", [], {"authorNotes": "I migrated our clusters last week", "researchRules": {"minSources": 3}})[0] is True
    assert check_research("notes", [], {"currentDraft": "## Draft", "researchRules": {"minSources": 3}})[0] is True


def test_the_guardrail_answers_crewai_and_the_rules_are_in_the_prompts() -> None:
    class Out:
        raw = "Bullets with [confirmed] facts"

    from app.metrics import REGISTRY

    def n(result: str) -> float:
        return REGISTRY.get_sample_value("seo_editorial_research_gate_total", {"result": result}) or 0.0

    before = {r: n(r) for r in ("passed", "insufficient", "exempt")}
    fetched: list[str] = []
    g = make_guardrail(fetched, {"intent": "news"})
    assert g(Out())[0] is False
    fetched.append(DOCS[0])  # the crew's fetch callback fills the same list during the run
    ok, out = g(Out())
    assert ok is True and out.raw == Out.raw
    assert make_guardrail([], {"authorNotes": "I ran this myself."})(Out())[0] is True
    assert {r: n(r) - before[r] for r in before} == {"passed": 1, "insufficient": 1, "exempt": 1}
    assert "[confirmed]" in CLAIMS_RULE_RESEARCH and "[unconfirmed]" in CLAIMS_RULE_WRITE


async def test_new_article_flow_marks_research_failed_and_writes_nothing(llm: Any) -> None:
    web = FakeWebApp()

    class Ed:
        async def run(self, brief: dict[str, Any], **kw: Any) -> CrewResult:
            reason = f"Task failed guardrail validation after 1 retries. Last error: {GATE_MARKER}: 0 independent source(s) read (none); at least 1 are needed before writing."
            d = NewArticleDraft(title="", slug_suggestion="", meta_description="", outline=[], body_mdx="", incomplete=True, incomplete_reason=reason)
            return CrewResult(d, "incomplete", 4000, 0.02, [], [])

    c = memory_container(settings(), llm=llm, web=web, editorial_crew=lambda: Ed())
    r = await c.runner.kickoff("new_article_flow", {"draft_id": DRAFT, "calendar_id": CALENDAR}, triggered_by="manual")
    out = await c.runner.wait(r["run_id"], 30)
    assert out["outputs"]["outcome"] == "research_failed"
    status = [args for name, args in web.calls if name == "status"][-1]
    assert status[1] == "generation_failed" and status[2].startswith("Research insufficient: 0 independent source(s) read")
    assert DRAFT not in web.drafts or "document" not in web.drafts[DRAFT]  # nothing saved
