"""Research sufficiency gate (D-152): the Editorial crew writes only when its research is enough.

A guardrail on the research task (CrewAI `guardrail`) checks the researcher's notes before the writer starts:
- the notes are not empty;
- enough independent sources were read: distinct hosts of the official pages the researcher fetched, plus, for
  time-sensitive news, the distinct publishers in the brief's sources (outlets that reported the story). The minimum
  is the owner's (Settings → Editorial calendar → Research checks; the brief carries it as `researchRules`). Without
  one, an evergreen article has no source minimum (as before; the reviewer flags unsourced claims), and time-sensitive
  news still needs at least one source: breaking news is never written from nothing.
An article built on the author's own first-hand notes, or a revision of an existing draft, is not held to the minimum
(the author's experience is its source). When the check fails the researcher gets one more try with the reason; if it
still fails, the crew stops before writing and the run reports RESEARCH_INSUFFICIENT, which the web app shows as
"Research failed" on the calendar with what was missing. Nothing unsupported is written.
"""

from __future__ import annotations

from typing import Any
from urllib.parse import urlsplit

GATE_MARKER = "RESEARCH_INSUFFICIENT"
# One more research attempt after a failed check (each costs a researcher turn).
GATE_RETRIES = 1


def host(url: str) -> str:
    h = (urlsplit(url).hostname or "").lower()
    return h[4:] if h.startswith("www.") else h


def is_time_sensitive(brief: dict[str, Any]) -> bool:
    return brief.get("collection") == "news" or brief.get("intent") == "news"


def minimum(brief: dict[str, Any]) -> int:
    rules = brief.get("researchRules") or {}
    base = rules.get("minSources")
    news = rules.get("minSourcesNews")
    n = news if is_time_sensitive(brief) and isinstance(news, int) else base
    if isinstance(n, int) and n > 0:
        return int(n)
    return 1 if is_time_sensitive(brief) else 0


def exempt(brief: dict[str, Any]) -> bool:
    return bool(str(brief.get("authorNotes") or "").strip()) or bool(brief.get("currentDraft"))


def independent_sources(fetched: list[str], brief: dict[str, Any]) -> list[str]:
    hosts = {host(u) for u in fetched if u.startswith("http")}
    if is_time_sensitive(brief):
        for s in brief.get("sources") or []:
            if isinstance(s, dict) and str(s.get("url") or "").startswith("https://"):
                hosts.add(host(str(s["url"])))
    return sorted(h for h in hosts if h)


def check_research(notes: str, fetched: list[str], brief: dict[str, Any]) -> tuple[bool, str]:
    """(ok, reason). The reason starts with GATE_MARKER when the research is not enough."""
    if not (notes or "").strip():
        return False, f"{GATE_MARKER}: the research notes are empty."
    if exempt(brief):
        return True, "first-hand article or revision: no source minimum"
    need = minimum(brief)
    got = independent_sources(fetched, brief)
    if len(got) >= need:
        return True, f"{len(got)} independent source(s): {', '.join(got[:8])}"
    what = "for time-sensitive news " if is_time_sensitive(brief) else ""
    return False, (
        f"{GATE_MARKER}: {len(got)} independent source(s) read ({', '.join(got[:8]) or 'none'}); at least {need} are needed {what}"
        "before writing. Fetch the official documentation, release notes or announcement for the topic with fetch_allowlisted_docs "
        "(only allowlisted hosts), and report each fact with its source URL and date."
    )


def make_guardrail(fetched: list[str], brief: dict[str, Any]):
    """The research task's guardrail: CrewAI calls it with the TaskOutput; (False, reason) makes the researcher retry."""

    # No return annotation: CrewAI accepts only the exact `Tuple[bool, Any]` and this module's annotations are strings.
    def guardrail(output: Any):
        from .. import metrics

        ok, reason = check_research(str(getattr(output, "raw", "") or ""), fetched, brief)
        metrics.EDITORIAL_RESEARCH_GATE.labels(result=("exempt" if exempt(brief) else "passed") if ok else "insufficient").inc()
        return (True, output) if ok else (False, reason)

    return guardrail
