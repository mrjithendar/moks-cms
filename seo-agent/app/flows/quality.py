"""Article quality validation (D-180): the two agent sources of a quality check run.

The web app starts both when it checks a draft (moks-cms src/lib/editorial/quality/service.ts); its own rules have
already run. Each flow reads what it needs through the callbacks, asks one Phase 3 agent, and reports. Neither changes
an image, a post or a calendar item: the web app stores the results and a person decides.

visual_auditor_flow
    collect  (GET /editorial/quality/runs/{id}/images: the images the article shows, where each sits and what it must
              do; then each image's actual file as a downscaled JPEG. A broken reference is not fetched: the web app
              fails it without a model call.)
      → audit   the Visual Auditor (cms-vision, skills image-seo and technical-diagram-review), one image per call:
                relevance, accuracy, alt text, caption, sharpness, crop, shape, legibility and, for infographics and
                diagrams, whether they say what their section says (a diagram drawn from a draw.io file, D-209, also
                gets the file in words to check the picture against)
      → report  POST /editorial/quality/runs/{id}/visual. An image the auditor could not judge (the vision model failed,
                timed out, was refused by the budget, or is not configured) is reported as unreadable: unverified on
                the web side, never passed.

editorial_quality_flow
    collect  (GET /editorial/quality/runs/{id}/article: the article, its research facts and sources, the style guide
              and the checklist)
      → review  the Editorial Quality Reviewer (cms-primary, skills fact-checking, content-quality-review and
                seo-content-optimization): unsupported claims, technical accuracy, search intent, relevance,
                completeness, originality, and a verdict
      → report  POST /editorial/quality/runs/{id}/editorial, or the error when there is no review (unverified).

A result for a check run that a newer one replaced is refused by the web app (409): the run ends "superseded". Each
report carries a step key (SeoFlow.once, D-184), so a retried attempt gets the first stored answer back, not a 409.
"""

from __future__ import annotations

import base64
import binascii
import logging
from functools import partial
from typing import Any, ClassVar

from crewai.flow import listen, persist, start
from pydantic import Field, PrivateAttr

from ..agents import AgentDeps, run_agent
from ..agents import schemas as s
from ..agents.runner import AgentBudgetExceeded, AgentResult
from ..narrate import count
from ..runs import INSTANCE_ONLY
from ..state import UUID, RunState, _In
from ..webapp import WebAppError
from .base import SeoFlow

log = logging.getLogger("seo_agent.flows.quality")

VISUAL_TAGS = ("task:visual-audit",)
REVIEW_TAGS = ("task:quality-review",)
MEDIA_TYPES = ("image/png", "image/jpeg", "image/webp", "image/gif")


class QualityInput(_In):
    quality_run_id: str = Field(pattern=UUID)
    post_id: str = Field(pattern=UUID)
    calendar_id: str | None = Field(default=None, pattern=UUID)


class QualityState(RunState):
    quality_run_id: str = ""
    post_id: str = ""
    calendar_id: str | None = None
    result: dict[str, Any] = Field(default_factory=dict)


def lock_visual(i: dict[str, Any]) -> str:
    """One visual audit per check run (a newer check run of the same post starts its own, side by side)."""
    return f"quality-visual:{i['quality_run_id']}"


def lock_editorial(i: dict[str, Any]) -> str:
    return f"quality-editorial:{i['quality_run_id']}"


def agent_deps(flow: SeoFlow[Any]) -> AgentDeps:
    d = flow.deps
    return AgentDeps(settings=d.settings, llm=d.llm, web=d.web, retriever=d.retriever, sleep=d.sleep)


def model_of(r: AgentResult[Any]) -> str:
    return (r.metadata.models[0] if r.metadata.models else r.metadata.model_alias) or ""


def failure_of(r: AgentResult[Any]) -> str:
    e = r.error
    return f"{e.code}: {e.message}"[:500] if e else "no result"


def _superseded(e: Exception) -> bool:
    return isinstance(e, WebAppError) and e.status == 409


def purpose_of(img: dict[str, Any]) -> str:
    p = str(img.get("purpose") or "inline")
    return p if p in ("featured", "diagram", "inline", "infographic") else "inline"


def drawio_requirements(img: dict[str, Any]) -> list[str]:
    """A diagram the site drew from a draw.io file (D-209): the auditor is told so, and gets the file in words (every
    box and arrow) to check the picture against, as technical-diagram-review says."""
    if not img.get("drawio"):
        return []
    text = str(img.get("diagramText") or "").strip()[:4000]
    return [
        "diagram: this diagram was drawn by the site from a draw.io file. Check that the picture shows every part and arrow of "
        "the file legibly (no label cut off, overlapping or hidden) and that each matches the section; anything the picture "
        "shows that the file does not list is an error." + (f" The file in words:\n{text}" if text else "")
    ]


def summary_for(article: dict[str, Any], img: dict[str, Any]) -> str:
    """What the auditor knows of the article for one image: its summary, and the section the image illustrates."""
    parts = [str(article.get("summary") or "").strip()]
    if img.get("section"):
        parts.append(f"This image sits in the section “{img['section']}”.")
    if img.get("sectionText"):
        parts.append(f"That section says:\n{img['sectionText']}")
    return "\n\n".join(p for p in parts if p)


def audit_of(key: str, out: s.VisualAuditOutput) -> dict[str, Any] | None:
    """The one image's audit, as the web app's POST /visual takes it. None when the model returned none."""
    a = next((x for x in out.audits if x.name == key), out.audits[0] if len(out.audits) == 1 else None)
    if a is None:
        return None
    return {
        "key": key,
        "verdict": a.verdict,
        "score": a.score,
        "issues": [" ".join(str(i).split())[:1000] for i in a.issues if str(i).strip()][:30],
        "altTextOk": a.alt_text_ok,
        "suggestedAlt": " ".join(a.suggested_alt_text.split())[:500],
        "missing": [str(m)[:300] for m in a.missing_requirements][:30],
    }


@persist(INSTANCE_ONLY)
class VisualAuditorFlow(SeoFlow[QualityState]):
    FLOW: ClassVar[str] = "visual_auditor_flow"
    _article: dict[str, Any] = PrivateAttr(default_factory=dict)
    _images: list[dict[str, Any]] = PrivateAttr(default_factory=list)
    _requirements: list[str] = PrivateAttr(default_factory=list)
    _diagram_requirements: list[str] = PrivateAttr(default_factory=list)
    _files: dict[str, tuple[str, bytes]] = PrivateAttr(default_factory=dict)
    _audits: list[dict[str, Any]] = PrivateAttr(default_factory=list)
    _unreadable: dict[str, str] = PrivateAttr(default_factory=dict)
    _models: list[str] = PrivateAttr(default_factory=list)
    _error: str | None = PrivateAttr(default=None)

    @start()
    async def collect(self) -> None:
        st = self.state
        async with self.step("collect") as rec:
            r = await self.retry(partial(self.deps.web.quality_images, st.quality_run_id))
            if r.get("status") != "running" or "visual" not in (r.get("pending") or []):
                st.outcome = "not_needed"
                log.info("Nothing to audit: check run %s is %s", st.quality_run_id, r.get("status"), extra={"event": "quality_not_needed"})
                return
            self._article = dict(r.get("article") or {})
            self._images = [i for i in r.get("images") or [] if isinstance(i, dict) and i.get("key")]
            self._requirements = [str(x) for x in r.get("requirements") or []]
            self._diagram_requirements = [str(x) for x in r.get("diagramRequirements") or []]
            for img in self._images:
                key = str(img["key"])
                if not img.get("available"):
                    continue  # a broken reference: the web app fails it without a model call
                try:
                    d = await self.retry(partial(self.deps.web.quality_image_data, st.quality_run_id, key))
                    data = base64.b64decode(str(d.get("data") or ""), validate=True)
                    media = str(d.get("contentType") or "image/jpeg")
                    if not data or media not in MEDIA_TYPES:
                        raise ValueError(f"unsupported image ({media}, {len(data)} bytes)")
                    self._files[key] = (media, data)
                except (WebAppError, ValueError, binascii.Error) as e:
                    self._unreadable[key] = f"the file could not be read: {e}"[:500]
                    log.warning("%s: %s", key, self._unreadable[key], extra={"event": "quality_image_unreadable"})
            broken = sum(1 for i in self._images if not i.get("available"))
            rec.detail.update({"images": len(self._images), "fetched": len(self._files), "broken": broken, "unreadable": len(self._unreadable)})
            log.info(
                "“%s”: %s to audit (%s fetched%s)",
                str(self._article.get("title") or "")[:120],
                count(len(self._images), "image"),
                len(self._files),
                f", {count(broken, 'broken reference')}" if broken else "",
                extra={"event": "quality_collect", "images": len(self._images)},
            )

    @listen(collect)
    async def audit(self) -> None:
        st = self.state
        if st.outcome == "not_needed" or not self._files:
            return
        async with self.step("audit") as rec:
            deps = agent_deps(self)
            cap = int(getattr(self.deps.settings, "crew_max_tokens_per_run", 0) or 0)
            failures: list[str] = []
            for img in self._images:
                key = str(img["key"])
                if key not in self._files:
                    continue
                if self._error and self._error.startswith("budget"):
                    self._unreadable[key] = self._error
                    continue
                if cap and st.tokens >= cap:  # G-AI-4 (D-352): one vision call per image, all under the run's token cap
                    self._unreadable[key] = "not judged: this run reached its token cap (CREW_MAX_TOKENS_PER_RUN)"
                    continue
                media, data = self._files[key]
                infographic = bool(img.get("infographic")) or purpose_of(img) in ("infographic", "diagram")
                payload = s.VisualAuditInput(
                    assets=[s.VisualAsset(name=key, media_type=media, data=data, purpose=purpose_of(img), alt_text=str(img.get("alt") or "")[:500], caption=str(img.get("caption") or "")[:500])],
                    article_title=str(self._article.get("title") or ""),
                    article_summary=summary_for(self._article, img),
                    requirements=[*self._requirements, *(self._diagram_requirements if infographic else []), *drawio_requirements(img)],
                )
                try:
                    res = await run_agent("visual_auditor", payload, deps, tags=VISUAL_TAGS)
                except AgentBudgetExceeded as e:
                    st.add_cost(e.metadata.cost_usd, e.metadata.total_tokens)
                    self._error = f"budget: the LLM budget stopped the visual audit ({e.scope})"[:500]
                    self._unreadable[key] = self._error
                    log.warning("The LLM budget stopped the visual audit: the remaining images are not judged", extra={"event": "quality_budget"})
                    continue
                st.add_cost(res.metadata.cost_usd, res.metadata.total_tokens)
                if res.ok and res.output is not None and (a := audit_of(key, res.output)) is not None:
                    self._audits.append(a)
                    if (m := model_of(res)) and m not in self._models:
                        self._models.append(m)
                    log.info("%s: %s%s", key, a["verdict"], f" ({'; '.join(a['issues'][:2])})" if a["issues"] else "", extra={"event": "quality_image_audited", "verdict": a["verdict"]})
                else:
                    why = failure_of(res) if not res.ok else "the Visual Auditor returned no audit for the image"
                    failures.append(why)
                    self._unreadable[key] = f"the Visual Auditor failed: {why}"[:500]
                    log.warning("%s: not judged (%s)", key, why, extra={"event": "quality_image_failed"})
            # Nothing judged at all: the visual audit as a whole could not be made (the vision model is down, refused or
            # not configured). Reported as the run's error: every visual check unverified.
            if not self._audits and failures and not self._error:
                self._error = failures[0]
            rec.detail.update({"audited": len(self._audits), "not_judged": len(self._unreadable)})

    @listen(audit)
    async def report(self) -> None:
        st = self.state
        if st.outcome == "not_needed":
            return
        async with self.step("report") as rec:
            body = {
                "flowRunId": st.id,
                "model": ", ".join(self._models)[:200] or None,
                "error": self._error,
                "audits": self._audits,
                "unreadable": [{"key": k, "reason": v} for k, v in self._unreadable.items()],
                "summary": f"{count(len(self._audits), 'image')} audited of {len(self._images)}",
            }
            try:
                r = await self.once(f"visual:{st.quality_run_id}", partial(self.deps.web.quality_visual_result, st.quality_run_id, body))
            except WebAppError as e:
                if not _superseded(e):
                    raise
                st.outcome = "superseded"
                log.info("Not stored: %s", e.message, extra={"event": "quality_superseded"})
                return
            verdicts = {v: sum(1 for a in self._audits if a["verdict"] == v) for v in ("pass", "fix", "fail")}
            st.result = {"images": len(self._images), "audited": len(self._audits), **verdicts, "not_judged": len(self._unreadable), "readiness": r.get("readiness")}
            st.outcome = "audited" if self._audits and not self._unreadable else ("partly_audited" if self._audits else "unverified")
            rec.detail.update(st.result)
            log.info(
                "Visual audit stored: %s passed, %s to fix, %s failed, %s not judged%s",
                verdicts["pass"],
                verdicts["fix"],
                verdicts["fail"],
                len(self._unreadable),
                f"; the check run is {r.get('readiness')}" if r.get("readiness") else "",
                extra={"event": "quality_visual_reported"},
            )


@persist(INSTANCE_ONLY)
class EditorialQualityFlow(SeoFlow[QualityState]):
    FLOW: ClassVar[str] = "editorial_quality_flow"
    _article: dict[str, Any] = PrivateAttr(default_factory=dict)
    _review: dict[str, Any] | None = PrivateAttr(default=None)
    _error: str | None = PrivateAttr(default=None)
    _model: str | None = PrivateAttr(default=None)

    @start()
    async def collect(self) -> None:
        st = self.state
        async with self.step("collect") as rec:
            r = await self.retry(partial(self.deps.web.quality_article, st.quality_run_id))
            if r.get("status") != "running" or "editorial" not in (r.get("pending") or []):
                st.outcome = "not_needed"
                log.info("Nothing to review: check run %s is %s", st.quality_run_id, r.get("status"), extra={"event": "quality_not_needed"})
                return
            self._article = dict(r)
            facts = [f for f in r.get("facts") or [] if isinstance(f, dict)]
            rec.detail.update({"facts": len(facts), "technical": bool(r.get("technical")), "words": len(str(r.get("body") or "").split())})
            log.info("“%s”: reviewing against %s", str(r.get("title") or "")[:120], count(len(facts), "fact and source", "facts and sources"), extra={"event": "quality_collect"})

    @listen(collect)
    async def review(self) -> None:
        st = self.state
        if st.outcome == "not_needed":
            return
        async with self.step("review") as rec:
            a = self._article
            facts = [s.ResearchFact.model_validate(f) for f in a.get("facts") or [] if isinstance(f, dict)]
            try:
                payload = s.QualityReviewInput(title=str(a.get("title") or "")[:500] or "Untitled", body=str(a.get("body") or "") or "(empty)", facts=facts, style_guide=str(a.get("styleGuide") or ""), checklist=[str(c) for c in a.get("checklist") or []])
                res = await run_agent("quality_reviewer", payload, agent_deps(self), tags=REVIEW_TAGS)
            except AgentBudgetExceeded as e:
                st.add_cost(e.metadata.cost_usd, e.metadata.total_tokens)
                self._error = f"budget: the LLM budget stopped the review ({e.scope})"[:500]
                log.warning("The LLM budget stopped the editorial review", extra={"event": "quality_budget"})
                return
            st.add_cost(res.metadata.cost_usd, res.metadata.total_tokens)
            self._model = model_of(res) or None
            if not res.ok or res.output is None:
                self._error = failure_of(res)
                log.warning("No review: %s", self._error, extra={"event": "quality_review_failed"})
                return
            out: s.QualityReviewOutput = res.output
            self._review = {
                "verdict": out.verdict,
                "score": out.score,
                "issues": [{"severity": i.severity, "category": i.category[:60], "location": i.location[:500], "problem": i.problem[:2000], "suggestion": i.suggestion[:2000]} for i in out.issues if i.problem.strip()][:100],
                "unsupportedClaims": [c[:1000] for c in out.unsupported_claims if c.strip()][:50],
                "summary": out.summary[:4000],
            }
            rec.detail.update({"verdict": out.verdict, "issues": len(self._review["issues"]), "unsupported_claims": len(self._review["unsupportedClaims"])})
            log.info(
                "Reviewed: verdict %s, %s, %s",
                out.verdict,
                count(len(self._review["issues"]), "issue"),
                count(len(self._review["unsupportedClaims"]), "unsupported claim"),
                extra={"event": "quality_reviewed", "verdict": out.verdict},
            )

    @listen(review)
    async def report(self) -> None:
        st = self.state
        if st.outcome == "not_needed":
            return
        async with self.step("report") as rec:
            body: dict[str, Any] = {"flowRunId": st.id, "model": self._model, **(self._review or {"error": self._error or "the reviewer gave no result"})}
            try:
                r = await self.once(f"editorial:{st.quality_run_id}", partial(self.deps.web.quality_editorial_result, st.quality_run_id, body))
            except WebAppError as e:
                if not _superseded(e):
                    raise
                st.outcome = "superseded"
                log.info("Not stored: %s", e.message, extra={"event": "quality_superseded"})
                return
            st.result = {"verdict": (self._review or {}).get("verdict"), "error": self._error, "readiness": r.get("readiness")}
            st.outcome = "reviewed" if self._review else "unverified"
            rec.detail.update({k: v for k, v in st.result.items() if v is not None})
            log.info("Editorial review stored%s", f"; the check run is {r.get('readiness')}" if r.get("readiness") else "", extra={"event": "quality_editorial_reported"})
