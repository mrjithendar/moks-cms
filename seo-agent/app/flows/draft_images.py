"""add_images_to_draft_flow (D-179): make the images of a draft written by draft_topic_flow.

    lab (an article pushed from Git only, D-201: its marked commands) → plan (web app: seo_draft_images rows + image
    jobs) → follow (settle until nothing is being made) → finish

Follows a saved draft_topic_flow draft (app/workflows/catalogue.py). The web app does the work with the image
generation the site already has (src/lib/editorial/draft-images.ts): the cover through image_generation_flow (the
editor's one-click Generate request), technical diagrams as infographics the Visual crew drafts from the section's own
text and the site draws (their spec is kept as the editable diagram source), and section illustrations through
image_generation_flow, all within the owner's Images settings (which sections get an image or a diagram, none when
empty). Each finished image is recorded with its filename, alt text, title, caption, description, credit, size, file
size and how it was made; its alt text is the one image_generation_flow's librarian wrote from the finished image, and
alt text that reads like keyword stuffing is flagged on the row. Images already in the body are recorded as they are.

This flow follows the jobs until none is still running; the run's time limit is the admin's (Agent limits → Flow run
time limit). If it ends first, the editorial pipeline's tick keeps following them (src/lib/editorial/pipeline.ts), and
it plans the images itself when this flow never did. While the editorial calendar is paused with "also stop writing
and images" (D-184) the web app plans and starts nothing: the run ends `images_held` once no job is still running, and
the tick plans and finishes the images after Resume. Nothing is published or scheduled here.
"""

from __future__ import annotations

import logging
from typing import Any, ClassVar

from crewai.flow import listen, persist, start

from ..narrate import count
from ..runs import INSTANCE_ONLY
from ..state import DraftImagesState
from ..webapp import WebAppError
from .base import SeoFlow
from .lab_verify import LabVerification

log = logging.getLogger("seo_agent.flows.draft_images")

POLL_S = 15.0  # how often the jobs are checked: a pause between web app calls, not a limit
LABEL = {"featured_image": "cover", "technical_diagram": "diagram", "supporting_illustration": "illustration", "inline_image": "image already in the body"}


def summary(images: list[dict[str, Any]]) -> dict[str, Any]:
    """Counts by status, and each image as the run page shows it."""
    by = {k: sum(1 for i in images if i.get("status") == k) for k in ("requested", "generated", "inserted", "failed")}
    return {
        **by,
        "images": [
            {
                k: i.get(k)
                for k in ("id", "position", "assetType", "placement", "status", "mediaId", "filename", "alt", "altIssues", "title", "caption", "credit", "mime", "width", "height", "bytes", "note")
                if i.get(k) not in (None, "", [])
            }
            | ({"section": (i.get("section") or {}).get("heading")} if i.get("section") else {})
            for i in images
        ],
    }


def outcome_of(images: list[dict[str, Any]], held: bool = False) -> str:
    if held and (not images or any(i.get("status") == "requested" and not i.get("jobId") for i in images)):
        return "images_held"
    cover = next((i for i in images if i.get("assetType") == "featured_image"), None)
    if cover is not None and cover.get("status") == "failed":
        return "images_failed"
    if any(i.get("status") == "failed" for i in images):
        return "images_partial"
    return "images_ready"


@persist(INSTANCE_ONLY)
class DraftImagesFlow(LabVerification, SeoFlow[DraftImagesState]):
    FLOW: ClassVar[str] = "add_images_to_draft_flow"

    @start()
    async def lab(self) -> None:
        """An article pushed from Git (D-199/D-201, KAN-45) was written by its author, not by draft_topic_flow, so its
        marked commands have not been run: they run in the lab here, before its images are planned. The web app keeps
        the results as the draft's fact-check flags (a failed command is an error: the item stops at validation) and
        the body without the lab's fence attributes, with any terminal capture. Nothing happens for other drafts."""
        s = self.state
        try:
            src = await self.retry(lambda: self.deps.web.git_lab_source(s.calendar_id, {"draftId": s.draft_id, "runId": s.id}))
        except WebAppError as e:
            if e.status != 404:
                raise
            return  # a web app from before D-201
        if not src.get("lab"):
            return
        async with self.step("lab") as rec:
            doc: dict[str, Any] = {"body_mdx": str(src.get("body") or ""), "fact_check_flags": []}
            await self._verify_in_lab(doc, rec, log)
            await self._check_links(doc, rec, log)  # KAN-133: its links too; a broken one is a warning
            flags = list(doc.get("fact_check_flags") or [])
            r = await self.retry(lambda: self.deps.web.git_lab_report(s.calendar_id, {"draftId": s.draft_id, "runId": s.id, "body": doc["body_mdx"], "flags": flags, "detail": dict(rec.detail), "transcript": list(doc.get("lab_transcript") or []), "evidence": list(doc.get("lab_evidence") or []), "records": list(doc.get("verification_records") or [])}))
            errors = sum(1 for f in flags if f.get("severity") == "error")
            log.info(
                f"Lab check of the article pushed from Git: {count(errors, 'failed command')}"
                + (", so the editorial pipeline stops it at validation until the author fixes it" if errors else "")
                + ("" if r.get("bodyUpdated", True) else "; the post was edited meanwhile, so its text was left as it is"),
                extra={"event": "git_lab_reported", "errors": errors},
            )

    @listen(lab)
    async def plan(self) -> None:
        async with self.step("plan") as rec:
            s = self.state
            r = await self.retry(lambda: self.deps.web.plan_draft_images(s.calendar_id, {"draftId": s.draft_id, "runId": s.id}))
            s.images = list(r.get("images") or [])
            s.held = bool(r.get("held"))
            if s.held:
                rec.detail.update({"planned": False, "held": True})
                log.info("Images wait: automation is paused with “also stop writing and images”; the editorial pipeline plans them after Resume", extra={"event": "draft_images_held"})
                return
            kinds: dict[str, int] = {}
            for i in s.images:
                kinds[str(i.get("assetType"))] = kinds.get(str(i.get("assetType")), 0) + 1
            rec.detail.update({"planned": bool(r.get("planned")), "images": len(s.images), **kinds})
            words = ", ".join(count(n, LABEL.get(k, k), LABEL.get(k, k)) for k, n in kinds.items()) or "none"
            log.info(
                (f"Planned {count(len(s.images), 'image')}: {words}" if r.get("planned") else f"This draft's images were already planned ({count(len(s.images), 'image')}: {words})")
                + "; the image jobs run through the site's image generation",
                extra={"event": "draft_images_planned"},
            )

    @listen(plan)
    async def follow(self) -> None:
        async with self.step("follow") as rec:
            s = self.state
            last: tuple[int, int, int] | None = None
            while not (s.held and not s.images):
                s.polls += 1
                r = await self.retry(lambda: self.deps.web.settle_draft_images(s.calendar_id, {"draftId": s.draft_id}))
                s.images = list(r.get("images") or [])
                now = (int(r.get("pending") or 0), int(r.get("inserted") or 0), int(r.get("failed") or 0))
                if now != last:
                    log.info(f"Images: {now[1]} in the draft, {now[2]} not made, {now[0]} still being made", extra={"event": "draft_images_progress", "pending": now[0], "inserted": now[1], "failed": now[2]})
                    last = now
                s.held = bool(r.get("held"))
                if now[0] == 0:
                    break
                if s.held and now[0] == int(r.get("waiting") or 0):
                    # Paused: nothing is being made and nothing starts until Resume; the tick takes over from here.
                    log.info(f"Images wait: automation is paused with “also stop writing and images”; {count(now[0], 'image')} start after Resume", extra={"event": "draft_images_held"})
                    break
                await self.deps.sleep(POLL_S)
            rec.detail.update({"checks": s.polls, "inserted": last[1] if last else 0, "failed": last[2] if last else 0})

    @listen(follow)
    async def finish(self) -> None:
        async with self.step("finish"):
            s = self.state
            s.result = summary(s.images) | ({"held": True} if s.held else {})
            s.outcome = outcome_of(s.images, s.held)
            for i in s.images:
                if i.get("status") == "failed":
                    log.warning(f"Not made: {LABEL.get(str(i.get('assetType')), i.get('assetType'))}" + (f" for “{(i.get('section') or {}).get('heading')}”" if i.get("section") else "") + f": {i.get('note') or 'failed'}", extra={"event": "draft_image_failed"})
                elif i.get("altIssues"):
                    log.warning(f"Alt text to check on the {LABEL.get(str(i.get('assetType')), 'image')} “{str(i.get('alt') or '')[:120]}”: {'; '.join(i['altIssues'])}", extra={"event": "draft_image_alt"})
            log.info(
                f"Done: {count(s.result['inserted'], 'image')} in the draft, {s.result['failed']} not made. The editorial pipeline checks the draft next; nothing is published or scheduled here",
                extra={"event": "draft_images_done", "outcome": s.outcome},
            )
