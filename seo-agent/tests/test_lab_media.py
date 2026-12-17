"""Lab experiment media on the Lab side (KAN-215, D-420): capture manifest and bounded FFmpeg renders."""

from __future__ import annotations

import hashlib
import json
import shutil
import subprocess
from pathlib import Path

import pytest

from app.execution import lab_media, lab_recipe_runner


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def evidence(tmp: Path, display: dict | None) -> dict:
    out = tmp / "out"
    out.mkdir()
    png = b"\x89PNG\r\n\x1a\n" + b"x" * 64
    (out / "page.png").write_bytes(png)
    (out / "page.png.text.txt").write_text("Example Domain")
    webm = b"\x1aE\xdf\xa3" + b"v" * 64
    (out / "rec.webm").write_bytes(webm)
    return {
        "recipe": {"id": "browser-screenshot", "version": "1"},
        "display": display,
        "artifacts": [
            {"name": "page.png", "present": True, "bytes": len(png), "sha256": sha(png)},
            {"name": "rec.webm", "present": True, "bytes": len(webm), "sha256": sha(webm), "kind": "recording"},
            {"name": "big.png", "present": True, "bytes": 99, "sha256": "0" * 64, "overLimit": True},
        ],
        "steps": [{"id": "version", "kind": "run", "status": "passed", "excerpt": "tool 1.2.3\n"}],
    }


def test_display_record_names_only_the_jobs_own_display() -> None:
    assert lab_recipe_runner.display_record(None) == {"kind": "headless", "number": None, "session": "lab-job"}
    assert lab_recipe_runner.display_record(":95") == {"kind": "job-xvfb", "number": 95, "session": "lab-job"}
    assert lab_recipe_runner.display_record("host:0")["kind"] == "other"


@pytest.mark.parametrize(
    ("display", "ok"),
    [
        ({"kind": "headless", "number": None, "session": "lab-job"}, True),
        ({"kind": "job-xvfb", "number": 90, "session": "lab-job"}, True),
        ({"kind": "job-xvfb", "number": 0, "session": "lab-job"}, False),  # the owner's GNOME session
        ({"kind": "job-xvfb", "number": 10, "session": "lab-job"}, False),  # xrdp
        ({"kind": "job-xvfb", "number": 95, "session": "xrdp"}, False),
        ({"kind": "other", "number": None, "session": "lab-job"}, False),
        (None, False),  # missing display
    ],
)
def test_only_the_isolated_display_may_be_captured(display: dict | None, ok: bool) -> None:
    assert lab_media.display_allowed(display)[0] is ok


def test_manifest_lists_safe_captures_and_refuses_the_rest(tmp_path: Path) -> None:
    ev = evidence(tmp_path, {"kind": "job-xvfb", "number": 92, "session": "lab-job"})
    m = lab_media.capture_manifest(ev, tmp_path / "out", run_id="r1", captured_at="2026-12-17T10:00:00Z")
    kinds = sorted(c["kind"] for c in m["captures"])
    assert kinds == ["recording", "screenshot", "terminal"]
    shot = next(c for c in m["captures"] if c["kind"] == "screenshot")
    assert shot["textLayerFile"].endswith("page.png.text.txt")
    assert [r["name"] for r in m["refused"]] == ["big.png"]
    term = next(c for c in m["captures"] if c["kind"] == "terminal")
    assert term["sha256"] == sha(b"tool 1.2.3\n")


def test_manifest_refuses_every_capture_from_a_personal_session(tmp_path: Path) -> None:
    ev = evidence(tmp_path, {"kind": "job-xvfb", "number": 10, "session": "lab-job"})
    m = lab_media.capture_manifest(ev, tmp_path / "out", run_id="r1", captured_at="2026-12-17T10:00:00Z")
    assert not m["displayAllowed"]
    assert not [c for c in m["captures"] if c["kind"] in ("screenshot", "recording")]
    assert all("capture refused" in r["reason"] for r in m["refused"] if r["name"] != "big.png")


def test_ffmpeg_argv_is_bounded() -> None:
    argv = lab_media.ffmpeg_argv("/usr/bin/ffmpeg", "gif", Path("/in/rec.webm"), Path("/out/rec.gif"))
    assert argv[argv.index("-t") + 1] == "10" and argv[argv.index("-fs") + 1] == str(lab_media.MAX_BYTES["gif"])
    assert "fps=10" in argv[argv.index("-vf") + 1] and "-nostdin" in argv


def test_a_missing_ffmpeg_fails_the_render_and_leaves_the_recording(tmp_path: Path) -> None:
    rec = tmp_path / "rec.webm"
    rec.write_bytes(b"\x1aE\xdf\xa3data")
    before = rec.read_bytes()
    res = lab_media.render("gif", rec, tmp_path / "renders", ffmpeg=str(tmp_path / "no-ffmpeg"))
    assert res["status"] == "failed" and rec.read_bytes() == before


def test_a_failed_encoding_leaves_the_recording_intact(tmp_path: Path) -> None:
    fake = tmp_path / "ffmpeg"
    fake.write_text("#!/bin/sh\necho 'Invalid data found when processing input' >&2\nexit 1\n")
    fake.chmod(0o755)
    rec = tmp_path / "rec.webm"
    rec.write_bytes(b"\x1aE\xdf\xa3not really a video")
    before = rec.read_bytes()
    res = lab_media.render("gif", rec, tmp_path / "renders", ffmpeg=str(fake))
    assert res["status"] == "failed" and "exited 1" in res["reason"]
    assert res["sourceUnchanged"] is True and rec.read_bytes() == before
    assert not list((tmp_path / "renders").iterdir()), "a failed render left files behind"


def test_a_render_that_runs_too_long_is_stopped(tmp_path: Path) -> None:
    fake = tmp_path / "ffmpeg"
    fake.write_text("#!/bin/sh\nsleep 30\n")
    fake.chmod(0o755)
    rec = tmp_path / "rec.webm"
    rec.write_bytes(b"\x1aE\xdf\xa3x")
    res = lab_media.render("clip", rec, tmp_path / "renders", ffmpeg=str(fake), timeout_s=0.5)
    assert res["status"] == "failed" and "did not finish" in res["reason"]


def test_an_oversized_output_is_refused(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(lab_media.MAX_BYTES, "gif", 10)
    fake = tmp_path / "ffmpeg"
    fake.write_text('#!/bin/sh\nfor last; do :; done\nhead -c 64 /dev/zero > "$last"\n')
    fake.chmod(0o755)
    rec = tmp_path / "rec.webm"
    rec.write_bytes(b"\x1aE\xdf\xa3x")
    res = lab_media.render("gif", rec, tmp_path / "renders", ffmpeg=str(fake))
    assert res["status"] == "failed" and "size limit" in res["reason"]


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg not installed")
def test_a_real_gif_from_a_real_recording(tmp_path: Path) -> None:
    rec = tmp_path / "rec.webm"
    subprocess.run(  # noqa: S603 - fixed argument list
        [shutil.which("ffmpeg"), "-nostdin", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=duration=2:size=320x200:rate=10", "-c:v", "libvpx", str(rec)],
        check=True,
        timeout=60,
    )
    res = lab_media.render("gif", rec, tmp_path / "renders")
    assert res["status"] == "ok", res
    data = Path(res["file"]).read_bytes()
    assert data[:6] in (b"GIF89a", b"GIF87a") and res["sha256"] == sha(data) and res["sourceUnchanged"]


def test_cli_manifest(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    ev = evidence(tmp_path, {"kind": "headless", "number": None, "session": "lab-job"})
    path = tmp_path / "ev.json"
    path.write_text(json.dumps(ev))
    assert lab_media.main(["manifest", "--evidence", str(path), "--out", str(tmp_path / "out"), "--run-id", "r", "--captured-at", "2026-12-17T10:00:00Z"]) == 0
    assert json.loads(capsys.readouterr().out)["schema"] == lab_media.MEDIA_SCHEMA
