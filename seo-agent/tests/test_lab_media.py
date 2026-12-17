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


class Sink:
    """The CMS callback as the Lab Manager sees it: records each body, keeps recordings unless told to quarantine."""

    def __init__(self, quarantine: set[str] | None = None, fail: set[str] | None = None) -> None:
        self.bodies: list[dict] = []
        self.quarantine = quarantine or set()
        self.fail = fail or set()

    async def lab_media(self, experiment_id: str, body: dict) -> dict:
        assert experiment_id == "e1"
        self.bodies.append(body)
        name = body.get("artifact", {}).get("name", "")
        if name in self.fail:
            raise RuntimeError("CMS said 409")
        status = "quarantined" if name in self.quarantine else "pending"
        return {"asset": {"id": f"a{len(self.bodies)}", "status": status}, "blocked": status == "quarantined", "findings": []}


def manifest(tmp_path: Path) -> dict:
    ev = evidence(tmp_path, {"kind": "job-xvfb", "number": 92, "session": "lab-job"})
    return lab_media.capture_manifest(ev, tmp_path / "out", run_id="11111111-1111-4111-8111-111111111111", captured_at="2026-12-17T10:00:00Z")


def test_capture_bodies_match_the_cms_capture_input(tmp_path: Path) -> None:
    bodies = {b["kind"]: b for b in lab_media.capture_bodies(manifest(tmp_path))}
    assert sorted(bodies) == ["recording", "screenshot", "terminal"]
    shot = bodies["screenshot"]
    assert set(shot) == {"action", "runId", "kind", "capturedAt", "display", "recipe", "artifact", "contentBase64", "textLayer"}
    assert shot["recipe"] == {"id": "browser-screenshot", "version": "1", "step": "page.png"}
    assert shot["textLayer"] == "Example Domain" and shot["artifact"]["sha256"] == sha(b"\x89PNG\r\n\x1a\n" + b"x" * 64)
    assert bodies["terminal"]["text"] == "tool 1.2.3\n" and "contentBase64" not in bodies["terminal"]
    assert bodies["terminal"]["recipe"]["step"] == "version"


def test_a_file_changed_after_the_manifest_is_not_sent(tmp_path: Path) -> None:
    m = manifest(tmp_path)
    (tmp_path / "out" / "page.png").write_bytes(b"something else")
    assert "screenshot" not in [b["kind"] for b in lab_media.capture_bodies(m)]


async def test_send_captures_then_renders_each_kept_recording(tmp_path: Path) -> None:
    sink = Sink()
    out = await lab_media.send_captures(
        sink, "e1", manifest(tmp_path), work_dir=tmp_path / "r", ffmpeg=str(tmp_path / "no-ffmpeg"), now=lambda: "2026-12-17T10:05:00Z"
    )
    assert [s["kind"] for s in out["sent"]] == ["screenshot", "recording", "terminal"]
    renders = [b for b in sink.bodies if b["action"] == "render"]
    # No FFmpeg here: each render is sent as failed with the reason, from the recording's asset, and nothing else changes.
    assert [(b["kind"], b["sourceAssetId"], b["result"]["status"]) for b in renders] == [("clip", "a2", "failed"), ("gif", "a2", "failed")]
    assert "FFmpeg" in renders[0]["result"]["reason"] and renders[0]["job"]["limits"]["seconds"] == 30
    assert [r["name"] for r in out["refused"]] == ["big.png"] and out["errors"] == []


async def test_a_quarantined_recording_is_never_rendered_and_one_failure_does_not_stop_the_rest(tmp_path: Path) -> None:
    sink = Sink(quarantine={"rec.webm"}, fail={"page.png"})
    out = await lab_media.send_captures(sink, "e1", manifest(tmp_path), work_dir=tmp_path / "r")
    assert [e["name"] for e in out["errors"]] == ["page.png"]
    assert [s["kind"] for s in out["sent"]] == ["recording", "terminal"] and out["rendered"] == []
    assert all(b["action"] == "capture" for b in sink.bodies)


def make_recording(rec: Path) -> None:
    subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=10", "-t", "2", "-y", str(rec)], check=True)  # noqa: S603, S607


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="FFmpeg is not installed here (the GUI image CI renders for real)")
async def test_a_real_clip_is_sent_when_ffmpeg_is_present(tmp_path: Path) -> None:
    m = manifest(tmp_path)
    rec = tmp_path / "out" / "rec.webm"
    make_recording(rec)
    data = rec.read_bytes()
    for c in m["captures"]:
        if c["kind"] == "recording":
            c["sha256"], c["bytes"] = sha(data), len(data)
    sink = Sink()
    out = await lab_media.send_captures(sink, "e1", m, renders=("gif",), work_dir=tmp_path / "r")
    assert out["rendered"] == [{"kind": "gif", "source": "a2", "status": "ok", "assetId": "a4"}]
    assert next(b for b in sink.bodies if b["action"] == "render")["result"]["contentBase64"]


async def test_the_lab_manager_sends_a_runs_media(tmp_path: Path) -> None:
    from app.execution.lab import LabManager

    ev = evidence(tmp_path, {"kind": "job-xvfb", "number": 92, "session": "lab-job"})
    sink = Sink()
    out = await LabManager.send_media(
        object.__new__(LabManager),
        sink,
        experiment_id="e1",
        run_id="11111111-1111-4111-8111-111111111111",
        evidence=ev,
        out_dir=tmp_path / "out",
        captured_at="2026-12-17T10:00:00Z",
        renders=(),
    )
    assert len(out["sent"]) == 3 and [b["action"] for b in sink.bodies] == ["capture"] * 3


async def test_a_personal_session_sends_nothing(tmp_path: Path) -> None:
    ev = evidence(tmp_path, {"kind": "xrdp", "number": 10, "session": "owner"})
    m = lab_media.capture_manifest(ev, tmp_path / "out", run_id="r", captured_at="2026-12-17T10:00:00Z")
    sink = Sink()
    out = await lab_media.send_captures(sink, "e1", m)
    # Screenshots and recordings are refused; only step output (not a screen capture) may still go, and the CMS
    # records the display it came from.
    assert all(b["kind"] == "terminal" for b in sink.bodies) and {r["name"] for r in out["refused"]} >= {"page.png", "rec.webm"}


def test_cli_upload_needs_the_cms_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    monkeypatch.delenv("SEO_AGENT_CALLBACK_URL", raising=False)
    monkeypatch.delenv("SEO_AGENT_CALLBACK_TOKEN", raising=False)
    path = tmp_path / "m.json"
    path.write_text(json.dumps(manifest(tmp_path)))
    assert lab_media.main(["upload", "--manifest", str(path), "--experiment-id", "e1"]) == 2
    assert "SEO_AGENT_CALLBACK_URL" in capsys.readouterr().out
