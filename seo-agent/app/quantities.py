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
from dataclasses import dataclass, field
from fractions import Fraction

__all__ = ["IMPERATIVE", "Quantity", "QuantityMatch", "compare_quantities", "match_quantities", "quantities_of", "quantity_claim", "strip_quantities"]


@dataclass(frozen=True)
class _Unit:
    family: str
    factor: int
    scale: str  # si | iec | exact
    binary: int | None = None
    dim: str | None = None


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
_GENERIC = re.compile(rf"(?<![\w.,])({_NUM})(\s?)({_UNIT_ALT})(?!\w)", _FLAGS)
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
    return sorted(out, key=lambda q: q.start)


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


@dataclass
class QuantityMatch:
    ok: bool = True
    missing: list[Quantity] = field(default_factory=list)
    conflicts: list[tuple[Quantity, Quantity]] = field(default_factory=list)
    ambiguous: list[tuple[Quantity, Quantity]] = field(default_factory=list)


def match_quantities(claim: list[Quantity], evidence: list[Quantity]) -> QuantityMatch:
    """How the quantities of a claim fare against an evidence text's."""
    out = QuantityMatch()
    for c in claim:
        results = [(e, compare_quantities(c, e)) for e in evidence]
        if any(r == "equal" for _, r in results):
            continue
        out.ok = False
        out.missing.append(c)
        amb = next((e for e, r in results if r == "ambiguous"), None)
        if amb is not None:
            out.ambiguous.append((c, amb))
            continue
        diff = next((e for e, r in results if r == "different"), None)
        if diff is not None:
            out.conflicts.append((c, diff))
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
