"""Entrypoint inside ephemeral `seo-lab-*` Kubernetes Jobs (namespace `jithendar`).

Runs one command (either `sandbox` or allowlisted read-only `k3s-ro`), redacts all text and asciinema `.cast` frames
BEFORE rendering PNG (`freeze`) or animated GIF (`agg`), and POSTs the result to `LAB_CALLBACK_URL` with the one-time
bearer token `LAB_CALLBACK_TOKEN`.
"""

from __future__ import annotations

import base64
import json
import os
import shutil
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

from app.execution.lab import LabValidationError, redact_terminal_output, validate_k3s_ro_command

MAX_MEDIA_BYTES = 4 * 1024 * 1024  # 4 MiB cap per screenshot/GIF


# The lab pod's root filesystem is read-only; only /tmp (an emptyDir) can be written. A sandbox command starts in a
# fresh, empty folder there, as a reader would run it: before D-195 it started in the image's WORKDIR /srv, and an
# article's `mkdir -p skills/...` failed with "Read-only file system" (KAN-35).
SCRATCH_ROOT = "/tmp"  # noqa: S108 - the pod's emptyDir


def _run_command(mode: str, command: str, timeout_s: int, scratch_root: str = SCRATCH_ROOT) -> tuple[int, str, str]:
    if mode == "k3s-ro":
        argv = validate_k3s_ro_command(command)
        proc = subprocess.run(argv, capture_output=True, text=True, timeout=timeout_s, check=False)  # noqa: S603
    else:
        with tempfile.TemporaryDirectory(prefix="work-", dir=scratch_root) as work:
            proc = subprocess.run(["/bin/bash", "-lc", command], cwd=work, capture_output=True, text=True, timeout=timeout_s, check=False)  # noqa: S603
    return proc.returncode, proc.stdout or "", proc.stderr or ""


def _render_png(command: str, output: str, workdir: Path) -> bytes | None:
    if not shutil.which("freeze"):
        return None
    transcript = f"$ {command}\n{output}".strip()[:6000]
    src = workdir / "out.txt"
    dst = workdir / "out.png"
    src.write_text(transcript, encoding="utf-8")
    proc = subprocess.run(  # noqa: S603
        ["freeze", "--window", "--theme", "dracula", "--language", "bash", "-o", str(dst), str(src)],  # noqa: S607
        capture_output=True,
        timeout=20,
        check=False,
    )
    if proc.returncode == 0 and dst.is_file() and dst.stat().st_size <= MAX_MEDIA_BYTES:
        return dst.read_bytes()
    return None


def _render_gif(command: str, output: str, workdir: Path) -> bytes | None:
    """Build a redacted asciinema v2 `.cast` from the redacted command + output lines and render via `agg`."""
    if not shutil.which("agg"):
        return None
    cast = workdir / "out.cast"
    dst = workdir / "out.gif"
    header = {"version": 2, "width": 100, "height": 26, "title": command[:80]}
    lines = [json.dumps(header)]
    t = 0.1
    lines.append(json.dumps([round(t, 2), "o", f"$ {command}\r\n"]))
    t += 0.4
    for raw_line in output.splitlines()[:60]:
        lines.append(json.dumps([round(t, 2), "o", f"{raw_line}\r\n"]))
        t += 0.15
    lines.append(json.dumps([round(t + 1.2, 2), "o", ""]))
    cast.write_text("\n".join(lines) + "\n", encoding="utf-8")
    proc = subprocess.run(  # noqa: S603
        ["agg", "--theme", "dracula", "--font-size", "14", str(cast), str(dst)],  # noqa: S607
        capture_output=True,
        timeout=25,
        check=False,
    )
    if proc.returncode == 0 and dst.is_file() and dst.stat().st_size <= MAX_MEDIA_BYTES:
        return dst.read_bytes()
    return None


def _post_callback(url: str, token: str, payload: dict[str, object]) -> None:
    data = json.dumps(payload).encode("utf-8")
    if not url.startswith(("http://", "https://")):
        raise ValueError(f"Unsupported callback scheme: {url}")
    req = urllib.request.Request(  # noqa: S310
        url,
        data=data,
        method="POST",
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {token}"},
    )
    with urllib.request.urlopen(req, timeout=15) as resp:  # noqa: S310
        resp.read()


def main() -> int:
    mode = os.environ.get("LAB_MODE", "sandbox").strip()
    command = os.environ.get("LAB_COMMAND", "").strip()
    capture = os.environ.get("LAB_CAPTURE", "none").strip().lower()
    callback_url = os.environ.get("LAB_CALLBACK_URL", "").strip()
    callback_token = os.environ.get("LAB_CALLBACK_TOKEN", "").strip()
    timeout_s = max(5, min(120, int(os.environ.get("LAB_TIMEOUT_SECONDS", "30"))))

    payload: dict[str, object] = {"exit_code": 1, "stdout": "", "stderr": "", "media_mime": None, "media_b64": None}
    try:
        rc, stdout, stderr = _run_command(mode, command, timeout_s)
        red_out = redact_terminal_output(stdout)[:12_000]
        red_err = redact_terminal_output(stderr)[:4_000]
        payload.update({"exit_code": rc, "stdout": red_out, "stderr": red_err})
        combined = (red_out + ("\n" + red_err if red_err else "")).strip()
        if capture in ("png", "gif") and combined:
            with tempfile.TemporaryDirectory(prefix="lab-", dir="/tmp") as tmp:
                workdir = Path(tmp)
                if capture == "gif":
                    raw = _render_gif(redact_terminal_output(command), combined, workdir)
                    if raw:
                        payload["media_mime"] = "image/gif"
                        payload["media_b64"] = base64.b64encode(raw).decode("ascii")
                if not payload["media_b64"]:
                    raw = _render_png(redact_terminal_output(command), combined, workdir)
                    if raw:
                        payload["media_mime"] = "image/png"
                        payload["media_b64"] = base64.b64encode(raw).decode("ascii")
    except (LabValidationError, subprocess.TimeoutExpired, OSError) as e:
        payload["stderr"] = redact_terminal_output(str(e))[:2000]
        payload["exit_code"] = 124 if isinstance(e, subprocess.TimeoutExpired) else 2

    if callback_url and callback_token:
        _post_callback(callback_url, callback_token, payload)
    return 0


if __name__ == "__main__":
    sys.exit(main())
