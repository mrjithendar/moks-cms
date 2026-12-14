"""Shared shell session across a draft's lab blocks, captured values and background blocks (KAN-126, D-293).

Before this, every `verify="sandbox"` block ran alone: its own pod, a fresh shell in a new empty folder, so an article
whose second block uses what the first one exported, or calls a server the first one started, could not be verified.

The writer opts in with `lab:` comment tags in the block, the same style as `# lab:emulators=name` (D-279):

  # lab:session=NAME      blocks with the same NAME run in order in one lab run and share a session
  # lab:export=VAR=REGEX  after the block, REGEX is searched in its output; group 1 (or the whole match) becomes the
                          exported variable VAR for the later blocks
  # lab:export=REGEX      the same with named groups: `(?P<VAR>...)` sets VAR
  # lab:background        the block starts and keeps running; the next block runs beside it
  # lab:wait=TARGET       wait until TARGET answers before going on: a port (`8000`, `host:8000`, `tcp://host:8000`)
                          that accepts a connection, or an http(s) URL that answers with a status below 500. On a
                          background block the wait comes right after it starts; on any other block, before it runs

Innovation Engine semantics: exported variables and the working folder carry over from block to block; variables that
are not exported, shell functions and aliases do not. A session stops at its first failing block; the blocks after it
are reported as not run. Every wait is bounded by what is left of the run's command time (LAB_TIMEOUT_SECONDS), so
there is no new limit. Background processes (and anything a block left running) are stopped and reaped when the
session ends; their output is kept for the result.

The flow joins a session's blocks into one command with `# lab:block=N` lines (N = the block's number in the draft); the
runner splits them again and returns one result per block. A runner without this module would run the joined command
as one script, which is still one session (the comment lines do nothing).

Stdlib only: the lab image copies this file (Dockerfile.lab).
"""

from __future__ import annotations

import os
import re
import signal
import socket
import subprocess
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

# How often a readiness wait asks its target, and how long a stopped background process has to exit before it is
# killed: one second, the tool cache wait's poll (CACHE_POLL_S, D-276). Not a limit: every wait ends with the command time.
POLL_S = 1.0

TAG_KEYS = ("session", "export", "background", "wait")
_BLOCK_LINE = re.compile(r"^[ \t]*#[ \t]*lab:block=(\d+)[ \t]*$", re.M)
_TAG = re.compile(r"lab:(?P<key>[a-z]+)(?:=(?P<val>\S+))?")
_EXPORT_REST = re.compile(r"lab:export=(?P<rest>.+)$")
_VAR = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
_NAME_FORM = re.compile(r"^(?P<var>[A-Za-z_][A-Za-z0-9_]*)=(?P<rx>.+)$")
_SESSION_NAME = re.compile(r"^[A-Za-z0-9_.-]{1,40}$")
# Bash's own variables, and the session's: never carried from one block to the next.
_NOT_CARRIED = frozenset({"_", "SHLVL", "PWD", "OLDPWD", "LAB_SESSION_DIR"})
# Each block's shell saves its exported variables and its folder when it exits (also on `exit N` or `set -e`): the next
# block starts from them. LAB_PATH carries a block's `export PATH=...` past the login shell's /etc/profile.
_WRAP = (
    'PATH="$LAB_PATH"\n'
    "trap '__lab_rc=$?; export LAB_PATH=\"$PATH\"; pwd >\"$LAB_SESSION_DIR/cwd\" 2>/dev/null; "
    "env -0 >\"$LAB_SESSION_DIR/env\" 2>/dev/null; exit $__lab_rc' EXIT\n"
)


@dataclass
class Tags:
    session: str = ""
    background: bool = False
    wait: str = ""
    exports: list[str] = field(default_factory=list)  # raw `VAR=REGEX` or `REGEX` with named groups


def _comment(line: str) -> str:
    """The part of a line from its first `#` that starts a lab: tag ('' when there is none)."""
    i = line.find("#")
    while i != -1:
        rest = line[i + 1 :].lstrip()
        if rest.startswith("lab:"):
            return line[i:]
        i = line.find("#", i + 1)
    return ""


def parse_tags(code: str) -> Tags:
    """The session tags in a block's comments. Unknown `lab:` keys (emulators, block) are left to their owners."""
    tags = Tags()
    for line in (code or "").splitlines():
        com = _comment(line)
        if not com:
            continue
        exp = _EXPORT_REST.search(com)
        head = com[: exp.start()] if exp else com
        for m in _TAG.finditer(head):
            key, val = m.group("key"), m.group("val") or ""
            if key == "session" and _SESSION_NAME.match(val):
                tags.session = tags.session or val
            elif key == "background":
                tags.background = True
            elif key == "wait" and val:
                tags.wait = val
        if exp:
            tags.exports.append(exp.group("rest").strip())
    return tags


def session_of(command: str) -> str:
    """The block's session name (`# lab:session=NAME`), '' when it runs on its own."""
    return parse_tags(command).session


def is_session(command: str) -> bool:
    """Whether the runner runs this command as a session: it joins blocks or uses a session tag."""
    if _BLOCK_LINE.search(command or ""):
        return True
    t = parse_tags(command)
    return bool(t.session or t.background or t.wait or t.exports)


def join_blocks(blocks: list[tuple[int, str]]) -> str:
    """One command for a session's blocks, each after a `# lab:block=N` line."""
    return "\n".join(f"# lab:block={n}\n{code.strip()}" for n, code in blocks)


def split_blocks(command: str) -> list[tuple[int, str]]:
    """The blocks of a joined command; a command without `# lab:block=` lines is block 1."""
    marks = list(_BLOCK_LINE.finditer(command or ""))
    if not marks:
        return [(1, (command or "").strip())]
    out = []
    head = command[: marks[0].start()].strip()
    for i, m in enumerate(marks):
        end = marks[i + 1].start() if i + 1 < len(marks) else len(command)
        code = command[m.end() : end].strip()
        if i == 0 and head:
            code = f"{head}\n{code}"
        out.append((int(m.group(1)), code))
    return out


_STRIP_LINE = re.compile(r"^[ \t]*#[ \t]*lab:(?:session|background|wait|export)\b.*(?:\n|$)", re.M)
_STRIP_TRAILING = re.compile(r"[ \t]+#[ \t]*lab:(?:session|background|wait|export)\b.*$", re.M)


def strip_session_tags(text: str) -> str:
    """The published article without the session tags: a line that is only such a tag goes, and so does such a
    comment at the end of a command line. `# lab:emulators=` stays as before (D-279)."""
    return _STRIP_TRAILING.sub("", _STRIP_LINE.sub("", text or ""))


def exports_from(specs: list[str], output: str) -> tuple[dict[str, str], str]:
    """The variables `lab:export` tags take from a block's output: ({VAR: value}, '') or ({}, why not)."""
    got: dict[str, str] = {}
    for spec in specs:
        nm = _NAME_FORM.match(spec)
        var, rx = (nm.group("var"), nm.group("rx")) if nm and "(?P<" not in spec.split("=", 1)[0] else ("", spec)
        try:
            pat = re.compile(rx, re.M)
        except re.error as e:
            return {}, f"lab:export={spec[:80]}: not a valid regular expression ({e})"
        m = pat.search(output)
        if not m:
            return {}, f"lab:export={spec[:80]}: the pattern did not match the block's output"
        if var:
            got[var] = m.group(1) if pat.groups else m.group(0)
            continue
        named = {k: v for k, v in m.groupdict().items() if _VAR.match(k)}
        if not named:
            return {}, f"lab:export={spec[:80]}: give a name (VAR=REGEX) or a named group (?P<VAR>...)"
        got.update({k: v or "" for k, v in named.items()})
    return got, ""


def parse_wait(target: str) -> tuple[str, Any]:
    """('http', url) | ('tcp', (host, port)) | ('', why it is neither)."""
    t = (target or "").strip()
    if t.startswith(("http://", "https://")):
        return "http", t
    hp = t.removeprefix("tcp://")
    host, _, port = hp.rpartition(":")
    if port.isdigit() and 0 < int(port) < 65536:
        return "tcp", (host.strip("[]") or "127.0.0.1", int(port))
    return "", f"lab:wait={t[:80]} is neither a port nor an http(s) URL"


def ready_error(target: str, timeout_s: float) -> str:
    """'' when the wait target answers; otherwise why not, in a few words."""
    kind, what = parse_wait(target)
    if not kind:
        return str(what)
    t = max(0.1, timeout_s)
    if kind == "tcp":
        try:
            with socket.create_connection(what, timeout=t):
                return ""
        except OSError as e:
            return str(e)[:200] or type(e).__name__
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))  # a local server: never through a proxy
    try:
        with opener.open(what, timeout=t) as r:
            return "" if r.status < 500 else f"HTTP {r.status}"
    except urllib.error.HTTPError as e:
        return "" if e.code < 500 else f"HTTP {e.code}"
    except (urllib.error.URLError, OSError, ValueError) as e:
        return str(getattr(e, "reason", "") or e)[:200] or type(e).__name__


def _read(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""


def _load_env(path: Path) -> dict[str, str] | None:
    try:
        raw = path.read_bytes().decode("utf-8", errors="replace")
    except OSError:
        return None
    env: dict[str, str] = {}
    for item in raw.split("\0"):
        k, sep, v = item.partition("=")
        if sep and _VAR.match(k) and k not in _NOT_CARRIED:
            env[k] = v
    return env


@dataclass
class _Background:
    index: int
    proc: subprocess.Popen[bytes]
    out: Path
    err: Path
    result: dict[str, Any]


class Session:
    """Runs a session's blocks one after another in `work` (the run's scratch folder), with `state` (a folder outside
    it) for each shell's saved env and folder. `log` is the runner's RunLog (emit, step), or None."""

    def __init__(
        self, timeout_s: float, work: Path, state: Path, env: dict[str, str], log: Any = None,
        clock: Callable[[], float] = time.monotonic, check: Callable[[str, float], str] = ready_error, sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self.timeout_s, self.work, self.state, self.log = timeout_s, work, state, log
        self.env = {**env, "LAB_SESSION_DIR": str(state)}
        self.env.setdefault("LAB_PATH", env.get("PATH", ""))
        self.cwd = work
        self.clock, self.check, self.sleep = clock, check, sleep
        self.t0 = clock()
        self.background: list[_Background] = []
        self.groups: list[int] = []  # every block's process group, for what a block left running

    def left(self) -> float:
        return self.timeout_s - (self.clock() - self.t0)

    def _emit(self, event: str, msg: str, level: str = "info", **fields: Any) -> None:
        if self.log is not None:
            self.log.emit(event, msg, level, **fields)

    def _step(self, name: str, start_ns: int, attrs: dict[str, Any], error: str = "") -> None:
        if self.log is not None:
            self.log.step(name, start_ns, attrs, error)

    def _popen(self, code: str, n: int, wrap: bool) -> tuple[subprocess.Popen[bytes], Path, Path]:
        out, err = self.state / f"block-{n}.out", self.state / f"block-{n}.err"
        cwd = self.cwd if self.cwd.is_dir() else self.work
        script = (_WRAP if wrap else 'PATH="$LAB_PATH"\n') + code
        with out.open("wb") as fo, err.open("wb") as fe:  # files, not pipes: a child left running never holds the read open
            proc = subprocess.Popen(  # noqa: S603
                ["/bin/bash", "-lc", script], cwd=cwd, env=self.env, stdin=subprocess.DEVNULL, stdout=fo, stderr=fe, start_new_session=True,
            )
        self.groups.append(proc.pid)
        return proc, out, err

    def wait_ready(self, n: int, target: str, proc: subprocess.Popen[bytes] | None) -> tuple[str, bool]:
        """Wait for `target`, at most what is left of the command time. ('', _) when it answered; else (why, timed out)."""
        start_ns, t0 = time.time_ns(), self.clock()
        kind, what = parse_wait(target)
        if not kind:
            return str(what), False
        self._emit("lab_ready_wait", f"block {n} waits for {target} to answer (at most {max(0, int(self.left()))} s, what is left of the command time)", block=n, target=target)
        why = ""
        while True:
            left = self.left()
            if left <= 0:
                break
            why = self.check(target, min(POLL_S, left))
            if not why:
                waited = self.clock() - t0
                self._emit("lab_ready_wait", f"{target} answered after {waited:.1f} s; block {n} goes on", block=n, target=target, seconds=round(waited, 2), ready=True)
                self._step("lab.ready_wait", start_ns, {"lab.block.index": n, "lab.ready.target": target, "lab.ready.ok": True, "lab.ready.waited_s": round(waited, 2)})
                return "", False
            if proc is not None and proc.poll() is not None:
                error = f"the background block exited with code {proc.returncode} before {target} answered"
                self._emit("lab_ready_wait", f"block {n}: {error}", "warning", block=n, target=target, ready=False)
                self._step("lab.ready_wait", start_ns, {"lab.block.index": n, "lab.ready.target": target, "lab.ready.ok": False}, error)
                return error, False
            self.sleep(max(0.0, min(POLL_S, self.left())))
        waited = self.clock() - t0
        error = f"{target} did not answer within {int(waited)} s, the rest of the command time (last: {why or 'no answer'})"
        self._emit("lab_ready_wait", f"block {n} gave up waiting: {error}", "warning", block=n, target=target, seconds=round(waited, 2), ready=False)
        self._step("lab.ready_wait", start_ns, {"lab.block.index": n, "lab.ready.target": target, "lab.ready.ok": False, "lab.ready.waited_s": round(waited, 2)}, error)
        return error, True

    def _block(self, n: int, code: str) -> dict[str, Any]:
        tags = parse_tags(code)
        start_ns, t0 = time.time_ns(), self.clock()
        res: dict[str, Any] = {"block": n, "exit_code": 0, "stdout": "", "stderr": "", "background": tags.background}
        if tags.background:
            proc, out, err = self._popen(code, n, wrap=False)
            self.background.append(_Background(n, proc, out, err, res))
            self._emit("lab_background_started", f"block {n} started in the background" + (f"; the next block waits for {tags.wait}" if tags.wait else ""), block=n, wait=tags.wait or None)
            why, timed_out = self.wait_ready(n, tags.wait, proc) if tags.wait else ("", False)
            res["ready"] = tags.wait if tags.wait and not why else ""
            if why:
                res.update({"exit_code": 124 if timed_out else 1, "stderr": f"[lab] {why}"})
            self._step("lab.background", start_ns, {"lab.block.index": n, "lab.exit_code": res["exit_code"], "lab.ready.target": tags.wait or None}, why)
            return res
        if tags.wait:
            why, timed_out = self.wait_ready(n, tags.wait, None)
            if why:
                res.update({"exit_code": 124 if timed_out else 1, "stderr": f"[lab] {why}"})
                self._step("lab.block", start_ns, {"lab.block.index": n, "lab.exit_code": res["exit_code"]}, why)
                return res
        left = self.left()
        if left <= 0:
            res.update({"exit_code": 124, "stderr": "[lab] the command time ran out before this block started", "timed_out": True})
            self._step("lab.block", start_ns, {"lab.block.index": n, "lab.exit_code": 124, "lab.timed_out": True}, "timed out")
            return res
        for f in ("cwd", "env"):
            (self.state / f).unlink(missing_ok=True)
        proc, out, err = self._popen(code, n, wrap=True)
        try:
            rc = proc.wait(timeout=left)
        except subprocess.TimeoutExpired:
            _killpg(proc.pid, signal.SIGKILL)
            proc.wait()
            rc = 124
            res["timed_out"] = True
        res.update({"exit_code": rc, "stdout": _read(out), "stderr": _read(err)})
        if res.get("timed_out"):
            res["stderr"] += f"\n[lab] block {n} did not finish within the {int(left)} s left of the command time and was stopped"
        elif rc == 0:
            env = _load_env(self.state / "env")
            if env is not None:  # a block that replaced the EXIT trap keeps the session as it was
                self.env = {**env, "LAB_SESSION_DIR": str(self.state)}
                cwd = _read(self.state / "cwd").strip()
                if cwd and Path(cwd).is_dir():
                    self.cwd = Path(cwd)
            if tags.exports:
                got, why = exports_from(tags.exports, res["stdout"] + "\n" + res["stderr"])
                if why:
                    res.update({"exit_code": 1, "stderr": (res["stderr"].rstrip("\n") + "\n" if res["stderr"].strip() else "") + f"[lab] {why}"})
                else:
                    self.env.update(got)
                    res["exported"] = sorted(got)
                    self._emit("lab_session_export", f"block {n} saved {', '.join(sorted(got))} from its output for the later blocks", block=n, names=sorted(got))
        secs = self.clock() - t0
        self._step("lab.block", start_ns, {"lab.block.index": n, "lab.exit_code": res["exit_code"], "lab.timed_out": bool(res.get("timed_out"))}, "" if res["exit_code"] == 0 else f"exit code {res['exit_code']}")
        res["seconds"] = round(secs, 2)
        return res

    def stop(self) -> None:
        """Stop and reap the background blocks and whatever a block left running; keep the background blocks' output."""
        for bg in self.background:
            start_ns = time.time_ns()
            was = bg.proc.poll()
            if was is None:
                _killpg(bg.proc.pid, signal.SIGTERM)
                try:
                    bg.proc.wait(timeout=POLL_S)
                except subprocess.TimeoutExpired:
                    _killpg(bg.proc.pid, signal.SIGKILL)
                    bg.proc.wait()
            bg.result["stdout"] = _read(bg.out)
            bg.result["stderr"] = (_read(bg.err) + ("\n" + bg.result["stderr"] if bg.result["stderr"] else "")).strip("\n")
            bg.result["stopped"] = was is None
            if was is not None:
                bg.result["exited"] = was
            msg = f"stopped block {bg.index}'s background process at the end of the session" if was is None else f"block {bg.index}'s background process had already exited with code {was}"
            self._emit("lab_background_stopped", msg, block=bg.index, stopped=was is None, exit_code=was)
            self._step("lab.background_stop", start_ns, {"lab.block.index": bg.index, "lab.background.stopped": was is None})
        for pgid in self.groups:
            _killpg(pgid, signal.SIGKILL)

    def run(self, blocks: list[tuple[int, str]]) -> tuple[int, str, str, list[dict[str, Any]]]:
        """(exit code of the first failing block or 0, all stdout, all stderr, one result per block)."""
        self._emit(
            "lab_session_started", f"running {len(blocks)} block(s) in one shell session: exported variables and the working folder carry over, at most {int(self.timeout_s)} s in all",
            blocks=len(blocks), timeout_s=int(self.timeout_s),
        )
        results: list[dict[str, Any]] = []
        failed: dict[str, Any] | None = None
        try:
            for n, code in blocks:
                if failed is not None:
                    why = f"block {failed['block']} before it in the same session failed (exit code {failed['exit_code']})"
                    results.append({"block": n, "exit_code": None, "stdout": "", "stderr": "", "skipped": why})
                    self._emit("lab_block_skipped", f"block {n} did not run: {why}", "warning", block=n)
                    continue
                self._emit("lab_block_started", f"block {n} starts ({max(0, int(self.left()))} s of the command time left)", block=n)
                res = self._block(n, code)
                results.append(res)
                if not res["background"]:
                    self._emit(
                        "lab_block_finished", f"block {n} finished with exit code {res['exit_code']} in {res.get('seconds', 0):.1f} s",
                        "info" if res["exit_code"] == 0 else "warning", block=n, exit_code=res["exit_code"], seconds=res.get("seconds"), timed_out=res.get("timed_out"),
                    )
                if res["exit_code"] != 0:
                    failed = res
        finally:
            self.stop()
        rc = int(failed["exit_code"]) if failed is not None else 0
        out = "\n".join(r["stdout"].rstrip("\n") for r in results if r.get("stdout", "").strip())
        err = "\n".join(r["stderr"].rstrip("\n") for r in results if r.get("stderr", "").strip())
        ran = sum(1 for r in results if not r.get("skipped"))
        self._emit(
            "lab_session_finished", f"the session ended: {ran} of {len(blocks)} block(s) ran, " + (f"block {failed['block']} failed with exit code {rc}" if failed else "all passed"),
            "info" if not failed else "warning", blocks=len(blocks), ran=ran, exit_code=rc,
        )
        return rc, out, err, results


def _killpg(pgid: int, sig: int) -> None:
    try:
        os.killpg(pgid, sig)
    except (ProcessLookupError, PermissionError):
        pass
