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

from ..execution.evidence import LAB_COMMAND_MAX
from ..execution.lab import LabCommandRefused, LabUnavailable, missing_commands, read_only_failure
from ..narrate import count
from ..runs import INSTANCE_ONLY
from ..state import RunState, _In
from .base import SeoFlow
from .lab_verify import LabVerification

log = logging.getLogger("seo_agent.flows.reverify")

FLOW_NAME = "reverify_published_flow"
# A guard, not a limit anyone tunes: the web app hands each post to a run once, so a run ends long before this.
MAX_POSTS_PER_RUN = 500


class ReverifyInput(_In):
    slot: str | None = Field(default=None, max_length=80, pattern=r"^[0-9A-Za-z:_.+-]+$")


class ReverifyState(RunState):
    slot: str | None = None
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
            totals = {"passed": 0, "broken": 0, "unchecked": 0}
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
        """Runs one post's commands in the lab, one after the other, and reports them."""
        s = self.state
        title, path = str(post.get("title") or "")[:120], str(post.get("path") or "")
        log.info(
            f"Re-verifying the live post “{title}” ({path}): {count(len(commands), 'command')} that passed the lab before, run again as they were, one at a time ({reason})",
            extra={"event": "reverify_started", "post_id": post.get("id"), "commands": len(commands)},
        )
        results: list[dict[str, Any]] = []
        down = ""
        for i, c in enumerate(commands, 1):
            mode, command = str(c.get("mode") or "sandbox"), str(c.get("command") or "")
            item = {"evidenceId": c.get("evidenceId"), "mode": mode, "command": command[:LAB_COMMAND_MAX], "exitCode": None}
            if down:
                results.append({**item, "outcome": "unchecked", "reason": f"the lab did not run ({down})"})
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
            r = results[-1]
            first = command.strip().splitlines()[0][:120] if command.strip() else ""
            said = {"passed": "still works", "broken": f"broke: {r['reason']}", "unchecked": f"was not checked: {r['reason']}"}[r["outcome"]]
            log.log(
                logging.WARNING if r["outcome"] == "broken" else logging.INFO,
                f"Command {i} of {len(commands)} ({mode}) `{first}` {said}",
                extra={"event": "reverify_command", "post_id": post.get("id"), "outcome": r["outcome"], "exit_code": r["exitCode"]},
            )
        counts = {k: sum(1 for r in results if r["outcome"] == k) for k in ("passed", "broken", "unchecked")}
        note = f"The lab did not run: {down}" if down else None
        await self.retry(partial(self.deps.web.reverify_report, {"runId": s.id, "postId": post["id"], "results": results, "note": note}))
        log.log(
            logging.WARNING if counts["broken"] else logging.INFO,
            f"“{title}”: {counts['passed']} still work, {counts['broken']} broke, {counts['unchecked']} not checked"
            + (
                ". The live post is flagged in the Calendar's Needs attention and stays published as it is"
                if counts["broken"]
                else ". Any earlier flag is cleared" if counts["passed"] and not counts["broken"] else ""
            ),
            extra={"event": "reverify_finished", "post_id": post.get("id"), **counts},
        )
        return counts
