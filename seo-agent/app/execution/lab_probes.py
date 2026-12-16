"""Capability probes of the Lab image (KAN-202, D-407): what a Lab Job can actually do on the worker it landed on.

Ported from the retired standalone runner (lab-runner/moks_lab_runner/probes.py, D-405) and made functional: a probe
runs the tool, not just looks for it, and tells apart

    working   the tool ran and (when a version is pinned) reported the pinned version
    missing   the tool is not on PATH (or the file it needs is absent)
    broken    the tool is there but exited non-zero or printed nothing usable
    timeout   the tool did not finish within its time limit
    mismatch  the tool works but reports another version than the pinned one

Every probe runs a fixed argument list with no shell, a minimal environment, stdin closed, a per-probe time limit, a
total budget for the whole report and a cap on what it reads back. GUI probes start their own virtual display and
stop it again. Nothing here polls, listens, registers or keeps running: `python3 -m app.execution.lab_probes` prints
one JSON report and exits, as a step of a Lab Job (or a Job of its own). The isolation probes check the Pod carries
no service account token, no runtime socket, no inherited display or personal home and no personal credentials.

Standard library only, Python 3.12 or later (the GUI image is Ubuntu 24.04), no imports from the rest of the app.
"""

from __future__ import annotations

import argparse
import contextlib
import hashlib
import json
import os
import platform
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import tomllib
from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

SCHEMA = "moks.lab.probes/1"
STATUSES = ("working", "missing", "broken", "timeout", "mismatch")
PROBE_TIMEOUT_S = 15.0
GUI_TIMEOUT_S = 20.0
TOTAL_BUDGET_S = 180.0
OUTPUT_CAP = 2000
SAFE_PATH = "/opt/lab-python/bin:/opt/lab-gui/bin:/usr/local/bin:/usr/bin:/bin"
_VERSION_RE = re.compile(r"(\d+(?:\.\d+){1,3})")
CATALOGUE = Path(__file__).resolve().parent.parent / "data" / "lab_tools.toml"
GUI_PINS = Path(os.environ.get("LAB_GUI_PINS", "/opt/lab-gui/pins.json"))

# Paths whose presence means the Pod can reach more than its own workspace (D-405 §3, lab-architecture §7).
SA_TOKEN = "/var/run/secrets/kubernetes.io/serviceaccount/token"  # noqa: S105 - a path, not a secret
RUNTIME_SOCKETS = ("/var/run/docker.sock", "/run/docker.sock", "/run/containerd/containerd.sock", "/run/k3s/containerd/containerd.sock", "/run/podman/podman.sock", "/run/crio/crio.sock")
# Environment variables that would hand a Lab Job the owner's desktop or someone's credentials. The recipe runner
# never passes them on; their presence in the Pod's own environment is a misconfiguration the report names.
HOST_DISPLAY_VARS = ("DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS", "SSH_AUTH_SOCK")
CREDENTIAL_VARS = ("KUBECONFIG", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "OPENAI_API_KEY", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "GITHUB_TOKEN", "GH_TOKEN")

Runner = Callable[[Sequence[str], float], tuple[int, str]]


@dataclass(frozen=True)
class ProbeResult:
    id: str
    status: str
    detail: str
    version: str | None = None
    expected: str | None = None
    duration_ms: int = 0

    @property
    def ok(self) -> bool:
        return self.status == "working"

    def as_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {"id": self.id, "status": self.status, "ok": self.ok, "detail": self.detail[:200], "durationMs": self.duration_ms}
        if self.version:
            out["version"] = self.version
        if self.expected:
            out["expected"] = self.expected
        return out


@dataclass(frozen=True)
class Probe:
    """One probe: `argv` is run when the first word is on PATH; `expect` is the pinned version, if any."""

    id: str
    argv: tuple[str, ...] = ()
    expect: str | None = None
    kind: str = "version"  # version | present | python | display | browser | isolation
    names: tuple[str, ...] = ()  # kind "present": any of these on PATH
    timeout_s: float = PROBE_TIMEOUT_S


@dataclass
class Budget:
    """The whole report's time limit: a probe that would start after it is used up is reported, not run."""

    total_s: float = TOTAL_BUDGET_S
    clock: Callable[[], float] = time.monotonic
    started: float = field(default=0.0)

    def __post_init__(self) -> None:
        self.started = self.clock()

    def left(self) -> float:
        return self.total_s - (self.clock() - self.started)


def minimal_env(extra: Mapping[str, str] | None = None) -> dict[str, str]:
    """The environment every probe (and every recipe step) starts from: a fixed PATH, a locale and a scratch HOME.
    Nothing is inherited, so no token, display or personal setting reaches a probed tool."""
    env = {"PATH": probe_path(), "LANG": "C.UTF-8", "LC_ALL": "C.UTF-8", "HOME": tempfile.gettempdir(), "TMPDIR": tempfile.gettempdir()}
    # Where the GUI image keeps Playwright and its browsers (paths, not secrets), so node probes find the pinned copy.
    node_path = os.environ.get("LAB_GUI_NODE_PATH", "/opt/lab-gui/node_modules")
    if os.path.isdir(node_path):
        env["NODE_PATH"] = node_path
    if os.environ.get("PLAYWRIGHT_BROWSERS_PATH"):
        env["PLAYWRIGHT_BROWSERS_PATH"] = os.environ["PLAYWRIGHT_BROWSERS_PATH"]
    if extra:
        env.update(extra)
    return env


def run(argv: Sequence[str], timeout_s: float, env: Mapping[str, str] | None = None) -> tuple[int, str]:
    """Run one fixed command: no shell, stdin closed, its own process group (killed whole on a timeout), output capped."""
    try:
        proc = subprocess.Popen(  # noqa: S603 - fixed argument list, no shell
            list(argv), stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=dict(env or minimal_env()), start_new_session=True
        )
    except FileNotFoundError:
        return 127, "not installed"
    except OSError as exc:
        return 126, type(exc).__name__
    try:
        out, _ = proc.communicate(timeout=timeout_s)
    except subprocess.TimeoutExpired:
        kill_group(proc)
        return 124, "timed out"
    return proc.returncode, out.decode("utf-8", "replace")[:OUTPUT_CAP]


def kill_group(proc: subprocess.Popen[Any]) -> None:
    """Stop a probe or step and everything it started (its process group), then reap it."""
    with contextlib.suppress(ProcessLookupError, PermissionError):
        os.killpg(proc.pid, signal.SIGKILL)
    with contextlib.suppress(Exception):
        proc.kill()
    with contextlib.suppress(Exception):
        proc.wait(timeout=5)


def first_version(text: str) -> str | None:
    m = _VERSION_RE.search(text)
    return m.group(1)[:40] if m else None


def _error_line(out: str) -> str:
    """The line of a tool's output that says what went wrong (the Error: line of a Node stack), at most 150 characters."""
    lines = [ln.strip() for ln in out.splitlines() if ln.strip()]
    pick = next((ln for ln in lines if "Error" in ln or "error" in ln), lines[0] if lines else "")
    return pick[:150]


def _norm(version: str) -> str:
    return version.strip().lstrip("vV")


def probe_path() -> str:
    """SAFE_PATH, behind the folder of tools a recipe installed from the tool cache for this run, if any."""
    extra = os.environ.get("LAB_TOOLS_DIR", "")
    return f"{extra}{os.pathsep}{SAFE_PATH}" if extra else SAFE_PATH


def _which(name: str) -> str | None:
    return shutil.which(name, path=probe_path())


def _version_probe(p: Probe, runner: Runner) -> ProbeResult:
    if not p.argv or _which(p.argv[0]) is None:
        return ProbeResult(p.id, "missing", f"{p.argv[0] if p.argv else p.id} not installed", expected=p.expect)
    code, out = runner(p.argv, p.timeout_s)
    if code == 124:
        return ProbeResult(p.id, "timeout", f"{p.argv[0]} did not answer within {p.timeout_s:g}s", expected=p.expect)
    if code == 127:
        return ProbeResult(p.id, "missing", f"{p.argv[0]} not installed", expected=p.expect)
    if code != 0:
        return ProbeResult(p.id, "broken", f"{p.argv[0]} exited {code}: {_error_line(out)}", None, p.expect)
    version = first_version(out)
    if p.expect and version is None:
        return ProbeResult(p.id, "broken", f"{p.argv[0]} printed no version", None, p.expect)
    if p.expect and _norm(version or "") != _norm(p.expect) and _norm(p.expect) not in out:
        return ProbeResult(p.id, "mismatch", f"{p.argv[0]} is {version}, pinned {p.expect}", version, p.expect)
    return ProbeResult(p.id, "working", f"{p.argv[0]} works", version, p.expect)


def _present_probe(p: Probe) -> ProbeResult:
    for name in p.names:
        if _which(name):
            return ProbeResult(p.id, "working", f"{name} present")
    return ProbeResult(p.id, "missing", f"{' or '.join(p.names)} not installed")


@contextlib.contextmanager
def virtual_display(timeout_s: float = GUI_TIMEOUT_S, socket_dir: str = "/tmp/.X11-unix", first: int = 90) -> Iterator[str]:  # noqa: S108 - X's fixed socket folder
    """Start a private Xvfb on the first free display from :90, yield its DISPLAY, and always stop it.

    It listens on no TCP port and is the Job's own: the owner's GNOME session runs outside Kubernetes and a Lab Pod
    never sees its sockets (no hostPath, no host IPC). Raises RuntimeError when Xvfb is missing or does not come up."""
    xvfb = _which("Xvfb")
    if xvfb is None:
        raise RuntimeError("Xvfb not installed")
    number = next((n for n in range(first, first + 50) if not Path(f"/tmp/.X{n}-lock").exists() and not Path(socket_dir, f"X{n}").exists()), None)  # noqa: S108
    if number is None:
        raise RuntimeError("no free display number")
    proc = subprocess.Popen(  # noqa: S603 - fixed argument list
        [xvfb, f":{number}", "-screen", "0", "1280x800x24", "-nolisten", "tcp", "-noreset"],
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=minimal_env(), start_new_session=True,
    )
    try:
        deadline = time.monotonic() + timeout_s
        while not Path(socket_dir, f"X{number}").exists():
            if proc.poll() is not None:
                raise RuntimeError(f"Xvfb exited {proc.returncode}")
            if time.monotonic() > deadline:
                raise RuntimeError(f"Xvfb did not come up within {timeout_s:g}s")
            time.sleep(0.05)
        yield f":{number}"
    finally:
        # SIGTERM first, so Xvfb removes its own socket and lock; then make sure the group is gone.
        with contextlib.suppress(ProcessLookupError, PermissionError):
            os.killpg(proc.pid, signal.SIGTERM)
        with contextlib.suppress(subprocess.TimeoutExpired):
            proc.wait(timeout=3)
        kill_group(proc)
        for leftover in (Path(socket_dir, f"X{number}"), Path(f"/tmp/.X{number}-lock")):  # noqa: S108
            with contextlib.suppress(OSError):
                leftover.unlink()


def _display_probe(p: Probe, runner: Runner) -> ProbeResult:
    if _which("Xvfb") is None:
        return ProbeResult(p.id, "missing", "Xvfb not installed")
    try:
        with virtual_display(p.timeout_s) as display:
            if _which("xdpyinfo"):
                code, _out = runner(["xdpyinfo", "-display", display], p.timeout_s)
                if code != 0:
                    return ProbeResult(p.id, "broken", f"xdpyinfo exited {code} on the virtual display")
            return ProbeResult(p.id, "working", "a private virtual display started and stopped")
    except RuntimeError as exc:
        return ProbeResult(p.id, "timeout" if "within" in str(exc) else "broken", str(exc))


# The browser probe launches the real browser through Playwright, headless, with a throwaway profile, reads its version
# and closes it: a browser that is on disk but cannot start is `broken`, not `working`.
_BROWSER_JS = (
    "const pw=require('playwright');const n=process.argv[1];"
    "pw[n].launch({headless:true}).then(async b=>{console.log(n+' '+b.version());await b.close();})"
    ".catch(e=>{console.error(String(e).split('\\n')[0]);process.exit(3);});"
)


def _browser_probe(p: Probe, runner: Runner) -> ProbeResult:
    name = p.id.split(".", 1)[1]
    if _which("node") is None:
        return ProbeResult(p.id, "missing", "node not installed")
    code, out = runner(["node", "-e", _BROWSER_JS, name], p.timeout_s)
    if code == 124:
        return ProbeResult(p.id, "timeout", f"{name} did not start within {p.timeout_s:g}s")
    if code != 0:
        missing = "Cannot find module" in out or "Executable doesn't exist" in out
        return ProbeResult(p.id, "missing" if missing else "broken", f"{name}: {_error_line(out) or f'exit {code}'}")
    return ProbeResult(p.id, "working", f"{name} launched headless", first_version(out))


def _python_probe(p: Probe) -> ProbeResult:
    return ProbeResult(p.id, "working", "the probe's own interpreter", platform.python_version())


def isolation_findings(environ: Mapping[str, str] | None = None, exists: Callable[[str], bool] = os.path.exists, uid: int | None = None) -> list[ProbeResult]:
    """What the Pod could reach beyond its own workspace. Every one must be `working` before automated Claude Code or
    a GUI step runs (lab_recipe_runner refuses otherwise)."""
    env = os.environ if environ is None else environ
    uid = os.getuid() if uid is None else uid
    home = env.get("HOME", "")
    out = [
        ProbeResult("isolation.no_service_account_token", "broken" if exists(SA_TOKEN) else "working", "a service account token is mounted" if exists(SA_TOKEN) else "no service account token"),
        ProbeResult("isolation.no_runtime_socket", "broken" if any(exists(s) for s in RUNTIME_SOCKETS) else "working", "a container runtime socket is reachable" if any(exists(s) for s in RUNTIME_SOCKETS) else "no runtime socket"),
        ProbeResult("isolation.non_root", "broken" if uid == 0 else "working", "running as root" if uid == 0 else f"uid {uid}"),
    ]
    display = [v for v in HOST_DISPLAY_VARS if env.get(v)]
    out.append(ProbeResult("isolation.no_host_display", "broken" if display else "working", f"inherited {', '.join(display)}" if display else "no inherited display or session bus"))
    creds = [v for v in CREDENTIAL_VARS if env.get(v)]
    out.append(ProbeResult("isolation.no_credentials", "broken" if creds else "working", f"credential variables set: {', '.join(creds)}" if creds else "no credential variables"))
    personal = home.startswith("/home/") and not home.startswith("/home/linuxbrew")
    personal_files = [p for p in (".claude/.credentials.json", ".kube/config", ".ssh/id_ed25519", ".ssh/id_rsa", ".config/gh/hosts.yml") if home and exists(os.path.join(home, p))]
    bad = personal or bool(personal_files)
    detail = f"HOME is {home}" if personal else (f"personal files in HOME: {', '.join(personal_files)}" if personal_files else "scratch HOME")
    out.append(ProbeResult("isolation.no_personal_home", "broken" if bad else "working", detail))
    return out


def _load_toml(path: Path) -> dict[str, Any]:
    try:
        with path.open("rb") as handle:
            return tomllib.load(handle)
    except (OSError, tomllib.TOMLDecodeError):
        return {}


def gui_pins(path: Path = GUI_PINS) -> dict[str, str]:
    """The GUI image's pinned versions (written by lab/gui/Dockerfile from its lock): playwright, claude, node."""
    try:
        data = json.loads(path.read_text())
    except (OSError, ValueError):
        return {}
    return {str(k): str(v) for k, v in data.items()} if isinstance(data, dict) else {}


def tool_probe(name: str, catalogue: Mapping[str, Any] | None = None, pins: Mapping[str, str] | None = None) -> Probe:
    """The probe for a tool a recipe needs: the catalogue's own check and pinned version when the tool is listed
    (app/data/lab_tools.toml, sha256-pinned), the GUI image's pin for claude and playwright, else `<name> --version`."""
    tools = (catalogue or {}).get("tools", {})
    pins = pins or {}
    if name in tools:
        t = tools[name]
        return Probe(f"tool.{name}", tuple(str(t.get("check", f"{name} --version")).split()), str(t.get("version") or "") or None)
    if name == "claude":
        return Probe("tool.claude", ("claude", "--version"), pins.get("claude"))
    if name == "playwright":
        return Probe("tool.playwright", ("node", "-e", "console.log(require('playwright/package.json').version)"), pins.get("playwright"))
    if name == "xvfb":
        return Probe("tool.xvfb", kind="present", names=("Xvfb",))
    return Probe(f"tool.{name}", (name, "--version"))


def default_probes(sets: Iterable[str] = ("cli",), tools: Iterable[str] = (), catalogue: Mapping[str, Any] | None = None, pins: Mapping[str, str] | None = None) -> list[Probe]:
    sets = set(sets)
    probes = [Probe("linux.cli", kind="python"), tool_probe("python3", catalogue, pins), tool_probe("node", catalogue, pins), tool_probe("git", catalogue, pins)]
    if "gui" in sets or "browser" in sets:
        probes += [Probe("gui.display", kind="display", timeout_s=GUI_TIMEOUT_S), tool_probe("playwright", catalogue, pins)]
        probes += [Probe("browser.chromium", kind="browser", timeout_s=GUI_TIMEOUT_S * 2), Probe("browser.firefox", kind="browser", timeout_s=GUI_TIMEOUT_S * 2)]
    if "claude" in sets or "gui" in sets:
        probes.append(tool_probe("claude", catalogue, pins))
    seen = {p.id for p in probes}
    for name in tools:
        p = tool_probe(name, catalogue, pins)
        if p.id not in seen:
            probes.append(p)
            seen.add(p.id)
    return probes


def run_probe(p: Probe, runner: Runner) -> ProbeResult:
    started = time.monotonic()
    if p.kind == "present":
        res = _present_probe(p)
    elif p.kind == "python":
        res = _python_probe(p)
    elif p.kind == "display":
        res = _display_probe(p, runner)
    elif p.kind == "browser":
        res = _browser_probe(p, runner)
    else:
        res = _version_probe(p, runner)
    return ProbeResult(res.id, res.status, res.detail, res.version, res.expected, int((time.monotonic() - started) * 1000))


def _default_runner(argv: Sequence[str], timeout_s: float) -> tuple[int, str]:
    return run(argv, timeout_s)


def report(probes: Sequence[Probe], runner: Runner = _default_runner, budget: Budget | None = None, required: Iterable[str] = (), environ: Mapping[str, str] | None = None) -> dict[str, Any]:
    """Run the probes within the budget and build the health report the Lab Manager and recipes read."""
    budget = budget or Budget()
    results: list[ProbeResult] = []
    for p in probes:
        if budget.left() <= 0:
            results.append(ProbeResult(p.id, "timeout", "not run: the probe budget was used up", expected=p.expect))
            continue
        results.append(run_probe(p, runner))
    results += isolation_findings(environ)
    required = set(required)
    by_id = {r.id: r for r in results}
    failed_required = sorted(i for i in required if not (by_id.get(i) and by_id[i].ok))
    isolated = all(r.ok for r in results if r.id.startswith("isolation."))
    counts = {s: sum(1 for r in results if r.status == s) for s in STATUSES}
    body = {
        "schema": SCHEMA,
        "image": os.environ.get("GIT_SHA", "dev")[:40],
        "host": host_facts(),
        "probes": [r.as_dict() for r in results],
        "summary": counts,
        "required": sorted(required),
        "failedRequired": failed_required,
        "isolated": isolated,
        "healthy": isolated and not failed_required,
    }
    body["digest"] = "sha256:" + hashlib.sha256(json.dumps(body["probes"], sort_keys=True).encode()).hexdigest()
    return body


def statuses(report_body: Mapping[str, Any]) -> dict[str, str]:
    """probe id → status, for recipe planning."""
    return {str(p["id"]): str(p["status"]) for p in report_body.get("probes", [])}


def _meminfo_bytes() -> int:
    try:
        with open("/proc/meminfo", encoding="ascii") as handle:
            for line in handle:
                if line.startswith("MemTotal:"):
                    return int(line.split()[1]) * 1024
    except (OSError, ValueError, IndexError):
        pass
    return 0


def host_facts(scratch: str | None = None) -> dict[str, Any]:
    """Facts about the Pod's view of the node: no address, host name or user name."""
    try:
        disk_free = shutil.disk_usage(scratch or tempfile.gettempdir()).free
    except OSError:
        disk_free = 0
    return {"kernel": platform.release()[:80], "arch": platform.machine()[:20], "cpus": os.cpu_count() or 0, "memoryBytes": _meminfo_bytes(), "diskFreeBytes": disk_free}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="lab_probes", description="Probe what this Lab Job can do; print one JSON report and exit.")
    ap.add_argument("--set", action="append", default=[], choices=["cli", "gui", "browser", "claude"], help="probe groups (repeatable; default cli)")
    ap.add_argument("--tool", action="append", default=[], help="also probe this tool (repeatable)")
    ap.add_argument("--require", action="append", default=[], help="probe ids that must be working; exit 1 otherwise (repeatable)")
    ap.add_argument("--budget", type=float, default=TOTAL_BUDGET_S, help="seconds for the whole report")
    args = ap.parse_args(argv)
    catalogue = _load_toml(CATALOGUE)
    probes = default_probes(args.set or ["cli"], args.tool, catalogue, gui_pins())
    body = report(probes, budget=Budget(args.budget), required=args.require)
    sys.stdout.write(json.dumps(body, sort_keys=True) + "\n")
    return 0 if body["healthy"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
