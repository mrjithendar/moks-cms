"""Quantities with units (KAN-164, D-377): memory and storage sizes, CPU, durations and retention, rates, ports, replica
counts, percentages and percentage points, and money with its currency, read as typed values and normalised to a base
unit with exact arithmetic ("8 GB" = "8192 MB", "30 seconds" = "0.5 min", "5%" is not "5 percentage points").

Pure and deterministic. Mirrors moks-cms src/lib/editorial/quality/quantities.ts; both read
tests/fixtures/quantities.json, so a change to one side that the other does not make fails a test.

KB, MB, GB, TB and PB are read both ways (1000 and 1024 steps); two SI sizes are equal when either reading agrees. An IEC
size (KiB, MiB, GiB, Kubernetes' Mi and Gi) has one reading; "8 GB" against "8 GiB" is ambiguous, never equal.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from fractions import Fraction
from itertools import pairwise
from typing import Any

from .intent import PRODUCTS

__all__ = ["IMPERATIVE", "QUANTITY_FACETS", "Quantity", "QuantityContext", "QuantityMatch", "compare_quantities", "context_words", "match_quantities", "quantities_of", "quantity_claim", "restated", "strip_quantities", "unread_figure"]


@dataclass(frozen=True)
class _Unit:
    family: str
    factor: int
    scale: str  # si | iec | exact
    binary: int | None = None
    dim: str | None = None


@dataclass(frozen=True)
class QuantityContext:
    """What a figure belongs to (KAN-164): the facets its part of the sentence names (memory or storage, client or
    server, request or limit, read or write, an environment, a version, a percentile, a period, a minimum or maximum, an
    old or new value) and its subject words (the database, the worker node). Mirrors QuantityContext in quantities.ts."""

    facets: dict[str, list[str]] = field(default_factory=dict)
    subject: list[str] = field(default_factory=list)
    # the products and other named things its part states ("Redis", "PostgreSQL"), lower-case
    names: list[str] = field(default_factory=list)
    # the words of the noun phrases its part opens with a determiner ("the cache", "each node"), stemmed
    nouns: list[str] = field(default_factory=list)
    # the subject words before its clause's first figure ("Backups are kept for"), about every figure in the clause
    topic: list[str] = field(default_factory=list)


@dataclass(frozen=True)
class Quantity:
    raw: str
    unit: str
    family: str
    dimension: str
    base: str
    binary: str | None
    scale: str
    start: int
    end: int
    context: QuantityContext | None = field(default=None, compare=False, hash=False)


_K, _KI = 1000, 1024
_NS = {"ns": 1, "us": 1000, "ms": 10**6, "s": 10**9, "min": 60 * 10**9, "h": 3600 * 10**9, "d": 86400 * 10**9, "w": 604800 * 10**9}
UNITS: dict[str, _Unit] = {}


def _add(names: list[str], u: _Unit) -> None:
    for n in names:
        UNITS[n] = u


_add(["rps", "req/s", "requests/s", "requests per second", "qps", "tps", "ops/s", "operations per second"], _Unit("rate_ops", 1, "exact", dim="rate"))
for _names, _p in ((["kb", "kilobyte", "kilobytes"], 1), (["mb", "megabyte", "megabytes"], 2), (["gb", "gigabyte", "gigabytes"], 3), (["tb", "terabyte", "terabytes"], 4), (["pb", "petabyte", "petabytes"], 5)):
    _add(_names, _Unit("bytes", _K**_p, "si", _KI**_p))
    _add([f"{_names[0]}/s"], _Unit("rate_bytes", _K**_p, "si", _KI**_p, "rate"))
for _pre, _e in (("ki", 1), ("mi", 2), ("gi", 3), ("ti", 4), ("pi", 5)):
    _add([f"{_pre}b", _pre], _Unit("bytes", _KI**_e, "iec"))
    _add([f"{_pre}b/s"], _Unit("rate_bytes", _KI**_e, "iec", dim="rate"))
_add(["b", "byte", "bytes"], _Unit("bytes", 1, "exact"))
_add(["kbps", "kbit/s"], _Unit("rate_bits", _K, "exact", dim="rate"))
_add(["mbps", "mbit/s"], _Unit("rate_bits", _K**2, "exact", dim="rate"))
_add(["gbps", "gbit/s"], _Unit("rate_bits", _K**3, "exact", dim="rate"))
_add(["tbps", "tbit/s"], _Unit("rate_bits", _K**4, "exact", dim="rate"))
_add(["vcpu", "vcpus", "cpu", "cpus", "core", "cores"], _Unit("cpu", 1000, "exact", dim="cpu"))
_add(["m", "millicore", "millicores", "millicpu"], _Unit("cpu", 1, "exact", dim="cpu"))
_add(["ns", "nanosecond", "nanoseconds"], _Unit("duration", _NS["ns"], "exact"))
_add(["µs", "μs", "microsecond", "microseconds"], _Unit("duration", _NS["us"], "exact"))
_add(["ms", "millisecond", "milliseconds"], _Unit("duration", _NS["ms"], "exact"))
_add(["s", "sec", "secs", "second", "seconds"], _Unit("duration", _NS["s"], "exact"))
_add(["min", "mins", "minute", "minutes"], _Unit("duration", _NS["min"], "exact"))
_add(["h", "hr", "hrs", "hour", "hours"], _Unit("duration", _NS["h"], "exact"))
_add(["d", "day", "days"], _Unit("duration", _NS["d"], "exact"))
_add(["wk", "wks", "week", "weeks"], _Unit("duration", _NS["w"], "exact"))
_add(["month", "months"], _Unit("months", 1, "exact"))
_add(["yr", "yrs", "year", "years"], _Unit("months", 12, "exact"))
_add(["%", "percent", "per cent"], _Unit("percent", 1, "exact", dim="percentage"))
_add(["percentage points", "percentage point", "pp"], _Unit("percentage_points", 1, "exact", dim="percentage"))
for _code, _cur in (("USD", ["usd", "dollar", "dollars"]), ("EUR", ["eur", "euro", "euros"]), ("GBP", ["gbp"]), ("INR", ["inr", "rupee", "rupees"])):
    _add(_cur, _Unit(f"currency:{_code}", 1, "exact", dim="currency"))
for _one, _many in (("replica", "replicas"), ("node", "nodes"), ("pod", "pods"), ("instance", "instances"), ("shard", "shards"), ("partition", "partitions"), ("broker", "brokers"), ("retry", "retries"), ("attempt", "attempts"), ("connection", "connections")):
    _add([_one, _many], _Unit(f"count:{_one}", 1, "exact", dim="count"))

# HTTP status codes: "502s" written straight after the number is a plural of codes, not 502 seconds (300 is left out:
# "300s" is more often a timeout).
_HTTP_STATUS = re.compile(r"10[0-3]|20[0-8]|226|30[1-8]|4(?:0\d|1[0-8]|2[1-9]|31|51)|5(?:0\d|1[01]|2[0-7])")
_ATTACHED = {"h", "d", "m"}
_SYMBOL = {"$": "USD", "€": "EUR", "£": "GBP", "₹": "INR"}
_MONEY_SCALE = {"k": _K, "thousand": _K, "m": _K**2, "million": _K**2, "bn": _K**3, "billion": _K**3}

# Shared with quantities.ts: keep the pattern text identical.
_NUM = r"\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?"
_UNIT_ALT = "|".join(re.escape(u) for u in sorted(UNITS, key=lambda u: (-len(u), u)))
_FLAGS = re.I | re.ASCII
_COMPOUND = re.compile(r"(?<![\w.])(\d+)\s?(hours|hour|hrs|hr|h)\s?(?:and\s)?(\d+)\s?(minutes|minute|mins|min|m)(?!\w)", _FLAGS)
_MONEY = re.compile(rf"([$€£₹])\s?({_NUM})(?:\s?(thousand|million|billion|bn|k|m)(?!\w))?(?:\s?(usd|eur|gbp|inr)(?!\w))?", _FLAGS)
_PORT = re.compile(r"(?<![\w.])(?:ports?|tcp|udp)\s+(\d{1,5})(?!\w|[.,]\d)", _FLAGS)
_GENERIC = re.compile(rf"(?<![\w.,])({_NUM})(\s?|-)({_UNIT_ALT})(?!\w)", _FLAGS)
_MEMORY_CTX = re.compile(r"\b(memory|ram|heap|mem|cache|caches|buffer|buffers|swap)\b", re.I)
_RETENTION_CTX = re.compile(r"\b(retain|retains|retained|retaining|retention|keep|keeps|kept|ttl|expire|expires|expired|expiry|expiration|purge|purges|purged|deleted after|held for)\b", re.I)
_CPU_CTX = re.compile(r"\b(cpu|cpus|vcpu|vcpus|cores?|millicores?)\b", re.I)


def _dec(s: str) -> Fraction:
    return Fraction(s.replace(",", ""))


def _show(q: Fraction) -> str:
    return str(q)


def _dimension(u: _Unit, text: str) -> str:
    if u.dim:
        return u.dim
    if u.family == "bytes":
        return "memory" if _MEMORY_CTX.search(text) else "storage"
    if u.family in ("duration", "months"):
        return "retention" if _RETENTION_CTX.search(text) else "duration"
    return "count"


def quantities_of(text: str) -> list[Quantity]:
    """Every quantity a text states, in reading order."""
    src = text or ""
    out: list[Quantity] = []
    taken: list[tuple[int, int]] = []

    def push(q: Quantity) -> None:
        if all(q.end <= a or q.start >= b for a, b in taken):
            taken.append((q.start, q.end))
            out.append(q)

    for m in _COMPOUND.finditer(src):
        base = _dec(m.group(1)) * _NS["h"] + _dec(m.group(3)) * _NS["min"]
        dim = "retention" if _RETENTION_CTX.search(src) else "duration"
        push(Quantity(m.group(0), f"{m.group(2)} {m.group(4)}", "duration", dim, _show(base), None, "exact", m.start(), m.end()))
    for m in _MONEY.finditer(src):
        code = m.group(4).upper() if m.group(4) else _SYMBOL[m.group(1)]
        scale = _MONEY_SCALE[m.group(3).lower()] if m.group(3) else 1
        push(Quantity(m.group(0), m.group(1), f"currency:{code}", "currency", _show(_dec(m.group(2)) * scale), None, "exact", m.start(), m.end()))
    for m in _PORT.finditer(src):
        n = int(m.group(1))
        if 1 <= n <= 65535:
            push(Quantity(m.group(0), "port", "port", "port", str(n), None, "exact", m.start(), m.end()))
    for m in _GENERIC.finditer(src):
        raw, num, space, unit = m.group(0), m.group(1), m.group(2), m.group(3)
        key = unit.lower()
        u = UNITS.get(key)
        if u is None:
            continue
        if key in _ATTACHED and space:
            continue
        if key == "b" and unit != "B":
            continue
        if re.fullmatch(r"[kmgtp]i", key) and unit != key[0].upper() + "i":
            continue
        if re.fullmatch(r"[KMGTP]b", unit):
            continue
        if key == "m" and not _CPU_CTX.search(src):
            continue
        if key == "s" and re.fullmatch(r"(1[89]|20)\d\d", num):
            continue
        if key == "s" and not space and _HTTP_STATUS.fullmatch(num) and not src[: m.start()].endswith(("=", ":")):
            continue  # "returned 502s" are status codes; "--timeout=300s" stays a duration
        value = _dec(num)
        push(
            Quantity(
                raw,
                unit,
                u.family,
                _dimension(u, src),
                _show(value * u.factor),
                _show(value * u.binary) if u.binary else None,
                u.scale,
                m.start(),
                m.end(),
            )
        )
    return _place(src, sorted(out, key=lambda q: q.start))


# --- association (KAN-164): what each figure is a figure of -------------------------------------------------------------

# Shared with quantities.ts: keep the word lists and patterns identical.
# What a figure can be before or after: "before the migration", "after the upgrade".
_EVENTS = r"(?:update|upgrade|migration|change|release|rollout|fix|patch|switch|cutover|deploy|deployment|refactor|rewrite|move|outage|incident)s?"
_FACET_WORDS: tuple[tuple[str, str, str], ...] = (
    # Read first: "per server" is one server's share, "read replicas" a role, "failed requests" a metric.
    (
        "scope",
        "unit",
        r"(?:each|every)(?=\s?[a-z])|per[- ](?:node|nodes|pod|pods|instance|instances|host|hosts|replica|replicas|broker|brokers|machine|machines|vm|vms|worker|workers"
        r"|server|servers|container|containers|core|cores|cpu|cpus|user|users|tenant|tenants|request)",
    ),
    ("scope", "total", "total|in total|combined|overall|aggregate|altogether|cluster-wide|across the cluster|whole cluster|entire cluster"),
    ("role", "primary", "primary|primaries|master|masters|leader|leaders|writer node|write node"),
    ("role", "replica", "read replica|read replicas|replica|replicas|secondary|secondaries|follower|followers|standby|standbys|reader node|read node"),
    ("metric", "latency", "latency|latencies|response time|response times|round-trip time|round-trip times|rtt"),
    ("metric", "errors", "error rate|error rates|errors|error|failure rate|failure rates|failed requests|5xx|5xx errors"),
    ("metric", "throughput", "throughput|rps|qps|tps"),
    ("metric", "availability", "availability|uptime"),
    ("resource", "memory", "memory|ram|heap|mem|buffer|buffers|swap"),
    ("resource", "storage", "storage|disk|disks|volume|volumes|ssd|ssds|hdd|hdds|pvc|pvcs|filesystem|filesystems"),
    ("resource", "cpu", "cpu|cpus|vcpu|vcpus|core|cores"),
    ("resource", "network", "bandwidth|network|networks"),
    ("side", "client", "client|clients|client-side"),
    ("side", "server", "server|servers|server-side"),
    ("flow", "source", "source|sources|src|origin"),
    ("flow", "destination", "destination|destinations|dest|sink"),
    ("traffic", "ingress", "ingress|inbound|incoming"),
    ("traffic", "egress", "egress|outbound|outgoing"),
    ("allocation", "request", r"requested|requests?(?!\s+(?:size|sizes|body|bodies|payload|payloads|header|headers))"),
    ("allocation", "limit", "limit|limits|limited"),
    ("operation", "read", "read|reads|reading"),
    ("operation", "write", "write|writes|writing|written"),
    ("operation", "upload", "upload|uploads|uploading|uploaded"),
    ("operation", "download", "download|downloads|downloading|downloaded"),
    ("environment", "production", "production|prod"),
    ("environment", "staging", "staging"),
    ("environment", "development", "development|dev"),
    ("bound", "minimum", "minimum|min|at least|no less than|no fewer than|lower bound|floor"),
    ("bound", "maximum", "maximum|max|at most|up to|no more than|upper bound|ceiling"),
    ("statistic", "average", "average|avg|mean"),
    ("statistic", "median", "median"),
    ("statistic", "peak", "peak"),
    ("period", "second", "per second|per sec|/sec|/second"),
    ("period", "minute", "per minute|per min|a minute|/min|/minute"),
    ("period", "hour", "per hour|an hour|hourly|/hr|/hour"),
    ("period", "day", "per day|a day|daily|/day"),
    ("period", "week", "per week|a week|weekly|/week|/wk"),
    ("period", "month", "per month|a month|monthly|/month|/mo"),
    ("period", "year", "per year|a year|yearly|annually|annual|/year|/yr"),
    ("change", "previous", rf"previously|formerly|used to|no longer|originally|initially|(?:before|prior to) (?:the |a |an |this |that |our |its )?(?:v?\d+(?:\.\d+)*)?\s*{_EVENTS}"),
    ("change", "current", rf"now|currently|today|(?:after|since) (?:the |a |an |this |that |our |its )?(?:v?\d+(?:\.\d+)*)?\s*{_EVENTS}"),
    ("component", "api", "api|apis|api gateway|api gateways"),
    ("component", "worker", "worker|workers|background worker|background workers|background job|background jobs"),
    # a word that names some component without saying which: against a named one it is unclear, never a mismatch
    ("component", "service", "service|services|application|applications|app|apps|system|systems|backend|backends"),
)
# Facets that only make sense for some families: a Kubernetes request or limit is one of memory or CPU.
_FACET_FAMILIES = {"allocation": re.compile(r"^(?:bytes|cpu)$")}
_FACET_RE = tuple((f, v, re.compile(rf"(?<![\w-])(?:{alt})(?![\w-])", re.I | re.A)) for f, v, alt in _FACET_WORDS)
_PERCENTILE = re.compile(r"(?<![\w-])p(\d{2,3}(?:\.\d+)?)(?![\w-])|(?<![\w.-])(\d{1,2}(?:\.\d+)?)(?:st|nd|rd|th)\s+percentile", re.I | re.A)
_VERSION = re.compile(
    r"(?<![\w.-])v(\d+(?:\.\d+)+)(?![\w-]|\.\d)|(?<![\w-])version\s+v?(\d+(?:\.\d+)*)(?![\w-]|\.\d)|(?<![\w.-])(\d+\.\d+(?:\.\d+)*)(?![\w-]|\.\d)",
    re.I | re.A,
)
# Where one figure's words end and the next one's start: a clause break first, else a comparison word.
_BOUNDARIES = (
    re.compile(r"[,;]|(?<![\w-])(?:and|but|while|whereas)(?![\w-])", re.I | re.A),
    re.compile(r"[()]|(?<![\w-])(?:or|vs|versus|than|to)(?![\w-])", re.I | re.A),
)
_SENTENCE_END = re.compile(r"(?<=[.!?])\s+|\n+")
_WORD = re.compile(r"[a-z0-9][a-z0-9-]*")
_FROM = re.compile(r"(?<![\w-])from\s*$", re.I | re.A)
_TO = re.compile(r"(?<![\w-])to\s*$", re.I | re.A)
# Words that say nothing about what a figure is of (articles, verbs of having and needing, hedges).
_GENERIC_WORDS = frozenset(
    (
        "the and for with from into onto over under per are was were been being has have had does did can could should would will may might must shall not "
        "its this that these those there their them they our you your his her each every all any some both either about around approximately roughly nearly "
        "almost only just also than then when while which what who how more most less least much many few fewer total default defaults value values size "
        "sizes amount number numbers count use uses used using need needs needed require requires required take takes took taken run runs ran running give "
        "gives gave given get gets got set sets configured configure allow allows allowed support supports supported make makes made reach reaches reached "
        "hold holds held provide provides provided offer offers offered come comes recommended recommend recommends typically usually often generally between "
        "respectively same"
    ).split()
)
# New facets go last: the order decides which facet a reviewer is told about first.
QUANTITY_FACETS = (
    "resource",
    "side",
    "flow",
    "traffic",
    "allocation",
    "operation",
    "environment",
    "bound",
    "statistic",
    "period",
    "version",
    "change",
    "component",
    "role",
    "scope",
    "metric",
)
# Facets where one side naming a value and the other naming none leaves a person to decide (production against "the database").
_SPECIFIC = ("environment", "role")
# Values that name a facet without saying which one: against a named value they are unclear, never a mismatch.
_VAGUE = {"component": "service"}
# A figure stated in the past tense ("was 300 seconds"): an old value where the same passage gives a current one.
_PAST = re.compile(r"(?<![\w-])(?:was|were|had been)(?![\w-])", re.I | re.A)
_EMPTY = QuantityContext()


def _stem(w: str) -> str:
    return re.sub(r"(ing|ed|es|s)$", "", w)


def _facets_of(text: str, family: str) -> tuple[dict[str, list[str]], str]:
    found: dict[str, set[str]] = {}

    def blank(rx: re.Pattern[str], on: Callable[[re.Match[str]], None], rest: str) -> str:
        def sub(m: re.Match[str]) -> str:
            on(m)
            return " " * len(m.group(0))

        return rx.sub(sub, rest)

    rest = blank(_VERSION, lambda m: found.setdefault("version", set()).add(m.group(1) or m.group(2) or m.group(3)), text)
    rest = blank(_PERCENTILE, lambda m: found.setdefault("statistic", set()).add(f"p{m.group(1) or m.group(2)}"), rest)
    for facet, value, rx in _FACET_RE:
        only = _FACET_FAMILIES.get(facet)

        def put(_m: re.Match[str], facet: str = facet, value: str = value, only: re.Pattern[str] | None = only) -> None:
            if only is None or only.search(family):
                found.setdefault(facet, set()).add(value)

        rest = blank(rx, put, rest)
    return {f: sorted(found[f]) for f in QUANTITY_FACETS if f in found}, rest


_NAME_WORD = re.compile(r"[A-Za-z][A-Za-z0-9+-]*")


def _names_of(rest: str, sentence_start: bool) -> list[str]:
    """The named things of a part (KAN-164): products and platforms (the shared PRODUCTS list), and words written as
    names (a capital inside the word or after the sentence's first word). Mirrors namesOf in quantities.ts."""
    out: set[str] = set()
    first = sentence_start
    for m in _NAME_WORD.finditer(rest):
        w = m.group(0)
        lower = w.lower()
        initial, first = first, False
        if lower in _GENERIC_WORDS or len(lower) < 2:
            continue
        if lower in PRODUCTS or re.search(r"[A-Z0-9]", w[1:]) or (not initial and w[0].isupper()):
            out.add(lower)
    return sorted(out)


_DETERMINER = re.compile(r"(?<![\w-])(?:the|a|an|our|your|its|their|this|that|these|those|each|every|my)\s+", re.I | re.A)
# Where a noun phrase ends: a verb of being or a preposition (the generic words end it too, and a word ending -ed or -ing).
_PHRASE_END = frozenset("is be am it of in on at by to as or if so no".split())


def _nouns_of(rest: str) -> list[str]:
    """The words of the noun phrases a part opens with a determiner: "the cache" in "the cache uses 8 GB" (KAN-164).
    Mirrors nounsOf in quantities.ts."""
    out: set[str] = set()
    for m in _DETERMINER.finditer(rest):
        for w in rest[m.end() :].split():
            word = re.sub(r"[^a-z0-9-]", "", re.sub(r"['’]s$", "", w.lower()))
            if not word or word in _PHRASE_END or word in _GENERIC_WORDS or (len(word) > 4 and re.search(r"(?:ed|ing)$", word)):
                break
            if len(word) >= 3 and re.search(r"[a-z]", word):
                out.add(_stem(word))
            if re.search(r"[.,;:!?()]$", w):
                break
    return sorted(out)


def _subject_of(rest: str) -> list[str]:
    out: set[str] = set()
    for w in _WORD.findall(rest.lower()):
        if len(w) < 3 or not re.search(r"[a-z]", w) or w in _GENERIC_WORDS:
            continue
        s = _stem(w)
        if len(s) >= 3 and s not in _GENERIC_WORDS:
            out.add(s)
    return sorted(out)


def _place(src: str, qs: list[Quantity]) -> list[Quantity]:
    """Gives each quantity of a text its context (mirrors placeQuantities in quantities.ts): the sentence is cut between
    consecutive figures at the last clause boundary, a part that names no subject takes its neighbour's, and one that
    names no environment, version or resource takes the sentence's when only one is named."""
    if not qs:
        return qs
    blanked = src
    for q in qs:
        blanked = blanked[: q.start] + " " * (q.end - q.start) + blanked[q.end :]
    sentences: list[tuple[int, int]] = []
    pos = 0
    for m in _SENTENCE_END.finditer(src):
        sentences.append((pos, m.start()))
        pos = m.end()
    sentences.append((pos, len(src)))
    placed: dict[int, Quantity] = {}
    found: list[dict[str, Any]] = []
    for n, (s0, s1) in enumerate(sentences):
        inside = [q for q in qs if q.start >= s0 and q.end <= s1]
        if not inside:
            continue
        cuts: list[tuple[int, int]] = []
        for a, b in pairwise(inside):
            between = blanked[a.end : b.start]
            last: re.Match[str] | None = None
            for rx in _BOUNDARIES:
                for m in rx.finditer(between):
                    last = m
                if last:
                    break
            cuts.append((a.end + last.start(), a.end + last.end()) if last else (b.start, b.start))
        # a semicolon ends a clause: "throughput improved 3x; p99 40 ms" gives 40 ms nothing of the throughput
        lead = blanked[s0 : inside[0].start].rfind(";")
        tail = blanked[inside[-1].end : s1].find(";")
        p0 = s0 if lead < 0 else s0 + lead + 1
        p1 = s1 if tail < 0 else inside[-1].end + tail
        # the words before the clause's first figure ("Backups are kept for") are about every figure in it
        topic = _subject_of(_facets_of(blanked[p0 : inside[0].start], inside[0].family)[1])
        parts: list[dict[str, Any]] = []
        for i, q in enumerate(inside):
            start = p0 if i == 0 else cuts[i - 1][1]
            end = p1 if i == len(inside) - 1 else cuts[i][0]
            facets, rest = _facets_of(blanked[start:end], q.family)
            parts.append(
                {
                    "q": q,
                    "start": start,
                    "facets": facets,
                    "subject": _subject_of(rest),
                    "names": _names_of(rest, start == s0),
                    "nouns": _nouns_of(rest),
                    "past": bool(_PAST.search(blanked[start:end])),
                    "sentence": n,
                    "topic": topic,
                }
            )
        # "from 30 seconds to 60 seconds": the first is the old value, the second the new one
        for older, newer in pairwise(parts):
            if older["q"].family != newer["q"].family:
                continue
            if _FROM.search(src[older["start"] : older["q"].start]) and _TO.search(src[older["q"].end : newer["q"].start]):
                older["facets"]["change"] = ["previous"]
                newer["facets"]["change"] = ["current"]
        for f in ("environment", "version", "resource"):
            named = {v for p in parts for v in p["facets"].get(f, [])}
            if len(named) == 1:
                for p in parts:
                    p["facets"].setdefault(f, sorted(named))
        for i, p in enumerate(parts):
            if p["names"]:
                continue
            near = next((x for x in [*reversed(parts[:i]), *parts[i + 1 :]] if x["names"]), None)
            if near:
                p["names"] = near["names"]
        for i, p in enumerate(parts):
            if p["subject"]:
                continue
            near = next((x for x in [*reversed(parts[:i]), *parts[i + 1 :]] if x["subject"]), None)
            if near:
                p["subject"] = near["subject"]
        found.extend(parts)
    # "The TTL was 300 seconds; it is now 600": a figure in the past tense is the old value where a figure of the same
    # thing in the same or the next sentence is the current one. Alone, "was" says nothing about what holds now.
    for p in found:
        if not p["past"] or "change" in p["facets"]:
            continue
        if any(
            o is not p
            and o["q"].family == p["q"].family
            and abs(o["sentence"] - p["sentence"]) <= 1
            and "current" in o["facets"].get("change", [])
            and (not o["subject"] or not p["subject"] or any(w in p["subject"] for w in o["subject"]))
            for o in found
        ):
            p["facets"]["change"] = ["previous"]
    for p in found:
        q = p["q"]
        facets = {f: p["facets"][f] for f in QUANTITY_FACETS if f in p["facets"]}
        own = facets.get("resource", [])
        dimension = own[0] if q.family == "bytes" and len(own) == 1 and own[0] in ("memory", "storage") else q.dimension
        placed[q.start] = replace(q, dimension=dimension, context=QuantityContext(facets, p["subject"], p["names"], p["nouns"], p["topic"]))
    return [placed.get(q.start, q) for q in qs]


@dataclass(frozen=True)
class _Relation:
    kind: str  # aligned | unclear | mismatch
    facet: str | None
    closeness: float
    subject: str = "none"  # shared | disjoint | none
    anchored: bool = False  # the subject, a named thing, a noun or a facet both name alike ties the two to one thing


def _relate(c: QuantityContext, e: QuantityContext) -> _Relation:
    """How an evidence figure's context relates to a claim figure's (mirrors relate in quantities.ts). Subjects with no
    word in common are reported, not judged here: match_quantities treats them as a mismatch only where the evidence ties
    another figure to the claim's subject."""
    # "Redis uses 8 GB" against "Postgres uses 8 GB": figures of two named things
    if c.names and e.names and not any(n in c.names for n in e.names):
        return _Relation("mismatch", "subject", 0, "disjoint")
    closeness = 0.0
    unclear: str | None = None
    for f in QUANTITY_FACETS:
        a = c.facets.get(f)
        b = e.facets.get(f)
        if f == "change" and b and "previous" in b and not (a and "previous" in a):
            return _Relation("mismatch", f, 0)
        if not a and not b:
            closeness += 1
            continue
        if not a or not b:
            # "the production database" against "the database": the evidence may be of another environment or role
            if a and unclear is None and f in _SPECIFIC:
                unclear = f
            continue
        if not any(v in a for v in b):
            vague = _VAGUE.get(f)
            if vague and (vague in a or vague in b):
                unclear = unclear or f
                continue
            return _Relation("mismatch", f, 0)
        closeness += 1
        if unclear is None and any(v not in a for v in b):
            unclear = f
    # "the cache" against "the database": maybe another thing, maybe the same in other words; a person decides
    if unclear is None and c.nouns and e.nouns and not any(n in c.nouns for n in e.nouns):
        unclear = "subject"
    subject = "none"
    if c.subject and e.subject:
        shared = sum(1 for w in e.subject if w in c.subject)
        subject = "shared" if shared else "disjoint"
        closeness += shared / (len(c.subject) + len(e.subject) - shared)
    elif not c.subject and not e.subject:
        closeness += 1
    anchored = (
        subject == "shared"
        or any(n in c.names for n in e.names)
        or any(n in c.nouns for n in e.nouns)
        or any(c.facets.get(f) and e.facets.get(f) for f in QUANTITY_FACETS)
    )
    return _Relation("unclear" if unclear else "aligned", unclear, closeness, subject, bool(anchored))


def _distinguishing(c: QuantityContext, x: QuantityContext, y: QuantityContext) -> str | None:
    for f in QUANTITY_FACETS:
        if f in c.facets:
            continue
        if ",".join(x.facets.get(f, [])) != ",".join(y.facets.get(f, [])):
            return f
    if not c.subject and ",".join(x.subject) != ",".join(y.subject):
        return "subject"
    return None


def context_words(q: Quantity, facet: str) -> str:
    """What a context says a figure is of, for a reviewer: "memory", "client", "production"."""
    ctx = q.context or _EMPTY
    if facet == "subject":
        return " ".join(ctx.subject) if ctx.subject else "something not named"
    v = ctx.facets.get(facet)
    return " and ".join(v) if v else f"no {facet} named"


def compare_quantities(a: Quantity, b: Quantity) -> str:
    """equal | different | ambiguous | incomparable."""
    if a.family != b.family:
        return "incomparable"
    if a.base == b.base:
        return "equal"
    if a.scale == "si" and b.scale == "si" and a.binary == b.binary:
        return "equal"
    if a.scale == "si" and b.scale == "iec" and a.binary == b.base:
        return "ambiguous"
    if a.scale == "iec" and b.scale == "si" and a.base == b.binary:
        return "ambiguous"
    return "different"


def strip_quantities(text: str, qs: list[Quantity] | None = None) -> str:
    """The text with every quantity blanked out (what is left holds the plain numbers: versions, years, counts)."""
    out = text or ""
    for q in sorted(quantities_of(out) if qs is None else qs, key=lambda q: -q.start):
        out = f"{out[: q.start]} {out[q.end :]}"
    return out



_PLAIN_NUM = re.compile(rf"(?<![\w.,])({_NUM})", re.ASCII)


def unread_figure(q: Quantity, text: str, qs: list[Quantity] | None = None) -> bool:
    """Whether `text` writes `q`'s number outside every quantity read in it ("renewal on day 60", "the 60th day" for
    "60 days"): the figure may be there in a form not read as a quantity, so another value of its family in the text
    is no proof that the text contradicts it, only reason for a person to look (KAN-175 follow-up). Mirrors unreadFigure
    in quantities.ts."""
    m = re.search(_NUM, q.raw)
    if m is None:
        return False
    want = _dec(m.group(0))
    return any(_dec(n) == want for n in _PLAIN_NUM.findall(strip_quantities(text, qs)))


def restated(conflict: tuple[Quantity, Quantity], claim_qs: list[Quantity], text: str, qs: list[Quantity] | None = None) -> bool:
    """Whether a conflict that `match_quantities` found (the claim's figure, the text's other value) is the same figures
    in another arrangement rather than another value: the text also states the claim's figure, as a quantity or in a
    form not read as one ("day 60"), and the claim itself states the text's other value ("rotating every 90 days, with
    renewal at 60 days" against "a 90-day certificate is renewed at 60 days"). Which figure belongs to what is then for a
    person to check; it is no proof of a contradiction (KAN-175 follow-up, D11). Mirrors restated in quantities.ts."""
    c, e = conflict
    qs = quantities_of(text) if qs is None else qs
    if unread_figure(c, text, qs):
        return True
    return any(compare_quantities(c, z) == "equal" for z in qs) and any(compare_quantities(w, e) == "equal" for w in claim_qs if w is not c)


@dataclass
class QuantityMatch:
    ok: bool = True
    missing: list[Quantity] = field(default_factory=list)
    conflicts: list[tuple[Quantity, Quantity]] = field(default_factory=list)
    ambiguous: list[tuple[Quantity, Quantity]] = field(default_factory=list)
    # KAN-164: the evidence gives the figure for two things the claim does not tell apart, or for more than it names
    unclear: list[tuple[Quantity, list[Quantity], str]] = field(default_factory=list)
    # KAN-164: the equal figure stated only of something else (8 GB of storage for 8 GB of memory)
    misplaced: list[tuple[Quantity, Quantity, str]] = field(default_factory=list)
    # KAN-164: claim quantities stated by an equal figure tied to the same thing by more than a paraphrase's guess: the
    # same subject word, named thing or noun, or a facet both name ("the primary database", "per month")
    anchored: list[Quantity] = field(default_factory=list)


def match_quantities(claim: list[Quantity], evidence: list[Quantity]) -> QuantityMatch:
    """How the quantities of a claim fare against an evidence text's (KAN-164): a number supports only when it is a
    figure of the same thing. Mirrors matchQuantities in quantities.ts."""
    out = QuantityMatch()
    # An evidence figure that states one claim figure of the same named thing ("kept for 30 days" for "kept for 30 days")
    # is that figure's: it cannot also contradict another claim figure of the family ("every 6 hours").
    taken = [
        e
        for e in evidence
        if any(
            e.family == c.family
            and compare_quantities(c, e) == "equal"
            and (r := _relate(c.context or _EMPTY, e.context or _EMPTY)).kind == "aligned"
            and r.subject == "shared"
            for c in claim
        )
    ]
    for c in claim:
        cc = c.context or _EMPTY
        related = [
            (e, compare_quantities(c, e), _relate(cc, e.context or _EMPTY))
            for e in evidence
            if e.family == c.family and (not any(e is t for t in taken) or compare_quantities(c, e) == "equal")
        ]
        # Where the evidence ties a figure of this family to the claim's subject, one tied to another subject only is of
        # something else. Alone, a subject in other words (a paraphrase) is no mismatch.
        named = any(x[2].subject == "shared" for x in related)
        cands = [
            (e, r, _Relation("mismatch", "subject", 0, rel.subject)) if named and rel.kind != "mismatch" and rel.subject == "disjoint" else (e, r, rel)
            for e, r, rel in related
        ]
        usable = [x for x in cands if x[2].kind != "mismatch"]
        top = max((x[2].closeness for x in usable), default=-1)
        best = [x for x in usable if x[2].closeness == top]
        eq = [x for x in best if x[1] == "equal"]
        diff = [x for x in best if x[1] == "different"]
        eq_aligned = next((x for x in eq if x[2].kind == "aligned"), None)
        if eq_aligned is not None:
            split = next(((d, f) for d in diff if (f := _distinguishing(cc, eq_aligned[0].context or _EMPTY, d[0].context or _EMPTY))), None)
            # The equal figure is tied to nothing the claim names, while the evidence ties a word of the claim figure's
            # own (not of its sentence's opening) to another value that states another claim figure: a conflict that
            # restated() sends to a person, never a quiet support (mirrors matchQuantities).
            shadow = None
            if split is None and not eq_aligned[2].anchored and eq_aligned[2].subject == "disjoint":
                for e in evidence:
                    if not any(e is t for t in taken) or e.family != c.family or compare_quantities(c, e) != "different":
                        continue
                    ec = e.context or _EMPTY
                    opening = {*cc.topic, *ec.topic}
                    if any(w not in opening and w in ec.subject for w in cc.subject):
                        shadow = e
                        break
            if shadow is not None:
                out.ok = False
                out.missing.append(c)
                out.conflicts.append((c, shadow))
                continue
            if split is None:
                if eq_aligned[2].anchored:
                    out.anchored.append(c)
                continue
            out.ok = False
            out.missing.append(c)
            out.unclear.append((c, [eq_aligned[0], split[0][0]], split[1]))
            continue
        out.ok = False
        out.missing.append(c)
        if eq:
            out.unclear.append((c, [eq[0][0]], eq[0][2].facet or ""))
            continue
        amb = next((x for x in best if x[1] == "ambiguous"), None)
        if amb is not None:
            out.ambiguous.append((c, amb[0]))
            continue
        conflict = next((x for x in diff if x[2].kind == "aligned"), None)
        if conflict is not None:
            out.conflicts.append((c, conflict[0]))
            continue
        if diff:
            out.unclear.append((c, [diff[0][0]], diff[0][2].facet or ""))
            continue
        elsewhere = next((x for x in cands if x[1] == "equal" and x[2].kind == "mismatch"), None)
        if elsewhere is not None:
            out.misplaced.append((c, elsewhere[0], elsewhere[2].facet or ""))
    return out


# A sentence that tells the reader what to set ("Set the limit to 512 MiB", "Run 3 replicas") gives an instruction, not
# a fact: its quantities alone do not make it a claim. Shared with quantities.ts (IMPERATIVE).
IMPERATIVE = re.compile(
    r"^\s*(?:(?:then|first|next|now|finally),?\s+)?(set|use|run|create|give|allocate|configure|add|open|increase|decrease|reduce|raise|lower"
    r"|choose|pick|start|keep|make|limit|request|assign|change|update|scale|provision|reserve|expose|map|specify|enter|type|wait|leave)\b",
    re.I,
)


def quantity_claim(sentence: str) -> bool:
    """Whether a sentence states a quantity as a fact (an instruction to set one is not a claim)."""
    return bool(quantities_of(sentence)) and not IMPERATIVE.search(sentence)
