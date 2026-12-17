"""Experiment media on the Lab side (KAN-215, D-420): what to send the CMS after a run, and bounded FFmpeg renders.

The recipe runner captures during execution and only on the isolated automation display (the Job's own Xvfb from
``lab_probes.virtual_display``, :90 and up, or a headless browser); its evidence says which (``evidence["display"]``),
and it copies each screenshot with the page's text beside it. After the Job has finished and cleaned up, this module:

1. ``capture_manifest`` lists what may be sent to the CMS: each screenshot or recording with its sha256, size, display
   and capture time, and each step's output as a terminal capture. It refuses outright a capture from any other
   display (a personal session such as :0 or xrdp's :10) and anything over its size limit; the CMS checks everything
   again, redacts terminal text and blocks screenshots whose page text holds sensitive details.
2. ``render`` turns a captured recording into an optional clip or GIF with FFmpeg, bounded in time (``-t`` and a wall
   clock timeout), frame rate, width and output size (``-fs`` and a check after). It writes only a new file in its own
   folder and never touches the recording: when it fails (no FFmpeg, a bad input, too big, too slow) the result says
   so and the raw evidence is exactly as it was.

Nothing here draws, edits or generates a picture: a missing capture stays missing. Standard library only.
"""

from __future__ import annotations

import argparse
import contextlib
import hashlib
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

MEDIA_SCHEMA = "moks.lab.media/1"
JOB_DISPLAYS = range(90, 140)  # lab_probes.virtual_display starts at :90 and looks at 50 numbers
MAX_BYTES = {"screenshot": 8 * 1024 * 1024, "recording": 20 * 1024 * 1024, "terminal": 400_000, "clip": 15 * 1024 * 1024, "gif": 8 * 1024 * 1024}
LIMITS = {
    "clip": {"seconds": 30, "fps": 15, "width": 1280, "timeout_s": 120},
    "gif": {"seconds": 10, "fps": 10, "width": 800, "timeout_s": 120},
}


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def display_allowed(display: Mapping[str, Any] | None) -> tuple[bool, str]:
    """True only for the isolated automation display of a Lab Job: headless, or the Job's own Xvfb (:90 to :139)."""
    if not display:
        return False, "no display recorded"
    if display.get("session") != "lab-job":
        return False, "not a Lab Job session"
    if display.get("kind") == "headless":
        return True, "headless"
    if display.get("kind") != "job-xvfb":
        return False, f"display kind {str(display.get('kind'))[:40]} is not the isolated automation display"
    number = display.get("number")
    if not isinstance(number, int) or number not in JOB_DISPLAYS:
        return False, f"display :{number} is not a Lab Job display"
    return True, f"job display :{number}"


def capture_manifest(evidence: Mapping[str, Any], out_dir: Path, *, run_id: str, captured_at: str) -> dict[str, Any]:
    """What may be sent to the CMS for one run: captures that came from the isolated display and fit their limits.

    Refused captures are listed with the reason and never sent. Reads only files the runner copied to ``out_dir``."""
    disp = evidence.get("display")
    ok, why = display_allowed(disp if isinstance(disp, Mapping) else None)
    recipe = evidence.get("recipe") or {}
    captures: list[dict[str, Any]] = []
    refused: list[dict[str, Any]] = []
    for art in evidence.get("artifacts") or []:
        name = str(art.get("name", ""))
        kind = "recording" if art.get("kind") == "recording" or name.endswith(".webm") else "screenshot" if name.endswith(".png") else None
        if kind is None or not art.get("present"):
            continue
        path = out_dir / name
        if not ok:
            refused.append({"name": name, "kind": kind, "reason": f"capture refused: {why}"})
            continue
        if art.get("overLimit") or not path.is_file():
            refused.append({"name": name, "kind": kind, "reason": "over the size limit or not copied"})
            continue
        data = path.read_bytes()
        if sha256_bytes(data) != art.get("sha256") or len(data) > MAX_BYTES[kind]:
            refused.append({"name": name, "kind": kind, "reason": "the copy differs from the captured file or is too big"})
            continue
        entry: dict[str, Any] = {"kind": kind, "name": name, "sha256": art["sha256"], "bytes": len(data), "file": str(path), "display": disp}
        layer = out_dir / f"{name}.text.txt"
        if kind == "screenshot":
            entry["textLayerFile"] = str(layer) if layer.is_file() else None
        captures.append(entry)
    for step in evidence.get("steps") or []:
        excerpt = step.get("excerpt")
        if isinstance(excerpt, str) and excerpt and step.get("kind") in ("run", "claude_code"):
            data = excerpt.encode()
            if len(data) <= MAX_BYTES["terminal"]:
                captures.append(
                    {
                        "kind": "terminal",
                        "name": f"{step.get('id')}.out",
                        "step": step.get("id"),
                        "sha256": sha256_bytes(excerpt.encode()),
                        "bytes": len(data),
                        "text": excerpt,
                        "display": disp,
                    }
                )
    return {
        "schema": MEDIA_SCHEMA,
        "runId": run_id,
        "capturedAt": captured_at,
        "recipe": {"id": recipe.get("id"), "version": recipe.get("version")},
        "displayAllowed": ok,
        "display": disp,
        "captures": captures,
        "refused": refused,
    }


def ffmpeg_argv(ffmpeg: str, kind: str, src: Path, dst: Path) -> list[str]:
    """A fixed argument list: read one file, cap duration, frame rate and width, cap the output size, write one file."""
    lim = LIMITS[kind]
    scale = f"fps={lim['fps']},scale='min({lim['width']},iw)':-2:flags=lanczos"
    common = [ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-t", str(lim["seconds"]), "-i", str(src), "-an", "-fs", str(MAX_BYTES[kind])]
    if kind == "gif":
        return [*common, "-vf", f"{scale},split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse", "-loop", "0", str(dst)]
    return [*common, "-vf", scale, "-c:v", "libvpx", "-b:v", "1M", "-deadline", "realtime", str(dst)]


def find_ffmpeg(environ: Mapping[str, str] | None = None) -> str | None:
    env = os.environ if environ is None else environ
    given = env.get("LAB_FFMPEG", "").strip()
    if given:
        return given if Path(given).is_file() and os.access(given, os.X_OK) else None
    return shutil.which("ffmpeg")


def render(kind: str, recording: Path, out_dir: Path, *, ffmpeg: str | None = None, timeout_s: float | None = None) -> dict[str, Any]:
    """Render an optional clip or GIF from a captured recording. Never raises and never changes the recording."""
    if kind not in LIMITS:
        return {"kind": kind, "status": "failed", "reason": f"unknown render kind {kind}"}
    before = sha256_bytes(recording.read_bytes()) if recording.is_file() else None
    result: dict[str, Any] = {"kind": kind, "source": recording.name, "sourceSha256": before, "limits": {**LIMITS[kind], "max_bytes": MAX_BYTES[kind]}}
    if before is None:
        return {**result, "status": "failed", "reason": "the recording is missing"}
    tool = ffmpeg or find_ffmpeg()
    if not tool:
        return {**result, "status": "failed", "reason": "FFmpeg is not available"}
    out_dir.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix=f"render-{kind}-", dir=out_dir))
    dst = work / f"{recording.stem}.{'gif' if kind == 'gif' else 'webm'}"
    argv = ffmpeg_argv(tool, kind, recording, dst)
    result["tool"] = Path(tool).name
    result["argvSha256"] = hashlib.sha256("\0".join(argv[1:]).replace(str(work), "<out>").replace(str(recording), "<in>").encode()).hexdigest()
    limit = float(timeout_s if timeout_s is not None else LIMITS[kind]["timeout_s"])
    t0 = time.monotonic()
    problem = _run_bounded(argv, limit)
    after = sha256_bytes(recording.read_bytes()) if recording.is_file() else None
    result["sourceUnchanged"] = after == before
    if problem is None and (not dst.is_file() or dst.stat().st_size == 0):
        problem = "FFmpeg wrote no output"
    if problem is None and dst.stat().st_size >= MAX_BYTES[kind]:
        problem = f"the {kind} reached its size limit ({MAX_BYTES[kind]} bytes)"
    if problem is not None:
        return _fail(result, work, problem)
    data = dst.read_bytes()
    return {**result, "status": "ok", "file": str(dst), "bytes": len(data), "sha256": sha256_bytes(data), "durationMs": int((time.monotonic() - t0) * 1000)}


def _run_bounded(argv: list[str], limit: float) -> str | None:
    """Run FFmpeg in its own process group with a wall-clock limit; the reason it failed, or None."""
    try:
        proc = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, start_new_session=True)  # noqa: S603 - fixed argument list
    except OSError as exc:
        return f"FFmpeg could not start: {type(exc).__name__}"
    try:
        _, err = proc.communicate(timeout=limit)
    except subprocess.TimeoutExpired:
        with contextlib.suppress(ProcessLookupError, PermissionError):
            os.killpg(proc.pid, signal.SIGKILL)
        proc.communicate()
        return f"FFmpeg did not finish within {limit:g}s"
    if proc.returncode != 0:
        return f"FFmpeg exited {proc.returncode}: {err.decode(errors='replace').strip()[-300:]}"
    return None


def _fail(result: dict[str, Any], work: Path, reason: str) -> dict[str, Any]:
    shutil.rmtree(work, ignore_errors=True)
    return {**result, "status": "failed", "reason": reason[:500]}


def main(argv: Sequence[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="lab_media", description="Lab experiment media: manifest of captures, bounded renders.")
    sub = ap.add_subparsers(dest="cmd", required=True)
    m = sub.add_parser("manifest", help="list the captures of a run's evidence that may be sent to the CMS")
    m.add_argument("--evidence", required=True, type=Path)
    m.add_argument("--out", required=True, type=Path, help="the folder the runner copied artefacts to")
    m.add_argument("--run-id", required=True)
    m.add_argument("--captured-at", required=True)
    r = sub.add_parser("render", help="render an optional clip or GIF from a recording (bounded FFmpeg)")
    r.add_argument("--kind", choices=sorted(LIMITS), required=True)
    r.add_argument("--recording", required=True, type=Path)
    r.add_argument("--out", required=True, type=Path)
    a = ap.parse_args(argv)
    if a.cmd == "manifest":
        evidence = json.loads(a.evidence.read_text())
        print(json.dumps(capture_manifest(evidence, a.out, run_id=a.run_id, captured_at=a.captured_at)))
        return 0
    res = render(a.kind, a.recording, a.out)
    print(json.dumps(res))
    return 0 if res["status"] == "ok" else 1


if __name__ == "__main__":
    sys.exit(main())
