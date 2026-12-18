"""find_content_topics_flow (D-178, was editorial_discovery_flow D-150): find new topics for the editorial calendar.

Runs every hour (schedule `find-content-topics`). Each source has its own rate limit and failure state, kept by the
web app (seo_discovery_sources): the plan says which sources are due, and only those are asked. A source that fails is
recorded failed and backs off; the others carry on (source failure isolation).

    plan        (GET /editorial/discovery/plan: switch, which sources are due, X token and capabilities, budgets, open
                 topics)
      → x           trends per place, a search and post counts per query, through the web app (it holds the token);
                    only the endpoints the last capability probe found open
      → dataforseo  Labs keyword ideas for the owner's seed keywords (POST /editorial/discovery/dataforseo)
      → news        fetch the content sources (RSS and news) and read their new story clusters
      → seo         Search Console gaps and content ideas (GET /editorial/discovery/seo-signals)
      → merge       normalize; the same story found in several places becomes one topic (exact words, then meaning
                    with the embeddings model's own "same story" cutoff), merged into an open topic it repeats; whether
                    the site already covers it
      → store       POST /editorial/discovery/candidates (idempotent per source item; repeats of published or scheduled
                    content dropped; new topics: status new, validation_status new), then /finish with each source's
                    outcome and the run's funnel (D-304, funnel_of: where every raw candidate went)
      → validate    KAN-239: the topics waiting for validation are checked by the Editorial Strategist in this run (the
                    shared phases of app/flows/topic_validation.py: claim → context → review → store), up to
                    VALIDATE_ROUNDS claims of CLAIM_LIMIT topics. Valid topics wait for a date; invalid ones go to the
                    Calendar's Invalid topics list. Whatever it leaves (a budget stop, more topics than its rounds take)
                    starts validate_calendar_topic_flow, and valid topics waiting for a date start schedule_topic_flow,
                    through the workflow engine's event triggers (app/workflows/catalogue.py)

Discovery never ranks, schedules or drafts. `force` (Run now): every source that is on is asked,
whatever its interval or back-off, except one whose provider asked to wait (a rate limit, quota or spending cap: the
plan's `restricted`, Phase 04). Every run records its ledger (ledger_of): sources on, due, asked and skipped with
reasons, the content sources' counters, provider costs reported, failures, and raw candidates with no outcome.
"""

from __future__ import annotations

import logging
import math
import re
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from functools import partial
from typing import Any, ClassVar

from crewai.flow import listen, persist, start
from pydantic import Field, PrivateAttr

from .. import metrics
from ..calibration import calibration_for
from ..news import desk as nd
from ..runs import INSTANCE_ONLY
from ..state import RunState, _In
from ..webapp import WebAppError
from . import topic_validation as tv
from .base import SeoFlow
from .news import NewsHelpers

log = logging.getLogger("seo_agent.flows.find_content_topics")

FLOW_NAME = "find_content_topics_flow"
# KAN-239: how many validation claims (of topic_validation.CLAIM_LIMIT topics each) one discovery run makes itself.
VALIDATE_ROUNDS = 3
# The news desk's rule for "the site already covers this" (desk.py classify_and_novelty: update_candidate).
SITE_COVERED_SCORE = 0.86
# X errors after which no more X requests are made in this run (the request reached X and was refused or charged).
X_STOP_CODES = frozenset({"x_auth", "x_quota", "x_rate_limited", "x_budget", "x_off", "x_not_permitted", "discovery_off"})
# Run-log labels of the sources a note can be about (the web app's discovery history uses the same keys).
NOTE_LABELS = {"x": "X", "news": "News", "gaps": "Search Console gaps", "ideas": "Content ideas", "dataforseo": "DataForSEO"}
# D-340: how far before its read a run's news cursor is set (clock skew, ingest transactions still committing).
NEWS_READ_OVERLAP = timedelta(minutes=2)
SOURCE_LABELS = {"x": "X", "dataforseo": "DataForSEO", "news": "Content sources", "gsc": "Search Console gaps", "ideas": "Content ideas"}


class FindContentTopicsInput(_In):
    slot: str | None = Field(default=None, max_length=80, pattern=r"^[0-9A-Za-z:_.+-]+$")
    # Run now: ask every source that is on, whatever its interval or back-off.
    force: bool = False


class FindContentTopicsState(RunState):
    slot: str | None = None
    force: bool = False
    result: dict[str, Any] = Field(default_factory=dict)
    # The news ingest's run row and counters (NewsHelpers.open_run / close_run).
    news_run_id: str = ""
    counters: dict[str, int] = Field(default_factory=dict)


class SourceFailed(Exception):
    """A source failed: recorded on its state (back-off), never stops the other sources."""


def _norm(text: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^\w\s]", " ", text.replace("#", " ").lower())).strip()


def clean_title(title: str) -> str:
    """One line, no surrounding quotes or trailing punctuation, at most 300 characters (normalization)."""
    t = " ".join(str(title).split()).strip().strip("\"'“”‘’").rstrip(" .,;:-–—|")
    return t[:300]


def clean_keywords(keywords: list[str] | None) -> list[str]:
    out: list[str] = []
    for k in keywords or []:
        k2 = " ".join(str(k).lower().replace("#", " ").split())
        if k2 and k2 not in out and len(k2) <= 100:
            out.append(k2)
    return out[:30]


def _cos(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b, strict=False))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0


# A version number in a title: "1.35", "v1.35.0", "3.13", "v3" (core numbers only); a bare number without a dot or a
# "v" (a year, "10 tips") is not one. The web app's titleVersions (src/lib/seo-intel/editorial.ts) reads the same.
_VERSION = re.compile(r"(?:^|[^a-z0-9.])v?(\d+(?:\.\d+){1,3})(?![\d.]*\d)|(?:^|[^a-z0-9.])v(\d{1,3})(?![\w.])", re.IGNORECASE)


def title_versions(title: str) -> list[tuple[int, ...]]:
    """The version numbers a title names ("Kubernetes v1.35.0" → [(1, 35, 0)]). Pure."""
    out: list[tuple[int, ...]] = []
    for m in _VERSION.finditer(title):
        v = tuple(int(x) for x in (m.group(1) or m.group(2) or "").split(".") if x.isdigit())
        if v and v not in out:
            out.append(v)
    return out


def versions_differ(a: str, b: str) -> bool:
    """Whether two titles name different versions of something (Phase 04): both name a version and none of one's
    versions equals, or is a prefix of, one of the other's ("1.35" and "1.35.0" are one release; "1.35" and "1.34" are
    two). Such titles are different topics, however close in meaning: merging never joins them. Pure."""
    va, vb = title_versions(a), title_versions(b)
    if not va or not vb:
        return False

    def prefix(x: tuple[int, ...], y: tuple[int, ...]) -> bool:
        return y[: len(x)] == x

    return not any(prefix(x, y) or prefix(y, x) for x in va for y in vb)


def _merge_signals(into: dict[str, Any], add: dict[str, Any]) -> None:
    """Signals from several sources of one story: numbers keep the largest, lists are joined, the rest is kept."""
    for k, v in add.items():
        if k not in into:
            into[k] = v
        elif isinstance(v, (int, float)) and isinstance(into[k], (int, float)):
            into[k] = max(into[k], v)
        elif isinstance(v, list) and isinstance(into[k], list):
            into[k] = (into[k] + [x for x in v if x not in into[k]])[:20]


def funnel_of(counts: dict[str, int], stored: int, *, created: int, updated: int, repeated: int, dropped: dict[str, int], drops: list[dict[str, str]]) -> dict[str, Any]:
    """The run's discovery funnel (pure, D-304): every raw candidate ends in exactly one bucket, so
    raw = unusable + noDemand + exactDuplicates + semanticDuplicates + seenBefore + alreadyCovered + created.
    Seen before: merged into a topic found in an earlier run (updated), the same topic twice in this run's store
    (repeated) or every item of it seen and dropped before (known). Already covered: repeats an article published or
    scheduled, or an open calendar entry (published), or the site already covers it (covered)."""
    seen_before = updated + repeated + int(dropped.get("known") or 0)
    covered = int(dropped.get("published") or 0) + int(dropped.get("covered") or 0)
    return {
        "raw": int(counts.get("raw") or 0),
        "unusable": int(counts.get("unusable") or 0),
        "noDemand": int(counts.get("no_demand") or 0),
        "exactDuplicates": int(counts.get("exact_duplicates") or 0),
        "semanticDuplicates": int(counts.get("semantic_duplicates") or 0),
        "mergedIntoOpen": int(counts.get("merged_into_open") or 0),
        "stored": stored,
        "seenBefore": seen_before,
        "alreadyCovered": covered,
        "alreadyPublished": int(dropped.get("published") or 0),
        "siteCovers": int(dropped.get("covered") or 0),
        "created": created,
        "drops": drops[:20],
    }


# KAN-169 (D-378): every raw candidate of a run gets exactly one decision, persisted per run in seo_discovery_decisions
# (moks-cms src/lib/editorial/discovery-decisions.ts holds the same vocabulary). `target` is what the decision points at
# (the topic it merged into or repeats, the candidate it duplicates, the article that covers it); `rule` is the rule
# that decided it. over_cap and source_error are part of the vocabulary but no rule produces them today: discovery has
# no per-run cap, and a failing source keeps what it already answered.
DECISIONS = ("created", "merged_into", "duplicate_of", "seen_before", "already_covered", "no_demand", "unusable", "over_cap", "source_error")
# The funnel step each decision counts in (duplicate_of by its rule: exact or semantic).
DECISION_STEP = {"created": "created", "merged_into": "seenBefore", "seen_before": "seenBefore", "already_covered": "alreadyCovered", "no_demand": "noDemand", "unusable": "unusable"}
# The discovery source (seo_discovery_sources) a candidate's source kind belongs to.
SOURCE_OF_KIND = {"x_trend": "x", "x_search": "x", "dataforseo": "dataforseo", "news": "news", "gsc_gap": "gsc", "content_idea": "ideas"}
# Errors that mean the provider asked to wait or a budget stopped it (a zero-result run says "provider limit").
LIMIT_MARKERS = ("x_quota", "x_rate_limited", "x_budget", "rate limit", "rate-limit", "quota", "budget", "429")


def decision_of(key: str, *, title: str, source: str, decision: str, rule: str, target: str | None = None, detail: dict[str, Any] | None = None) -> dict[str, Any]:
    """One candidate's decision as the web app stores it (KAN-169). Pure; an unknown decision is a programming error."""
    if decision not in DECISIONS:
        raise ValueError(f"unknown discovery decision {decision!r}")
    out: dict[str, Any] = {"candidateKey": key[:600], "title": str(title)[:300], "source": source[:40], "decision": decision, "rule": rule[:120]}
    if target:
        out["target"] = str(target)[:600]
    if detail:
        out["detail"] = detail
    return out


def decision_counts(decisions: list[dict[str, Any]]) -> dict[str, int]:
    """How many candidates got each decision (every decision present, 0 when none). Pure."""
    out = dict.fromkeys(DECISIONS, 0)
    for d in decisions:
        out[str(d.get("decision"))] = out.get(str(d.get("decision")), 0) + 1
    return out


def accounting_of(raw_keys: list[str], decisions: list[dict[str, Any]] | None, funnel: dict[str, Any]) -> dict[str, Any]:
    """Whether the run accounts for every raw candidate exactly once (KAN-169, pure). Signed: `remainder` is raw minus
    the funnel's steps, so a step counted twice shows as negative rather than being hidden. With `decisions` (None
    when the web app did not return them, an older version mid-rollout), each raw candidate must have exactly one
    decision and no decision may name a candidate that was never raw."""
    steps = ("unusable", "noDemand", "exactDuplicates", "semanticDuplicates", "seenBefore", "alreadyCovered", "created")
    remainder = int(funnel.get("raw") or 0) - sum(int(funnel.get(k) or 0) for k in steps)
    out: dict[str, Any] = {"raw": len(raw_keys), "remainder": remainder}
    problems: list[str] = []
    if remainder:
        problems.append(f"the funnel's steps add up to {int(funnel.get('raw') or 0) - remainder} for {int(funnel.get('raw') or 0)} raw candidates")
    if decisions is not None:
        seen: dict[str, int] = {}
        for d in decisions:
            k = str(d.get("candidateKey") or "")
            seen[k] = seen.get(k, 0) + 1
        raw = set(raw_keys)
        missing = [k for k in raw_keys if k not in seen]
        twice = [k for k, n in seen.items() if n > 1]
        stray = [k for k in seen if k not in raw]
        out.update(decided=len(decisions), missing=missing[:20], twice=twice[:20], stray=stray[:20])
        if missing:
            problems.append(f"{len(missing)} raw {'candidate has' if len(missing) == 1 else 'candidates have'} no decision")
        if twice:
            problems.append(f"{len(twice)} {'candidate has' if len(twice) == 1 else 'candidates have'} more than one decision")
        if stray:
            problems.append(f"{len(stray)} {'decision names' if len(stray) == 1 else 'decisions name'} no raw candidate")
        if len(raw) != len(raw_keys):
            problems.append("two raw candidates share a key")
    out["ok"] = not problems
    out["problems"] = problems
    return out


def zero_result_of(
    *, enabled: list[str], due: list[str], sources: dict[str, dict[str, Any]], notes: dict[str, str], decisions: list[dict[str, Any]], disabled: bool
) -> dict[str, str]:
    """Why each source gave this run no new topic (KAN-169, pure), in words: switched off, not due, a provider limit,
    failed, asked and returned nothing, or found candidates that were all filtered (with the count per decision)."""
    by_source: dict[str, dict[str, int]] = {}
    for d in decisions:
        s = str(d.get("source") or "")
        by_source.setdefault(s, {})
        by_source[s][str(d.get("decision"))] = by_source[s].get(str(d.get("decision")), 0) + 1
    out: dict[str, str] = {}
    for k in SOURCE_LABELS:
        note = str(notes.get("gaps" if k == "gsc" else k) or (sources.get(k) or {}).get("note") or "").strip()
        st = sources.get(k) or {}
        counts = by_source.get(k) or {}
        if disabled:
            out[k] = "Off: topic discovery is switched off."
        elif st.get("status") == "failed":
            err = str(st.get("error") or "failed")
            kind = "Provider limit" if any(m in err.lower() for m in LIMIT_MARKERS) else "Failed"
            out[k] = f"{kind}: {err}"[:600]
        elif counts:
            parts = [f"{n} {d.replace('_', ' ')}" for d, n in sorted(counts.items(), key=lambda x: (-x[1], x[0]))]
            total = sum(counts.values())
            out[k] = f"Found {total} {'candidate' if total == 1 else 'candidates'}, all filtered: {', '.join(parts)}."[:600]
        elif k not in enabled and k not in sources:
            out[k] = f"Off: {note}"[:600] if note else "Off: switched off or not configured."
        elif st.get("status") == "skipped":
            out[k] = f"Off: {note}"[:600] if note else "Off: switched off or not configured."
        elif k not in sources:
            restricted = "provider asked to wait" in note.lower() or any(m in note.lower() for m in ("x_quota", "x_rate_limited", "x_budget"))
            out[k] = (f"Provider limit: {note}" if restricted else f"Not due: {note}" if note else ("Not due." if k not in due else "Not asked."))[:600]
        else:
            out[k] = f"Asked; returned nothing. {note}".strip()[:600]
    return out


# The news ingest's counters a discovery run records (Phase 04): what the content sources gave in this run.
NEWS_COUNTERS = {"fetched": "fetched", "new": "new", "sources_not_modified": "notModified", "sources_skipped_interval": "skippedInterval", "source_errors": "sourceErrors", "sources_robots_blocked": "robotsBlocked"}


def enabled_sources(plan: dict[str, Any]) -> list[str]:
    """The sources switched on and configured for discovery, from the web app's plan (Phase 04). Pure."""
    if not plan.get("enabled"):
        return []
    x = plan.get("x") or {}
    seo = plan.get("seo") or {}
    on = {
        "x": bool(x.get("configured")) and bool(x.get("woeids") or x.get("queries")),
        "dataforseo": bool((plan.get("dataforseo") or {}).get("enabled")),
        "news": bool((plan.get("news") or {}).get("enabled")),
        "gsc": bool(seo.get("contentGaps")),
        "ideas": bool(seo.get("contentIdeas")),
    }
    return [k for k in SOURCE_LABELS if on[k]]


def ledger_of(
    *,
    forced: bool,
    enabled: list[str],
    due: list[str],
    sources: dict[str, dict[str, Any]],
    notes: dict[str, str],
    funnel: dict[str, Any],
    costs: dict[str, float | None],
    news: dict[str, int] | None,
    errors: list[str],
    decisions: list[dict[str, Any]] | None = None,
    accounting: dict[str, Any] | None = None,
    zero_result: dict[str, str] | None = None,
) -> dict[str, Any]:
    """The run's ledger (Phase 04, pure): which sources were on, due, asked and skipped (with each one's reason), what
    the content sources gave, what the priced providers cost (only costs a provider reported; never estimated), why
    anything failed, and how many raw candidates the funnel cannot place (unaccounted: 0 when every candidate has an
    outcome; signed since KAN-169, so a negative number means candidates counted twice). Recorded on the flow run and
    its sync record; Calendar → Discovery explains each run from it. KAN-169: the count of each candidate decision, the
    accounting check, and for a run that made no new topic why each source gave none."""
    asked = [k for k, v in sources.items() if (v or {}).get("status") != "skipped"]
    skipped: dict[str, str] = {}
    for k in SOURCE_LABELS:
        if k in asked:
            continue
        note = notes.get("gaps" if k == "gsc" else k) or ((sources.get(k) or {}).get("note")) or ("Not due." if k not in due else "Not asked.")
        skipped[k] = str(note)[:600]
    placed = sum(int(funnel.get(k) or 0) for k in ("unusable", "noDemand", "exactDuplicates", "semanticDuplicates", "seenBefore", "alreadyCovered", "created"))
    known = {k: round(float(v), 6) for k, v in costs.items() if isinstance(v, (int, float)) and not isinstance(v, bool)}
    failures = {k: str(v.get("error") or "failed")[:300] for k, v in sources.items() if (v or {}).get("status") == "failed"}
    out: dict[str, Any] = {
        "forced": forced,
        "sourcesEnabled": enabled,
        "sourcesDue": [k for k in SOURCE_LABELS if k in due],
        "sourcesAsked": asked,
        "sourcesSkipped": skipped,
        "costUsd": round(sum(known.values()), 6) if known else None,
        "costs": known,
        "failures": failures,
        "errors": [str(e)[:300] for e in errors[:5]],
        "unaccounted": int(funnel.get("raw") or 0) - placed,
    }
    if decisions is not None:
        out["decisions"] = decision_counts(decisions)
    if accounting is not None:
        out["accounting"] = {"ok": bool(accounting.get("ok")), "problems": [str(p)[:300] for p in accounting.get("problems") or []][:5]}
    if zero_result is not None:
        out["zeroResult"] = zero_result
    if news is not None:
        out["news"] = {v: int(news.get(k) or 0) for k, v in NEWS_COUNTERS.items()}
    return out


@persist(INSTANCE_ONLY)
class FindContentTopicsFlow(NewsHelpers, SeoFlow[FindContentTopicsState]):
    FLOW: ClassVar[str] = FLOW_NAME
    _plan: dict[str, Any] = PrivateAttr(default_factory=dict)
    _topics: list[dict[str, Any]] = PrivateAttr(default_factory=list)
    _counts: dict[str, int] = PrivateAttr(default_factory=dict)
    _x_stopped: str | None = PrivateAttr(default=None)
    _notes: dict[str, str] = PrivateAttr(default_factory=dict)
    # What each asked source did, for /finish: {"x": {"status": "succeeded", "found": 3}, …}
    _sources: dict[str, dict[str, Any]] = PrivateAttr(default_factory=dict)
    # Where this run's candidates went (D-304, the discovery funnel): raw → unusable / no demand → exact and semantic
    # duplicates → stored (new, seen before, already covered). Sent to /finish; Editorial → Discovery shows it.
    _funnel: dict[str, int] = PrivateAttr(default_factory=dict)
    # Phase 04, the run's ledger: sources due in this run, provider costs reported, the news ingest's counters.
    _due_list: list[str] = PrivateAttr(default_factory=list)
    _costs: dict[str, float | None] = PrivateAttr(default_factory=dict)
    _news_counts: dict[str, int] | None = PrivateAttr(default=None)
    # D-340: when the news step read the stories; sent to /finish as the news source's readAt (the next run's cursor).
    _news_read_at: datetime | None = PrivateAttr(default=None)
    # KAN-169: every raw candidate's key, in the order found, with its source and title; and the decisions this flow
    # takes itself (no usable title, no demand, a duplicate of another candidate). The web app decides the rest
    # (POST /editorial/discovery/candidates returns them) and stores them all in seo_discovery_decisions.
    _raw_keys: list[str] = PrivateAttr(default_factory=list)
    _raw_meta: dict[str, dict[str, str]] = PrivateAttr(default_factory=dict)
    _decided: dict[str, dict[str, Any]] = PrivateAttr(default_factory=dict)

    def _sources_for_finish(self) -> dict[str, dict[str, Any]]:
        out = {k: dict(v) for k, v in self._sources.items()}
        news = out.get("news")
        if news is not None and news.get("status") in ("succeeded", "empty") and self._news_read_at is not None:
            at = self._news_read_at if self._news_read_at.tzinfo else self._news_read_at.replace(tzinfo=UTC)
            news["readAt"] = at.astimezone(UTC).isoformat().replace("+00:00", "Z")
        return out

    def _count(self, key: str, n: int = 1) -> None:
        self._funnel[key] = self._funnel.get(key, 0) + n

    def _raw_key(self, kind: str, ref: str, title: str) -> str:
        """Count one raw candidate and give it its key in this run (KAN-169): its source kind, its item and its words,
        the same each time the run is replayed; a second candidate with the same key gets #2, #3."""
        self._count("raw")
        base = f"{kind}:{str(ref or '').strip()[:300]}|{_norm(str(title))[:200]}"[:580]
        key, n = base, 1
        while key in self._raw_meta:
            n += 1
            key = f"{base}#{n}"
        self._raw_keys.append(key)
        self._raw_meta[key] = {"source": SOURCE_OF_KIND.get(kind, kind), "title": str(title)[:300]}
        return key

    def _decide(self, key: str, decision: str, rule: str, *, target: str | None = None, detail: dict[str, Any] | None = None) -> None:
        meta = self._raw_meta.get(key) or {"source": "", "title": ""}
        self._decided[key] = decision_of(key, title=meta["title"], source=meta["source"], decision=decision, rule=rule, target=target, detail=detail)

    def _tally(self, key: str, n: int = 1) -> None:
        self._counts[key] = self._counts.get(key, 0) + n

    def _note(self, source: str, text: str) -> None:
        """Why a source found nothing, in words: the run log now, the run's row on finish."""
        text = text.strip()[:600]
        if not text:
            return
        self._notes[source] = text
        log.info("%s: %s", NOTE_LABELS.get(source, source), text, extra={"event": "discovery_source_empty", "source": source})

    def _due(self, source: str) -> bool:
        """Whether this run may ask the source: due now (its interval and back-off), or a person's Run now. Run now
        still leaves a source its provider asked to wait (a rate limit, quota or spending cap, the plan's
        `restricted`): asking again would only be refused, or charged (Phase 04)."""
        d = (self._plan.get("sources") or {}).get(source) or {}
        if self.state.force:
            restricted = d.get("restricted")
            if not restricted:
                return True
            self._note("gaps" if source == "gsc" else source, str(restricted))
            metrics.EDITORIAL_SOURCE_RUNS.labels(source=source, status="not_due").inc()
            return False
        if d.get("due", True):
            return True
        metrics.EDITORIAL_SOURCE_RUNS.labels(source=source, status="not_due").inc()
        log.debug("%s not asked: %s", SOURCE_LABELS[source], d.get("reason") or "not due", extra={"event": "discovery_source_not_due", "source": source})
        return False

    def _skip(self, source: str, why: str) -> None:
        """The source is off or not configured: recorded as skipped (no back-off), with why."""
        note_key = "gaps" if source == "gsc" else source
        if note_key not in self._notes:
            self._note(note_key, why)
        self._sources[source] = {"status": "skipped", "found": 0, "note": why[:600]}
        metrics.EDITORIAL_SOURCE_RUNS.labels(source=source, status="skipped").inc()

    @asynccontextmanager
    async def _asking(self, source: str) -> AsyncIterator[dict[str, int]]:
        """One source's request: its outcome (succeeded, empty, failed) recorded for /finish. A failure is logged and
        kept on the run's errors; it never reaches the other sources."""
        found = {"n": 0}
        try:
            yield found
        except Exception as e:  # one source's failure must not stop the others
            msg = f"{type(e).__name__}: {e}"[:500] if not isinstance(e, (SourceFailed, WebAppError)) else str(getattr(e, "message", e))[:500]
            self._sources[source] = {"status": "failed", "found": found["n"], "error": msg}
            if not any(msg[:80] in e for e in self.state.errors):
                self.state.errors.append(f"{source}: {msg}"[:300])
            metrics.EDITORIAL_SOURCE_RUNS.labels(source=source, status="failed").inc()
            log.warning("%s failed: %s (the other sources carry on; it is asked again after a back-off)", SOURCE_LABELS[source], msg, extra={"event": "discovery_source_failed", "source": source})
            return
        status = "succeeded" if found["n"] else "empty"
        self._sources[source] = {"status": status, "found": found["n"], **({"note": self._notes[k]} if (k := {"gsc": "gaps"}.get(source, source)) in self._notes else {})}
        metrics.EDITORIAL_SOURCE_RUNS.labels(source=source, status=status).inc()

    def _add(self, title: str, *, summary: str = "", keywords: list[str] | None = None, category: str | None = None, time_sensitive: bool = False, source: dict[str, Any], signals: dict[str, Any], site_match: dict[str, Any] | None = None) -> bool:
        raw_title = title
        title = clean_title(title)
        key = self._raw_key(str(source.get("kind") or ""), str(source.get("ref") or source.get("url") or ""), title or str(raw_title))
        if len(title) < 3:
            self._count("unusable")
            self._decide(key, "unusable", "title_under_3_characters", detail={"title": str(raw_title)[:120]})
            return False
        self._topics.append(
            {
                "candidateKey": key,
                "title": title,
                "summary": " ".join(summary.split())[:2000],
                "keywords": clean_keywords(keywords),
                "category": category,
                "timeSensitive": time_sensitive,
                "sources": [{k: v for k, v in source.items() if v not in (None, "")}],
                "signals": dict(signals),
                "siteMatch": site_match,
            }
        )
        return True

    @start()
    async def plan(self) -> None:
        async with self.step("plan") as rec:
            self._plan = await self.retry(lambda: self.deps.web.editorial_discovery_plan())
            p = self._plan
            plan_sources = p.get("sources") or {}
            due = [k for k, v in plan_sources.items() if (v or {}).get("due", True)] if not self.state.force else [k for k in SOURCE_LABELS if not (plan_sources.get(k) or {}).get("restricted")]
            self._due_list = list(due) if p.get("enabled") else []
            rec.detail.update({"enabled": bool(p.get("enabled")), "due": due, "forced": self.state.force, "open_topics": len(p.get("open") or [])})
            if not p.get("enabled"):
                for source in SOURCE_LABELS:
                    self._note("gaps" if source == "gsc" else source, "Topic discovery is switched off.")
                self.state.outcome = "disabled"
                log.info("Topic discovery is switched off (Editorial → Settings → Topic discovery); nothing ran", extra={"event": "discovery_disabled"})
            elif not self.state.force:
                for source, status in (p.get("sources") or {}).items():
                    if source in SOURCE_LABELS and status and not status.get("due", True):
                        next_due = status.get("nextDueAt")
                        reason = status.get("reason") or (f"Not due until {next_due}." if next_due else "Not due.")
                        self._note("gaps" if source == "gsc" else source, reason)
            if p.get("enabled") and not due:
                self.state.outcome = "nothing_due"
                log.info("No source is due in this run (each has its own interval in Topic discovery)", extra={"event": "discovery_nothing_due"})

    def _stopped(self) -> bool:
        return self.state.outcome in ("disabled", "nothing_due")

    @listen(plan)
    async def x(self) -> None:
        if self._stopped() or not self._due("x"):
            return
        async with self.step("x") as rec:
            x = self._plan.get("x") or {}
            if not x.get("configured"):
                rec.detail["skipped"] = "no X bearer token"
                self._note("x", "No X bearer token (X_BEARER_TOKEN) is set, so X was not asked.")
                self._skip("x", self._notes["x"])
                return
            if not x.get("woeids") and not x.get("queries"):
                rec.detail["skipped"] = "no searches or places"
                why = "No searches and no places are set in Topic discovery"
                spikes = int(x.get("spikeTopics") or 0)
                if spikes and x.get("useSpikeTopics") is False:
                    why += f', and "Also search the X topic spikes topics" is off ({spikes} topics there)'
                self._note("x", why + ": there was nothing to ask X.")
                self._skip("x", self._notes["x"])
                return
            async with self._asking("x") as found:
                run_id = self.state.id
                if x.get("trends"):
                    for woeid in x.get("woeids") or []:
                        if not await self._x_call({"kind": "trends", "runId": run_id, "woeid": int(woeid)}, f"trends {woeid}"):
                            break
                elif x.get("woeids"):
                    rec.detail["trends"] = "trends are not open to this account (last capability check)"
                for q in x.get("queries") or []:
                    if self._x_stopped:
                        break
                    label, query = str(q.get("label") or q.get("query")), str(q.get("query"))
                    counts = await self._x_call({"kind": "counts", "runId": run_id, "label": label, "query": query}, f"counts {label}") if x.get("counts") else None
                    search = await self._x_call({"kind": "search", "runId": run_id, "label": label, "query": query}, f"search {label}") if x.get("search") and not self._x_stopped else None
                    if not search and not counts:
                        continue
                    signals: dict[str, Any] = {}
                    if counts:
                        signals.update({"x_posts_day": counts.get("posts"), "x_baseline": counts.get("baseline"), "x_velocity": counts.get("velocity")})
                    if search:
                        signals.update({"x_sampled": search.get("sampled"), "x_kept": search.get("posts"), "x_likes": search.get("likes"), "x_reposts": search.get("reposts"), "x_replies": search.get("replies"), "x_quotes": search.get("quotes"), "x_impressions": search.get("impressions"), "x_dropped": search.get("dropped")})
                    tags = [str(h.get("tag")) for h in (search or {}).get("hashtags") or []][:10]
                    top = ((search or {}).get("top") or [{}])[0] if search and search.get("top") else {}
                    # A search topic is a standing interest, not news: how fast it grows (velocity) is a signal for ranking.
                    if self._add(
                        label,
                        keywords=tags,
                        time_sensitive=False,
                        source={"kind": "x_search", "ref": query, "title": label, "url": top.get("url"), "at": top.get("createdAt") or top.get("created_at")},
                        signals={k: v for k, v in signals.items() if v is not None},
                    ):
                        self._tally("x_topics")
                found["n"] = self._counts.get("x_topics", 0) + self._counts.get("x_trends", 0)
                rec.detail.update({"topics": self._counts.get("x_topics", 0), "trends": self._counts.get("x_trends", 0), "stopped": self._x_stopped})
                if self._x_stopped:  # refused or charged: X backs off; what it already answered is kept
                    raise SourceFailed(self._x_stopped)
                if not self._x_stopped and not found["n"]:
                    closed = []
                    if x.get("woeids") and not x.get("trends"):
                        closed.append("trends")
                    if x.get("queries") and not x.get("search") and not x.get("counts"):
                        closed.append("recent search and post counts")
                    if closed:
                        self._note("x", f"X does not open {' or '.join(closed)} to this account (last Check X access), so nothing was asked.")
                    else:
                        self._note("x", f"X answered {self._counts.get('x_requests', 0)} requests, but no topic came back from them.")

    async def _x_call(self, body: dict[str, Any], what: str) -> dict[str, Any] | None:
        if self._x_stopped:
            return None
        try:
            r = await self.deps.web.editorial_discovery_x(body)
        except WebAppError as e:
            self._tally("x_errors")
            if e.code in X_STOP_CODES:
                self._x_stopped = f"{e.code}: {e.message}"[:300]
                log.warning("X stopped for this run (%s): %s", what, e.message, extra={"event": "discovery_x_stopped"})
                self.state.errors.append(f"X {what}: {e.message}"[:300])
            else:
                log.warning("X %s failed: %s", what, e.message, extra={"event": "discovery_x_failed"})
            return None
        self._tally("x_requests")
        if body["kind"] == "trends":
            now = datetime.now(UTC).isoformat()
            for t in r.get("trends") or []:
                if self._add(
                    str(t.get("name") or ""),
                    time_sensitive=True,
                    source={"kind": "x_trend", "ref": f"woeid:{body['woeid']}", "title": str(t.get("name") or ""), "at": now},
                    signals={k: v for k, v in {"x_trend_rank": t.get("rank"), "x_trend_posts": t.get("postCount"), "x_trend_woeid": body["woeid"]}.items() if v is not None},
                ):
                    self._tally("x_trends")
        return dict(r)

    @listen(x)
    async def dataforseo(self) -> None:
        if self._stopped() or not self._due("dataforseo"):
            return
        async with self.step("dataforseo") as rec:
            d = self._plan.get("dataforseo") or {}
            if not d.get("enabled"):
                why = str(d.get("why") or "DataForSEO keyword ideas are off.")
                rec.detail["skipped"] = why
                self._note("dataforseo", why)
                self._skip("dataforseo", why)
                return
            async with self._asking("dataforseo") as found:
                r = await self.deps.web.editorial_discovery_dataforseo({"runId": self.state.id})
                now = datetime.now(UTC).isoformat()
                for i in r.get("ideas") or []:
                    kw, volume = str(i.get("keyword") or ""), i.get("searchVolume")
                    # A keyword nobody searches for is not a topic (DataForSEO's own measurement, never estimated).
                    if not kw or not isinstance(volume, (int, float)) or volume <= 0:
                        if kw:  # a candidate all the same: counted as raw, dropped for no demand (the funnel)
                            key = self._raw_key("dataforseo", kw, kw)
                            self._count("no_demand")
                            self._decide(key, "no_demand", "search_volume", detail={"metric": "dfs_search_volume", "value": volume if isinstance(volume, (int, float)) else None})
                        continue
                    if self._add(
                        kw,
                        keywords=[kw],
                        source={"kind": "dataforseo", "ref": kw, "title": kw, "at": now},
                        signals={k: v for k, v in {"dfs_search_volume": volume, "dfs_keyword_difficulty": i.get("keywordDifficulty"), "dfs_cpc": i.get("cpc"), "dfs_competition": i.get("competition"), "dfs_intent": i.get("mainIntent")}.items() if v is not None},
                    ):
                        found["n"] += 1
                rec.detail.update({"ideas": len(r.get("ideas") or []), "topics": found["n"], "cost_usd": r.get("costUsd")})
                self._costs["dataforseo"] = r.get("costUsd")
                if not found["n"]:
                    self._note("dataforseo", f"DataForSEO returned {len(r.get('ideas') or [])} keyword ideas for {r.get('seeds', 0)} seeds, none with search volume.")

    @listen(dataforseo)
    async def news(self) -> None:
        if self._stopped() or not self._due("news"):
            return
        async with self.step("news") as rec:
            n = self._plan.get("news") or {}
            if not n.get("enabled"):
                rec.detail["skipped"] = "news sources are off for discovery"
                self._skip("news", "Content sources are off for discovery.")
                return
            if n.get("sources") == 0:
                self._note("news", "No content source is switched on (Editorial → Settings → Library → Content sources).")
            async with self._asking("news") as found:
                ingested: int | None = None
                touched_ids: list[str] = []
                d = await self.desk()
                enabled_sources = await d.store.sources(enabled_only=True)
                # D-340: Run now (`force`) asks every content source that is on, whatever its interval, as it does the others.
                due_news = nd.due_sources(enabled_sources, d.clock(), force=self.state.force)
                has_backlog = await nd.has_pending_ingest_work(d, window_days=14)
                # When enabled sources exist (or the plan reports 0 enabled sources) and none are due with no dedupe
                # backlog waiting, skip opening a news_runs row and running empty dedupe/classify work.
                skip_ingest = (bool(enabled_sources) or n.get("sources") == 0) and not due_news and not has_backlog
                if skip_ingest:
                    rec.detail["ingest"] = {"skipped": "no sources due", "sources": len(enabled_sources)}
                    ingested = 0
                else:
                    news_rec, _ = await self.open_run(d, kind="ingest", job=None, trigger="flow", actor=FLOW_NAME)
                    try:
                        async with self._ingest_turn(d):
                            ing_d = nd.with_news_llm(d, [news_rec.run_id], job=None, enabled=d.news.enabled)
                            try:
                                r = await nd.ingest(ing_d, news_rec, force=self.state.force, llm_ok=d.news.enabled)
                            finally:
                                self._news_counts = dict(news_rec.counters)
                                self._costs["news"] = getattr(ing_d.llm, "cost_usd", None)
                        await self.close_run(d, news_rec, "succeeded")
                        touched_ids = [str(cid) for cid in (r.get("clusters") or [])]
                        rec.detail["ingest"] = {"new": r.get("new"), "clusters": len(touched_ids)}
                        ingested = int(r.get("new") or 0)
                    except Exception as e:
                        await self.close_run(d, news_rec, "failed", f"{type(e).__name__}: {str(e)[:300]}")
                        raise
                since = datetime.fromisoformat(n["since"]) if n.get("since") else d.clock() - timedelta(days=1)
                by_id: dict[str, dict[str, Any]] = {}
                # D-340: the next run reads from when this one read (less an overlap for clock skew and transactions still
                # committing), not from when it finished, so a story a concurrent ingest adds meanwhile is not skipped.
                # A story read twice is harmless: candidates are idempotent per source item.
                self._news_read_at = d.clock() - NEWS_READ_OVERLAP
                for c in await d.store.recent_clusters(since, include_updated=True):
                    if c.get("status") in ("new", "update_candidate"):
                        by_id[str(c["id"])] = c
                for cid in touched_ids:
                    if cid not in by_id:
                        tc = await d.store.get_cluster(cid)
                        if tc and tc.get("status") in ("new", "update_candidate"):
                            by_id[str(tc["id"])] = tc
                clusters = list(by_id.values())
                items = await d.store.items_by_cluster([str(c["id"]) for c in clusters]) if clusters else {}
                for c in clusters:
                    cid = str(c["id"])
                    cluster_items = items.get(cid, [])[:8]
                    topics = c.get("topics") or []
                    site = c.get("site_match") or None
                    first = cluster_items[0] if cluster_items else {}
                    if self._add(
                        str(c.get("title") or ""),
                        summary=" ".join(str(i.get("summary") or "") for i in cluster_items[:2]).strip(),
                        keywords=[str(t.get("slug")) for t in topics if isinstance(t, dict) and t.get("slug")],
                        time_sensitive=True,
                        source={"kind": "news", "ref": cid, "title": str(c.get("title") or ""), "url": str(first.get("url") or "") or None, "publisher": str(first.get("source_name") or "") or None, "at": str(first.get("published_at") or c.get("first_seen") or "") or None},
                        signals={
                            k: v
                            for k, v in {
                                "news_source_count": c.get("source_count"),
                                "news_item_count": c.get("item_count"),
                                "news_burst": c.get("burst"),
                                "news_severity": c.get("severity"),
                                "news_first_seen": str(c.get("first_seen")) if c.get("first_seen") else None,
                                "news_topic_slugs": [t.get("slug") for t in topics if isinstance(t, dict)],
                                "news_urls": [str(i.get("url")) for i in cluster_items if i.get("url")][:8],
                            }.items()
                            if v not in (None, [])
                        },
                        site_match={"path": site.get("path"), "title": site.get("title"), "score": float(site.get("score") or 0)} if isinstance(site, dict) and site.get("path") else None,
                    ):
                        found["n"] += 1
                rec.detail["topics"] = found["n"]
                if not clusters and "news" not in self._notes:
                    if skip_ingest:
                        fetched = " (no content sources were due for fetching)"
                    else:
                        fetched = f" ({ingested} new {'item' if ingested == 1 else 'items'} fetched in this run)" if ingested is not None else ""
                    self._note("news", f"No new or updated story in the content sources since {(since.astimezone(UTC) if since.tzinfo else since):%Y-%m-%d %H:%M} UTC{fetched}.")

    @listen(news)
    async def seo(self) -> None:
        if self._stopped():
            return
        s = self._plan.get("seo") or {}
        want_gsc, want_ideas = self._due("gsc"), self._due("ideas")
        if not want_gsc and not want_ideas:
            return
        async with self.step("seo") as rec:
            if want_gsc and not s.get("contentGaps"):
                self._skip("gsc", "Search Console gaps are off for discovery.")
                want_gsc = False
            if want_ideas and not s.get("contentIdeas"):
                self._skip("ideas", "Content ideas are off for discovery.")
                want_ideas = False
            if not want_gsc and not want_ideas:
                rec.detail["skipped"] = "Search Console gaps and content ideas are off for discovery"
                return
            try:
                sig = await self.retry(lambda: self.deps.web.editorial_discovery_seo_signals())
            except WebAppError as e:
                for src in [k for k, w in (("gsc", want_gsc), ("ideas", want_ideas)) if w]:
                    async with self._asking(src):
                        raise SourceFailed(e.message) from e
                return
            notes = sig.get("notes") or {}
            errors = [str(x) for x in sig.get("errors") or []]
            if want_gsc:
                async with self._asking("gsc") as found:
                    if errors:
                        raise SourceFailed("; ".join(errors)[:400])
                    if isinstance(notes.get("gaps"), str):
                        self._note("gaps", notes["gaps"])
                    for g in sig.get("gaps") or []:
                        if self._add(
                            str(g.get("topic") or ""),
                            keywords=[str(q) for q in g.get("queries") or []][:10],
                            source={"kind": "gsc_gap", "ref": str(g.get("topic") or ""), "title": str(g.get("topic") or "")},
                            signals={k: v for k, v in {"gsc_impressions": g.get("impressions"), "gsc_clicks": g.get("clicks"), "gsc_best_position": g.get("bestPosition"), "gsc_queries": g.get("queries")}.items() if v is not None},
                        ):
                            found["n"] += 1
                    self._tally("gsc_topics", found["n"])
            if want_ideas:
                async with self._asking("ideas") as found:
                    if isinstance(notes.get("ideas"), str):
                        self._note("ideas", notes["ideas"])
                    for i in sig.get("ideas") or []:
                        if self._add(
                            str(i.get("title") or ""),
                            summary=str(i.get("angle") or ""),
                            keywords=[str(i["targetQuery"])] if i.get("targetQuery") else [],
                            source={"kind": "content_idea", "ref": str(i.get("id")), "title": str(i.get("title") or "")},
                            signals={k: v for k, v in {"idea_score": i.get("score"), "idea_source": i.get("source"), "idea_target_query": i.get("targetQuery")}.items() if v is not None},
                        ):
                            found["n"] += 1
                    self._tally("idea_topics", found["n"])
            rec.detail.update({"gaps": self._counts.get("gsc_topics", 0), "ideas": self._counts.get("idea_topics", 0)})

    @listen(seo)
    async def merge(self) -> None:
        if self._stopped():
            return
        async with self.step("merge") as rec:
            topics = self._topics
            rec.detail["found"] = len(topics)
            if not topics:
                return
            # 1. Exact: the same words.
            by_key: dict[str, dict[str, Any]] = {}
            for t in topics:
                k = _norm(t["title"])
                if k in by_key:
                    self._fold(by_key[k], t, "exact_title")
                else:
                    by_key[k] = t
            merged = list(by_key.values())
            self._count("exact_duplicates", len(topics) - len(merged))
            # 2. By meaning, with the embeddings model's own "same story" cutoff; then against open topics found before.
            embed = self.deps.extra.get("news_embed")
            open_rows = list(self._plan.get("open") or [])
            if embed is not None:
                try:
                    model = str(self.deps.extra.get("news_embedding_model") or getattr(embed, "model", "") or getattr(embed, "name", "") or "")
                    cutoff = calibration_for(model).cluster_join_cosine
                    vecs = await embed([t["title"] for t in merged])
                    kept: list[tuple[dict[str, Any], list[float]]] = []
                    for t, v in zip(merged, vecs, strict=True):
                        match = next((k for k in kept if _cos(k[1], v) >= cutoff and not versions_differ(k[0]["title"], t["title"])), None)
                        if match:
                            self._fold(match[0], t, "same_story_by_meaning", {"cutoff": cutoff, "similarity": round(_cos(match[1], v), 4)})
                        else:
                            kept.append((t, v))
                    self._count("semantic_duplicates", len(merged) - len(kept))
                    merged = [k[0] for k in kept]
                    if open_rows:
                        ovecs = await embed([str(o.get("title") or "") for o in open_rows])
                        for t, v in kept:
                            best = max(((o, _cos(ov, v)) for o, ov in zip(open_rows, ovecs, strict=True) if not versions_differ(str(o.get("title") or ""), t["title"])), key=lambda x: x[1], default=(None, 0.0))
                            if best[0] is not None and best[1] >= cutoff:
                                t["mergeInto"] = str(best[0]["id"])
                    rec.detail["cutoff"] = cutoff
                except Exception as e:  # the embeddings model being down never stops discovery: exact merge only
                    rec.detail["embeddings"] = f"unavailable ({type(e).__name__})"
                    log.warning("Merging by meaning skipped (embeddings unavailable: %s); exact matches merged only", e, extra={"event": "discovery_embed_failed"})
            # 3. Is the site already covering it? (news clusters bring their own site match)
            retriever = self.deps.retriever
            if retriever is not None and getattr(retriever, "available", True):
                for t in merged:
                    if t.get("siteMatch"):
                        continue
                    try:
                        hits = await retriever.search(t["title"], k=1, rerank=False)
                    except Exception:  # the index being down never stops discovery
                        break
                    if hits:
                        h = hits[0]
                        t["siteMatch"] = {"path": h.path, "title": h.title, "score": round(float(h.score), 4)}
            for t in merged:
                sm = t.get("siteMatch") or {}
                t["signals"]["site_similarity"] = sm.get("score")
                t["signals"]["site_covered"] = bool(sm.get("score") is not None and float(sm["score"]) >= SITE_COVERED_SCORE)
                t["signals"]["source_kinds"] = sorted({s["kind"] for s in t["sources"]})
            self._topics = merged
            self._count("merged_into_open", sum(1 for t in merged if t.get("mergeInto")))
            rec.detail.update({"topics": len(merged), "merged_into_open": sum(1 for t in merged if t.get("mergeInto"))})

    def _fold(self, into: dict[str, Any], t: dict[str, Any], rule: str, detail: dict[str, Any] | None = None) -> None:
        # KAN-169: the folded candidate is a duplicate of the one kept; candidates folded into it earlier now point at
        # the one kept too, so every duplicate names a candidate that reaches the web app.
        if t.get("candidateKey") and into.get("candidateKey"):
            for d in self._decided.values():
                if d.get("decision") == "duplicate_of" and d.get("target") == t["candidateKey"]:
                    d["target"] = into["candidateKey"]
            self._decide(t["candidateKey"], "duplicate_of", rule, target=into["candidateKey"], detail=detail)
        into["sources"] = (into["sources"] + [s for s in t["sources"] if s not in into["sources"]])[:40]
        into["keywords"] = list(dict.fromkeys(into["keywords"] + t["keywords"]))[:30]
        into["timeSensitive"] = into["timeSensitive"] or t["timeSensitive"]
        if not into.get("summary") and t.get("summary"):
            into["summary"] = t["summary"]
        if not into.get("siteMatch") and t.get("siteMatch"):
            into["siteMatch"] = t["siteMatch"]
        _merge_signals(into["signals"], t["signals"])

    @listen(merge)
    async def store(self) -> None:
        s = self.state
        async with self.step("store") as rec:
            created = updated = repeated = 0
            dropped: dict[str, int] = {}
            drops: list[dict[str, str]] = []
            # KAN-169: the web app's decision for each stored topic (None when it returned none: an older version).
            stored_decisions: list[dict[str, Any]] | None = []
            if not self._stopped() and self._topics:
                for i in range(0, len(self._topics), 100):
                    r = await self.retry(partial(self.deps.web.editorial_discovery_candidates, {"runId": s.id, "candidates": [{k: v for k, v in t.items() if v is not None} for t in self._topics[i : i + 100]]}))
                    if stored_decisions is not None and isinstance(r.get("decisions"), list):
                        stored_decisions.extend(d for d in r["decisions"] if isinstance(d, dict))
                    else:
                        stored_decisions = None
                    created += int(r.get("created") or 0)
                    updated += int(r.get("updated") or 0)
                    repeated += int(r.get("repeated") or 0)
                    for k, v in (r.get("dropped") or {}).items():
                        dropped[k] = dropped.get(k, 0) + int(v or 0)
                    for d in r.get("drops") or []:
                        if len(drops) < 20:
                            drops.append({"title": str(d.get("title") or "")[:300], "reason": str(d.get("reason") or "")[:300]})
                        log.info("Not stored: “%s”: %s", str(d.get("title") or "")[:160], str(d.get("reason") or ""), extra={"event": "discovery_dropped"})
            if s.outcome == "disabled":
                status = "skipped"
            elif s.outcome == "nothing_due":
                status = "skipped"
            else:
                failed = [k for k, v in self._sources.items() if v.get("status") == "failed"]
                asked = [k for k, v in self._sources.items() if v.get("status") != "skipped"]
                status = "failed" if asked and len(failed) == len(asked) else ("partial" if failed or s.errors else "succeeded")
                s.outcome = "topics_found" if created else ("nothing_new" if self._topics else "nothing_found")
                for t in self._topics:
                    for kind in {str(src.get("kind") or "") for src in t.get("sources") or [] if isinstance(src, dict)}:
                        metrics.EDITORIAL_TOPICS_FOUND.labels(source=metrics.topic_source_label(kind)).inc()
            funnel = funnel_of(self._funnel, len(self._topics), created=created, updated=updated, repeated=repeated, dropped=dropped, drops=drops)
            # KAN-169: every raw candidate has exactly one decision, and the funnel adds up in both directions; a run
            # that does not is an accounting error (failed, not succeeded), whatever it found.
            own = list(self._decided.values())
            decisions = own + stored_decisions if stored_decisions is not None else None
            accounting = accounting_of(self._raw_keys, decisions, funnel)
            for d in decisions or own:
                metrics.DISCOVERY_DECISIONS.labels(decision=str(d.get("decision"))).inc()
            if not accounting["ok"] and s.outcome not in ("disabled", "nothing_due"):
                s.outcome = "accounting_error"
                status = "failed"
                s.errors.insert(0, f"Accounting error: {'; '.join(accounting['problems'])}"[:300])
                metrics.DISCOVERY_ACCOUNTING_ERRORS.inc()
                log.error("Discovery accounting error: %s", "; ".join(accounting["problems"]), extra={"event": "discovery_accounting_error", "remainder": accounting["remainder"], "missing": accounting.get("missing"), "twice": accounting.get("twice"), "stray": accounting.get("stray")})
            zero = None if created else zero_result_of(enabled=enabled_sources(self._plan), due=self._due_list, sources=self._sources, notes=self._notes, decisions=decisions or own, disabled=s.outcome == "disabled")
            ledger = ledger_of(forced=s.force, enabled=enabled_sources(self._plan), due=self._due_list, sources=self._sources, notes=self._notes, funnel=funnel, costs=self._costs, news=self._news_counts, errors=s.errors, decisions=decisions, accounting=accounting, zero_result=zero)
            if ledger["unaccounted"]:
                log.warning("%d raw candidates %s in this run's funnel", abs(ledger["unaccounted"]), "have no recorded outcome" if ledger["unaccounted"] > 0 else "are counted twice", extra={"event": "discovery_unaccounted", "count": ledger["unaccounted"]})
            fin = await self.retry(
                lambda: self.deps.web.editorial_discovery_finish(
                    {"runId": s.id, **({"seedRefreshId": self._plan["seedRefreshId"]} if self._plan.get("seedRefreshId") else {}), "status": status, "topics": len(self._topics), "created": created, "updated": updated, "error": (s.errors[0] if s.errors else None), "counts": self._counts, "notes": dict(self._notes), "sources": self._sources_for_finish(), "funnel": funnel, "ledger": ledger, "decisions": own}
                )
            )
            s.result = {
                "topics": len(self._topics),
                "created": created,
                "updated": updated,
                **({"repeated": repeated} if repeated else {}),
                **({"dropped": dropped} if any(dropped.values()) else {}),
                "sources": {k: v.get("status") for k, v in self._sources.items()},
                **self._counts,
                **({"x_stopped": self._x_stopped} if self._x_stopped else {}),
                **({"notes": dict(self._notes)} if self._notes else {}),
                "ledger": ledger,
            }
            pending = int((fin or {}).get("pendingValidation") or 0)
            # Validation starts on new topics and recovers unprocessed ones: the workflow engine's event trigger
            # (app/workflows/catalogue.py) starts validate_calendar_topic_flow when this run leaves topics waiting.
            if pending and s.outcome != "disabled":
                s.result["pending_validation"] = pending
            # Phase 5: with nothing waiting for validation, valid topics still waiting for a date start
            # schedule_topic_flow after this run, so the backlog is reconsidered every hour, found something or not.
            waiting = 0 if pending else int((fin or {}).get("validWaiting") or 0)
            if waiting and s.outcome != "disabled":
                s.result["valid_waiting"] = waiting
            rec.detail.update(s.result)
            if s.outcome not in ("disabled", "nothing_due"):
                log.info(
                    "Topic discovery: %d topics (%d new, %d seen before%s)%s",
                    len(self._topics),
                    created,
                    updated,
                    f", {sum(dropped.values())} already published or scheduled" if any(dropped.values()) else "",
                    f"; {pending} waiting for validation" if pending else (f"; {waiting} valid waiting for a date" if waiting else ""),
                    extra={"event": "discovery_done"},
                )

    @listen(store)
    async def validate_found(self) -> None:
        """KAN-239: validate the topics waiting for it in this run, so only checked topics reach the Calendar's list.

        A failure here never fails discovery: what is not validated stays waiting and validate_calendar_topic_flow takes
        it (the event trigger on `pending_validation`). The LLM budget stops the rounds; those topics are failed for now
        and tried again later, never let through."""
        s = self.state
        pending = int(s.result.get("pending_validation") or 0)
        if not pending or s.outcome == "disabled":
            return
        async with self.step("validate") as rec:
            counts = dict.fromkeys(tv.OUTCOMES, 0)
            claimed = rounds = 0
            waiting: int | None = None
            stopped: str | None = None
            try:
                while rounds < VALIDATE_ROUNDS:
                    rounds += 1
                    got = await tv.claim(self, s.id, [], tv.CLAIM_LIMIT)
                    if not got.topics:
                        break
                    claimed += len(got.topics)
                    contexts, _ = await tv.gather_context(self, got.topics)
                    results, budget_hit = await tv.review(self, got, contexts)
                    stored = await tv.store(self, s.id, got, results)
                    for k, v in stored.counts.items():
                        counts[k] += v
                    waiting = stored.valid_waiting
                    if budget_hit:
                        stopped = "budget"
                        break
                    if len(got.topics) < tv.CLAIM_LIMIT:
                        break
            except Exception as e:  # never fails discovery: the topics stay waiting for validate_calendar_topic_flow
                stopped = "error"
                s.errors.append(f"validation: {type(e).__name__}: {str(e)[:250]}"[:300])
                log.warning("Validation in this run stopped (%s: %s); the topics left wait for the next validation run", type(e).__name__, str(e)[:200], extra={"event": "discovery_validation_failed"})
            # A failed topic is not decided: it waits to be tried again, so it stays in pending_validation and the
            # validation flow's event trigger takes it (KAN-188 finding 11), as it does for topics never claimed.
            decided = counts["valid"] + counts["invalid"] + counts["held"]
            left = max(0, pending - decided) if stopped or counts["failed"] or claimed >= rounds * tv.CLAIM_LIMIT else 0
            if stopped == "error" and not decided:
                left = pending
            s.result["validation"] = {"claimed": claimed, "rounds": rounds, **counts, **({"stopped": stopped} if stopped else {})}
            if left:
                s.result["pending_validation"] = left
                s.result.pop("valid_waiting", None)
            else:
                s.result.pop("pending_validation", None)
                if waiting:
                    s.result["valid_waiting"] = waiting
            rec.detail.update(s.result["validation"])
            log.info(
                "Validated in this run: %d valid, %d invalid, %d held, %d failed%s",
                counts["valid"],
                counts["invalid"],
                counts["held"],
                counts["failed"],
                f"; {left} left for the next validation run" if left else (f"; {waiting} valid waiting for a date" if waiting else ""),
                extra={"event": "discovery_validated", **counts},
            )
