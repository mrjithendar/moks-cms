"""The queue flows (D-171): the web app's queued work, one kind per flow, run inside a CrewAI flow run.

search_submission_flow, rag_sync_flow, report_data_flow, report_email_flow, alt_text_flow, content_export_flow and
seo_backfill_flow. The web worker starts a kind's flow when one of its jobs is due and no run of it is going
(moks-cms src/lib/queue-flows.ts); the run then asks the web app for the next job of its kind again and again
(`POST /queue/<kind>/next`) until none is due, at most `limit` jobs or QUEUE_MAX_SECONDS. Each call runs one job in the
web app exactly as its worker would (claim, attempt count, lock renewal, retry with backoff, failure) and answers with
what happened and the lines the job logged, which go into this run's log. A burst of jobs is one run.

No model is called by these flows. A job that calls a model (alt text: the vision model) does so in the web app.
A failed call to the web app ends the drain (it is not retried, so a job is never claimed twice for one call): the job
it was running keeps its lock in the web app, and the worker hands it back to the queue when the lock runs out.
"""

from __future__ import annotations

import logging
import time
from collections import Counter
from typing import Any, ClassVar

from crewai.flow import listen, persist, start

from .. import narrate
from ..runs import INSTANCE_ONLY
from ..state import QueueState
from ..webapp import WebAppError
from .base import SeoFlow
from .jobs import relay_job_lines

log = logging.getLogger("seo_agent.flows.queue")

KIND_WORDS = {
    "seo": "SEO backfill slices (and SEO jobs queued while the agent was off)",
    "seo_submit": "search engine submissions (IndexNow, the Google sitemap, URL inspection)",
    "report": "report data (built and stored, then the Report flow starts)",
    "report_email": "report e-mails",
    "rag_sync": "Hybrid RAG syncs of changed posts (moks-rag cms_content)",
    "media_alt_text": "alt text batches for the media library",
    "content_export": "content exports with media files",
}
QUEUE_MAX_JOBS = 50
QUEUE_MAX_SECONDS = 1500.0
OUTCOMES = ("done", "retry", "failed", "lost")


def job_line(kind: str, r: dict[str, Any], n: int) -> str:
    """One job in words: "rag_sync job 3 (1b2c3d4e): done in 2.3 s, attempt 1 of 5; 4 more waiting"."""
    out = f"{kind} job {n} ({str(r.get('id') or '?')[:8]}): "
    outcome = str(r.get("outcome") or "unknown")
    attempt = f"attempt {r.get('attempt')} of {r.get('maxAttempts')}"
    secs = f"{(int(r.get('durationMs') or 0)) / 1000:.1f} s"
    if outcome == "done":
        out += f"done in {secs}, {attempt}"
    elif outcome == "retry":
        out += f"failed, {attempt}; it goes back to the queue for {str(r.get('retryAt') or '')[11:16]} UTC: {str(r.get('error') or '')[:300]}"
    elif outcome == "failed":
        out += f"failed for good ({attempt}): {str(r.get('error') or '')[:300]}"
    elif outcome == "lost":
        out += "finished after the worker's lock ran out and another run took it over; its result was not recorded"
    else:
        out += outcome
    waiting = r.get("waiting")
    if isinstance(waiting, int) and waiting:
        out += f"; {narrate.count(waiting, 'more')} waiting"
    return out


def _queue_flow(flow: str, kind: str) -> type[SeoFlow[QueueState]]:
    """Built per class: CrewAI 1.15 registers only the @start/@listen methods of the concrete class (see jobs.py)."""

    @persist(INSTANCE_ONLY)
    class QueueFlow(SeoFlow[QueueState]):
        FLOW: ClassVar[str] = flow
        KIND: ClassVar[str] = kind

        @start()
        async def drain(self) -> None:
            async with self.step("drain"):
                self.state.kind = self.KIND
                limit = self.state.limit or QUEUE_MAX_JOBS
                deadline = time.monotonic() + QUEUE_MAX_SECONDS
                log.info(f"Taking the queued {KIND_WORDS.get(self.KIND, self.KIND)} one at a time (at most {limit})", extra={"event": "queue_drain", "kind": self.KIND, "limit": limit})
                counts: Counter[str] = Counter()
                jobs: list[dict[str, Any]] = []
                while len(jobs) < limit:
                    if time.monotonic() > deadline:
                        log.info(f"Stopped after {int(QUEUE_MAX_SECONDS // 60)} minutes; the next run takes the rest", extra={"event": "queue_time_limit", "kind": self.KIND})
                        break
                    try:
                        r = await self.deps.web.queue_next(self.KIND)
                    except WebAppError as e:
                        log.warning(f"The web app did not run the next {self.KIND} job ({e.status} {e.code}: {e.message}); the rest wait for the next run", extra={"event": "queue_call_failed", "kind": self.KIND})
                        counts["call_failed"] += 1
                        self.state.errors.append(f"{self.KIND}: {e.message}"[:300])
                        break
                    relay_job_lines(self.KIND, r)
                    if r.get("empty"):
                        if r.get("reason"):
                            log.info(str(r["reason"])[:300], extra={"event": "queue_paused", "kind": self.KIND})
                        break
                    outcome = str(r.get("outcome") or "unknown")
                    counts[outcome] += 1
                    jobs.append({k: r.get(k) for k in ("id", "outcome", "attempt", "maxAttempts", "error", "retryAt", "durationMs") if r.get(k) is not None})
                    log.log(logging.WARNING if outcome in ("failed", "lost", "retry") else logging.INFO, job_line(self.KIND, r, len(jobs)), extra={"event": "queue_job", "kind": self.KIND, "outcome": outcome})
                    if outcome == "failed":
                        self.state.errors.append(f"{self.KIND} job {str(r.get('id') or '')[:8]}: {str(r.get('error') or 'failed')[:200]}")
                if len(jobs) >= limit:
                    log.info(f"Reached {limit} jobs; the next run takes the rest", extra={"event": "queue_job_limit", "kind": self.KIND})
                self.state.results = {**{o: counts.get(o, 0) for o in OUTCOMES}, "jobs": jobs[:50]}
                if not jobs and not counts:
                    log.info("Nothing was waiting in the queue", extra={"event": "queue_empty", "kind": self.KIND})

        @listen(drain)
        async def record_stats(self) -> None:
            async with self.step("record_stats"):
                r = self.state.results
                done, bad = int(r.get("done") or 0), int(r.get("failed") or 0) + int(r.get("lost") or 0)
                retry = int(r.get("retry") or 0)
                ran = done + bad + retry
                # Failed: jobs failed and none was done, or the web app could not be asked at all. Partial: some
                # failed or will be retried. Skipped: nothing was waiting.
                if (bad and not done) or (self.state.errors and not ran):
                    self.state.outcome = "failed"
                elif bad or retry or self.state.errors:
                    self.state.outcome = "partial"
                else:
                    self.state.outcome = "done" if ran else "skipped"
                log.info(
                    f"{narrate.count(ran, 'job')}: {done} done, {retry} back in the queue, {bad} failed",
                    extra={"event": "queue_summary", "kind": self.KIND, "done": done, "retry": retry, "failed": bad},
                )

    QueueFlow.__name__ = QueueFlow.__qualname__ = "".join(w.capitalize() for w in flow.split("_"))
    return QueueFlow


SearchSubmissionFlow = _queue_flow("search_submission_flow", "seo_submit")
RagSyncFlow = _queue_flow("rag_sync_flow", "rag_sync")
ReportDataFlow = _queue_flow("report_data_flow", "report")
ReportEmailFlow = _queue_flow("report_email_flow", "report_email")
AltTextFlow = _queue_flow("alt_text_flow", "media_alt_text")
ContentExportFlow = _queue_flow("content_export_flow", "content_export")
SeoBackfillFlow = _queue_flow("seo_backfill_flow", "seo")

# flow name → (class, queue kind); moks-cms src/lib/queue-flows.ts QUEUE_FLOWS is the same map.
QUEUE_FLOW_CLASSES: dict[str, tuple[type[SeoFlow[QueueState]], str]] = {
    cls.FLOW: (cls, cls.KIND)  # type: ignore[attr-defined]
    for cls in (SearchSubmissionFlow, RagSyncFlow, ReportDataFlow, ReportEmailFlow, AltTextFlow, ContentExportFlow, SeoBackfillFlow)
}
