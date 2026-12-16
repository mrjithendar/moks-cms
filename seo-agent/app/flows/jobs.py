"""The SEO jobs' flows: data-only flows (no LLM) around the web app's job runner.

gsc_sync_flow, ga4_sync_flow and tech_audit_flow since v4; since D-170 every other SEO job as well (recommendations,
keyword refresh, outcomes, retention, drafts digest, automatic links, broken links, the three DataForSEO jobs and AI
visibility), so every SEO job the site runs is a CrewAI flow run with a log and a trace.

lock (the run manager's advisory lock) → run the existing job in the web app (`runSeoJob`: it keeps its own per-type
lease, seo_sync_jobs row and metrics) → record its stats on the run. The slot (e.g. the date) makes a scheduled run
idempotent: the web app skips a job type whose scheduled run for that slot already exists.

The run log says which job it asked for, every line the job logged in the web app while it ran (D-170: the web app
returns them with the result), and what came back: rows written, the date range, a partial or skipped run and why, the
error, what the job's paid API calls cost. A job that calls a model (AI visibility, the optional recommendation
suggestions) does so in the web app.

A job that succeeds with a note (errorCode without failing: "up_to_date" when DataForSEO had nothing stale to buy,
"no_data" when GA4 read nothing) ends with that code as the run's outcome, so the run list says "up to date" rather
than "done"; the note itself is in the log and in outputs.result.error.
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import Any, ClassVar

from crewai.flow import listen, persist, start

from .. import narrate
from ..runs import INSTANCE_ONLY
from ..state import JobState
from .base import SeoFlow

log = logging.getLogger("seo_agent.flows.jobs")

JOB_WORDS = {
    "gsc_sync": "the Search Console sync (clicks, impressions and positions per page and query, into seo_gsc_* tables)",
    "ga4_sync": "the Google Analytics 4 sync (sessions and engagement per page, into seo_ga4_* tables)",
    "technical_scan": "the technical audit (crawls the site's pages and records their issues)",
    "recommendations": "the SEO recommendation rules (on the latest Search Console, GA4 and audit data)",
    "keywords_refresh": "the keyword refresh (query clusters, intent of new queries, tracked-keyword alerts)",
    "outcomes": "the outcome measurement (what recommendations, drafts and calendar articles achieved)",
    "retention": "the data retention clean-up (SEO data, job history and run history past their retention)",
    "drafts_digest": "the drafts digest e-mail (drafts waiting for review)",
    "auto_links": "the automatic internal links (the link rules in SEO settings)",
    "link_check": "the broken link check (links in published articles)",
    "dataforseo_keywords": "the DataForSEO keyword metrics (search volume, difficulty, CPC and intent of stale queries)",
    "serp_ranks": "the DataForSEO live Google ranks (every tracked keyword)",
    "backlinks": "the DataForSEO backlinks snapshot (the site's referring domains)",
    "ai_visibility": "the AI visibility check (the tracked prompts asked to AI assistants)",
    "content_maintenance": "the content maintenance scan (dependency inventory, release checks, outdated or broken examples, Lab-tested corrections for review)",
}
LEVELS = {"debug": logging.DEBUG, "info": logging.INFO, "warn": logging.WARNING, "error": logging.ERROR}
MAX_LINES = 200
STATUS_WORDS = {"succeeded": "succeeded", "partial": "partly done (the next run carries on)", "failed": "failed", "skipped": "skipped"}


def job_result(job: str, r: dict[str, Any]) -> str:
    """The web app's answer in words: "gsc_sync succeeded: 1,234 rows written for 2026-10-29 to 2026-11-25"."""
    st = str(r.get("status") or "unknown")
    out = f"{job} {STATUS_WORDS.get(st, st)}"
    if st != "skipped":
        out += f": {narrate.count(int(r.get('rows') or 0), 'row')} written"
    w = r.get("window")
    if isinstance(w, dict) and w.get("start"):
        out += f" for {w.get('start')} to {w.get('end')}"
    if r.get("skipped"):
        out += f" ({r['skipped']}" + (f"; that run {r['previousStatus']}" if r.get("previousStatus") else "") + ")"
    cost = r.get("costUsd")
    if isinstance(cost, int | float) and not isinstance(cost, bool) and cost > 0:
        out += f", paid API calls ${cost:.2f}" if cost >= 0.01 else f", paid API calls ${cost:.4f}"
    if r.get("error"):
        out += f". {'Error' if st == 'failed' else 'Note'}" + (f" ({r['errorCode']})" if r.get("errorCode") else "") + f": {str(r['error'])[:300]}"
    return out


def job_outcome(r: dict[str, Any]) -> str:
    """The run's outcome from the web job's status: failed | skipped | partial, the note's code for a success that
    carries one ("up_to_date", "no_data"), else "done"."""
    st = str(r.get("status") or "")
    if st in ("failed", "skipped", "partial"):
        return st
    code = str(r.get("errorCode") or "")
    return code if st == "succeeded" and r.get("error") and code.replace("_", "").isalnum() and len(code) <= 40 else "done"


def relay_job_lines(job: str, r: dict[str, Any]) -> int:
    """The log lines the web app wrote while it ran the job (POST /jobs/run `lines`, D-170), into this run's log, in
    order, at their own level: "web app: DataForSEO request refused (status 403, code 40104)". Returns how many."""
    lines = r.get("lines")
    n = 0
    for line in lines[:MAX_LINES] if isinstance(lines, list) else []:
        if not isinstance(line, dict) or not str(line.get("msg") or "").strip():
            continue
        raw = line.get("fields")
        fields: dict[str, Any] = raw if isinstance(raw, dict) else {}
        said = ", ".join(f"{k} {v}" for k, v in list(fields.items())[:12] if isinstance(v, str | int | float | bool))
        msg = str(line["msg"]).strip()[:1000]
        log.log(LEVELS.get(str(line.get("level")), logging.INFO), f"web app: {msg}" + (f" ({said})" if said else ""), extra={"event": "job_log", "job": job, "web_time": str(line.get("time") or "")[:40]})
        n += 1
    dropped = int(r.get("droppedLines") or 0)
    if dropped:
        log.info(f"web app: {narrate.count(dropped, 'more line')} of this job not shown here (the web app's own logs have them)", extra={"event": "job_log_dropped", "job": job, "dropped": dropped})
    return n


def _job_flow(flow: str, job: str) -> type[SeoFlow[JobState]]:
    """CrewAI 1.15 registers @start/@listen methods defined on the concrete class only (inherited ones are ignored),
    so each job flow is built here with its own methods."""

    @persist(INSTANCE_ONLY)
    class JobFlow(SeoFlow[JobState]):
        FLOW: ClassVar[str] = flow
        JOB: ClassVar[str] = job

        @start()
        async def run_job(self) -> dict[str, Any]:
            async with self.step("run_job"):
                slot = self.state.slot or (datetime.now(UTC).strftime("%Y-%m-%d") if self.state.triggered_by == "cron" else None)
                self.state.job_type, self.state.slot = self.JOB, slot
                trigger = "schedule" if self.state.triggered_by == "cron" else "manual"
                log.info(
                    f"Asking the web app to run {JOB_WORDS.get(self.JOB, self.JOB)}" + (f", scheduled for {slot}" if trigger == "schedule" and slot else ", started by hand"),
                    extra={"event": "job_requested", "job": self.JOB, "slot": slot, "trigger": trigger},
                )
                # Phase 02 G-RUN-8: the call carries an Idempotency-Key (this run and step), so a retry after a read timeout is
                # answered with the first call's result (or told to wait while it runs) instead of running the job twice.
                r = await self.once("run_job", lambda: self.deps.web.run_job(self.JOB, slot, trigger))
                relay_job_lines(self.JOB, r)
                st = str(r.get("status") or "")
                log.log(logging.WARNING if st == "failed" else logging.INFO, job_result(self.JOB, r), extra={"event": "job_result", "job": self.JOB, "status": st, "rows": r.get("rows")})
                self.state.result = {k: r.get(k) for k in ("id", "status", "rows", "error", "errorCode", "window", "correlationId", "skipped", "costUsd")}
                return r

        @listen(run_job)
        async def record_stats(self) -> None:
            async with self.step("record_stats"):
                st = str(self.state.result.get("status") or "")
                # The web job's own statuses: succeeded | partial | failed | skipped (skipped = slot already done,
                # locked, not configured or nothing to check; none of those is a failure of the flow).
                self.state.outcome = job_outcome(self.state.result)
                if st == "failed":
                    self.state.errors.append(f"{self.JOB}: {self.state.result.get('error') or 'failed'}")

    JobFlow.__name__ = JobFlow.__qualname__ = "".join(w.capitalize() for w in flow.split("_"))
    return JobFlow


GscSyncFlow = _job_flow("gsc_sync_flow", "gsc_sync")
Ga4SyncFlow = _job_flow("ga4_sync_flow", "ga4_sync")
TechAuditFlow = _job_flow("tech_audit_flow", "technical_scan")
# D-170: every other SEO job (moks-cms src/lib/seo-intel/job-flows.ts JOB_FLOWS; the web app starts them).
RecommendationsFlow = _job_flow("recommendations_flow", "recommendations")
KeywordsRefreshFlow = _job_flow("keywords_refresh_flow", "keywords_refresh")
OutcomesFlow = _job_flow("outcomes_flow", "outcomes")
RetentionFlow = _job_flow("retention_flow", "retention")
DraftsDigestFlow = _job_flow("drafts_digest_flow", "drafts_digest")
AutoLinksFlow = _job_flow("auto_links_flow", "auto_links")
LinkCheckFlow = _job_flow("link_check_flow", "link_check")
DataForSeoKeywordsFlow = _job_flow("dataforseo_keywords_flow", "dataforseo_keywords")
SerpRanksFlow = _job_flow("serp_ranks_flow", "serp_ranks")
BacklinksFlow = _job_flow("backlinks_flow", "backlinks")
AiVisibilityFlow = _job_flow("ai_visibility_flow", "ai_visibility")
ContentMaintenanceFlow = _job_flow("content_maintenance_flow", "content_maintenance")

# flow name → (class, job type): app/flows/__init__.py registers each.
JOB_FLOW_CLASSES: dict[str, tuple[type[SeoFlow[JobState]], str]] = {
    cls.FLOW: (cls, cls.JOB)  # type: ignore[attr-defined]
    for cls in (
        GscSyncFlow, Ga4SyncFlow, TechAuditFlow, RecommendationsFlow, KeywordsRefreshFlow, OutcomesFlow, RetentionFlow, DraftsDigestFlow,
        AutoLinksFlow, LinkCheckFlow, DataForSeoKeywordsFlow, SerpRanksFlow, BacklinksFlow, AiVisibilityFlow, ContentMaintenanceFlow,
    )
}
