"""reverify_published_flow (D-291, KAN-131): run a published post's lab-verified commands again, one post at a time.

Owner decision, 2026-12-14: the commands of each published post that passed the lab are run again once a week, one
post at a time, spread across the week; a break flags the live post in the Calendar's Needs attention, and the post
itself is never changed or unpublished. No model is called: the only cost is cluster time.

    reverify  POST /editorial/reverify/next: the web app hands out the next post (a person's Re-verify first, otherwise
              the post due now: a week after its last check, at most one per slot, the slots being a week split over
              the posts with commands) with its commands, the `verify` lab recordings of its draft that exited 0
              (moks-cms lib/editorial/reverify.ts). Each command runs in the lab as it passed (same mode, same text),
              through the same lab endpoint as draft_topic_flow (its slots and limits apply), one after the other.
              POST /editorial/reverify/report with each command's outcome, then the next post, until none is handed out.

D-301 (KAN-138): a recording made since D-301 carries its block's recipe (`lab`: block order, `# lab:session=NAME`,
the KAN-125 markers, expected output, hidden setup and teardown). Such a post's blocks run through the draft lab's own
code (LabVerification._verify_in_lab on a body rebuilt from the recordings), so a session's blocks share one shell
again and should_fail, exit codes, expected output, setup and teardown mean what they meant in the draft; each block is
reported on its own. Older recordings lack the recipe: their commands run one at a time, as before, and the run log
says so.

Golden output (D-299, KAN-134): a command handed out with `expected` (its latest good output: the last passing lab
recording, or the output an editor accepted since) has its stdout compared with it, exactly, or by similarity only when
SEO_LAB_EXPECT_SIMILARITY is set (KAN-125's comparison, lab_markers.compare). A difference is `drift` on a passed command:
a warning with the new output, never a break; the web app keeps the stored output until an editor accepts the new one.

Outcomes per command: `passed` (exit 0), `broken` (it ran and failed), `unchecked` (the lab could not run it: refused,
a missing tool, a read-only path, no emulator, no pod, no answer, or the lab is down). Only `broken` flags the post.
The schedule `reverify-published-posts` (moks-cms migration 0094) starts it every hour; only one run goes at a time.
"""

from __future__ import annotations

import logging
from functools import partial
from types import SimpleNamespace
from typing import Any, ClassVar

from crewai.flow import persist, start
from pydantic import Field

from ..execution.evidence import LAB_COMMAND_MAX, STDOUT_MAX
from ..execution.lab import LabCommandRefused, LabUnavailable, missing_commands, read_only_failure
from ..execution.lab_markers import Expectation, compare, first_difference
from ..execution.lab_session import session_of, strip_session_tags
from ..narrate import count
from ..runs import INSTANCE_ONLY
from ..state import RunState, _In
from .base import SeoFlow
from .lab_verify import LabVerification, body_from_recordings

log = logging.getLogger("seo_agent.flows.reverify")

FLOW_NAME = "reverify_published_flow"
# A guard, not a limit anyone tunes: the web app hands each post to a run once, so a run ends long before this.
MAX_POSTS_PER_RUN = 500


class ReverifyInput(_In):
    slot: str | None = Field(default=None, max_length=80, pattern=r"^[0-9A-Za-z:_.+-]+$")


class ReverifyState(RunState):
    slot: str | None = None
    live_post_id: str = ""  # the post whose blocks run now: the lab run's purpose names it (D-301)
    post_ids: list[str] = Field(default_factory=list)
    result: dict[str, Any] = Field(default_factory=dict)


def classify(res: dict[str, Any]) -> tuple[str, str]:
    """(outcome, reason in words) of one lab run of a command that passed before. Only a command that ran and failed is
    `broken`; what says nothing about the article (lab_verify's warnings) is `unchecked`."""
    rc = int(res.get("exit_code", 1))
    if rc == 0:
        return "passed", "exit 0"
    stderr = str(res.get("stderr") or "")
    if tools := missing_commands(rc, stderr):
        return "unchecked", f"the lab has no {', '.join(tools)}"
    if read_only_failure(rc, stderr):
        return "unchecked", "the command writes outside the lab's writable folder"
    if res.get("emulators_off") or res.get("emulator_errors"):
        return "unchecked", "the emulator it needs is not available"
    if res.get("not_started"):
        return "unchecked", "the lab pod did not start in time"
    if res.get("timed_out"):
        return "unchecked", "the lab did not answer in time"
    err = (stderr or str(res.get("stdout") or "")).strip()[:300] or f"exit code {rc}"
    return "broken", f"exit {rc}: {err}"


def has_recipe(c: dict[str, Any]) -> bool:
    """A recording made since D-301: it says which block of the draft it was (and so its session and markers)."""
    lab = c.get("lab")
    return isinstance(lab, dict) and isinstance(lab.get("block"), int) and not isinstance(lab.get("block"), bool)


def from_transcript(t: dict[str, Any] | None, down: str = "") -> tuple[str, str]:
    """(outcome, reason in words) of one block from _verify_in_lab's transcript (KAN-127), judged as the draft lab judged
    it: only a block whose run is an error flag in a draft (`failed`) is `broken`. A block that ran as its markers want
    but printed other than its expected output still works (a warning in a draft, KAN-125), so it is `passed` with the
    difference in words."""
    if t is None:
        return "unchecked", "the lab took fewer marked blocks than the draft had (SEO_LAB_MAX_COMMANDS)"
    o, rc = str(t.get("outcome") or ""), t.get("exit_code")
    notes = "; ".join(str(n) for n in t.get("notes") or [] if n)[:600]
    if o == "passed":
        return "passed", f"exit {rc}" + (f" ({notes})" if notes else "")
    if o == "output_mismatch":
        return "passed", f"exit {rc}, but {notes or 'its output no longer matches its expected output'}"
    if o == "failed":
        return "broken", notes or f"exit {rc}"
    if o == "not_run" and down:
        return "unchecked", f"the lab did not run ({down})"
    return "unchecked", notes or f"the lab did not judge it ({o or 'no result'})"


def drift(expected: str | None, res: dict[str, Any], similarity: float | None) -> str | None:
    """How a passing run's stdout differs from the command's golden output (D-299), in words; None when it matches or
    there is no golden output. KAN-125's comparison: exact (trailing spaces and blank edge lines ignored), or similarity
    when the owner set SEO_LAB_EXPECT_SIMILARITY."""
    if expected is None:
        return None
    stdout = str(res.get("stdout") or "")
    exp = Expectation("exact", expected)
    matched, _how, ratio = compare(exp, stdout, similarity)
    if matched:
        return None
    below = f" (similarity {ratio}, below the {similarity} set in SEO_LAB_EXPECT_SIMILARITY)" if ratio is not None else ""
    return f"{first_difference(exp, stdout)}{below}"


@persist(INSTANCE_ONLY)
class ReverifyPublishedFlow(LabVerification, SeoFlow[ReverifyState]):
    FLOW: ClassVar[str] = FLOW_NAME

    @start()
    async def reverify(self) -> None:
        s = self.state
        async with self.step("reverify") as rec:
            if not self._lab_ready():
                s.outcome = "lab_off"
                rec.detail.update({"posts": 0, "lab": "off"})
                log.info(
                    "Re-verification skipped: the lab is off (SEO_LAB_VERIFICATION_ENABLED) or has no address (SEO_LAB_MANAGER_URL), so no published post was taken",
                    extra={"event": "reverify_lab_off"},
                )
                return
            totals = {"passed": 0, "broken": 0, "unchecked": 0, "drift": 0}
            broken_posts: list[str] = []
            for _ in range(MAX_POSTS_PER_RUN):
                nxt = await self.retry(partial(self.deps.web.reverify_next, {"runId": s.id}))
                post = nxt.get("post")
                if not post:
                    if not s.post_ids:
                        log.info(f"No published post to re-verify now: {nxt.get('reason') or 'none is due'}", extra={"event": "reverify_nothing_due", "posts": nxt.get("posts")})
                    break
                counts = await self._post(post, list(nxt.get("commands") or []), str(nxt.get("reason") or ""))
                s.post_ids.append(str(post["id"]))
                for k in totals:
                    totals[k] += counts[k]
                if counts["broken"]:
                    broken_posts.append(str(post["id"]))
            s.result = {"posts": len(s.post_ids), **totals, "broken_posts": broken_posts, "post_ids": list(s.post_ids)}
            s.outcome = "nothing_due" if not s.post_ids else "broken" if broken_posts else "checked"
            rec.detail.update({k: v for k, v in s.result.items() if k != "post_ids"})

    async def _post(self, post: dict[str, Any], commands: list[dict[str, Any]], reason: str) -> dict[str, int]:
        """Runs one post's commands in the lab and reports them: blocks with a recipe as the draft lab ran them
        (sessions together, D-301), older recordings one at a time."""
        s = self.state
        title, path = str(post.get("title") or "")[:120], str(post.get("path") or "")
        drafted = [c for c in commands if has_recipe(c)]
        alone = [c for c in commands if not has_recipe(c)]
        how = (
            "run again as the draft lab ran them (a session's blocks together)" if not alone
            else "run again as they were, one at a time" if not drafted
            else f"{count(len(drafted), 'block')} as the draft lab ran them, {count(len(alone), 'older recording')} one at a time"
        )
        log.info(
            f"Re-verifying the live post “{title}” ({path}): {count(len(commands), 'command')} that passed the lab before, {how} ({reason})",
            extra={"event": "reverify_started", "post_id": post.get("id"), "commands": len(commands)},
        )
        results: list[dict[str, Any]] = []
        notes: list[str] = []
        down = ""
        if drafted:
            got, down = await self._as_drafted(post, drafted)
            results += got
        if alone:
            sessions = sorted({sess for c in alone if (sess := session_of(str(c.get("command") or "")))})
            older = (
                f"{count(len(alone), 'command')} of this post {'was' if len(alone) == 1 else 'were'} recorded before D-301, without the block order, "
                "session and markers of its block, so each runs on its own, as before"
                + (f"; a command that needs an earlier block of its session ({', '.join(sessions)[:120]}) may show as broken" if sessions else "")
                + ". A new draft or Git import of the post records them in full"
            )
            log.info(older, extra={"event": "reverify_older_recordings", "post_id": post.get("id"), "commands": len(alone)})
            if sessions:  # the editor's panel says it only where it can matter
                notes.append(older)
            got, down = await self._one_by_one(post, alone, len(results), len(commands), down)
            results += got
        if down:
            notes.insert(0, f"The lab did not run: {down}")
        counts = {k: sum(1 for r in results if r["outcome"] == k) for k in ("passed", "broken", "unchecked")}
        counts["drift"] = sum(1 for r in results if r.get("drift"))
        note = ". ".join(notes)[:1000] or None
        await self.retry(partial(self.deps.web.reverify_report, {"runId": s.id, "postId": post["id"], "results": results, "note": note}))
        log.log(
            logging.WARNING if counts["broken"] or counts["drift"] else logging.INFO,
            f"“{title}”: {counts['passed']} still work, {counts['broken']} broke, {counts['unchecked']} not checked"
            + (f", {counts['drift']} print{'s' if counts['drift'] == 1 else ''} something else than {'its' if counts['drift'] == 1 else 'their'} last good output (a warning: an editor accepts the new output or fixes the article)" if counts["drift"] else "")
            + (
                ". The live post is flagged in the Calendar's Needs attention and stays published as it is"
                if counts["broken"]
                else ". Any earlier flag is cleared" if counts["passed"] and not counts["broken"] else ""
            ),
            extra={"event": "reverify_finished", "post_id": post.get("id"), **counts},
        )
        return counts

    async def _as_drafted(self, post: dict[str, Any], commands: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], str]:
        """D-301: the post's recorded blocks run through the draft lab's code (_verify_in_lab) on a body rebuilt from
        their recipes, in their draft order: a session's blocks in one shell, with their markers, expected output,
        setup and teardown. One result per block, and what stopped the lab ('' when it ran)."""
        s = self.state
        recs = sorted(commands, key=lambda c: int(c["lab"]["block"]))
        similarity = getattr(self.deps.settings, "lab_expect_similarity", None)
        doc: dict[str, Any] = {"body_mdx": body_from_recordings(recs), "fact_check_flags": []}
        rec = SimpleNamespace(detail={})
        s.live_post_id = str(post.get("id") or "")
        try:
            await self._verify_in_lab(doc, rec, log)
        finally:
            s.live_post_id = ""
        down = str(rec.detail.get("unavailable") or "")
        by_block = {t.get("block"): t for t in doc.get("lab_transcript") or [] if isinstance(t, dict)}
        results: list[dict[str, Any]] = []
        for i, c in enumerate(recs, 1):
            mode, command = str(c.get("mode") or "sandbox"), str(c.get("command") or "")
            t = by_block.get(i)
            outcome, why = from_transcript(t, down)
            rc = t.get("exit_code") if t else None
            sess = c["lab"].get("session")
            results.append({
                "evidenceId": c.get("evidenceId"), "mode": mode, "command": command[:LAB_COMMAND_MAX], "outcome": outcome, "reason": why[:1000],
                "exitCode": rc if isinstance(rc, int) else None, "block": int(c["lab"]["block"]), "session": str(sess)[:40] if sess else None,
            })
            golden = c.get("expected")
            if outcome == "passed" and t and (diff := drift(golden if isinstance(golden, str) else None, {"stdout": t.get("stdout")}, similarity)):
                # D-299 (KAN-134): it works but prints something else than its last good output: a warning with the new output.
                results[-1].update({"drift": True, "driftReason": diff[:1000], "output": str(t.get("stdout") or "")[:STDOUT_MAX]})
            self._say(post, i, len(recs), results[-1], f"block {c['lab']['block']}" + (f", session {sess}" if sess else ""))
        return results, down

    async def _one_by_one(self, post: dict[str, Any], commands: list[dict[str, Any]], done: int, total: int, down: str) -> tuple[list[dict[str, Any]], str]:
        """Older recordings (before D-301): each command on its own, as it passed, one after the other."""
        s = self.state
        results: list[dict[str, Any]] = []
        similarity = getattr(self.deps.settings, "lab_expect_similarity", None)
        for i, c in enumerate(commands, done + 1):
            mode, command = str(c.get("mode") or "sandbox"), str(c.get("command") or "")
            item = {"evidenceId": c.get("evidenceId"), "mode": mode, "command": command[:LAB_COMMAND_MAX], "exitCode": None}
            if down:
                results.append({**item, "outcome": "unchecked", "reason": f"the lab did not run ({down})"})
                self._say(post, i, total, results[-1], mode)
                continue
            blk = SimpleNamespace(
                index=i, mode=mode, command=command, capture="none", full_match="", emulators=(),
                purpose=f"re-verifying command {i} of the live post {post.get('id')} in flow run {s.id}",
            )
            lab_fn = self.deps.extra.get("lab_run")
            try:
                res = dict(await (lab_fn(blk) if lab_fn is not None else self._call_lab_manager(blk)))
            except LabCommandRefused as e:
                results.append({**item, "outcome": "unchecked", "reason": f"the lab will not run it now ({str(e)[:200]})"})
            except Exception as e:  # the lab ran nothing: the other commands would fail the same way
                down = str(e)[:200] if isinstance(e, LabUnavailable) else f"{type(e).__name__}: {str(e)[:200]}"
                results.append({**item, "outcome": "unchecked", "reason": f"the lab did not run ({down})"})
            else:
                outcome, why = classify(res)
                results.append({**item, "outcome": outcome, "reason": why, "exitCode": int(res.get("exit_code", 1))})
                golden = c.get("expected")
                if outcome == "passed" and (diff := drift(golden if isinstance(golden, str) else None, res, similarity)):
                    # D-299 (KAN-134): it works but prints something else than its last good output: a warning with the new output.
                    results[-1].update({"drift": True, "driftReason": diff[:1000], "output": str(res.get("stdout") or "")[:STDOUT_MAX]})
            self._say(post, i, total, results[-1], mode)
        return results, down

    def _say(self, post: dict[str, Any], i: int, n: int, r: dict[str, Any], where: str) -> None:
        lines = [ln for ln in strip_session_tags(str(r.get("command") or "")).splitlines() if ln.strip()]
        first = lines[0].strip()[:120] if lines else ""
        said = {"passed": "still works", "broken": f"broke: {r['reason']}", "unchecked": f"was not checked: {r['reason']}"}[r["outcome"]]
        if r["outcome"] == "passed" and r["reason"] and not str(r["reason"]).startswith("exit 0"):
            said = f"still works ({r['reason'][:300]})"
        if r.get("drift"):
            said = f"still works, but prints something else than its last good output: {r['driftReason']}"
        log.log(
            logging.WARNING if r["outcome"] == "broken" or r.get("drift") else logging.INFO,
            f"Command {i} of {n} ({where}) `{first}` {said}",
            extra={"event": "reverify_command", "post_id": post.get("id"), "outcome": r["outcome"], "exit_code": r["exitCode"], "block": r.get("block"), "session": r.get("session")},
        )
