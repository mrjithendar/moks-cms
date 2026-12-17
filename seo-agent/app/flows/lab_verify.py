"""Lab verification of a draft's marked commands (D-158), used by draft_topic_flow (D-179).

The writer marks up to `lab_max_commands` safe, self-contained commands with `verify="sandbox"` or `verify="k3s-ro"`;
each runs in the ephemeral lab. A command that fails is a fact-check flag of severity error on the draft, so the
editorial pipeline stops the item at validation (it is not scheduled) until a person fixes it; a command the lab
refuses, lacks the tool for, cannot write for (D-195) or does not answer in time is a warning. Verified commands may add a terminal capture.

D-230 (KAN-95): a command that needs what the lab does not have (a container daemon, cloud credentials, a live cluster,
remote hosts, systemd) is not run: "can't verify in the lab", a warning. A pass on an emulator or a fallback, or with a
tool version other than the one the article names, is a warning that says so; only a clean run of the listed tool counts
as verified. A tool on no list gets a proposed addition to the tool list.
"""

from __future__ import annotations

import logging
import os
import re
import time
import tomllib
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from ..execution.evidence import LAB_COMMAND_MAX, STDERR_MAX, STDOUT_MAX, evidence_entry
from ..execution.lab import (
    LARGE_CPU,
    LARGE_MEMORY,
    LabCommandRefused,
    LabRestarting,
    LabUnavailable,
    extract_verifiable_blocks,
    lab_run_token,
    missing_commands,
    pool_wait_s,
    read_only_failure,
    run_size,
    strip_verify_fence_attrs,
)
from ..execution.lab_build import LAB_BUILD_IMAGE, BuildSidecar
from ..execution.lab_emulators import connect_lines as emulator_connect_lines
from ..execution.lab_emulators import enabled_names as enabled_emulator_names
from ..execution.lab_emulators import parse_names as parse_emulator_names
from ..execution.lab_emulators import select as select_emulators
from ..execution.lab_limits import named_versions, needs_outside, version_differs
from ..execution.lab_markers import (
    CWD_FAILED_RC,
    SETUP_FAILED_RC,
    TIMEOUT_RC,
    Markers,
    check_results,
    check_script,
    compare,
    effective_timeout,
    first_difference,
    hidden_blocks,
    needs_script,
    step_script,
    syntax_check,
)
from ..execution.lab_markers import FENCE_RE as LAB_FENCE_RE
from ..execution.lab_pool import POOL, pool_for
from ..execution.lab_pool import connect_lines as pool_connect_lines
from ..execution.lab_session import join_blocks, session_of, strip_session_tags
from ..execution.lab_tools import catalogue as lab_tools
from ..execution.lab_tools import commands_in
from ..execution.lab_vcluster import run_cluster
from ..execution.links import draft_links
from ..execution.verification_record import build_record
from ..logs import log_fields
from ..metrics import LAB_COMMANDS, LAB_FALLBACKS, LAB_TOOL_INSTALLS, LAB_VERIFIED_WITH, lab_failover_layer, lab_tool_label
from ..narrate import count
from ..webapp import WebAppError
from .lab_plan import FLOW_SOURCES, Budget, accept_result, countersign_runs, invalidate_changed, media_ref, plan_blocks

SHELL_FENCE_RE = re.compile(r"^\s*(`{3,}|~{3,})\s*(bash|sh|shell|zsh|console|shell-session|terminal)\b", re.MULTILINE | re.IGNORECASE)
LAB_TOOLS_FILE = "seo-agent/app/data/lab_tools.toml"
# The Python sets and npm tools a run installs from the tool cache (D-235, D-244). seo-agent/lab/ in the repo, /srv/lab/
# in the agent image (seo-agent/Dockerfile copies python-sets.toml and lab/npm, for the writer's note and D-266).
LAB_PACKAGES_DIR = Path(__file__).resolve().parents[2] / "lab"


def tool_cache_on() -> bool:
    """Whether lab runs can install `install = "cache"` tools (D-225): SEO_LAB_TOOL_CACHE_URL is set."""
    return bool(os.environ.get("SEO_LAB_TOOL_CACHE_URL", "").strip())


def pool_on() -> tuple[str, ...]:
    """The shared emulator pool's emulators sandbox runs may use (D-238): SEO_LAB_POOL_EMULATORS, known names only."""
    from ..execution.lab_pool import POOL

    return tuple(n for n in (x.strip() for x in os.environ.get("SEO_LAB_POOL_EMULATORS", "").split(",")) if n in POOL)


def emulators_on() -> list[str]:
    """The emulators lab runs may get (D-231): SEO_LAB_EMULATORS, empty = none, `all` = every one (D-245)."""
    return enabled_emulator_names(parse_emulator_names(os.environ.get("SEO_LAB_EMULATORS", "")))


def build_on() -> bool:
    """Whether a sandbox run that builds an image gets the BuildKit sidecar (D-239): the owner set its memory limit and
    state size (SEO_LAB_BUILD_MEMORY_LIMIT, SEO_LAB_BUILD_STATE_SIZE); the image defaults to the GHCR copy."""
    env = os.environ
    return BuildSidecar(env.get("SEO_LAB_BUILD_IMAGE", "").strip() or LAB_BUILD_IMAGE, env.get("SEO_LAB_BUILD_MEMORY_LIMIT", "").strip(), env.get("SEO_LAB_BUILD_STATE_SIZE", "").strip()).enabled


def failover_on() -> tuple[str, ...]:
    """The lab's failover layers (SEO_LAB_FAILOVER), for the writer's build note."""
    return tuple(x for x in (p.strip().lower() for p in os.environ.get("SEO_LAB_FAILOVER", "").split(",")) if x)


def lab_can_run() -> str:
    """What the lab can run, from its tool list (D-158), for the run log."""
    return f"self-contained commands using {lab_tools().describe(tool_cache_on())}; or read-only kubectl, without internet access"


def lab_tag_note() -> str:
    """The writer's lab instructions. The sandbox's commands come from the lab's tool list (D-158), so the writer marks
    only what the image has: before it, "tools like …" let it mark terraform, which the lab did not have. D-279: the
    build part, the emulators' env and connect examples come from the live settings and the lists, not from prose."""
    return (
        "\nVerifiable commands: for up to 5 concrete, self-contained shell/CLI commands whose real output should be verified in the ephemeral lab, "
        f'add fence attributes `verify="sandbox"` (the sandbox has only these commands: {lab_tools().describe(tool_cache_on())}) or `verify="k3s-ro"` (for read-only `kubectl get`/`describe`/`explain`/`api-resources`/`version` commands), '
        'plus optional `capture="png"` (static terminal screenshot) or `capture="gif"` (at most 2 per article, for multi-step commands). Only tag commands that are safe, non-destructive and self-contained. Each tagged block runs on its own, in a new empty folder (the only writable place): files it creates use relative paths, and nothing is kept from one block to the next, unless the blocks share a session: put the comment `# lab:session=NAME` in each sandbox block that belongs together; they run in order in one shell, so exported variables and the working folder carry over (plain shell variables do not) and the session stops at its first failing block. In a session, `# lab:export=VAR=REGEX` saves what REGEX matches in the output of that block (group 1, or a named group `(?P<VAR>...)`) as the exported variable VAR for the later blocks; `# lab:background` starts a server or watcher that keeps running beside the next blocks, and `# lab:wait=8000` (a port) or `# lab:wait=http://127.0.0.1:8000/health` (a URL) waits until it answers, within the command time; background processes are stopped at the end. These lab: comments are removed from the published article. '
        "The lab has no internet access: never tag a command that downloads anything (terraform init or plan with real providers, helm repo add, curl to a URL), and never tag a command whose tool is not listed. "
        "It also has no container runtime, cloud credentials, Kubernetes cluster (outside k3s-ro), remote hosts or systemd: do not tag docker run, docker compose, aws/gcloud/az calls against real accounts, kubectl get or helm install in the sandbox, ansible-playbook against hosts or systemctl; the lab marks them \"can't verify in the lab\". "
        'A verify tag only checks that a command runs. To show what a command prints, record it with capture_output and copy it into ```output evidence="ev_..."``` (D-202).'
        + _markers_note()
        + _build_note()
        + _packages_note()
        + _emulator_note()
        + _pool_note()
        + _size_note()
        + _cluster_note()
    )


def vcluster_on() -> bool:
    """D-302 (KAN-130): runs may ask for a throwaway cluster of their own (both settings set on the agent)."""
    return bool(
        os.environ.get("SEO_LAB_VCLUSTER_TEMPLATE", "").strip()
        and (os.environ.get("SEO_LAB_VCLUSTER_NAMESPACES", "").strip() or os.environ.get("SEO_LAB_VCLUSTER_NAMESPACE", "").strip())
    )


def has_cluster(blk: Any) -> bool:
    """The block's sandbox run gets its own cluster (cluster="vcluster" or lab:cluster=vcluster) and the lab has them."""
    return vcluster_on() and getattr(blk, "mode", "") == "sandbox" and run_cluster(getattr(blk, "command", ""), getattr(blk, "cluster", "")) == "vcluster"


def _cluster_note() -> str:
    """D-302 (KAN-130): how to ask for a throwaway Kubernetes cluster; only while the lab has them."""
    if not vcluster_on():
        return ""
    return (
        ' A sandbox block that needs a live Kubernetes cluster (kubectl apply/get/rollout, helm install of a chart it creates, an operator demo) may ask for a throwaway cluster of its own: '
        'the fence attribute `cluster="vcluster"` or `lab:cluster=vcluster` in the command (a shell comment is fine). The run then gets a new, empty Kubernetes 1.36 cluster (vCluster), '
        'KUBECONFIG is already set, kubectl is cluster-admin there, and the cluster is deleted after the run; blocks in one `# lab:session` share it. It takes about a minute to start, uses the large size and one of the few run slots, '
        'and its pods have no internet access (images do pull) and 1 CPU / 512 MiB each unless they ask for less. Ask only when the block needs a cluster; read-only commands against the site\'s own cluster stay `verify="k3s-ro"`.'
    )


def _size_note() -> str:
    """D-288 (KAN-130): the large run size, from the live settings."""
    cpu = os.environ.get("SEO_LAB_LARGE_CPU", "").strip() or LARGE_CPU
    memory = os.environ.get("SEO_LAB_LARGE_MEMORY", "").strip() or LARGE_MEMORY
    return (
        f' A sandbox run gets 1 CPU and 512 MiB by default. A block that needs more (a JVM, a big build, many processes) may ask for the large size, {cpu} CPU and {memory} memory: '
        'the fence attribute `size="large"` or `lab:size=large` in the command (a shell comment is fine). Ask only when the block needs it: large runs share a small number of run slots.'
    )


def _markers_note() -> str:
    """KAN-125: the per-block markers, in short (docs/seo/LAB_BLOCK_MARKERS.md has the whole syntax)."""
    return (
        " Block markers (fence attributes on a verify block): `lab=\"no_run\"` only syntax-checks it (bash, python, terraform, json, yaml, js, go); "
        '`lab="should_fail"` or `exit="0,2"` sets the exit codes that pass; `lab="skip"` keeps it out of the lab (then it is not verified); '
        '`env="KEY=value KEY2=value"`, `cwd="sub/dir"` and `timeout="20"` (seconds, only lower than the lab\'s limit) set how it runs. '
        'To assert what it prints, put the expected stdout in the fence right after it with `expect="exact"`, `expect="ellipsis"` (`...` stands for any text, whitespace normalised) '
        'or `expect="regex"` (hidden from readers); write only what the command really prints: a mismatch is flagged. '
        'Hidden blocks readers never see (sandbox only, no verify needed): ```bash lab="setup"``` runs before each sandbox block and ```bash lab="teardown"``` after it '
        '(export what the block needs); one ```bash lab="check"``` is a negative control that must fail before the article\'s steps and pass after them, all in one run.'
    )


def _build_note() -> str:
    """D-279 (KAN-119): what the lab can build, from the live settings. The old note said "do not tag docker build" long
    after the BuildKit sidecar (D-239) made builds work, so a BuildKit draft verified nothing."""
    if not build_on():
        return " Container images cannot be built in the lab (its BuildKit sidecar is off): do not tag docker build."
    mirror = (
        " Base images (FROM) come through the lab's tool cache registry mirror (docker.io, ghcr.io, quay.io, gcr.io, registry.k8s.io; D-267); a FROM from another registry fails."
        if tool_cache_on()
        else " The lab has no registry mirror, so only a Dockerfile whose FROM needs no download (FROM scratch) can build."
    )
    arm = (
        " A --platform list may name linux/amd64 and linux/arm64: the other CPU type's RUN steps run under the cluster's qemu handlers (the binfmt set-up behind the lab's qemu failover, D-264), so they are slower; keep them short."
        if "qemu" in failover_on()
        else " Build for the lab node's own CPU type only (no qemu failover is set), so leave out --platform or name one platform."
    )
    return (
        " Image builds work in a sandbox run (D-239): tag `docker build`, `docker buildx build --platform …` or `buildctl build` lines; a rootless BuildKit sidecar is added to any run whose command builds, "
        "and the image stays in its cache (--load and --push are accepted and ignored: nothing is loaded or pushed). The block must write its own Dockerfile first (for example with a heredoc), because each block starts in an empty folder."
        + mirror
        + arm
        + " `docker` in the lab is a BuildKit-backed shim (D-279): `docker version` and `docker buildx version` answer that, and say whether this run has BuildKit (only a command that builds gets it); "
        "`docker run`, `docker compose`, `docker buildx create/use/ls` and every other subcommand exit with \"not available in the lab\". So do not probe with docker first and give up: tag the build itself."
    )


def lab_packages(lab_dir: Path = LAB_PACKAGES_DIR) -> tuple[list[str], list[str]]:
    """(Python modules a run can import, commands a run can install) from lab/python-sets.toml and lab/npm/npm-tools.toml.
    A list that is missing (an image without them) gives nothing: the writer is then not offered those packages."""
    modules: list[str] = []
    commands: list[str] = []
    for path, key in ((lab_dir / "python-sets.toml", "sets"), (lab_dir / "npm" / "npm-tools.toml", "tools")):
        try:
            raw = tomllib.loads(path.read_text(encoding="utf-8"))
        except (OSError, tomllib.TOMLDecodeError):
            continue
        for entry in (raw.get(key) or {}).values():
            modules.extend(str(m) for m in entry.get("modules") or ())
            commands.extend(str(c) for c in entry.get("commands") or ())
    return list(dict.fromkeys(modules)), list(dict.fromkeys(commands))


def _packages_note() -> str:
    """The plan's writer note lists Python sets too (KAN-105 review): without it the writer was offered only the base
    modules, and an article's `import boto3` looked unverifiable although the lab installs that set on demand."""
    if not tool_cache_on():
        return ""
    # D-263: Homebrew is in the image; its bottles come through the tool cache's brew mirror.
    brew = " Homebrew is installed too: `brew install <formula>` works in the sandbox for homebrew/core formulae with a Linux bottle (D-269: bottles from the lab's tool cache, never built from source, no other taps or casks), so a command may install what it needs that way."
    modules, commands = lab_packages()
    if not modules and not commands:
        return brew
    parts = []
    if modules:
        parts.append(f"python3 can also import {', '.join(modules)}")
    if commands:
        parts.append(f"these commands are also installed when a command runs them: {', '.join(commands)}")
    return f" Installed on demand from the lab's tool cache (D-235, D-244): {'; '.join(parts)}." + brew


def _pool_note() -> str:
    """Shared-pool emulators (D-238) the writer may use; the sidecar note above covers only the per-run ones. D-279: each
    with its env and a connect example (lab_pool.POOL), so the writer connects instead of starting one with docker."""
    names = pool_on()
    if not names:
        return ""
    return (
        f" Shared emulators (D-238): {', '.join(names)} run once in the cluster; each run gets its own space there (realm, vhost, topics, database…), deleted afterwards. "
        "A run gets one only when its command mentions it (its CLI, its env var, its URL) or carries `lab:emulators=name` (a shell comment is fine); never start one with docker. "
        "Each sets this env in the run: " + "; ".join(pool_connect_lines(names)) + ". "
        "A command verified on one is reported as verified on an emulator."
        + _browser_note(names)
    )


def _browser_note(names: tuple[str, ...] | list[str]) -> str:
    """D-259: the lab has a real browser with internet access, for screenshots and UI checks."""
    if "browser" not in names:
        return ""
    return (
        " The lab also has a headless Chromium browser that can open public websites (D-259), for screenshots and UI checks: a Python Playwright "
        "script connects with `p.chromium.connect(os.environ[\"LAB_BROWSER_WS\"])` (Node: `require(\"playwright-core\")`), and with `capture=\"png\"` "
        "a screenshot saved to `os.environ[\"LAB_SCREENSHOT\"]` is the block's image: pages are 1280x720 (LAB_SCREENSHOT_VIEWPORT, Playwright's default) "
        "and a PNG over 4 MiB is not used, so prefer the viewport to a full-page shot. Downloads are refused, and the browser cannot reach the cluster's own addresses. "
        "Pages are in US English (en-US) unless the script sets another locale, and websites see a visitor in the United States (the browser goes out through a US proxy, D-277). "
        "If a site still shows a cookie notice, click its reject or accept button before the screenshot."
    )


def _emulator_note() -> str:
    names = emulators_on()
    lines = emulator_connect_lines(names)
    if not lines:
        return ""
    return (
        " Emulators (D-231): a sandbox command can use these local stand-ins, started beside the command in its own pod with fake credentials already set. "
        "A run gets one only when its command mentions it (its CLI, client library or env var: aws → moto, gsutil → fake-gcs, az storage → azurite, psql → postgres) or carries `lab:emulators=name` "
        '(or the fence attribute `emulators="name,name"`); never start one with docker. Each sets this env: ' + "; ".join(lines) + ". "
        "A command verified on an emulator is reported as such, not as checked against the real service."
    )


def _count_run(res: dict[str, Any], on_pool: bool) -> None:
    """Metrics for one lab run's report: installs, and each fallback layer taken (tool, failover, emulator)."""
    for item in res.get("installed") or []:
        LAB_TOOL_INSTALLS.labels(lab_tool_label(str(item).split(" ", 1)[0]), "installed").inc()
    for item in res.get("install_errors") or []:
        LAB_TOOL_INSTALLS.labels(lab_tool_label(str(item).split(" ", 1)[0]), "failed").inc()
    for item in res.get("fallbacks") or []:  # "terraform → tofu 1.13.11"
        to = str(item).split(" → ", 1)[-1].split(" ", 1)[0]
        LAB_FALLBACKS.labels("tool", lab_tool_label(to)).inc()
    for item in res.get("failover") or []:
        LAB_FALLBACKS.labels("failover", lab_failover_layer(str(item))).inc()
    if res.get("emulators"):
        LAB_FALLBACKS.labels("emulator", "sidecar").inc()
    if on_pool:
        LAB_FALLBACKS.labels("emulator", "pool").inc()
    # D-251: a pool emulator's fallback ("redpanda → kafka (…)"), and a sidecar that did not start handing over to the pool.
    if res.get("pool_fallbacks"):
        LAB_FALLBACKS.labels("emulator", "pool_fallback").inc(len(res["pool_fallbacks"]))
    if res.get("emulator_fallbacks"):
        LAB_FALLBACKS.labels("emulator", "sidecar_to_pool").inc(len(res["emulator_fallbacks"]))


def split_session(res: dict[str, Any], group: list[Any]) -> dict[int, tuple[dict[str, Any], bool]]:
    """One session run's result as one result per block (KAN-126): each block's own exit code and output, with what
    the run as a whole had (installs, fallbacks, emulators, failover). The terminal capture goes with the session's last
    block that asked for one. A run with no per-block results (it did not start, or an older lab image ran the joined
    command as one script) gives every block the whole result."""
    per = {b["block"]: b for b in res.get("blocks") or [] if isinstance(b, dict) and isinstance(b.get("block"), int)}
    shared = {k: v for k, v in res.items() if k not in ("blocks", "exit_code", "stdout", "stderr", "media_b64", "media_mime")}
    with_capture = [b.index for b in group if b.capture in ("png", "gif")]
    out: dict[int, tuple[dict[str, Any], bool]] = {}
    for i, b in enumerate(group):
        mine = per.get(b.index)
        if mine is None:
            r = dict(res) if not per else {**shared, "exit_code": 1, "stdout": "", "stderr": "the lab returned no result for this block"}
        elif mine.get("skipped"):
            r = {**shared, "exit_code": 1, "stdout": "", "stderr": "", "skipped": mine["skipped"]}
        else:
            ec = mine.get("exit_code")
            r = {**shared, "exit_code": ec if isinstance(ec, int) else 1, "stdout": str(mine.get("stdout") or ""), "stderr": str(mine.get("stderr") or "")}
            if isinstance(mine.get("seconds"), int | float):  # the block's own time, for its transcript entry (KAN-127)
                r["timing"] = {**(res["timing"] if isinstance(res.get("timing"), dict) else {}), "command_s": mine["seconds"]}
        if not with_capture or b.index != with_capture[-1] or (mine is None and per):
            r.pop("media_b64", None)
            r.pop("media_mime", None)
        else:
            r.update({"media_b64": res.get("media_b64"), "media_mime": res.get("media_mime")})
        out[b.index] = (r, i == 0)
    return out


_CAPTURE_ATTR_RE = re.compile(r'\s*\bcapture\s*=\s*"[^"]*"')
_VERIFY_ATTR_RE = re.compile(r'\bverify\s*=\s*"')


def recording_recipe(blk: Any, hidden: dict[str, list[str]]) -> dict[str, Any]:
    """D-301 (KAN-138): what the weekly re-verification needs to run a block again as this lab ran it, kept on its
    recording (`lab`): its place among the draft's marked blocks, its session (KAN-126), its fence's lab attributes
    (KAN-125 markers; `capture` left out, a re-run takes no screenshot), the expected output after it, and the draft's
    hidden setup and teardown. `outcome` (the block's transcript outcome) is added once the block is judged."""
    m = LAB_FENCE_RE.match(str(getattr(blk, "full_match", "") or ""))
    mk: Markers = getattr(blk, "markers", None) or Markers()
    return {
        "block": blk.index,
        "session": session_of(blk.command) or None,
        "lang": blk.lang,
        "attrs": _CAPTURE_ATTR_RE.sub("", m.group("attrs")).strip() if m else "",
        "expect": {"mode": mk.expect.mode, "text": mk.expect.text} if mk.expect else None,
        "setup": list(hidden.get("setup") or []),
        "teardown": list(hidden.get("teardown") or []),
    }


def _fence(lang: str, attrs: str, code: str) -> str:
    longest = max((len(r) for r in re.findall(r"`+", code)), default=0)
    fence = "`" * max(3, longest + 1)
    body = code if code.endswith("\n") else code + "\n"
    return f"{fence}{lang} {attrs}".rstrip() + "\n" + body + fence


def body_from_recordings(recordings: list[dict[str, Any]]) -> str:
    """D-301: an article body whose marked blocks are these recordings' blocks (each with a `lab` recipe), in the order
    given, with their markers, expected output and the hidden setup and teardown, so `_verify_in_lab` runs them as the
    draft lab did: a session's blocks together in one shell. Block i of the body is recordings[i - 1]."""
    parts: list[str] = []
    first = (recordings[0].get("lab") or {}) if recordings else {}
    for role in ("setup", "teardown"):
        parts.extend(_fence("bash", f'lab="{role}"', str(code)) for code in first.get(role) or [] if str(code).strip())
    for r in recordings:
        lab = r.get("lab") or {}
        attrs = str(lab.get("attrs") or "")
        if not _VERIFY_ATTR_RE.search(attrs):
            attrs = f'verify="{r.get("mode") or "sandbox"}" {attrs}'.strip()
        parts.append(_fence(str(lab.get("lang") or "bash"), attrs, str(r.get("command") or "")))
        exp = lab.get("expect")
        if isinstance(exp, dict) and exp.get("mode"):
            parts.append(_fence("output", f'expect="{exp["mode"]}"', str(exp.get("text") or "")))
    return "\n\n".join(parts) + "\n"


def run_subject(state: Any) -> dict[str, str]:
    """KAN-182: what a lab run is for, as the verification records name it (article and draft revision), so the lab
    manager's attestation binds the run to them. Empty values are left out."""
    article = str(getattr(state, "article_id", "") or getattr(state, "live_post_id", "") or "")[:80]
    revision = str(getattr(state, "draft_id", "") or "")[:80]
    return {k: v for k, v in (("article_id", article), ("revision_id", revision)) if v}


def verification_records(
    blocks: list[Any], transcript: list[dict[str, Any]], ran: dict[int, tuple[dict[str, Any], float]], classes: dict[int, str],
    marks: dict[int, Markers], exit_ok: dict[int, bool], *, article_id: str | None, revision_id: str | None, catalogue: Any,
) -> list[dict[str, Any]]:
    """D-349 (Phase 10): the verification record of each marked block (execution/verification_record.py). The lab
    manager is the collector: exit codes, output, image digest and timing come from its result, never from the article.
    A block the lab never reached (the lab went away) is `environment_unavailable`."""
    by_block = {t.get("block"): t for t in transcript if isinstance(t, dict)}
    out: list[dict[str, Any]] = []
    for blk in blocks:
        mk = marks.get(blk.index) or getattr(blk, "markers", None) or Markers()
        res = ran.get(blk.index, (None, 0.0))[0]
        fell_back = {str(f).split(" → ", 1)[0] for f in (res or {}).get("fallbacks") or []}
        versions = {n: tool.version for n in commands_in(blk.command) if n not in fell_back and (tool := catalogue.tool(n)) is not None}
        conditions: list[str] = []
        if res:
            conditions += [f"lab failover: {f}" for f in res.get("failover") or [] if not str(f).startswith("another node")]
            conditions += [f"fallback tool: {f}" for f in res.get("fallbacks") or []]
            conditions += [f"emulator, not the real service: {e}" for e in res.get("emulators") or [] if e != "browser"]
            if res.get("emulation"):
                conditions.append(str(res["emulation"]))
        out.append(build_record(
            article_id=article_id, revision_id=revision_id, block=blk.index, lang=blk.lang, mode=blk.mode, command=blk.command,
            transcript=by_block.get(blk.index), lab_class=classes.get(blk.index), exit_ok=exit_ok.get(blk.index, False),
            expected="a passing syntax check" if mk.no_run else mk.wanted(), expected_output=mk.expect.text if mk.expect else None,
            result=res, tool_versions=versions, conditions=conditions, collector="lab-manager",
        ))
    return out


UNVERIFIED_CLAIM = "No command was verified in the lab"


def unverified_flag(shell: int, why: str) -> dict[str, str]:
    """D-279 (KAN-119): the draft has shell blocks and not one ran clean in the lab. A warning, not blocking (owner,
    2026-12-14): the editor reads the commands or Marks it fixed, like any fact-check flag (D-198)."""
    return {
        "claim": UNVERIFIED_CLAIM,
        "reason": f"The draft has {count(shell, 'shell block')} and no command was verified in the lab ({why}): check the commands by hand, or regenerate the draft",
        "severity": "warning",
    }


def block_transcript(
    blocks: list[Any], starts: list[int], flags: list[dict[str, Any]], ran: dict[int, tuple[dict[str, Any], float]], outcomes: dict[int, str] | None = None,
) -> list[dict[str, Any]]:
    """KAN-127: one plain-text record per marked block, kept with the draft (`lab_transcript`) so the Review page shows why
    a block failed without Jaeger: the command as run, stdout, stderr, exit code and time taken. Output is the lab's
    (already redacted, capped as the manager caps it). `notes` are the reasons of the block's own flags: the web app links
    a flag to its block by them (the flags keep their shape). `starts[i]` is where block i's flags begin in `flags`; a
    block after the lab went away has none and was not run."""
    out: list[dict[str, Any]] = []
    for i, blk in enumerate(blocks):
        own = flags[starts[i] : starts[i + 1] if i + 1 < len(starts) else len(flags)] if i < len(starts) else []
        res, wall = ran.get(blk.index, (None, 0.0))
        entry: dict[str, Any] = {"block": blk.index, "mode": blk.mode, "command": str(blk.command)[:LAB_COMMAND_MAX]}
        # KAN-125: a block's markers decide its outcome (skipped, syntax_checked, output_mismatch, a should_fail pass).
        marked = (outcomes or {}).get(blk.index)
        if res is None:
            entry.update({"outcome": marked or "not_run", "exit_code": None, "stdout": "", "stderr": "", "seconds": None})
        else:
            rc = int(res.get("exit_code", 1))
            timing: dict[str, Any] = res["timing"] if isinstance(res.get("timing"), dict) else {}
            command_s = timing.get("command_s") if isinstance(timing.get("command_s"), int | float) else None
            failed = any(f.get("severity") == "error" for f in own)
            entry.update({
                "outcome": marked or ("passed" if rc == 0 else "failed" if failed else "not_verified"),
                "exit_code": rc,
                "stdout": str(res.get("stdout") or "")[:STDOUT_MAX],
                "stderr": str(res.get("stderr") or "")[:STDERR_MAX],
                # The command's own time when the lab pod reports it; else the whole run as the flow saw it.
                "seconds": round(float(command_s if command_s is not None else wall), 2),
                "total_s": round(wall, 2),
                **({"timed_out": True} if res.get("timed_out") else {}),
            })
        notes = [str(f.get("reason") or "") for f in own if f.get("reason")]
        if res is None and not notes:
            notes = ["The lab did not run (see the Lab verification flag)."]
        if notes:
            entry["notes"] = notes
        out.append(entry)
    return out


# The start of every link-check flag's reason (KAN-133): the editor offers "Mark fixed" on these warnings
# (LINK_CHECK_PREFIX in moks-cms src/lib/seo-intel/note-kind.ts; a test keeps the two equal).
LINK_CHECK_PREFIX = "Link check:"


def _reasons(skipped: list[tuple[str, str]]) -> str:
    """Why links were left out, each reason once with how many: "2 an example in a code block, 1 localhost, ..."."""
    seen: dict[str, int] = {}
    for _, why in skipped:
        seen[why] = seen.get(why, 0) + 1
    return "; ".join(f"{n} {why}" for why, n in seen.items())


def shell_blocks(body: str) -> int:
    """How many fenced shell blocks a draft has: what the writer could have marked for the lab."""
    return len(SHELL_FENCE_RE.findall(body))


class LabVerification:
    """Mixin for a flow whose state has `draft_id` and `id`: run the draft's marked commands in the lab."""

    state: Any
    deps: Any
    retry: Any  # SeoFlow.retry

    async def _verify_in_lab(self, doc: dict[str, Any], rec: Any, logger: logging.Logger) -> None:
        """Run `doc["body_mdx"]`'s marked commands; updates the body (captures, fence attributes removed) and
        `doc["fact_check_flags"]` in place, and the step record's detail."""
        s, st = self.state, self.deps.settings
        body = str(doc.get("body_mdx") or "")
        blocks = extract_verifiable_blocks(body, max_commands=st.lab_max_commands, max_gifs=st.lab_max_gifs)
        clean_body = strip_session_tags(strip_verify_fence_attrs(body))
        if clean_body != body:
            doc["body_mdx"] = clean_body
        # D-409 (KAN-196): a record whose command left the draft is no longer a pass, even if nothing runs below.
        if doc.get("verification_records"):
            doc["verification_records"] = invalidate_changed(doc["verification_records"], body)
        # Say in words why nothing ran: run #20 (Terraform) showed only "blocks 0", and the owner had to ask.
        if not st.lab_verification_enabled:
            rec.detail.update({"enabled": False, "blocks": len(blocks), "verified": 0})
            logger.info("Lab verification is off (SEO_LAB_VERIFICATION_ENABLED), so no command in this draft was run", extra={"event": "lab_off"})
            return
        if not blocks:
            shell = shell_blocks(body)
            rec.detail.update({"enabled": True, "blocks": 0, "verified": 0, "shell_blocks": shell})
            if shell:
                doc["fact_check_flags"] = [unverified_flag(shell, "the writer marked none of them for the lab"), *(doc.get("fact_check_flags") or [])]
            logger.info(
                "Lab verification ran nothing: the writer marked no command for the lab"
                + (f" ({count(shell, 'shell block')} in the draft, none marked)" if shell else " (the draft has no shell block)")
                + f". It marks only safe commands the lab can run: {lab_can_run()}",
                extra={"event": "lab_nothing_marked", "shell_blocks": shell},
            )
            return
        lab_fn = self.deps.extra.get("lab_run")
        if lab_fn is None and not st.lab_manager_url:
            rec.detail.update({"enabled": True, "blocks": len(blocks), "skipped": "no_lab_manager_url"})
            logger.warning(
                f"Lab verification is on, but SEO_LAB_MANAGER_URL is not set: {count(len(blocks), 'marked command')} not checked",
                extra={"event": "lab_unavailable", "verified": 0, "failed": 0, "refused": 0},
            )
            return
        verified, failed, captures, refused, unverified, outside = 0, 0, 0, 0, 0, 0
        # KAN-125: per-block markers, expected output, hidden setup/teardown and the negative control.
        hidden = hidden_blocks(body)
        limit_s = int(st.lab_job_timeout_s)
        similarity = getattr(st, "lab_expect_similarity", None)
        skipped, syntax_checked, mismatched, matched = 0, 0, 0, 0
        sandbox_steps: list[tuple[str, Markers]] = []
        outcomes: dict[int, str] = {}  # for the transcript (KAN-127) when the markers decide it
        # D-349 (Phase 10): why a block did not pass, as one of verification_record.OUTCOMES, and its markers as run.
        classes: dict[int, str] = {}
        marks: dict[int, Markers] = {}
        exit_ok: dict[int, bool] = {}
        step_emulators: dict[str, None] = {}
        large = False  # D-288: the negative control runs every step, so it gets the large size when one asked for it
        clustered = False  # D-302: and its own cluster when a step had one
        can_build = build_on()  # D-279: with the BuildKit sidecar, a docker build line is tried, not "can't verify"
        proposed: dict[str, None] = {}  # tools on no list: proposed additions to the tool list (D-230)
        version_flagged: set[str] = set()
        cat = lab_tools()
        # D-409 (KAN-196): the one Lab plan every flow's check gets (target, recipes, unsupported tools, run budget).
        plan = plan_blocks(
            blocks, source=FLOW_SOURCES.get(str(getattr(self, "FLOW", "")), "draft"),  # type: ignore[arg-type]
            revision_id=str(getattr(s, "draft_id", "") or ""), catalogue=cat,
            budget=Budget(max_runs=int(st.lab_max_commands), max_corrections=int(getattr(self, "MAX_CORRECTIONS", 0) or 0)),
        )
        rec.detail["lab_plan"] = {k: plan[k] for k in ("source", "target", "runs", "unsupported", "over_budget")}
        missing: dict[str, None] = {}  # tools the lab image lacks, in the order the commands asked for them
        installed: dict[str, None] = {}  # tools runs installed from the tool cache (D-225), and fallbacks used
        used_fallbacks: dict[str, None] = {}
        used_emulators: dict[str, None] = {}
        unavailable = ""
        flags = list(doc.get("fact_check_flags") or [])
        updated_body = str(doc.get("body_mdx") or "")
        starts: list[int] = []  # KAN-127: where each block's flags begin, for its transcript entry
        ran: dict[int, tuple[dict[str, Any], float]] = {}
        sessions: dict[int, Any] = {}  # KAN-126: each session block's result (or the error its session run raised)
        recorded: dict[int, dict[str, Any]] = {}  # D-301: each block's recording, given its outcome after the transcript
        for blk in blocks:
            starts.append(len(flags))
            mk: Markers = getattr(blk, "markers", None) or Markers()
            for problem in mk.problems:
                flags.append({"claim": blk.command[:200], "reason": f"Lab marker ignored: {problem} (docs/seo/LAB_BLOCK_MARKERS.md)", "severity": "warning"})
            if mk.skip:
                # KAN-125: the writer kept it out of the lab; never counted as verified.
                skipped += 1
                LAB_COMMANDS.labels("skipped").inc()
                flags.append({"claim": blk.command[:200], "reason": 'Skipped in the lab (lab="skip"): this block was not run, so it is not verified', "severity": "warning"})
                outcomes[blk.index] = "skipped"
                continue
            if blk.mode != "sandbox" and (mk.no_run or mk.env or mk.cwd or mk.timeout_s):
                flags.append({"claim": blk.command[:200], "reason": f"Lab markers no_run, env, cwd and timeout apply to sandbox blocks only; ignored for this {blk.mode} block", "severity": "warning"})
                mk = replace(mk, no_run=False, env=(), cwd="", timeout_s=0)
            if mk.no_run and not syntax_check(blk.lang):
                skipped += 1
                LAB_COMMANDS.labels("skipped").inc()
                flags.append({"claim": blk.command[:200], "reason": f'Not verified: the lab has no syntax check for {blk.lang or "plain"} blocks (lab="no_run"), so it was not run', "severity": "warning"})
                outcomes[blk.index] = "skipped"
                classes[blk.index] = "unsupported"
                continue
            if mk.timeout_s and not effective_timeout(mk, limit_s):
                flags.append({"claim": blk.command[:200], "reason": f'timeout="{mk.timeout_s}" is not below the lab\'s own limit ({limit_s} s), which applies: a block timeout can only lower it', "severity": "warning"})
            # A cloud call an enabled pool emulator serves runs there (D-238); the result says "Verified on emulator".
            on_pool = blk.mode == "sandbox" and bool(pool_for(blk.command, pool_on()))
            if not mk.no_run and not on_pool and (need := needs_outside(blk.command, blk.mode, can_build=can_build, has_cluster=has_cluster(blk))):
                outside += 1
                LAB_COMMANDS.labels("cant_verify").inc()
                flags.append({"claim": blk.command[:200], "reason": f"Can't verify in the lab: the command needs {need}, which the lab does not have", "severity": "warning"})
                classes[blk.index] = "unsupported"
                continue
            send = blk
            in_session = blk.mode == "sandbox" and bool(session_of(blk.command)) and not mk.no_run
            if in_session and (mk.env or mk.cwd or mk.timeout_s):
                # KAN-126's session carries exports and the folder from block to block; the session's own tags do that.
                flags.append({"claim": blk.command[:200], "reason": "Lab markers env, cwd and timeout are ignored in a # lab:session block (export and cd inside the session instead)", "severity": "warning"})
                mk = replace(mk, env=(), cwd="", timeout_s=0)
            if not in_session and needs_script(mk, hidden, blk.mode):
                # The block runs inside a script (setup, its markers, teardown): no terminal capture of a script.
                send = replace(blk, command=step_script(blk.command, blk.lang, mk, hidden, limit_s), capture="none")
            if blk.mode == "sandbox" and not mk.no_run:
                sandbox_steps.append((blk.command, mk))
                step_emulators.update(dict.fromkeys(getattr(blk, "emulators", ()) or ()))
                large = large or getattr(blk, "size", "") == "large"
                clustered = clustered or has_cluster(blk)
            marks[blk.index] = mk
            t0 = time.monotonic()
            try:
                if blk.mode == "sandbox" and session_of(blk.command) and not mk.no_run:
                    res, lead = await self._session_result(blk, blocks, sessions, lab_fn, can_build)
                else:
                    res, lead = await (lab_fn(send) if lab_fn is not None else self._call_lab_manager(send, attest=blk.command if send is not blk else "")), True
            except LabCommandRefused as e:
                refused += 1
                LAB_COMMANDS.labels("refused").inc()
                flags.append({"claim": blk.command[:200], "reason": f"Not verified: the lab will not run this command ({str(e)[:200]})", "severity": "warning"})
                classes[blk.index] = "unsupported"
                continue
            except Exception as e:  # the lab ran nothing (token refused, down, no answer): the other commands would fail the same way
                unavailable = str(e)[:200] if isinstance(e, LabUnavailable) else f"{type(e).__name__}: {str(e)[:200]}"
                break
            if res.get("skipped"):
                # KAN-126: an earlier block of its session failed, so this one never ran. Nothing about this block.
                unverified += 1
                LAB_COMMANDS.labels("skipped").inc()
                flags.append({"claim": blk.command[:200], "reason": f"Not verified: it did not run because {str(res['skipped'])[:200]}", "severity": "warning"})
                classes[blk.index] = "skipped"
                continue
            rc = int(res.get("exit_code", 1))
            if not accept_result(res, str(getattr(s, "draft_id", "") or "")):
                # D-409: evidence signed for another revision of the draft is not this revision's; the run still counts.
                res = {k: v for k, v in res.items() if k != "evidence"}
                logger.warning(f"Block {blk.index}: the Lab's signed evidence names another revision; it is not used", extra={"event": "lab_evidence_stale"})
            ran[blk.index] = (res, time.monotonic() - t0)
            if lead:  # a session's installs and fallbacks are counted once, with its first block
                _count_run(res, on_pool)
            installed.update(dict.fromkeys(map(str, res.get("installed") or [])))
            used_fallbacks.update(dict.fromkeys(map(str, res.get("fallbacks") or [])))
            entry: dict[str, Any] | None = None
            if not res.get("timed_out"):
                # D-202: what the lab printed is a recording the article's output blocks may copy.
                entry = evidence_entry(via="verify", mode=blk.mode, command=blk.command, result=res, run_id=str(getattr(s, "id", "") or "") or None)
                entry["lab"] = recording_recipe(blk, hidden)  # D-301: enough to run it again as it ran here
                recorded[blk.index] = entry
                doc.setdefault("lab_evidence", []).append(entry)
            stderr = str(res.get("stderr") or "")
            # KAN-125: the lab's own trouble is never a pass, also for a block that should fail.
            setup_failed = send is not blk and rc == SETUP_FAILED_RC and "hidden setup block failed" in stderr
            block_timeout = send is not blk and rc == TIMEOUT_RC and bool(effective_timeout(mk, limit_s)) and TIMEOUT_RC not in mk.exit_codes
            cwd_failed = send is not blk and rc == CWD_FAILED_RC and bool(mk.cwd)
            lab_trouble = rc != 0 and bool(
                setup_failed or block_timeout or cwd_failed or missing_commands(rc, stderr) or read_only_failure(rc, stderr)
                or res.get("emulators_off") or res.get("emulator_errors") or res.get("not_started") or res.get("timed_out")
            )
            ok = not lab_trouble and (rc == 0 if mk.no_run else mk.passes(rc))
            exit_ok[blk.index] = ok and not mk.no_run
            if any(not f.startswith("another node") for f in res.get("failover") or []):
                # D-233: the lab pod ran on the other CPU type or an older lab image: not what a reader runs.
                if rc == 0:
                    LAB_VERIFIED_WITH.labels("failover").inc()
                # KAN-110: a run under qemu says so ("ran under qemu emulation (arm64 on amd64)").
                emulation = f"; {res['emulation']}" if res.get("emulation") else ""
                flags.append({"claim": blk.command[:200], "reason": f"Verified after a lab failover, on {'; '.join(map(str, res['failover']))[:200]}{emulation}", "severity": "warning"})
            if res.get("fallbacks"):
                # D-225: a fallback ran in the listed tool's place. The command may pass, but not with what the article names.
                if rc == 0:
                    LAB_VERIFIED_WITH.labels("fallback").inc()
                flags.append({"claim": blk.command[:200], "reason": f"Verified with a fallback, not the tool the article names: {'; '.join(map(str, res['fallbacks']))[:200]}", "severity": "warning"})
            used_emulators.update(dict.fromkeys(map(str, res.get("emulators") or [])))
            emulated = [str(e) for e in res.get("emulators") or [] if e != "browser"]  # D-259: the browser opens the real site
            if ok and emulated:
                LAB_VERIFIED_WITH.labels("emulator").inc()
                flags.append({"claim": blk.command[:200], "reason": f"Verified on emulator, not the real service: {', '.join(emulated)[:200]}", "severity": "warning"})
            if ok and not mk.no_run:
                fell_back = {str(f).split(" → ", 1)[0] for f in res.get("fallbacks") or []}
                for name in commands_in(blk.command):
                    tool = cat.tool(name)
                    if tool is None or name in fell_back or name in version_flagged:
                        continue
                    named = [v for v in named_versions(body, name) if version_differs(v, tool.version)]
                    if named:
                        version_flagged.add(name)
                        LAB_VERIFIED_WITH.labels("version_differs").inc()
                        flags.append({"claim": blk.command[:200], "reason": f"Verified with {name} {tool.version}, but the article names {name} {', '.join(named)}: its output may differ", "severity": "warning"})
            got = compare(mk.expect, str(res.get("stdout") or ""), similarity) if ok and mk.expect and not mk.no_run else None
            if ok and mk.no_run:
                # KAN-125: a syntax check is not a run, so it is not counted as verified.
                syntax_checked += 1
                outcomes[blk.index] = "syntax_checked"
                LAB_COMMANDS.labels("syntax_checked").inc()
                flags.append({"claim": blk.command[:200], "reason": f'Syntax checked only (lab="no_run"): {str(res.get("stdout") or "").strip()[-80:] or "syntax ok"}; the block was not run', "severity": "warning"})
            elif ok and mk.expect and got is not None and not got[0]:
                # KAN-125: the command ran as expected but printed something else: a warning (owner: fallbacks and
                # mismatches stay warnings), not counted as verified.
                mismatched += 1
                outcomes[blk.index] = "output_mismatch"
                LAB_COMMANDS.labels("output_mismatch").inc()
                if entry is not None:
                    entry["expected_output"] = mk.expect.text
                    entry["output_mismatch"] = True  # D-299: not a good output, so never a command's golden output
                ratio = f" (similarity {got[2]}, below the {similarity} set in SEO_LAB_EXPECT_SIMILARITY)" if got[2] is not None else ""
                flags.append({"claim": blk.command[:200], "reason": f'Output does not match its expected output (expect="{mk.expect.mode}"): {first_difference(mk.expect, str(res.get("stdout") or ""))}{ratio}', "severity": "warning"})
            elif ok:
                outcomes[blk.index] = "passed"
                if mk.expect and got is not None:
                    matched += 1
                    if entry is not None:
                        entry["expected_output"] = mk.expect.text  # the output block was checked against this run
                    if got[1] == "similarity":
                        flags.append({"claim": blk.command[:200], "reason": f"Output matched its expected output only by similarity {got[2]} (SEO_LAB_EXPECT_SIMILARITY {similarity}), not exactly", "severity": "warning"})
                verified += 1
                LAB_COMMANDS.labels("verified").inc()
                media_b64 = res.get("media_b64")
                media_mime = res.get("media_mime")
                if media_b64 and media_mime in ("image/png", "image/gif"):
                    ext = "gif" if media_mime == "image/gif" else "png"
                    alt = f"Verified terminal output for {blk.command.splitlines()[0][:120]}"
                    try:
                        up = await self.deps.web.store_draft_media(
                            s.draft_id,
                            {"filename": f"lab-{blk.index}.{ext}", "alt": alt, "mimeType": media_mime, "data": media_b64, "command": blk.command[:500]},
                        )
                        src = str(up.get("src") or "")
                        if (ref := media_ref(media_b64, up)) is not None:
                            res["evidence_media"] = ref  # D-408: the capture the run's signed evidence names
                        if src:
                            captures += 1
                            clean_block = strip_session_tags(strip_verify_fence_attrs(blk.full_match))
                            img_md = f"\n\n![{alt}]({src})"
                            if clean_block in updated_body:
                                updated_body = updated_body.replace(clean_block, clean_block + img_md, 1)
                    except Exception as e:
                        logger.warning(f"Lab media upload failed for block {blk.index}: {e}", extra={"event": "lab_media_failed"})
            elif setup_failed:
                unverified += 1
                LAB_COMMANDS.labels("setup_failed").inc()
                classes[blk.index] = "needs_human_verification"
                flags.append({"claim": blk.command[:200], "reason": f'Not verified: the hidden setup (lab="setup") failed before this block ran: {stderr[:200]}', "severity": "warning"})
            elif block_timeout:
                unverified += 1
                LAB_COMMANDS.labels("timed_out").inc()
                classes[blk.index] = "needs_human_verification"
                flags.append({"claim": blk.command[:200], "reason": f'Not verified: the block did not finish within its own timeout ({effective_timeout(mk, limit_s)} s, timeout="{mk.timeout_s}")', "severity": "warning"})
            elif cwd_failed:
                unverified += 1
                LAB_COMMANDS.labels("read_only").inc()
                classes[blk.index] = "needs_human_verification"
                flags.append({"claim": blk.command[:200], "reason": f'Not verified: the lab could not make or enter cwd="{mk.cwd}"', "severity": "warning"})
            elif tools := missing_commands(rc, str(res.get("stderr") or "")):
                # A Terraform calendar draft (2026-12-04) failed validation on "terraform: command not found": the
                # lab image had no terraform, which says nothing about the article (D-158).
                unverified += 1
                LAB_COMMANDS.labels("missing_tool").inc()
                classes[blk.index] = "environment_unavailable"
                missing.update(dict.fromkeys(tools))
                errors = [*(res.get("wake_errors") or []), *(res.get("install_errors") or [])]
                why = f" (could not install: {'; '.join(map(str, errors))[:200]})" if errors else ""
                unknown = [t for t in tools if cat.tool(t) is None and t not in cat.base_commands]
                proposed.update(dict.fromkeys(unknown))
                propose = (
                    f". Proposed addition: [tools.{unknown[0]}] in {LAB_TOOLS_FILE} (version, download URL, sha256 from the project's published checksums)" if len(unknown) == 1
                    else f". Proposed additions: {', '.join(f'[tools.{t}]' for t in unknown)} in {LAB_TOOLS_FILE}" if unknown else ""
                )
                flags.append({"claim": blk.command[:200], "reason": f"Not verified: the lab has no {', '.join(tools)}{why} (its tools are listed in {LAB_TOOLS_FILE}){propose}", "severity": "warning"})
            elif read_only_failure(rc, str(res.get("stderr") or "")):
                # "Vendor-Neutral AI Coding Harness" (2026-12-13, KAN-35) failed validation on "mkdir: Read-only file
                # system": the lab could not write, which says nothing about the article (D-195).
                unverified += 1
                LAB_COMMANDS.labels("read_only").inc()
                classes[blk.index] = "unsupported"
                flags.append({"claim": blk.command[:200], "reason": "Not verified: the command writes outside the lab's writable folder (the lab's file system is read-only there)", "severity": "warning"})
            elif res.get("emulators_off") or res.get("emulator_errors"):
                # D-231: the command needed an emulator that is switched off or did not start: nothing about the article.
                unverified += 1
                LAB_COMMANDS.labels("emulator_unavailable").inc()
                classes[blk.index] = "environment_unavailable"
                why = "; ".join([*(f"{n} is off (SEO_LAB_EMULATORS)" for n in res.get("emulators_off") or []), *map(str, res.get("emulator_errors") or [])])
                flags.append({"claim": blk.command[:200], "reason": f"Not verified: the emulator it needs is not available ({why[:200]})", "severity": "warning"})
            elif res.get("not_started"):
                unverified += 1
                LAB_COMMANDS.labels("not_started").inc()
                classes[blk.index] = "environment_unavailable"
                flags.append({"claim": blk.command[:200], "reason": f"Not verified: the lab pod did not start in time ({str(res.get('stderr') or '')[:150]})", "severity": "warning"})
            elif res.get("timed_out"):
                unverified += 1
                LAB_COMMANDS.labels("timed_out").inc()
                classes[blk.index] = "environment_unavailable"
                flags.append({"claim": blk.command[:200], "reason": f"Not verified: the lab did not answer within {st.lab_job_timeout_s} s", "severity": "warning"})
            else:
                failed += 1
                LAB_COMMANDS.labels("failed").inc()
                err = str(res.get("stderr") or res.get("stdout") or f"exit code {rc}")[:300]
                if mk.no_run:
                    reason = f'Syntax check failed (lab="no_run"): {err}'
                elif mk.should_fail or mk.exit_codes:
                    reason = f"Ephemeral lab ({blk.mode}) exited {rc}, but the block expects {mk.wanted()}: {err if rc else 'it succeeded'}"
                else:
                    reason = f"Ephemeral lab ({blk.mode}) failed with exit {rc}: {err}"
                flags.append({"claim": blk.command[:200], "reason": reason, "severity": "error"})
        doc["lab_transcript"] = block_transcript(blocks, starts, flags, ran, outcomes)
        for t in doc["lab_transcript"]:
            if (rec_entry := recorded.get(t["block"])) is not None:
                rec_entry["lab"]["outcome"] = t["outcome"]
        # D-408 (KAN-195): the CMS countersigns each run's signed evidence before the records name it.
        evidence = await countersign_runs(self.deps.web, str(getattr(s, "draft_id", "") or ""), [r for r, _ in ran.values()], logger)
        if evidence["sent"]:
            rec.detail["lab_evidence"] = evidence
        # D-349 (Phase 10): one verification record per marked block, with the fixed outcome set.
        doc["verification_records"] = verification_records(
            blocks, doc["lab_transcript"], ran, classes, marks, exit_ok,
            article_id=str(getattr(s, "article_id", "") or getattr(s, "live_post_id", "") or "") or None,
            revision_id=str(getattr(s, "draft_id", "") or "") or None,
            catalogue=cat,
        )
        control = ""
        if not unavailable and hidden.get("check"):
            control = await self._negative_control(hidden, sandbox_steps, tuple(step_emulators), limit_s, lab_fn, flags, large, clustered)
        if unavailable:
            # One note for the reviewer, not one per command: the lab's error says nothing about the article.
            unchecked = len(blocks) - verified - failed - refused - unverified - outside
            LAB_COMMANDS.labels("lab_unavailable").inc(unchecked)
            flags.append({"claim": "Lab verification", "reason": f"The lab did not run ({unavailable}); {count(unchecked, 'command')} in this draft not checked", "severity": "warning"})
        doc["body_mdx"] = updated_body
        if verified == 0 and not unavailable and (shell := shell_blocks(strip_verify_fence_attrs(body))):
            # D-279: a lab-heavy draft with nothing verified must not look checked (KAN-119: BuildKit and Keycloak drafts).
            flags.insert(0, unverified_flag(shell, f"{count(len(blocks), 'marked command')}, none passed"))
        doc["fact_check_flags"] = flags
        rec.detail.update(
            {
                "enabled": True, "blocks": len(blocks), "verified": verified, "failed": failed, "refused": refused, "unverified": unverified, "captures": captures,
                **({"cant_verify": outside} if outside else {}), **({"proposed_tools": list(proposed)} if proposed else {}),
                **({"missing_tools": list(missing)} if missing else {}),
                **({"installed_tools": list(installed)} if installed else {}),
                **({"fallbacks": list(used_fallbacks)} if used_fallbacks else {}), **({"unavailable": unavailable} if unavailable else {}),
                **({"emulators": list(used_emulators)} if used_emulators else {}),
                **({"skipped": skipped} if skipped else {}), **({"syntax_checked": syntax_checked} if syntax_checked else {}),
                **({"output_matched": matched} if matched else {}), **({"output_mismatch": mismatched} if mismatched else {}),
                **({"negative_control": control} if control else {}),
            }
        )
        if unavailable:
            logger.warning(
                f"Lab verification did not run ({unavailable}): {verified} verified, {failed} failed, {count(len(blocks) - verified - failed - refused - unverified - outside, 'command')} not checked",
                extra={"event": "lab_unavailable", "verified": verified, "failed": failed, "refused": refused},
            )
            return
        logger.info(
            f"Lab verification: {verified} verified, {failed} failed"
            + (f", {refused} refused by the lab" if refused else "")
            + (f", {unverified} not verified" if unverified else "")
            + (f", {outside} the lab can't verify (they need a daemon, cloud keys, a cluster, hosts or systemd)" if outside else "")
            + (f", {skipped} skipped" if skipped else "") + (f", {syntax_checked} syntax checked only" if syntax_checked else "")
            + (f", {mismatched} with output that does not match the expected output" if mismatched else "")
            + (f", negative control: {control.replace('_', ' ')}" if control else "")
            + f", {captures} terminal capture(s) uploaded"
            + (f". Installed for these runs: {', '.join(installed)}" if installed else "")
            + (f". Fallbacks used: {', '.join(used_fallbacks)}" if used_fallbacks else "")
            + (f". The lab has no {', '.join(missing)}: add {'it' if len(missing) == 1 else 'them'} to {LAB_TOOLS_FILE} to check such commands" if missing else ""),
            extra={
                "event": "lab_verified", "verified": verified, "failed": failed, "refused": refused, "unverified": unverified, "cant_verify": outside, "captures": captures,
                "missing_tools": list(missing), "installed_tools": list(installed), "fallbacks": list(used_fallbacks), "proposed_tools": list(proposed),
                "skipped": skipped, "syntax_checked": syntax_checked, "output_mismatch": mismatched, "negative_control": control or None,
            },
        )

    async def _session_result(self, blk: Any, blocks: list[Any], sessions: dict[int, Any], lab_fn: Any, can_build: bool) -> tuple[dict[str, Any], bool]:
        """KAN-126: the result of one block of a `# lab:session=NAME` session. The first block of a session runs all its
        blocks (the sandbox ones the lab can run, in draft order) in one lab run, joined with `# lab:block=N` lines;
        the result is split per block. Returns (this block's result, whether it is the session's first block)."""
        if blk.index not in sessions:
            name = session_of(blk.command)
            group = [
                b for b in blocks
                if b.mode == "sandbox" and session_of(b.command) == name and b.index >= blk.index
                and not b.markers.skip and not b.markers.no_run  # KAN-125: skipped and syntax-only blocks are not run
                and (bool(pool_for(b.command, pool_on())) or not needs_outside(b.command, b.mode, can_build=can_build, has_cluster=has_cluster(b)))
            ]
            capture = "gif" if any(b.capture == "gif" for b in group) else "png" if any(b.capture == "png" for b in group) else "none"
            run = SimpleNamespace(
                index=f"{group[0].index}-{group[-1].index} (session {name})" if len(group) > 1 else group[0].index, mode="sandbox",
                command=join_blocks([(b.index, b.command) for b in group]), capture=capture, full_match="session",
                emulators=tuple(dict.fromkeys(e for b in group for e in (getattr(b, "emulators", ()) or ()))),
                # D-288/D-302: the session's one run gets the large size and its own cluster when one of its blocks asked.
                size="large" if any(getattr(b, "size", "") == "large" for b in group) else "default",
                cluster="vcluster" if any(getattr(b, "cluster", "") == "vcluster" for b in group) else "",
            )
            try:
                res = dict(await (lab_fn(run) if lab_fn is not None else self._call_lab_manager(run)))
            except Exception as e:
                sessions.update({b.index: e for b in group})
                raise
            sessions.update(split_session(res, group))
        got = sessions[blk.index]
        if isinstance(got, BaseException):
            raise got
        return got

    async def _negative_control(
        self, hidden: dict[str, list[str]], steps: list[tuple[str, Markers]], emulators: tuple[str, ...], limit_s: int, lab_fn: Any, flags: list[dict[str, Any]], large: bool = False,
        clustered: bool = False,
    ) -> str:
        """KAN-125: the lab="check" block, in one run, must fail before the article's sandbox steps and pass after them
        (Instruqt's track test). Returns passed, check_passes_before, check_fails_after or not_run, and adds the flags."""
        checks = hidden.get("check") or []
        claim = f"Negative control: {checks[0].splitlines()[0][:150]}"
        if len(checks) > 1:
            flags.append({"claim": claim, "reason": f'Only the first lab="check" block is used; {count(len(checks) - 1, "other")} ignored', "severity": "warning"})
        if not steps:
            flags.append({"claim": claim, "reason": "Negative control not run: the draft has no sandbox step the lab ran", "severity": "warning"})
            return "not_run"
        blk = SimpleNamespace(index=0, mode="sandbox", lang="bash", command=check_script(checks[0], steps, hidden, limit_s), capture="none", full_match="", emulators=emulators, markers=Markers(), size="large" if large or clustered else "default", cluster="vcluster" if clustered else "")
        try:
            res = dict(await (lab_fn(blk) if lab_fn is not None else self._call_lab_manager(blk)))
        except LabCommandRefused as e:
            flags.append({"claim": claim, "reason": f"Negative control not run: the lab will not run it ({str(e)[:200]})", "severity": "warning"})
            return "not_run"
        except Exception as e:
            flags.append({"claim": claim, "reason": f"Negative control not run: the lab did not run it ({type(e).__name__}: {str(e)[:200]})", "severity": "warning"})
            return "not_run"
        got = check_results(str(res.get("stdout") or ""))
        before, after = got.get("before"), got.get("after")
        LAB_COMMANDS.labels("negative_control").inc()
        if before is None or after is None:
            why = str(res.get("stderr") or "")[:200] or f"exit {res.get('exit_code')}"
            flags.append({"claim": claim, "reason": f"Negative control not run to the end ({why})", "severity": "warning"})
            return "not_run"
        if after != 0:
            flags.append({"claim": claim, "reason": f"Negative control: the check still fails after the article's steps (exit {after}): {str(res.get('stderr') or '')[:200]}", "severity": "error"})
            return "check_fails_after"
        if before == 0:
            flags.append({"claim": claim, "reason": "Negative control: the check already passes before the article's steps, so it does not show that the steps work", "severity": "warning"})
            return "check_passes_before"
        return "passed"

    async def _check_links(self, doc: dict[str, Any], rec: Any, logger: logging.Logger) -> None:
        """KAN-133: every link in `doc["body_mdx"]` is checked, by the web app's guarded fetcher with a HEAD request (or
        a GET whose body is not read), never from the lab sandbox. A broken link or an address that does not answer is a
        warning flag on the draft ("Link check: ..."), which a person can mark fixed. A site that refuses automated
        checks (401/403/429) is counted, not flagged. Examples in code, localhost, reserved names and private addresses
        are left out (app/execution/links.py)."""
        urls, skipped = draft_links(str(doc.get("body_mdx") or ""))
        check = getattr(self.deps.web, "check_links", None)
        rec.detail["links"] = {"found": len(urls) + len(skipped), "checked": 0, "skipped": len(skipped)}
        left_out = f"; {count(len(skipped), 'link')} left out ({_reasons(skipped)})" if skipped else ""
        if not urls:
            logger.info(f"Link check: nothing to check in this draft{left_out}", extra={"event": "link_check_nothing", "skipped": len(skipped)})
            return
        if check is None:
            return
        logger.info(
            f"Link check started: {count(len(urls), 'link')} in this draft, checked by the web app with HEAD requests (the lab does not fetch them){left_out}",
            extra={"event": "link_check_started", "links": len(urls), "skipped": len(skipped)},
        )
        try:
            r = await self.retry(lambda: check({"urls": urls, "runId": str(getattr(self.state, "id", "") or "") or None}))
        except WebAppError as e:
            rec.detail["links"]["error"] = f"{e.status} {e.code}"
            logger.warning(
                f"Link check did not run: the web app answered {e.status} ({e.message[:200]}); {count(len(urls), 'link')} in this draft not checked",
                extra={"event": "link_check_not_run", "links": len(urls), "status": e.status},
            )
            return
        flags: list[dict[str, str]] = []
        tally: dict[str, int] = {}
        blocked: list[str] = []
        for res in r.get("results") or []:
            st = str(res.get("status") or "")
            tally[st] = tally.get(st, 0) + 1
            url = str(res.get("url") or "")[:300]
            code = res.get("httpStatus")
            if st == "broken":
                where = f"HTTP {code}" if code else "not found"
                flags.append({"claim": url, "reason": f"{LINK_CHECK_PREFIX} the link is broken ({where}). Fix the address or remove the link.", "severity": "warning"})
                logger.warning(f"Link check: {url} is broken ({where})", extra={"event": "link_broken", "url": url, "http_status": code})
            elif st == "error":
                why = f"the server answered HTTP {code}" if code else f"no answer: {str(res.get('error') or 'request failed')[:150]}"
                flags.append({"claim": url, "reason": f"{LINK_CHECK_PREFIX} the address did not work ({why}). It may be a wrong endpoint: check it.", "severity": "warning"})
                logger.warning(f"Link check: {url} did not work ({why})", extra={"event": "link_unreachable", "url": url, "http_status": code})
            elif st == "blocked":
                blocked.append(url)
        doc["fact_check_flags"] = list(doc.get("fact_check_flags") or []) + flags
        checked = sum(n for k, n in tally.items() if k != "skipped")
        rec.detail["links"].update({"checked": checked, **tally})
        ok = tally.get("ok", 0) + tally.get("redirect", 0)
        logger.log(
            logging.WARNING if flags else logging.INFO,
            f"Link check finished: {count(checked, 'link')} checked, {ok} working"
            + (f" ({tally['redirect']} through a redirect)" if tally.get("redirect") else "")
            + (f", {count(len(flags), 'warning')} on the draft for broken or unreachable links" if flags else "")
            + (f", {count(len(blocked), 'site')} refusing automated checks, so not judged ({', '.join(blocked[:5])})" if blocked else "")
            + (f", {tally['skipped']} not checked by the web app" if tally.get("skipped") else ""),
            extra={"event": "link_check_finished", "checked": checked, "warnings": len(flags), "blocked": len(blocked), **log_fields(tally, "links")},
        )

    def _lab_ready(self) -> bool:
        """The lab can run a command for this flow: verification is on and there is a lab to ask."""
        st = self.deps.settings
        return bool(st.lab_verification_enabled and (self.deps.extra.get("lab_run") is not None or st.lab_manager_url))

    async def _lab_capture(self, mode: str, command: str) -> dict[str, Any]:
        """One command for the writer's capture_output tool (D-202), through the same lab as the marked commands."""
        blk = SimpleNamespace(index=0, mode=mode, command=command, capture="none", full_match="")
        # D-409 (KAN-196): the same planner as the marked blocks; the Lab still decides what it runs.
        plan = plan_blocks([blk], source="capture_output", revision_id=str(getattr(self.state, "draft_id", "") or ""), catalogue=lab_tools(), budget=Budget(max_runs=1, max_corrections=0))
        if plan["unsupported"]:
            logging.getLogger(__name__).info(f"capture_output: {plan['steps'][0]['reason']}", extra={"event": "lab_plan_unsupported", "source": "capture_output"})
        lab_fn = self.deps.extra.get("lab_run")
        return dict(await (lab_fn(blk) if lab_fn is not None else self._call_lab_manager(blk)))

    async def _call_lab_manager(self, blk: Any, attest: str = "") -> dict[str, Any]:
        """POST the command to the seo-agent's lab endpoint, and once more if the seo-agent restarted under the first
        request (KAN-188, review finding 7): a rollout used to leave the block "not checked". The second try waits
        SEO_LAB_RESTART_RETRY_SECONDS for the new pod first. A timeout or any other error is not retried."""
        import asyncio

        try:
            return await self._post_lab_run(blk, attest)
        except LabRestarting as e:
            wait = max(0, int(getattr(self.deps.settings, "lab_restart_retry_s", 20) or 0))
            logging.getLogger(__name__).warning(
                f"lab run: the seo-agent went away ({e}); asking once more in {wait} s",
                extra={"event": "lab_restart_retry", "run_id": str(getattr(self.state, "id", "")), "wait_s": wait},
            )
            await asyncio.sleep(wait)
            return await self._post_lab_run(blk, attest)

    async def _post_lab_run(self, blk: Any, attest: str = "") -> dict[str, Any]:
        """One POST to the seo-agent's lab endpoint. A flow-run pod has no agent token, so it sends the lab run token
        derived from the callback token (execution/lab.py lab_run_token). Raises LabCommandRefused (422), LabRestarting
        (the seo-agent went away under the request) or LabUnavailable (any other error, or no answer)."""
        import httpx

        st = self.deps.settings
        token = lab_run_token(st.callback_token) or st.agent_token
        headers = {"Authorization": f"Bearer {token}"} if token else {}
        # D-274: the lab run's span joins this flow step's trace, and its logs say what the run is for.
        from .. import lineage, tracing

        headers = lineage.headers(tracing.inject(headers))  # KAN-205: + the step's lineage ids as baggage
        what = f"command block {blk.index}" if getattr(blk, "full_match", "") else "a capture_output call"
        draft = getattr(self.state, "draft_id", "") or ""
        # D-301: re-verification runs a live post's blocks through _verify_in_lab, so the run names the post.
        live = getattr(self.state, "live_post_id", "") or ""
        of = f" of draft {draft}" if draft else f" of the live post {live} (re-verifying)" if live else ""
        # D-291: a caller with its own words for the run (reverify_published_flow) sets blk.purpose.
        purpose = (getattr(blk, "purpose", "") or f"{what}{of} in flow run {self.state.id}")[:200]
        try:
            # One start wait per try: the first and each failover layer (D-233), plus the installs' own time, which
            # is the start time too (D-254).
            start = st.lab_start_timeout_s or st.lab_job_timeout_s
            # D-302: a run with its own cluster waits up to a start for it before the Job.
            cluster = run_cluster(blk.command, getattr(blk, "cluster", "")) if blk.mode == "sandbox" else ""
            starts = start * (1 + len(getattr(st, "lab_failover", ()) or ()))
            # Plus the pool wait before the Job is made: the wake, and again for a fallback (D-260, KAN-98).
            pool = pool_for(blk.command, getattr(st, "lab_pool_emulators", ()) or (), tuple(getattr(blk, "emulators", ()) or ())) if blk.mode == "sandbox" else []
            pool_wait = pool_wait_s(pool, getattr(st, "lab_pool_wake_s", 0) or 0)
            if "browser" in pool and (getattr(st, "lab_browser_max_parallel", 0) or 0) > 0:
                pool_wait += start  # D-268: a run over the browser cap waits up to a start for a slot
            # D-231: a run with sidecar emulators waits up to a start for an emulator slot (SEO_LAB_EMULATOR_MAX_RUNS).
            # D-288: a large run waits for the same slot.
            if blk.mode == "sandbox" and (getattr(st, "lab_emulator_max_runs", 0) or 0) > 0:
                tagged = [n for n in (getattr(blk, "emulators", ()) or ()) if n not in POOL]
                if select_emulators(blk.command, tagged, tuple(getattr(st, "lab_emulators", ()) or ()))[0] or run_size(blk.command, getattr(blk, "size", "")) == "large" or cluster:
                    pool_wait += start
            install = getattr(st, "lab_install_timeout_s", 0) or start  # D-273: the installs' own time
            async with httpx.AsyncClient(timeout=pool_wait + starts + install + st.lab_job_timeout_s + 20 + (start if cluster else 0)) as client:
                r = await client.post(
                    f"{st.lab_manager_url}/internal/lab/run",
                    json={
                        "mode": blk.mode, "command": blk.command, "capture": blk.capture, "run_hint": str(self.state.id)[:12], "purpose": purpose,
                        "emulators": list(getattr(blk, "emulators", ()) or ()), "size": "large" if cluster else run_size(blk.command, getattr(blk, "size", "")),
                        "cluster": cluster, **({"attest": attest} if attest else {}), **run_subject(self.state),
                    },
                    headers=headers,
                )
        except (httpx.ConnectError, httpx.RemoteProtocolError, httpx.ReadError) as e:
            raise LabRestarting(f"no answer from the seo-agent: {type(e).__name__}") from e
        except httpx.HTTPError as e:
            raise LabUnavailable(f"no answer from the seo-agent: {type(e).__name__}") from e
        detail = ""
        if r.is_error:
            try:
                got = r.json()
            except ValueError:
                got = None
            d = got.get("detail") if isinstance(got, dict) else None
            if isinstance(d, list) and d and isinstance(d[0], dict):  # FastAPI's own validation error (e.g. a command over LAB_COMMAND_MAX characters)
                d = d[0].get("msg")
            detail = str(d or "")[:200]
        if r.status_code == 422:
            raise LabCommandRefused(detail or "it fails the lab's safety rules")
        # A 502/503/504 with no answer of the seo-agent's own (the mesh's "no healthy upstream" during a rollout). The
        # seo-agent's own 503 ("not configured") carries a detail and is not a restart.
        if r.status_code in (502, 503, 504) and not detail:
            raise LabRestarting(f"HTTP {r.status_code}" + (f": {detail}" if detail else ""))
        if r.is_error:
            raise LabUnavailable(f"HTTP {r.status_code}" + (f": {detail}" if detail else ""))
        return dict(r.json())
