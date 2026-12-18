"""Ephemeral lab verification Jobs in the same namespace (jithendar) for command fact-checking and terminal captures.

Two strictly separated execution modes:
- `sandbox`: ephemeral pod with `automountServiceAccountToken: false` and deny-all egress except the one-time
  callback to `seo-agent:8080`. Runs self-contained Linux/CLI checks (`sshd -t`, `ssh-keygen`, `openssl`, `helm`, etc.).
- `k3s-ro`: ephemeral pod bound to a read-only `seo-lab-k3s-ro` ServiceAccount (no Secrets, no ConfigMaps, no exec,
  no writes). Accepts ONLY structured, allowlisted `kubectl` read-only verbs (never raw shell strings).

Every lab Job runs with `backoffLimit: 0`, short `activeDeadlineSeconds`, `ttlSecondsAfterFinished`, and is explicitly
deleted as soon as its one-time-token callback arrives (or on timeout), so lab pods come and go on demand.
"""

from __future__ import annotations

import asyncio
import copy
import functools
import hashlib
import hmac
import ipaddress
import json
import logging
import os
import re
import secrets
import shlex
import time
from collections.abc import Awaitable, Callable, Sequence
from contextvars import ContextVar
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any, Literal
from urllib.parse import urlsplit

from ..tools import redact
from .lab_build import BuildSidecar, add_build_sidecar, needs_build
from .lab_emulators import Emulator
from .lab_emulators import enabled_names as enabled_emulator_names
from .lab_emulators import lab_env as emulator_lab_env
from .lab_emulators import select as select_emulators
from .lab_emulators import sidecar as emulator_sidecar
from .lab_markers import Markers, expectation_after, hidden_role, parse_markers, strip_for_readers
from .lab_placement import LabPlacementRefused, WorkerState, apply_placement, node_view, placement_problems, read_worker
from .lab_pool import FALLBACKS, POOL, pool_env, pool_for
from .lab_qemu import arch_image, emulation_note, lab_image, other_arch
from .lab_vcluster import VCLUSTER_LABEL, LabCluster, VClusterNotStarted, VClusterTemplate, parse_namespaces, run_cluster, slot_in_use
from .lab_vcluster import delete as delete_vcluster
from .lab_vcluster import load_template as load_vcluster_template
from .lab_vcluster import start as start_vcluster

if TYPE_CHECKING:
    from .kube import Kube
    from .lab_targets import TargetDispatch

MANAGED_BY = "app.kubernetes.io/managed-by"
MANAGER = "seo-agent-manager"

log = logging.getLogger("seo_agent.lab")

LabMode = Literal["sandbox", "k3s-ro"]
# A Job's mode: the two command modes, and `research` (D-232: the Claude Code CLI researches one question; never a
# command from a draft, so it is not a LabMode and /internal/lab/run cannot ask for it).
LabJobMode = Literal["sandbox", "k3s-ro", "research"]
CaptureMode = Literal["none", "png", "gif"]
# D-288 (KAN-130): a sandbox run's size. `default` keeps the template's resources (1 CPU / 512Mi, request 100m);
# `large` replaces the lab container's limits with SEO_LAB_LARGE_CPU / SEO_LAB_LARGE_MEMORY (owner 2026-12-14: 2 / 2Gi)
# and takes one of the run slots (SEO_LAB_EMULATOR_MAX_RUNS) like a run with emulators.
LabSize = Literal["default", "large"]
LARGE_CPU = "2"
LARGE_MEMORY = "2Gi"
_SIZE_TAG_RE = re.compile(r"lab:size=(default|large)\b")


def run_size(command: str, asked: str = "") -> LabSize:
    """The size a run gets: `large` when asked (the fence attribute `size="large"`, the API's `size`) or tagged with
    `lab:size=large` in the command (a shell comment is fine); else `default`."""
    if asked == "large" or any(m.group(1) == "large" for m in _SIZE_TAG_RE.finditer(command or "")):
        return "large"
    return "default"


LAB_CONTAINER = "lab"
LAB_ROLE_LABEL = "seo-agent/lab-mode"
LAB_JOB_LABEL = "seo-agent/lab-job"
# The seo-agent pod that created a lab Job (D-250): during a rolling update the old pod still waits on its runs, so the
# new pod deletes only Jobs whose starter pod is gone.
LAB_STARTER_LABEL = "seo-agent/lab-starter"
_LABEL_VALUE = re.compile(r"^[A-Za-z0-9]([A-Za-z0-9._-]{0,61}[A-Za-z0-9])?$")

_LAB_RUN_TOKEN_CONTEXT = b"seo-agent/internal/lab/run v1"

# D-274: the lab run being handled in this task (run id, purpose, what it was given, where it ran), so every log line
# about it carries the same lab_run_id as the pod's own lines, and its spans can be annotated.
_RUN: ContextVar[dict[str, Any] | None] = ContextVar("lab_run", default=None)
_STEP_NAME = re.compile(r"^lab\.[a-z_]{1,30}$")
_ATTR_KEY = re.compile(r"^lab\.[a-z_.]{1,60}$")


# KAN-136 (owner 2026-12-15): a lab log line's free-text msg and purpose stay free text in Loki, at most this many
# characters each; longer ones end in LOG_TEXT_MARK so a reader sees they were cut.
LOG_TEXT_MAX = 500
LOG_TEXT_MARK = "…"


def cap_log_text(text: Any) -> Any:
    """`text` cut to LOG_TEXT_MAX characters (the last one LOG_TEXT_MARK); anything not a string as given."""
    if not isinstance(text, str) or len(text) <= LOG_TEXT_MAX:
        return text
    return text[: LOG_TEXT_MAX - len(LOG_TEXT_MARK)] + LOG_TEXT_MARK


def _ev(level: int, event: str, msg: str, **fields: Any) -> None:
    """One lab log line: a plain-English msg, an event name, this run's lab_run_id, and fields that are set. msg and
    purpose are capped at LOG_TEXT_MAX characters (KAN-136)."""
    msg = cap_log_text(msg)
    if "purpose" in fields:
        fields["purpose"] = cap_log_text(fields["purpose"])
    run = _RUN.get()
    extra: dict[str, Any] = {"event": event}
    if run:
        extra["lab_run_id"] = run["run_id"]
        if run.get("job") and "job" not in fields:
            extra["job"] = run["job"]
    extra.update({k: v for k, v in fields.items() if v is not None and v != "" and v != [] and v != {}})
    log.log(level, msg, extra=extra)


def record_steps(steps: Any, floor_ns: int, *, now_ns: int | None = None) -> int:
    """The lab pod's steps (installs, command runs, capture, emulators: lab_runner.RunLog) as child spans of the current
    span (the run's lab.attempt). The pod is untrusted: only lab.* names and lab.* scalar attributes, at most 60 steps,
    times kept inside the attempt. Returns how many spans were recorded."""
    if not isinstance(steps, list):
        return 0
    from opentelemetry import trace

    tracer = trace.get_tracer("seo-agent")
    end_cap = now_ns or time.time_ns()
    n = 0
    for st in steps[:60]:
        if not isinstance(st, dict) or not _STEP_NAME.match(str(st.get("name") or "")):
            continue
        try:
            start = min(max(int(st.get("start_ns") or 0), floor_ns), end_cap)
            end = min(max(int(st.get("end_ns") or 0), start), end_cap)
        except (TypeError, ValueError):
            continue
        raw: dict[str, Any] = st["attrs"] if isinstance(st.get("attrs"), dict) else {}
        attrs = {
            k: (v if isinstance(v, (bool, int, float)) else str(v)[:300])
            for k, v in list(raw.items())[:12]
            if isinstance(k, str) and _ATTR_KEY.match(k) and isinstance(v, (bool, int, float, str))
        }
        sp = tracer.start_span(str(st["name"]), start_time=start, attributes=attrs)
        if st.get("error"):
            sp.set_status(trace.Status(trace.StatusCode.ERROR, str(st["error"])[:200]))
        sp.end(end_time=end)
        n += 1
    return n


def _parent(traceparent: str | None) -> str | None:
    """The caller's traceparent, only when no span is current: the HTTP server's own span (FastAPI instrumentation)
    already continues it, and lab.run belongs under that span, not beside it."""
    from opentelemetry import trace

    return None if trace.get_current_span().get_span_context().is_valid else traceparent


def _verdict(res: dict[str, Any]) -> str:
    if res.get("not_started"):
        return "did not start"
    if res.get("timed_out"):
        return "no answer from the lab pod"
    code = res.get("exit_code")
    return "passed" if code == 0 else "timed out" if code == 124 else "failed"


def starter_callback_base(service_base_url: str, pod_ip: str) -> str:
    """The base URL a lab Job calls back to (D-252): this pod's own IP when POD_IP is set, else the Service URL.

    During a rolling update both seo-agent pods are Ready, so a callback through the Service may reach the pod that
    did not start the run; that pod does not know the run's token and answers 401. The port is the Service URL's
    (8080 when it names none). An IPv6 address is bracketed. A POD_IP that is not an IP address is ignored."""
    service_base_url = service_base_url.rstrip("/")
    try:
        ip = ipaddress.ip_address(pod_ip.strip())
    except ValueError:
        return service_base_url
    try:
        port = urlsplit(service_base_url).port or 8080
    except ValueError:
        port = 8080
    host = f"[{ip}]" if ip.version == 6 else str(ip)
    return f"http://{host}:{port}"


class LabUnavailable(Exception):
    """The lab ran nothing: it refused the token, is not configured, is down or did not answer. Not about a command."""


class LabRestarting(LabUnavailable):
    """KAN-188 (review finding 7): the seo-agent went away under the request (connection refused, dropped or reset, or a
    502/503/504 from the mesh), as during a rollout. Its Job is deleted by the new seo-agent (delete_leftovers), so the
    caller may ask once more after the new pod is up."""


class LabQueued(Exception):
    """D-406: the run waited its whole queue time for the dedicated worker and did not start. `reason` is one of
    metrics.LAB_QUEUE_REASONS; the message says why in words."""

    def __init__(self, reason: str, words: str):
        super().__init__(words)
        self.reason = reason


def queued_result(reason: str, words: str) -> dict[str, Any]:
    """The result of a run that never started because the dedicated worker could not take it (D-406). It is a
    not_started result, so flows treat it like any lab that did not start; `queued` says why for the logs and the CMS."""
    return {"exit_code": 124, "stdout": "", "stderr": words, "media_mime": None, "media_b64": None, "timed_out": True, "not_started": True, "queued": reason}


class LabCommandRefused(Exception):
    """The lab will not run this one command (HTTP 422: it fails the mode's safety rules)."""


def pool_wait_s(pool: list[str] | tuple[str, ...], wake_s: int) -> int:
    """The longest a run waits for the shared pool before its Job is made (D-260, KAN-98): the wake time for the
    primaries, and the same again when one of them has a fallback (D-251), which is woken only after it. No pool, 0."""
    if not pool or wake_s <= 0:
        return 0
    return wake_s * (2 if any(n in FALLBACKS for n in pool) else 1)


def lab_run_token(callback_token: str) -> str:
    """The bearer token a flow asks for a lab run with (POST /internal/lab/run); "" without a callback token.

    A flow-run pod has no SEO_AGENT_TOKEN: it serves nothing, and that token opens every agent endpoint. It does have
    the callback token, which the seo-agent has too, so this token is derived from it (HMAC-SHA256 with a fixed
    context). Only the lab endpoint accepts it, and it changes whenever the callback token is rotated."""
    if not callback_token:
        return ""
    return hmac.new(callback_token.encode(), _LAB_RUN_TOKEN_CONTEXT, hashlib.sha256).hexdigest()


K3S_RO_VERBS = frozenset({"get", "describe", "explain", "api-resources", "api-versions", "version"})
K3S_FORBIDDEN_RESOURCES = frozenset(
    {
        "secret",
        "secrets",
        "configmap",
        "configmaps",
        "cm",
        "serviceaccount",
        "serviceaccounts",
        "sa",
        "token",
        "tokens",
        "all",
    }
)
K3S_FORBIDDEN_FLAGS = frozenset(
    {
        "--kubeconfig",
        "--token",
        "--username",
        "--password",
        "--client-certificate",
        "--client-key",
        "--as",
        "--as-group",
        "--raw",
        "--proxy",
    }
)
SHELL_META_RE = re.compile(r"[|;&`$<>\n\r]")
# Flags that may come before the verb: the namespace only (`-n x`, `--namespace x`, `-A`).
_NS_FLAGS_BEFORE_VERB = frozenset({"-n", "--namespace", "-a", "--all-namespaces"})

# Redact private RFC1918/link-local IPs and bearer/JWT tokens in terminal outputs before storing or rendering images.
_PRIVATE_IP_RE = re.compile(
    r"\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|169\.254\.\d{1,3}\.\d{1,3})\b"
)
_BEARER_RE = re.compile(r"(?i)\b(bearer\s+)[A-Za-z0-9._~+/=-]{12,}")
_JWT_RE = re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b")

# Match fenced code blocks with verify="sandbox"|"k3s-ro" and optional capture="png"|"gif"
_VERIFY_FENCE_RE = re.compile(
    r"^(?P<indent>[ \t]*)(?P<fence>`{3,})(?P<lang>[A-Za-z0-9_+-]*)(?P<attrs>[^\n]*)\n(?P<code>[\s\S]*?)^(?P=indent)(?P=fence)[ \t]*$",
    re.M,
)
_ATTR_VERIFY_RE = re.compile(r'\bverify\s*=\s*"(?P<val>sandbox|k3s-ro)"')
_ATTR_CAPTURE_RE = re.compile(r'\bcapture\s*=\s*"(?P<val>png|gif|none)"')
_ATTR_EMULATORS_RE = re.compile(r'\bemulators\s*=\s*"(?P<val>[a-z0-9, -]*)"')  # D-231: emulators="moto,postgres"
_ATTR_SIZE_RE = re.compile(r'\bsize\s*=\s*"(?P<val>default|large)"')  # D-288: size="large"
_ATTR_CLUSTER_RE = re.compile(r'\bcluster\s*=\s*"(?P<val>vcluster)"')  # D-302: cluster="vcluster"


class LabValidationError(ValueError):
    pass


# bash's own words when a command does not exist: "/bin/bash: line 1: terraform: command not found".
_NOT_FOUND_RE = re.compile(r"^(?:\S*bash: )?(?:line \d+: )?(?P<cmd>[^\s:]+): command not found$", re.M)


def missing_commands(exit_code: int, stderr: str) -> list[str]:
    """The commands bash could not find, when that is why a lab run failed (exit 127). Not a fact about the article:
    the lab image lacks the tool (D-158; add it to app/data/lab_tools.toml)."""
    if exit_code != 127:
        return []
    return list(dict.fromkeys(m.group("cmd") for m in _NOT_FOUND_RE.finditer(stderr or "")))


# The kernel's words (EROFS) when a command writes where the lab pod cannot: its root filesystem is read-only.
_READ_ONLY_RE = re.compile(r"read-only file system", re.I)


def read_only_failure(exit_code: int, stderr: str) -> bool:
    """A failed run that tried to write outside the lab's writable folders (D-195). Not a fact about the article: the
    command may be right on a reader's machine (`/etc/...`, `/usr/local/...`); the lab only cannot check it."""
    return exit_code != 0 and bool(_READ_ONLY_RE.search(stderr or ""))


def redact_terminal_output(text: str) -> str:
    """Redact emails, secrets, JWTs, bearer tokens and private IPs before persisting text or rendering PNG/GIF."""
    s = redact(text or "")
    s = _JWT_RE.sub("[jwt-redacted]", s)
    s = _BEARER_RE.sub(r"\1[redacted]", s)
    s = _PRIVATE_IP_RE.sub("<private-ip>", s)
    return s


def validate_k3s_ro_command(command: str) -> list[str]:
    """Validate and tokenize a read-only `kubectl` command. Raises LabValidationError if unsafe."""
    raw = (command or "").strip()
    if not raw or len(raw) > 1000:
        raise LabValidationError("k3s-ro command must be 1–1000 characters")
    if SHELL_META_RE.search(raw):
        raise LabValidationError("shell metacharacters and multi-line commands are not allowed in k3s-ro mode")
    try:
        argv = shlex.split(raw)
    except ValueError as e:
        raise LabValidationError(f"invalid command quoting: {e}") from e
    if len(argv) < 2 or argv[0] != "kubectl":
        raise LabValidationError("k3s-ro mode only permits `kubectl <verb> ...` commands")
    # The namespace may come before the verb, as articles write it (`kubectl -n runners get ...`, D-202); every token
    # is still checked below.
    i = 1
    while i < len(argv) and argv[i].lower() in _NS_FLAGS_BEFORE_VERB:
        i += 1 if argv[i].lower() in ("-a", "--all-namespaces") else 2
    while i < len(argv) and re.fullmatch(r"(?:-n|--namespace)=[a-z0-9-]+", argv[i].lower()):
        i += 1
    if i >= len(argv):
        raise LabValidationError("k3s-ro mode only permits `kubectl <verb> ...` commands")
    verb = argv[i].lower()
    if verb not in K3S_RO_VERBS:
        raise LabValidationError(f"kubectl verb {verb!r} is not allowed in k3s-ro mode (allowed: {', '.join(sorted(K3S_RO_VERBS))})")
    for tok in argv[1:]:
        low = tok.lower()
        flag_name = low.split("=", 1)[0]
        if flag_name in K3S_FORBIDDEN_FLAGS:
            raise LabValidationError(f"flag {flag_name!r} is not allowed in k3s-ro mode")
        if not low.startswith("-"):
            # Reject comma-separated resource lists containing secrets/configmaps (e.g. `pods,secrets`)
            for part in low.split(","):
                res = part.split("/", 1)[0].split(".", 1)[0]
                if res in K3S_FORBIDDEN_RESOURCES:
                    raise LabValidationError(f"resource {res!r} is forbidden in k3s-ro mode")
    return argv


@dataclass(frozen=True)
class VerifiableBlock:
    index: int
    lang: str
    mode: LabMode
    capture: CaptureMode
    command: str
    full_match: str
    emulators: tuple[str, ...] = ()
    size: LabSize = "default"
    cluster: LabCluster = ""  # D-302 (KAN-130): cluster="vcluster", a throwaway cluster of its own (sandbox only)
    markers: Markers = field(default_factory=Markers)  # KAN-125: lab="…", exit, env, cwd, timeout and the expected output after it


def extract_verifiable_blocks(body_mdx: str, *, max_commands: int = 5, max_gifs: int = 2) -> list[VerifiableBlock]:
    """Find fenced code blocks tagged with `verify="sandbox"|"k3s-ro"` (capped by max_commands and max_gifs). KAN-125:
    hidden blocks (lab="setup|teardown|check") are not steps; a skipped block does not count toward the cap."""
    out: list[VerifiableBlock] = []
    gifs = 0
    run = 0
    for m in _VERIFY_FENCE_RE.finditer(body_mdx or ""):
        attrs = m.group("attrs") or ""
        vm = _ATTR_VERIFY_RE.search(attrs)
        if not vm or hidden_role(attrs):
            continue
        expect, problem = expectation_after(body_mdx, m.end())
        markers = parse_markers(attrs, expect)
        if problem:
            markers = replace(markers, problems=(*markers.problems, problem))
        if not markers.skip:
            if run >= max_commands:
                break
            run += 1
        mode: LabMode = vm.group("val")  # type: ignore[assignment]
        cm = _ATTR_CAPTURE_RE.search(attrs)
        capture: CaptureMode = cm.group("val") if cm else "none"  # type: ignore[assignment]
        if capture == "gif":
            if gifs >= max_gifs:
                capture = "png"
            else:
                gifs += 1
        cmd = m.group("code").strip()
        if not cmd:
            continue
        em = _ATTR_EMULATORS_RE.search(attrs)
        emus = tuple(dict.fromkeys(n.strip() for n in em.group("val").split(",") if n.strip())) if em else ()
        sm = _ATTR_SIZE_RE.search(attrs)
        km = _ATTR_CLUSTER_RE.search(attrs)
        cluster = run_cluster(cmd, km.group("val") if km else "") if mode == "sandbox" else ""
        # D-302: a run with its own cluster always gets the large size.
        size = "large" if cluster else run_size(cmd, sm.group("val") if sm else "") if mode == "sandbox" else "default"
        out.append(VerifiableBlock(index=len(out) + 1, lang=m.group("lang") or "bash", mode=mode, capture=capture, command=cmd, full_match=m.group(0), emulators=emus, size=size, cluster=cluster, markers=markers))
    return out


def strip_verify_fence_attrs(body_mdx: str) -> str:
    """Remove the lab's fence attributes (verify, capture, emulators and KAN-125's lab, exit, env, cwd, timeout, expect)
    so rendered MDX stays clean, and the blocks readers never see: hidden setup/teardown/check blocks and regex
    expectations (KAN-125)."""
    return strip_for_readers(body_mdx)


def build_lab_job(
    template: dict[str, Any],
    *,
    job_name: str,
    namespace: str,
    mode: LabJobMode,
    command: str,
    capture: CaptureMode,
    callback_url: str,
    callback_token: str,
    deadline_s: int,
    ttl_s: int,
    build: str = "latest",
    tool_cache_url: str = "",
    install_attempts: int = 1,
    install_wait_s: float = 0.0,
    install_timeout_s: int = 0,
    runner_timeout_s: int | None = None,
    avoid_nodes: tuple[str, ...] = (),
    avoid_arch: str = "",
    image: str = "",
    build_sidecar: BuildSidecar | None = None,
    extra_env: dict[str, str] | None = None,
    emulators: list[Emulator] | None = None,
    emulator_cpu: str = "",
    emulator_memory: str = "",
    emulator_wait_s: int = 0,
    starter: str = "",
    run_env: dict[str, str] | None = None,
    limits: dict[str, str] | None = None,
    kubeconfig: str = "",
) -> dict[str, Any]:
    """Build a single-shot ephemeral Kubernetes Job in `namespace` (`jithendar`) for one lab verification.

    Failover (D-233): `avoid_nodes` keeps the pod off nodes where a run did not start, `avoid_arch` off nodes of that
    CPU type, and `image` replaces the lab image (the previous good digest). Sandbox runs get the `emulators` chosen
    for their command as native sidecars in the same pod (D-231)."""
    emulators = list(emulators or []) if mode == "sandbox" else []
    job = copy.deepcopy(template)
    labels = {MANAGED_BY: MANAGER, LAB_ROLE_LABEL: mode, LAB_JOB_LABEL: job_name}
    if starter:
        labels[LAB_STARTER_LABEL] = starter
    job["apiVersion"], job["kind"] = "batch/v1", "Job"
    meta = job.setdefault("metadata", {})
    meta.pop("generateName", None)
    meta.update({"name": job_name[:63].rstrip("-"), "namespace": namespace, "labels": {**(meta.get("labels") or {}), **labels}})
    spec = job["spec"]
    spec.update({"parallelism": 1, "completions": 1, "backoffLimit": 0, "activeDeadlineSeconds": deadline_s, "ttlSecondsAfterFinished": ttl_s})
    pod = spec["template"]
    pod_meta = pod.setdefault("metadata", {})
    pod_meta["labels"] = {**(pod_meta.get("labels") or {}), **labels}
    pod_spec = pod["spec"]
    pod_spec["restartPolicy"] = "Never"
    # D-440 (KAN-193): every Lab pod runs on worker-4, whatever the template says. Constants, not inputs: the node's
    # hostname and GUI capability labels as nodeSelector, no Lab toleration. LabManager checks it again
    # right before it creates the Job (placement_problems).
    apply_placement(pod_spec)
    terms = []
    if avoid_nodes:
        terms.append({"key": "kubernetes.io/hostname", "operator": "NotIn", "values": sorted(set(avoid_nodes))})
    if avoid_arch:
        terms.append({"key": "kubernetes.io/arch", "operator": "NotIn", "values": [avoid_arch]})
    if terms:
        required = pod_spec.setdefault("affinity", {}).setdefault("nodeAffinity", {}).setdefault("requiredDuringSchedulingIgnoredDuringExecution", {})
        selectors = required.setdefault("nodeSelectorTerms", []) or [{}]
        for term in selectors:  # ANDed into every existing term
            term.setdefault("matchExpressions", []).extend(copy.deepcopy(terms))
        required["nodeSelectorTerms"] = selectors
    # Sandbox and research pods NEVER get a Kubernetes API token. k3s-ro pods mount the read-only SA token from the template.
    if mode in ("sandbox", "research"):
        pod_spec["automountServiceAccountToken"] = False
    for c in pod_spec.get("containers") or []:
        if c.get("name") != LAB_CONTAINER:
            continue
        if limits and mode == "sandbox":  # D-288: the large size replaces the lab container's limits; requests stay
            res = c.setdefault("resources", {})
            res["limits"] = {**(res.get("limits") or {}), **limits}
        if image:
            c["image"] = image
        elif "image" in c:
            c["image"] = str(c["image"]).replace("{build}", build)
        env_map = {e["name"]: e for e in (c.get("env") or []) if isinstance(e, dict) and "name" in e}
        env_map.update(
            {
                "LAB_MODE": {"name": "LAB_MODE", "value": mode},
                "LAB_COMMAND": {"name": "LAB_COMMAND", "value": command},
                "LAB_CAPTURE": {"name": "LAB_CAPTURE", "value": capture},
                "LAB_CALLBACK_URL": {"name": "LAB_CALLBACK_URL", "value": callback_url},
                "LAB_CALLBACK_TOKEN": {"name": "LAB_CALLBACK_TOKEN", "value": callback_token},
                "LAB_TIMEOUT_SECONDS": {"name": "LAB_TIMEOUT_SECONDS", "value": str(max(5, runner_timeout_s if runner_timeout_s is not None else deadline_s - 10))},
            }
        )
        if mode == "sandbox" and tool_cache_url:  # D-225: only sandbox runs install tools
            env_map.update(
                {
                    "LAB_TOOL_CACHE_URL": {"name": "LAB_TOOL_CACHE_URL", "value": tool_cache_url},
                    "LAB_INSTALL_ATTEMPTS": {"name": "LAB_INSTALL_ATTEMPTS", "value": str(install_attempts)},
                    "LAB_INSTALL_WAIT_SECONDS": {"name": "LAB_INSTALL_WAIT_SECONDS", "value": str(install_wait_s)},
                }
            )
            if install_timeout_s > 0:  # D-254: the installs' own time, apart from the command's
                env_map["LAB_INSTALL_TIMEOUT_SECONDS"] = {"name": "LAB_INSTALL_TIMEOUT_SECONDS", "value": str(install_timeout_s)}
        # The runner reports its node and CPU type, so the manager learns which node has which (D-233).
        env_map["LAB_NODE_NAME"] = {"name": "LAB_NODE_NAME", "valueFrom": {"fieldRef": {"fieldPath": "spec.nodeName"}}}
        env_map.update({k: {"name": k, "value": v} for k, v in emulator_lab_env(emulators).items()})
        if emulators:
            env_map["LAB_EMULATOR_WAIT_SECONDS"] = {"name": "LAB_EMULATOR_WAIT_SECONDS", "value": str(max(5, emulator_wait_s or 60))}
        for k, v in (extra_env or {}).items():  # D-238 pool emulators: never replaces what is already set
            env_map.setdefault(k, {"name": k, "value": v})
        # D-251: the pool values a sidecar's env hid, per sidecar. If that sidecar does not start, the runner puts them
        # back, so the pool emulator for the same service (woken by the agent, since the command needs it) takes over.
        pool_vals = extra_env or {}
        shadow = {
            e.name: taken
            for e in emulators
            if (taken := {k: pool_vals[k] for k, v in e.lab_env.items() if k in pool_vals and env_map[k].get("value") == v and v != pool_vals[k]})
        }
        if shadow:
            env_map["LAB_POOL_FALLBACK"] = {"name": "LAB_POOL_FALLBACK", "value": json.dumps(shadow, sort_keys=True)}
        # D-274: what the run is for and its trace (LAB_RUN_ID, LAB_PURPOSE, LAB_RUN_HINT, LAB_WHY, TRACEPARENT), for the
        # runner's log lines. Set ones only.
        env_map.update({k: {"name": k, "value": v} for k, v in (run_env or {}).items() if v})
        if kubeconfig and mode == "sandbox":  # D-302: the run's own cluster; the runner writes it to a file (KUBECONFIG)
            env_map["LAB_KUBECONFIG"] = {"name": "LAB_KUBECONFIG", "value": kubeconfig}
        c["env"] = list(env_map.values())
    if mode == "sandbox":
        add_linuxbrew_volume(pod_spec)
    # D-239: rootless BuildKit only for a sandbox run that builds an image, and only once the owner set it up.
    if mode == "sandbox" and build_sidecar and build_sidecar.enabled and needs_build(command):
        add_build_sidecar(pod_spec, build_sidecar, tool_cache_url)
    if emulators:
        inits, vols = list(pod_spec.get("initContainers") or []), list(pod_spec.get("volumes") or [])
        for e in emulators:
            side, side_vols = emulator_sidecar(e, emulator_cpu, emulator_memory)
            inits.append(side)
            vols.extend(side_vols)
        pod_spec["initContainers"], pod_spec["volumes"] = inits, vols
    return job


LINUXBREW_HOME = "/home/linuxbrew"


def add_linuxbrew_volume(pod_spec: dict[str, Any]) -> None:
    """D-263: Homebrew pours bottles only into /home/linuxbrew/.linuxbrew, and the root filesystem is read-only, so a
    sandbox pod gets an emptyDir there, as large as its scratch folder's (the template's `tmp` volume)."""
    vols = pod_spec.setdefault("volumes", [])
    if any(v.get("name") == "linuxbrew" for v in vols):
        return
    tmp: dict[str, Any] = next((v for v in vols if v.get("name") == "tmp"), {})
    size = (tmp.get("emptyDir") or {}).get("sizeLimit")
    vols.append({"name": "linuxbrew", "emptyDir": {"sizeLimit": size} if size else {}})
    for c in pod_spec.get("containers") or []:
        if c.get("name") == LAB_CONTAINER:
            c.setdefault("volumeMounts", []).append({"name": "linuxbrew", "mountPath": LINUXBREW_HOME})


@dataclass
class _PendingLab:
    token: str
    future: asyncio.Future[dict[str, Any]]


class LabManager:
    """Spawns ephemeral lab Jobs in `namespace` (`jithendar`), waits for one-time-token callbacks, and deletes Jobs."""

    def __init__(
        self,
        kube: Kube,
        *,
        namespace: str,
        sandbox_template_path: str,
        k3s_ro_template_path: str,
        callback_base_url: str,
        timeout_s: int = 45,
        ttl_s: int = 60,
        build: str = "latest",
        tool_cache_url: str = "",
        install_attempts: int = 1,
        install_wait_s: float = 0.0,
        start_timeout_s: int = 0,
        install_timeout_s: int = 0,
        failover: tuple[str, ...] = (),
        tool_cache_wake_s: int = 0,
        http_get: Any = None,
        wake_poll_s: float = 1.0,
        build_sidecar: BuildSidecar | None = None,
        pool_emulators: tuple[str, ...] = (),
        pool_wake_s: int = 0,
        browser_max_parallel: int = 0,
        emulators_enabled: list[str] | tuple[str, ...] = (),
        emulator_cpu: str = "",
        emulator_memory: str = "",
        emulator_max_runs: int = 0,
        large_cpu: str = LARGE_CPU,
        large_memory: str = LARGE_MEMORY,
        research_template_path: str = "",
        research_tools: Callable[[str, Callable[[str, str], None]], Any] | None = None,
        rag: Any = None,
        research_llm_base_url: str = "",
        research_model: str = "",
        research_max_turns: int = 0,
        research_timeout_s: int = 0,
        starter: str | None = None,
        pod_ip: str | None = None,
        arch_image: Callable[[str, str], Any] | None = None,
        vcluster_template_path: str = "",
        vcluster_namespaces: str | Sequence[str] = "",
        queue_wait_s: int = 0,
        queue_poll_s: float = 5.0,
        dispatch_paused: bool = False,
        target_dispatch: Callable[[], Awaitable[TargetDispatch]] | None = None,
        watch_poll_s: float = 5.0,
        lost_grace_s: float = 15.0,
    ):
        self.kube = kube
        self.namespace = namespace
        # Whole seconds, like a Job's creationTimestamp: a Job this process makes is never older than this (D-247).
        self.started_at = datetime.now(UTC).replace(microsecond=0)
        # This pod's name (D-250): HOSTNAME is the pod name in Kubernetes. Not a valid label value = no starter label.
        pod = os.environ.get("HOSTNAME", "") if starter is None else starter
        self.starter = pod if _LABEL_VALUE.match(pod) else ""
        self.sandbox_template = load_template_lab(sandbox_template_path) if sandbox_template_path else None
        self.k3s_ro_template = load_template_lab(k3s_ro_template_path) if k3s_ro_template_path else None
        # D-252: callbacks and the research MCP go to this pod (POD_IP, downward API), not the Service, so a run
        # started by the old pod in a rolling update never reaches the new pod. No POD_IP = the Service URL.
        self.service_base_url = callback_base_url.rstrip("/")
        ip = os.environ.get("POD_IP", "") if pod_ip is None else pod_ip
        self.callback_base_url = starter_callback_base(self.service_base_url, ip) if self.service_base_url else ""
        self.timeout_s = timeout_s
        self.ttl_s = ttl_s
        self.build = build
        self.start_timeout_s = start_timeout_s or timeout_s  # 0 = the same as the command's time
        self._install_timeout_s = install_timeout_s  # D-273: 0 = the start time
        self.tool_cache_url = tool_cache_url
        self.install_attempts = install_attempts
        self.install_wait_s = install_wait_s
        self.failover = tuple(f for f in failover if f in FAILOVER_LAYERS)
        self.build_sidecar = build_sidecar
        self.pool_emulators = pool_emulators  # D-238: empty = the shared emulator pool is off
        # D-245: > 0 = pool Deployments scale to zero (KEDA reads demand()[<service>]); wait up to this long for a run's
        # pool pods to be Ready before its Job. 0 = the pool is always up: no wait.
        self.pool_wake_s = pool_wake_s
        # D-268 (KAN-111): how many runs may use the pool's browser at once (SEO_LAB_BROWSER_MAX_PARALLEL; 0 = no cap).
        # Every connection is a Chromium process in the one lab-pool-browser pod, so this keeps that pod in its memory.
        self._browser_slots = asyncio.Semaphore(browser_max_parallel) if browser_max_parallel > 0 else None
        # D-231: emulators the owner switched on (SEO_LAB_EMULATORS; empty = none), their sizing, and how many runs may
        # have emulators at once (0 = no limit of its own).
        self.emulators_enabled = enabled_emulator_names(list(emulators_enabled))
        self.emulator_cpu, self.emulator_memory = emulator_cpu, emulator_memory
        self._emulator_slots = asyncio.Semaphore(emulator_max_runs) if emulator_max_runs > 0 else None
        # D-288 (KAN-130): the large size's lab container limits; a large run takes one of the run slots above.
        self.large_limits = {k: v for k, v in (("cpu", large_cpu.strip()), ("memory", large_memory.strip())) if v}
        self._pending: dict[str, _PendingLab] = {}
        self._node_arch: dict[str, str] = {}  # node → CPU type, from runs that started (D-233)
        self._good_image = ""  # the image digest of the last run that started
        self._arch_image = arch_image  # KAN-110 tests: (image, arch) → that CPU type's build; None = the registry
        # Scale to zero (D-237, KAN-105): KEDA reads demand() through GET /internal/lab/demand and keeps a service at
        # one replica while a run needs it. tool_cache_wake_s > 0 = the cache may be at zero: wait (at most that long)
        # for its /healthz before the Job is created. 0 = the cache is always on: no wait.
        self.tool_cache_wake_s = tool_cache_wake_s
        self._http_get = http_get or _http_get
        self._wake_poll_s = wake_poll_s
        # One key per pool Deployment too (lab-pool-opensearch…), so KEDA wakes only the ones a run needs (D-245).
        self._demand: dict[str, int] = {"tool_cache": 0, "emulator_pool": 0, **{e.service: 0 for e in (*POOL.values(), *FALLBACKS.values())}}
        # D-232: the research mode. research_tools(run_id, on_source) builds the run's ToolContext (app/tools).
        self.research_template = load_template_lab(research_template_path) if research_template_path else None
        self.research_tools = research_tools
        self.rag = rag
        self.research_llm_base_url = research_llm_base_url.rstrip("/")
        self.research_model = research_model
        self.research_max_turns = research_max_turns
        self.research_timeout_s = research_timeout_s
        self._research: dict[str, Any] = {}  # job_id → app.lab_research.ResearchJob while the run is open
        # D-302 (KAN-130): a throwaway vCluster per run that asks for one, each in a slot namespace of its own
        # (moks-lab-1..4, D-325: vCluster refuses two clusters in one namespace). Both set = on; either empty = a run
        # that asks does not start ("the lab has no vCluster set up").
        self.vcluster_namespaces = (
            parse_namespaces(vcluster_namespaces) if isinstance(vcluster_namespaces, str) else tuple(dict.fromkeys(n.strip() for n in vcluster_namespaces if n.strip()))
        )
        self.vcluster_template: VClusterTemplate | None = (
            load_vcluster_template(vcluster_template_path) if vcluster_template_path and self.vcluster_namespaces else None
        )
        # Slots this process holds; the lock makes taking one (check the namespace, mark it held) one step, so two runs
        # of this pod never pick the same slot. Other pods' clusters are seen in the namespace itself.
        self._vcluster_held: set[str] = set()
        self._vcluster_lock = asyncio.Lock()
        # D-406 (KAN-193): one execution worker, no fallback. A run waits (queues) up to queue_wait_s (SEO_LAB_QUEUE_
        # WAIT_SECONDS, unset = the start time) while dispatch is paused (SEO_LAB_DISPATCH_PAUSED, the rollback switch),
        # the CMS has linux-lab disabled or in maintenance, the worker is absent, NotReady or cordoned, or the target's
        # concurrency is used up; then it does not start and says why. The durable flow record keeps the block as not
        # verified; nothing runs anywhere else.
        self.queue_wait_s = max(0, queue_wait_s) or self.start_timeout_s
        self.queue_poll_s = max(0.01, queue_poll_s)
        self.dispatch_paused = dispatch_paused
        self._target_dispatch = target_dispatch
        self.watch_poll_s = max(0.01, watch_poll_s)
        self.lost_grace_s = max(0.0, lost_grace_s)
        self._active = 0  # Lab Jobs of this process admitted and not finished
        self._waiting = 0  # runs of this process waiting in the queue
        self.last_worker: WorkerState | None = None

    @property
    def longest_run_s(self) -> int:
        """The longest a lab run may take: a command run with emulators, after the worst pool wait (D-260), or a
        research run."""
        command = pool_wait_s(self.pool_emulators, self.pool_wake_s) + self.start_timeout_s * 2 + self.install_timeout_s + self.timeout_s + 15
        if self.vcluster_template is not None:  # D-302: the run's cluster starts first, within one start time
            command += self.start_timeout_s
        research = self.start_timeout_s + self.research_timeout_s + 30 if self.research_timeout_s else 0
        return max(command, research)

    @property
    def install_timeout_s(self) -> int:
        """D-254 (KAN-94): installs from the tool cache (cache tools, Python sets, npm tools, providers, both passes)
        get their own time, so they never eat the command's: SEO_LAB_INSTALL_TIMEOUT_SECONDS (D-273), else the pod start
        time. No tool cache = no installs."""
        return (self._install_timeout_s or self.start_timeout_s) if self.tool_cache_url else 0

    async def send_media(
        self, sink: Any, *, experiment_id: str, run_id: str, evidence: dict[str, Any], out_dir: Any, captured_at: str,
        renders: Sequence[str] = ("clip", "gif"), work_dir: Any = None,
    ) -> dict[str, Any]:
        """KAN-215 (D-420): send a finished recipe run's captures to the CMS, then the optional clip and GIF of each kept
        recording. ``sink`` is the CMS client (app.webapp.WebApp.lab_media). Only captures from the isolated automation
        display are listed (lab_media.capture_manifest); the CMS checks every one again and nothing is approved here."""
        from pathlib import Path

        from . import lab_media

        manifest = lab_media.capture_manifest(evidence, Path(out_dir), run_id=run_id, captured_at=captured_at)
        out = await lab_media.send_captures(sink, experiment_id, manifest, renders=renders, work_dir=Path(work_dir) if work_dir else None)
        log.info(
            "lab media sent",
            extra={"event": "lab_media_sent", "run_id": run_id, "sent": len(out["sent"]), "rendered": len(out["rendered"]), "refused": len(out["refused"]), "errors": len(out["errors"])},
        )
        return out

    async def delete_leftovers(self) -> list[str]:
        """Delete lab Jobs nobody waits for any more (D-247, D-250): their callback tokens died with the process that
        made them, so their results can never be delivered.

        - Jobs this pod made before this process started (the container restarted in the same pod).
        - Jobs of another seo-agent pod that no longer exists or has stopped. During a rolling update the old pod is
          still alive and waits on its runs: its Jobs are kept, and a later pass deletes them once it is gone.
        - Jobs with no starter label (made before D-250) older than this process's start minus the longest run.

        Flow-run Jobs share the managed-by label but have no lab-job label, so they are never listed. Emulators are
        sidecars in the Job's pod and go with it. Never raises: an API error keeps the Job for the next pass."""
        try:
            jobs = await self.kube.list_jobs(self.namespace, f"{MANAGED_BY}={MANAGER},{LAB_JOB_LABEL}")
        except Exception as e:
            log.warning(f"could not list leftover lab jobs: {e}", extra={"event": "lab_leftovers_failed"})
            return []
        unlabelled_before = self.started_at - timedelta(seconds=self.longest_run_s)
        starter_gone: dict[str, bool] = {}
        deleted: list[str] = []
        for job in jobs:
            meta = job.get("metadata") or {}
            name = str(meta.get("name") or "")
            starter = str((meta.get("labels") or {}).get(LAB_STARTER_LABEL) or "")
            try:
                created = datetime.fromisoformat(str(meta.get("creationTimestamp") or "").replace("Z", "+00:00"))
            except ValueError:
                continue
            if not name:
                continue
            if not starter:
                orphan = created < unlabelled_before
            elif starter == self.starter:
                orphan = created < self.started_at
            else:
                if starter not in starter_gone:
                    try:
                        pod = await self.kube.get_pod(self.namespace, starter)
                    except Exception as e:
                        log.warning(f"could not check lab job starter pod {starter}: {e}", extra={"event": "lab_leftovers_failed"})
                        continue
                    starter_gone[starter] = pod is None or ((pod.get("status") or {}).get("phase") in ("Succeeded", "Failed"))
                orphan = starter_gone[starter]
            # D-406: a Lab Job of another process that is not pinned to worker-4 (made by a version before D-406, during
            # a rolling update) would run on a production worker: it is deleted too, its run reports no answer.
            pod_spec = ((job.get("spec") or {}).get("template") or {}).get("spec")
            if not orphan and starter != self.starter and isinstance(pod_spec, dict) and placement_problems({**job, "kind": "Job"}):
                orphan = True
                log.warning(f"deleting lab Job {name}: it is not pinned to the Lab worker worker-4 (D-440)", extra={"event": "lab_unpinned_job_deleted", "job": name})
            if not orphan:
                continue
            try:
                await self.kube.delete_job(self.namespace, name)
                deleted.append(name)
            except Exception as e:
                log.warning(f"could not delete leftover lab job {name}: {e}", extra={"event": "lab_leftovers_failed"})
        if deleted:
            log.info(f"deleted {len(deleted)} lab jobs nobody waits for", extra={"event": "lab_leftovers_deleted", "jobs": deleted})
        return deleted + await self._delete_vcluster_leftovers(starter_gone, unlabelled_before)

    async def _delete_vcluster_leftovers(self, starter_gone: dict[str, bool], unlabelled_before: datetime) -> list[str]:
        """D-302: run clusters nobody uses any more, by the same rules as the Jobs above: found by their Service (which
        owns the rest of the cluster), deleted with it. Never raises."""
        if self.vcluster_template is None:
            return []
        found: list[tuple[str, dict[str, Any]]] = []
        for ns in self.vcluster_namespaces:  # every slot namespace (D-325)
            try:
                found += [(ns, svc) for svc in await self.kube.list_objects("/api/v1", "services", ns, f"{MANAGED_BY}={MANAGER},{VCLUSTER_LABEL}")]
            except Exception as e:
                log.warning(f"could not list leftover lab vClusters in {ns}: {e}", extra={"event": "lab_leftovers_failed"})
        deleted: list[str] = []
        for ns, svc in found:
            meta = svc.get("metadata") or {}
            labels = meta.get("labels") or {}
            name = str(labels.get(VCLUSTER_LABEL) or "")
            if not name or meta.get("name") != name:
                continue  # a Service vCluster made (owned by the run's Service) carries no such label of its own
            starter = str(labels.get(LAB_STARTER_LABEL) or "")
            try:
                created = datetime.fromisoformat(str(meta.get("creationTimestamp") or "").replace("Z", "+00:00"))
            except ValueError:
                continue
            if not starter:
                orphan = created < unlabelled_before
            elif starter == self.starter:
                orphan = created < self.started_at
            else:
                if starter not in starter_gone:
                    try:
                        pod = await self.kube.get_pod(self.namespace, starter)
                    except Exception as e:
                        log.warning(f"could not check lab vCluster starter pod {starter}: {e}", extra={"event": "lab_leftovers_failed"})
                        continue
                    starter_gone[starter] = pod is None or ((pod.get("status") or {}).get("phase") in ("Succeeded", "Failed"))
                orphan = starter_gone[starter]
            if not orphan:
                continue
            try:
                await delete_vcluster(self.kube, ns, name)
                deleted.append(name)
            except Exception as e:
                log.warning(f"could not delete leftover lab vCluster {name}: {e}", extra={"event": "lab_leftovers_failed"})
        if deleted:
            log.info(f"deleted {len(deleted)} lab vClusters nobody uses", extra={"event": "lab_leftovers_deleted", "vclusters": deleted})
        return deleted

    async def delete_leftovers_forever(self, sleep: Callable[[float], Any] = asyncio.sleep) -> None:
        """delete_leftovers() now and then every start time (SEO_LAB_START_TIMEOUT_SECONDS, else the command's time),
        so Jobs left when an old pod exits after a rolling update are caught (D-250)."""
        while True:
            await self.delete_leftovers()
            await sleep(max(5, self.start_timeout_s))

    def demand(self) -> dict[str, int]:
        """Lab runs that need each scale-to-zero service right now (KEDA's metrics-api scaler reads this)."""
        return dict(self._demand)

    # --- D-406 (KAN-193): the dedicated worker, the queue, placement and lost pods ----------------------------------

    async def worker(self) -> WorkerState:
        """The Lab worker's state from the Kubernetes API (trusted state), and the seo_lab_worker_available gauge."""
        from ..metrics import LAB_WORKER_AVAILABLE

        state = await read_worker(self.kube)
        self.last_worker = state
        LAB_WORKER_AVAILABLE.set(-1 if not state.known else 1 if state.available else 0)
        return state

    async def dispatch(self) -> TargetDispatch:
        """The CMS's switches for linux-lab (enabled, maintenance, concurrency, timeout). Never raises."""
        from .lab_targets import TargetDispatch

        if self._target_dispatch is None:
            return TargetDispatch()
        try:
            return await self._target_dispatch()
        except Exception as e:
            log.warning(f"could not read the Lab target's switches: {type(e).__name__}", extra={"event": "lab_target_unread"})
            return TargetDispatch()

    def queue(self) -> dict[str, Any]:
        """What this process has admitted and what waits (the CMS's Lab page shows it)."""
        return {"active": self._active, "waiting": self._waiting, "wait_s": self.queue_wait_s, "paused": self.dispatch_paused}

    async def _blocked(self, *, probe: bool) -> tuple[str, str, TargetDispatch]:
        """(reason, words, switches): why a Lab Job may not be created now, or ("", "", switches) when it may. A probe
        (an admin checking the target) may run while the target is disabled or in maintenance, never while dispatch
        is paused or the worker cannot take it."""
        d = await self.dispatch()
        if self.dispatch_paused:
            return "paused", "Lab dispatch is paused (SEO_LAB_DISPATCH_PAUSED)", d
        if not probe and not d.enabled:
            return "target_disabled", "the Lab target linux-lab is disabled in the CMS", d
        if not probe and d.maintenance:
            return "maintenance", "the Lab target linux-lab is in maintenance in the CMS", d
        w = await self.worker()
        if not w.available:
            return "worker_unavailable", f"the Lab worker is unavailable: {w.reason}", d
        if d.known and self._active >= d.concurrency:
            return "capacity", f"the Lab target's {d.concurrency} concurrent run{'s are' if d.concurrency != 1 else ' is'} in use", d
        return "", "", d

    async def _admit(self, *, probe: bool = False) -> TargetDispatch:
        """Wait in the queue for the dedicated worker, at most queue_wait_s (a probe does not wait). Returns the target's
        switches once admitted (the caller must _release()); raises LabQueued when the time ran out."""
        from ..metrics import LAB_QUEUE_DEPTH, LAB_QUEUE_EXPIRED, LAB_QUEUED

        loop = asyncio.get_running_loop()
        began = loop.time()
        end = began + (0 if probe else self.queue_wait_s)
        first = ""
        try:
            while True:
                reason, words, d = await self._blocked(probe=probe)
                if not reason:
                    self._active += 1
                    if first:
                        secs = round(loop.time() - began, 2)
                        _ev(logging.INFO, "lab_run_dequeued", f"the Lab worker took the run after {secs} s in the queue (it waited because {first})", reason=first, seconds=secs)
                    return d
                if not first:
                    first = reason
                    LAB_QUEUED.labels(reason).inc()
                    self._waiting += 1
                    LAB_QUEUE_DEPTH.set(self._waiting)
                    _ev(
                        logging.WARNING, "lab_run_queued", f"Lab run queued: {words}; it waits up to {0 if probe else self.queue_wait_s} s and never runs on another worker (D-406)",
                        reason=reason, wait_s=0 if probe else self.queue_wait_s,
                    )
                if loop.time() >= end:
                    LAB_QUEUE_EXPIRED.labels(reason).inc()
                    waited = round(loop.time() - began)
                    _ev(logging.WARNING, "lab_run_queue_expired", f"Lab run did not start: {words} (waited {waited} s)", reason=reason, seconds=waited)
                    raise LabQueued(reason, f"{words}; the run waited {waited} s in the queue and did not start (Lab Jobs run only on worker-4, D-440)")
                await asyncio.sleep(min(self.queue_poll_s, max(0.0, end - loop.time())))
        finally:
            if first:
                self._waiting -= 1
                LAB_QUEUE_DEPTH.set(self._waiting)

    def _release(self) -> None:
        self._active = max(0, self._active - 1)

    async def _create_job(self, job: dict[str, Any]) -> dict[str, Any] | None:
        """Create a Lab Job, refused when it is not pinned to the dedicated worker. A quota that is full is the worker's
        capacity: wait for room like the queue (at most queue_wait_s), then LabQueued."""
        from ..metrics import LAB_PLACEMENT_REFUSED, LAB_QUEUE_EXPIRED, LAB_QUEUED

        problems = placement_problems({**job, "kind": job.get("kind") or "Job"})
        if problems:
            LAB_PLACEMENT_REFUSED.labels("create").inc()
            _ev(logging.ERROR, "lab_placement_refused", f"refused to create a Lab Job that is not pinned to worker-4: {'; '.join(problems)[:300]}", problems=problems[:10])
            raise LabPlacementRefused(problems)
        loop = asyncio.get_running_loop()
        end = loop.time() + self.queue_wait_s
        counted = False
        while True:
            try:
                return await self.kube.create_job(self.namespace, job)
            except Exception as e:
                if "exceeded quota" not in str(getattr(e, "message", "") or e):
                    raise
                if not counted:
                    counted = True
                    LAB_QUEUED.labels("quota").inc()
                    _ev(logging.WARNING, "lab_run_queued", "Lab run queued: the Lab quota is full; it waits for room on worker-4 (D-440)", reason="quota", wait_s=self.queue_wait_s)
                if loop.time() >= end:
                    LAB_QUEUE_EXPIRED.labels("quota").inc()
                    raise LabQueued("quota", f"the Lab quota stayed full for {self.queue_wait_s} s; the run did not start (Lab Jobs run only on worker-4, D-440)") from e
                await asyncio.sleep(min(self.queue_poll_s, max(0.0, end - loop.time())))

    async def _node_is_lab(self, name: str) -> bool:
        """Whether the node a Lab pod was placed on is worker-4 (its name and labels, D-440). True when it cannot be read: the
        pod's selector already kept it there."""
        get_node = getattr(self.kube, "get_node", None)
        if get_node is None or not name:
            return True
        try:
            node = await get_node(name)
        except Exception:
            return True
        if node is None:
            return False
        view = node_view(node)
        return view.labels_ok and view.identity_ok

    async def _pod_lost(self, job_name: str) -> str:
        """Why a started Lab pod will never answer (it failed, its node went NotReady or was lost), or "". Unknown
        (pods or nodes cannot be read) is "": the run's own time limit still applies."""
        list_pods = getattr(self.kube, "list_pods", None)
        if list_pods is None:
            return ""
        try:
            pods = await list_pods(self.namespace, f"{LAB_JOB_LABEL}={job_name}")
        except Exception:
            return ""
        for pod in pods:
            status = pod.get("status") or {}
            phase = str(status.get("phase") or "")
            node = str((pod.get("spec") or {}).get("nodeName") or "")
            if phase in ("Failed", "Unknown"):
                why = str(status.get("reason") or status.get("message") or "")[:150]
                return f"the Lab pod is {phase}" + (f" ({why})" if why else "") + (f" on {node}" if node else "")
            if node and phase == "Running" and getattr(self.kube, "list_nodes", None) is not None:
                w = await self.worker()
                view = next((n for n in w.nodes if n.name == node), None)
                if w.known and view is not None and not view.ready:
                    return f"its node {node} went NotReady"
        return ""

    async def _await_result(self, job_name: str, fut: asyncio.Future[dict[str, Any]], limit_s: float) -> dict[str, Any]:
        """The pod's callback, at most limit_s (TimeoutError after). Meanwhile the pod is watched: a pod lost for
        lost_grace_s (node lost or NotReady, pod failed without an answer) ends the wait with an interrupted result, so
        the run is not left waiting for a node that restarted (D-406)."""
        from ..metrics import LAB_RUNS_INTERRUPTED

        loop = asyncio.get_running_loop()
        end = loop.time() + limit_s
        lost_since: float | None = None
        while True:
            left = end - loop.time()
            if left <= 0:
                raise TimeoutError
            await asyncio.wait({fut}, timeout=min(self.watch_poll_s, left))
            if fut.done():
                return fut.result()
            lost = await self._pod_lost(job_name)
            if not lost:
                lost_since = None
                continue
            lost_since = lost_since if lost_since is not None else loop.time()
            if loop.time() - lost_since >= self.lost_grace_s and not fut.done():
                LAB_RUNS_INTERRUPTED.inc()
                _ev(logging.WARNING, "lab_run_interrupted", f"lab pod {job_name} was lost before it answered: {lost}", job=job_name, why=lost)
                return {"exit_code": 124, "stdout": "", "stderr": f"the Lab pod was lost before it answered: {lost}", "media_mime": None, "media_b64": None, "timed_out": True, "interrupted": lost}

    async def probe(self) -> dict[str, Any]:
        """Discovery and a functional probe of linux-lab (KAN-192, KAN-203): the worker's state from the API and, when it
        can take a pod, one short sandbox Lab Job through the normal path (selector, toleration, cleanup). The probe
        does not wait in the queue."""
        from .lab_placement import LAB_TARGET_ID
        from .lab_targets import PROBE_COMMAND, capabilities, health

        probe: dict[str, Any] | None = None
        if self.sandbox_template is not None and self.namespace and self.callback_base_url:
            res = await self.run(mode="sandbox", command=PROBE_COMMAND, purpose="a functional probe of the Lab target linux-lab", run_hint="probe", probe=True)
            probe = {k: res.get(k) for k in ("exit_code", "stdout", "stderr", "not_started", "timed_out", "queued", "node")}
        worker = await self.worker()
        return {
            "target": LAB_TARGET_ID, "health": health(worker), "worker": worker.public(), "capabilities": capabilities(worker, probe),
            "probe": None if probe is None else {k: v for k, v in probe.items() if k != "stdout"}, "dispatch": (await self.dispatch()).public(),
            "checked_at": datetime.now(UTC).isoformat(timespec="seconds"),
        }

    async def _wake(self, service: str, health_url: str) -> dict[str, Any]:
        """Wait until health_url answers 200, at most tool_cache_wake_s. The caller holds the service's demand."""
        return await self._wait_ready(service, lambda: self._http_get(health_url), self.tool_cache_wake_s, ok=200)

    async def _wake_pool(self, services: list[str]) -> dict[str, Any]:
        """Wait until each pool Deployment has a Ready pod, at most pool_wake_s (D-245). Pods, not a health URL: some
        emulators speak no HTTP (LDAP, Kafka), and through the mesh a TCP connect succeeds even with no pod."""
        results = await asyncio.gather(*(self._wait_ready(svc, functools.partial(self._pool_ready, svc), self.pool_wake_s, ok=True) for svc in services))
        return {r["service"]: {"ready": r["ready"], "waited_s": r["waited_s"]} for r in results}

    async def _pool_ready(self, service: str) -> bool:
        pods = await self.kube.list_pods(self.namespace, f"app={service}")
        return any(
            c.get("type") == "Ready" and c.get("status") == "True" and not (p.get("metadata") or {}).get("deletionTimestamp")
            for p in pods for c in (p.get("status") or {}).get("conditions") or []
        )

    async def _wait_ready(self, service: str, probe: Callable[[], Any], limit_s: int, *, ok: Any) -> dict[str, Any]:
        # Imported here: this module is also in the lab image (lab_runner imports it), which has no prometheus_client.
        from ..metrics import LAB_SERVICE_WAKE

        loop = asyncio.get_running_loop()
        started = loop.time()
        end = started + limit_s
        first = True
        while True:
            try:
                if await probe() == ok:
                    waited = loop.time() - started
                    # "warm": up at the first look; "ready": it had to start (a cold start, KAN-105's dashboard).
                    LAB_SERVICE_WAKE.labels(service=service, outcome="warm" if first else "ready").observe(waited)
                    return {"service": service, "ready": True, "waited_s": round(waited, 1)}
            except Exception:  # noqa: S110 - not up yet (scaled to zero, starting)
                pass
            first = False
            if loop.time() >= end:
                LAB_SERVICE_WAKE.labels(service=service, outcome="timeout").observe(loop.time() - started)
                return {"service": service, "ready": False, "waited_s": limit_s}
            await asyncio.sleep(self._wake_poll_s)

    async def _wait_started(self, job_name: str, fut: asyncio.Future[dict[str, Any]], poll_s: float = 1.0, image: str = "") -> PodStart:
        """Wait until the lab container starts (or the answer already came), at most start_timeout_s. Stops early when
        its image cannot be pulled; a pod the dedicated worker cannot take yet keeps waiting (D-406). Logs lab_pod_scheduled once the pod has a node and
        lab_pod_started once its container runs (D-274); the polls themselves are not logged."""
        loop = asyncio.get_running_loop()
        began = loop.time()
        end = began + self.start_timeout_s
        last = PodStart("waiting")
        placed = False

        def seen(p: PodStart) -> None:
            nonlocal placed
            if p.node and not placed:
                placed = True
                run = _RUN.get()
                if run is not None:
                    run["node"] = p.node
                _ev(logging.INFO, "lab_pod_scheduled", f"lab pod {job_name} placed on node {p.node}", job=job_name, node=p.node, image=image, seconds=round(loop.time() - began, 2))

        def started(p: PodStart) -> PodStart:
            seen(p)
            secs = round(loop.time() - began, 2)
            _ev(logging.INFO, "lab_pod_started", f"lab pod {job_name} started on node {p.node or '?'} after {secs} s", job=job_name, node=p.node, start_s=secs, image_id=p.image_id)
            return p

        while not fut.done():
            last = await _pod_start(self.kube, self.namespace, job_name)
            seen(last)
            if last.state == "started":
                return started(last)
            # D-406: "unschedulable" no longer ends the wait: the dedicated worker may free up (or come back) within the
            # start time, and there is no other node to fail over to. The last state is returned when the time is up.
            if last.state in ("unknown", "pull_failed"):
                return last
            left = end - loop.time()
            if left <= 0:
                return last
            await asyncio.wait({fut}, timeout=min(poll_s, left))
        return started(PodStart("started", last.node, last.image_id))

    def submit_callback(self, job_id: str, token: str, payload: dict[str, Any]) -> bool:
        pending = self._pending.get(job_id)
        if pending is None or not hmac.compare_digest(pending.token, token):
            return False
        if not pending.future.done():
            pending.future.set_result(payload)
        return True

    async def run(
        self, *, mode: LabMode, command: str, capture: CaptureMode = "none", run_hint: str = "", emulators: list[str] | tuple[str, ...] = (),
        purpose: str = "", traceparent: str | None = None, size: str = "", cluster: str = "", probe: bool = False,
    ) -> dict[str, Any]:
        """One lab run: a lab.run span (the caller's traceparent as parent, D-274), lab_run_started and lab_run_finished
        (or lab_run_not_started) log lines with one lab_run_id, which the pod's own lines carry too."""
        from ..tracing import annotate, span

        # D-259: names in the `emulators` list that are pool emulators (browser…) wake the pool; the rest are sidecars.
        asked = [n.strip().lower() for n in emulators if n.strip()]
        pool_tags = tuple(n for n in asked if n in POOL) if mode == "sandbox" else ()
        chosen, off = select_emulators(command, [n for n in asked if n not in POOL], self.emulators_enabled) if mode == "sandbox" else ([], [])
        off = [*off, *(n for n in pool_tags if n not in self.pool_emulators)]
        pool = pool_for(command, self.pool_emulators, pool_tags) if mode == "sandbox" else []
        why = [f"the {e.name} emulator sidecar ({'the writer tagged it' if e.name in asked else 'the command uses it'})" for e in chosen]
        why += [f"the shared pool's {n} ({'the writer tagged it' if n in pool_tags else 'the command uses it'})" for n in pool]
        if mode == "sandbox" and self.build_sidecar and self.build_sidecar.enabled and needs_build(command):
            why.append("the container build sidecar (the command builds an image)")
        wants: LabCluster = run_cluster(command, cluster) if mode == "sandbox" else ""
        sized: LabSize = "large" if wants else run_size(command, size) if mode == "sandbox" else "default"
        if wants:  # D-302: its own cluster, which needs the large size (owner 2026-12-14)
            why.append("a throwaway Kubernetes cluster of its own (vCluster, KUBECONFIG set)")
        if sized == "large":
            why.append(f"the large size ({self.large_limits.get('cpu', '?')} CPU, {self.large_limits.get('memory', '?')} memory)")
        purpose = " ".join(purpose.split())[:200] or (f"run {run_hint}" if run_hint else "")
        run: dict[str, Any] = {"run_id": secrets.token_hex(6), "purpose": purpose, "run_hint": run_hint[:60], "why": why, "size": sized, "cluster": wants, "probe": probe}
        started = time.monotonic()
        token = _RUN.set(run)
        try:
            with span("lab.run", {"lab.mode": mode, "lab.run_id": run["run_id"], "lab.purpose": purpose, "lab.capture": capture}, parent=_parent(traceparent)):
                shown = redact_terminal_output(command).replace("\n", " ")[:200]
                _ev(
                    logging.INFO, "lab_run_started",
                    f"lab run started: a {mode} command" + (f" for {purpose}" if purpose else "") + (f"; it gets {', '.join(why)}" if why else ""),
                    mode=mode, purpose=purpose, run_hint=run_hint[:60], capture=capture, command=shown, given=why, emulators_off=off, size=sized,
                )
                res = await self._run_slots(mode=mode, command=command, capture=capture, run_hint=run_hint, chosen=chosen, pool_tags=pool_tags)
                if off:
                    res["emulators_off"] = off
                if sized == "large":
                    res["size"] = sized
                if wants:
                    res["cluster"] = wants
                if probe:  # the node the probe's pod ran on, from its status (D-406)
                    res["node"] = run.get("node") or ""
                timing: dict[str, Any] = res["timing"] if isinstance(res.get("timing"), dict) else {}
                secs = round(time.monotonic() - started, 2)
                layer = (res.get("failover") or [""])[0]
                annotate({
                    "lab.exit_code": res.get("exit_code"), "lab.verdict": _verdict(res), "lab.node": run.get("node"), "lab.job": run.get("job"),
                    "lab.install_seconds": timing.get("install_s"), "lab.command_seconds": timing.get("command_s"), "lab.seconds": secs,
                    "lab.failover_layer": layer or None, "lab.installed": len(res.get("installed") or []) or None,
                }, error=None if res.get("exit_code") == 0 else _verdict(res))
                if res.get("not_started"):
                    _ev(
                        logging.WARNING, "lab_run_not_started", f"lab run did not start: {res.get('stderr')}",
                        mode=mode, purpose=purpose, why=str(res.get("stderr") or "")[:300], seconds=secs, failover_tried=res.get("failover_tried"),
                    )
                else:
                    installs = len(res.get("installed") or [])
                    _ev(
                        logging.INFO if res.get("exit_code") == 0 else logging.WARNING, "lab_run_finished",
                        f"lab run finished: {_verdict(res)} (exit code {res.get('exit_code')}) in {secs:.1f} s"
                        + (f"; installs {timing.get('install_s')} s ({installs} installed), command {timing.get('command_s')} s" if timing else "")
                        + (f"; on node {run['node']}" if run.get("node") else "") + (f"; after failover to {layer}" if layer else ""),
                        mode=mode, purpose=purpose, exit_code=res.get("exit_code"), verdict=_verdict(res), seconds=secs, node=run.get("node"),
                        install_s=timing.get("install_s"), command_s=timing.get("command_s"), installed=installs or None,
                        install_errors=len(res.get("install_errors") or []) or None, failover=layer or None,
                    )
                return res
        finally:
            _RUN.reset(token)

    async def _run_slots(self, *, mode: LabMode, command: str, capture: CaptureMode, run_hint: str, chosen: list[Emulator], pool_tags: tuple[str, ...]) -> dict[str, Any]:
        large = ((_RUN.get() or {}).get("size")) == "large"
        if not (chosen or large) or self._emulator_slots is None:
            return await self._run_cluster(mode=mode, command=command, capture=capture, run_hint=run_hint, chosen=chosen, pool_tags=pool_tags)
        # D-288: a large run takes a run slot too (one slot, with or without emulators).
        names = ", ".join([*(e.name for e in chosen), *(["the large size"] if large else [])])
        if self._emulator_slots.locked():
            _ev(logging.INFO, "lab_slot_wait", f"waiting for a free emulator slot (all busy, SEO_LAB_EMULATOR_MAX_RUNS) for {names}", slot="emulator")
        try:  # wait for a free emulator slot no longer than a pod may take to start
            await asyncio.wait_for(self._emulator_slots.acquire(), timeout=self.start_timeout_s)
        except TimeoutError:
            _ev(logging.WARNING, "lab_slot_busy", f"every emulator slot stayed busy for {self.start_timeout_s} s; the run does not start", slot="emulator")
            return {
                "exit_code": 124, "stdout": "", "media_mime": None, "media_b64": None, "timed_out": True, "not_started": True,
                "stderr": f"every emulator slot was busy for {self.start_timeout_s}s (SEO_LAB_EMULATOR_MAX_RUNS); needed {names}",
            }
        try:
            return await self._run_cluster(mode=mode, command=command, capture=capture, run_hint=run_hint, chosen=chosen, pool_tags=pool_tags)
        finally:
            self._emulator_slots.release()

    async def _run_cluster(self, *, mode: LabMode, command: str, capture: CaptureMode, run_hint: str, chosen: list[Emulator], pool_tags: tuple[str, ...]) -> dict[str, Any]:
        """D-302 (KAN-130): a run that asked for its own cluster gets one vCluster, made in its run slot before the
        Job and deleted after the run, whatever happened. Other runs go straight on."""
        run = _RUN.get() or {}
        if run.get("cluster") != "vcluster":
            return await self._run(mode=mode, command=command, capture=capture, run_hint=run_hint, chosen=chosen, pool_tags=pool_tags)

        def not_started(why: str) -> dict[str, Any]:
            return {"exit_code": 124, "stdout": "", "stderr": why, "media_mime": None, "media_b64": None, "timed_out": True, "not_started": True}

        if self.vcluster_template is None:
            return not_started("the lab has no vCluster set up (SEO_LAB_VCLUSTER_TEMPLATE, SEO_LAB_VCLUSTER_NAMESPACES)")
        name = f"lab-vc-{run['run_id']}"
        labels = {MANAGED_BY: MANAGER, **({LAB_STARTER_LABEL: self.starter} if self.starter else {})}
        loop = asyncio.get_running_loop()
        began = loop.time()
        # D-325: one slot namespace per cluster. Waiting for a free one shares the cluster's start time.
        slot = await self._take_vcluster_slot(began + self.start_timeout_s)
        if slot is None:
            _ev(logging.WARNING, "lab_vcluster_no_slot", f"no vCluster slot free for {self.start_timeout_s} s (SEO_LAB_VCLUSTER_NAMESPACES); the run does not start", vcluster=name)
            return not_started(f"no vCluster slot free within {self.start_timeout_s}s (SEO_LAB_VCLUSTER_NAMESPACES: {', '.join(self.vcluster_namespaces)})")
        run["vcluster_slot"] = slot
        try:
            try:
                kubeconfig = await start_vcluster(
                    self.kube, self.vcluster_template, name=name, namespace=slot, labels=labels,
                    timeout_s=max(1.0, began + self.start_timeout_s - loop.time()),
                )
            except VClusterNotStarted as e:
                _ev(logging.WARNING, "lab_vcluster_not_started", f"the run's vCluster {name} did not start: {e}", vcluster=name, why=str(e)[:300], seconds=round(loop.time() - began, 2))
                return not_started(f"the run's Kubernetes cluster (vCluster) did not start: {e}")
            except Exception as e:  # the API refused (RBAC, quota on the Service) or was not reached
                _ev(logging.WARNING, "lab_vcluster_not_started", f"the run's vCluster {name} could not be made: {type(e).__name__}: {str(e)[:200]}", vcluster=name, why=str(e)[:300])
                return not_started(f"the run's Kubernetes cluster (vCluster) could not be made: {str(e)[:200]}")
            secs = round(loop.time() - began, 2)
            _ev(logging.INFO, "lab_vcluster_ready", f"the run's vCluster {name} is ready after {secs} s in namespace {slot}", vcluster=name, seconds=secs, slot=slot)
            run["_kubeconfig"] = kubeconfig  # never logged: _ev and _run_env read only named keys
            try:
                res = await self._run(mode=mode, command=command, capture=capture, run_hint=run_hint, chosen=chosen, pool_tags=pool_tags)
            finally:
                run.pop("_kubeconfig", None)
            res["vcluster"] = {"name": name, "start_s": secs, "namespace": slot}
            return res
        finally:
            try:
                await delete_vcluster(self.kube, slot, name)
                _ev(logging.INFO, "lab_vcluster_deleted", f"deleted the run's vCluster {name} in {slot}", vcluster=name, slot=slot)
            except Exception as e:  # the leftover sweep deletes it later (delete_leftovers)
                _ev(logging.WARNING, "lab_vcluster_delete_failed", f"could not delete the run's vCluster {name}: {str(e)[:200]}", vcluster=name, slot=slot)
            # Free for this process again; another run (here or in another pod) sees the slot busy until its
            # Service, Deployment and pods are gone (slot_in_use).
            self._vcluster_held.discard(slot)

    async def _take_vcluster_slot(self, deadline: float, poll_s: float = 2.0) -> str | None:
        """D-325: a free slot namespace, marked held by this process, or None when none was free by `deadline` (loop
        time). Free = not held here and slot_in_use says no; a namespace that cannot be read counts as busy."""
        loop = asyncio.get_running_loop()
        waited = False
        while True:
            async with self._vcluster_lock:
                for ns in self.vcluster_namespaces:
                    if ns in self._vcluster_held:
                        continue
                    try:
                        busy = await slot_in_use(self.kube, ns)
                    except Exception as e:
                        log.warning(f"could not check vCluster slot {ns}: {str(e)[:200]}", extra={"event": "lab_vcluster_slot_check_failed", "slot": ns})
                        continue
                    if not busy:
                        self._vcluster_held.add(ns)
                        return ns
            if loop.time() >= deadline:
                return None
            if not waited:
                waited = True
                _ev(logging.INFO, "lab_slot_wait", "waiting for a free vCluster slot (all busy, SEO_LAB_VCLUSTER_NAMESPACES)", slot="vcluster")
            await asyncio.sleep(min(poll_s, max(0.0, deadline - loop.time())))

    async def _run(self, *, mode: LabMode, command: str, capture: CaptureMode, run_hint: str, chosen: list[Emulator], pool_tags: tuple[str, ...] = ()) -> dict[str, Any]:
        if mode == "k3s-ro":
            validate_k3s_ro_command(command)
            template = self.k3s_ro_template
        else:
            template = self.sandbox_template
        if template is None:
            raise LabValidationError(f"lab template for mode {mode!r} is not configured")
        if not self.namespace or not self.callback_base_url:
            raise LabValidationError("lab namespace or callback URL is not configured")

        pool = pool_for(command, self.pool_emulators, pool_tags) if mode == "sandbox" else []
        if "browser" not in pool or self._browser_slots is None:
            return await self._run_pool(template, mode, command, capture, run_hint, chosen, pool, pool_tags)
        if self._browser_slots.locked():
            _ev(logging.INFO, "lab_slot_wait", "waiting for a free lab browser slot (all busy, SEO_LAB_BROWSER_MAX_PARALLEL)", slot="browser")
        try:  # D-268: over the cap a run waits for a browser slot, no longer than a pod may take to start
            await asyncio.wait_for(self._browser_slots.acquire(), timeout=self.start_timeout_s)
        except TimeoutError:
            _ev(logging.WARNING, "lab_slot_busy", f"every lab browser slot stayed busy for {self.start_timeout_s} s; the run does not start", slot="browser")
            return {
                "exit_code": 124, "stdout": "", "media_mime": None, "media_b64": None, "timed_out": True, "not_started": True,
                "stderr": f"every browser slot was busy for {self.start_timeout_s}s (SEO_LAB_BROWSER_MAX_PARALLEL); the command needs the lab browser",
            }
        try:
            return await self._run_pool(template, mode, command, capture, run_hint, chosen, pool, pool_tags)
        finally:
            self._browser_slots.release()

    async def _run_pool(
        self, template: dict[str, Any], mode: LabMode, command: str, capture: CaptureMode, run_hint: str, chosen: list[Emulator],
        pool: list[str], pool_tags: tuple[str, ...],
    ) -> dict[str, Any]:
        """The run with its tool cache and pool emulators awake (D-237, D-245), each held until it ends."""
        uses_cache = mode == "sandbox" and bool(self.tool_cache_url)
        services = list(dict.fromkeys(POOL[n].service for n in pool))
        if not uses_cache and not services:
            return await self._run_with_failover(template, mode, command, capture, run_hint, chosen, pool_tags=pool_tags)
        # Held from before the wake until the run ends: KEDA's idle time starts after.
        held = (["tool_cache"] if uses_cache else []) + (["emulator_pool", *services] if services else [])
        for k in held:
            self._demand[k] = self._demand.get(k, 0) + 1
        try:
            # Before the Job: the lab command's clock starts with its pod (D-226), so a cold service must not eat it.
            cache_wake = self._wake("tool_cache", f"{self.tool_cache_url.rstrip('/')}/healthz") if uses_cache and self.tool_cache_wake_s > 0 else None
            pool_wake = self._wake_pool(services) if services and self.pool_wake_s > 0 else None
            waits = await asyncio.gather(*(w for w in (cache_wake, pool_wake) if w is not None))
            wake = waits.pop(0) if cache_wake is not None else None
            pool_woke = waits.pop(0) if pool_wake is not None else None
            if wake is not None:
                if not wake["ready"]:
                    _ev(logging.WARNING, "lab_pool_wake", f"lab tool cache not ready after {self.tool_cache_wake_s}s; running without waiting longer", service="tool_cache", ready=False, waited_s=wake["waited_s"])
                else:
                    _ev(logging.INFO, "lab_pool_wake", f"lab tool cache ready after {wake['waited_s']} s", service="tool_cache", ready=True, waited_s=wake["waited_s"])
            for svc, w in (pool_woke or {}).items():
                if w["ready"]:
                    _ev(logging.INFO, "lab_pool_wake", f"shared emulator pool {svc} ready after {w['waited_s']} s", service=svc, ready=True, waited_s=w["waited_s"])
                else:
                    _ev(logging.WARNING, "lab_pool_wake", f"lab pool not ready after {self.pool_wake_s}s: {svc}", service=svc, ready=False, waited_s=w["waited_s"])
            # D-251: a primary that did not wake in time hands its run to its fallback, if that one wakes.
            fallbacks: frozenset[str] = frozenset()
            fallen = [n for n in pool if n in FALLBACKS and pool_woke and not pool_woke[POOL[n].service]["ready"]]
            if fallen:
                fb_services = [FALLBACKS[n].service for n in fallen]
                for k in fb_services:
                    self._demand[k] = self._demand.get(k, 0) + 1
                held += fb_services
                _ev(logging.INFO, "lab_pool_fallback", f"lab pool: waking fallbacks {fb_services} for {fallen}", fallen=fallen, fallbacks=fb_services)
                fb_woke = await self._wake_pool(fb_services)
                pool_woke = {**(pool_woke or {}), **fb_woke}
                fallbacks = frozenset(n for n in fallen if fb_woke[FALLBACKS[n].service]["ready"])
                for n in fallen:
                    ok = n in fallbacks
                    _ev(
                        logging.INFO if ok else logging.WARNING, "lab_pool_fallback",
                        f"the shared pool's {n} did not wake, so {FALLBACKS[n].name} runs the command" if ok else f"neither the shared pool's {n} nor its fallback {FALLBACKS[n].name} woke",
                        emulator=n, fallback=FALLBACKS[n].name, ready=ok,
                    )
            result = await self._run_with_failover(template, mode, command, capture, run_hint, chosen, pool_fallbacks=fallbacks, pool_tags=pool_tags)
            if wake is not None:
                result["tool_cache_wake"] = wake
                if not wake["ready"]:  # in words, for the fact-check flag (KAN-105)
                    result["wake_errors"] = [f"the lab tool cache did not start within {self.tool_cache_wake_s} s (SEO_LAB_TOOL_CACHE_WAKE_SECONDS)"]
            if pool_woke is not None:
                result["pool_wake"] = pool_woke
                covered = {POOL[n].service for n in fallbacks}  # its fallback ran the command: not an error
                cold = [f"{s} did not start within {self.pool_wake_s} s (SEO_LAB_POOL_WAKE_SECONDS)" for s, w in pool_woke.items() if not w["ready"] and s not in covered]
                if fallbacks:
                    result["pool_fallbacks"] = [f"{n} → {FALLBACKS[n].name} ({POOL[n].service} did not start within {self.pool_wake_s} s)" for n in pool if n in fallbacks]
                if cold:  # the emulator flag ("Not verified: the emulator it needs is not available") names them
                    result["emulator_errors"] = [*(result.get("emulator_errors") or []), *cold]
            return result
        finally:
            for k in held:
                self._demand[k] -= 1

    async def _run_with_failover(
        self, template: dict[str, Any], mode: LabMode, command: str, capture: CaptureMode, run_hint: str, chosen: list[Emulator],
        *, pool_fallbacks: frozenset[str] = frozenset(), pool_tags: tuple[str, ...] = (),
    ) -> dict[str, Any]:
        result, start = await self._attempt(template, mode, command, capture, run_hint, chosen=chosen, pool_fallbacks=pool_fallbacks, pool_tags=pool_tags)
        # Failover (D-233): a pod that did not start is tried again with each configured layer in turn. Off unless
        # SEO_LAB_FAILOVER names layers. A command that ran (whatever its exit code) is never re-run.
        avoid_arch = ""
        tried: list[str] = []
        for layer in self.failover:
            # D-406: a run the dedicated worker could not take, or that was refused, is never retried elsewhere.
            if not result.get("not_started") or result.get("queued") or result.get("placement_refused"):
                break
            image, emulate = "", ""
            if layer in ("node", "arch"):  # D-406: one dedicated worker; another node or CPU type would be a fallback
                tried.append(f"{'another node' if layer == 'node' else 'the other CPU type'}: skipped (Lab Jobs run only on worker-4, D-440)")
                continue
            if layer == "qemu":  # KAN-110: the other CPU type's build on a node of this type, under qemu (binfmt)
                host = self._node_arch.get(start.node or "", "")
                guest = other_arch(host)
                if not guest:
                    tried.append("the other CPU type under qemu: skipped (the failed node's CPU type is not known yet)")
                    continue
                try:
                    image = await (self._arch_image or arch_image)(lab_image(template, self.build), guest)
                except Exception as e:
                    tried.append(f"the other CPU type under qemu: skipped (no {guest} lab image: {str(e)[:150]})")
                    continue
                emulate = f"{guest} on {host}"
                label = f"the other CPU type under qemu ({emulate})"
            else:  # digest
                if not self._good_image or self._good_image == start.image_id:
                    tried.append("the previous good lab image: skipped (none recorded yet)" if not self._good_image else "the previous good lab image: skipped (it is the one that failed)")
                    continue
                image = self._good_image
                label = f"the previous good lab image ({image.rsplit('@', 1)[-1][:19]})"
            _ev(logging.INFO, "lab_failover", f"lab pod did not start ({result.get('stderr')}); failover: {label}", layer=layer, label=label)
            # qemu: any node of the host's CPU type, the failed one too ("same node"); never a real node of the guest's.
            # D-406: a retry never avoids the node that failed: it is the one Lab worker, so avoiding it would leave the
            # pod nowhere to go (and widening to another worker is a fallback). The retry runs on worker-4 again.
            result, start = await self._attempt(
                template, mode, command, capture, run_hint, avoid_nodes=(),
                avoid_arch=emulate.split(" ", 1)[0] if emulate else avoid_arch if layer != "node" else "",
                image=image, chosen=chosen, pool_fallbacks=pool_fallbacks, pool_tags=pool_tags, emulate=emulate,
            )
            tried.append(f"{label}: {'started' if not result.get('not_started') else 'did not start'}")
            if not result.get("not_started"):
                result["failover"] = [label]
        if tried:
            result["failover_tried"] = tried
        return result

    async def _attempt(
        self, template: dict[str, Any], mode: LabMode, command: str, capture: CaptureMode, run_hint: str,
        *, avoid_nodes: tuple[str, ...] = (), avoid_arch: str = "", image: str = "", chosen: list[Emulator] | None = None,
        pool_fallbacks: frozenset[str] = frozenset(), pool_tags: tuple[str, ...] = (), emulate: str = "",
    ) -> tuple[dict[str, Any], PodStart]:
        from ..tracing import span

        chosen = chosen or []
        job_id = secrets.token_hex(6)
        hint = re.sub(r"[^a-z0-9-]", "", run_hint.lower())[:18].strip("-")
        name = f"seo-lab-{hint + '-' if hint else ''}{job_id}"[:57]
        attrs = {"lab.job": name, "lab.mode": mode, "lab.image": image or "the template's", **({"lab.emulate": emulate} if emulate else {})}
        with span("lab.attempt", attrs):
            # D-406: every attempt (failover retries too) waits for the dedicated worker in the queue; never elsewhere.
            try:
                switches = await self._admit(probe=bool((_RUN.get() or {}).get("probe")))
            except LabQueued as e:
                return queued_result(e.reason, str(e)), PodStart("queued")
            try:
                return await self._attempt_job(
                    template, mode, command, capture, job_id, name, avoid_nodes=avoid_nodes, avoid_arch=avoid_arch, image=image, chosen=chosen,
                    pool_fallbacks=pool_fallbacks, pool_tags=pool_tags, emulate=emulate, cap_s=switches.timeout_s,
                )
            finally:
                self._release()

    async def _attempt_job(
        self, template: dict[str, Any], mode: LabMode, command: str, capture: CaptureMode, job_id: str, name: str,
        *, avoid_nodes: tuple[str, ...], avoid_arch: str, image: str, chosen: list[Emulator], pool_fallbacks: frozenset[str],
        pool_tags: tuple[str, ...], emulate: str, cap_s: int = 0,
    ) -> tuple[dict[str, Any], PodStart]:
        run = _RUN.get() or {}
        if run:
            run["job"] = name
        token = secrets.token_urlsafe(32)
        loop = asyncio.get_running_loop()
        fut: asyncio.Future[dict[str, Any]] = loop.create_future()
        self._pending[job_id] = _PendingLab(token=token, future=fut)

        install_s = self.install_timeout_s if mode == "sandbox" else 0
        runner_s = self.timeout_s + 5  # the runner's command time (LAB_TIMEOUT_SECONDS)
        # With emulators the runner first waits for them, at most the pod start time (D-231); then the installs
        # (D-254) and the command. The manager waits that long once the pod has started.
        waited = runner_s + install_s + (self.start_timeout_s if chosen else 0)
        if cap_s:  # D-406: the CMS target's timeout caps the command, the wait and the Job's own clock
            runner_s, waited = min(runner_s, cap_s), min(waited, cap_s)
        job = build_lab_job(
            template,
            job_name=name,
            namespace=self.namespace,
            mode=mode,
            command=command,
            capture=capture,
            callback_url=f"{self.callback_base_url}/internal/lab/callback/{job_id}",
            callback_token=token,
            # The Job's own clock includes the image pull, with emulators their start (the runner waits for them),
            # and the installs (D-254).
            deadline_s=min(self.start_timeout_s * (2 if chosen else 1) + install_s + self.timeout_s + 15, cap_s or 1 << 30),
            runner_timeout_s=runner_s,
            install_timeout_s=install_s,
            ttl_s=self.ttl_s,
            build=self.build,
            tool_cache_url=self.tool_cache_url,
            install_attempts=self.install_attempts,
            install_wait_s=self.install_wait_s,
            avoid_nodes=avoid_nodes,
            avoid_arch=avoid_arch,
            image=image,
            build_sidecar=self.build_sidecar,
            extra_env=pool_env(pool_for(command, self.pool_emulators, pool_tags), job_id, self.namespace, pool_fallbacks) if mode == "sandbox" else None,
            emulators=chosen,
            emulator_cpu=self.emulator_cpu,
            emulator_memory=self.emulator_memory,
            emulator_wait_s=self.start_timeout_s,
            starter=self.starter,
            run_env=self._run_env(run),
            limits=self.large_limits if run.get("size") == "large" and mode == "sandbox" else None,
            kubeconfig=str(run.get("_kubeconfig") or "") if mode == "sandbox" else "",
        )
        start = PodStart("unknown")
        attempt_ns = time.time_ns()
        # D-349 (Phase 10): whether the delete of this run's Job was accepted, filled in by `finally` below; every result
        # of this attempt carries the same dict, so the verification record can say the run was cleaned up.
        cleanup: dict[str, Any] = {"job_deleted": None}
        # KAN-195 (D-408): the run's identity as the manager and the API server know it, for signed evidence (lab_evidence.py).
        job_facts: dict[str, Any] = {"name": name, "uid": None, "node": None, "created_at": datetime.now(UTC).isoformat(timespec="seconds"), "finished_at": None}
        try:
            try:
                created = await self._create_job(job)
            except LabQueued as e:
                return queued_result(e.reason, str(e)), PodStart("queued")
            except LabPlacementRefused as e:
                why = f"the Lab Job was refused before it was created: it was not pinned to worker-4 ({'; '.join(e.problems)[:200]})"
                return {"exit_code": 124, "stdout": "", "stderr": why, "media_mime": None, "media_b64": None, "timed_out": True, "not_started": True, "placement_refused": True}, start
            if isinstance(created, dict):
                job_facts["uid"] = str((created.get("metadata") or {}).get("uid") or "") or None
            _ev(logging.INFO, "lab_job_created", f"created lab Job {name} (waits up to {self.start_timeout_s} s for its pod to start)", job=name, image=_job_image(job), avoid_nodes=list(avoid_nodes), avoid_arch=avoid_arch, emulate=emulate)
            # The command's time starts when the lab container does, not while the node pulls a new lab image (a
            # 636 MB image took 97 s, so every first run on a node timed out at 45 s: KAN-92).
            start = await self._wait_started(name, fut, image=_job_image(job))
            if start.node and not await self._node_is_lab(start.node):
                from ..metrics import LAB_PLACEMENT_REFUSED

                LAB_PLACEMENT_REFUSED.labels("node").inc()
                why = f"the Lab pod was placed on {start.node}, which is not the Lab worker worker-4; it was stopped (D-440)"
                _ev(logging.ERROR, "lab_placement_refused", why, job=name, node=start.node)
                return {"exit_code": 124, "stdout": "", "media_mime": None, "media_b64": None, "timed_out": True, "not_started": True, "placement_refused": True, "stderr": why, "cleanup": cleanup}, start
            if start.state == "unschedulable":
                # D-406: the selector allows one worker; a pod it cannot take waited the start time in the scheduler's
                # queue (no other node, no fallback). Absent, cordoned or full: the run did not start.
                from ..metrics import LAB_QUEUE_EXPIRED

                LAB_QUEUE_EXPIRED.labels("unschedulable").inc()
                why = f"worker-4 could not take the Lab pod within {self.start_timeout_s}s ({start.detail}); no other worker is used (D-440)"
                _ev(logging.WARNING, "lab_pod_not_started", f"lab pod {name} did not start: {why}", job=name, state=start.state, node=start.node, why=why)
                return {**queued_result("unschedulable", why), "cleanup": cleanup}, start
            if start.state not in ("started", "unknown"):
                why = {
                    "unschedulable": f"no node can take the lab pod ({start.detail})",
                    "pull_failed": f"the node{' ' + start.node if start.node else ''} could not pull the lab image ({start.detail})",
                }.get(start.state, f"ephemeral lab pod did not start within {self.start_timeout_s}s (pulling the lab image{' or the emulator images' if chosen else ''}?)")
                _ev(logging.WARNING, "lab_pod_not_started", f"lab pod {name} did not start: {why}", job=name, state=start.state, node=start.node, why=why)
                return {"exit_code": 124, "stdout": "", "media_mime": None, "media_b64": None, "timed_out": True, "not_started": True, "stderr": why, "cleanup": cleanup}, start
            result = await self._await_result(name, fut, waited)
            if result.get("interrupted"):
                result["cleanup"] = cleanup
                return result, start
            try:  # the pod's steps as child spans of this attempt; never fails the run
                record_steps(result.pop("steps", None), attempt_ns)
            except Exception:  # noqa: S110
                pass
            # Re-redact defensively on the manager side before returning to the flow runner.
            result["stdout"] = redact_terminal_output(str(result.get("stdout") or ""))[:12_000]
            result["stderr"] = redact_terminal_output(str(result.get("stderr") or ""))[:4_000]
            if "blocks" in result:  # KAN-126: a session's per-block results; the pod is untrusted
                result["blocks"] = session_results(result.get("blocks"))
            node, arch = str(result.pop("node", "") or start.node), str(result.pop("arch", "") or "")
            if emulate:  # KAN-110: the runner saw the guest's CPU type, not the node's, and its image is the guest's build
                result["emulation"] = emulation_note(*emulate.split(" on ", 1))
            else:
                if node and arch in ("amd64", "arm64"):
                    self._node_arch[node] = arch
                if start.image_id and "@sha256:" in start.image_id:
                    self._good_image = start.image_id
            # D-349 (Phase 10): where it ran, from the pod's own status (never from the pod's report): the lab image's
            # digest, the CPU type, whether it ran under emulation. The verification record keeps the digest only.
            digest = start.image_id.split("@", 1)[1] if "@sha256:" in (start.image_id or "") else ""
            # KAN-182: and what the manager itself put in the pod's spec, which the lab attestation signs: its container
            # runtime class (None: the node's default runtime) and whether it was given a Kubernetes API token.
            pod_spec = ((job.get("spec") or {}).get("template") or {}).get("spec") or {}
            result["environment"] = {
                "image_digest": digest, "arch": arch or None, "emulated": bool(emulate),
                "runtime_class": str(pod_spec.get("runtimeClassName") or "") or None,
                "api_token": pod_spec.get("automountServiceAccountToken") is not False,
            }
            result["cleanup"] = cleanup
            result["job"] = {**job_facts, "node": start.node or None, "finished_at": datetime.now(UTC).isoformat(timespec="seconds")}
            return result, start
        except TimeoutError:
            # timed_out: no answer from the lab pod (it may still have been pulling the image). Not about the command.
            _ev(logging.WARNING, "lab_no_answer", f"lab pod {name} sent no result within {waited} s", job=name, waited_s=waited)
            return {"exit_code": 124, "stdout": "", "stderr": f"ephemeral lab job timed out after {waited}s" + (f" ({install_s}s for installs, {runner_s}s for the command)" if install_s else ""), "media_mime": None, "media_b64": None, "timed_out": True, "cleanup": cleanup}, start
        finally:
            self._pending.pop(job_id, None)
            try:
                await self.kube.delete_job(self.namespace, name)
                cleanup["job_deleted"] = True
            except Exception as e:  # best effort; ttlSecondsAfterFinished also cleans up
                cleanup["job_deleted"] = False
                log.warning(f"could not delete ephemeral lab job {name}: {e}", extra={"event": "lab_job_delete_failed", "job": name})

    @staticmethod
    def _run_env(run: dict[str, Any]) -> dict[str, str]:
        """D-274: the env the runner's log lines need: run id, purpose, run hint, what the run was given, the trace."""
        from ..lineage import lab_env
        from ..tracing import inject

        tp = inject({}).get("traceparent", "")
        return {
            "LAB_RUN_ID": str(run.get("run_id") or ""), "LAB_PURPOSE": str(run.get("purpose") or ""), "LAB_RUN_HINT": str(run.get("run_hint") or ""),
            "LAB_WHY": "; ".join(run.get("why") or []), "TRACEPARENT": tp,
            **lab_env(),  # KAN-205 (LINEAGE_EXPORT_ENABLED): BAGGAGE with the article, revision, run, stage and attempt ids
        }


    def research_job(self, job_id: str, token: str) -> Any:
        """The open research run with this id, if the token is its own (the MCP gate's lookup)."""
        job = self._research.get(job_id)
        if job is None or not token or not hmac.compare_digest(job.token, token):
            return None
        return job

    async def research(self, *, question: str, run_id: str, run_hint: str = "", traceparent: str | None = None) -> dict[str, Any]:
        """Research one question with the Claude Code CLI in a lab pod (D-232). Raises LabValidationError while the mode
        is not set up. Returns app.lab_research.shape_result. D-274: a lab.research span (the caller's traceparent as
        parent) and lab_research_started / lab_research_finished log lines with the pod's lab_run_id."""
        from ..tracing import annotate, span

        run: dict[str, Any] = {"run_id": secrets.token_hex(6), "purpose": f"a research question for flow run {run_id}" if run_id else "a research question", "run_hint": run_hint[:60], "why": []}
        token = _RUN.set(run)
        started = time.monotonic()
        try:
            with span("lab.research", {"lab.mode": "research", "lab.run_id": run["run_id"], "lab.purpose": run["purpose"]}, parent=_parent(traceparent)):
                _ev(logging.INFO, "lab_research_started", f"lab run started: {run['purpose']}", mode="research", purpose=run["purpose"], question_chars=len(question))
                out = await self._research_job(question=question, run_id=run_id, run_hint=run_hint, run=run)
                secs = round(time.monotonic() - started, 2)
                annotate({"lab.status": out.get("status"), "lab.exit_code": out.get("exit_code"), "lab.node": run.get("node"), "lab.seconds": secs, "lab.turns": out.get("turns")})
                _ev(
                    logging.INFO if out.get("status") == "answered" else logging.WARNING, "lab_research_finished",
                    f"lab research run finished: {out.get('status')} in {secs:.1f} s" + (f", {out.get('turns')} turns" if out.get("turns") else ""),
                    status=out.get("status"), exit_code=out.get("exit_code"), seconds=secs, turns=out.get("turns"), node=run.get("node"),
                )
                return out
        finally:
            _RUN.reset(token)

    async def _research_job(self, *, question: str, run_id: str, run_hint: str, run: dict[str, Any]) -> dict[str, Any]:
        from ..lab_research import ResearchJob, research_prompt, shape_result

        if self.research_template is None or self.research_tools is None:
            raise LabValidationError("the lab's research mode is not configured (SEO_LAB_RESEARCH_JOB_TEMPLATE)")
        missing = [n for n, v in (("SEO_LAB_RESEARCH_LLM_BASE_URL", self.research_llm_base_url), ("SEO_LAB_RESEARCH_MODEL", self.research_model), ("SEO_LAB_RESEARCH_MAX_TURNS", self.research_max_turns), ("SEO_LAB_RESEARCH_TIMEOUT_SECONDS", self.research_timeout_s)) if not v]
        if missing:
            raise LabValidationError(f"the lab's research mode is off until these are set: {', '.join(missing)}")
        if not run_id:
            raise LabValidationError("a research run belongs to a flow run (its web searches are recorded for it)")
        if not self.namespace or not self.callback_base_url:
            raise LabValidationError("lab namespace or callback URL is not configured")
        job_id = secrets.token_hex(6)
        hint = re.sub(r"[^a-z0-9-]", "", run_hint.lower())[:14].strip("-")
        name = f"seo-lab-research-{hint + '-' if hint else ''}{job_id}"[:57]
        run["job"] = name
        token = secrets.token_urlsafe(32)
        read: dict[str, str] = {}

        def on_source(url: str, title: str) -> None:
            read[url.split("#")[0]] = title

        job_state = ResearchJob(job_id=job_id, token=token, ctx=self.research_tools(run_id, on_source), rag=self.rag, read=read)
        loop = asyncio.get_running_loop()
        fut: asyncio.Future[dict[str, Any]] = loop.create_future()
        self._pending[job_id] = _PendingLab(token=token, future=fut)
        self._research[job_id] = job_state
        timeout = self.research_timeout_s
        job = build_lab_job(
            self.research_template,
            job_name=name,
            namespace=self.namespace,
            mode="research",
            command=research_prompt(question),
            capture="none",
            callback_url=f"{self.callback_base_url}/internal/lab/callback/{job_id}",
            callback_token=token,
            deadline_s=self.start_timeout_s + timeout + 30,
            runner_timeout_s=timeout,
            ttl_s=self.ttl_s,
            build=self.build,
            extra_env={
                "LAB_RESEARCH_MCP_URL": f"{self.callback_base_url}/internal/lab/research-mcp/{job_id}",
                "LAB_RESEARCH_MAX_TURNS": str(self.research_max_turns),
                "ANTHROPIC_BASE_URL": self.research_llm_base_url,
                "ANTHROPIC_MODEL": self.research_model,
            },
            starter=self.starter,
            run_env=self._run_env(run),
        )
        attempt_ns = time.time_ns()
        admitted = False
        try:
            try:  # D-406: research Jobs queue for the dedicated worker and are pinned to it like every Lab Job
                await self._admit()
                admitted = True
                await self._create_job(job)
            except (LabQueued, LabPlacementRefused) as e:
                return shape_result({"exit_code": 124, "timed_out": True, "stderr": f"the research run did not start: {e}"}, job_state)
            _ev(logging.INFO, "lab_job_created", f"created lab research Job {name}", job=name, image=_job_image(job))
            if (await self._wait_started(name, fut, image=_job_image(job))).state not in ("started", "unknown"):
                payload: dict[str, Any] = {"exit_code": 124, "timed_out": True, "stderr": f"the research pod did not start within {self.start_timeout_s}s"}
            else:
                try:
                    payload = await asyncio.wait_for(fut, timeout=timeout + 20)
                    try:
                        record_steps(payload.pop("steps", None), attempt_ns)
                    except Exception:  # noqa: S110 - a span never fails the run
                        pass
                except TimeoutError:
                    payload = {"exit_code": 124, "timed_out": True, "stderr": f"the research run did not answer within {timeout}s"}
            return shape_result(payload, job_state)
        finally:
            if admitted:
                self._release()
            self._pending.pop(job_id, None)
            self._research.pop(job_id, None)
            try:
                await self.kube.delete_job(self.namespace, name)
            except Exception as e:  # best effort; ttlSecondsAfterFinished also cleans up
                log.warning(f"could not delete lab research job {name}: {e}")



FAILOVER_LAYERS = ("node", "arch", "digest", "qemu")
_PULL_FAILED = ("ErrImagePull", "ImagePullBackOff", "InvalidImageName", "ErrImageNeverPull")


@dataclass
class PodStart:
    """Where a lab pod got to: started, waiting, unschedulable, pull_failed, or unknown (pods cannot be read)."""

    state: str
    node: str = ""
    image_id: str = ""
    detail: str = ""


async def _http_get(url: str) -> int:
    """GET url; the status code. In a thread: the standard library client blocks."""
    import urllib.request

    def get() -> int:
        with urllib.request.urlopen(url, timeout=3) as r:  # noqa: S310 - the in-cluster cache URL
            return int(r.status)

    return await asyncio.to_thread(get)


async def _pod_start(kube: Any, namespace: str, job_name: str) -> PodStart:
    list_pods = getattr(kube, "list_pods", None)
    if list_pods is None:
        return PodStart("unknown")
    try:
        pods = await list_pods(namespace, f"{LAB_JOB_LABEL}={job_name}")
    except Exception:
        return PodStart("unknown")
    out = PodStart("waiting")
    for pod in pods:
        node = str((pod.get("spec") or {}).get("nodeName") or "")
        status = pod.get("status") or {}
        out = PodStart("waiting", node)
        for cs in status.get("containerStatuses") or []:
            if cs.get("name") != LAB_CONTAINER:
                continue
            state = cs.get("state") or {}
            if "running" in state or "terminated" in state:
                return PodStart("started", node, str(cs.get("imageID") or ""))
            reason = str((state.get("waiting") or {}).get("reason") or "")
            if reason in _PULL_FAILED:
                return PodStart("pull_failed", node, str(cs.get("imageID") or ""), f"{reason}: {str((state.get('waiting') or {}).get('message') or '')[:150]}")
        for cond in status.get("conditions") or []:
            if cond.get("type") == "PodScheduled" and cond.get("status") == "False" and cond.get("reason") == "Unschedulable":
                return PodStart("unschedulable", node, "", str(cond.get("message") or "")[:150])
    return out


def _job_image(job: dict[str, Any]) -> str:
    """The lab container's image in a Job built by build_lab_job."""
    for c in ((job.get("spec") or {}).get("template") or {}).get("spec", {}).get("containers") or []:
        if c.get("name") == LAB_CONTAINER:
            return str(c.get("image") or "")
    return ""


def load_template_lab(path: str) -> dict[str, Any]:
    """Load a lab Job template YAML and verify it has a container named `lab`."""
    import yaml

    with open(path, encoding="utf-8") as f:
        template = yaml.safe_load(f)
    containers = template["spec"]["template"]["spec"]["containers"]
    if not any(c.get("name") == LAB_CONTAINER for c in containers):
        raise LabValidationError(f'{path}: no container named "{LAB_CONTAINER}"')
    return template


def session_results(blocks: Any) -> list[dict[str, Any]]:
    """A session run's per-block results from the lab pod (KAN-126), checked and redacted again: only known keys and
    plain values, at most one per block a draft may mark."""
    out: list[dict[str, Any]] = []
    for b in blocks[:60] if isinstance(blocks, list) else []:
        if not isinstance(b, dict) or not isinstance(b.get("block"), int):
            continue
        item: dict[str, Any] = {"block": b["block"], "exit_code": b.get("exit_code") if isinstance(b.get("exit_code"), int) else None}
        item["stdout"] = redact_terminal_output(str(b.get("stdout") or ""))[:12_000]
        item["stderr"] = redact_terminal_output(str(b.get("stderr") or ""))[:4_000]
        for k in ("background", "stopped", "timed_out"):
            if isinstance(b.get(k), bool):
                item[k] = b[k]
        for k in ("skipped", "ready"):
            if b.get(k):
                item[k] = redact_terminal_output(str(b[k]))[:300]
        if isinstance(b.get("exported"), list):
            item["exported"] = [str(x)[:60] for x in b["exported"][:20]]
        if isinstance(b.get("seconds"), (int, float)):
            item["seconds"] = b["seconds"]
        out.append(item)
    return out
