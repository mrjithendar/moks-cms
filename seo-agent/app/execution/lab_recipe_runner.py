"""Run one approved recipe inside a Lab Job (KAN-194, D-407) and write what actually happened.

    python3 -m app.execution.lab_recipe_runner --recipe browser-screenshot --inputs '{"url": "https://example.com"}' --out /tmp/out

The Job runs this once and exits: no daemon, no polling, no host access. In order it

1. probes the image (lab_probes) and plans the recipe (lab_recipes.plan); a recipe the worker cannot serve ends here
   as `refused` (or `paused` for an unapproved tool or permission) with the reasons, and nothing runs;
2. installs approved, sha256-pinned tools the plan names from the tool cache, then probes again;
3. makes a fresh workspace (0700) with its own HOME, TMPDIR and, per browser step, an empty browser profile; starts a
   private virtual display only for a headed recipe;
4. runs each step with a fixed argument list, a clean environment (no inherited token, display, session bus, SSH agent
   or credential), its own process group, a time limit and an output cap;
5. checks the declared outcomes from its own observations (exit codes, files, output), never from a tool's or
   Claude's own report, which is kept only as a claim;
6. always cleans up (kills what the steps left, stops the display, removes profiles and the workspace); a cleanup that
   fails marks the session `quarantined` so the Job's Pod is discarded, never reused.

The evidence document (schema `moks.lab.recipe-evidence/1`) is printed as the last stdout line and written to --out.
It is unsigned: signing and server-side validation are Phase 22 (KAN-195). Standard library only, Python 3.12+.
"""

from __future__ import annotations

import argparse
import contextlib
import hashlib
import json
import os
import re
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time
import urllib.parse
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from app.execution import lab_probes, lab_recipes

EVIDENCE_SCHEMA = "moks.lab.recipe-evidence/1"
BROWSER_HELPER = Path(os.environ.get("LAB_GUI_HELPER", "/opt/lab-gui/browser-steps.mjs"))
NODE_PATH = os.environ.get("LAB_GUI_NODE_PATH", "/opt/lab-gui/node_modules")
EXCERPT = 2000
# Passed to the browser helper only (never to run or claude_code steps): the image's browsers, the pool's proxy and locale.
BROWSER_ENV = ("PLAYWRIGHT_BROWSERS_PATH", "LAB_BROWSER_PROXY_SERVER", "LAB_BROWSER_PROXY_USERNAME", "LAB_BROWSER_PROXY_PASSWORD", "LAB_BROWSER_PROXY_BYPASS", "LAB_BROWSER_PROXY_REQUIRED", "LAB_BROWSER_LOCALE")
# Claude Code reaches models only through the in-cluster LiteLLM gateway with a Lab key the Lab Manager gives the Job
# (LAB_LLM_BASE_URL, LAB_LLM_KEY): never a personal login, an Anthropic console key or a production credential.
LLM_URL_ENV, LLM_KEY_ENV = "LAB_LLM_BASE_URL", "LAB_LLM_KEY"
_LLM_HOST_SUFFIXES = (".svc", ".svc.cluster.local")


@dataclass
class StepResult:
    id: str
    kind: str
    status: str = "not_run"  # passed | failed | error | not_run
    exit_code: int | None = None
    duration_ms: int = 0
    stdout_sha256: str = ""
    stdout_bytes: int = 0
    excerpt: str = ""
    detail: str = ""
    claims: dict[str, Any] = field(default_factory=dict)

    def as_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {"id": self.id, "kind": self.kind, "status": self.status, "exitCode": self.exit_code, "durationMs": self.duration_ms}
        if self.stdout_sha256:
            out.update(stdoutSha256=self.stdout_sha256, stdoutBytes=self.stdout_bytes, excerpt=self.excerpt)
        if self.detail:
            out["detail"] = self.detail[:500]
        if self.claims:
            out["claims"] = self.claims  # what a tool said about itself: recorded, not evidence
        return out


@dataclass
class Workspace:
    root: Path
    work: Path
    home: Path
    tmp: Path
    artifacts: Path

    @classmethod
    def create(cls, parent: str | None = None) -> Workspace:
        root = Path(tempfile.mkdtemp(prefix="recipe-", dir=parent))
        os.chmod(root, stat.S_IRWXU)
        parts = {name: root / name for name in ("work", "home", "tmp", "artifacts")}
        for p in parts.values():
            p.mkdir(mode=0o700)
        return cls(root, parts["work"], parts["home"], parts["tmp"], parts["artifacts"])

    def fresh_profile(self, label: str) -> Path:
        """An empty browser profile for one step, inside the workspace: never a personal or shared one."""
        profile = Path(tempfile.mkdtemp(prefix=f"profile-{label}-", dir=self.root))
        os.chmod(profile, stat.S_IRWXU)
        if any(profile.iterdir()):
            raise RuntimeError("a new browser profile is not empty")
        return profile

    def inside(self, path: Path) -> bool:
        try:
            path.resolve().relative_to(self.root.resolve())
        except ValueError:
            return False
        return True


def step_env(ws: Workspace, extra: Mapping[str, str] | None = None) -> dict[str, str]:
    """A step's whole environment, built from nothing: PATH, locale, the workspace's HOME and TMPDIR. No DISPLAY,
    session bus, SSH agent, kubeconfig, token or key is inherited."""
    path = os.environ.get("PATH", lab_probes.SAFE_PATH)
    env = {"PATH": path, "LANG": "C.UTF-8", "LC_ALL": "C.UTF-8", "HOME": str(ws.home), "TMPDIR": str(ws.tmp), "XDG_CONFIG_HOME": str(ws.home / ".config"), "XDG_CACHE_HOME": str(ws.home / ".cache")}
    if extra:
        env.update(extra)
    return env


def run_bounded(argv: Sequence[str], cwd: Path, env: Mapping[str, str], timeout_s: float, out_file: Path) -> tuple[int, float]:
    """Run a fixed argument list (no shell) in its own process group; stdout and stderr go to a file in the workspace,
    so a noisy step cannot fill memory. Returns (exit code, seconds). On a timeout the whole group is killed: 124."""
    t0 = time.monotonic()
    with out_file.open("wb") as out:
        try:
            proc = subprocess.Popen(list(argv), cwd=cwd, env=dict(env), stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT, start_new_session=True)  # noqa: S603
        except FileNotFoundError:
            return 127, time.monotonic() - t0
        try:
            code = proc.wait(timeout=timeout_s)
        except subprocess.TimeoutExpired:
            lab_probes.kill_group(proc)
            return 124, time.monotonic() - t0
        # Anything the step started in the background goes with it.
        with contextlib.suppress(ProcessLookupError, PermissionError):
            os.killpg(proc.pid, signal.SIGKILL)
    return code, time.monotonic() - t0


def _read_capped(path: Path, cap: int) -> tuple[bytes, str, int]:
    data = path.read_bytes() if path.exists() else b""
    return data[:cap], hashlib.sha256(data).hexdigest(), len(data)


def _record_output(res: StepResult, out_file: Path, cap: int) -> bytes:
    head, digest, size = _read_capped(out_file, cap)
    res.stdout_sha256, res.stdout_bytes = digest, size
    res.excerpt = head[:EXCERPT].decode("utf-8", "replace")
    return head


def llm_settings(environ: Mapping[str, str]) -> tuple[str, str] | str:
    """(base URL, key) for automated Claude Code, or why it is not set up. Only the in-cluster gateway is accepted."""
    url, key = environ.get(LLM_URL_ENV, "").strip(), environ.get(LLM_KEY_ENV, "").strip()
    if not url or not key:
        return f"{LLM_URL_ENV} and {LLM_KEY_ENV} (the Lab's gateway key) are not set"
    parts = urllib.parse.urlsplit(url)
    host = (parts.hostname or "").lower()
    if parts.scheme not in ("http", "https") or not host.endswith(_LLM_HOST_SUFFIXES) or parts.username or parts.password:
        return f"{LLM_URL_ENV} must be the in-cluster LiteLLM service (*.svc), not {parts.scheme}://{host or '?'}"
    return url, key


def claude_argv(step: Mapping[str, Any], prompt: str) -> list[str]:
    """Claude Code, non-interactive, with nothing loaded from any settings file, MCP server, plugin or hook, only the
    recipe's tools, no web access, a budget, and no session kept."""
    tools = list(step.get("tools") or ["Read", "Write", "Edit"])
    base = sorted({t.split("(", 1)[0] for t in tools})
    argv = [
        "claude", "--print", "--bare", "--output-format", "json", "--no-session-persistence", "--strict-mcp-config", "--no-chrome",
        "--disable-slash-commands", "--setting-sources", "", "--permission-mode", "dontAsk",
        "--tools", ",".join(base), "--allowedTools", ",".join(tools), "--disallowedTools", ",".join(lab_recipes.CLAUDE_DENIED),
        "--max-budget-usd", str(step.get("max_budget_usd", lab_recipes.DEFAULT_LIMITS["max_budget_usd"])),
    ]
    if step.get("model"):
        argv += ["--model", str(step["model"])]
    return [*argv, "--", prompt]


def claude_env(ws: Workspace, url: str, key: str) -> dict[str, str]:
    return step_env(ws, {
        "CLAUDE_CONFIG_DIR": str(ws.home / ".claude"), "ANTHROPIC_BASE_URL": url, "ANTHROPIC_API_KEY": key,
        "DISABLE_AUTOUPDATER": "1", "DISABLE_TELEMETRY": "1", "DISABLE_ERROR_REPORTING": "1", "DISABLE_BUG_COMMAND": "1",
        "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1", "IS_SANDBOX": "1",
    })


@dataclass
class Context:
    recipe: lab_recipes.Recipe
    inputs: dict[str, Any]
    ws: Workspace
    display: str | None
    environ: Mapping[str, str]
    isolation: list[lab_probes.ProbeResult]


def _run_step(ctx: Context, step: Mapping[str, Any]) -> StepResult:
    r = ctx.recipe
    res = StepResult(step["id"], step["kind"])
    timeout = float(step.get("timeout_s", r.limits["step_timeout_s"]))
    out_file = ctx.ws.root / f"{step['id']}.out"
    t0 = time.monotonic()
    if step["kind"] == "run":
        argv = [lab_recipes.fill(a, ctx.inputs) for a in step["argv"]]
        code, _ = run_bounded(argv, ctx.ws.work, step_env(ctx.ws), timeout, out_file)
        head = _record_output(res, out_file, int(r.limits["max_output_bytes"]))
        res.exit_code = code
        problems = []
        if code != int(step.get("expect_exit", 0)):
            problems.append(f"exit {code}, expected {step.get('expect_exit', 0)}")
        for text in step.get("expect_stdout", []) if isinstance(step.get("expect_stdout"), list) else ([step["expect_stdout"]] if step.get("expect_stdout") else []):
            if lab_recipes.fill(text, ctx.inputs).encode() not in head:
                problems.append(f"output lacks {text!r}")
        for f in step.get("expect_files", []):
            p = ctx.ws.work / f
            if not (ctx.ws.inside(p) and p.is_file()):
                problems.append(f"{f} was not created")
        if step.get("save_output") and out_file.exists():
            shutil.copyfile(out_file, ctx.ws.artifacts / str(step["save_output"]))
        res.status, res.detail = ("failed", "; ".join(problems)) if problems else ("passed", "")
    elif step["kind"] == "browser":
        profile = ctx.ws.fresh_profile(step["id"])
        spec = {
            "browser": lab_recipes.fill(step["browser"], ctx.inputs), "headless": r.display != "headed", "profileDir": str(profile),
            "artifactsDir": str(ctx.ws.artifacts), "actions": [{k: lab_recipes.fill(v, ctx.inputs) for k, v in a.items()} for a in step["actions"]],
            "timeoutMs": int(timeout * 1000), "maxScreenshots": int(r.limits["max_screenshots"]), "maxScreenshotBytes": int(r.limits["max_screenshot_bytes"]),
            "recordVideo": bool(step.get("record_video")),
        }
        spec_file = ctx.ws.root / f"{step['id']}.json"
        spec_file.write_text(json.dumps(spec), encoding="utf-8")
        extra = {k: ctx.environ[k] for k in BROWSER_ENV if ctx.environ.get(k)}
        extra["NODE_PATH"] = NODE_PATH
        if ctx.display:
            extra["DISPLAY"] = ctx.display  # the Job's own Xvfb, never a host display
        code, _ = run_bounded(["node", str(BROWSER_HELPER), str(spec_file)], ctx.ws.work, step_env(ctx.ws, extra), timeout, out_file)
        head = _record_output(res, out_file, int(r.limits["max_output_bytes"]))
        res.exit_code = code
        events = [json.loads(line) for line in head.decode("utf-8", "replace").splitlines() if line.startswith("{")]
        done = next((e for e in reversed(events) if e.get("event") == "browser_done"), None)
        shots = [a for a in step["actions"] if "screenshot" in a]
        missing = [a["screenshot"] for a in shots if not (ctx.ws.artifacts / lab_recipes.fill(a["screenshot"], ctx.inputs)).is_file()]
        if code == 0 and done and done.get("ok") and not missing:
            res.status = "passed"
        else:
            res.status = "failed"
            bad = next((e for e in events if e.get("event") == "action" and not e.get("ok")), None)
            why = (done or {}).get("error") or (bad and f"{bad.get('verb')} failed: {bad.get('error', 'expectation not met')}")
            if bad and isinstance(bad.get("title"), str) and not (done or {}).get("error"):
                # The page's title is untrusted text: keep plain characters only, capped, as a hint for the reader.
                hint = re.sub(r"[^A-Za-z0-9 .,:'()-]", "", bad["title"])[:80]
                start = re.sub(r"[^A-Za-z0-9 .,:'()-]", " ", str(bad.get("text") or ""))[:80].strip()
                why = f"{why} (page title: {hint or 'empty'}; page starts: {start or 'empty'})"
            res.detail = str(why or ("screenshots not written: " + ", ".join(missing) if missing else f"browser step exited {code}"))
        shutil.rmtree(profile, ignore_errors=True)
    elif step["kind"] == "claude_code":
        bad = [f"{f.id} ({f.detail})" for f in ctx.isolation if not f.ok]
        settings = llm_settings(ctx.environ)
        if bad:
            res.status, res.detail = "error", "isolation checks failed, Claude Code not started: " + "; ".join(bad)
        elif isinstance(settings, str):
            res.status, res.detail = "error", "Claude Code not started: " + settings
        else:
            prompt = lab_recipes.fill(step["prompt"], ctx.inputs)
            code, _ = run_bounded(claude_argv(step, prompt), ctx.ws.work, claude_env(ctx.ws, *settings), timeout, out_file)
            raw = out_file.read_bytes() if out_file.exists() else b""
            _record_output(res, out_file, int(r.limits["max_output_bytes"]))
            res.excerpt = ""  # Claude's text is untrusted content; the hash and the claims below are kept
            res.exit_code = code
            try:
                cli = json.loads(raw.decode("utf-8", "replace"))
            except ValueError:
                cli = {}
            if isinstance(cli, dict):
                res.claims = {k: cli.get(k) for k in ("subtype", "is_error", "num_turns", "total_cost_usd", "duration_ms") if k in cli}
            res.status = "passed" if code == 0 and not res.claims.get("is_error") else "failed"
            if res.status == "failed":
                res.detail = f"claude exited {code}"
    res.duration_ms = int((time.monotonic() - t0) * 1000)
    return res


def _artifacts(ws: Workspace, names: Sequence[str], cap: int, out_dir: Path | None) -> list[dict[str, Any]]:
    out = []
    for name in names:
        p = ws.artifacts / name
        if not p.is_file():
            out.append({"name": name, "present": False})
            continue
        data = p.read_bytes()
        entry = {"name": name, "present": True, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}
        text_layer = p.with_name(p.name + ".text.txt")  # a screenshot's page text (KAN-215): checked by the CMS, not shown
        if text_layer.is_file():
            entry["textLayer"] = {"name": text_layer.name, "sha256": hashlib.sha256(text_layer.read_bytes()).hexdigest()}
        if len(data) > cap:
            entry["overLimit"] = True
        elif out_dir is not None:
            out_dir.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(p, out_dir / name)
            if text_layer.is_file():
                shutil.copyfile(text_layer, out_dir / text_layer.name)
        out.append(entry)
    for video in sorted(ws.artifacts.glob("*.webm")):  # Playwright names recordings itself
        data = video.read_bytes()
        out.append({"name": video.name, "present": True, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest(), "kind": "recording"})
        if out_dir is not None:
            shutil.copyfile(video, out_dir / video.name)
    return out


def display_record(display: str | None) -> dict[str, Any]:
    """Which display the run's captures came from (KAN-215): the Job's own Xvfb (":90" and up) or none (headless)."""
    if display is None:
        return {"kind": "headless", "number": None, "session": "lab-job"}
    num = display[1:] if display.startswith(":") else ""
    return {"kind": "job-xvfb" if num.isdigit() else "other", "number": int(num) if num.isdigit() else None, "session": "lab-job"}


def _cleanup(ctx: Context | None, ws: Workspace | None, display_stack: contextlib.ExitStack) -> list[str]:
    problems: list[str] = []
    if ctx is not None:
        for i, step in enumerate(ctx.recipe.cleanup):
            argv = [lab_recipes.fill(a, ctx.inputs) for a in step["argv"]]
            code, _ = run_bounded(argv, ctx.ws.work, step_env(ctx.ws), 60, ctx.ws.root / f"cleanup-{i}.out")
            if code != 0:
                problems.append(f"cleanup step {i} exited {code}")
    try:
        display_stack.close()
    except Exception as exc:
        problems.append(f"the virtual display did not stop: {type(exc).__name__}")
    if ws is not None:
        shutil.rmtree(ws.root, ignore_errors=True)
        if ws.root.exists():
            problems.append("the workspace could not be removed")
    return problems


def execute(
    recipe: lab_recipes.Recipe,
    given: Mapping[str, Any],
    probe_report: Mapping[str, Any],
    *,
    environ: Mapping[str, str] | None = None,
    scratch: str | None = None,
    out_dir: Path | None = None,
    installer: Callable[[list[str]], list[str]] | None = None,
    reprobe: Callable[[], Mapping[str, Any]] | None = None,
    display: Callable[[], contextlib.AbstractContextManager[str]] | None = None,
) -> dict[str, Any]:
    """Plan and run one recipe; return the evidence document. Never raises for a step's failure."""
    env = os.environ if environ is None else environ
    started = time.time()
    statuses = lab_probes.statuses(probe_report)
    p = lab_recipes.plan(recipe, given, statuses)
    installed: list[str] = []
    if p.status == "install":
        errors = installer(p.install) if installer else [f"no installer for {', '.join(p.install)}"]
        installed = [t for t in p.install if not any(e.startswith(t + ":") for e in errors)]
        if reprobe is not None:
            probe_report = reprobe()
            statuses = lab_probes.statuses(probe_report)
        p = lab_recipes.plan(recipe, given, statuses)
        if p.status == "install":
            p.status = "refused"
            p.reasons.append("approved dependencies did not install: " + "; ".join(errors or p.install))
    evidence: dict[str, Any] = {
        "schema": EVIDENCE_SCHEMA, "recipe": {"id": recipe.id, "version": recipe.version, "digest": recipe.digest},
        "image": env.get("GIT_SHA", "dev")[:40], "plan": p.as_dict(), "installed": installed,
        "probes": {"digest": probe_report.get("digest"), "summary": probe_report.get("summary"), "isolated": probe_report.get("isolated")},
        "startedAt": int(started), "steps": [], "artifacts": [], "session": "clean", "cleanup": [],
    }
    if p.status != "ready":
        evidence["outcome"] = p.status  # refused or paused: nothing ran
        evidence["steps"] = [StepResult(s["id"], s["kind"], detail="not run: " + p.status).as_dict() for s in recipe.steps]
        return evidence
    ws: Workspace | None = None
    ctx: Context | None = None
    stack = contextlib.ExitStack()
    results: list[StepResult] = []
    deadline = time.monotonic() + float(recipe.limits["timeout_s"])
    try:
        ws = Workspace.create(scratch)
        disp = None
        if recipe.display == "headed":
            disp = stack.enter_context((display or lab_probes.virtual_display)())
        ctx = Context(recipe, p.inputs, ws, disp, env, lab_probes.isolation_findings(env))
        evidence["display"] = display_record(disp)
        for step in recipe.steps:
            if time.monotonic() > deadline:
                results.append(StepResult(step["id"], step["kind"], "error", detail=f"recipe time limit ({recipe.limits['timeout_s']}s) reached"))
                break
            res = _run_step(ctx, step)
            results.append(res)
            if res.status != "passed":
                break
        evidence["artifacts"] = _artifacts(ws, list(recipe.evidence.get("artifacts", [])), int(recipe.limits["max_screenshot_bytes"]), out_dir)
    except Exception as exc:  # setup failures (display, workspace) are reported, not raised
        results.append(StepResult("setup", "setup", "error", detail=f"{type(exc).__name__}: {str(exc)[:300]}"))
    finally:
        problems = _cleanup(ctx, ws, stack)
    ran = {r.id for r in results}
    results += [StepResult(s["id"], s["kind"], detail="not run: an earlier step did not pass") for s in recipe.steps if s["id"] not in ran]
    evidence["steps"] = [r.as_dict() for r in results]
    evidence["cleanup"] = problems
    evidence["session"] = "quarantined" if problems else "clean"
    missing_artifacts = [a["name"] for a in evidence["artifacts"] if not a.get("present") or a.get("overLimit")]
    ok = all(r.status == "passed" for r in results) and not missing_artifacts
    evidence["outcome"] = "passed" if ok else ("error" if any(r.status == "error" for r in results) else "failed")
    if missing_artifacts:
        evidence["missingArtifacts"] = missing_artifacts
    evidence["durationMs"] = int((time.time() - started) * 1000)
    return evidence


def install_from_cache(tools: list[str]) -> list[str]:
    """Install approved cache tools from the in-cluster tool cache into a fresh folder (lab_tools checks each sha256
    against app/data/lab_tools.toml) and put it first on PATH for the probes and steps. Returns 'tool: error' lines."""
    from app.execution import lab_tools  # only the images that run recipes ship it

    cache = os.environ.get("SEO_LAB_TOOL_CACHE_URL", "").strip()
    if not cache:
        return [f"{t}: the tool cache is not configured" for t in tools]
    arch = {"x86_64": "amd64", "aarch64": "arm64", "arm64": "arm64"}.get(os.uname().machine, "amd64")
    dest = Path(tempfile.mkdtemp(prefix="lab-tools-"))
    cat = lab_tools.load()
    errors = []
    for name in tools:
        tool = cat.tool(name)
        if tool is None or tool.install != "cache":
            errors.append(f"{name}: not an approved cache tool")
            continue
        try:
            lab_tools.fetch_from_cache(tool, arch, cache, dest)
        except Exception as exc:
            errors.append(f"{name}: {type(exc).__name__}")
    os.environ["LAB_TOOLS_DIR"] = str(dest)
    os.environ["PATH"] = f"{dest}{os.pathsep}{os.environ.get('PATH', lab_probes.SAFE_PATH)}"
    return errors


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="lab_recipe_runner", description="Run one approved Lab recipe and print its evidence.")
    ap.add_argument("--recipe", required=True)
    ap.add_argument("--inputs", default="{}", help="JSON object of the recipe's inputs")
    ap.add_argument("--out", default="", help="folder for evidence.json and the artifacts")
    args = ap.parse_args(argv)
    recipes = lab_recipes.load_all()
    recipe = recipes.get(args.recipe)
    if recipe is None:
        sys.stdout.write(json.dumps({"schema": EVIDENCE_SCHEMA, "outcome": "refused", "reason": f"no approved recipe {args.recipe!r}"}) + "\n")
        return 2
    given = json.loads(args.inputs)
    if not isinstance(given, dict):
        raise SystemExit("--inputs must be a JSON object")
    sets = ["cli"] + (["gui"] if recipe.display == "headed" else []) + (["browser"] if recipe.browsers else []) + (["claude"] if recipe.claude_code else [])
    catalogue = lab_probes._load_toml(lab_probes.CATALOGUE)
    probes = lab_probes.default_probes(sets, recipe.tools, catalogue, lab_probes.gui_pins())

    def probe() -> dict[str, Any]:
        return lab_probes.report(probes, required=recipe.required_probes())

    out_dir = Path(args.out) if args.out else None
    evidence = execute(recipe, given, probe(), out_dir=out_dir, installer=install_from_cache, reprobe=probe)
    line = json.dumps(evidence, sort_keys=True)
    if out_dir is not None:
        out_dir.mkdir(parents=True, exist_ok=True)
        (out_dir / "evidence.json").write_text(line + "\n", encoding="utf-8")
    sys.stdout.write(line + "\n")
    return {"passed": 0, "failed": 1, "error": 1, "refused": 2, "paused": 4}.get(evidence["outcome"], 1) | (8 if evidence["session"] == "quarantined" else 0)


if __name__ == "__main__":
    raise SystemExit(main())
