"""image_generation_flow and video_generation_flow (D-112, docs/MEDIA_GENERATION.md).

    prepare  (GET the job the web app recorded; a run started without one, from the console, a schedule or another
              flow, records it from its own inputs)
    → prompt   (Visual crew: brief, when it helps, and the model prompt; text models through LiteLLM. With "Improve my
               prompt with AI" off, `enhance: false`, the person's prompt as written instead (the web app's `asWritten`:
               their words, style choice and options), and no text model is called here)
    → generate (POST: the web app asks LiteLLM's image/video model, checks the files and holds them; a video is polled)
    → review   (the reviewer looks at each image; none accepted and attempts left: back to prompt with its advice)
    → metadata (the librarian looks at each kept image: filename, title, alt text, caption, description, tags)
    → store    (POST complete: the kept results then go into the web app's media library)

An infographic job (kind `infographic`, D-142: the editor's "Draft from the text") runs in image_generation_flow too:

    prepare → draft (Visual crew: the infographic writer drafts its words from the article being edited)
            → store (POST complete with the draft: the web app keeps only items whose figures the article contains,
                     and the editor's dialog shows the draft for the author to check; the site draws it)

A draft's technical diagram (the same kind, with `infographic.format = "drawio"`, D-209) first asks the diagram writer:

    prepare → drawio (Visual crew: the diagram writer writes one draw.io file from the section; parse_drawio checks it)
            → store  (POST complete with the file: the web app checks it again and keeps it on the job, or refuses it
                      with its problems)
            → draft + store as above, only when the file was refused here or by the web app: the infographic spec is
              the fallback, sent with `drawioRefused` so the draft says why it has no .drawio file.

No image model, review or metadata: nothing is drawn or stored in the media library by this run.

The web app owns the job, the files and the media library; this flow never sees a storage or media-model key. Every
call names the run: a cancelled or restarted job answers 409 and the run stops without writing anything. A failure is
reported to the job before the run fails, so the admin shows why.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any, ClassVar

from crewai.flow import listen, persist, start
from pydantic import PrivateAttr

from ..crews.visual import VisualCrew, decode
from ..fake_evidence import check_prompt, without_avoid
from ..llm import BudgetExceeded
from ..llm_gateway import GatewayError
from ..metrics import record_fake_evidence_refusal
from ..narrate import count
from ..runs import INSTANCE_ONLY
from ..state import MediaState
from ..webapp import WebAppError
from .base import SeoFlow

log = logging.getLogger("seo_agent.flows.media")

VIDEO_POLL_S = 10.0
STOPPED = frozenset({"cancelled", "superseded"})
INPUT_KEYS = ("prompt", "purpose", "preset", "size", "count", "post_id", "source", "review", "title", "seconds")
WEB_NAMES = {"post_id": "postId"}


class Stopped(Exception):
    """The job was cancelled, or another run took it over: stop without writing anything."""


class ReviewRejected(Exception):
    """The reviewer accepted none of the images (KAN-174 / D-390, G-QC-3): nothing is kept, and the job fails with why."""


def problem(e: BaseException) -> tuple[str, str]:
    """(code, message) for the job's error, from what stopped the flow."""
    if isinstance(e, ReviewRejected):
        return "review_rejected", str(e)[:900]
    if isinstance(e, BudgetExceeded):
        return "budget", f"LiteLLM refused the call: a budget is used up ({e.detail})"[:900]
    if isinstance(e, WebAppError):
        return e.code, e.message[:900]
    if isinstance(e, GatewayError):
        return e.code or "llm_unavailable", str(e)[:900]
    if isinstance(e, TimeoutError):
        return "timeout", str(e)[:900] or "The generation took too long."
    return "failed", f"{type(e).__name__}: {str(e)[:800]}"


class _MediaFlow(SeoFlow[MediaState]):
    KIND: ClassVar[str] = "image"
    _job: dict[str, Any] = PrivateAttr(default_factory=dict)
    # The reviewer's copy of each candidate, reused by the librarian: one download and one resize per image, not two.
    _copies: dict[str, tuple[str, bytes]] = PrivateAttr(default_factory=dict)

    async def _web(self, fn: Any, *args: Any) -> Any:
        try:
            return await self.retry(lambda: fn(*args))
        except WebAppError as e:
            if e.status == 409 and e.code in STOPPED:
                self.state.outcome = e.code
                raise Stopped(e.message) from e
            raise

    async def _progress(self, **body: Any) -> None:
        await self._web(self.deps.web.media_progress, self.state.job_id, {"runId": self.state.id, **body})

    async def _guarded(self, work: Any) -> None:
        try:
            await work()
        except Stopped as e:
            log.info(f"Stopped: {e}", extra={"event": "media_stopped", "job_id": self.state.job_id})
        except asyncio.CancelledError:
            await self._report_failure("cancelled", "The run was cancelled.")
            raise
        except Exception as e:
            if isinstance(e, BudgetExceeded):
                self.add_budget_cost(e)
            code, message = problem(e)
            self.state.outcome = "failed"
            await self._report_failure(code, message)
            raise

    async def _report_failure(self, code: str, message: str) -> None:
        if not self.state.job_id:
            return
        try:
            await asyncio.shield(self.deps.web.media_fail(self.state.job_id, {"runId": self.state.id, "code": code, "message": message}))
        except Exception as e:  # the job is already closed, or the web app is down (its watchdog then restarts it)
            log.info(f"The job was not told about the failure: {type(e).__name__}", extra={"event": "media_fail_unreported", "job_id": self.state.job_id})

    def _crew(self) -> VisualCrew:
        factory = self.deps.extra.get("visual_crew")
        return factory() if factory else VisualCrew(self.deps.settings, self.deps.llm, self.deps.web, self.deps.retriever)

    # CrewAI registers only the @start/@listen methods a flow class declares itself, so each concrete flow below declares
    # `prepare` and `produce` and calls these.

    async def _start(self) -> None:
        async with self.step("prepare") as rec:
            s = self.state
            await self._guarded(self._prepare)
            if s.outcome is None:
                job = self._job
                rec.detail.update(job_id=s.job_id, kind=job.get("kind"), purpose=(job.get("purpose") or {}).get("label"), count=job.get("count"))
                if job.get("kind") == "infographic":
                    article = (job.get("infographic") or {}).get("article") or {}
                    log.info(f"Infographic draft for “{str(article.get('title') or job.get('title'))[:80]}”", extra={"event": "media_job", "job_id": s.job_id})
                    return
                log.info(
                    f"{'Video' if self.KIND == 'video' else count(int(job.get('count') or 1), 'image')} for “{str(job.get('title'))[:80]}”"
                    + (f" (article “{str((job.get('article') or {}).get('title'))[:80]}”)" if job.get("article") else "")
                    + f", model {((job.get('backend') or {}).get('alias'))}",
                    extra={"event": "media_job", "job_id": s.job_id},
                )

    async def _prepare(self) -> None:
        s = self.state
        if not s.job_id:
            inputs = {WEB_NAMES.get(k, k): v for k, v in s.request.items() if k in INPUT_KEYS and v is not None}
            flow = "video_generation_flow" if self.KIND == "video" else "image_generation_flow"
            r = await self._web(self.deps.web.media_create, {"runId": s.id, "flow": flow, "triggeredBy": s.triggered_by, "inputs": inputs})
            s.job_id = str(r["jobId"])
        self._job = await self._web(self.deps.web.media_job, s.job_id, s.id)
        kind = self._job.get("kind")
        if kind != self.KIND and not (kind == "infographic" and self.KIND == "image"):
            raise ValueError(f"job {s.job_id} is a {kind} job")
        if kind == "infographic":
            await self._progress(status="running", step="draft", progress=10, message="Reading the article")
            return
        written = self._job.get("enhance") is False
        await self._progress(status="running", step="prompt", progress=10, message="Your prompt, as written" if written else "Planning the brief" if self.KIND == "image" else "Writing the prompt")

    async def _run(self) -> None:
        if self.state.outcome is not None:
            return
        await self._guarded(self._produce)

    async def _produce(self) -> None:
        s = self.state
        job = self._job
        crew = self._crew()
        cfg = await crew.config()
        if job.get("kind") == "infographic":
            await self._infographic(crew, cfg)
            return
        max_attempts = max(1, int(job.get("maxAttempts") or 1))
        attempt = max(1, int(job.get("attempts") or 0))
        feedback: dict[str, Any] | None = None
        candidates: dict[str, dict[str, Any]] = {}  # output id → {review, attempt}
        brief: dict[str, Any] | None = None
        prompt = ""
        accepted: list[str] = []
        # "Improve my prompt with AI" off (owner request 2026-12-01): the brief and the prompt writing are skipped, and
        # every attempt sends the same words (a turned-down image is generated again, not re-planned).
        as_written = " ".join(str(job.get("asWritten") or "").split())[:4000] if job.get("enhance") is False else ""
        if job.get("enhance") is False and not as_written:
            raise RuntimeError("The prompt is empty: write one, or turn on Improve my prompt with AI.")
        while True:
            async with self.step("prompt") as rec:
                if as_written:
                    brief, prompt = None, as_written
                    rec.detail.update(attempt=attempt, brief=False, as_written=True)
                    log.info(f"Prompt as written (attempt {attempt} of {max_attempts}; Improve my prompt with AI is off): {prompt[:300]}", extra={"event": "media_prompt", "attempt": attempt, "as_written": True})
                else:
                    plan = await crew.plan(job, cfg, feedback)
                    s.add_cost(plan.cost_usd, plan.tokens)
                    if not plan.prompt:
                        raise RuntimeError(f"The Visual crew did not write a usable prompt: {plan.reason}")
                    brief, prompt = plan.brief, plan.prompt
                    rec.detail.update(attempt=attempt, brief=bool(brief))
                    log.info(f"Prompt (attempt {attempt} of {max_attempts}): {prompt[:300]}", extra={"event": "media_prompt", "attempt": attempt})
                # KAN-179 (D-381): the last check before the image call, on every path. The trailing "Avoid: …" clause
                # is the composed list of things to leave out, not something asked for, so it is not checked.
                fake = check_prompt(without_avoid(prompt), as_written=bool(as_written))
                if fake is not None:
                    source = "as_written" if as_written else "crew"
                    record_fake_evidence_refusal(fake.rule, source)
                    log.warning(f"Prompt refused before the image call: {fake.rule}", extra={"event": "media_fake_evidence_refused", "rule": fake.rule, "source": source, "prompt": prompt[:200]})
                    raise RuntimeError(fake.reason)
                await self._progress(step="generate", progress=30, brief=brief or {}, finalPrompt=prompt, attempt=attempt)

            async with self.step("generate") as rec:
                r = await self._web(self.deps.web.media_generate, s.job_id, {"runId": s.id, "prompt": prompt, "attempt": attempt})
                outputs = r.get("outputs") or []
                if self.KIND == "video":
                    outputs = await self._wait_for_video(outputs, int(job.get("videoTimeoutS") or 600))
                ids = [str(o["id"]) for o in outputs if o.get("status") in ("succeeded", "accepted")]
                if not ids:
                    raise RuntimeError("The model returned no usable result.")
                rec.detail.update(results=len(ids), reused=bool(r.get("reused")))
                log.info(f"{count(len(ids), 'video' if self.KIND == 'video' else 'image')} generated", extra={"event": "media_generated", "attempt": attempt})
                for i in ids:
                    candidates.setdefault(i, {"attempt": attempt, "review": None})

            if self.KIND == "video" or not job.get("review"):
                accepted = ids
                break

            async with self.step("review") as rec:
                await self._progress(status="reviewing", step="review", progress=70, message="Checking the images against the brief" if brief else "Checking the images against your prompt")
                accepted, feedback = await self._review(crew, cfg, job, brief, prompt, ids, candidates)
                rec.detail.update(accepted=len(accepted), reviewed=len(ids))
                log.info(f"Review: {len(accepted)} of {len(ids)} accepted" + (f" ({feedback.get('advice') or '; '.join(feedback.get('issues') or [])})"[:300] if feedback and not accepted else ""), extra={"event": "media_review", "attempt": attempt, "accepted": len(accepted)})
            if accepted or attempt >= max_attempts:
                break
            attempt += 1

        note: str | None = None
        if not accepted:
            # G-QC-3 (KAN-174, D-390): an image the reviewer turned down is never kept, not even the closest one; the job
            # fails with why, so a person (or the draft's image plan) sees no image and the reviewer's advice.
            safe = [c for c in candidates.values() if (c.get("review") or {}).get("safe", True) is not False]
            fb = feedback or {}
            advice = str(fb.get("advice") or "; ".join(str(x) for x in list(fb.get("issues") or [])[:3])).strip().rstrip(".")
            if not safe:
                reason = "The reviewer turned every image down as unsafe (a real person, a logo or worse), so none was kept. Change the request and try again."
            else:
                reason = f"The image reviewer accepted none of the {count(len(candidates), 'image')} after {count(attempt, 'attempt')}, so none was kept." + (f" Reviewer's advice: {advice[:300]}." if advice else "") + " Change the request and generate again."
            log.warning(reason, extra={"event": "media_review_rejected", "candidates": len(candidates), "unsafe": len(candidates) - len(safe)})
            raise ReviewRejected(reason)

        async with self.step("metadata") as rec:
            metadata: dict[str, dict[str, Any]] = {}
            await self._progress(step="metadata", progress=85, message=note or "Writing the title, alt text and tags")
            for oid in accepted:
                metadata[oid] = await self._metadata(crew, cfg, job, brief, oid)
            rec.detail.update(described=sum(1 for m in metadata.values() if m.get("alt")))

        async with self.step("store") as rec:
            decisions = [{"id": i, "keep": i in accepted, "review": c.get("review"), "metadata": metadata.get(i)} for i, c in candidates.items()]
            r = await self._web(self.deps.web.media_complete, s.job_id, {"runId": s.id, "finalPrompt": prompt, "brief": brief or {}, "outputs": decisions, "note": note})
            media = r.get("media") or []
            s.result = {"job_id": s.job_id, "kept": len(media), "media": [m.get("src") for m in media], "attempts": attempt, "note": note}
            s.outcome = "done"
            rec.detail.update(kept=len(media))
            log.info(f"Saved {count(len(media), 'file')} to the media library" + (f": {', '.join(str(m.get('src')) for m in media)}" if media else ""), extra={"event": "media_stored", "job_id": s.job_id})

    async def _drawio(self, crew: VisualCrew, cfg: Any) -> list[str] | None:
        """A technical diagram as a draw.io file (D-209). None: the web app accepted it and the job is done. Otherwise
        the problems (here or the web app's), and the caller falls back to the infographic spec."""
        s = self.state
        async with self.step("drawio") as rec:
            await self._progress(step="drawio", progress=30, message="The Visual crew is drawing the diagram as a draw.io file")
            r = await crew.drawio(self._job, cfg)
            s.add_cost(r.cost_usd, r.tokens)
            rec.detail.update(accepted_here=r.xml is not None, problems=len(r.problems))
            if r.xml is None:
                log.warning(f"The diagram writer's draw.io file was refused: {'; '.join(r.problems)[:300]}", extra={"event": "media_drawio_refused", "where": "agent", "problems": len(r.problems)})
                return r.problems or ["the diagram writer wrote no usable draw.io file"]
            await self._progress(step="drawio", progress=80, message="Checking the draw.io file against the article")
            done = await self._web(self.deps.web.media_complete, s.job_id, {"runId": s.id, "drawio": {"xml": r.xml, "title": r.title}})
            if not done.get("accepted", False):
                problems = [str(p) for p in done.get("problems") or []] or ["the web app refused the draw.io file"]
                log.warning(f"The web app refused the draw.io file: {'; '.join(problems)[:300]}", extra={"event": "media_drawio_refused", "where": "web", "problems": len(problems)})
                return problems
            s.result = {"job_id": s.job_id, "format": "drawio", "cells": int(done.get("cells") or 0), "labels": int(done.get("labels") or 0)}
            s.outcome = "done"
            rec.detail.update(cells=s.result["cells"])
            log.info(f"draw.io diagram kept for the draft: {count(s.result['cells'], 'cell')}, “{r.title[:80]}”", extra={"event": "media_drawio_stored", "job_id": s.job_id, "cells": s.result["cells"]})
            return None

    async def _infographic(self, crew: VisualCrew, cfg: Any) -> None:
        """The words of an infographic (D-142): the crew drafts, the web app checks the figures and keeps the draft on the
        job for the editor's dialog. A draft with no usable words fails the job and says why. A draw.io job (D-209) tries
        the diagram writer first; the spec is drafted only when its file is refused, and is sent with the reasons."""
        s = self.state
        refused: list[str] | None = None
        if (self._job.get("infographic") or {}).get("format") == "drawio":
            refused = await self._drawio(crew, cfg)
            if refused is None:
                return
        async with self.step("draft") as rec:
            await self._progress(step="draft", progress=30, message="The Visual crew is drafting the infographic")
            r = await crew.infographic(self._job, cfg)
            s.add_cost(r.cost_usd, r.tokens)
            if r.draft is None:
                raise RuntimeError(f"The Visual crew did not write a usable infographic ({r.reason}). Try again, or start from a blank infographic.")
            rec.detail.update(layout=r.draft.layout, items=len(r.draft.items))
            log.info(f"Infographic drafted: {r.draft.layout or 'no'} layout, {count(len(r.draft.items), 'item')}, “{r.draft.title[:80]}”", extra={"event": "media_infographic_drafted", "items": len(r.draft.items)})
        async with self.step("store") as rec:
            await self._progress(step="store", progress=90, message="Checking every figure against the article")
            body: dict[str, Any] = {"runId": s.id, "infographic": r.draft.model_dump()}
            if refused:
                body["drawioRefused"] = refused[:20]
            done = await self._web(self.deps.web.media_complete, s.job_id, body)
            kept, dropped = int(done.get("items") or 0), int(done.get("dropped") or 0)
            s.result = {"job_id": s.job_id, "layout": done.get("layout") or r.draft.layout, "items": kept, "dropped": dropped, **({"drawio_refused": refused[:20]} if refused else {})}
            s.outcome = "done"
            rec.detail.update(items=kept, dropped=dropped)
            log.info(
                f"Draft kept for the editor: {count(kept, 'item')}" + (f"; {count(dropped, 'item')} left out (figures the article does not contain)" if dropped else ""),
                extra={"event": "media_infographic_stored", "job_id": s.job_id, "items": kept, "dropped": dropped},
            )

    async def _wait_for_video(self, outputs: list[dict[str, Any]], timeout_s: int) -> list[dict[str, Any]]:
        polls = int(timeout_s / VIDEO_POLL_S) + 6
        for _ in range(polls):
            if outputs and all(o.get("status") not in ("running", "finalizing") for o in outputs):
                failed = [o for o in outputs if o.get("status") == "failed"]
                if failed and len(failed) == len(outputs):
                    raise RuntimeError(f"The video model could not make the clip ({failed[0].get('error') or 'no reason given'}).")
                return outputs
            await self.deps.sleep(VIDEO_POLL_S)
            r = await self._web(self.deps.web.media_poll, self.state.job_id, {"runId": self.state.id})
            outputs = r.get("outputs") or []
        raise TimeoutError(f"The video was not ready after {timeout_s // 60} minutes.")

    def _over_cap(self) -> bool:
        """G-AI-4: the reviewer's and librarian's vision calls are single model calls outside the Visual crew, so they
        count against the same per-run limit as a crew (CREW_MAX_TOKENS_PER_RUN). The run's total tokens are compared,
        cache reads included, which is stricter than a crew's own cap. Past it, no more vision calls are made."""
        cap = int(getattr(self.deps.settings, "crew_max_tokens_per_run", 0) or 0)
        return cap > 0 and self.state.tokens >= cap

    async def _copy(self, oid: str) -> tuple[str, bytes]:
        if oid not in self._copies:
            self._copies[oid] = decode(await self._web(self.deps.web.media_output, oid, self.state.job_id, self.state.id))
        return self._copies[oid]

    async def _review(self, crew: VisualCrew, cfg: Any, job: dict[str, Any], brief: dict[str, Any] | None, prompt: str, ids: list[str], candidates: dict[str, dict[str, Any]]) -> tuple[list[str], dict[str, Any] | None]:
        accepted: list[str] = []
        worst: dict[str, Any] | None = None
        for oid in ids:
            if self._over_cap():  # G-AI-4: no vision call past the run's token cap; the person checks the image
                candidates[oid]["review"] = {"checked": False, "issues": ["not checked: this run reached its token cap"]}
                accepted.append(oid)
                continue
            media_type, data = await self._copy(oid)
            verdict, cost, tokens = await crew.review(job, cfg, brief, prompt, media_type, data)
            self.state.add_cost(cost, tokens)
            if verdict is None:
                # The model could not judge it (no vision, an unreadable answer): the person decides.
                candidates[oid]["review"] = {"checked": False, "issues": ["the reviewer could not check this image"]}
                accepted.append(oid)
                continue
            candidates[oid]["review"] = {"checked": True, "accept": verdict.accept, "safe": verdict.safe, "score": verdict.score, "issues": [*verdict.issues, *[f"missing: {m}" for m in verdict.missing]][:8], "advice": verdict.advice}
            if verdict.accept and verdict.safe:
                accepted.append(oid)
            elif worst is None or verdict.score > float(worst.get("score") or 0):
                worst = {"issues": verdict.issues[:6], "missing": verdict.missing[:6], "advice": verdict.advice, "score": verdict.score}
        return accepted, worst

    async def _metadata(self, crew: VisualCrew, cfg: Any, job: dict[str, Any], brief: dict[str, Any] | None, oid: str) -> dict[str, Any]:
        subject = str((brief or {}).get("subject") or "").strip()
        fallback = {"title": subject[:200]} if subject else {}
        if self.KIND == "video":
            # Nobody has looked at the frames: no alt text is invented, the author writes it.
            return {**fallback, "description": subject[:600]}
        if self._over_cap():
            log.warning("The image was not described (this run reached its token cap): write its alt text in the media library", extra={"event": "media_metadata_missing"})
            return fallback
        media_type, data = await self._copy(oid)
        meta, cost, tokens = await crew.describe(job, cfg, media_type, data)
        self.state.add_cost(cost, tokens)
        if meta is None:
            log.warning("The image could not be described: write its alt text in the media library", extra={"event": "media_metadata_missing"})
            return fallback
        return meta.model_dump()


@persist(INSTANCE_ONLY)
class ImageGenerationFlow(_MediaFlow):
    FLOW: ClassVar[str] = "image_generation_flow"
    KIND: ClassVar[str] = "image"

    @start()
    async def prepare(self) -> None:
        await self._start()

    @listen(prepare)
    async def produce(self) -> None:
        await self._run()


@persist(INSTANCE_ONLY)
class VideoGenerationFlow(_MediaFlow):
    FLOW: ClassVar[str] = "video_generation_flow"
    KIND: ClassVar[str] = "video"

    @start()
    async def prepare(self) -> None:
        await self._start()

    @listen(prepare)
    async def produce(self) -> None:
        await self._run()
