"""Branded copies of Lab recordings and clips (KAN-194, KAN-215, D-432): the FFmpeg half of the MOKS-Labs mark.

The CMS owns the branding: it draws the mark (a PNG), decides where it goes (a corner that hides nothing technical, or a
band added to the frame) and which tone fits the frames. This module is the Lab Manager's side, run where FFmpeg is
(the Lab GUI image pins it; ``LAB_FFMPEG``). Standard library only, as lab_media is, so it runs in that image. For each clip or recording the CMS lists as pending it:

1. reads the private master over the internal callback and checks its sha256 (the master never leaves this process);
2. sends the first and last frames as PNG posters, and gets back what to draw for each public variant;
3. renders each variant with one bounded FFmpeg run: scale, optional band, overlay the CMS's mark, no audio, no
   metadata or chapters, an output size limit and a wall clock limit;
4. checks every frame of the result against the same scale and band of the master without the mark: outside the mark
   (with a margin) the pictures must match within the encoder's noise, inside the mark they must differ, and the frame
   counts must be equal, so nothing else was drawn over and no frame was lost;
5. sends the branded copy, or the reason it failed, back to the CMS, which checks the mark, the place and the file again
   and stores it as a ready copy. Nothing is published here: a reviewer's approval publishes.

The master is never changed or sent anywhere but back to the CMS's own checks; a failure leaves it exactly as it was.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import hashlib
import json
import logging
import os
import shutil
import struct
import subprocess
import sys
import tempfile
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any, Protocol

from .lab_media import MAX_BYTES, _run_bounded, find_ffmpeg, sha256_bytes

log = logging.getLogger(__name__)

BRAND_TIMEOUT_S = 300
POSTER_TIMEOUT_S = 90
VERIFY_TIMEOUT_S = 300
MARGIN = 8  # pixels around the mark left out of the "unchanged" check: the encoder blurs its edges
TILE = 16  # the difference outside the mark is averaged over tiles of about this many pixels a side
MAX_OUTSIDE = 12.0  # largest mean difference (0-255) a tile outside the mark may show: the encoder's noise, not a drawing
MIN_INSIDE = 1.5  # the mark must change the pixels under it at least this much, per frame
PASS_INTERVAL_S = 300
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"


class BrandSink(Protocol):
    """The CMS callback for this pass (app.webapp.HttpWebApp.lab_media_brand, POST /lab/media/brand)."""

    async def lab_media_brand(self, body: dict[str, Any]) -> dict[str, Any]: ...


class BrandFailure(Exception):
    """A variant could not be branded; the message is sent to the CMS as the reason."""


def png_size(data: bytes) -> tuple[int, int]:
    """Width and height from a PNG's IHDR chunk."""
    if len(data) < 24 or data[:8] != PNG_MAGIC or data[12:16] != b"IHDR":
        raise BrandFailure("the poster frame is not a PNG")
    width, height = struct.unpack(">II", data[16:24])
    return int(width), int(height)


def _head(ffmpeg: str, src: Path) -> list[str]:
    return [ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-i", str(src)]


def poster_argv(ffmpeg: str, src: Path, dst: Path, *, last: bool) -> list[str]:
    """One PNG frame at the master's own size: the first, or (``-update``) the last one decoded."""
    if last:
        return [*_head(ffmpeg, src), "-an", "-map_metadata", "-1", "-fps_mode", "passthrough", "-update", "1", "-c:v", "png", str(dst)]
    return [*_head(ffmpeg, src), "-an", "-map_metadata", "-1", "-frames:v", "1", "-c:v", "png", str(dst)]


def posters(ffmpeg: str, src: Path, work: Path) -> list[bytes]:
    """The first and last frames of the master as PNG."""
    out: list[bytes] = []
    for name, last in (("first.png", False), ("last.png", True)):
        dst = work / name
        problem = _run_bounded(poster_argv(ffmpeg, src, dst, last=last), POSTER_TIMEOUT_S)
        if problem is not None or not dst.is_file() or dst.stat().st_size == 0:
            raise BrandFailure(f"could not read a frame of the master: {problem or 'no frame'}")
        out.append(dst.read_bytes())
    return out


def _frame_chain(plan: Mapping[str, Any]) -> str:
    """The master scaled to the variant's frame, plus the band if the CMS asked for one (no mark)."""
    w, h = int(plan["width"]), int(plan["height"])
    chain = f"scale={w}:{h}:flags=lanczos,setsar=1"
    band = plan.get("band")
    if band:
        bh, grey = int(band["height"]), int(band["colour"])
        y = bh if band["edge"] == "top" else 0
        chain += f",pad={w}:{h + bh}:0:{y}:color=0x{grey:02x}{grey:02x}{grey:02x}"
    return chain


def canvas(plan: Mapping[str, Any]) -> tuple[int, int]:
    band = plan.get("band")
    return int(plan["width"]), int(plan["height"]) + (int(band["height"]) if band else 0)


def brand_argv(ffmpeg: str, src: Path, mark: Path, dst: Path, plan: Mapping[str, Any], max_bytes: int) -> list[str]:
    """A fixed argument list: the master and the mark in, one WebM out with the mark overlaid, no audio, no metadata."""
    left, top = int(plan["overlay"]["left"]), int(plan["overlay"]["top"])
    graph = f"[0:v]{_frame_chain(plan)}[base];[base][1:v]overlay={left}:{top}:format=auto:eof_action=repeat,format=yuv420p[v]"
    return [
        *_head(ffmpeg, src),
        "-i", str(mark),
        "-filter_complex", graph,
        "-map", "[v]",
        "-an", "-sn", "-dn",
        "-map_metadata", "-1", "-map_chapters", "-1",
        "-fflags", "+bitexact", "-flags:v", "+bitexact",
        "-fps_mode", "passthrough",
        "-c:v", "libvpx", "-crf", "8", "-b:v", "4M", "-deadline", "good", "-cpu-used", "2", "-auto-alt-ref", "0",
        "-fs", str(max_bytes),
        str(dst),
    ]  # fmt: skip


def count_argv(ffmpeg: str, src: Path) -> list[str]:
    return [*_head(ffmpeg, src), "-an", "-fps_mode", "passthrough", "-progress", "pipe:1", "-nostats", "-f", "null", "-"]


def count_frames(ffmpeg: str, src: Path, *, timeout_s: float = VERIFY_TIMEOUT_S) -> int:
    """Decoded video frames in a file (every frame, no rate conversion)."""
    proc = subprocess.run(count_argv(ffmpeg, src), capture_output=True, timeout=timeout_s, check=False)  # noqa: S603 - fixed argument list
    if proc.returncode != 0:
        raise BrandFailure(f"could not count the frames: {proc.stderr.decode(errors='replace').strip()[-200:]}")
    counts = [int(ln.split("=", 1)[1]) for ln in proc.stdout.decode(errors="replace").splitlines() if ln.startswith("frame=") and ln[6:].strip().isdigit()]
    return counts[-1] if counts else 0


def _stats_file(path: Path) -> str:
    text = str(path)
    if any(c in text for c in "'\\:,;[]"):
        raise BrandFailure("the work folder has characters FFmpeg filters cannot take")
    return text


def tiles(w: int, h: int) -> tuple[int, int]:
    """The grid the difference is averaged over: about TILE pixels a side, so a small drawing still stands out."""
    return max(1, w // TILE), max(1, h // TILE)


def stats_argv(ffmpeg: str, master: Path, branded: Path, plan: Mapping[str, Any], files: Mapping[str, Path]) -> list[str]:
    """One FFmpeg run that measures, for every frame, how far the branded copy is from the master without the mark
    (FFmpeg's blend in difference mode): averaged over a grid of small tiles (raw bytes, one per tile and plane), and
    over the mark itself (signalstats, written per frame by the metadata filter)."""
    w, h = canvas(plan)
    tw, th = tiles(w, h)
    ov = plan["overlay"]
    left, top, mw, mh = int(ov["left"]), int(ov["top"]), int(ov["width"]), int(ov["height"])
    graph = (
        f"[0:v]{_frame_chain(plan)},format=yuv444p[r];[1:v]setsar=1,format=yuv444p[b];"
        "[r][b]blend=all_mode=difference:shortest=1,split=2[g][i];"
        f"[g]scale={tw}:{th}:flags=area,format=yuv444p[go];"
        f"[i]crop={mw}:{mh}:{left}:{top},signalstats,metadata=print:file={_stats_file(files['mark'])}[io]"
    )
    head = [*_head(ffmpeg, master), "-i", str(branded), "-filter_complex", graph]
    return [*head, "-map", "[go]", "-f", "rawvideo", "-pix_fmt", "yuv444p", str(files["grid"]), "-map", "[io]", "-f", "null", "-"]


def outside_tiles(plan: Mapping[str, Any]) -> list[int]:
    """Indexes of the grid tiles that do not touch the mark or the margin around it."""
    w, h = canvas(plan)
    tw, th = tiles(w, h)
    ov = plan["overlay"]
    x0, y0 = max(0, int(ov["left"]) - MARGIN), max(0, int(ov["top"]) - MARGIN)
    x1, y1 = min(w, int(ov["left"]) + int(ov["width"]) + MARGIN), min(h, int(ov["top"]) + int(ov["height"]) + MARGIN)
    out: list[int] = []
    for ty in range(th):
        for tx in range(tw):
            ax0, ax1 = tx * w / tw, (tx + 1) * w / tw
            ay0, ay1 = ty * h / th, (ty + 1) * h / th
            if ax1 <= x0 or ax0 >= x1 or ay1 <= y0 or ay0 >= y1:
                out.append(ty * tw + tx)
    return out


def _planes(path: Path) -> list[float]:
    """Per frame, the mean difference averaged over Y, U and V (0-255), from a metadata=print file."""
    out: list[float] = []
    cur: dict[str, float] = {}
    for line in path.read_text(errors="replace").splitlines():
        if line.startswith("frame:"):
            if cur:
                out.append(sum(cur.values()) / 3)
            cur = {}
            continue
        for plane in ("YAVG", "UAVG", "VAVG"):
            key = f"lavfi.signalstats.{plane}="
            if line.startswith(key):
                cur[plane] = float(line[len(key) :])
    if cur:
        out.append(sum(cur.values()) / 3)
    return out


def verify_frames(ffmpeg: str, master: Path, branded: Path, plan: Mapping[str, Any], *, timeout_s: float = VERIFY_TIMEOUT_S) -> dict[str, Any]:
    """Compare every frame of the branded copy with the master's frame without the mark.

    Returns the verification the CMS stores: frame count, frames checked, the smallest change under the mark and the
    largest change elsewhere. Raises BrandFailure when a frame is missing, extra, changed outside the mark or unmarked."""
    w, h = canvas(plan)
    ov = plan["overlay"]
    left, top, mw, mh = int(ov["left"]), int(ov["top"]), int(ov["width"]), int(ov["height"])
    if left < 0 or top < 0 or mw <= 0 or mh <= 0 or left + mw > w or top + mh > h:
        raise BrandFailure("the mark does not fit inside the frame")
    expected, got = count_frames(ffmpeg, master, timeout_s=timeout_s), count_frames(ffmpeg, branded, timeout_s=timeout_s)
    if expected == 0 or got != expected:
        raise BrandFailure(f"the branded copy has {got} frames, the master {expected}")
    tw, th = tiles(w, h)
    plane = tw * th
    keep = outside_tiles(plan)
    work = Path(tempfile.mkdtemp(prefix="verify-", dir=branded.parent))
    try:
        files = {"grid": work / "grid.raw", "mark": work / "mark.txt"}
        problem = _run_bounded(stats_argv(ffmpeg, master, branded, plan, files), timeout_s)
        if problem is not None:
            raise BrandFailure(f"could not compare the frames: {problem}")
        grid = files["grid"].read_bytes() if files["grid"].is_file() else b""
        mark = _planes(files["mark"])
    finally:
        shutil.rmtree(work, ignore_errors=True)
    frames = len(grid) // (plane * 3)
    if not (frames == len(mark) == expected) or len(grid) != frames * plane * 3:
        raise BrandFailure(f"only {min(frames, len(mark))} of {expected} frames were compared")
    min_inside, max_outside = float("inf"), 0.0
    for n in range(frames):
        base = n * plane * 3
        y, u, v = grid[base : base + plane], grid[base + plane : base + 2 * plane], grid[base + 2 * plane : base + 3 * plane]
        outside = float(max((max(y[k], u[k], v[k]) for k in keep), default=0))
        if outside > MAX_OUTSIDE:
            raise BrandFailure(f"frame {n + 1} changed outside the mark (a tile differs by {outside:.0f})")
        if mark[n] < MIN_INSIDE:
            raise BrandFailure(f"frame {n + 1} has no visible mark (mean difference {mark[n]:.2f})")
        min_inside, max_outside = min(min_inside, mark[n]), max(max_outside, outside)
    return {"ok": True, "frames": expected, "checked": expected, "minInside": round(min_inside, 3), "maxOutside": round(max_outside, 3), "metadataStripped": True}


def metadata_tags(ffmpeg: str, path: Path) -> list[str]:
    """The container and stream tags left in a file (ffmetadata), other than the muxer's own name."""
    proc = subprocess.run([*_head(ffmpeg, path), "-f", "ffmetadata", "pipe:1"], capture_output=True, timeout=60, check=False)  # noqa: S603
    lines = [ln.strip() for ln in proc.stdout.decode(errors="replace").splitlines()]
    return [ln for ln in lines if ln and not ln.startswith(";") and not ln.startswith("[") and not ln.lower().startswith("encoder=")]


def brand_variant(ffmpeg: str, master: Path, variant: Mapping[str, Any], work: Path, *, kind: str) -> dict[str, Any]:
    """Render and check one variant. Never raises; never changes the master."""
    before = sha256_bytes(master.read_bytes())
    name = str(variant.get("variant") or "variant")
    result: dict[str, Any] = {"variant": name, "tool": Path(ffmpeg).name}
    try:
        png = base64.b64decode(str(variant["overlay"]["pngBase64"]), validate=True)
        if sha256_bytes(png) != variant["overlay"]["sha256"]:
            raise BrandFailure("the mark sent by the CMS does not match its checksum")
        if png_size(png) != (int(variant["overlay"]["width"]), int(variant["overlay"]["height"])):
            raise BrandFailure("the mark's size does not match the plan")
        mark = work / f"{name}-mark.png"
        mark.write_bytes(png)
        dst = work / f"{name}.webm"
        max_bytes = MAX_BYTES.get(kind, MAX_BYTES["recording"])
        argv = brand_argv(ffmpeg, master, mark, dst, variant, max_bytes)
        result["argvSha256"] = hashlib.sha256("\0".join(argv[1:]).replace(str(work), "<out>").replace(str(master), "<in>").encode()).hexdigest()
        problem = _run_bounded(argv, BRAND_TIMEOUT_S)
        if problem is not None:
            raise BrandFailure(problem)
        if not dst.is_file() or dst.stat().st_size == 0:
            raise BrandFailure("FFmpeg wrote no output")
        if dst.stat().st_size >= max_bytes:
            raise BrandFailure(f"the branded copy reached its size limit ({max_bytes} bytes)")
        left = metadata_tags(ffmpeg, dst)
        if left:
            raise BrandFailure(f"the branded copy still carries metadata ({', '.join(t.split('=')[0] for t in left[:5])})")
        verification = verify_frames(ffmpeg, master, dst, variant)
        data = dst.read_bytes()
        result.update({"status": "ok", "file": str(dst), "bytes": len(data), "sha256": sha256_bytes(data), "verification": verification})
    except BrandFailure as exc:
        result.update({"status": "failed", "reason": str(exc)[:500]})
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as exc:
        result.update({"status": "failed", "reason": f"{type(exc).__name__}: {str(exc)[:300]}"})
    if sha256_bytes(master.read_bytes()) != before:
        result.update({"status": "failed", "reason": "the master changed while it was branded"})
    result.setdefault("argvSha256", hashlib.sha256(b"").hexdigest())
    return result


def branded_body(item: Mapping[str, Any], spec: Mapping[str, Any], variant: Mapping[str, Any], master: tuple[int, int], res: Mapping[str, Any]) -> dict[str, Any]:
    """The CMS ``branded`` body for one variant: the copy and its verification, or the reason it failed."""
    band = variant.get("band")
    if res.get("status") == "ok" and res.get("file") and Path(str(res["file"])).is_file():
        result: dict[str, Any] = {"status": "ok", "contentBase64": base64.b64encode(Path(str(res["file"])).read_bytes()).decode(), "verification": res["verification"]}
    else:
        result = {"status": "failed", "reason": str(res.get("reason") or "the branded copy failed")[:500]}
    return {
        "action": "branded",
        "experimentId": item["experimentId"],
        "assetId": item["assetId"],
        "variant": variant["variant"],
        "masterSha256": spec["masterSha256"],
        "brandDigest": spec["brandDigest"],
        "master": {"width": master[0], "height": master[1]},
        "plan": {
            "width": int(variant["width"]),
            "height": int(variant["height"]),
            "tone": variant["tone"],
            "overlaySha256": variant["overlay"]["sha256"],
            "left": int(variant["overlay"]["left"]),
            "top": int(variant["overlay"]["top"]),
            "band": {"edge": band["edge"], "height": int(band["height"]), "colour": int(band["colour"])} if band else None,
        },
        "job": {"tool": str(res.get("tool") or "ffmpeg")[:80], "argvSha256": str(res["argvSha256"])},
        "result": result,
    }


async def brand_pass(sink: BrandSink, *, ffmpeg: str | None = None, work_dir: Path | None = None, limit: int = 5, skip: set[str] | None = None) -> dict[str, Any]:
    """Brand the clips and recordings the CMS lists as pending. One failure is recorded and the rest go on."""
    tool = ffmpeg or find_ffmpeg()
    summary: dict[str, Any] = {"branded": [], "failed": [], "errors": []}
    if not tool:
        summary["errors"].append({"error": "FFmpeg is not available"})
        return summary
    pending = (await sink.lab_media_brand({"action": "pending", "limit": limit})).get("pending") or []
    base = work_dir or Path(tempfile.mkdtemp(prefix="lab-brand-"))
    for item in pending:
        key = f"{item.get('assetId')}:{item.get('masterSha256')}"
        if skip is not None and key in skip:
            continue
        work = Path(tempfile.mkdtemp(prefix="asset-", dir=base))
        try:
            m = await sink.lab_media_brand({"action": "master", "experimentId": item["experimentId"], "assetId": item["assetId"]})
            data = base64.b64decode(str(m.get("contentBase64") or ""))
            if not data or sha256_bytes(data) != m.get("sha256") or m.get("sha256") != item.get("masterSha256"):
                raise BrandFailure("the master read from the CMS does not match its checksum")
            master = work / f"master.{'mp4' if m.get('contentType') == 'video/mp4' else 'webm'}"
            master.write_bytes(data)
            frames = await asyncio.to_thread(posters, tool, master, work)
            size = png_size(frames[0])
            spec = await sink.lab_media_brand(
                {"action": "spec", "experimentId": item["experimentId"], "assetId": item["assetId"], "master": {"width": size[0], "height": size[1]}, "posters": [base64.b64encode(f).decode() for f in frames]}
            )
            for variant in spec.get("variants") or []:
                res = await asyncio.to_thread(brand_variant, tool, master, variant, work, kind=str(item.get("kind") or "recording"))
                out = await sink.lab_media_brand(branded_body(item, spec, variant, size, res))
                derivative = (out or {}).get("derivative") or {}
                entry = {"assetId": item["assetId"], "variant": variant["variant"], "status": derivative.get("status"), "reason": res.get("reason") or derivative.get("error")}
                (summary["branded"] if derivative.get("status") in ("ready", "published") else summary["failed"]).append(entry)
        except BrandFailure as exc:
            if skip is not None:
                skip.add(key)  # this master cannot be read here; the next pass skips it until the process restarts
            summary["errors"].append({"assetId": item.get("assetId"), "error": str(exc)[:300]})
        except Exception as exc:  # one asset's failure must not stop the others
            summary["errors"].append({"assetId": item.get("assetId"), "error": f"{type(exc).__name__}: {str(exc)[:300]}"})
        finally:
            shutil.rmtree(work, ignore_errors=True)
    if work_dir is None:
        shutil.rmtree(base, ignore_errors=True)
    return summary


async def brand_forever(sink: BrandSink, *, ffmpeg: str, interval_s: float = PASS_INTERVAL_S) -> None:
    """The Lab Manager's background pass (started only where FFmpeg is installed)."""
    skip: set[str] = set()
    while True:
        try:
            out = await brand_pass(sink, ffmpeg=ffmpeg, skip=skip)
            if out["branded"] or out["failed"] or out["errors"]:
                log.info("lab motion branding", extra={"event": "lab_motion_branded", "branded": len(out["branded"]), "failed": len(out["failed"]), "errors": len(out["errors"])})
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # the CMS may be restarting; try again next time
            log.warning(f"lab motion branding pass failed: {exc}", extra={"event": "lab_motion_brand_failed"})
        await asyncio.sleep(interval_s)


def main(argv: Sequence[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="lab_brand_motion", description="MOKS-Labs mark on Lab recordings and clips (bounded FFmpeg).")
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("brand", help="brand what the CMS lists as pending (Lab Manager; SEO_AGENT_CALLBACK_URL and _TOKEN)")
    b.add_argument("--limit", type=int, default=5)
    c = sub.add_parser("check", help="brand one local file with a given mark and plan, and check every frame (no CMS)")
    c.add_argument("--recording", required=True, type=Path)
    c.add_argument("--mark", required=True, type=Path, help="the mark, a PNG")
    c.add_argument("--plan", required=True, help='JSON: {"width", "height", "band", "overlay": {"left", "top"}}')
    c.add_argument("--out", required=True, type=Path)
    a = ap.parse_args(argv)
    if a.cmd == "brand":
        return asyncio.run(_brand_cli(a.limit))
    tool = find_ffmpeg()
    if not tool:
        print(json.dumps({"status": "failed", "reason": "FFmpeg is not available"}))
        return 1
    png = a.mark.read_bytes()
    width, height = png_size(png)
    plan = json.loads(a.plan)
    variant = {**plan, "variant": str(plan.get("variant") or "article"), "overlay": {**plan["overlay"], "pngBase64": base64.b64encode(png).decode(), "sha256": sha256_bytes(png), "width": width, "height": height}}
    a.out.mkdir(parents=True, exist_ok=True)
    res = brand_variant(tool, a.recording, variant, a.out, kind="recording")
    print(json.dumps({k: v for k, v in res.items() if k != "file"}))
    return 0 if res["status"] == "ok" else 1


async def _brand_cli(limit: int) -> int:
    from app.webapp import HttpWebApp

    url, token = os.environ.get("SEO_AGENT_CALLBACK_URL", "").strip(), os.environ.get("SEO_AGENT_CALLBACK_TOKEN", "").strip()
    if not url or not token:
        print(json.dumps({"error": "SEO_AGENT_CALLBACK_URL and SEO_AGENT_CALLBACK_TOKEN must be set"}))
        return 2
    web = HttpWebApp(url, token)
    try:
        out = await brand_pass(web, limit=limit)
    finally:
        await web.close()
    print(json.dumps(out))
    return 0 if not out["errors"] and not out["failed"] else 1


if __name__ == "__main__":
    sys.exit(main())
