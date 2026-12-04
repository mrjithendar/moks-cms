"""new_article_flow: an approved calendar idea → Editorial Crew → validate → **draft awaiting review**.

    load_brief → ground → draft (Editorial Crew) ─┬─ budget → paused
                            ▲                     └─ validate ─┬─ ok (or incomplete crew result) → save_draft (draft_ready)
                            └── errors, first try ─────────────┤
                                                               └─ errors after retry → failed

Starts when an admin creates a draft from an approved content-gap idea (the web app creates the CMS draft post and
reserves a `new_article` draft first). An incomplete crew result is still saved for the reviewer, marked incomplete,
with approval blocked by its error flags. Publishing happens only in publish_flow after a human approval.

`ground` (2026-11-26) asks the shared moks-rag service (app/site_context.py), when it is configured: is the brief's
target keyword already covered by a published article (cannibalization; each such article becomes a warning flag on
the draft), what seo_intel and the site's articles say on the topic, and which existing articles to link to. The crew
gets all of it as data (crews/editorial.py rag_sections). It also keeps the site's style guide current in seo_intel.
Best effort: without moks-rag, or when it fails, the step records why and the crew drafts as before.
"""

from __future__ import annotations

import logging
import re
from typing import Any, ClassVar
from urllib.parse import urlsplit

from crewai.flow import listen, or_, persist, router, start

from .. import seo_intel, site_context
from ..crews.research_gate import GATE_MARKER
from ..execution.lab import LabCommandRefused, LabUnavailable, extract_verifiable_blocks, lab_run_token, missing_commands, strip_verify_fence_attrs
from ..execution.lab_tools import catalogue as lab_tools
from ..llm import BudgetExceeded
from ..logs import RUN_ONLY
from ..narrate import count
from ..runs import INSTANCE_ONLY
from ..state import NewArticleState
from .base import SeoFlow, log_validation

log = logging.getLogger("seo_agent.flows.new_article")

PROMPT_VERSION = "seo-crew-v7"
MAX_ATTEMPTS = 2
EXTRA_HOSTS_SETTING = "Settings → Agent limits → Extra documentation sites agents may read"
MAX_HOST_FLAGS = 5
SHELL_FENCE_RE = re.compile(r"^\s*(`{3,}|~{3,})\s*(bash|sh|shell|zsh|console|shell-session|terminal)\b", re.MULTILINE | re.IGNORECASE)
LAB_TOOLS_FILE = "seo-agent/app/data/lab_tools.toml"


def lab_can_run() -> str:
    """What the lab can run, from its tool list (D-158), for the run log."""
    return f"self-contained commands using {lab_tools().describe()}, or read-only kubectl, without internet access"


def shell_blocks(body: str) -> int:
    """How many fenced shell blocks a draft has: what the writer could have marked for the lab."""
    return len(SHELL_FENCE_RE.findall(body))


def refused_hosts(urls: list[str]) -> list[str]:
    """The distinct host names of the documentation URLs the crew was refused, in the order it asked."""
    out: dict[str, None] = {}
    for u in urls:
        host = (urlsplit(u.strip()).hostname or "").lower().rstrip(".")
        if host:
            out.setdefault(host, None)
    return list(out)


def refused_host_flags(hosts: list[str]) -> list[dict[str, str]]:
    """One warning per refused documentation site (at most MAX_HOST_FLAGS), telling the reviewer where to add it."""
    flags = [
        {
            "claim": f"Documentation not read: {h}",
            "reason": f"The crew was refused this site (it is not on the documentation allowlist), so nothing in the draft comes from it. Add it under {EXTRA_HOSTS_SETTING}, then regenerate.",
            "severity": "warning",
        }
        for h in hosts[:MAX_HOST_FLAGS]
    ]
    if len(hosts) > MAX_HOST_FLAGS:
        flags.append({"claim": "Documentation not read", "reason": f"{count(len(hosts) - MAX_HOST_FLAGS, 'more site')} refused: {', '.join(hosts[MAX_HOST_FLAGS:])[:300]}", "severity": "warning"})
    return flags


@persist(INSTANCE_ONLY)
class NewArticleFlow(SeoFlow[NewArticleState]):
    FLOW: ClassVar[str] = "new_article_flow"

    @start()
    async def load_brief(self) -> None:
        async with self.step("load_brief"):
            s, web = self.state, self.deps.web
            if s.feedback:
                await self.retry(lambda: web.set_draft_status(s.draft_id, "generating", None))
            if s.feedback:
                log.info(f"Writing again with the reviewer's feedback ({len(s.feedback):,} characters)", extra={"event": "draft_feedback", RUN_ONLY: {"feedback": s.feedback[:2000]}})
            b = await self.retry(lambda: web.calendar_brief(s.calendar_id))
            s.brief = b
            s.article_id = b.get("postId") or s.article_id
            outline = [h for h in (b.get("outline") or []) if isinstance(h, str)]
            log.info(
                f"Brief: “{b.get('title', '')}” ({b.get('kind') or 'article'}" + (f", category {b['category']}" if b.get("category") else "") + f"), {count(len(outline), 'outline heading')}"
                + (", the current draft is rewritten" if b.get("currentDraft") else ", written from scratch"),
                extra={"event": "brief_loaded", "calendar_id": s.calendar_id, RUN_ONLY: {"outline": outline[:30], "target_keyword": b.get("targetKeyword"), "examples": len(b.get("examples") or [])}},
            )

    @listen(load_brief)
    async def ground(self) -> None:
        async with self.step("ground") as rec:
            s, extra, st = self.state, self.deps.extra, self.deps.settings
            rag = extra.get("rag")
            if rag is None:
                rec.detail["rag"] = "not_configured"
                log.info("No grounding: the shared knowledge base (moks-rag) is not configured; the crew writes from the brief alone", extra={"event": "ground_skipped"})
                return
            b = s.brief
            exclude = [str(v) for v in (b.get("path"), b.get("url")) if isinstance(v, str) and v]
            try:
                report = await site_context.cannibalization(rag, keyword=site_context.target_keyword(b), topic=str(b.get("title") or ""), site_url=st.site_url, exclude=exclude, embed=extra.get("ml_embed"), min_similarity=st.rag_cannibalization_min_similarity)
                g = await site_context.grounding(rag, b, site_url=st.site_url, exclude=exclude)
                links = await site_context.internal_links(rag, title=str(b.get("title") or ""), headings=[str(h) for h in (b.get("outline") or []) if isinstance(h, str)], site_url=st.site_url, exclude=exclude)
            except Exception as e:  # moks-rag down, token refused, embeddings failed: draft without it
                s.rag = {"error": f"{type(e).__name__}: {str(e)[:300]}"}
                rec.detail.update({"rag": "failed", "error": s.rag["error"]})
                log.warning(f"No grounding: moks-rag failed ({s.rag['error']}); the crew writes from the brief alone", extra={"event": "ground_failed"})
                return
            s.rag = {"keyword": report.keyword, "cannibalization": report.out(), "flags": [f.model_dump() for f in report.as_flags()], **g, "internal_links": [x.out() for x in links]}
            rec.detail.update({"rag": "ok", "keyword": report.keyword, "cannibalization_flagged": report.flagged, "seo_intel": len(g["seo_intel"]), "site_articles": len(g["site_articles"]), "link_candidates": len(links)})
            log.info(
                f"Grounding from moks-rag for “{report.keyword}”: {count(len(g['seo_intel']), 'passage')} of SEO knowledge (seo_intel), {count(len(g['site_articles']), 'related site article')}, {count(len(links), 'internal link candidate')}",
                extra={"event": "ground_result", RUN_ONLY: {"internal_links": [x.out() for x in links][:10]}},
            )
            flags = s.rag["flags"]
            log.log(
                logging.WARNING if flags else logging.INFO,
                f"Cannibalization check: {count(len(flags), 'published article')} may already cover this keyword (a warning for the reviewer, not a block)" if flags else "Cannibalization check: no published article covers this keyword",
                extra={"event": "cannibalization", "flagged": len(flags), RUN_ONLY: {"flags": flags[:10]}},
            )
            style = str(b.get("styleGuide") or "")
            if style.strip() and extra.get("rag_docs") is not None:
                try:
                    rec.detail["style_guide_sent"] = sent = await seo_intel.put_if_changed(rag, extra["rag_docs"], seo_intel.site_style_guide_doc(style, st.site_url))
                    log.info("Site style guide sent to seo_intel (it changed)" if sent else "Site style guide unchanged in seo_intel", extra={"event": "style_guide"})
                except Exception as e:
                    rec.detail["style_guide_error"] = f"{type(e).__name__}: {str(e)[:200]}"
                    log.warning(f"Site style guide not sent to seo_intel: {rec.detail['style_guide_error']}", extra={"event": "style_guide_failed"})

    @listen(or_(ground, "to_retry"))
    async def draft(self) -> None:
        async with self.step("draft"):
            s = self.state
            s.attempts += 1
            crew = self.deps.editorial_crew() if self.deps.editorial_crew else None
            if crew is None:
                raise RuntimeError("editorial crew is not configured")
            log.info(
                f"Attempt {s.attempts} of {MAX_ATTEMPTS}: the editorial crew researches, writes, reviews and checks the SEO of the draft"
                + (" (fixing the validator's errors from the last attempt)" if s.validator_feedback else ""),
                extra={"event": "draft_attempt", "attempt": s.attempts},
            )
            try:
                context = {"rag_context": s.rag} if s.rag and "error" not in s.rag else {}
                r = await crew.run(s.brief, feedback=s.feedback, validator_feedback=s.validator_feedback, feedback_untrusted=s.triggered_by == "mcp", draft_id=s.draft_id, **context)
            except BudgetExceeded as e:
                self.add_budget_cost(e)
                s.outcome = "paused_budget"
                s.errors.append(f"budget: {e.detail}")
                log.warning(f"Paused: the LLM budget is reached ({e.detail}). The draft is marked failed; run it again when there is budget", extra={"event": "draft_budget"})
                return
            s.add_cost(r.cost_usd, r.tokens)
            gate = str(r.draft.incomplete_reason or "") if r.status == "incomplete" else ""
            if GATE_MARKER in gate:
                # The research gate (D-152) stopped the crew before writing: nothing unsupported was written.
                s.outcome = "research_failed"
                s.errors.append(gate[gate.index(GATE_MARKER) :][:1000])
                s.crew = {"status": r.status, "tokens": r.tokens, "tool_calls": len(r.tool_calls), "fetched_sources": r.fetched_sources, "refused_sources": list(getattr(r, "refused_sources", None) or [])}
                log.warning(f"Research was not enough to write from: {s.errors[-1]}", extra={"event": "draft_research_failed"})
                return
            s.document = r.draft.model_dump()
            flags = (s.rag or {}).get("flags") or []
            if flags:  # an existing article already covers the keyword: a warning for the reviewer, never a block
                have = {(f.get("claim"), f.get("reason")) for f in s.document.get("fact_check_flags") or []}
                s.document["fact_check_flags"] = [*(s.document.get("fact_check_flags") or []), *(f for f in flags if (f["claim"], f["reason"]) not in have)]
            refused = list(getattr(r, "refused_sources", None) or [])
            s.crew = {"status": r.status, "tokens": r.tokens, "tool_calls": len(r.tool_calls), "fetched_sources": r.fetched_sources, "refused_sources": refused, "config": getattr(r, "config", None)}
            hosts = refused_hosts(refused)
            if hosts:
                # Whenever a site was refused, not only when nothing was fetched: run #17 (vLLM) read three Kubernetes
                # pages and no vLLM page, and nothing said so until the reviewer's flags.
                log.warning(
                    f"Documentation not read: {', '.join(hosts)} {'is' if len(hosts) == 1 else 'are'} not on the allowlist"
                    + (f" ({count(len(r.fetched_sources), 'page')} from other sites fetched)" if r.fetched_sources else " (no official documentation fetched)")
                    + f". Add {'it' if len(hosts) == 1 else 'them'} under {EXTRA_HOSTS_SETTING}, then regenerate",
                    extra={"event": "draft_no_sources", "hosts": hosts, RUN_ONLY: {"refused_sources": refused[:15]}},
                )
                have = {(f.get("claim"), f.get("reason")) for f in s.document.get("fact_check_flags") or []}
                s.document["fact_check_flags"] = [*(s.document.get("fact_check_flags") or []), *(f for f in refused_host_flags(hosts) if (f["claim"], f["reason"]) not in have)]
            doc = s.document
            log.info(
                f"Draft written: “{doc.get('title', '')}”, {count(len(str(doc.get('body_mdx') or '').split()), 'word')}, {count(len(doc.get('fact_check_flags') or []), 'fact-check flag')}"
                + (", marked incomplete" if doc.get("incomplete") else "")
                + (f"; {count(len(r.fetched_sources or []), 'source')} fetched" if r.fetched_sources else ""),
                extra={"event": "draft_written", RUN_ONLY: {"meta_description": doc.get("meta_description"), "fact_check_flags": (doc.get("fact_check_flags") or [])[:10]}},
            )

    @router(draft)
    def after_draft(self) -> str:
        if self.state.outcome == "research_failed":
            return "to_research_failed"
        return "to_paused" if self.state.outcome == "paused_budget" else "to_verify"

    @listen("to_verify")
    async def verify_and_capture(self) -> None:
        async with self.step("verify_and_capture") as rec:
            s, st = self.state, self.deps.settings
            doc = s.document or {}
            body = str(doc.get("body_mdx") or "")
            blocks = extract_verifiable_blocks(body, max_commands=st.lab_max_commands, max_gifs=st.lab_max_gifs)
            clean_body = strip_verify_fence_attrs(body)
            if clean_body != body:
                doc["body_mdx"] = clean_body
            # Say in words why nothing ran: run #20 (Terraform) showed only "blocks 0", and the owner had to ask.
            if not st.lab_verification_enabled:
                rec.detail.update({"enabled": False, "blocks": len(blocks), "verified": 0})
                log.info("Lab verification is off (SEO_LAB_VERIFICATION_ENABLED), so no command in this draft was run", extra={"event": "lab_off"})
                return
            if not blocks:
                shell = shell_blocks(body)
                rec.detail.update({"enabled": True, "blocks": 0, "verified": 0, "shell_blocks": shell})
                log.info(
                    "Lab verification ran nothing: the writer marked no command for the lab"
                    + (f" ({count(shell, 'shell block')} in the draft, none marked)" if shell else " (the draft has no shell block)")
                    + f". It marks only safe commands the lab can run: {lab_can_run()}",
                    extra={"event": "lab_nothing_marked", "shell_blocks": shell},
                )
                return
            lab_fn = self.deps.extra.get("lab_run")
            if lab_fn is None and not st.lab_manager_url:
                rec.detail.update({"enabled": True, "blocks": len(blocks), "skipped": "no_lab_manager_url"})
                log.warning(
                    f"Lab verification is on, but SEO_LAB_MANAGER_URL is not set: {count(len(blocks), 'marked command')} not checked",
                    extra={"event": "lab_unavailable", "verified": 0, "failed": 0, "refused": 0},
                )
                return
            verified, failed, captures, refused, unverified = 0, 0, 0, 0, 0
            missing: dict[str, None] = {}  # tools the lab image lacks, in the order the commands asked for them
            unavailable = ""
            flags = list(doc.get("fact_check_flags") or [])
            updated_body = str(doc.get("body_mdx") or "")
            for blk in blocks:
                try:
                    res = await (lab_fn(blk) if lab_fn is not None else self._call_lab_manager(blk))
                except LabCommandRefused as e:
                    refused += 1
                    flags.append({"claim": blk.command[:200], "reason": f"Not verified: the lab will not run this command ({str(e)[:200]})", "severity": "warning"})
                    continue
                except Exception as e:  # the lab ran nothing (token refused, down, no answer): the other commands would fail the same way
                    unavailable = str(e)[:200] if isinstance(e, LabUnavailable) else f"{type(e).__name__}: {str(e)[:200]}"
                    break
                rc = int(res.get("exit_code", 1))
                if rc == 0:
                    verified += 1
                    media_b64 = res.get("media_b64")
                    media_mime = res.get("media_mime")
                    if media_b64 and media_mime in ("image/png", "image/gif"):
                        ext = "gif" if media_mime == "image/gif" else "png"
                        alt = f"Verified terminal output for {blk.command.splitlines()[0][:120]}"
                        try:
                            up = await self.deps.web.store_draft_media(
                                s.draft_id,
                                {"filename": f"lab-{blk.index}.{ext}", "alt": alt, "mimeType": media_mime, "data": media_b64, "command": blk.command[:500]},
                            )
                            src = str(up.get("src") or "")
                            if src:
                                captures += 1
                                clean_block = strip_verify_fence_attrs(blk.full_match)
                                img_md = f"\n\n![{alt}]({src})"
                                if clean_block in updated_body:
                                    updated_body = updated_body.replace(clean_block, clean_block + img_md, 1)
                        except Exception as e:
                            log.warning(f"Lab media upload failed for block {blk.index}: {e}", extra={"event": "lab_media_failed"})
                elif tools := missing_commands(rc, str(res.get("stderr") or "")):
                    # A Terraform calendar draft (2026-12-04) failed validation on "terraform: command not found": the
                    # lab image had no terraform, which says nothing about the article (D-158).
                    unverified += 1
                    missing.update(dict.fromkeys(tools))
                    flags.append({"claim": blk.command[:200], "reason": f"Not verified: the lab has no {', '.join(tools)} (its tools are listed in {LAB_TOOLS_FILE})", "severity": "warning"})
                elif res.get("timed_out"):
                    unverified += 1
                    flags.append({"claim": blk.command[:200], "reason": f"Not verified: the lab did not answer within {st.lab_job_timeout_s} s", "severity": "warning"})
                else:
                    failed += 1
                    err = str(res.get("stderr") or res.get("stdout") or f"exit code {rc}")[:300]
                    flags.append({"claim": blk.command[:200], "reason": f"Ephemeral lab ({blk.mode}) failed with exit {rc}: {err}", "severity": "error"})
            if unavailable:
                # One note for the reviewer, not one per command: the lab's error says nothing about the article.
                unchecked = len(blocks) - verified - failed - refused - unverified
                flags.append({"claim": "Lab verification", "reason": f"The lab did not run ({unavailable}); {count(unchecked, 'command')} in this draft not checked", "severity": "warning"})
            doc["body_mdx"] = updated_body
            doc["fact_check_flags"] = flags
            rec.detail.update(
                {
                    "enabled": True, "blocks": len(blocks), "verified": verified, "failed": failed, "refused": refused, "unverified": unverified, "captures": captures,
                    **({"missing_tools": list(missing)} if missing else {}), **({"unavailable": unavailable} if unavailable else {}),
                }
            )
            if unavailable:
                log.warning(
                    f"Lab verification did not run ({unavailable}): {verified} verified, {failed} failed, {count(len(blocks) - verified - failed - refused - unverified, 'command')} not checked",
                    extra={"event": "lab_unavailable", "verified": verified, "failed": failed, "refused": refused},
                )
                return
            log.info(
                f"Lab verification: {verified} verified, {failed} failed"
                + (f", {refused} refused by the lab" if refused else "")
                + (f", {unverified} not verified" if unverified else "")
                + f", {captures} terminal capture(s) uploaded"
                + (f". The lab has no {', '.join(missing)}: add {'it' if len(missing) == 1 else 'them'} to {LAB_TOOLS_FILE} to check such commands" if missing else ""),
                extra={"event": "lab_verified", "verified": verified, "failed": failed, "refused": refused, "unverified": unverified, "captures": captures, "missing_tools": list(missing)},
            )

    async def _call_lab_manager(self, blk: Any) -> dict[str, Any]:
        """POST the command to the seo-agent's lab endpoint. A flow-run pod has no agent token, so it sends the lab run
        token derived from the callback token (execution/lab.py lab_run_token). Raises LabCommandRefused (422) or
        LabUnavailable (any other error, or no answer)."""
        import httpx

        st = self.deps.settings
        token = lab_run_token(st.callback_token) or st.agent_token
        headers = {"Authorization": f"Bearer {token}"} if token else {}
        try:
            async with httpx.AsyncClient(timeout=st.lab_job_timeout_s + 20) as client:
                r = await client.post(
                    f"{st.lab_manager_url}/internal/lab/run",
                    json={"mode": blk.mode, "command": blk.command, "capture": blk.capture, "run_hint": str(self.state.id)[:12]},
                    headers=headers,
                )
        except httpx.HTTPError as e:
            raise LabUnavailable(f"no answer from the seo-agent: {type(e).__name__}") from e
        detail = ""
        if r.is_error:
            try:
                got = r.json()
            except ValueError:
                got = None
            d = got.get("detail") if isinstance(got, dict) else None
            if isinstance(d, list) and d and isinstance(d[0], dict):  # FastAPI's own validation error (e.g. a command over 2,000 characters)
                d = d[0].get("msg")
            detail = str(d or "")[:200]
        if r.status_code == 422:
            raise LabCommandRefused(detail or "it fails the lab's safety rules")
        if r.is_error:
            raise LabUnavailable(f"HTTP {r.status_code}" + (f": {detail}" if detail else ""))
        return dict(r.json())

    @listen(verify_and_capture)
    async def validate_draft(self) -> None:
        async with self.step("validate_draft"):
            s = self.state
            doc = s.document or {}
            report = await self.retry(lambda: self.deps.web.validate(str(s.article_id), {"draftId": s.draft_id, "kind": "new_article", "document": doc}))
            s.validation_report = report
            log_validation(log, report, retry=bool(report.get("errors")) and s.attempts < MAX_ATTEMPTS and not doc.get("incomplete"))
            if report.get("errors") and s.attempts < MAX_ATTEMPTS and not doc.get("incomplete"):
                # Kept apart from the reviewer's feedback, which the retry must still address.
                s.validator_feedback = "- " + "\n- ".join(list(report["errors"])[:20])

    @router(validate_draft)
    def after_validate(self) -> str:
        s = self.state
        errors = s.validation_report.get("errors")
        incomplete = bool((s.document or {}).get("incomplete"))
        if errors and not incomplete:
            return "to_retry" if s.attempts < MAX_ATTEMPTS else "to_fail"
        return "to_ok"

    @listen("to_ok")
    async def save_draft(self) -> None:
        async with self.step("save_draft"):
            s = self.state
            doc = s.document or {}
            r = s.validation_report
            await self.retry(lambda: self.deps.web.save_draft(s.draft_id, {"kind": "new_article", "document": doc, "changes": r.get("changes") or [], "flags": r.get("flags") or [], "summary": f"New article: {doc.get('title', '')}", "model": self._body_model(), "promptVersion": (s.crew.get("config") or {}).get("prompt_version") or PROMPT_VERSION, "threadId": s.draft_id, "runId": s.id}))
            s.feedback = s.validator_feedback = None
            s.outcome = "draft_ready"
            log.info(f"Saved: draft {s.draft_id} “{doc.get('title', '')}” goes into its post; the owner's publishing policy decides what happens next", extra={"event": "draft_saved", "draft_id": s.draft_id})

    def _body_model(self) -> str:
        """The model recorded on the draft: the one that wrote the body (per-run override, SEO_CREW_MODELS, default)."""
        st = self.deps.settings
        return str(((self.state.brief or {}).get("models") or {}).get("writer") or st.crew_models.get("editorial.writer") or st.llm_model)

    @listen("to_fail")
    async def failed(self) -> None:
        async with self.step("failed"):
            s = self.state
            reason = f"Validation failed: {'; '.join(list(s.validation_report.get('errors') or [])[:5])}"[:1000]
            await self.retry(lambda: self.deps.web.set_draft_status(s.draft_id, "generation_failed", reason))
            s.errors.append(reason)
            s.outcome = "generation_failed"
            log.warning(f"Gave up after {count(s.attempts, 'attempt')}: {reason}. The draft is marked failed in the review queue", extra={"event": "draft_failed"})

    @listen("to_research_failed")
    async def research_failed(self) -> None:
        async with self.step("research_failed"):
            s = self.state
            why = (s.errors[-1] if s.errors else GATE_MARKER).replace(f"{GATE_MARKER}: ", "")
            await self.retry(lambda: self.deps.web.set_draft_status(s.draft_id, "generation_failed", f"Research insufficient: {why}"[:1000]))
            log.warning("The draft is marked research failed; nothing was written. Add sources (or the documentation sites) and generate it again", extra={"event": "draft_marked_research_failed"})

    @listen("to_paused")
    async def paused(self) -> None:
        async with self.step("paused"):
            s = self.state
            await self.retry(lambda: self.deps.web.set_draft_status(s.draft_id, "generation_failed", f"Paused: {s.errors[-1] if s.errors else 'LLM budget reached'}"))
