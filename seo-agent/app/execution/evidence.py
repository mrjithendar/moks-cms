"""Recorded command output (D-202, KAN-47): no output block in a draft without a recording.

The "CI/CD Tools for Kubernetes" draft (2026-12-07) showed `kubectl -n runners get autoscalingrunnerset` output the
writer wrote from memory: the scale set's name was wrong and the lab could not have recorded it. Only the fact-check
model caught it, at the end of the pipeline.

Every lab run of a drafting flow is now an evidence entry: the writer's `capture_output` tool (app/tools) and every
`verify="…"` block lab_verify runs. The entries go into the draft's document as `lab_evidence`. The writer copies output
into a fence that names its entry (```` ```output evidence="ev_…" ````), and `output_provenance` checks every output
block of the article deterministically, before the fact-check model reads it: a block with no entry, or with a line its
entry does not have, is an error flag. Output quoted from an official page names it instead (`source="https://…"`, one
of the draft's sources).
"""

from __future__ import annotations

import hashlib
import re
from collections.abc import Awaitable, Callable, Iterable
from contextvars import ContextVar
from datetime import UTC, datetime
from typing import Any

# The longest lab command (one block, or a session's blocks sent as one run), owner 2026-12-14 (was 2,000).
LAB_COMMAND_MAX = 8000

# Set by a drafting flow around its writer's run (app/flows/draft_topic.py); ToolContext keeps both when it is built, so
# capture_output records into this run's list and asks this run's lab. None: the tool refuses (no lab for this run).
EVIDENCE_SINK: ContextVar[list[dict[str, Any]] | None] = ContextVar("evidence_sink", default=None)
LAB_CAPTURE: ContextVar[Callable[[str, str], Awaitable[dict[str, Any]]] | None] = ContextVar("lab_capture", default=None)

FENCE_RE = re.compile(
    r"^(?P<indent>[ \t]*)(?P<fence>`{3,}|~{3,})(?P<lang>[A-Za-z0-9_+-]*)(?P<attrs>[^\n]*)\n(?P<code>[\s\S]*?)^(?P=indent)(?P=fence)[ \t]*$",
    re.M,
)
EVIDENCE_ATTR_RE = re.compile(r'\bevidence\s*=\s*"(?P<val>[^"]*)"')
SOURCE_ATTR_RE = re.compile(r'\bsource\s*=\s*"(?P<val>[^"]*)"')
VERIFY_ATTR_RE = re.compile(r'\bverify\s*=\s*"')

SHELL_LANGS = frozenset({"bash", "sh", "shell", "zsh"})
# A fence in one of these is output by its language.
OUTPUT_LANGS = frozenset({"output", "console", "shell-session", "terminal"})
# A fence in one of these right after a shell block (blank lines between at most) is that command's output.
PLAIN_LANGS = frozenset({"", "text", "plaintext", "txt"})
ELISION = frozenset({"...", "…", "[...]", "[…]"})
# The most of a lab run's output a recording keeps: the lab manager's own caps (execution/lab.py), reused by the
# per-block transcript (KAN-127) so no new size is set.
STDOUT_MAX = 12_000
STDERR_MAX = 4_000


def evidence_entry(*, via: str, mode: str, command: str, result: dict[str, Any], run_id: str | None) -> dict[str, Any]:
    """One recording: what ran, where, its exit code and its (already redacted) output, with a stable id."""
    captured_at = datetime.now(UTC).isoformat(timespec="seconds")
    stdout = str(result.get("stdout") or "")
    stderr = str(result.get("stderr") or "")
    digest = hashlib.sha256(f"{mode}\0{command}\0{stdout}\0{stderr}\0{captured_at}".encode()).hexdigest()[:12]
    return {
        "id": f"ev_{digest}",
        "via": via,
        "mode": mode,
        "command": command[:LAB_COMMAND_MAX],
        "exit_code": int(result.get("exit_code", 1)),
        "stdout": stdout[:STDOUT_MAX],
        "stderr": stderr[:STDERR_MAX],
        "captured_at": captured_at,
        "run_id": run_id,
    }


def _lines(text: str) -> list[str]:
    return [ln.rstrip() for ln in (text or "").replace("\r\n", "\n").split("\n")]


def _content_lines(text: str) -> list[str]:
    lines = _lines(text)
    while lines and not lines[0].strip():
        lines.pop(0)
    while lines and not lines[-1].strip():
        lines.pop()
    return lines


def _without_prompt(lines: list[str], command: str) -> list[str]:
    """A block may start with the command it shows (`$ kubectl get pods`): those lines are not output."""
    cmd = [ln.strip() for ln in _lines(command) if ln.strip()]
    i = 0
    while i < len(lines) and lines[i].lstrip().startswith("$ ") and i < len(cmd) and lines[i].lstrip()[2:].strip() == cmd[i]:
        i += 1
    return lines[i:]


def matches_recording(block: str, entry: dict[str, Any]) -> str | None:
    """None when every line of `block` is in the recording, in its order (lines may be left out, marked "..." or not;
    none may be added or changed); otherwise the first line that is not."""
    recorded = _content_lines(str(entry.get("stdout") or "")) + _content_lines(str(entry.get("stderr") or ""))
    pos = 0
    for line in _without_prompt(_content_lines(block), str(entry.get("command") or "")):
        if not line.strip() or line.strip() in ELISION:
            continue
        while pos < len(recorded) and recorded[pos] != line:
            pos += 1
        if pos >= len(recorded):
            return line
        pos += 1
    return None


def _prompt_with_output(code: str) -> bool:
    """A shell block that shows a prompt line (`$ cmd`) and then lines that are not commands: command and output."""
    lines = [ln for ln in _content_lines(code)]
    seen_prompt = False
    for ln in lines:
        s = ln.strip()
        if s.startswith("$ "):
            seen_prompt = True
        elif seen_prompt and s and not s.startswith("#"):
            return True
    return False


def output_blocks(body: str) -> list[dict[str, Any]]:
    """The fences of `body` that show command output (language output/console/…, a shell block with a prompt and its
    output, a plain block right after a shell block, or any fence that names evidence)."""
    out: list[dict[str, Any]] = []
    prev_end, prev_shell = -1, False
    for m in FENCE_RE.finditer(body or ""):
        lang = (m.group("lang") or "").lower()
        attrs = m.group("attrs") or ""
        code = m.group("code") or ""
        right_after_shell = prev_shell and not body[prev_end : m.start()].strip()
        is_output = not VERIFY_ATTR_RE.search(attrs) and (
            bool(EVIDENCE_ATTR_RE.search(attrs))
            or lang in OUTPUT_LANGS
            or (lang in SHELL_LANGS and _prompt_with_output(code))
            or (lang in PLAIN_LANGS and right_after_shell)
        )
        if is_output and _content_lines(code):
            ev = EVIDENCE_ATTR_RE.search(attrs)
            src = SOURCE_ATTR_RE.search(attrs)
            out.append({"code": code, "lang": lang, "evidence": ev.group("val").strip() if ev else "", "source": src.group("val").strip() if src else "", "first_line": _content_lines(code)[0].strip()[:200]})
        prev_end, prev_shell = m.end(), lang in SHELL_LANGS or lang in OUTPUT_LANGS
    return out


def output_provenance(body: str, evidence: Iterable[dict[str, Any]], source_urls: Iterable[str], *, exempt: str = "") -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Error flags for output blocks that no recording backs, and counts for the run log.

    `exempt` is text a person wrote (the current post, for a revision): a block found in it verbatim is theirs, not the
    writer's, and is not checked."""
    evidence = [e for e in evidence if isinstance(e, dict)]
    by_id = {str(e.get("id")): e for e in evidence if e.get("id")}
    # KAN-125: an expected-output block (expect="exact|ellipsis") the lab compared with its block's run. A mismatch is
    # the lab's warning flag, so it is not an error here too.
    asserted = {str(e["expected_output"]).strip() for e in evidence if str(e.get("expected_output") or "").strip()}
    sources = {u.rstrip("/") for u in source_urls if u}
    flags: list[dict[str, Any]] = []
    counts = {"output_blocks": 0, "recorded": 0, "quoted": 0, "exempt": 0, "unrecorded": 0, "differs": 0, "asserted": 0}
    for b in output_blocks(body):
        counts["output_blocks"] += 1
        if exempt and b["code"].strip() and b["code"].strip() in exempt:
            counts["exempt"] += 1
            continue
        if b["code"].strip() in asserted:
            counts["asserted"] += 1
            continue
        if b["source"] and b["source"].rstrip("/") in sources:
            counts["quoted"] += 1
            continue
        entry = by_id.get(b["evidence"]) if b["evidence"] else None
        if entry is None:
            counts["unrecorded"] += 1
            why = f'it names evidence "{b["evidence"][:40]}", which this draft has no recording of' if b["evidence"] else "it names no recording"
            flags.append({"claim": b["first_line"] or "output block", "reason": f"Unrecorded output: {why}. Output may only be copied from a lab recording (capture_output) or quoted from a source page; replace it with recorded output or remove it (D-202).", "severity": "error", "code": "unrecorded_output"})
            continue
        bad = matches_recording(b["code"], entry)
        if bad is not None:
            counts["differs"] += 1
            flags.append({"claim": b["first_line"] or "output block", "reason": f"Output differs from its recording ({entry['id']}, `{str(entry.get('command') or '')[:120]}`): the line “{bad[:160]}” is not in it. Copy the recorded lines exactly (D-202).", "severity": "error", "code": "output_differs"})
            continue
        counts["recorded"] += 1
    return flags, counts
