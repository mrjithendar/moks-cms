"""image_generation_flow and video_generation_flow (D-112): the Visual crew writes the prompt and judges the results; the
web app holds the job, calls LiteLLM's media API and stores the files.

Stand-ins: MediaWeb below answers the /media-gen/ callbacks as moks-cms/src/lib/media-gen/callbacks.ts does, and
FakeLlm answers the crew's text calls (purpose "crew") and the reviewer's and librarian's vision calls.
"""

from __future__ import annotations

import base64
import json
import uuid
from dataclasses import dataclass, field
from typing import Any

import pytest

from app.crews import config as crew_config
from app.crews.visual import (
    PROMPT_MAX,
    PromptPlan,
    checked_labels,
    cut_prompt,
    drop_quoted,
    final_prompt,
    labelled,
    needs_art_director,
    parse_drawio,
    prompt_problems,
    short_avoid,
    stray_labels,
)
from app.flows import CRON_FLOWS, FLOW_INFO, MCP_KICKOFF_ALLOWLIST, SPECS, check_kickoff
from app.llm_gateway import GatewayError, LlmNotConfigured
from app.main import memory_container
from app.webapp import WebAppError
from tests.conftest import FakeWebApp, settings

JOB = "5b0f4c1e-6a2d-4c35-9a3e-1f2b3c4d5e6f"
JPEG = base64.b64encode(b"\xff\xd8\xff\xe0 fake jpeg").decode()
BRIEF = json.dumps({"subject": "Three nodes passing work", "composition": "centred", "must_include": ["three nodes"], "avoid": ["clutter"]})
PLAN = json.dumps({"prompt": "Three isometric server nodes passing glowing blocks to each other on a dark grid.", "avoid": ["people"]})
GOOD = {"accept": True, "safe": True, "score": 0.9}
BAD = {"accept": False, "safe": True, "score": 0.3, "issues": ["only two nodes"], "missing": ["third node"], "advice": "Show exactly three nodes."}
META = {"filename": "three-nodes-passing-work", "title": "Three nodes sharing work", "alt": "Three blue server blocks passing glowing cubes", "caption": "Work moving between nodes.", "description": "An isometric illustration.", "tags": ["kubernetes", "scheduling"]}


def job(**over: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "id": JOB, "kind": "image", "status": "queued", "prompt": "Nodes sharing work", "source": "summary", "title": "Featured image: How nodes share work",
        "purpose": {"id": "featured", "label": "Featured image", "guidance": "One clear subject."},
        "preset": {"id": "isometric", "label": "Isometric architecture", "clauses": ["Style: isometric 3D."], "avoid": "perspective distortion"},
        "controls": {"avoid": "purple"}, "size": "1536x1024", "transparent": False, "seconds": None, "reference": False, "count": 2, "review": True,
        "attempts": 0, "maxAttempts": 2, "article": {"title": "How nodes share work", "summary": "Scheduling across nodes."}, "backend": {"alias": "moks-cms-image", "model": "openai/gpt-image-1"}, "videoTimeoutS": 600,
    }
    base.update(over)
    return base


@dataclass
class MediaWeb(FakeWebApp):
    job_row: dict[str, Any] = field(default_factory=job)
    generate_error: Exception | None = None
    cancel_at: str | None = None  # the callback that finds the job cancelled
    # The web app's answer to a draw.io file (D-209, infographics/jobs.ts completeDrawioJob).
    drawio_answer: dict[str, Any] = field(default_factory=lambda: {"accepted": True, "status": "completed", "format": "drawio", "cells": 5, "labels": 3})
    calls: list[tuple[str, Any]] = field(default_factory=list)
    made: int = 0
    polls: int = 0

    def _note(self, name: str, body: Any) -> None:
        self.calls.append((name, body))
        if self.cancel_at == name:
            raise WebAppError(409, "The job was cancelled.", "cancelled")

    async def media_create(self, body: dict[str, Any]) -> dict[str, Any]:
        self._note("create", body)
        return {"jobId": JOB}

    async def media_job(self, job_id: str, run_id: str) -> dict[str, Any]:
        self._note("job", (job_id, run_id))
        return self.job_row

    async def media_progress(self, job_id: str, body: dict[str, Any]) -> dict[str, Any]:
        self._note("progress", body)
        return {"status": "running"}

    async def media_generate(self, job_id: str, body: dict[str, Any]) -> dict[str, Any]:
        self._note("generate", body)
        if self.generate_error:
            raise self.generate_error
        n = 1 if self.job_row["kind"] == "video" else self.job_row["count"]
        status = "running" if self.job_row["kind"] == "video" else "succeeded"
        outputs = []
        for _ in range(n):
            self.made += 1
            outputs.append({"id": str(uuid.UUID(int=self.made)), "status": status})
        return {"outputs": outputs, "reused": False}

    async def media_poll(self, job_id: str, body: dict[str, Any]) -> dict[str, Any]:
        self._note("poll", body)
        self.polls += 1
        return {"outputs": [{"id": str(uuid.UUID(int=1)), "status": "succeeded" if self.polls > 1 else "running"}]}

    async def media_output(self, output_id: str, job_id: str, run_id: str) -> dict[str, Any]:
        self._note("output", output_id)
        return {"contentType": "image/jpeg", "data": JPEG, "width": 96, "height": 64}

    async def media_complete(self, job_id: str, body: dict[str, Any]) -> dict[str, Any]:
        self._note("complete", body)
        if "drawio" in body:
            return self.drawio_answer
        if "infographic" in body:  # the web app checks the figures and keeps the draft on the job (callbacks.ts)
            return {"status": "completed", "layout": body["infographic"]["layout"], "items": len(body["infographic"]["items"]) - 1, "dropped": 1}
        return {"status": "completed", "media": [{"outputId": o["id"], "src": f"/media/{o['id']}/x.png"} for o in body["outputs"] if o["keep"]]}

    async def media_fail(self, job_id: str, body: dict[str, Any]) -> dict[str, Any]:
        self._note("fail", body)
        return {"status": "failed"}

    def of(self, name: str) -> list[Any]:
        return [b for n, b in self.calls if n == name]


def queue(llm: Any, *, attempts: int = 1, reviews: list[dict[str, Any]] | None = None, metadata: int = 0) -> None:
    from app.crews.visual import ImageMeta, ImageReview

    for _ in range(attempts):
        llm.queue("crew", BRIEF, PLAN)
    llm.queue("crew.visual.review", *[ImageReview.model_validate(r) for r in reviews or []])
    llm.queue("crew.visual.metadata", *[ImageMeta.model_validate(META) for _ in range(metadata)])


async def run(web: MediaWeb, llm: Any, flow: str = "image_generation_flow", inputs: dict[str, Any] | None = None, trigger: str = "manual", **settings_over: Any) -> dict[str, Any]:
    c = memory_container(settings(**settings_over), llm=llm, web=web)

    async def no_sleep(_s: float) -> None:
        return None

    c.runner.deps.sleep = no_sleep
    r = await c.runner.kickoff(flow, inputs if inputs is not None else {"job_id": JOB}, triggered_by=trigger)
    return await c.runner.wait(r["run_id"], 60)


def test_registered_schedulable_manual_never_mcp_and_strict_inputs() -> None:
    for name in ("image_generation_flow", "video_generation_flow"):
        assert name in SPECS and name in CRON_FLOWS and name not in MCP_KICKOFF_ALLOWLIST
        check_kickoff(name, "manual")
        check_kickoff(name, "flow")
        with pytest.raises(Exception):  # noqa: B017
            check_kickoff(name, "mcp")
        assert "Visual crew" in FLOW_INFO[name]["description"]
    model = SPECS["image_generation_flow"].input_model
    assert model.model_validate({"job_id": JOB}).model_dump(exclude_none=True) == {"job_id": JOB}
    model.model_validate({"prompt": "A calm picture of three nodes", "count": 2})
    for bad in ({}, {"prompt": "short"}, {"job_id": "x"}, {"prompt": "A calm picture of three nodes", "model": "gpt-image-1"}, {"prompt": "A calm picture of three nodes", "count": 9}):
        with pytest.raises(Exception):  # noqa: B017 - pydantic's ValidationError
            model.model_validate(bad)
    # One run per job, and per identical request.
    target = SPECS["image_generation_flow"].target
    assert target({"job_id": JOB}) == f"job:{JOB}"
    assert target({"prompt": "a"}) == target({"prompt": "a"}) != target({"prompt": "b"})


def test_the_visual_crew_is_in_the_catalogue_and_editable() -> None:
    crew = crew_config.registry()["visual"]
    assert [a.key for a in crew.agents] == ["art_director", "prompt_engineer", "reviewer", "librarian", "infographic_writer", "diagram_writer"]
    assert [t.key for t in crew.tasks] == ["brief", "prompt", "review", "metadata", "infographic", "drawio"]
    assert crew.prompt_version == "visual-crew-v6"
    crew_config.validate(crew, {"agents": {"reviewer": {"backstory": "Strict."}}, "tasks": {"brief": {"instructions": "Plan one {kind}."}}})


def test_prompt_composition_and_when_a_brief_is_needed() -> None:
    p = final_prompt(PromptPlan(prompt="Three   nodes.", avoid=["people", "People"]), job())
    assert p == "Three nodes. Avoid: people, perspective distortion, purple, text, letters, watermarks, logos."
    assert needs_art_director(job())
    assert not needs_art_director({"purpose": {"id": "custom"}, "article": None})


# The Labelled diagram look (web app preset labels: true), an article cover's default since 2026-12-01.
ARTICLE_TEXT = "Terraform creates the servers and Cloudflare DNS. Ansible installs k3s and HAProxy on the workers. The Istio gateway ends TLS."


def labelled_job(**over: Any) -> dict[str, Any]:
    return job(
        preset={"id": "labelled-diagram", "label": "Labelled diagram", "clauses": ["Style: clean flat technical diagram."], "avoid": "logos, small text, gibberish lettering", "labels": True},
        article={"title": "Building a Contabo k3s Cluster", "summary": "One GitHub Actions workflow.", "content": ARTICLE_TEXT},
        controls={},
        **over,
    )


def test_a_labelled_look_keeps_its_labels_and_only_the_articles_words() -> None:
    lj = labelled_job()
    assert labelled(lj) and not labelled(job())
    assert needs_art_director({"purpose": {"id": "custom"}, "article": None, "preset": {"labels": True}})  # labels are planned in the brief
    # Words the article does not contain are dropped; case, quotes and spacing do not matter; no duplicates.
    kept, dropped = checked_labels(["Terraform", "“Ansible”", "github  actions", "terraform", "Kubernetes control plane", "Load balancer", "Istio gateway"], lj)
    assert kept == ["Terraform", "Ansible", "github actions", "Istio gateway"] and dropped == ["Kubernetes control plane", "Load balancer"]
    assert checked_labels([f"Label {i}" for i in range(12)], {"prompt": " ".join(f"Label {i}" for i in range(12))})[0] == [f"Label {i}" for i in range(10)]
    # Nothing that bans all text is added or kept; a qualified ban stays.
    p = final_prompt(PromptPlan(prompt='Boxes "Terraform" and "Ansible".', avoid=["Any readable text, letters or numbers", "text", "people", "words other than the labels"]), lj)
    assert p == 'Boxes "Terraform" and "Ansible". Avoid: people, words other than the labels, logos, small text, gibberish lettering, any words other than the quoted labels, misspelled or invented words, watermarks.'
    # Without labels nothing changes.
    assert final_prompt(PromptPlan(prompt="Nodes.", avoid=["text"]), job()).endswith("Avoid: perspective distortion, purple, text, letters, watermarks, logos.")


async def test_a_labelled_cover_plans_checks_and_reviews_the_articles_labels(llm: Any) -> None:
    from app.crews.visual import ImageMeta, ImageReview

    web = MediaWeb(job_row=labelled_job(count=1))
    brief = json.dumps({"subject": "How the cluster is built", "composition": "three bands", "labels": ["Terraform", "Ansible", "HAProxy", "Istio gateway", "Load balancer"], "avoid": ["any readable text"]})
    plan = json.dumps({"prompt": 'A flat diagram: a box "Terraform" leads to "Ansible", then "HAProxy" and "Istio gateway".', "avoid": ["text", "people"]})
    llm.queue("crew", brief, plan)
    llm.queue("crew.visual.review", ImageReview.model_validate(GOOD))
    llm.queue("crew.visual.metadata", ImageMeta.model_validate(META))
    r = await run(web, llm)
    assert r["status"] == "succeeded", r

    brief_call, prompt_call, review_call = llm.calls[0], llm.calls[1], llm.calls[2]
    assert "This look has labels" in brief_call.user and '"labels": ["..."]' in brief_call.user
    assert ARTICLE_TEXT in brief_call.user  # the labels come from the article's text
    assert "write every label from the brief's labels in double quotes" in prompt_call.user
    # The reviewer checks exactly the labels found in the article; the invented one is gone everywhere it is kept.
    assert 'The only words allowed are these labels: ["Terraform", "Ansible", "HAProxy", "Istio gateway"]' in review_call.user
    assert "This look has no words" not in review_call.user
    [done] = web.of("complete")
    assert done["brief"]["labels"] == ["Terraform", "Ansible", "HAProxy", "Istio gateway"]
    [generated] = web.of("generate")
    assert '"Terraform"' in generated["prompt"] and "Avoid: people, logos, small text, gibberish lettering, any words other than the quoted labels" in generated["prompt"]
    assert ", text," not in generated["prompt"] and "letters" not in generated["prompt"]


async def test_improve_my_prompt_off_runs_the_flow_with_the_prompt_as_written(llm: Any) -> None:
    """2026-12-01: the crew's rewrites made "comedy" images. Off, the run is still this flow (logged, reviewed, described)
    but no text model writes a brief or a prompt: every attempt sends the person's words as the web app composed them."""
    from app.crews.visual import ImageMeta, ImageReview

    written = "Four servers in a row on a white desk. Avoid: purple."
    web = MediaWeb(job_row=job(enhance=False, asWritten=f"  {written} ", count=1, maxAttempts=2))
    llm.queue("crew.visual.review", ImageReview.model_validate(BAD), ImageReview.model_validate(GOOD))
    llm.queue("crew.visual.metadata", ImageMeta.model_validate(META))
    r = await run(web, llm)
    assert r["status"] == "succeeded", r
    assert [g["prompt"] for g in web.of("generate")] == [written, written]  # a turned-down image is made again, not re-planned
    assert [c.purpose for c in llm.calls] == ["crew.visual.review", "crew.visual.review", "crew.visual.metadata"]  # no brief, no prompt writing
    review_call = llm.calls[0]
    assert written in review_call.user and "There is no brief" in review_call.user  # judged against the prompt as written
    assert '<data name="purpose"' not in review_call.user and "crowded" in review_call.user  # no purpose rules (run #15); the quality checks
    assert "This look has no words" not in review_call.user  # the person's own prompt may ask for words
    [done] = web.of("complete")
    assert done["finalPrompt"] == written and done["brief"] == {}
    assert [o["keep"] for o in done["outputs"]] == [False, True] and done["outputs"][1]["metadata"]["alt"] == META["alt"]
    assert web.of("progress")[0]["message"] == "Your prompt, as written"


async def test_improve_my_prompt_off_with_nothing_to_send_fails_and_says_why(llm: Any) -> None:
    web = MediaWeb(job_row=job(enhance=False, asWritten="   "))
    r = await run(web, llm)
    assert r["status"] == "failed" and llm.calls == []
    [failed] = web.of("fail")
    assert "Improve my prompt with AI" in failed["message"] and web.of("generate") == []


# 2026-12-01, run #13 (Editorial, "Improve my prompt with AI" on): the brief planned four labels, the prompt asked for
# them and then ended "Avoid: … text, letters", 1,512 characters of prompt and ~1,300 of avoid naming the octocat.
RUN13_AVOID = [
    "Logos, brand marks, trademarks, or the GitHub, Kubernetes or k3s logos and mascots (e.g. the octocat)",
    "Real people, faces, or hands",
    "Generic padlock-and-shield stock clichés as the only content",
    "Transparent background",
]


def test_the_crews_avoid_list_is_a_few_plain_words() -> None:
    assert short_avoid([*RUN13_AVOID, "real people, faces, or hands", "clutter (busy scenes)", "a", "b", "c", "d"]) == [
        "Real people, faces, or hands", "Transparent background", "clutter", "a", "b", "c"]
    p = final_prompt(PromptPlan(prompt="Three nodes.", avoid=RUN13_AVOID), job())
    assert "octocat" not in p and "padlock" not in p and p.endswith("Avoid: real people, faces, or hands, transparent background, perspective distortion, purple, text, letters, watermarks, logos.")


def test_prompt_problems_and_the_last_resort_cut() -> None:
    labelled_ask = 'A wall with a tunnel labelled "SSH tunnel". A cluster of nodes. Soft light.'
    assert prompt_problems(labelled_ask, words=False) == ["it asks for no labels, captions or other text: this look has no words"]
    assert prompt_problems(labelled_ask, words=True) == []
    assert prompt_problems("x " * 700, words=False)[0].startswith(f"it is at most {PROMPT_MAX} characters")
    assert cut_prompt(labelled_ask, words=False) == "A cluster of nodes. Soft light."
    long = " ".join(f"Sentence number {i} describes one more thing." for i in range(60))
    cut = cut_prompt(long, words=False)
    assert len(cut) <= PROMPT_MAX and cut.endswith(".") and prompt_problems(cut, False) == []


async def test_a_look_without_words_gets_no_labels_and_a_short_clean_prompt(llm: Any) -> None:
    from app.crews.visual import ImageMeta, ImageReview

    web = MediaWeb(job_row=job(count=1, review=False))  # isometric: a look without labels
    brief = json.dumps({"subject": "CI reaches a locked cluster", "labels": ["GitHub Actions", "SSH tunnel"], "must_include": ["a", "b", "c", "d", "e", "f"], "avoid": RUN13_AVOID})
    plan = json.dumps({"prompt": 'A runner labelled "GitHub Actions" sends work through a narrow tunnel to a cluster. ' + "Soft light, navy and amber. " * 40, "avoid": ["text"]})
    llm.queue("crew", brief, plan)
    llm.queue("crew.visual.tidy", PromptPlan(prompt="A runner sends work through a narrow amber tunnel into a walled cluster of nodes. Soft light, navy and amber.", avoid=[]))
    llm.queue("crew.visual.metadata", ImageMeta.model_validate(META))
    r = await run(web, llm)
    assert r["status"] == "succeeded", r
    brief_call, prompt_call, tidy_call = llm.calls[0], llm.calls[1], llm.calls[2]
    assert "This look has no words" in brief_call.user and '"labels"' not in brief_call.user.split("Return one JSON object", 1)[1].split("\n", 1)[0]
    assert "This look has no words" in prompt_call.user
    assert tidy_call.purpose == "crew.visual.tidy" and "no labels" in tidy_call.user and tidy_call.max_tokens == 800
    [generated] = web.of("generate")
    assert generated["prompt"].startswith("A runner sends work through a narrow amber tunnel") and '"GitHub Actions"' not in generated["prompt"]
    assert generated["prompt"].endswith("Avoid: perspective distortion, purple, text, letters, watermarks, logos.")  # the crew's "text" is the fixed list's
    [done] = web.of("complete")
    assert "labels" not in done["brief"] and len(done["brief"]["must_include"]) == 4
    assert done["brief"]["avoid"] == ["Real people, faces, or hands", "Transparent background"]
    _ = ImageReview  # no review in this job


async def test_a_prompt_that_is_only_too_long_is_cut_at_a_sentence_without_a_call(llm: Any) -> None:
    """Run #14: the rewrite of a 1,023-character prompt hit its token limit ($0.022, 15 s) and the cut lost the palette."""
    from app.crews.visual import ImageMeta

    web = MediaWeb(job_row=job(count=1, review=False))
    fits = "A runner sends work through a tunnel to a walled cluster. " * 8 + "Palette: navy and amber."  # 489 characters
    long = " ".join(f"Element {i} sits on the left in soft light." for i in range(50))
    llm.queue("crew", BRIEF, json.dumps({"prompt": fits, "avoid": []}), BRIEF, json.dumps({"prompt": long, "avoid": []}))
    llm.queue("crew.visual.metadata", ImageMeta.model_validate(META), ImageMeta.model_validate(META))
    r = await run(web, llm)
    assert r["status"] == "succeeded", r
    assert web.of("generate")[0]["prompt"].startswith(fits)  # under the limit: untouched, palette kept
    web2 = MediaWeb(job_row=job(count=1, review=False))
    r = await run(web2, llm)
    sent = web2.of("generate")[0]["prompt"].split(" Avoid: ")[0]
    assert len(sent) <= PROMPT_MAX and sent.endswith(".")
    assert "crew.visual.tidy" not in [c.purpose for c in llm.calls]


async def test_a_rewrite_that_still_asks_for_text_is_cut_and_the_run_goes_on(llm: Any) -> None:
    from app.crews.visual import ImageMeta

    web = MediaWeb(job_row=job(count=1, review=False))
    asks = 'A gate labelled "SSH tunnel". A cluster of nodes behind it. Soft light, navy and amber.'
    llm.queue("crew", BRIEF, json.dumps({"prompt": asks, "avoid": []}))
    llm.queue("crew.visual.tidy", PromptPlan(prompt=asks, avoid=[]))  # still asks for text
    llm.queue("crew.visual.metadata", ImageMeta.model_validate(META))
    r = await run(web, llm)
    assert r["status"] == "succeeded", r
    assert web.of("generate")[0]["prompt"].split(" Avoid: ")[0] == "A cluster of nodes behind it. Soft light, navy and amber."


def test_the_crews_avoid_list_does_not_repeat_the_fixed_one() -> None:
    p = final_prompt(PromptPlan(prompt="Three nodes.", avoid=["Any text or letters", "Logos", "clutter"]), job())
    assert p.endswith("Avoid: clutter, perspective distortion, purple, text, letters, watermarks, logos.")


def test_a_label_the_article_does_not_contain_is_a_prompt_problem_and_the_last_resort_drops_it() -> None:
    labels = ["Terraform", "Ansible"]
    p = 'A box "Terraform" leads to “Ansible”, then "Load balancer". Soft light.'
    assert stray_labels(p, labels) == ["Load balancer"]
    assert any("remove Load balancer" in x for x in prompt_problems(p, words=True, labels=labels))
    assert prompt_problems(p, words=True) == []  # without the checked labels nothing is known to be stray
    assert drop_quoted(p, ["Load balancer"]) == 'A box "Terraform" leads to “Ansible”. Soft light.'


async def test_a_dropped_label_quoted_in_the_prompt_goes_back_to_the_prompt_writer(llm: Any) -> None:
    """The prompt writer works from the brief before checked_labels drops the labels the article does not contain: a
    dropped label quoted in the prompt was drawn, then the reviewer turned the image down for an extra word."""
    from app.crews.visual import ImageMeta, ImageReview

    web = MediaWeb(job_row=labelled_job(count=1))
    brief = json.dumps({"subject": "How the cluster is built", "labels": ["Terraform", "Ansible", "Load balancer"]})
    plan = json.dumps({"prompt": 'A flat diagram: a box "Terraform" leads to "Ansible", then "Load balancer".', "avoid": []})
    llm.queue("crew", brief, plan)
    llm.queue("crew.visual.tidy", PromptPlan(prompt='A flat diagram: a box "Terraform" leads to a box "Ansible".', avoid=[]))
    llm.queue("crew.visual.review", ImageReview.model_validate(GOOD))
    llm.queue("crew.visual.metadata", ImageMeta.model_validate(META))
    r = await run(web, llm)
    assert r["status"] == "succeeded", r
    tidy = next(c for c in llm.calls if c.purpose == "crew.visual.tidy")
    assert "remove Load balancer" in tidy.user
    [generated] = web.of("generate")
    assert "Load balancer" not in generated["prompt"] and '"Ansible"' in generated["prompt"]


async def test_brief_prompt_generate_review_metadata_store(llm: Any) -> None:
    web = MediaWeb()
    queue(llm, reviews=[GOOD, BAD], metadata=1)
    r = await run(web, llm)
    assert r["status"] == "succeeded", r
    assert r["outputs"]["outcome"] == "done" and r["outputs"]["result"]["kept"] == 1 and r["outputs"]["result"]["attempts"] == 1

    [generated] = web.of("generate")
    assert generated["attempt"] == 1 and generated["runId"] == r["run_id"]
    assert generated["prompt"].startswith("Three isometric server nodes") and "Avoid: people, perspective distortion, purple" in generated["prompt"]
    [done] = web.of("complete")
    kept = [o for o in done["outputs"] if o["keep"]]
    assert len(kept) == 1 and kept[0]["metadata"]["alt"] == META["alt"] and kept[0]["review"]["accept"] is True
    assert [o["review"]["issues"] for o in done["outputs"] if not o["keep"]] == [["only two nodes", "missing: third node"]]
    assert done["brief"]["subject"] == "Three nodes passing work"
    assert web.of("fail") == []

    # Every model call went through this service's LLM: the crew's text calls and the two vision kinds, on the alias.
    purposes = [c.purpose for c in llm.calls]
    assert purposes == ["crew", "crew", "crew.visual.review", "crew.visual.review", "crew.visual.metadata"]
    assert {c.model for c in llm.calls} == {settings().llm_model}  # LITELLM_MODEL
    assert all(c.images and c.images[0][0] == "image/jpeg" for c in llm.calls[2:])
    assert "How nodes share work" in llm.calls[0].user
    # A look without words (isometric): the reviewer turns down any title, label or grey lines standing in for text
    # (2026-12-05: an Infographic cover with misspelled section titles and placeholder bars).
    assert "This look has no words" in llm.calls[2].user and "standing in for text" in llm.calls[2].user
    # The alt text is written from the image: the metadata call never sees the generation prompt.
    assert "glowing blocks" not in llm.calls[-1].user


async def test_nothing_accepted_retries_with_the_reviewers_advice_then_keeps_nothing(llm: Any) -> None:
    # G-QC-3 (KAN-174, D-390): before, the closest image the reviewer turned down was kept with a note. Now no image is
    # kept: the job fails with code review_rejected and the reviewer's advice, and nothing is described or stored.
    web = MediaWeb(job_row=job(count=1, maxAttempts=2))
    queue(llm, attempts=2, reviews=[BAD, {**BAD, "score": 0.5}])
    r = await run(web, llm)
    assert r["status"] == "failed", r
    assert [g["attempt"] for g in web.of("generate")] == [1, 2]
    assert "Show exactly three nodes." in llm.calls[3].user  # the second brief sees the review
    assert web.of("complete") == []
    assert not any(c.purpose == "crew.visual.metadata" for c in llm.calls)
    [failure] = web.of("fail")
    assert failure["code"] == "review_rejected"
    assert "accepted none of the 2 images after 2 attempts" in failure["message"]
    assert "Show exactly three nodes" in failure["message"]


async def test_unsafe_images_are_never_kept(llm: Any) -> None:
    web = MediaWeb(job_row=job(count=1, maxAttempts=1))
    queue(llm, reviews=[{**BAD, "safe": False, "issues": ["a brand logo"]}])
    r = await run(web, llm)
    assert r["status"] == "failed"
    assert web.of("complete") == []
    [failure] = web.of("fail")
    assert "unsafe" in failure["message"] and failure["code"] == "review_rejected"


async def test_no_review_keeps_everything(llm: Any) -> None:
    web = MediaWeb(job_row=job(review=False))
    queue(llm, metadata=2)
    r = await run(web, llm)
    assert r["status"] == "succeeded" and r["outputs"]["result"]["kept"] == 2
    assert [c.purpose for c in llm.calls] == ["crew", "crew", "crew.visual.metadata", "crew.visual.metadata"]


async def test_a_backend_failure_is_reported_to_the_job(llm: Any) -> None:
    web = MediaWeb(generate_error=WebAppError(402, "LiteLLM refused the request: the budget is used up.", "budget"))
    queue(llm)
    r = await run(web, llm)
    assert r["status"] == "failed"
    [failure] = web.of("fail")
    assert failure["code"] == "budget" and failure["runId"] == r["run_id"]


async def test_a_cancelled_job_stops_the_run_without_writing(llm: Any) -> None:
    web = MediaWeb(cancel_at="generate")
    queue(llm)
    r = await run(web, llm)
    assert r["status"] == "succeeded" and r["outputs"]["outcome"] == "cancelled", r
    assert web.of("complete") == [] and web.of("fail") == []


async def test_a_run_started_from_a_schedule_records_its_own_job(llm: Any) -> None:
    web = MediaWeb(job_row=job(count=1, review=False, article=None, purpose={"id": "custom", "label": "Custom"}))
    llm.queue("crew", PLAN)  # a plain custom request: no art director
    from app.crews.visual import ImageMeta

    llm.queue("crew.visual.metadata", ImageMeta.model_validate(META))
    r = await run(web, llm, inputs={"prompt": "A calm picture of three nodes", "count": 1, "post_id": None}, trigger="cron")
    assert r["status"] == "succeeded", r
    [created] = web.of("create")
    assert created["flow"] == "image_generation_flow" and created["triggeredBy"] == "cron"
    assert created["inputs"] == {"prompt": "A calm picture of three nodes", "count": 1}
    assert [c.purpose for c in llm.calls] == ["crew", "crew.visual.metadata"]


async def test_video_is_polled_and_gets_no_invented_alt_text(llm: Any) -> None:
    web = MediaWeb(job_row=job(kind="video", count=1, review=False, maxAttempts=1))
    queue(llm)
    r = await run(web, llm, flow="video_generation_flow")
    assert r["status"] == "succeeded", r
    assert len(web.of("poll")) == 2 and web.of("output") == []
    [done] = web.of("complete")
    assert "alt" not in done["outputs"][0]["metadata"]
    assert [c.purpose for c in llm.calls] == ["crew", "crew"]


async def test_without_litellm_the_flow_says_so(llm: Any) -> None:
    web = MediaWeb()
    llm.queue("crew", LlmNotConfigured(), LlmNotConfigured(), LlmNotConfigured())
    r = await run(web, llm)
    assert r["status"] == "failed"
    [failure] = web.of("fail")
    assert "LITELLM_BASE_URL" in failure["message"]
    assert web.of("generate") == []  # the image model is never asked without a prompt


async def test_a_model_that_cannot_see_leaves_the_check_to_the_person(llm: Any) -> None:
    web = MediaWeb(job_row=job(count=1, maxAttempts=1))
    llm.queue("crew", BRIEF, PLAN)
    llm.queue("crew.visual.review", GatewayError("this model does not support images", 400))
    llm.queue("crew.visual.metadata", GatewayError("this model does not support images", 400))
    r = await run(web, llm)
    assert r["status"] == "succeeded", r
    [done] = web.of("complete")
    assert done["outputs"][0]["keep"] and done["outputs"][0]["review"]["checked"] is False
    assert "alt" not in done["outputs"][0]["metadata"]  # nothing looked at it: no alt text is invented


async def test_no_vision_call_once_the_run_reached_its_token_cap(llm: Any) -> None:
    """Phase 07, G-AI-4: the reviewer's and librarian's vision calls count against the run's token cap. The Visual crew's
    two calls (1,500 tokens each in the fake) fit under a 2,000-token cap; the run's 3,000 tokens then stop every vision
    call, and the person checks the image and writes its alt text."""
    web = MediaWeb(job_row=job(count=1, maxAttempts=1))
    queue(llm, reviews=[GOOD], metadata=1)
    r = await run(web, llm, crew_max_tokens_per_run=2_000)
    assert r["status"] == "succeeded", r
    assert [c.purpose for c in llm.calls] == ["crew", "crew"]
    [done] = web.of("complete")
    assert done["outputs"][0]["keep"] and done["outputs"][0]["review"] == {"checked": False, "issues": ["not checked: this run reached its token cap"]}
    assert "alt" not in done["outputs"][0]["metadata"]


# --- infographics (D-142): the crew drafts the words, the web app checks the figures and draws them ----------------

RULES = ["- Layouts: stats (Key numbers. 2 to 6 items); checklist (Takeaways. 3 to 8 items).", "- Keep it short: title at most 90 characters."]
DRAFT = {
    "layout": "stats",
    "title": "Moving queue workers to KEDA",
    "subtitle": "",
    "headers": ["", ""],
    "items": [{"label": "Scale-up latency", "value": "12 s", "detail": "Down from 90 seconds"}, {"label": "Fewer nodes", "value": "25%", "detail": ""}],
    "source": "KEDA vs HPA",
}


def infographic_job(**over: Any) -> dict[str, Any]:
    ig = {"layout": None, "focus": "the results", "rules": RULES, "article": {"title": "KEDA vs HPA", "summary": "We moved 14 queue consumers.", "content": "Scale-up latency fell from 90 seconds to 12 seconds."}}
    ig.update(over)
    return {"id": JOB, "kind": "infographic", "status": "queued", "title": "Infographic: KEDA vs HPA", "purpose": {"id": "infographic", "label": "Infographic"}, "infographic": ig}


async def test_an_infographic_job_is_drafted_by_the_crew_and_never_reaches_the_image_model(llm: Any) -> None:
    web = MediaWeb(job_row=infographic_job())
    llm.queue("crew", json.dumps(DRAFT))
    r = await run(web, llm)
    assert r["status"] == "succeeded", r
    assert r["outputs"]["outcome"] == "done"
    assert r["outputs"]["result"] == {"job_id": JOB, "layout": "stats", "items": 1, "dropped": 1}

    [done] = web.of("complete")
    assert done["runId"] == r["run_id"] and done["infographic"]["items"][0] == DRAFT["items"][0] and done["infographic"]["title"] == DRAFT["title"]
    assert "outputs" not in done
    # No image model, reviewer or librarian: the site draws it from these words.
    assert web.of("generate") == [] and web.of("output") == [] and web.of("fail") == []
    assert [c.purpose for c in llm.calls] == ["crew"]
    sent = llm.calls[0].user
    assert "Never invent, round, convert" in sent and RULES[0] in sent and "Choose the layout that fits the article best." in sent
    assert "Scale-up latency fell from 90 seconds" in sent and "the results" in sent
    assert [b.get("step") for b in web.of("progress")][:2] == ["draft", "draft"]


async def test_a_chosen_layout_is_kept_whatever_the_crew_answers(llm: Any) -> None:
    web = MediaWeb(job_row=infographic_job(layout="checklist", focus=""))
    llm.queue("crew", json.dumps(DRAFT))
    r = await run(web, llm)
    assert r["status"] == "succeeded", r
    assert "Use the checklist layout." in llm.calls[0].user and "<focus>" not in llm.calls[0].user
    assert web.of("complete")[0]["infographic"]["layout"] == "checklist"


async def test_an_unusable_infographic_answer_fails_the_job_and_says_why(llm: Any) -> None:
    web = MediaWeb(job_row=infographic_job())
    llm.queue("crew", "I cannot help with that.")
    r = await run(web, llm)
    assert r["status"] == "failed"
    [fail] = web.of("fail")
    assert "did not write a usable infographic" in fail["message"] and "blank infographic" in fail["message"]
    assert web.of("complete") == [] and web.of("generate") == []


# --- draw.io diagrams (D-209, KAN-44): the diagram writer writes the file, the web app checks it and draws it ----------

DRAWIO_RULES = ["- Shapes (style): rounded=0 or rounded=1 (a box), ellipse, rhombus, shape=cylinder3, text, swimlane and group."]
DRAWIO = """<mxfile host="moks-cms"><diagram id="p" name="Scaling with KEDA"><mxGraphModel><root>
<mxCell id="0"/><mxCell id="1" parent="0"/>
<mxCell id="q" value="queue consumers" style="rounded=1;" vertex="1" parent="1"><mxGeometry x="0" y="0" width="140" height="60" as="geometry"/></mxCell>
<mxCell id="k" value="KEDA" style="ellipse;" vertex="1" parent="1"><mxGeometry x="240" y="0" width="140" height="60" as="geometry"/></mxCell>
<mxCell id="e" value="" style="edgeStyle=orthogonalEdgeStyle;endArrow=classic;" edge="1" parent="1" source="k" target="q"><mxGeometry relative="1" as="geometry"/></mxCell>
</root></mxGraphModel></diagram></mxfile>"""


def drawio_job(**over: Any) -> dict[str, Any]:
    j = infographic_job(focus="Results", format="drawio", drawioRules=DRAWIO_RULES, **over)
    j["title"] = "Diagram: KEDA vs HPA"
    return j


def test_parse_drawio_takes_the_file_from_the_answer_and_checks_its_structure() -> None:
    p = parse_drawio(DRAWIO)
    assert p.xml == DRAWIO and p.title == "Scaling with KEDA" and p.cells == 5 and p.problems == []
    # A markdown fence or a sentence around it is tolerated: the file is taken out of the answer.
    fenced = parse_drawio(f"Here is the diagram:\n```xml\n{DRAWIO}\n```")
    assert fenced.xml == DRAWIO
    assert parse_drawio("I cannot draw that.").problems == ["the answer has no <mxfile>…</mxfile>"]
    bad = {
        "<mxfile><diagram><mxGraphModel><root><mxCell id='1' parent='0'/></root></mxGraphModel></diagram></mxfile>": 'the root must start with <mxCell id="0"/>',
        '<!DOCTYPE x [<!ENTITY e "x">]><mxfile></mxfile>': "DOCTYPE, entity declarations and CDATA are not allowed",
        DRAWIO.replace('value="KEDA"', 'value="&lt;script&gt;"').replace("&lt;script&gt;", "<script>"): "the file contains a script",
        DRAWIO.replace('target="q"', 'target="nope"'): "cell e: its target 'nope' is not a vertex in the file",
        DRAWIO.replace('width="140" height="60" as="geometry"/></mxCell>\n<mxCell id="k"', 'width="0" height="60" as="geometry"/></mxCell>\n<mxCell id="k"'): "cell q needs a width and a height above 0",
        DRAWIO.replace("</diagram>", '</diagram><diagram name="two"/>'): "the file must have one <diagram> page (it has 2)",
        '<mxfile><diagram name="x">7ZXBbqMwEIafhmOkAEnTHpO0u71UqtpDz1M8AauDjWwnJPv0a2MbmrRJVKlS9rAHhOcfzxj/H8OcnSxv9g==</diagram></mxfile>': "the page must hold <mxGraphModel><root>…</root></mxGraphModel>, uncompressed",
        "<mxfile><diagram><mxGraphModel><root><mxCell id='0'/><mxCell id='1' parent='0'/></root></mxGraphModel></diagram>": "the answer has no <mxfile>…</mxfile>",
    }
    for xml, problem in bad.items():
        got = parse_drawio(xml)
        assert got.xml is None and problem in got.problems, (problem, got.problems)
    big = DRAWIO.replace('value="KEDA"', f'value="{"x" * 300_001}"')
    assert parse_drawio(big).problems == ["the file is larger than 300,000 bytes"]


async def test_a_diagram_job_is_written_as_a_drawio_file_and_kept_by_the_web_app(llm: Any) -> None:
    web = MediaWeb(job_row=drawio_job())
    llm.queue("crew", f"```xml\n{DRAWIO}\n```")
    r = await run(web, llm)
    assert r["status"] == "succeeded", r
    assert r["outputs"]["result"] == {"job_id": JOB, "format": "drawio", "cells": 5, "labels": 3}
    [done] = web.of("complete")
    assert done == {"runId": r["run_id"], "drawio": {"xml": DRAWIO, "title": "Scaling with KEDA"}}
    # One call (the diagram writer), with the web app's rules, the contract and the section; no infographic, no image model.
    assert [c.purpose for c in llm.calls] == ["crew"] and web.of("generate") == []
    sent = llm.calls[0].user
    assert DRAWIO_RULES[0] in sent and "Answer with the draw.io file only" in sent and "Scale-up latency fell from 90 seconds" in sent and "Results" in sent
    assert "Draw one technical diagram" in sent
    assert [b.get("step") for b in web.of("progress")][:3] == ["draft", "drawio", "drawio"]


async def test_a_file_the_web_app_refuses_falls_back_to_the_infographic_spec_and_says_why(llm: Any) -> None:
    web = MediaWeb(job_row=drawio_job(), drawio_answer={"accepted": False, "status": "refused", "format": "drawio", "problems": ['The label "Vault" uses words the article does not contain.']})
    llm.queue("crew", DRAWIO, json.dumps(DRAFT))
    r = await run(web, llm)
    assert r["status"] == "succeeded", r
    drawio_call, spec_call = web.of("complete")
    assert "drawio" in drawio_call
    assert spec_call["infographic"]["title"] == DRAFT["title"] and spec_call["drawioRefused"] == ['The label "Vault" uses words the article does not contain.']
    assert r["outputs"]["result"]["drawio_refused"] == ['The label "Vault" uses words the article does not contain.']


async def test_a_file_refused_here_is_not_sent_and_the_spec_is_drawn_instead(llm: Any) -> None:
    web = MediaWeb(job_row=drawio_job())
    llm.queue("crew", "Here is a diagram: boxes and arrows.", json.dumps(DRAFT))
    r = await run(web, llm)
    assert r["status"] == "succeeded", r
    [done] = web.of("complete")
    assert "drawio" not in done and done["drawioRefused"] == ["the answer has no <mxfile>…</mxfile>"]


async def test_an_infographic_job_without_the_drawio_format_never_asks_the_diagram_writer(llm: Any) -> None:
    web = MediaWeb(job_row=infographic_job())
    llm.queue("crew", json.dumps(DRAFT))
    r = await run(web, llm)
    assert r["status"] == "succeeded", r
    [done] = web.of("complete")
    assert "drawioRefused" not in done and "drawio" not in done
