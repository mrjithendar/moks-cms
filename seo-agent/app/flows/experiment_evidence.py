"""Phase 38 (KAN-217, D-434): writing an article from a Lab cloud experiment's evidence.

The CMS puts the evidence of the experiment linked to a Calendar item in the brief (`labExperiment`, built by
src/lib/lab-experiments/article/evidence.ts). draft_topic_flow then:

* writes nothing unless that evidence is ``ready`` (finished run, verified teardown with no residual resources, a
  valid summary, unchanged source, reconciled spend); ``blocked`` and ``disabled`` stop the flow with the reason;
* gives the writer one fact per measured figure (with unit, sample count and interval), the conclusive comparisons,
  the cost projections as estimates, what could not be concluded, the scope, methodology and limitations;
* checks the draft without a model: every number must come from the evidence or the research (the existing number
  check, with the evidence added to the support text), projections must be worded as estimates, a runtime may only
  be called faster or cheaper where a measured comparison says so and with the configuration it holds for, and the
  article must have its "How we tested this", "Reproduce this experiment" and "Limitations" sections. A simulated run
  must say so;
* stores ``lab_experiment`` (experiment, run, summary, digest, mode) in the document, which the CMS checks again when
  the draft is saved and before it is published: any later change to the data, the code or the spend makes the draft
  stale.

Issues left after the last attempt are errors on a Lab-backed draft (never warnings), so the CMS holds it for a
person. Nothing here publishes: the CMS always asks for a person's approval of a Lab-backed article.
"""

from __future__ import annotations

import re
from typing import Any

from ..agents import schemas as a
from .writing import WritingIssue

REQUIRED_SECTIONS: tuple[str, ...] = ("How we tested this", "Reproduce this experiment", "Limitations")
_H2 = re.compile(r"^##\s+(.+?)\s*#*\s*$", re.M)
_SENTENCES = re.compile(r"(?<=[.!?])\s+")
_ESTIMATE = re.compile(r"\b(estimat\w*|project\w*|forecast\w*|would cost|expected cost|price list)\b", re.I)
_WINNER = re.compile(r"\b(faster|slower|quicker|cheaper|more expensive|outperform\w*|beats?|wins?|winner|better than|worse than)\b", re.I)
_RUNTIME = re.compile(r"\b(go|golang|python)\b", re.I)
_SCOPED = re.compile(r"\b\d+\s*MB\b", re.I)
_SIMULATED = re.compile(r"\bsimulat\w*\b", re.I)


def evidence_of(brief: dict[str, Any]) -> dict[str, Any] | None:
    """The experiment evidence in the brief, or None when the item is not linked to an experiment."""
    ev = brief.get("labExperiment")
    return ev if isinstance(ev, dict) and ev.get("experimentId") else None


def ready(ev: dict[str, Any] | None) -> bool:
    return bool(ev) and ev.get("status") == "ready"  # type: ignore[union-attr]


def blocked_reason(ev: dict[str, Any]) -> str:
    """Why the flow writes nothing from this evidence, for the run's problems."""
    blockers = [str(b) for b in ev.get("blockers") or [] if b]
    what = "is switched off" if ev.get("status") == "disabled" else "is not usable"
    return f"lab experiment {ev.get('experimentId')}: the evidence {what}: " + ("; ".join(blockers[:5]) or "no reason given")


def source_url(ev: dict[str, Any]) -> str:
    """The experiment's public source: its reviewed moks-lab pull request, once one exists; "" before."""
    pub = (ev.get("reproduction") or {}).get("publication") or {}
    url = str(pub.get("prUrl") or "")
    return url if url.startswith("https://") else ""


def with_experiment_source(research: dict[str, Any], ev: dict[str, Any] | None) -> dict[str, Any]:
    """The research brief with the experiment's bundle as one more source, so the writer may cite it."""
    url = source_url(ev) if ev else ""
    if not url or any(isinstance(x, dict) and str(x.get("url") or "").rstrip("/") == url.rstrip("/") for x in research.get("sources") or []):
        return research
    src = {"id": f"lab:{ev['experimentId']}", "url": url, "title": f"Lab experiment {ev['experimentId']}: code, raw data and reproduction", "publisher": "MOKS-Labs"}  # type: ignore[index]
    return {**research, "sources": [*(research.get("sources") or []), src]}


def experiment_facts(ev: dict[str, Any]) -> list[a.ResearchFact]:
    """The measured facts and the projections, as the writer's facts (measured first)."""
    url, title = source_url(ev), f"Lab experiment {ev.get('experimentId')}"
    out: list[a.ResearchFact] = []
    for f in [*(ev.get("facts") or []), *(ev.get("projections") or [])]:
        if isinstance(f, dict) and f.get("claim"):
            out.append(a.ResearchFact(claim=str(f["claim"])[:1000], evidence=str(f.get("evidence") or "")[:1500], source_url=url, source_title=title, confidence=1.0))
    return out


def experiment_notes(ev: dict[str, Any]) -> str:
    """The writer's instructions for an article built on this experiment (kept short: the notes are capped)."""
    lines = [
        f"This article reports Lab experiment {ev.get('experimentId')} ({ev.get('mode')} run). Every measured number comes "
        "from the experiment facts, with its unit and, where given, its sample count; never round a figure into a different claim.",
        "Cost per million requests is a projection: write it as an estimate (\u201cestimated\u201d, \u201cprojected\u201d), never as measured. "
        "Measured spend is only the billing total given.",
        "Call a runtime faster or cheaper only where a comparison fact says so, and say for which memory size, payload and start.",
        f"Include the sections {', '.join(f'“## {h}”' for h in REQUIRED_SECTIONS)}: the methodology and scope, how to run the "
        "published bundle again, and the limitations and inconclusive results below.",
    ]
    if ev.get("mode") == "simulated":
        lines.append("These results come from a simulated fixture run: say so plainly in the introduction and in How we tested this.")
    if ev.get("scope"):
        lines.append("Scope: " + " ".join(str(x) for x in ev["scope"][:6]))
    if ev.get("methodology"):
        lines.append("Methodology: " + " ".join(str(x) for x in ev["methodology"][:8]))
    if ev.get("inconclusive"):
        lines.append("Inconclusive (report as such, never as a difference): " + "; ".join(str(x) for x in ev["inconclusive"][:8]))
    if ev.get("limitations"):
        lines.append("Limitations: " + "; ".join(str(x) for x in ev["limitations"][:8]))
    cmd = str((ev.get("reproduction") or {}).get("command") or "")
    if cmd:
        lines.append(f"Reproduction: {cmd}")
    charts = [c for c in ev.get("charts") or [] if isinstance(c, dict)]
    if charts:
        lines.append("Approved charts the editor can place (refer to them by caption): " + "; ".join(str(c.get("caption") or "")[:200] for c in charts[:6]))
    return "\n".join(lines)


def experiment_support(ev: dict[str, Any]) -> str:
    """The text an article may take its numbers from, besides the research."""
    parts: list[str] = []
    for f in [*(ev.get("facts") or []), *(ev.get("projections") or [])]:
        if isinstance(f, dict):
            parts += [str(f.get("claim") or ""), str(f.get("evidence") or "")]
    parts += [str(x) for x in [*(ev.get("scope") or []), *(ev.get("inconclusive") or []), *(ev.get("methodology") or []), *(ev.get("limitations") or [])]]
    return "\n".join(parts)


def _numbers(text: str) -> set[str]:
    out = set()
    for n in re.findall(r"\d[\d,]*(?:\.\d+)?", text or ""):
        n = n.replace(",", "")
        out.add(n.rstrip("0").rstrip(".") if "." in n else n)
    return out


def _prose(body: str) -> list[str]:
    text = re.sub(r"(```|~~~)[\s\S]*?\1", " ", body or "")
    sentences: list[str] = []
    for para in re.split(r"\n\s*\n", text):
        if para.lstrip().startswith("#"):
            continue
        sentences += [s.strip() for s in _SENTENCES.split(" ".join(para.split())) if s.strip()]
    return sentences


def experiment_issues(body: str, ev: dict[str, Any], *, whole: bool = True) -> list[WritingIssue]:
    """The draft's problems with the experiment evidence (no model). All are worth another attempt. A section rewrite
    (`whole` False) is not asked for the required sections."""
    issues: list[WritingIssue] = []
    headings = {h.strip().lower() for h in _H2.findall(body or "")}
    for h in REQUIRED_SECTIONS if whole else ():
        if h.lower() not in headings:
            issues.append(WritingIssue("lab_section", "evidence", f"The article needs a “## {h}” section (Lab-backed articles always show it)", h, True))
    sentences = _prose(body)
    measured = _numbers(" ".join(str(f.get("claim") or "") + " " + str(f.get("evidence") or "") for f in ev.get("facts") or [] if isinstance(f, dict)))
    projected = set()
    for p in ev.get("projections") or []:
        if isinstance(p, dict):
            m = re.search(r"about ([\d.]+) USD per million", str(p.get("claim") or ""))
            if m:
                projected |= _numbers(m.group(1))
    projected -= measured
    for s in sentences:
        if projected & _numbers(s) and not _ESTIMATE.search(s):
            issues.append(WritingIssue("lab_projection", "evidence", f"A cost projection written as if it were measured; say it is an estimate: “{s[:300]}”", s[:300], True))
    conclusive = [f for f in ev.get("facts") or [] if isinstance(f, dict) and ":cmp-" in str(f.get("ref") or "")]
    for s in sentences:
        if not (_WINNER.search(s) and _RUNTIME.search(s)):
            continue
        if not conclusive:
            issues.append(WritingIssue("lab_comparison", "evidence", f"No measured comparison supports a winner; report the difference as inconclusive: “{s[:300]}”", s[:300], True))
        elif not _SCOPED.search(s):
            issues.append(WritingIssue("lab_comparison", "evidence", f"A comparison without the configuration it was measured at (memory size, payload, start); scope it: “{s[:300]}”", s[:300], True))
    if ev.get("mode") == "simulated" and not _SIMULATED.search(body or ""):
        issues.append(WritingIssue("lab_simulated", "evidence", "The results come from a simulated run; say so in the article", "", True))
    return issues


def draft_reference(ev: dict[str, Any]) -> dict[str, Any]:
    """What the document keeps so the CMS can tell whether the evidence it was written from still holds."""
    return {"experimentId": ev.get("experimentId"), "runId": ev.get("runId"), "summaryId": ev.get("summaryId"), "digest": ev.get("digest"), "mode": ev.get("mode")}


def lab_flags(flags: list[dict[str, str]]) -> list[dict[str, str]]:
    """On a Lab-backed draft the evidence checks left after the last attempt block it (severity error)."""
    return [{**f, "severity": "error"} if f.get("kind") == "unsupported" or str(f.get("check") or "").startswith("writing:lab_") else f for f in flags]
