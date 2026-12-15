"""publish_flow: started **only** by a human approval (POST /review/{draft_id}/decision, approve), or (D-181) by the web
app's publication tick for a calendar post it found eligible (POST /editorial/publications/{id}/start).

Review mode (an approval):

    apply_changes → cms_publish ─┬─ refused ───────────────────────────────→ publish_failed
                                 └─ verify_live ─┬─ passed → submit_search → reindex → schedule_measure (published)
                                                 └─ failed (3 attempts) → alert + one-click rollback offer (verify_failed)

Calendar mode (a publication attempt, trigger "publication"):

    apply_changes (claim: the web app checks eligibility again) ─┬─ not claimed ──────────→ publish_refused
                                                                 └─ cms_publish (the web app checks once more,
                                                                    publishes, replays a retried request)
                                                                      └─ verify_live → published | verify_failed

    The web app's publish already queues the search-engine pings and the article index sync, so nothing is submitted
    here; a failed live check alerts the admins and the post stays published (a person decides).

Two independent gates (D-58):
1. The run manager accepts `publish_flow` only from the review decision endpoint (`triggered_by="approval"`); the
   generic kickoff API, CronJob triggers, flows and every MCP tool are refused (app/flows/__init__.py, tests).
2. The web app's `publishWithApproval` (v3 D-43) publishes only for an approval an admin recorded in the review UI:
   unused, unexpired, for this draft, with exactly these accepted change ids, approver still admin. The approval is
   consumed before anything is written, so it works once.

Edits are the reviewer's per-change edits; the web app has already stored them on the draft and refuses a publish
whose edits differ from what is stored.
"""

from __future__ import annotations

import logging
from functools import partial
from typing import Any, ClassVar

from crewai.flow import listen, persist, router, start

from ..narrate import count, facts, shape
from ..runs import INSTANCE_ONLY
from ..state import PublishState
from ..webapp import WebAppError
from .base import SeoFlow

log = logging.getLogger("seo_agent.flows.publish")


@persist(INSTANCE_ONLY)
class PublishFlow(SeoFlow[PublishState]):
    FLOW: ClassVar[str] = "publish_flow"

    @start()
    async def apply_changes(self) -> None:
        async with self.step("apply_changes"):
            s = self.state
            if s.publication_id or s.triggered_by == "publication":
                await self._claim()
                return
            if s.triggered_by != "approval":
                # Defence in depth: the runner already refuses this; a flow must never publish on any other trigger.
                raise PermissionError("publish_flow runs only from a human approval")
            unknown = sorted(set(s.edits) - set(s.accepted_change_ids))
            if unknown:
                s.outcome = "publish_failed"
                s.errors.append(f"edits for changes that are not accepted: {', '.join(unknown[:5])}")
                log.warning(f"Not publishing: {s.errors[-1]}", extra={"event": "publish_refused"})
                return
            d = await self.retry(lambda: self.deps.web.draft_summary(s.draft_id))
            s.article_id = d.get("articleId")
            if not s.accepted_change_ids and d.get("kind") != "new_article":  # a new article has no change list
                s.outcome = "publish_failed"
                s.errors.append("no accepted changes")
                log.warning(f"Not publishing: {s.errors[-1]}", extra={"event": "publish_refused"})
                return
            log.info(
                f"Approved by a person: {count(len(s.accepted_change_ids), 'accepted change')}" + (f", {len(s.edits)} edited by the reviewer" if s.edits else "") + f", draft {s.draft_id} ({d.get('kind') or 'optimize'}) for article {s.article_id}",
                extra={"event": "publish_approved", "changes": len(s.accepted_change_ids), "edits": len(s.edits)},
            )

    async def _claim(self) -> None:
        """Calendar mode: claim the attempt. The web app grants it only while the post is still eligible."""
        s = self.state
        if s.triggered_by != "publication" or not s.publication_id:
            # Defence in depth: the runner already refuses this; a calendar attempt is never published on another trigger.
            raise PermissionError("a calendar publication runs only from the publication tick, with its attempt")
        r = await self.retry(lambda: self.deps.web.claim_publication(s.publication_id, s.id))
        pub = dict(r.get("publication") or {})
        s.calendar_id = pub.get("calendarId")
        if not r.get("claimed"):
            s.outcome = "publish_refused"
            reasons = [str(x) for x in (r.get("reasons") or [])][:5]
            s.errors.append(f"not claimed: the attempt is {r.get('status')}" + (f" ({'; '.join(reasons)})" if reasons else ""))
            log.warning(f"Not publishing: {s.errors[-1]}", extra={"event": "publish_refused"})
            return
        log.info(f"Claimed publication attempt {pub.get('attempt')} for calendar item {s.calendar_id}: the web app found the post eligible", extra={"event": "publish_claimed", "attempt": pub.get("attempt")})

    @router(apply_changes)
    def after_apply(self) -> str:
        return "to_stop" if self.state.outcome in ("publish_failed", "publish_refused") else "to_publish"

    @listen("to_publish")
    async def cms_publish(self) -> None:
        async with self.step("cms_publish"):
            s = self.state
            if s.publication_id:
                await self._publish_calendar()
                return
            saw_transient = False

            async def attempt() -> dict[str, Any]:
                nonlocal saw_transient
                try:
                    return dict(await self.deps.web.publish(s.draft_id, s.approval_id, s.accepted_change_ids, s.edits))
                except WebAppError as e:
                    saw_transient = saw_transient or e.transient
                    raise

            log.info("Publishing through the web app (it checks the approval once more and consumes it)", extra={"event": "publish_started"})
            try:
                r = await self.retry(attempt)
            except WebAppError as e:
                if e.transient:
                    raise
                # A transient failure (timeout, 5xx) may have hidden a publish that committed; the retry then meets the
                # used approval. The web app replays the result for the Idempotency-Key; an older web app answers 403,
                # so check the draft before calling this a failure.
                if saw_transient and await self._published_by_this_approval():
                    s.publish_result = {"ok": True, "status": "published", "recovered": True}
                    log.info("Published: an earlier attempt that timed out had gone through (the draft shows this approval)", extra={"event": "publish_done", "recovered": True})
                    return
                s.publish_result = {"ok": False, "status": e.status, "error": e.message}
                s.errors.append(f"publish: {e.message}")
                s.outcome = "publish_failed"
                log.warning(f"The web app refused to publish ({e.status} {e.code}): {e.message}", extra={"event": "publish_failed"})
                return
            if r.get("status") == "queued":
                # D-192: the calendar post waits only for images, checks or its draft; the web app recorded the
                # approval as a publish request and its editorial tick publishes it once they clear. Nothing to verify.
                s.publish_result = {"ok": False, **r}
                s.outcome = "publish_queued"
                log.info(f"Queued by the web app: {r.get('message') or 'it publishes once its waits clear'}", extra={"event": "publish_queued"})
                return
            s.publish_result = {"ok": True, **r}
            log.info("Published" + (f": {facts(r)}" if facts(r) else ""), extra={"event": "publish_done"})

    async def _publish_calendar(self) -> None:
        """Calendar mode: the web app checks eligibility once more and publishes; a retry after a lost response gets the
        same result back (the attempt is published once, by a unique index)."""
        s = self.state
        log.info("Publishing the calendar post through the web app (it checks the post once more)", extra={"event": "publish_started"})
        try:
            r = dict(await self.retry(lambda: self.deps.web.publish_publication(s.publication_id, s.id)))
        except WebAppError as e:
            if e.transient:
                raise
            s.publish_result = {"ok": False, "status": e.status, "error": e.message}
            s.errors.append(f"publish: {e.message}")
            s.outcome = "publish_failed"
            log.warning(f"The web app did not publish ({e.status} {e.code}): {e.message}", extra={"event": "publish_failed"})
            return
        s.publish_result = {"ok": True, **r}
        s.public_url = r.get("publicUrl")
        log.info(f"Published at {s.public_url}" + (" (an earlier request had gone through)" if r.get("replayed") else ""), extra={"event": "publish_done", "replayed": bool(r.get("replayed"))})

    async def _published_by_this_approval(self) -> bool:
        s = self.state
        for i in range(3):
            try:
                d = await self.retry(lambda: self.deps.web.draft_summary(s.draft_id))
            except WebAppError:
                return False
            status = d.get("status")
            if status == "published":
                by = d.get("publishedApprovalId")
                return by is None or str(by) == s.approval_id  # None: a web app without the field
            if status != "publishing" or i == 2:
                return False
            await self.deps.sleep(5.0)  # the first attempt is still writing
        return False

    @router(cms_publish)
    def after_publish(self) -> str:
        return "to_verify" if self.state.publish_result.get("ok") else "to_stop"

    @listen("to_verify")
    async def verify_live(self) -> None:
        async with self.step("verify_live"):
            s = self.state
            n = len(self.deps.verify_delays)
            last: dict[str, object] = {}
            for attempt, delay in enumerate(self.deps.verify_delays, start=1):
                await self.deps.sleep(delay)  # the other replica's content cache lives 30 s
                if s.publication_id:
                    last = await self.retry(partial(self.deps.web.verify_publication, s.publication_id, attempt, final=attempt == n))
                else:
                    last = await self.retry(partial(self.deps.web.verify, s.draft_id, attempt, final=attempt == n))
                state = str(last.get("state") or "unknown")
                log.log(
                    logging.INFO if state == "passed" or attempt < n else logging.WARNING,
                    f"Live check {attempt} of {n} (after {delay:.0f} s): {state}" + (f": {facts(last, skip=('state',))}" if facts(last, skip=("state",)) else ""),
                    extra={"event": "publish_verify", "attempt": attempt, "state": state},
                )
                if last.get("state") == "passed":
                    break
            s.verification = dict(last)
            if s.publication_id:
                # Calendar mode ends here: the web app's publish queued the search-engine pings and the index sync; a
                # failed final check has alerted the admins (the post stays published, a person decides).
                s.outcome = "published" if last.get("state") == "passed" else "verify_failed"
                if s.outcome == "verify_failed":
                    s.errors.append("live verification failed; the admins were alerted")

    @router(verify_live)
    def after_verify(self) -> str:
        if self.state.publication_id:
            return "to_stop"
        return "to_submit" if self.state.verification.get("state") == "passed" else "to_verify_failed"

    @listen("to_verify_failed")
    async def offer_rollback(self) -> None:
        async with self.step("offer_rollback"):
            # final=True already made the web app audit the failure and send the alert with the one-click rollback
            # link; nothing is submitted to search engines.
            self.state.outcome = "verify_failed"
            self.state.errors.append("live verification failed; rollback offered")
            log.warning("The live page does not show the approved changes: an alert with a one-click rollback was sent; nothing is submitted to search engines", extra={"event": "publish_rollback_offered"})

    @listen("to_submit")
    async def submit_search(self) -> None:
        async with self.step("submit_search"):
            s = self.state
            log.info("Submitting the changed page to search engines", extra={"event": "submit_started"})
            s.submission_results = await self.once(f"submit:{s.draft_id}", lambda: self.deps.web.submit(s.draft_id))
            log.info(f"Submitted: {shape(s.submission_results) or 'done'}", extra={"event": "submit_done"})

    @listen(submit_search)
    async def reindex(self) -> None:
        async with self.step("reindex"):
            s = self.state
            if not (self.deps.reindex and s.article_id):
                log.info("Article index not updated here (no reindex configured, or no article)", extra={"event": "reindex_skipped"})
                return
            try:
                s.reindex = await self.deps.reindex([s.article_id], False)  # the web app syncs the post to moks-rag again
                log.info(f"Article index: the changed article was handed to the web app's sync jobs: {facts(s.reindex) or 'done'}", extra={"event": "reindex_result"})
            except Exception as e:  # the page is live and submitted; a stale index is not a publish failure
                s.errors.append(f"reindex: {type(e).__name__}")
                log.warning(f"Article index not updated ({type(e).__name__}); the page is live, the next reindex catches up", extra={"event": "reindex_failed"})

    @listen(reindex)
    async def schedule_measure(self) -> None:
        async with self.step("schedule_measure"):
            # The web app's daily outcomes job captures +28/+56-day metrics against the baseline stored at publish.
            self.state.measurement = {"by": "web outcomes job", "windows_days": [28, 56]}
            self.state.outcome = "published"
            log.info("Results are measured by the web app's daily outcomes job, 28 and 56 days from now, against the numbers before the change", extra={"event": "measure_scheduled"})

    @listen("to_stop")
    async def stop(self) -> None:
        async with self.step("stop"):
            self.state.outcome = self.state.outcome or "publish_failed"
