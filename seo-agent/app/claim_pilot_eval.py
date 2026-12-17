"""Claim-verification pilot evaluation (KAN-238, D-445): the baseline and the pilot on the same reviewed sample.

The reviewed sample is a JSON file an editor fills in for each draft of the pilot (docs/seo/CLAIM_VERIFICATION_PILOT.md
"Evaluation"): every claim of the draft with the editor's own label, what the baseline said about it and what the pilot
said about it.

    {"drafts": [{"draft_id": "…", "revision": "sha256:…",
                 "baseline": {"latency_ms": 0, "cost_usd": 0.0},
                 "pilot": {"status": "complete", "latency_ms": 41000, "cost_usd": 0.012},
                 "claims": [{"text": "…", "label": "supported" | "contradicted" | "unsupported",
                             "baseline": {"flagged": false, "cited": true},
                             "pilot": {"verdict": "supported" | "contradicted" | "insufficient_evidence",
                                       "cited": true, "citation_ok": true}}]}]}

The baseline is what the editor had before the pilot: draft_topic_flow's verify step (the Lab, link and provenance
checks and the research brief's cited sources). `flagged` means the baseline raised a fact-check flag on the claim;
`cited` means the claim already rested on a cited source. For the pilot, `citation_ok` is the editor's judgment that
the passages the verifier cited really support (or contradict) the claim.

Nothing here calls a model or the network: it reads the file and prints a Markdown report.

    uv run python -m app.claim_pilot_eval sample.json > report.md
"""

from __future__ import annotations

import json
import math
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

LABELS = ("supported", "contradicted", "unsupported")
MIN_DRAFTS = 10  # below this the report says the sample is too small to decide


@dataclass
class Side:
    """One system's numbers over the sample."""

    claims: int = 0
    citation_support: float | None = None  # supported claims (editor's label) the system backed with a valid citation
    contradictions: int = 0  # claims the editor labeled contradicted
    missed_contradictions: int = 0  # of those, the ones the system did not catch
    latency_p50_ms: float | None = None
    latency_p95_ms: float | None = None
    cost_usd: float = 0.0
    failures: int = 0  # drafts the system did not answer for (pilot: unavailable, timeout, disabled, error)


@dataclass
class Report:
    drafts: int
    claims: int
    baseline: Side
    pilot: Side
    recommendation: str
    reasons: list[str] = field(default_factory=list)
    limitations: list[str] = field(default_factory=list)


def _pct(values: list[float], q: float) -> float | None:
    if not values:
        return None
    s = sorted(values)
    i = max(0, min(len(s) - 1, math.ceil(q * len(s)) - 1))
    return float(s[i])


def _num(v: Any) -> float:
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else 0.0


def evaluate(sample: dict[str, Any]) -> Report:
    drafts = [d for d in sample.get("drafts") or [] if isinstance(d, dict)]
    base, pilot = Side(), Side()
    base_lat: list[float] = []
    pilot_lat: list[float] = []
    supported = base_backed = pilot_backed = 0
    claims_total = 0
    for d in drafts:
        b, p = d.get("baseline") or {}, d.get("pilot") or {}
        base_lat.append(_num(b.get("latency_ms")))
        base.cost_usd += _num(b.get("cost_usd"))
        pilot.cost_usd += _num(p.get("cost_usd"))
        pilot_answered = p.get("status") in ("complete", "partial")
        if pilot_answered:
            pilot_lat.append(_num(p.get("latency_ms")))
        else:
            pilot.failures += 1
        for c in d.get("claims") or []:
            if not isinstance(c, dict) or c.get("label") not in LABELS:
                continue
            claims_total += 1
            cb, cp = c.get("baseline") or {}, c.get("pilot") or {}
            if c["label"] == "supported":
                supported += 1
                base_backed += bool(cb.get("cited")) and not cb.get("flagged")
                pilot_backed += pilot_answered and cp.get("verdict") == "supported" and bool(cp.get("cited")) and bool(cp.get("citation_ok"))
            elif c["label"] == "contradicted":
                base.contradictions += 1
                pilot.contradictions += 1
                base.missed_contradictions += not cb.get("flagged")
                pilot.missed_contradictions += not (pilot_answered and cp.get("verdict") == "contradicted")
    base.claims = pilot.claims = claims_total
    if supported:
        base.citation_support = base_backed / supported
        pilot.citation_support = pilot_backed / supported
    base.latency_p50_ms, base.latency_p95_ms = _pct(base_lat, 0.5), _pct(base_lat, 0.95)
    pilot.latency_p50_ms, pilot.latency_p95_ms = _pct(pilot_lat, 0.5), _pct(pilot_lat, 0.95)
    base.cost_usd, pilot.cost_usd = round(base.cost_usd, 6), round(pilot.cost_usd, 6)
    rec, reasons, limits = recommend(len(drafts), claims_total, base, pilot)
    return Report(len(drafts), claims_total, base, pilot, rec, reasons, limits)


def recommend(drafts: int, claims: int, base: Side, pilot: Side) -> tuple[str, list[str], list[str]]:
    """adopt | extend the pilot | do not adopt, with the reasons and the sample's limitations."""
    limits = ["The editor's labels are the reference; one editor's judgment is not a second opinion.", "The sample is the drafts opted in during the pilot, not a random sample of all drafts."]
    if drafts < MIN_DRAFTS:
        limits.insert(0, f"Only {drafts} reviewed draft(s): fewer than {MIN_DRAFTS}, too few to decide.")
        return "extend the pilot", [f"The sample has {drafts} draft(s) and {claims} claim(s); review at least {MIN_DRAFTS} drafts before deciding."], limits
    reasons: list[str] = []
    better_support = (pilot.citation_support or 0) >= (base.citation_support or 0)
    fewer_missed = pilot.missed_contradictions <= base.missed_contradictions
    failure_rate = pilot.failures / drafts
    reasons.append(f"Citation support: pilot {_fmt_pct(pilot.citation_support)} vs baseline {_fmt_pct(base.citation_support)}.")
    reasons.append(f"Missed contradictions: pilot {pilot.missed_contradictions} vs baseline {base.missed_contradictions} of {base.contradictions}.")
    reasons.append(f"The verifier did not answer for {pilot.failures} of {drafts} drafts.")
    if failure_rate > 0.2:
        return "do not adopt", [*reasons, "More than 1 in 5 drafts had no answer from the verifier."], limits
    if better_support and fewer_missed and (pilot.missed_contradictions < base.missed_contradictions or (pilot.citation_support or 0) > (base.citation_support or 0)):
        return "adopt", reasons, limits
    if not better_support and not fewer_missed:
        return "do not adopt", reasons, limits
    return "extend the pilot", [*reasons, "The pilot is better on one measure and not the other."], limits


def _fmt_pct(v: float | None) -> str:
    return "n/a" if v is None else f"{v * 100:.0f}%"


def _fmt_ms(v: float | None) -> str:
    return "n/a" if v is None else f"{v / 1000:.1f} s"


def markdown(r: Report) -> str:
    rows = [
        ("Citation support (supported claims backed by a valid citation)", _fmt_pct(r.baseline.citation_support), _fmt_pct(r.pilot.citation_support)),
        ("Missed contradictions", f"{r.baseline.missed_contradictions} of {r.baseline.contradictions}", f"{r.pilot.missed_contradictions} of {r.pilot.contradictions}"),
        ("Latency p50 / p95 per draft", f"{_fmt_ms(r.baseline.latency_p50_ms)} / {_fmt_ms(r.baseline.latency_p95_ms)}", f"{_fmt_ms(r.pilot.latency_p50_ms)} / {_fmt_ms(r.pilot.latency_p95_ms)}"),
        ("LiteLLM cost (whole sample)", f"${r.baseline.cost_usd:.4f}", f"${r.pilot.cost_usd:.4f}"),
        ("Drafts with no answer", f"{r.baseline.failures}", f"{r.pilot.failures}"),
    ]
    out = ["## Claim verification pilot: baseline vs pilot", "", f"Sample: {r.drafts} reviewed drafts, {r.claims} labeled claims.", "", "| Measure | Baseline | Pilot |", "|---|---|---|"]
    out += [f"| {a} | {b} | {c} |" for a, b, c in rows]
    out += ["", f"**Recommendation: {r.recommendation}.**", ""]
    out += [f"- {x}" for x in r.reasons]
    out += ["", "Limitations:", ""]
    out += [f"- {x}" for x in r.limitations]
    return "\n".join(out) + "\n"


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if len(args) != 1:
        print("usage: python -m app.claim_pilot_eval <reviewed-sample.json>", file=sys.stderr)
        return 2
    sample = json.loads(Path(args[0]).read_text(encoding="utf-8"))
    sys.stdout.write(markdown(evaluate(sample)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
