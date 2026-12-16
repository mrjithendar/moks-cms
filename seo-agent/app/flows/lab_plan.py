"""One planner for every Lab verification a CrewAI flow asks for (Phase 23, KAN-196, D-409).

draft_topic_flow (marked blocks), the writer's capture_output tool, the Git import check (add_images_to_draft_flow) and
reverify_published_flow all reach the Lab through LabVerification (lab_verify.py): `_verify_in_lab` for blocks and
`_lab_capture` / `_call_lab_manager` for single commands. This module adds what they share and did not have:

- `plan_blocks`: one plan per check, whatever the source: the target (the dedicated Lab worker, D-405), each block's
  mode, the approved recipe it matches (the Lab's tool list plus the shell's base commands; Phase 21's recipe registry
  when it exists), what is unsupported and why, and the run budget. The plan is recorded with the step; it does not
  change what runs (the Lab still decides, and reports a missing tool as such).
- `writer_feedback`: the real Lab results of the blocks that failed, for the writer's next attempt: the exit code and
  the Lab's own (already redacted) output, cut short. Nothing is invented: a block with no recorded exit code gives no
  feedback. Bounded: at most MAX_FEEDBACK lines, and none once the flow's attempts are used up.
- `invalidate_changed`: verification records whose command is no longer in the draft are no longer passes, so a draft
  changed after the Lab ran is verified again before QA (and an old pass never survives a run where the Lab was down).
- `countersign_runs`: sends each run's signed evidence (v3, D-408) to the CMS once, with the captures it names, and
  puts the countersigned row's id on the run's results, so the records point at it.
- `accept_result`: a result signed for another draft revision (stale) is not used.

Editorial automation stays as the owner set it: nothing here publishes, schedules, approves, changes a queued job or a
setting, or starts find_content_topics_flow. The only web call is the evidence countersign.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import logging
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Any, Literal

from ..execution.lab_tools import commands_in
from ..execution.verification_record import checksum

SOURCES = ("draft", "capture_output", "git_import", "reverify")
# The flow behind each source (the capture_output tool runs inside draft_topic_flow).
FLOW_SOURCES: dict[str, str] = {"draft_topic_flow": "draft", "add_images_to_draft_flow": "git_import", "reverify_published_flow": "reverify"}
Source = Literal["draft", "capture_output", "git_import", "reverify"]
# D-405: every Lab Job is scheduled on the dedicated worker; routing itself is Phase 20 (KAN-193).
TARGET = "linux-lab"
MAX_FEEDBACK = 5
FEEDBACK_CHARS = 400

# Commands every Lab image has without a recipe: bash builtins and coreutils.
BASE_COMMANDS = frozenset(
    "echo printf cat ls cd pwd test true false mkdir rmdir rm cp mv touch ln chmod chown stat du df grep egrep fgrep sed awk head tail "
    "sort uniq wc cut tr tee find xargs basename dirname diff cmp seq yes read source . [ export set unset env which command type "
    "sleep date id whoami uname mktemp realpath readlink base64 sha256sum md5sum tar gzip gunzip zcat sh bash exit return trap wait "
    "kill nproc expr printenv timeout nohup".split()
)


@dataclass(frozen=True)
class Budget:
    """How much Lab work one check may use: runs (SEO_LAB_MAX_COMMANDS) and writer corrections (the flow's attempts)."""

    max_runs: int
    max_corrections: int


def approved_recipes(catalogue: Any) -> dict[str, str]:
    """Command name → approved recipe id. Phase 21's registry (execution/lab_recipes.py) when it is there; until then
    each tool on the Lab's own tool list (app/data/lab_tools.toml) is its recipe, and the base commands need none."""
    try:  # Phase 21 (KAN-194) adds pinned recipes; use them when present.
        from ..execution import lab_recipes  # type: ignore[attr-defined]

        reg = getattr(lab_recipes, "command_recipes", None)
        if callable(reg):
            got = reg()
            if isinstance(got, Mapping) and got:
                return {str(k): str(v) for k, v in got.items()}
    except ImportError:
        pass
    out: dict[str, str] = {}
    for t in getattr(catalogue, "tools", ()) or ():
        out[str(t.name)] = f"tool:{t.name}@{t.version}"
        for p in getattr(t, "provides", ()) or ():
            out.setdefault(str(p), f"tool:{t.name}@{t.version}")
    return out


def plan_blocks(blocks: Iterable[Any], *, source: Source, revision_id: str, catalogue: Any, budget: Budget) -> dict[str, Any]:
    """The plan for one check: per block its action (run, skip, unsupported, over_budget), recipe and reason."""
    if source not in SOURCES:
        raise ValueError(f"unknown Lab verification source {source!r}")
    recipes = approved_recipes(catalogue)
    steps: list[dict[str, Any]] = []
    runs = 0
    for blk in blocks:
        mk = getattr(blk, "markers", None)
        mode = str(getattr(blk, "mode", "") or "sandbox")
        step: dict[str, Any] = {"block": int(getattr(blk, "index", 0)), "mode": mode, "recipe": None, "action": "run", "reason": ""}
        if mk is not None and getattr(mk, "skip", False):
            step.update(action="skip", reason='lab="skip"')
        elif mode == "k3s-ro":
            step.update(recipe="k3s-ro:read-only", reason="allowlisted read-only cluster commands")
        else:
            names = commands_in(str(getattr(blk, "command", "") or ""))
            missing = [n for n in names if n not in BASE_COMMANDS and n not in recipes]
            used = sorted({recipes[n] for n in names if n in recipes})
            step["recipe"] = ",".join(used) or "base"
            if missing:
                step.update(action="unsupported", reason=f"no approved recipe for {', '.join(missing[:5])}")
        if step["action"] == "run":
            if runs >= budget.max_runs:
                step.update(action="over_budget", reason=f"over the run budget ({budget.max_runs})")
            else:
                runs += 1
        steps.append(step)
    return {
        "source": source,
        "target": TARGET,
        "revision_id": revision_id or None,
        "budget": {"max_runs": budget.max_runs, "max_corrections": budget.max_corrections},
        "runs": runs,
        "unsupported": sum(1 for x in steps if x["action"] == "unsupported"),
        "over_budget": sum(1 for x in steps if x["action"] == "over_budget"),
        "steps": steps,
    }


def accept_result(result: Mapping[str, Any], revision_id: str) -> bool:
    """A Lab result may be used for this revision: its signed evidence (if any) names this revision or none."""
    ev = result.get("evidence")
    if not isinstance(ev, Mapping):
        return True
    subject = ev.get("subject") if isinstance(ev.get("subject"), Mapping) else {}
    signed_for = str((subject or {}).get("revision_id") or "")
    return not signed_for or not revision_id or signed_for == revision_id


def writer_feedback(transcript: Iterable[Mapping[str, Any]], *, attempt: int, max_attempts: int) -> list[str]:
    """The Lab's real results for the blocks that failed, for the writer's next attempt (none once attempts are used
    up). Each line is the block's first command line, its exit code and the Lab's own redacted output, cut short."""
    if attempt >= max_attempts:
        return []
    out: list[str] = []
    for t in transcript:
        if t.get("outcome") not in ("failed", "output_mismatch") or not isinstance(t.get("exit_code"), int):
            continue
        first = next((ln.strip() for ln in str(t.get("command") or "").splitlines() if ln.strip() and not ln.strip().startswith("# lab:")), "")
        got = (str(t.get("stderr") or "").strip() or str(t.get("stdout") or "").strip())[:FEEDBACK_CHARS]
        what = "printed something other than its expected output" if t.get("outcome") == "output_mismatch" else f"exited {t['exit_code']}"
        out.append(f"Lab result for block {t.get('block')} (`{first[:120]}`): it {what}" + (f"; the Lab printed: {got}" if got else "; it printed nothing") + ". Fix the command or its explanation; do not change the expected result to match.")
        if len(out) >= MAX_FEEDBACK:
            break
    return out


def _shown(command: str) -> str:
    return "\n".join(ln.strip() for ln in str(command or "").splitlines() if ln.strip() and not ln.strip().startswith("# lab:"))


def invalidate_changed(records: Any, body: str) -> list[dict[str, Any]]:
    """Records whose command is no longer in `body` stop being passes: outcome needs_human_verification, a reason that
    says to verify again before QA, and a new checksum. Others are returned as they are."""
    text = "\n".join(ln.strip() for ln in str(body or "").splitlines())
    out: list[dict[str, Any]] = []
    for r in records if isinstance(records, list) else []:
        if not isinstance(r, dict):
            continue
        rec = dict(r)
        if rec.get("outcome") == "passed" and _shown(str(rec.get("command") or "")) not in text:
            rec.update({"outcome": "needs_human_verification", "reason": "the draft changed since the Lab verified this block; verify it again before QA"})
            rec.pop("checksum", None)
            rec["checksum"] = checksum(rec)
        out.append(rec)
    return out


async def countersign_runs(web: Any, draft_id: str, results: Iterable[Mapping[str, Any]], logger: logging.Logger) -> dict[str, int]:
    """Send each run's signed evidence to the CMS once (a session's blocks share one) with the captures its blocks
    stored, and put the countersigned row's id on every result that carries it (`evidence_id`). A refusal or an
    unreachable CMS leaves the results without one: their records then show the v2 attestation's level, never more."""
    groups: dict[int, tuple[Mapping[str, Any], list[Mapping[str, Any]], list[dict[str, str]]]] = {}
    for res in results:
        ev = res.get("evidence")
        if not isinstance(ev, Mapping) or not draft_id:
            continue
        _, members, media = groups.setdefault(id(ev), (ev, [], []))
        members.append(res)
        ref = res.get("evidence_media")
        if isinstance(ref, Mapping) and ref.get("mediaId") and ref.get("sha256"):
            item = {"sha256": str(ref["sha256"]), "mediaId": str(ref["mediaId"])}
            if item not in media:
                media.append(item)
    counts = {"sent": 0, "accepted": 0, "rejected": 0, "failed": 0}
    for ev, members, media in groups.values():
        counts["sent"] += 1
        try:
            got = await web.lab_evidence({"draftId": draft_id, "envelope": dict(ev), "media": media})
        except Exception as e:
            counts["failed"] += 1
            logger.warning(f"The CMS did not check this run's signed Lab evidence ({type(e).__name__}); its records keep the lab attestation only", extra={"event": "lab_evidence_unchecked"})
            continue
        evidence_id = got.get("evidenceId") if isinstance(got, Mapping) and got.get("ok") else None
        if not isinstance(evidence_id, str) or not evidence_id:
            counts["rejected"] += 1
            reason = str((got or {}).get("reason") or "no reason")[:120] if isinstance(got, Mapping) else "no answer"
            logger.warning(f"The CMS refused this run's signed Lab evidence: {reason}", extra={"event": "lab_evidence_refused", "reason": reason})
            continue
        counts["accepted"] += 1
        for res in members:
            if isinstance(res, dict):
                res["evidence_id"] = evidence_id
    return counts


def media_ref(media_b64: Any, upload: Mapping[str, Any]) -> dict[str, str] | None:
    """The capture's sha256 and the media row the CMS stored it as, for the evidence countersign."""
    if not upload.get("mediaId"):
        return None
    try:
        data = base64.b64decode(str(media_b64 or ""), validate=True)
    except (binascii.Error, ValueError):
        return None
    return {"sha256": hashlib.sha256(data).hexdigest(), "mediaId": str(upload["mediaId"])} if data else None
