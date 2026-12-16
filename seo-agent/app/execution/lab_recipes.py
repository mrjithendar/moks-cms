"""Lab execution recipes (KAN-194, D-407): declared, versioned, allowlisted work a Lab Job may run.

A recipe is a TOML file in app/data/lab_recipes/ (schema `moks.lab.recipe/1`). It names its typed inputs, the tools,
browsers and display it needs, its limits, its steps, the outcome it expects, its cleanup and the evidence it keeps.
A step is one of a fixed set of kinds; none of them is a shell line:

    run          a fixed argument list; argv[0] must be one of the recipe's declared tools and not a shell,
                 privilege tool or inline-code flag (`python3 -c`, `node -e`); inputs fill whole values only
    browser      Playwright actions from a closed list (goto, wait_for, expect_text, expect_title, screenshot) in a
                 fresh, empty browser profile made for that step; headless or headed as the recipe declares
    claude_code  Claude Code inside the Job with a scoped workspace and HOME, a closed tool list and a budget; its
                 own report is recorded as a claim, never as evidence (a later `run` step checks its work)

Recipes are reviewed code, not AI output: an AI-written recipe or a generated shell line is refused at load. Inputs
are validated by type before anything runs. `plan()` checks a recipe against the probe report (lab_probes) and never
downgrades: a recipe that needs a headed display, a browser or Claude Code fails clearly when the worker cannot give
it, instead of running headless or without the step. A missing tool that is on the approved, pinned list is installed
and probed again; a tool or permission that is not approved pauses the run for the owner (status `paused`).

Standard library only, Python 3.12 or later; imported by the Lab Manager and run inside the Lab and GUI images.
"""

from __future__ import annotations

import hashlib
import ipaddress
import json
import re
import tomllib
import urllib.parse
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

SCHEMA = "moks.lab.recipe/1"
RECIPES_DIR = Path(__file__).resolve().parent.parent / "data" / "lab_recipes"
CATALOGUE = Path(__file__).resolve().parent.parent / "data" / "lab_tools.toml"

EXECUTIONS = ("cli", "browser", "gui")
DISPLAYS = ("none", "headless", "headed")
NETWORKS = ("none", "proxy")
BROWSERS = ("chromium", "firefox")
STEP_KINDS = ("run", "browser", "claude_code")
INPUT_TYPES = ("string", "int", "enum", "url", "bool")
# Permissions a recipe may ask for. Anything else pauses the run until the owner approves it (KAN-194).
KNOWN_PERMISSIONS = frozenset({"network", "display", "claude_code", "screenshots", "recording"})
# Tools that ship in the GUI image from its own lock (lab/gui/package-lock.json) or its pinned base image.
GUI_IMAGE_TOOLS = frozenset({"node", "npm", "npx", "playwright", "xvfb", "python3"})
# coreutils, always in both images (lab_tools.toml: "bash and coreutils are always there"); a recipe still declares them.
COREUTILS = frozenset({"cat", "cp", "date", "echo", "false", "head", "ls", "mkdir", "printenv", "printf", "sha256sum", "sleep", "sort", "tail", "test", "true", "uname", "wc"})

# argv[0] values a recipe may never run: shells, privilege and namespace tools, remote shells, container runtimes.
FORBIDDEN_COMMANDS = frozenset({
    "sh", "bash", "zsh", "dash", "ksh", "fish", "csh", "tcsh", "busybox", "env", "sudo", "su", "doas", "pkexec",
    "nsenter", "unshare", "chroot", "setsid", "ssh", "scp", "sftp", "nc", "ncat", "socat", "telnet", "docker", "podman",
    "nerdctl", "crictl", "ctr", "kubectl", "systemctl", "mount", "eval", "exec", "xargs", "find", "xdotool", "xclip",
    "xsel", "wl-copy", "wl-paste", "gnome-terminal", "dbus-send", "gdbus",
})
# Interpreter flags that turn an argument into code. A recipe runs files it ships or Claude wrote in the workspace.
INLINE_CODE_FLAGS = {
    "python": {"-c"}, "python3": {"-c"}, "node": {"-e", "--eval", "-p", "--print"}, "perl": {"-e", "-E"},
    "ruby": {"-e"}, "php": {"-r"}, "deno": {"eval"}, "bun": {"-e", "--eval"}, "awk": set(), "lua": {"-e"},
}
# Claude Code tools a recipe may grant. Bash only with an explicit command prefix: Bash(<prefix>:*) or Bash(<cmd>).
CLAUDE_TOOLS = frozenset({"Read", "Write", "Edit", "Glob", "Grep"})
CLAUDE_DENIED = ("WebFetch", "WebSearch", "Task", "Agent", "NotebookEdit")
_CLAUDE_BASH = re.compile(r"^Bash\(([a-z0-9][a-z0-9 ._/-]{0,60})(:\*)?\)$")
BROWSER_ACTIONS = ("goto", "wait_for", "expect_text", "expect_title", "screenshot")
_ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}$")
_PLACEHOLDER = re.compile(r"\{([a-z][a-z0-9_]{0,31})\}")
_FILE = re.compile(r"^[a-z0-9][a-z0-9_.-]{0,62}$")
_TOOL = re.compile(r"^[a-z0-9][a-z0-9._+-]{0,40}$")
MAX_LIMITS = {"timeout_s": 1800, "step_timeout_s": 900, "max_output_bytes": 1_048_576, "max_screenshots": 10, "max_screenshot_bytes": 4 * 1024 * 1024, "max_budget_usd": 5.0}
DEFAULT_LIMITS = {"timeout_s": 300, "step_timeout_s": 120, "max_output_bytes": 65_536, "max_screenshots": 3, "max_screenshot_bytes": 4 * 1024 * 1024, "max_budget_usd": 0.5}


class RecipeError(ValueError):
    """A recipe that is not allowed: wrong shape, an unknown step kind, a shell, a missing declaration."""


class InputError(ValueError):
    """An input value the recipe's declaration refuses."""


@dataclass(frozen=True)
class InputSpec:
    name: str
    type: str
    required: bool = True
    default: Any = None
    values: tuple[str, ...] = ()
    pattern: str = ""
    min: int | None = None
    max: int | None = None
    max_length: int = 200
    schemes: tuple[str, ...] = ("https",)


@dataclass(frozen=True)
class Recipe:
    id: str
    version: int
    title: str
    execution: str
    display: str
    network: str
    tools: tuple[str, ...]
    browsers: tuple[str, ...]
    claude_code: bool
    permissions: tuple[str, ...]
    limits: dict[str, Any]
    inputs: dict[str, InputSpec]
    steps: tuple[dict[str, Any], ...]
    cleanup: tuple[dict[str, Any], ...]
    evidence: dict[str, Any]
    digest: str
    source: str = ""

    def required_probes(self) -> list[str]:
        """The probe ids (lab_probes) that must be `working` for this recipe."""
        ids = [f"tool.{t}" for t in self.tools]
        if self.display == "headed":
            ids.append("gui.display")
        ids += [f"browser.{b}" for b in self.browsers]
        if self.claude_code:
            ids.append("tool.claude")
        return list(dict.fromkeys(ids))

    def browsers_for(self, values: Mapping[str, Any]) -> list[str]:
        """The browsers this run actually opens: a step's browser after its input is filled in."""
        used = [fill(str(s["browser"]), values) for s in self.steps if s.get("kind") == "browser"]
        return [b for b in self.browsers if b in used]

    def node_requirements(self) -> dict[str, str]:
        """Node labels the Job needs (D-405): every Lab Job runs on linux-lab; browser and GUI work needs moks.io/gui."""
        req = {"moks.io/workload": "lab", "moks.io/platform": "linux"}
        if self.execution in ("browser", "gui") or self.display == "headed":
            req["moks.io/gui"] = "true"
        return req


def _str_list(value: Any, where: str) -> tuple[str, ...]:
    if value is None:
        return ()
    if not isinstance(value, list) or not all(isinstance(v, str) for v in value):
        raise RecipeError(f"{where} must be a list of strings")
    return tuple(value)


def _only(table: Mapping[str, Any], allowed: Iterable[str], where: str) -> None:
    extra = sorted(set(table) - set(allowed))
    if extra:
        raise RecipeError(f"{where}: unknown key(s) {', '.join(extra)}")


def _input_spec(name: str, raw: Any) -> InputSpec:
    if not re.fullmatch(r"[a-z][a-z0-9_]{0,31}", name):
        raise RecipeError(f"input name {name!r} is not allowed")
    if not isinstance(raw, dict):
        raise RecipeError(f"inputs.{name} must be a table")
    _only(raw, ("type", "required", "default", "values", "pattern", "min", "max", "max_length", "schemes", "description"), f"inputs.{name}")
    kind = raw.get("type")
    if kind not in INPUT_TYPES:
        raise RecipeError(f"inputs.{name}: type must be one of {', '.join(INPUT_TYPES)}")
    if kind == "string" and not raw.get("pattern"):
        raise RecipeError(f"inputs.{name}: a string input needs a pattern")
    if kind == "enum" and not raw.get("values"):
        raise RecipeError(f"inputs.{name}: an enum input needs values")
    schemes = _str_list(raw.get("schemes", ["https"]), f"inputs.{name}.schemes")
    if not set(schemes) <= {"https", "http"}:
        raise RecipeError(f"inputs.{name}: only http and https URLs")
    spec = InputSpec(
        name, kind, bool(raw.get("required", "default" not in raw)), raw.get("default"), _str_list(raw.get("values"), f"inputs.{name}.values"),
        str(raw.get("pattern", "")), raw.get("min"), raw.get("max"), int(raw.get("max_length", 200)), schemes,
    )
    if spec.pattern:
        try:
            re.compile(spec.pattern)
        except re.error as exc:
            raise RecipeError(f"inputs.{name}: bad pattern: {exc}") from exc
    if spec.default is not None:
        validate_value(spec, spec.default)
    return spec


def _placeholders(text: str, inputs: Mapping[str, InputSpec], where: str, shell_check: bool = True) -> None:
    for name in _PLACEHOLDER.findall(text):
        if name not in inputs:
            raise RecipeError(f"{where}: {{{name}}} is not a declared input")
    if shell_check and re.search(r"\$\(|`|\$\{", text):
        raise RecipeError(f"{where}: shell syntax is not allowed")


def _check_argv(argv: tuple[str, ...], tools: tuple[str, ...], inputs: Mapping[str, InputSpec], where: str) -> None:
    if not argv:
        raise RecipeError(f"{where}: argv is empty")
    cmd = argv[0]
    m = re.fullmatch(r"\{([a-z][a-z0-9_]{0,31})\}", cmd)
    if m:  # argv[0] may be an enum input whose every value is a declared tool
        spec = inputs.get(m.group(1))
        if spec is None or spec.type != "enum" or not set(spec.values) <= set(tools):
            raise RecipeError(f"{where}: argv[0] may only be an enum input of declared tools")
        commands = list(spec.values)
    elif _PLACEHOLDER.search(cmd) or "/" in cmd:
        raise RecipeError(f"{where}: argv[0] must be a declared tool name, not a path or an input")
    else:
        commands = [cmd]
    for c in commands:
        if c in FORBIDDEN_COMMANDS:
            raise RecipeError(f"{where}: {c} is not allowed in a recipe")
        if c not in tools:
            raise RecipeError(f"{where}: {c} is not in requires.tools")
    flags = set().union(*(INLINE_CODE_FLAGS.get(c, set()) for c in commands))
    for arg in argv[1:]:
        if arg in flags or any(arg.startswith(f + "=") for f in flags if f.startswith("--")):
            raise RecipeError(f"{where}: {cmd} {arg} runs inline code; ship a file instead")
        _placeholders(arg, inputs, where)


def _check_browser_step(step: Mapping[str, Any], recipe_browsers: tuple[str, ...], inputs: Mapping[str, InputSpec], where: str) -> None:
    browser = step.get("browser")
    if not isinstance(browser, str):
        raise RecipeError(f"{where}: browser is required")
    if browser.startswith("{"):
        _placeholders(browser, inputs, where)
        spec = inputs[browser.strip("{}")]
        if spec.type != "enum" or not set(spec.values) <= set(recipe_browsers):
            raise RecipeError(f"{where}: a browser input must be an enum of requires.browsers")
    elif browser not in recipe_browsers:
        raise RecipeError(f"{where}: {browser} is not in requires.browsers")
    actions = step.get("actions")
    if not isinstance(actions, list) or not actions:
        raise RecipeError(f"{where}: actions must be a non-empty list")
    for i, action in enumerate(actions):
        if not isinstance(action, dict) or len(action) != 1:
            raise RecipeError(f"{where}.actions[{i}]: one action per entry")
        (verb, arg), = action.items()
        if verb not in BROWSER_ACTIONS:
            raise RecipeError(f"{where}.actions[{i}]: {verb} is not one of {', '.join(BROWSER_ACTIONS)}")
        if not isinstance(arg, str):
            raise RecipeError(f"{where}.actions[{i}]: {verb} takes a string")
        _placeholders(arg, inputs, f"{where}.actions[{i}]")
        if verb == "screenshot" and not (_FILE.fullmatch(arg) and arg.endswith(".png")):
            raise RecipeError(f"{where}.actions[{i}]: screenshot needs a plain .png file name")
        if verb == "goto" and not (arg.startswith(("https://", "http://")) or re.fullmatch(r"\{[a-z][a-z0-9_]*\}", arg)):
            raise RecipeError(f"{where}.actions[{i}]: goto needs an http(s) URL or a url input")
        if verb == "goto" and arg.startswith("{") and inputs[arg.strip("{}")].type != "url":
            raise RecipeError(f"{where}.actions[{i}]: goto takes a url input")
        if verb == "goto" and not arg.startswith("{") and url_is_internal(arg):
            raise RecipeError(f"{where}.actions[{i}]: goto may not open an internal or private address")
    if step.get("record_video") is not None and not isinstance(step.get("record_video"), bool):
        raise RecipeError(f"{where}: record_video is true or false")


def _check_claude_step(step: Mapping[str, Any], inputs: Mapping[str, InputSpec], where: str) -> None:
    prompt = step.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip():
        raise RecipeError(f"{where}: prompt is required")
    _placeholders(prompt, inputs, where, shell_check=False)  # a prompt is text for Claude, never a shell line
    for tool in _str_list(step.get("tools"), f"{where}.tools"):
        if tool not in CLAUDE_TOOLS and not _CLAUDE_BASH.fullmatch(tool):
            raise RecipeError(f"{where}: Claude tool {tool!r} is not allowed (Read, Write, Edit, Glob, Grep or Bash(<prefix>:*))")
        m = _CLAUDE_BASH.fullmatch(tool)
        if m and m.group(1).split()[0] in FORBIDDEN_COMMANDS:
            raise RecipeError(f"{where}: Claude may not run {m.group(1).split()[0]}")
    budget = step.get("max_budget_usd", DEFAULT_LIMITS["max_budget_usd"])
    if not isinstance(budget, (int, float)) or not 0 < budget <= MAX_LIMITS["max_budget_usd"]:
        raise RecipeError(f"{where}: max_budget_usd must be above 0 and at most {MAX_LIMITS['max_budget_usd']}")


_STEP_KEYS = {
    "run": ("id", "kind", "argv", "timeout_s", "expect_exit", "expect_stdout", "expect_files", "save_output"),
    "browser": ("id", "kind", "browser", "actions", "timeout_s", "record_video"),
    "claude_code": ("id", "kind", "prompt", "tools", "max_budget_usd", "model", "timeout_s"),
}


def parse(data: Mapping[str, Any], source: str = "") -> Recipe:
    """Validate one recipe document (already parsed from TOML) and return it. Raises RecipeError."""
    _only(data, ("schema", "id", "version", "title", "description", "author", "requires", "permissions", "limits", "inputs", "steps", "cleanup", "evidence"), "recipe")
    if data.get("schema") != SCHEMA:
        raise RecipeError(f"schema must be {SCHEMA}")
    rid = data.get("id")
    if not isinstance(rid, str) or not _ID.fullmatch(rid):
        raise RecipeError("id must be lower-case letters, digits and dashes")
    version = data.get("version")
    if not isinstance(version, int) or version < 1:
        raise RecipeError(f"{rid}: version must be a positive integer")
    if str(data.get("author", "reviewed")).lower() in ("ai", "generated", "llm"):
        raise RecipeError(f"{rid}: AI-generated recipes are not accepted; a recipe is reviewed code")
    req = data.get("requires") or {}
    _only(req, ("execution", "display", "network", "tools", "browsers", "claude_code"), f"{rid}.requires")
    execution, display, network = req.get("execution", "cli"), req.get("display", "none"), req.get("network", "none")
    if execution not in EXECUTIONS or display not in DISPLAYS or network not in NETWORKS:
        raise RecipeError(f"{rid}: requires.execution/display/network out of range")
    tools = _str_list(req.get("tools"), f"{rid}.requires.tools")
    for t in tools:
        if not _TOOL.fullmatch(t) or t in FORBIDDEN_COMMANDS:
            raise RecipeError(f"{rid}: tool {t!r} is not allowed")
    browsers = _str_list(req.get("browsers"), f"{rid}.requires.browsers")
    if not set(browsers) <= set(BROWSERS):
        raise RecipeError(f"{rid}: browsers must be among {', '.join(BROWSERS)}")
    claude = bool(req.get("claude_code", False))
    permissions = _str_list(data.get("permissions"), f"{rid}.permissions")
    limits = dict(DEFAULT_LIMITS)
    for k, v in (data.get("limits") or {}).items():
        if k not in MAX_LIMITS:
            raise RecipeError(f"{rid}: unknown limit {k}")
        if not isinstance(v, (int, float)) or isinstance(v, bool) or not 0 < v <= MAX_LIMITS[k]:
            raise RecipeError(f"{rid}: limits.{k} must be above 0 and at most {MAX_LIMITS[k]}")
        limits[k] = v
    inputs = {name: _input_spec(name, raw) for name, raw in (data.get("inputs") or {}).items()}
    steps_raw = data.get("steps")
    if not isinstance(steps_raw, list) or not steps_raw:
        raise RecipeError(f"{rid}: steps must be a non-empty list")
    seen: set[str] = set()
    for i, step in enumerate(steps_raw):
        where = f"{rid}.steps[{i}]"
        if not isinstance(step, dict):
            raise RecipeError(f"{where}: must be a table")
        kind = step.get("kind")
        if kind not in STEP_KINDS:
            raise RecipeError(f"{where}: kind must be one of {', '.join(STEP_KINDS)}")
        _only(step, _STEP_KEYS[kind], where)
        sid = step.get("id")
        if not isinstance(sid, str) or not _ID.fullmatch(sid) or sid in seen:
            raise RecipeError(f"{where}: id must be unique, lower-case letters, digits and dashes")
        seen.add(sid)
        t = step.get("timeout_s", limits["step_timeout_s"])
        if not isinstance(t, int) or not 0 < t <= limits["step_timeout_s"]:
            raise RecipeError(f"{where}: timeout_s must be above 0 and at most limits.step_timeout_s")
        if kind == "run":
            _check_argv(_str_list(step.get("argv"), f"{where}.argv"), tools, inputs, where)
            for f in _str_list(step.get("expect_files"), f"{where}.expect_files"):
                if not _FILE.fullmatch(f.split("/")[-1]) or ".." in f or f.startswith("/"):
                    raise RecipeError(f"{where}: expect_files entries are workspace-relative file names")
            exp = step.get("expect_stdout", [])
            if not (isinstance(exp, str) or (isinstance(exp, list) and all(isinstance(x, str) for x in exp))):
                raise RecipeError(f"{where}: expect_stdout is a string or a list of strings")
            if not isinstance(step.get("expect_exit", 0), int) or isinstance(step.get("expect_exit", 0), bool):
                raise RecipeError(f"{where}: expect_exit is an integer")
            if "save_output" in step and not _FILE.fullmatch(str(step["save_output"])):
                raise RecipeError(f"{where}: save_output must be a plain file name")
        elif kind == "browser":
            if not browsers:
                raise RecipeError(f"{where}: a browser step needs requires.browsers")
            if display == "none":
                raise RecipeError(f"{where}: a browser step needs requires.display headless or headed")
            _check_browser_step(step, browsers, inputs, where)
            if step.get("record_video") and "recording" not in permissions:
                raise RecipeError(f"{where}: record_video needs the recording permission")
            if any("screenshot" in a for a in step["actions"]) and "screenshots" not in permissions:
                raise RecipeError(f"{where}: screenshots need the screenshots permission")
        else:
            if not claude:
                raise RecipeError(f"{where}: a claude_code step needs requires.claude_code = true")
            _check_claude_step(step, inputs, where)
    kinds = [s.get("kind") for s in steps_raw]
    if claude and "claude_code" not in kinds:
        raise RecipeError(f"{rid}: requires.claude_code is set but no step runs Claude Code")
    if claude and "run" not in kinds[kinds.index("claude_code") + 1 :]:
        raise RecipeError(f"{rid}: Claude Code's work must be checked by a later run step (its own report is not evidence)")
    cleanup = tuple(steps_raw_cleanup(data.get("cleanup"), tools, inputs, rid))
    evidence = dict(data.get("evidence") or {})
    _only(evidence, ("artifacts", "record_outputs"), f"{rid}.evidence")
    for a in _str_list(evidence.get("artifacts"), f"{rid}.evidence.artifacts"):
        if not _FILE.fullmatch(a):
            raise RecipeError(f"{rid}: evidence.artifacts are plain file names")
    canonical = json.dumps(data, sort_keys=True, separators=(",", ":"), default=str)
    return Recipe(
        rid, version, str(data.get("title", rid)), execution, display, network, tools, browsers, claude, permissions, limits, inputs,
        tuple(steps_raw), cleanup, evidence, "sha256:" + hashlib.sha256(canonical.encode()).hexdigest(), source,
    )


def steps_raw_cleanup(raw: Any, tools: tuple[str, ...], inputs: Mapping[str, InputSpec], rid: str) -> list[dict[str, Any]]:
    """Declared cleanup steps (fixed argument lists, like `run`). The runner always removes the workspace, the browser
    profiles and the virtual display and kills what the steps left running, with or without these."""
    if raw is None:
        return []
    if not isinstance(raw, list):
        raise RecipeError(f"{rid}: cleanup must be a list")
    out = []
    for i, step in enumerate(raw):
        if not isinstance(step, dict):
            raise RecipeError(f"{rid}.cleanup[{i}]: must be a table")
        _only(step, ("argv",), f"{rid}.cleanup[{i}]")
        _check_argv(_str_list(step.get("argv"), f"{rid}.cleanup[{i}].argv"), tools, inputs, f"{rid}.cleanup[{i}]")
        out.append(dict(step))
    return out


def load(path: Path) -> Recipe:
    with path.open("rb") as handle:
        return parse(tomllib.load(handle), str(path.name))


def load_all(directory: Path = RECIPES_DIR) -> dict[str, Recipe]:
    recipes: dict[str, Recipe] = {}
    for path in sorted(directory.glob("*.toml")):
        r = load(path)
        if path.stem != r.id:
            raise RecipeError(f"{path.name}: the file name must be the recipe id ({r.id})")
        recipes[r.id] = r
    return recipes


# --- Inputs ---------------------------------------------------------------------------------------------------------

_PRIVATE_NAMES = (".svc", ".svc.cluster.local", ".cluster.local", ".internal", ".local", "localhost")


def url_is_internal(url: str) -> bool:
    """True for a URL that points into the cluster, the node or a private network (D-405: Lab Pods never reach
    management services). Names are checked here; the network policy of Phase 18 is the enforcement."""
    host = (urllib.parse.urlsplit(url).hostname or "").lower().rstrip(".")
    if not host or host.endswith(_PRIVATE_NAMES) or ("." not in host and ":" not in host):
        return True
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return False
    return ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast or ip.is_unspecified


def validate_value(spec: InputSpec, value: Any) -> Any:
    if spec.type == "bool":
        if not isinstance(value, bool):
            raise InputError(f"{spec.name}: must be true or false")
        return value
    if spec.type == "int":
        if not isinstance(value, int) or isinstance(value, bool):
            raise InputError(f"{spec.name}: must be an integer")
        if (spec.min is not None and value < spec.min) or (spec.max is not None and value > spec.max):
            raise InputError(f"{spec.name}: out of range")
        return value
    if not isinstance(value, str) or not value or len(value) > spec.max_length:
        raise InputError(f"{spec.name}: must be a non-empty string of at most {spec.max_length} characters")
    if any(ord(c) < 32 or ord(c) == 127 for c in value):
        raise InputError(f"{spec.name}: control characters are not allowed")
    if spec.type == "enum":
        if value not in spec.values:
            raise InputError(f"{spec.name}: must be one of {', '.join(spec.values)}")
        return value
    if spec.type == "url":
        parts = urllib.parse.urlsplit(value)
        if parts.scheme not in spec.schemes or not parts.hostname or parts.username or parts.password:
            raise InputError(f"{spec.name}: must be an {' or '.join(spec.schemes)} URL without credentials")
        if url_is_internal(value):
            raise InputError(f"{spec.name}: internal and private addresses are not allowed")
        return value
    if value.startswith("-"):
        raise InputError(f"{spec.name}: may not start with '-'")
    if not re.fullmatch(spec.pattern, value):
        raise InputError(f"{spec.name}: does not match {spec.pattern}")
    return value


def resolve_inputs(recipe: Recipe, given: Mapping[str, Any]) -> dict[str, Any]:
    extra = sorted(set(given) - set(recipe.inputs))
    if extra:
        raise InputError(f"unknown input(s): {', '.join(extra)}")
    out: dict[str, Any] = {}
    for name, spec in recipe.inputs.items():
        if name in given:
            out[name] = validate_value(spec, given[name])
        elif spec.default is not None:
            out[name] = spec.default
        elif spec.required:
            raise InputError(f"{name}: required")
    return out


def fill(text: str, values: Mapping[str, Any]) -> str:
    """Put validated input values into one argument or action. The result is one argv element: never split, never
    passed to a shell."""
    return _PLACEHOLDER.sub(lambda m: str(values.get(m.group(1), "")), text)


# --- Planning against the probe report ------------------------------------------------------------------------------


@dataclass
class Plan:
    recipe: str
    version: int
    digest: str
    status: str  # ready | install | paused | refused
    inputs: dict[str, Any] = field(default_factory=dict)
    install: list[str] = field(default_factory=list)
    reasons: list[str] = field(default_factory=list)
    notify: bool = False
    node: dict[str, str] = field(default_factory=dict)
    image: str = "lab"  # lab | gui

    def as_dict(self) -> dict[str, Any]:
        return {
            "recipe": self.recipe, "version": self.version, "digest": self.digest, "status": self.status, "inputs": self.inputs,
            "install": self.install, "reasons": self.reasons, "notify": self.notify, "node": self.node, "image": self.image,
        }


def _catalogue() -> dict[str, Any]:
    try:
        with CATALOGUE.open("rb") as handle:
            return tomllib.load(handle)
    except (OSError, tomllib.TOMLDecodeError):
        return {}


def approval(tool: str, catalogue: Mapping[str, Any] | None = None) -> str:
    """Where an approved, pinned copy of a tool comes from: `image` (built into the Lab or GUI image from a pinned
    base, a lock or a sha256 in lab_tools.toml), `cache` (installed at run time from the tool cache, sha256-checked)
    or `unapproved`."""
    cat = _catalogue() if catalogue is None else catalogue
    t = cat.get("tools", {}).get(tool)
    if t is not None:
        return "cache" if t.get("install") == "cache" else "image"
    if tool in cat.get("base_commands", []) or tool in GUI_IMAGE_TOOLS or tool in COREUTILS:
        return "image"
    return "unapproved"


def plan(recipe: Recipe, given: Mapping[str, Any], probe_statuses: Mapping[str, str], catalogue: Mapping[str, Any] | None = None) -> Plan:
    """Decide whether this recipe can run here, what must be installed first, or why it cannot. Never a downgrade."""
    out = Plan(recipe.id, recipe.version, recipe.digest, "ready", node=recipe.node_requirements(), image="gui" if recipe.node_requirements().get("moks.io/gui") else "lab")
    try:
        out.inputs = resolve_inputs(recipe, given)
    except InputError as exc:
        out.status, out.reasons = "refused", [f"input refused: {exc}"]
        return out
    unknown = sorted(set(recipe.permissions) - KNOWN_PERMISSIONS)
    if unknown:
        out.status, out.notify = "paused", True
        out.reasons.append(f"permission(s) not approved: {', '.join(unknown)}; the owner must approve them before this recipe runs")
    cat = _catalogue() if catalogue is None else catalogue
    for tool in recipe.tools:
        source = approval(tool, cat)
        if source == "unapproved":
            out.status, out.notify = ("paused" if out.status != "refused" else out.status), True
            out.reasons.append(f"{tool} is not an approved, pinned dependency; the owner must approve it (nothing was installed)")
            continue
        st = probe_statuses.get(f"tool.{tool}", "missing")
        if st == "working":
            continue
        if source == "cache" and st in ("missing", "mismatch"):
            out.install.append(tool)
        else:
            out.status = "refused"
            out.reasons.append(f"{tool} is {st} in this image and cannot be installed at run time; the image must be rebuilt")
    if recipe.display == "headed" and probe_statuses.get("gui.display") != "working":
        out.status = "refused"
        out.reasons.append(f"needs a headed virtual display and gui.display is {probe_statuses.get('gui.display', 'missing')}; it is not run headless instead")
    for b in recipe.browsers_for(out.inputs):
        if probe_statuses.get(f"browser.{b}") != "working":
            out.status = "refused"
            out.reasons.append(f"needs {b} and browser.{b} is {probe_statuses.get(f'browser.{b}', 'missing')}; it is not run with another browser")
    if recipe.claude_code and probe_statuses.get("tool.claude") != "working":
        out.status = "refused"
        out.reasons.append(f"needs Claude Code and tool.claude is {probe_statuses.get('tool.claude', 'missing')}; the step is not skipped")
    bad_isolation = sorted(k for k, v in probe_statuses.items() if k.startswith("isolation.") and v != "working")
    if bad_isolation and (recipe.claude_code or recipe.display == "headed"):
        out.status = "refused"
        out.reasons.append(f"isolation checks failed: {', '.join(bad_isolation)}")
    if out.status == "ready" and out.install:
        out.status = "install"
    return out
