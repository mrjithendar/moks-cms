"""A reproducible run of an article fixture's lab blocks outside the cluster (Phase 10 flagship, D-349).

The production lab runs an article's marked blocks in Kubernetes Jobs. This module runs the same blocks with the same
in-pod session engine (`lab_session.Session`, which the lab image copies) in a disposable folder on the machine it runs
on, collects the results itself and turns them into verification records (`verification_record.build_record`,
collector `local-demo`) and a report. CI uses it for the PostgreSQL backup and recovery fixture
(tests/fixtures/lab/postgresql-backup-recovery.mdx); anyone can run it the same way:

    uv run python scripts/lab_flagship_demo.py --out /tmp/flagship

Safety, by construction:
- Every block runs in a new temporary folder with a scrubbed environment: PATH, HOME (the folder), LANG and TZ only. No
  database URL, cloud credential, kubeconfig or token of the calling process reaches a block.
- The fixture's own servers listen on a Unix socket in that folder only (`listen_addresses=''`), so nothing is
  reachable over the network and nothing outside the folder is touched.
- The session has a hard time limit; output is capped as the lab caps it.
- Afterwards the collector checks that no process started from the folder is still running (it stops any it finds)
  and removes the folder; the report says whether cleanup was verified.

The result of each block is decided here, by the collector, from the exit codes and output the session reports, never
from the article's text.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import tempfile
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .lab import extract_verifiable_blocks
from .lab_markers import compare
from .lab_session import Session
from .verification_record import build_record, sanitize, summary

FIXTURES = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "lab"
PG_FIXTURE = FIXTURES / "postgresql-backup-recovery.mdx"
SESSION_TIMEOUT_S = 240
ENVIRONMENT = "Disposable local PostgreSQL servers (Unix socket only, removed after the run)"


def pg_bin_dir() -> str | None:
    """The newest folder with PostgreSQL's server programs (initdb, pg_ctl), as the fixture's first block finds it."""
    found: list[str] = []
    try:
        out = subprocess.run(["pg_config", "--bindir"], capture_output=True, text=True, timeout=10, check=False).stdout.strip()  # noqa: S607
        if out:
            found.append(out)
    except (OSError, subprocess.TimeoutExpired):
        pass
    root = Path("/usr/lib/postgresql")
    if root.is_dir():
        found += [str(p / "bin") for p in sorted(root.iterdir(), key=lambda p: [int(x) if x.isdigit() else 0 for x in re.split(r"\D+", p.name)])]
    good = [d for d in found if (Path(d) / "initdb").is_file() and (Path(d) / "pg_ctl").is_file()]
    return good[-1] if good else None


def tool_versions(pg_bin: str | None) -> dict[str, str]:
    """Versions of the PostgreSQL programs the run used, read by the collector (not from the article)."""
    if not pg_bin:
        return {}
    out: dict[str, str] = {}
    for prog in ("postgres", "pg_dump", "pg_restore", "psql"):
        try:
            text = subprocess.run([str(Path(pg_bin) / prog), "--version"], capture_output=True, text=True, timeout=10, check=False).stdout  # noqa: S603
        except (OSError, subprocess.TimeoutExpired):
            continue
        if m := re.search(r"(\d+(?:\.\d+)+)", text):
            out[prog] = m.group(1)
    return out


def _procs_under(folder: Path) -> list[int]:
    """Process ids whose command line names `folder` (a server started from it), from /proc."""
    pids: list[int] = []
    proc = Path("/proc")
    if not proc.is_dir():
        return pids
    needle = str(folder).encode()
    for p in proc.iterdir():
        if not p.name.isdigit() or int(p.name) == os.getpid():
            continue
        try:
            if needle in (p / "cmdline").read_bytes():
                pids.append(int(p.name))
        except OSError:
            continue
    return pids


def cleanup(folder: Path, *, wait_s: float = 10.0) -> dict[str, Any]:
    """Stop anything still running from `folder`, remove it, and say what was left: verified only when no process and
    no file of the run remains."""
    left = _procs_under(folder)
    for pid in left:
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError:
            pass
    deadline = time.monotonic() + wait_s
    while _procs_under(folder) and time.monotonic() < deadline:
        time.sleep(0.2)
    for pid in _procs_under(folder):
        try:
            os.kill(pid, signal.SIGKILL)
        except OSError:
            pass
    shutil.rmtree(folder, ignore_errors=True)
    remaining = _procs_under(folder)
    return {"processes_left_by_run": len(left), "processes_remaining": len(remaining), "folder_removed": not folder.exists(), "verified": not remaining and not folder.exists()}


def run_fixture(fixture: Path = PG_FIXTURE, *, article_id: str = "fixture:postgresql-backup-recovery", timeout_s: int = SESSION_TIMEOUT_S) -> dict[str, Any]:
    """Run every marked block of `fixture` in one disposable session and return the report (records, summary, cleanup).

    The revision id is the sha256 of the fixture's text, so a report names exactly the text it tested."""
    body = fixture.read_text(encoding="utf-8")
    revision = "sha256:" + hashlib.sha256(body.encode()).hexdigest()
    blocks = extract_verifiable_blocks(body, max_commands=50)
    started = datetime.now(UTC)
    pg_bin = pg_bin_dir()
    versions = tool_versions(pg_bin)
    results: dict[int, dict[str, Any]] = {}
    why_not = ""
    if os.geteuid() == 0:
        why_not = "PostgreSQL refuses to start as root; run the demo as a normal user"
    elif not pg_bin:
        why_not = "PostgreSQL's server programs (initdb, pg_ctl) are not installed here"
    work = Path(tempfile.mkdtemp(prefix="moks-lab-demo-"))
    state = Path(tempfile.mkdtemp(prefix="moks-lab-demo-state-"))
    clean: dict[str, Any] = {}
    try:
        if not why_not:
            env = {"PATH": f"{pg_bin}:/usr/local/bin:/usr/bin:/bin", "HOME": str(work), "LANG": "C.UTF-8", "TZ": "UTC"}
            session = Session(float(timeout_s), work, state, env)
            _, _, _, per_block = session.run([(b.index, b.command) for b in blocks])
            results = {int(r["block"]): r for r in per_block if isinstance(r.get("block"), int)}
    finally:
        clean = cleanup(work)
        shutil.rmtree(state, ignore_errors=True)
    records: list[dict[str, Any]] = []
    for b in blocks:
        r = results.get(b.index)
        mk = b.markers
        if r is None:
            transcript: dict[str, Any] = {"outcome": "not_run", "exit_code": None}
            cls: str | None = "environment_unavailable"
            exit_ok = False
        elif r.get("skipped"):
            transcript, cls, exit_ok = {"outcome": "not_run", "exit_code": None, "stdout": "", "stderr": str(r["skipped"])}, "skipped", False
        else:
            rc = r.get("exit_code")
            rc = rc if isinstance(rc, int) else 1
            exit_ok = mk.passes(rc)
            outcome = "passed" if exit_ok else "failed"
            if exit_ok and mk.expect is not None and not compare(mk.expect, str(r.get("stdout") or ""))[0]:
                outcome = "output_mismatch"
            transcript = {"outcome": outcome, "exit_code": rc, "stdout": r.get("stdout") or "", "stderr": r.get("stderr") or "", "seconds": r.get("seconds")}
            cls = None
        records.append(build_record(
            article_id=article_id, revision_id=revision, block=b.index, lang=b.lang, mode=b.mode, command=b.command,
            transcript=transcript, lab_class=cls, exit_ok=exit_ok, expected=mk.wanted(), expected_output=mk.expect.text if mk.expect else None,
            result={"cleanup": {"verified": clean.get("verified")}}, tool_versions=versions, collector="local-demo",
            environment_name=ENVIRONMENT, verified_at=datetime.now(UTC).isoformat(timespec="seconds"),
        ))
    s = summary(records)
    return {
        "fixture": fixture.name,
        "article_id": article_id,
        "revision_id": revision,
        "started_at": started.isoformat(timespec="seconds"),
        "finished_at": datetime.now(UTC).isoformat(timespec="seconds"),
        "environment": {"name": ENVIRONMENT, "tool_versions": versions, "unavailable": why_not or None},
        "records": records,
        "summary": s,
        "cleanup": clean,
        "passed": s["all_passed"] and bool(clean.get("verified")),
    }


def report_markdown(report: dict[str, Any]) -> str:
    """The report as Markdown for a person: one line per example, then cleanup."""
    lines = [
        f"# Verification report: {report['fixture']}",
        "",
        f"- Revision: `{report['revision_id']}`",
        f"- Environment: {report['environment']['name']}",
        f"- Tool versions: {', '.join(f'{k} {v}' for k, v in report['environment']['tool_versions'].items()) or 'unknown'}",
        f"- Run: {report['started_at']} to {report['finished_at']}",
    ]
    if report["environment"].get("unavailable"):
        lines.append(f"- Not run: {report['environment']['unavailable']}")
    lines += ["", "| Block | Category | Outcome | Exit | Seconds | Checksum |", "| --- | --- | --- | --- | --- | --- |"]
    for r in report["records"]:
        lines.append(f"| {r['block_id']} | {r['category']} | {r['outcome']} | {r['exit_status'] if r['exit_status'] is not None else '-'} | {r['duration_s'] if r['duration_s'] is not None else '-'} | `{r['checksum'][:12]}` |")
    c = report["cleanup"]
    s = report["summary"]
    lines += [
        "",
        f"{s['counts']['passed']} of {s['total']} examples passed.",
        f"Cleanup: {'verified' if c.get('verified') else 'NOT verified'} ({c.get('processes_left_by_run', 0)} process(es) were still running and were stopped; folder removed: {c.get('folder_removed')}).",
        f"Result: {'PASSED' if report['passed'] else 'NOT PASSED'}",
    ]
    return "\n".join(lines) + "\n"


def write_report(report: dict[str, Any], out: Path) -> tuple[Path, Path]:
    out.mkdir(parents=True, exist_ok=True)
    j, m = out / "verification-report.json", out / "verification-report.md"
    j.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    m.write_text(sanitize(report_markdown(report), limit=200_000), encoding="utf-8")
    return j, m
