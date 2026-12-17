"""MOKS-Labs mark on Lab recordings and clips (KAN-194, KAN-215, D-432): the Lab Manager's bounded FFmpeg pass.

The FFmpeg tests run a real FFmpeg on a generated test video. They skip where FFmpeg is missing, unless
LAB_BRAND_FFMPEG_REQUIRED=1 (set in CI, which installs it), so the regression check for video cannot silently vanish."""

from __future__ import annotations

import base64
import hashlib
import os
import shutil
import subprocess
from pathlib import Path
from typing import Any

import pytest

from app.execution import lab_brand_motion as m

FFMPEG = shutil.which("ffmpeg")
needs_ffmpeg = pytest.mark.skipif(not FFMPEG and os.environ.get("LAB_BRAND_FFMPEG_REQUIRED") != "1", reason="FFmpeg is not installed")
W, H = 640, 360


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def ff(*args: str) -> None:
    assert FFMPEG, "FFmpeg is required here (LAB_BRAND_FFMPEG_REQUIRED=1)"
    subprocess.run([FFMPEG, "-nostdin", "-loglevel", "error", "-y", *args], check=True, timeout=120)  # noqa: S603 - test-built argument list


@pytest.fixture
def media(tmp_path: Path) -> dict[str, Path]:
    rec, mark = tmp_path / "rec.webm", tmp_path / "mark.png"
    ff("-f", "lavfi", "-i", f"testsrc=size={W}x{H}:rate=15", "-t", "2", "-metadata", "title=private-run-title", "-c:v", "libvpx", "-b:v", "1M", str(rec))
    ff("-f", "lavfi", "-i", "color=c=white@0.6:s=120x32,format=rgba", "-frames:v", "1", str(mark))
    work = tmp_path / "work"
    work.mkdir()
    return {"rec": rec, "mark": mark, "work": work}


def variant(mark: Path, *, band: dict[str, Any] | None = None, left: int = 500, top: int = 320, name: str = "article") -> dict[str, Any]:
    png = mark.read_bytes()
    return {
        "variant": name,
        "width": W,
        "height": H,
        "band": band,
        "tone": "dark",
        "overlay": {"pngBase64": base64.b64encode(png).decode(), "sha256": sha(png), "left": left, "top": top, "width": 120, "height": 32},
    }


def test_png_size_reads_the_header_and_refuses_anything_else() -> None:
    png = b"\x89PNG\r\n\x1a\n" + b"\x00\x00\x00\rIHDR" + (1280).to_bytes(4, "big") + (720).to_bytes(4, "big") + b"\x08\x06\x00\x00\x00"
    assert m.png_size(png) == (1280, 720)
    with pytest.raises(m.BrandFailure):
        m.png_size(b"GIF89a" + b"\x00" * 30)


def test_the_brand_command_is_fixed_and_bounded() -> None:
    v = {"width": 1280, "height": 720, "band": {"edge": "bottom", "height": 48, "colour": 18}, "overlay": {"left": 1100, "top": 726}}
    argv = m.brand_argv("/usr/bin/ffmpeg", Path("/in/m.webm"), Path("/w/mark.png"), Path("/w/out.webm"), v, 1000)
    joined = " ".join(argv)
    assert argv[argv.index("-fs") + 1] == "1000"
    assert "-an" in argv and argv[argv.index("-map_metadata") + 1] == "-1" and argv[argv.index("-map_chapters") + 1] == "-1"
    assert "scale=1280:720" in joined and "pad=1280:768:0:0:color=0x121212" in joined and "overlay=1100:726" in joined
    assert argv[-1] == "/w/out.webm" and argv.count("-i") == 2
    top = m.brand_argv("ffmpeg", Path("a"), Path("b"), Path("c"), {**v, "band": {"edge": "top", "height": 48, "colour": 200}}, 1)
    assert "pad=1280:768:0:48:color=0xc8c8c8" in " ".join(top)


@needs_ffmpeg
@pytest.mark.parametrize("band", [None, {"edge": "bottom", "height": 40, "colour": 18}, {"edge": "top", "height": 40, "colour": 200}])
def test_a_recording_is_branded_on_every_frame_and_the_master_is_untouched(media: dict[str, Path], band: dict[str, Any] | None) -> None:
    top = 320 if band is None else 364 if band["edge"] == "bottom" else 4
    before = sha(media["rec"].read_bytes())
    res = m.brand_variant(FFMPEG or "ffmpeg", media["rec"], variant(media["mark"], band=band, top=top), media["work"], kind="recording")
    assert res["status"] == "ok", res
    v = res["verification"]
    assert v["frames"] == v["checked"] == 30 and v["maxOutside"] <= m.MAX_OUTSIDE and v["minInside"] >= m.MIN_INSIDE and v["metadataStripped"]
    out = Path(res["file"])
    assert out.read_bytes()[:4] == b"\x1aE\xdf\xa3" and res["sha256"] != before
    assert m.metadata_tags(FFMPEG or "ffmpeg", out) == [] and m.metadata_tags(FFMPEG or "ffmpeg", media["rec"]) == ["title=private-run-title"]
    assert sha(media["rec"].read_bytes()) == before
    assert m.count_frames(FFMPEG or "ffmpeg", out) == 30


@needs_ffmpeg
def test_posters_are_the_first_and_last_frames_at_the_masters_size(media: dict[str, Path]) -> None:
    first, last = m.posters(FFMPEG or "ffmpeg", media["rec"], media["work"])
    assert m.png_size(first) == m.png_size(last) == (W, H) and first != last


@needs_ffmpeg
def test_something_drawn_outside_the_mark_is_refused(media: dict[str, Path]) -> None:
    tampered = media["work"] / "tampered.webm"
    ff("-i", str(media["rec"]), "-i", str(media["mark"]), "-filter_complex", "[0:v][1:v]overlay=500:320,drawbox=x=40:y=40:w=40:h=16:color=red:t=fill[v]", "-map", "[v]", "-c:v", "libvpx", "-crf", "8", "-b:v", "4M", str(tampered))
    with pytest.raises(m.BrandFailure, match="outside the mark"):
        m.verify_frames(FFMPEG or "ffmpeg", media["rec"], tampered, variant(media["mark"]))


@needs_ffmpeg
def test_a_copy_without_the_mark_or_with_lost_frames_is_refused(media: dict[str, Path]) -> None:
    plain = media["work"] / "plain.webm"
    ff("-i", str(media["rec"]), "-c:v", "libvpx", "-crf", "8", "-b:v", "4M", str(plain))
    with pytest.raises(m.BrandFailure, match="no visible mark"):
        m.verify_frames(FFMPEG or "ffmpeg", media["rec"], plain, variant(media["mark"]))
    short = media["work"] / "short.webm"
    ff("-i", str(media["rec"]), "-i", str(media["mark"]), "-filter_complex", "[0:v][1:v]overlay=500:320,trim=end_frame=20[v]", "-map", "[v]", "-c:v", "libvpx", "-b:v", "4M", str(short))
    with pytest.raises(m.BrandFailure, match="frames"):
        m.verify_frames(FFMPEG or "ffmpeg", media["rec"], short, variant(media["mark"]))


@needs_ffmpeg
def test_a_mark_that_does_not_match_its_checksum_or_does_not_fit_fails_without_output(media: dict[str, Path]) -> None:
    bad = variant(media["mark"])
    bad["overlay"]["sha256"] = "0" * 64
    res = m.brand_variant(FFMPEG or "ffmpeg", media["rec"], bad, media["work"], kind="recording")
    assert res["status"] == "failed" and "checksum" in res["reason"] and "file" not in res
    res = m.brand_variant(FFMPEG or "ffmpeg", media["rec"], variant(media["mark"], left=600), media["work"], kind="recording")
    assert res["status"] == "failed"


def test_a_missing_ffmpeg_fails_the_variant_and_leaves_the_master(tmp_path: Path) -> None:
    rec = tmp_path / "rec.webm"
    rec.write_bytes(b"\x1aE\xdf\xa3" + b"v" * 64)
    png = b"\x89PNG\r\n\x1a\n" + b"\x00\x00\x00\rIHDR" + (120).to_bytes(4, "big") + (32).to_bytes(4, "big") + b"\x08\x06\x00\x00\x00"
    v = {"variant": "article", "width": W, "height": H, "band": None, "tone": "dark", "overlay": {"pngBase64": base64.b64encode(png).decode(), "sha256": sha(png), "left": 500, "top": 320, "width": 120, "height": 32}}
    res = m.brand_variant(str(tmp_path / "no-ffmpeg"), rec, v, tmp_path, kind="recording")
    assert res["status"] == "failed" and "start" in res["reason"]
    assert rec.read_bytes() == b"\x1aE\xdf\xa3" + b"v" * 64


class Sink:
    """The CMS side of POST /lab/media/brand, as far as the pass needs it."""

    def __init__(self, master: bytes, mark: Path, *, master_sha: str | None = None) -> None:
        self.master, self.mark = master, mark
        self.master_sha = master_sha or sha(master)
        self.calls: list[dict[str, Any]] = []

    async def lab_media_brand(self, body: dict[str, Any]) -> dict[str, Any]:
        self.calls.append(body)
        a = body["action"]
        if a == "pending":
            return {"pending": [{"experimentId": "exp-1", "assetId": "00000000-0000-4000-8000-000000000001", "kind": "recording", "masterSha256": sha(self.master), "bytes": len(self.master)}]}
        if a == "master":
            return {"assetId": body["assetId"], "kind": "recording", "contentType": "video/webm", "sha256": self.master_sha, "contentBase64": base64.b64encode(self.master).decode()}
        if a == "spec":
            assert body["master"] == {"width": W, "height": H} and len(body["posters"]) == 2
            return {"assetId": body["assetId"], "kind": "recording", "masterSha256": sha(self.master), "brandVersion": 2, "brandDigest": "d" * 64, "variants": [variant(self.mark), variant(self.mark, name="download")]}
        if a == "branded":
            ok = body["result"]["status"] == "ok"
            return {"derivative": {"status": "ready" if ok else "failed", "error": None if ok else body["result"]["reason"]}, "complete": ok, "replay": False}
        raise AssertionError(a)


@needs_ffmpeg
async def test_the_pass_reads_the_master_asks_what_to_draw_and_sends_each_branded_copy(media: dict[str, Path]) -> None:
    sink = Sink(media["rec"].read_bytes(), media["mark"])
    out = await m.brand_pass(sink, ffmpeg=FFMPEG, work_dir=media["work"])
    assert [c["action"] for c in sink.calls] == ["pending", "master", "spec", "branded", "branded"]
    assert [b["variant"] for b in out["branded"]] == ["article", "download"] and not out["failed"] and not out["errors"]
    sent = [c for c in sink.calls if c["action"] == "branded"]
    for body in sent:
        assert body["masterSha256"] == sha(media["rec"].read_bytes()) and body["brandDigest"] == "d" * 64
        assert body["plan"]["overlaySha256"] == sha(media["mark"].read_bytes()) and body["plan"]["band"] is None
        assert body["result"]["verification"]["checked"] == body["result"]["verification"]["frames"] == 30
        assert base64.b64decode(body["result"]["contentBase64"])[:4] == b"\x1aE\xdf\xa3"
    assert list(media["work"].iterdir()) == []  # nothing of the master is left behind


async def test_a_master_that_does_not_match_its_checksum_is_never_branded(tmp_path: Path) -> None:
    mark = tmp_path / "mark.png"
    mark.write_bytes(b"\x89PNG\r\n\x1a\n")
    sink = Sink(b"\x1aE\xdf\xa3" + b"x" * 32, mark, master_sha="0" * 64)
    skip: set[str] = set()
    out = await m.brand_pass(sink, ffmpeg="/usr/bin/true", work_dir=tmp_path, skip=skip)
    assert [c["action"] for c in sink.calls] == ["pending", "master"] and out["errors"] and "checksum" in out["errors"][0]["error"]
    assert skip  # the next pass in this process does not read it again
    await m.brand_pass(sink, ffmpeg="/usr/bin/true", work_dir=tmp_path, skip=skip)
    assert [c["action"] for c in sink.calls] == ["pending", "master", "pending"]


async def test_without_ffmpeg_the_pass_asks_the_cms_for_nothing(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(m, "find_ffmpeg", lambda: None)
    sink = Sink(b"x", tmp_path / "mark.png")
    out = await m.brand_pass(sink, work_dir=tmp_path)
    assert sink.calls == [] and out["errors"] == [{"error": "FFmpeg is not available"}]
