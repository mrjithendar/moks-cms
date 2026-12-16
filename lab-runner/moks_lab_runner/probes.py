"""Capability probes and host facts. Each probe runs a fixed command with no shell and a short timeout, as the runner's
own user, and reads nothing of the personal desktop account. A missing tool is `ok: false` with the reason."""

from __future__ import annotations

import os
import platform
import re
import shutil
import subprocess
from collections.abc import Callable, Sequence
from typing import Any

TIMEOUT_S = 15
_VERSION_RE = re.compile(r"(\d+(?:\.\d+){1,3})")

Runner = Callable[[Sequence[str]], tuple[int, str]]


def run(argv: Sequence[str]) -> tuple[int, str]:
    env = {"PATH": "/usr/local/bin:/usr/bin:/bin", "LANG": "C.UTF-8"}
    for key in ("HOME", "XDG_RUNTIME_DIR"):
        if key in os.environ:
            env[key] = os.environ[key]
    try:
        done = subprocess.run(list(argv), capture_output=True, text=True, timeout=TIMEOUT_S, env=env, check=False, stdin=subprocess.DEVNULL)
    except FileNotFoundError:
        return 127, "not installed"
    except subprocess.TimeoutExpired:
        return 124, "timed out"
    except OSError as exc:
        return 126, type(exc).__name__
    return done.returncode, (done.stdout or done.stderr or "")[:2000]


def _first_version(text: str) -> str | None:
    m = _VERSION_RE.search(text)
    return m.group(1)[:40] if m else None


def _cap(cap_id: str, ok: bool, detail: str, version: str | None = None) -> dict[str, Any]:
    out: dict[str, Any] = {"id": cap_id, "ok": ok, "detail": detail[:200]}
    if version:
        out["version"] = version
    return out


def _version_probe(cap_id: str, argv: Sequence[str], runner: Runner) -> dict[str, Any]:
    if shutil.which(argv[0], path="/usr/local/bin:/usr/bin:/bin") is None:
        return _cap(cap_id, False, f"{argv[0]} not installed")
    code, out = runner(argv)
    version = _first_version(out)
    if code != 0:
        return _cap(cap_id, False, f"{argv[0]} exited {code}")
    return _cap(cap_id, True, f"{argv[0]} works", version)


def _podman(runner: Runner) -> dict[str, Any]:
    if shutil.which("podman", path="/usr/local/bin:/usr/bin:/bin") is None:
        return _cap("container.podman.rootless", False, "podman not installed")
    code, out = runner(["podman", "info", "--format", "{{.Host.Security.Rootless}} {{.Version.Version}}"])
    if code != 0:
        return _cap("container.podman.rootless", False, f"podman info exited {code}")
    words = out.split()
    if not words or words[0] != "true":
        return _cap("container.podman.rootless", False, "podman is not running rootless for this user")
    return _cap("container.podman.rootless", True, "rootless podman works", _first_version(" ".join(words[1:])))


def _present(cap_id: str, names: Sequence[str]) -> dict[str, Any]:
    for name in names:
        if shutil.which(name, path="/usr/local/bin:/usr/bin:/bin"):
            return _cap(cap_id, True, f"{name} present")
    return _cap(cap_id, False, f"{' or '.join(names)} not installed")


def capabilities(runner: Runner = run) -> list[dict[str, Any]]:
    return [
        _cap("linux.cli", True, "the runner itself"),
        _version_probe("lang.python3", ["python3", "--version"], runner),
        _version_probe("lang.node", ["node", "--version"], runner),
        _version_probe("tool.git", ["git", "--version"], runner),
        _podman(runner),
        _present("gui.xvfb", ["Xvfb"]),
        _present("browser.chromium", ["chromium", "chromium-browser", "google-chrome"]),
        _present("browser.firefox", ["firefox"]),
    ]


def _meminfo_bytes() -> int:
    try:
        with open("/proc/meminfo", encoding="ascii") as handle:
            for line in handle:
                if line.startswith("MemTotal:"):
                    return int(line.split()[1]) * 1024
    except (OSError, ValueError, IndexError):
        pass
    return 0


def _os_name() -> str:
    try:
        info = platform.freedesktop_os_release()
    except OSError:
        return platform.system()
    return str(info.get("PRETTY_NAME") or info.get("NAME") or platform.system())[:80]


def host_facts(state_dir: str = "/var/lib/moks-lab-runner") -> dict[str, Any]:
    try:
        disk_free = shutil.disk_usage(state_dir).free
    except OSError:
        disk_free = 0
    return {
        "os": _os_name(),
        "kernel": platform.release()[:80],
        "arch": platform.machine()[:20],
        "cpus": os.cpu_count() or 0,
        "memoryBytes": _meminfo_bytes(),
        "diskFreeBytes": disk_free,
    }
