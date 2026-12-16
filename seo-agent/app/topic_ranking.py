"""Deterministic topic ranking for schedule_topic_flow (D-178). Pure: no I/O, no model, no clock of its own.

Every valid topic gets six factors in [0, 1] and a weighted score with the Phase 5 brief's fixed weights:

    SEO opportunity 25 %   Search Console impressions and DataForSEO volume (log scale against the batch's largest;
                           easier keywords count more), averaged with the validator's seo_opportunity score
    Trending potential 20 % X post velocity and trend rank, news sources and burst (log scale against the batch),
                           averaged with the validator's trending_potential score
    Audience relevance 20 % the validator's audience_relevance score (its relevance score when that is missing)
    Freshness 15 %         0.5 ** (hours since last seen / half-life): 24 hours for news, 14 days for evergreen topics
    Search intent 10 %     the validator's search_intent score
    Editorial priority 10 % the owner's priority for the topic's category (0–100 → 0–1); 0 when none is set

A factor with no data contributes nothing (it is never guessed) and is named in the explanation. Then duplicate
penalties multiply the score: a topic that repeats an open calendar entry or a recent article (×0.5), one that repeats a
better-ranked topic of the same batch (×0.6), and one the validator said an existing article overlaps (×0.8). Ties are
broken by the validator's score, then the newest, then the id, so the same input always gives the same order.

`select()` takes the best topics in allowed categories, at most `max_per_run` (never more than five), or every one of
them when the owner chose "all valid topics" (D-189: `max_per_run` = ALL). Topics not taken stay valid and are ranked
again next run.

Phase 06 (D-350):
- SEO opportunity also averages in the Phase 05 opportunity score (D-343) when the topic has one (method weights-v2).
- Every topic gets an editorial strategy, decided by fixed rules (`strategy_of`): breaking news, content refresh,
  product announcement, technical tutorial, topic cluster completion or evergreen. It is named in the explanation and
  goes on the calendar entry's brief; breaking news takes the earliest publication slot, the rest leave the
  preparation lead (the web app's slot rules).
- With "spread categories" on, `select()` takes one topic per category first, then fills the run's limit best first.
- `waiting()` says why each topic not selected waits: the run's limit, its category, or a person's own selection.
"""

from __future__ import annotations

import math
import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

WEIGHTS: dict[str, float] = {
    "seo_opportunity": 0.25,
    "trending_potential": 0.20,
    "audience_relevance": 0.20,
    "freshness": 0.15,
    "search_intent": 0.10,
    "editorial_priority": 0.10,
}
FACTORS: tuple[str, ...] = tuple(WEIGHTS)
LABELS: dict[str, str] = {
    "seo_opportunity": "SEO opportunity",
    "trending_potential": "trending potential",
    "audience_relevance": "audience relevance",
    "freshness": "freshness",
    "search_intent": "search intent",
    "editorial_priority": "editorial priority",
}
METHOD = "weights-v2"  # D-350: SEO opportunity includes the Phase 05 opportunity score
MAX_PER_RUN = 5  # per run, and per commit request when the owner chose ALL (the web app claims at most five a request)
ALL = "all"  # Topic ranking → At most per run → All valid topics (D-189): no per-run cap
NEWS_HALF_LIFE_HOURS = 24.0
EVERGREEN_HALF_LIFE_HOURS = 24.0 * 14
DUPLICATE_SIMILARITY = 0.65  # the web app's isNearDuplicateTitle threshold (src/lib/seo-intel/editorial.ts)
PENALTY_EXISTING = 0.5
PENALTY_BATCH = 0.6
PENALTY_OVERLAP = 0.8
TREND_RANK_SPAN = 50  # X trend rank 1 → 1.0, rank 50 or lower → 0

assert abs(sum(WEIGHTS.values()) - 1.0) < 1e-9


# --- Title similarity (a port of titleTokens / titleSimilarity in src/lib/seo-intel/editorial.ts) --------------------

_STOP = frozenset(
    "how to the and what is are a an for with in on of vs versus do i can why guide tutorial example practical practice step by explanation differences when use each causes fixes new matters it".split()
)


def _terms(q: str) -> list[str]:
    return [w for w in re.split(r"[^a-z0-9.#+/-]+", q.lower()) if len(w) > 1 and w not in _STOP]


def title_tokens(text: str) -> set[str]:
    out: set[str] = set()
    for w in _terms(text):
        stem = w[:-1] if len(w) > 3 and w.endswith("s") and not w.endswith("ss") else w
        if len(stem) > 1 and stem not in _STOP:
            out.add(stem)
    return out


def title_similarity(a: str, b: str) -> float:
    sa, sb = title_tokens(a), title_tokens(b)
    if not sa or not sb:
        return 0.0
    shared = len(sa & sb)
    if not shared:
        return 0.0
    jaccard = shared / (len(sa) + len(sb) - shared)
    smaller = min(len(sa), len(sb))
    containment = 0.85 if smaller >= 3 and shared == smaller else 0.0
    return max(jaccard, containment)


def near_duplicate(title: str, others: Iterable[str], threshold: float = DUPLICATE_SIMILARITY) -> str | None:
    """The first of `others` that repeats `title` (at least two shared terms and similarity ≥ threshold), else None."""
    ca = title_tokens(title)
    if len(ca) < 2:
        return None
    for o in others:
        ob = title_tokens(o)
        if len(ob) < 2 or len(ca & ob) < 2:
            continue
        if title_similarity(title, o) >= threshold:
            return o
    return None


# --- Normalisation --------------------------------------------------------------------------------------------------


def _num(v: Any) -> float | None:
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(float(v)) else None


def _unit(v: Any) -> float | None:
    x = _num(v)
    return None if x is None else min(1.0, max(0.0, x))


def log_norm(x: float | None, largest: float) -> float | None:
    """log(1 + x) / log(1 + largest): 0 for nothing, 1 for the batch's largest. None without a value."""
    if x is None:
        return None
    if x <= 0 or largest <= 0:
        return 0.0
    return min(1.0, math.log1p(x) / math.log1p(largest))


def _mean(xs: Iterable[float | None]) -> float | None:
    vals = [x for x in xs if x is not None]
    return sum(vals) / len(vals) if vals else None


def _parse(ts: str | None) -> datetime | None:
    if not ts:
        return None
    try:
        return datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except ValueError:
        return None


def freshness(last_seen: str | None, now: datetime, time_sensitive: bool) -> float | None:
    """Exponential decay from when the topic was last seen: 1 now, 0.5 after one half-life."""
    seen = _parse(last_seen)
    if seen is None:
        return None
    age_h = max(0.0, (now - seen).total_seconds() / 3600.0)
    half = NEWS_HALF_LIFE_HOURS if time_sensitive else EVERGREEN_HALF_LIFE_HOURS
    return 0.5 ** (age_h / half)


# --- Factors --------------------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Batch:
    """The batch's largest raw values, for log-scale normalisation."""

    gsc_impressions: float = 0.0
    search_volume: float = 0.0
    x_velocity_excess: float = 0.0
    news_sources: float = 0.0
    news_burst: float = 0.0


def _best_volume(t: Mapping[str, Any]) -> tuple[float | None, float | None]:
    """The keyword with the largest search volume: (volume, difficulty)."""
    best: tuple[float | None, float | None] = (None, None)
    for m in t.get("keywordMetrics") or []:
        v = _num(m.get("searchVolume")) if isinstance(m, Mapping) else None
        if v is not None and (best[0] is None or v > best[0]):
            best = (v, _num(m.get("keywordDifficulty")))
    return best


def _velocity_excess(signals: Mapping[str, Any]) -> float | None:
    v = _num(signals.get("x_velocity"))
    return None if v is None else max(0.0, v - 1.0)


def batch_of(topics: Sequence[Mapping[str, Any]]) -> Batch:
    def biggest(xs: Iterable[float | None]) -> float:
        return max([x for x in xs if x is not None] or [0.0])

    sig = [t.get("signals") or {} for t in topics]
    return Batch(
        gsc_impressions=biggest(_num(s.get("gsc_impressions")) for s in sig),
        search_volume=biggest(_best_volume(t)[0] for t in topics),
        x_velocity_excess=biggest(_velocity_excess(s) for s in sig),
        news_sources=biggest(_num(s.get("news_source_count")) for s in sig),
        news_burst=biggest(_num(s.get("news_burst")) for s in sig),
    )


def factors_of(t: Mapping[str, Any], batch: Batch, now: datetime, priorities: Mapping[str, float]) -> dict[str, float | None]:
    s: Mapping[str, Any] = t.get("signals") or {}
    scores: Mapping[str, Any] = t.get("scores") or {}
    volume, kd = _best_volume(t)
    volume_part = log_norm(volume, batch.search_volume)
    if volume_part is not None and kd is not None:
        volume_part *= 1.0 - 0.5 * min(1.0, max(0.0, kd / 100.0))
    rank = _num(s.get("x_trend_rank"))
    trend_rank = None if rank is None else max(0.0, 1.0 - (max(rank, 1.0) - 1.0) / TREND_RANK_SPAN)
    category = t.get("category")
    priority = _num(priorities.get(category)) if isinstance(category, str) else None
    return {
        "seo_opportunity": _mean([_unit(scores.get("seo_opportunity")), log_norm(_num(s.get("gsc_impressions")), batch.gsc_impressions), volume_part, _opportunity(t)]),
        "trending_potential": _mean(
            [
                _unit(scores.get("trending_potential")),
                log_norm(_velocity_excess(s), batch.x_velocity_excess),
                trend_rank,
                log_norm(_num(s.get("news_source_count")), batch.news_sources),
                log_norm(_num(s.get("news_burst")), batch.news_burst),
            ]
        ),
        "audience_relevance": _unit(scores.get("audience_relevance")) if scores.get("audience_relevance") is not None else _unit(scores.get("relevance")),
        "freshness": freshness(t.get("lastSeenAt"), now, bool(t.get("timeSensitive"))),
        "search_intent": _unit(scores.get("search_intent")),
        "editorial_priority": min(1.0, max(0.0, priority / 100.0)) if priority is not None else 0.0,
    }


def _opportunity(t: Mapping[str, Any]) -> float | None:
    """The Phase 05 opportunity score (D-343) under the owner's weights, when the topic has one."""
    o = t.get("opportunity")
    return _unit(o.get("score")) if isinstance(o, Mapping) else None


# --- Editorial strategy (Phase 06) -----------------------------------------------------------------------------------

STRATEGIES: dict[str, str] = {
    "breaking_news": "breaking news",
    "content_refresh": "content refresh",
    "product_announcement": "product announcement",
    "technical_tutorial": "technical tutorial",
    "cluster_completion": "topic cluster completion",
    "evergreen": "evergreen",
}
_ANNOUNCE = re.compile(r"\b(announc\w*|launch\w*|releas\w*|introduc\w*|unveil\w*|generally available|general availability|ga|preview|beta|deprecat\w*|v?\d+\.\d+(\.\d+)?)\b", re.I)
_TUTORIAL = re.compile(r"\b(how to|how-to|tutorial|guide|step[- ]by[- ]step|walkthrough|hands[- ]on|set ?up|configur\w*|build\w*|deploy\w*|migrat\w*|troubleshoot\w*|debug\w*|explained)\b", re.I)
CLUSTER_SIMILARITY = 0.3  # shares a subject with a calendar entry or article, but below the duplicate threshold


def strategy_of(t: Mapping[str, Any], existing_titles: Sequence[str] = ()) -> str:
    """The editorial strategy a topic serves, by fixed rules in this order (first match):
    a time-sensitive topic is breaking news; one the validator said an article already covers is a content refresh;
    a release, launch or deprecation is a product announcement; a how-to is a technical tutorial; one that shares a
    subject with the calendar or recent articles completes a topic cluster; anything else is evergreen."""
    title = str(t.get("title") or "")
    fmt = str(t.get("format") or "").lower()
    if t.get("timeSensitive"):
        return "breaking_news"
    if str(t.get("overlapPath") or "").strip():
        return "content_refresh"
    if _ANNOUNCE.search(title):
        return "product_announcement"
    if _TUTORIAL.search(title) or fmt in ("tutorial", "how_to", "how-to", "guide"):
        return "technical_tutorial"
    if len(title_tokens(title)) >= 2 and any(CLUSTER_SIMILARITY <= title_similarity(title, o) < DUPLICATE_SIMILARITY for o in existing_titles):
        return "cluster_completion"
    return "evergreen"


# KAN-163 (D-386): each strategy as one content decision (create, update, merge, expand, refresh, retire). The web
# app's src/lib/editorial/decision.ts FROM_STRATEGY holds the same table; a test checks the two agree.
CONTENT_DECISION_OF_STRATEGY: dict[str, str] = {
    "breaking_news": "create",
    "content_refresh": "update",
    "product_announcement": "create",
    "technical_tutorial": "create",
    "cluster_completion": "create",
    "evergreen": "create",
}


def decision_of(strategy: str) -> str:
    """The content decision a ranked topic's strategy stands for: a topic an article already covers updates it; any
    other becomes a new article (create)."""
    return CONTENT_DECISION_OF_STRATEGY.get(strategy, "create")


# --- Ranking --------------------------------------------------------------------------------------------------------


@dataclass
class Ranked:
    id: str
    title: str
    score: float
    base: float
    factors: dict[str, float | None]
    contributions: dict[str, float]
    penalties: list[dict[str, Any]] = field(default_factory=list)
    allowed: bool = True
    explanation: str = ""
    category: str | None = None
    strategy: str = "evergreen"

    def payload(self) -> dict[str, Any]:
        return {
            "candidateId": self.id,
            "strategy": self.strategy,
            "score": round(self.score, 6),
            "factors": {k: (None if v is None else round(v, 6)) for k, v in self.factors.items()},
            "contributions": {k: round(v, 6) for k, v in self.contributions.items()},
            "penalties": self.penalties,
            "explanation": self.explanation[:2000],
        }


def _pct(x: float) -> str:
    return f"{round(x * 100)}%"


def explain(r: Ranked, rank: int, total: int) -> str:
    parts = sorted(((k, v) for k, v in r.contributions.items() if v > 0), key=lambda kv: -kv[1])
    top = ", ".join(f"{LABELS[k]} {_pct(r.factors[k] or 0.0)} (+{round(v * 100, 1)})" for k, v in parts[:4])
    missing = [LABELS[k] for k, v in r.factors.items() if v is None]
    out = f"Rank {rank} of {total}, score {_pct(r.score)}, {STRATEGIES.get(r.strategy, r.strategy)}"
    out += f": {top}." if top else ": no factor had data."
    if missing:
        out += f" No data for {', '.join(missing)} (counted as 0)."
    for p in r.penalties:
        out += f" {p['detail']} (×{p['multiplier']})."
    if not r.allowed:
        out += " Its category is not one you allow, so it is not scheduled."
    return out


def rank(topics: Sequence[Mapping[str, Any]], *, now: datetime, priorities: Mapping[str, float] | None = None, existing_titles: Sequence[str] = ()) -> list[Ranked]:
    """Every topic scored, penalised and explained, best first."""
    pri = dict(priorities or {})
    batch = batch_of(topics)
    rows: list[tuple[Ranked, Mapping[str, Any]]] = []
    for t in topics:
        f = factors_of(t, batch, now, pri)
        contrib = {k: WEIGHTS[k] * (f[k] or 0.0) for k in FACTORS}
        base = sum(contrib.values())
        category = t.get("category") if isinstance(t.get("category"), str) else None
        r = Ranked(id=str(t["id"]), title=str(t.get("title") or ""), score=base, base=base, factors=f, contributions=contrib, allowed=t.get("allowed", True) is not False, category=category, strategy=strategy_of(t, existing_titles))
        dup = near_duplicate(r.title, existing_titles)
        if dup:
            r.penalties.append({"kind": "repeats_existing", "multiplier": PENALTY_EXISTING, "detail": f"It repeats “{dup[:120]}”, on the calendar or published"})
        if str(t.get("overlapPath") or "").strip():
            r.penalties.append({"kind": "overlaps_article", "multiplier": PENALTY_OVERLAP, "detail": f"The validator found that {str(t['overlapPath'])[:200]} overlaps it"})
        rows.append((r, t))

    def key(item: tuple[Ranked, Mapping[str, Any]]) -> tuple[float, float, str, str]:
        r, t = item
        v = _num(t.get("validationScore"))
        return (-round(r.score, 9), -(v if v is not None else -1.0), _neg_time(t.get("lastSeenAt")), r.id)

    for r, _t in rows:
        for p in r.penalties:
            r.score *= float(p["multiplier"])
    rows.sort(key=key)
    # A topic that repeats a better-ranked one of this batch: the better one keeps its score.
    kept: list[str] = []
    for r, _t in rows:
        dup = near_duplicate(r.title, kept)
        if dup:
            r.penalties.append({"kind": "repeats_batch", "multiplier": PENALTY_BATCH, "detail": f"It repeats the better-ranked topic “{dup[:120]}”"})
            r.score *= PENALTY_BATCH
        kept.append(r.title)
    rows.sort(key=key)
    out = [r for r, _t in rows]
    for i, r in enumerate(out, start=1):
        r.explanation = explain(r, i, len(out))
    return out


def _neg_time(ts: Any) -> str:
    """Sort key for 'newest first' on ISO strings: invert each digit so a later time sorts earlier."""
    d = _parse(str(ts)) if ts else None
    if d is None:
        return "~"
    s = d.isoformat()
    return "".join(chr(ord("9") - ord(c) + ord("0")) if c.isdigit() else c for c in s)


def cap_of(max_per_run: int | str | None) -> int | None:
    """The run's limit: None for ALL (no per-run cap), else at most MAX_PER_RUN (five when unset)."""
    if max_per_run == ALL:
        return None
    return MAX_PER_RUN if max_per_run is None else max(0, min(MAX_PER_RUN, int(max_per_run)))


@dataclass(frozen=True)
class Capacity:
    """KAN-166 (D-387): the run's capacity as the web app computed it (capacity-policy.ts). `cap` is the effective
    limit (the owner's cap lowered by open drafts, drafting runs, free slots and the LiteLLM budget), None for none;
    `limited_by` names the signal that set it ("owner" when the owner's own cap did); `waiting` is the sentence a topic
    left out because of capacity gets."""

    cap: int | None
    limited_by: str | None
    reason: str
    waiting: str


def capacity_of(raw: Any) -> Capacity | None:
    """The candidates' `capacity`, or None when absent or not readable (an older web app: the owner's cap alone)."""
    if not isinstance(raw, Mapping):
        return None
    cap = raw.get("cap")
    if cap is not None and (isinstance(cap, bool) or not isinstance(cap, int) or cap < 0):
        return None
    limited = raw.get("limitedBy")
    reason = str(raw.get("reason") or "")
    waiting_text = str(raw.get("waiting") or "") or "Waiting: there is no capacity for more topics now. It is considered again in the next run."
    return Capacity(cap=cap, limited_by=str(limited) if isinstance(limited, str) else None, reason=reason, waiting=waiting_text)


def limit_of(max_per_run: int | str | None, capacity: Capacity | None = None) -> int | None:
    """The run's limit: the owner's (cap_of) lowered by capacity; None for none."""
    cap = cap_of(max_per_run)
    if capacity is None or capacity.cap is None:
        return cap
    return capacity.cap if cap is None else min(cap, capacity.cap)


def _by_capacity(max_per_run: int | str | None, capacity: Capacity | None) -> bool:
    """Whether capacity, not the owner's cap, set the run's limit."""
    if capacity is None or capacity.cap is None or capacity.limited_by in (None, "owner"):
        return False
    owner = cap_of(max_per_run)
    return owner is None or capacity.cap < owner


def select(ranked: Sequence[Ranked], max_per_run: int | str | None = None, *, spread: bool = False, capacity: Capacity | None = None) -> list[Ranked]:
    """The best topics in allowed categories, at most `max_per_run`, never more than MAX_PER_RUN; every one with ALL.

    KAN-166: `capacity` lowers that limit (with ALL it is the only limit), so a run with no room selects nothing.

    With `spread` (Topic ranking → spread categories, Phase 06) one topic per category is taken first, best first, and
    the rest of the run's limit is filled best first; the result stays in rank order. Topics without a category are
    each their own. Without `spread` it is simply the best ones."""
    allowed = [r for r in ranked if r.allowed]
    cap = limit_of(max_per_run, capacity)
    if cap is None:
        return allowed
    if not spread or cap >= len(allowed):
        return allowed[:cap]
    picked: list[Ranked] = []
    seen: set[str] = set()
    for r in allowed:
        if len(picked) >= cap:
            break
        key = r.category or f"\x00{r.id}"
        if key not in seen:
            seen.add(key)
            picked.append(r)
    for r in allowed:
        if len(picked) >= cap:
            break
        if r not in picked:
            picked.append(r)
    order = {r.id: i for i, r in enumerate(allowed)}
    return sorted(picked, key=lambda r: order[r.id])


def waiting(ranked: Sequence[Ranked], selected: Sequence[Ranked], max_per_run: int | str | None = None, *, spread: bool = False, capacity: Capacity | None = None) -> dict[str, str]:
    """Why each topic not selected waits, in a sentence (Phase 06: shown with its ranking; KAN-166: or capacity's)."""
    chosen = {r.id for r in selected}
    cap = limit_of(max_per_run, capacity)
    by_capacity = _by_capacity(max_per_run, capacity)
    out: dict[str, str] = {}
    for r in ranked:
        if r.id in chosen:
            continue
        if not r.allowed:
            continue  # explain() already says its category is not allowed
        if cap is not None and len(selected) >= cap and by_capacity and capacity is not None:
            out[r.id] = capacity.waiting
        elif cap is not None and len(selected) >= cap:
            more = " (one topic per category first)" if spread else ""
            out[r.id] = f"Waiting: this run's limit of {cap} topic{'s' if cap != 1 else ''} was reached by better-ranked topics{more}; it is considered again in the next run."
        else:
            out[r.id] = "Waiting: it was not selected in this run; it is considered again in the next run."
    return out
