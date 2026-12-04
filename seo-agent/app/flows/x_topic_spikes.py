"""x_topic_spikes_flow (D-140): daily X API post counts per configured topic, with detailed run logs.

    plan (GET /x-topics/plan: settings, token source, topics and monthly request cap)
      → check (POST /x-topics/check: one topic at a time, logging each topic's counts, baseline, ratio and daily breakdown)
      → finish (POST /x-topics/finish: create editorial calendar ideas for spikes and record one seo_sync_jobs row)

The web app holds the sealed X_BEARER_TOKEN and makes every X API request (`GET /2/tweets/counts/recent`); this agent
never sees the bearer token. Only post counts are read, never post text.

What stops the run:
- x_auth (401/403 bearer token refused), x_quota (402 out of X credits), x_rate_limited (429), x_off (switched off or
  token removed), x_api / x_network: stops immediately so no more X credits are spent, records what was checked so far,
  and fails the run (with the exact X error in the log).
- x_bad_query (400 invalid query syntax): logged with X's reason and the flow carries on with the remaining topics.
"""

from __future__ import annotations

import logging
import time
from typing import Any, ClassVar

from crewai.flow import listen, persist, start
from pydantic import PrivateAttr

from ..logs import RUN_ONLY
from ..narrate import count, seconds
from ..runs import INSTANCE_ONLY
from ..state import XTopicSpikesState
from ..webapp import WebAppError
from .base import SeoFlow

log = logging.getLogger("seo_agent.flows.x_topic_spikes")

SKIP_OUTCOMES = frozenset({"disabled", "not_configured", "no_topics", "budget"})
# Codes where X reached our request and charged it against our monthly budget (even on refusal).
REQUEST_SENT_CODES = frozenset({"x_auth", "x_quota", "x_rate_limited", "x_bad_query", "x_api"})
SOURCE_LABELS = {
    "admin": "Admin settings (encrypted)",
    "env": "deployment environment (X_BEARER_TOKEN)",
}


@persist(INSTANCE_ONLY)
class XTopicSpikesFlow(SeoFlow[XTopicSpikesState]):
    FLOW: ClassVar[str] = "x_topic_spikes_flow"
    _topics: list[dict[str, str]] = PrivateAttr(default_factory=list)
    _spikes: list[dict[str, Any]] = PrivateAttr(default_factory=list)
    _refused: list[dict[str, str]] = PrivateAttr(default_factory=list)
    _checked: int = PrivateAttr(default=0)
    _requests_sent: int = PrivateAttr(default=0)
    _not_checked: int = PrivateAttr(default=0)
    _stopped_error: str | None = PrivateAttr(default=None)
    _stopped_code: str | None = PrivateAttr(default=None)
    _cap: int | None = PrivateAttr(default=None)
    _used_before: int = PrivateAttr(default=0)
    _started: float = PrivateAttr(default=0.0)

    @start()
    async def plan(self) -> None:
        async with self.step("plan") as rec:
            s = self.state
            self._started = time.monotonic()
            log.info("Reading X topic spikes settings, token status and monthly budget from the web app (GET /x-topics/plan)", extra={"event": "x_topics_read_plan"})
            p = await self.retry(lambda: self.deps.web.x_topics_plan())
            enabled = bool(p.get("enabled"))
            configured = bool(p.get("configured"))
            token_source = p.get("tokenSource")
            topics = [x for x in (p.get("topics") or []) if isinstance(x, dict) and x.get("query")]
            cap = p.get("monthlyRequestCap")
            used = int(p.get("usedThisMonth") or 0)
            remaining = p.get("remainingThisMonth")
            ratio = p.get("spikeRatio")
            min_posts = p.get("minPosts")
            self._cap = None if cap is None else int(cap)
            self._used_before = used

            if not enabled:
                s.outcome = "disabled"
                rec.detail["reason"] = "X topic spikes is switched off in Settings → Editorial calendar → Data sources"
                log.info("X topic spikes is switched off (Settings → Editorial calendar → Data sources): nothing to send", extra={"event": "x_topics_disabled"})
                return
            if not configured:
                s.outcome = "not_configured"
                rec.detail["reason"] = "X_BEARER_TOKEN is not set in Settings → Editorial calendar → X API or the deployment environment"
                log.warning(
                    "X bearer token is not configured (Settings → Editorial calendar → X API, or X_BEARER_TOKEN in the deployment): nothing to send",
                    extra={"event": "x_topics_not_configured"},
                )
                return
            if not topics:
                s.outcome = "no_topics"
                rec.detail["reason"] = "no topics configured in Settings → Editorial calendar → Data sources → X topic spikes"
                log.info("No X topics are configured (Settings → Editorial calendar → Data sources → X topic spikes): nothing to send", extra={"event": "x_topics_no_topics"})
                return

            room = len(topics) if remaining is None else min(len(topics), max(0, int(remaining)))
            self._not_checked = len(topics) - room
            if room == 0:
                s.outcome = "budget"
                rec.detail.update(reason="monthly request cap reached", used=used, cap=self._cap)
                log.warning(
                    f"Monthly X request cap reached ({used:,} of {self._cap:,} requests used this month): skipping all {count(len(topics), 'topic')}",
                    extra={"event": "x_topics_budget_exhausted", "used": used, "cap": self._cap, "topics": len(topics)},
                )
                return

            self._topics = [{"label": str(t.get("label") or t["query"]), "query": str(t["query"])} for t in topics[:room]]
            src_label = SOURCE_LABELS.get(str(token_source or ""), "configured")
            budget_label = f"{used:,} used this month (no cap)" if self._cap is None else f"{used:,} of {self._cap:,} requests used this month ({int(remaining or 0):,} remaining)"
            threshold_label = (
                "no spike ratio set (counts stored, no calendar ideas)"
                if ratio is None
                else f"spike at {ratio}× usual median" + (f", min {int(min_posts):,} posts/day" if min_posts is not None else "")
            )
            log.info(
                f"Plan: check {count(len(self._topics), 'topic')} on X API v2 (counts only, never post text). Auth source: {src_label}. Threshold: {threshold_label}. Budget: {budget_label}"
                + (f". {count(self._not_checked, 'topic')} deferred by the monthly cap" if self._not_checked else ""),
                extra={
                    "event": "x_topics_plan",
                    "auth_source": token_source,
                    "topics_planned": len(self._topics),
                    "topics_total": len(topics),
                    "not_checked": self._not_checked,
                    "used_before": used,
                    "cap": self._cap,
                    "spike_ratio": ratio,
                    "min_posts": min_posts,
                    RUN_ONLY: {"topics": self._topics},
                },
            )
            s.result = {
                "topics_total": len(topics),
                "topics_planned": len(self._topics),
                "not_checked": self._not_checked,
                "auth_source": token_source,
                "used_before": used,
                "cap": self._cap,
                "spike_ratio": ratio,
                "min_posts": min_posts,
            }
            rec.detail.update(topics_planned=len(self._topics), topics_total=len(topics), not_checked=self._not_checked, used_before=used, cap=self._cap)

    @listen(plan)
    async def check(self) -> None:
        async with self.step("check") as rec:
            s = self.state
            if s.outcome in SKIP_OUTCOMES:
                return
            total = len(self._topics)
            slowest: tuple[float, str] = (0.0, "")
            for i, t in enumerate(self._topics, 1):
                label = t["label"]
                query = t["query"]
                where = f"[{i}/{total}] {label}"
                log.info(
                    f"{where}: querying X recent daily counts",
                    extra={"event": "x_topics_query", "index": i, "total": total, "topic": label, RUN_ONLY: {"query": query}},
                )
                try:
                    r = await self.deps.web.x_topics_check(label, query)
                except WebAppError as e:
                    if e.code in REQUEST_SENT_CODES:
                        self._requests_sent += 1
                    said = e.message or f"HTTP {e.status or 'no answer'}"
                    fields = {"event": "x_topics_error", "topic": label, "code": e.code, "status": e.status, RUN_ONLY: {"query": query, "error": said}}
                    if e.code == "x_bad_query":
                        self._refused.append({"topic": label, "error": said})
                        log.warning(f"{where}: X rejected the query ({said}). Continuing with remaining topics", extra=fields)
                        continue
                    self._stopped_error = said
                    self._stopped_code = e.code.removeprefix("x_") if e.code.startswith("x_") else e.code
                    self._not_checked += total - i
                    log.error(f"{where}: {said}. Stopping run so no more X API requests are spent", extra=fields)
                    break

                self._requests_sent += 1
                self._checked += 1
                secs = float(r.get("ms") or 0) / 1000
                if secs > slowest[0]:
                    slowest = (secs, label)
                day = r.get("day")
                posts = r.get("posts")
                baseline = r.get("baseline")
                ratio = r.get("ratio")
                spike = bool(r.get("spike"))
                days = r.get("days") or []
                fields = {
                    "event": "x_topics_result",
                    "topic": label,
                    "day": day,
                    "posts": posts,
                    "baseline": baseline,
                    "ratio": ratio,
                    "spike": spike,
                    "seconds": round(secs, 2),
                    RUN_ONLY: {"query": query, "days": days},
                }
                if day is None or posts is None:
                    log.info(f"{where}: X returned no complete UTC day ({len(days)} partial bucket(s)), {seconds(secs)}", extra=fields)
                    continue
                base_txt = "no earlier baseline" if baseline is None else f"median {baseline:g}/day ({ratio}×)"
                flag = " — SPIKE" if spike else ""
                log.info(f"{where}: {day} UTC had {int(posts):,} posts vs {base_txt}{flag}, {seconds(secs)}", extra=fields)
                if spike:
                    self._spikes.append({"topic": label, "query": query, "day": str(day), "posts": int(posts), "baseline": baseline, "ratio": ratio})

            s.result.update(
                checked=self._checked,
                requests_sent=self._requests_sent,
                spikes=len(self._spikes),
                refused=len(self._refused),
                not_checked=self._not_checked,
            )
            if slowest[1]:
                s.result.update(slowest_topic=slowest[1], slowest_s=round(slowest[0], 2))
            rec.detail.update(checked=self._checked, requests_sent=self._requests_sent, spikes=len(self._spikes), refused=len(self._refused), not_checked=self._not_checked)

    @listen(check)
    async def finish(self) -> None:
        async with self.step("finish") as rec:
            s = self.state
            if s.outcome in SKIP_OUTCOMES:
                outcome = str(s.outcome)
                reason = {
                    "disabled": "X topic spikes are switched off (Settings → Editorial calendar → Data sources).",
                    "not_configured": "The X bearer token is not set (Settings → Editorial calendar → X API, or X_BEARER_TOKEN).",
                    "no_topics": "No X topics are set (Settings → Editorial calendar → Data sources → X topic spikes).",
                    "budget": f"The monthly cap of {self._cap} X requests is reached ({self._used_before} sent this month).",
                }[outcome]
                await self.deps.web.x_topics_finish(
                    {
                        "spikes": [],
                        "requestsSent": 0,
                        "checked": 0,
                        "refused": [],
                        "notChecked": self._not_checked,
                        "status": "skipped",
                        "error": reason,
                        "errorCode": outcome,
                        "flowRunId": s.id or None,
                        "slot": s.slot,
                        "trigger": "schedule" if s.slot else "manual",
                    }
                )
                rec.detail.update(outcome=outcome)
                return

            problems: list[str] = []
            if self._stopped_error:
                problems.append(self._stopped_error)
            if self._refused:
                problems.append(f"{len(self._refused)} topic(s) refused by X; see the run log above.")
            if self._not_checked:
                problems.append(f"{self._not_checked} topic(s) not checked (monthly request cap or early stop).")

            if self._stopped_error and self._checked == 0 and not self._refused:
                job_status = "failed"
                error_code = self._stopped_code or "api"
            elif problems:
                job_status = "partial"
                error_code = self._stopped_code or ("bad_query" if self._refused else "budget")
            else:
                job_status = "succeeded"
                error_code = None

            fin = await self.deps.web.x_topics_finish(
                {
                    "spikes": self._spikes,
                    "requestsSent": self._requests_sent,
                    "checked": self._checked,
                    "refused": self._refused,
                    "notChecked": self._not_checked,
                    "status": job_status,
                    "error": " ".join(problems) if problems else None,
                    "errorCode": error_code,
                    "flowRunId": s.id or None,
                    "slot": s.slot,
                    "trigger": "schedule" if s.slot else "manual",
                }
            )
            ideas = int(fin.get("ideas") or 0)
            used_now = int(fin.get("usedThisMonth") or (self._used_before + self._requests_sent))
            took = time.monotonic() - self._started if self._started else 0.0
            s.result.update(ideas=ideas, used_after=used_now, status=job_status, seconds=round(took, 2))
            spike_names = ", ".join(x["topic"] for x in self._spikes[:10])
            budget_txt = f"{used_now:,} this month" + (f" of {self._cap:,}" if self._cap is not None else "")
            summary = (
                f"X topic spikes {job_status}: {count(self._checked, 'topic')} checked, "
                f"{count(self._requests_sent, 'X API request')} sent ({budget_txt}), "
                f"{count(len(self._spikes), 'spike')}"
                + (f" ({spike_names})" if spike_names else "")
                + f", {count(ideas, 'editorial calendar idea')} added"
                + (f", {len(self._refused)} refused" if self._refused else "")
                + (f", {self._not_checked} not checked" if self._not_checked else "")
                + f"; {seconds(took)} in all"
            )
            log.info(summary, extra={"event": "x_topics_done", "status": job_status, "checked": self._checked, "requests": self._requests_sent, "spikes": len(self._spikes), "ideas": ideas, "refused": len(self._refused), "not_checked": self._not_checked, "used_after": used_now, "seconds": round(took, 2)})
            rec.detail.update(status=job_status, checked=self._checked, requests=self._requests_sent, spikes=len(self._spikes), ideas=ideas, refused=len(self._refused))
            if self._stopped_error:
                s.outcome = "stopped"
                raise RuntimeError(self._stopped_error)
            s.outcome = "spikes_found" if self._spikes else "checked"
