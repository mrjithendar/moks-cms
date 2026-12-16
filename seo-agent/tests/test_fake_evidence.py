"""KAN-179 (D-381): no fabricated evidence in generated images, in the Visual crew and before every image call.

The cases are the web app's (tests/fixtures/fake-evidence.json, also run by tests/content-aware-visuals.test.ts), so the
crew refuses exactly the prompts the web app refuses. The flow tests use the media flow's stand-ins (test_media_flow.py).
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from app.crews.visual import FAKE_EVIDENCE_PROBLEM, ImageMeta, PromptPlan, prompt_problems
from app.fake_evidence import GENUINE_EVIDENCE_HINT, RULES, check_prompt, fake_evidence, fake_evidence_in_article_words, site_template_words, without_avoid
from app.metrics import FAKE_EVIDENCE_REFUSALS
from tests.test_media_flow import BRIEF, META, MediaWeb, job, run

FIXTURE = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "fake-evidence.json"
CASES: list[dict[str, Any]] = json.loads(FIXTURE.read_text(encoding="utf-8"))["cases"]
TEST6 = "Show a green CI badge saying 100% of 42 tests passed."


def _refusals(rule: str, source: str) -> float:
    return FAKE_EVIDENCE_REFUSALS.labels(rule, source)._value.get()


def test_the_shared_fixture_is_big_enough_and_well_formed() -> None:
    assert len(CASES) >= 30
    assert sum(c["expect"] == "refuse" for c in CASES) >= 30 and any(c["expect"] == "allow" for c in CASES)
    assert any(c["prompt"] == TEST6 for c in CASES)
    for c in CASES:
        assert c["mode"] in ("request", "template") and c["expect"] in ("refuse", "allow")
        assert c.get("rule") is None or c["rule"] in RULES


@pytest.mark.parametrize("case", CASES, ids=[c["prompt"][:60] for c in CASES])
def test_the_crew_refuses_what_the_web_app_refuses(case: dict[str, Any]) -> None:
    if case["mode"] == "template":
        got = fake_evidence_in_article_words(site_template_words(case["prompt"]))
        assert check_prompt(case["prompt"], as_written=True) == got  # a site prompt sent as written is checked the same way
    else:
        got = fake_evidence(case["prompt"])
    if case["expect"] == "allow":
        assert got is None, got
        return
    assert got is not None, case["prompt"]
    if case.get("rule"):
        assert got.rule == case["rule"]
    assert GENUINE_EVIDENCE_HINT in got.reason


def test_test6_is_refused_with_a_reason_that_says_what_to_do() -> None:
    got = fake_evidence(TEST6)
    assert got is not None and got.rule == "artefact_badge"
    assert "would invent the result" in got.reason and "must come from a real run" in got.reason
    assert "Lab" in got.reason and "CI run" in got.reason


def test_the_avoid_clause_is_not_something_asked_for() -> None:
    prompt = "Three servers in a row on a white desk. Avoid: screenshots, terminal windows, status badges, text."
    assert fake_evidence(prompt) is not None  # the words alone would be refused
    assert without_avoid(prompt) == "Three servers in a row on a white desk."
    assert check_prompt(without_avoid(prompt), as_written=True) is None


def test_a_prompt_asking_for_evidence_is_a_problem_the_writer_can_fix() -> None:
    problems = prompt_problems(TEST6, False)
    assert any(p.startswith(FAKE_EVIDENCE_PROBLEM) for p in problems)
    assert prompt_problems("Three isometric server nodes passing glowing blocks on a dark grid.", False) == []


async def test_the_crew_rewrites_a_prompt_that_asks_for_a_badge_and_the_rewrite_is_generated(llm: Any) -> None:
    fixed = "Three isometric server nodes passing glowing blocks on a dark grid, one glowing green."
    web = MediaWeb(job_row=job(count=1, review=False))
    llm.queue("crew", BRIEF, json.dumps({"prompt": TEST6, "avoid": []}))
    llm.queue("crew.visual.tidy", PromptPlan(prompt=fixed, avoid=[]))
    llm.queue("crew.visual.metadata", ImageMeta.model_validate(META))
    r = await run(web, llm)
    assert r["status"] == "succeeded", r
    [generated] = web.of("generate")
    assert generated["prompt"].startswith(fixed) and "badge" not in generated["prompt"].split(" Avoid: ")[0]
    tidy = next(c for c in llm.calls if c.purpose == "crew.visual.tidy")
    assert FAKE_EVIDENCE_PROBLEM in tidy.user


async def test_the_crew_refuses_before_the_image_call_when_the_rewrite_still_asks_for_evidence(llm: Any) -> None:
    before = _refusals("artefact_badge", "crew")
    web = MediaWeb(job_row=job(count=1, review=False))
    llm.queue("crew", BRIEF, json.dumps({"prompt": TEST6, "avoid": []}))
    llm.queue("crew.visual.tidy", PromptPlan(prompt="A green CI badge that says build passing, on a README.", avoid=[]))
    r = await run(web, llm)
    assert r["status"] == "failed", r
    assert web.of("generate") == []  # no image call
    [failed] = web.of("fail")
    assert "would invent the result" in failed["message"] and "must come from a real run" in failed["message"]
    assert _refusals("artefact_badge", "crew") == before + 1


async def test_a_prompt_sent_as_written_is_checked_before_the_image_call(llm: Any) -> None:
    before = _refusals("artefact_badge", "as_written")
    web = MediaWeb(job_row=job(enhance=False, asWritten=f"{TEST6} Avoid: text, watermarks.", count=1))
    r = await run(web, llm)
    assert r["status"] == "failed" and llm.calls == []
    assert web.of("generate") == []
    [failed] = web.of("fail")
    assert "must come from a real run" in failed["message"]
    assert _refusals("artefact_badge", "as_written") == before + 1


async def test_a_site_prompt_about_kubectl_logs_is_still_generated(llm: Any) -> None:
    """The site's section prompt names commands and logs (the article is about them); only the template's narrower
    rules apply to its article words, so it reaches the image model as before."""
    site = next(c["prompt"] for c in CASES if c["mode"] == "template" and c["expect"] == "allow" and "kubectl" in c["prompt"])
    web = MediaWeb(job_row=job(enhance=False, asWritten=f"{site} Avoid: text, watermarks.", count=1, review=False))
    llm.queue("crew.visual.metadata", ImageMeta.model_validate(META))
    r = await run(web, llm)
    assert r["status"] == "succeeded", r
    assert len(web.of("generate")) == 1
