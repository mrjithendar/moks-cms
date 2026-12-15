"""D-346: Rewrite sections (draft_topic_flow with `sections`) and the writing checks in the drafting flow.

Mocked: the web app (FakeWebApp, whose save_sections stands in for POST /calendar/{id}/sections: a dry run, then the
splice) and the Content Writer (`run_agent` through deps.extra). Real: the flow, its checks and the writing lint. The
splice itself (hash guard, other sections untouched, approvals invalidated) is the web app's: tests/editorial-sections.test.ts.
"""

from __future__ import annotations

from typing import Any

from app.agents import schemas as a
from tests.test_research_drafting import BODY, CAL, INPUTS, Agents, BriefWeb, container, settle_all, stored_brief, writer_output

H1 = "a" * 64
H2 = "b" * 64
TARGETS = [{"heading": "Why rotate", "base_hash": H1}, {"heading": "Verify", "base_hash": H2}]


class SectionWeb(BriefWeb):
    """An item whose post holds a written draft: Rewrite sections reads it as currentDraft."""

    current: str = BODY

    async def calendar_brief(self, calendar_id: str) -> dict[str, Any]:
        return {**(await super().calendar_brief(calendar_id)), "currentDraft": self.current}


async def section_web(**over: Any) -> SectionWeb:
    web = SectionWeb(**over)
    await web.save_research({"runId": "r0", "calendarId": CAL, "status": "complete", **{k: v for k, v in stored_brief().items() if k not in ("id", "status")}})
    return web


def rewritten(*pairs: tuple[str, str], **over: Any) -> a.WriterOutput:
    return writer_output(sections=[a.SectionText(heading=h, body_mdx=b) for h, b in pairs], **over)


GOOD = (("Why rotate", "A short-lived certificate limits what a leaked key can do."), ("verify", "Run `kubectl describe certificate` and read its Ready condition."))


async def run(web: SectionWeb, agents: Agents, **inputs: Any) -> dict[str, Any]:
    c = container(web, agents)
    await c.runner.kickoff("draft_topic_flow", {**INPUTS, "research_id": None, "sections": TARGETS, **inputs}, triggered_by="manual")
    runs = await settle_all(c, 1)
    assert list(runs) == ["draft_topic_flow"]  # a section rewrite starts no images flow
    return runs["draft_topic_flow"]


async def test_only_the_chosen_sections_are_written_checked_against_the_live_post_and_saved() -> None:
    web = await section_web()
    agents = Agents(writer=[rewritten(*GOOD)])
    r = await run(web, agents, feedback="Rewrite only the sections listed. The editor asks: shorter")
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "sections_saved"
    assert r["outputs"]["result"]["sections"] == ["Why rotate", "Verify"] and r["outputs"]["result"]["version"] == 7
    ((_w, inp, _tags),) = agents.calls
    assert inp.sections_to_rewrite == ["Why rotate", "Verify"] and "## Verify" in inp.current_draft and "shorter" in inp.feedback
    dry, real = (b for n, b in web.calls if n == "save_sections")
    assert dry["dryRun"] is True and real["dryRun"] is False and dry["draftId"] == INPUTS["draft_id"]
    # Each section goes back with the hash it was picked with (the heading as asked, whatever case the writer used).
    assert [(x["heading"], x["base_hash"]) for x in real["sections"]] == [("Why rotate", H1), ("Verify", H2)]
    assert real["document"]["mode"] == "sections" and "publish" not in [n for n, _ in web.calls]
    # The ordinary draft save is never used: the web app splices into the post itself.
    assert not any(n == "save" for n, _ in web.calls)


async def test_a_missing_section_goes_back_to_the_writer_once() -> None:
    web = await section_web()
    agents = Agents(writer=[rewritten(GOOD[0]), rewritten(*GOOD)])
    r = await run(web, agents)
    assert r["outputs"]["outcome"] == "sections_saved" and r["outputs"]["result"]["attempts"] == 2
    second = agents.calls[1][1]
    assert "“Verify” was not returned" in second.notes


async def test_a_section_with_its_own_h2_is_refused() -> None:
    web = await section_web()
    bad = (("Why rotate", "## Another heading\n\nText."), GOOD[1])
    agents = Agents(writer=[rewritten(*bad), rewritten(*bad)])
    r = await run(web, agents)
    assert r["outputs"]["outcome"] == "generation_failed" and r["status"] == "failed"
    assert not any(n == "save_sections" for n, _ in web.calls)


async def test_a_section_the_editor_changed_since_stops_the_run_without_writing_again() -> None:
    web = await section_web(sections_answers=[{"ok": False, "dryRun": True, "errors": [], "flags": [], "conflicts": ["Verify"]}])
    agents = Agents(writer=[rewritten(*GOOD), rewritten(*GOOD)])
    r = await run(web, agents)
    assert r["outputs"]["outcome"] == "generation_failed" and len(agents.calls) == 1  # writing again cannot help
    reason = [args for n, args in web.calls if n == "status"][-1][2]
    assert "“Verify” changed in the post since it was picked" in reason
    assert [b["dryRun"] for n, b in web.calls if n == "save_sections"] == [True]


async def test_a_conflict_at_save_time_fails_the_draft_and_writes_nothing() -> None:
    web = await section_web(sections_answers=[{"ok": False, "dryRun": True, "errors": [], "flags": [], "conflicts": []}, {"ok": False, "conflicts": ["Why rotate"]}])
    agents = Agents(writer=[rewritten(*GOOD)])
    r = await run(web, agents)
    assert r["outputs"]["outcome"] == "generation_failed"
    assert web.drafts[INPUTS["draft_id"]]["status"] == "generation_failed"


async def test_a_post_with_no_text_has_no_sections_to_rewrite() -> None:
    web = await section_web()
    web.current = "   "
    agents = Agents(writer=[])
    r = await run(web, agents)
    assert r["outputs"]["outcome"] == "generation_failed" and agents.calls == []


async def test_the_web_app_s_errors_on_the_whole_article_go_back_to_the_writer() -> None:
    web = await section_web(sections_answers=[{"ok": False, "dryRun": True, "errors": ["body: a code fence is not closed"], "flags": [], "conflicts": []}])
    agents = Agents(writer=[rewritten(*GOOD), rewritten(*GOOD)])
    r = await run(web, agents)
    assert r["outputs"]["outcome"] == "sections_saved" and "a code fence is not closed" in agents.calls[1][1].notes


# --- the writing checks in a full draft ---------------------------------------------------------------------------------


GENERIC = "In today's fast-paced world, certificates matter more than ever.\n\n" + BODY.split("\n\n", 1)[1]


async def test_a_generic_opening_goes_back_to_the_writer_and_the_second_draft_is_saved() -> None:
    web = await section_web()
    agents = Agents(writer=[writer_output(body_mdx=GENERIC), writer_output()])
    c = container(web, agents)
    await c.runner.kickoff("draft_topic_flow", {**INPUTS, "research_id": None}, triggered_by="manual")
    runs = await settle_all(c, 2)
    assert runs["draft_topic_flow"]["outputs"]["outcome"] == "draft_ready" and runs["draft_topic_flow"]["outputs"]["result"]["attempts"] == 2
    assert "the reader's problem or the answer instead of" in agents.calls[1][1].notes


async def test_on_the_last_attempt_the_writing_issues_become_warnings_for_the_editor() -> None:
    web = await section_web()
    agents = Agents(writer=[writer_output(body_mdx=GENERIC), writer_output(body_mdx=GENERIC)])
    c = container(web, agents)
    await c.runner.kickoff("draft_topic_flow", {**INPUTS, "research_id": None}, triggered_by="manual")
    runs = await settle_all(c, 2)
    assert runs["draft_topic_flow"]["outputs"]["outcome"] == "draft_ready"
    flags = web.drafts[INPUTS["draft_id"]]["document"]["fact_check_flags"]
    assert any(f.get("check") == "writing:generic_intro" and f.get("severity") == "warning" for f in flags)


async def test_image_requirements_keep_only_sections_the_article_has_and_trim_alt_text() -> None:
    web = await section_web()
    reqs = [
        a.ImageRequirement(purpose="diagram", section="how cert-manager renews", description="Renewal timeline", alt_text="Timeline of a certificate renewed at two thirds of its lifetime"),
        a.ImageRequirement(purpose="diagram", section="A section that does not exist", description="x", alt_text="x"),
        a.ImageRequirement(purpose="cover", section="Verify", description="Cover", alt_text="cert-manager renew cert-manager renew"),
    ]
    agents = Agents(writer=[writer_output(image_requirements=reqs)])
    c = container(web, agents)
    await c.runner.kickoff("draft_topic_flow", {**INPUTS, "research_id": None}, triggered_by="manual")
    await settle_all(c, 2)
    got = web.drafts[INPUTS["draft_id"]]["document"]["image_requirements"]
    assert [(g["purpose"], g["section"]) for g in got] == [("diagram", "How cert-manager renews"), ("cover", "")]
    assert got[1]["alt_text"] == ""  # the keyword twice is stuffing: the image flow writes it from the image
