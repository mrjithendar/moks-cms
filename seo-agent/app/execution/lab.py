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
import hashlib
import hmac
import logging
import re
import secrets
import shlex
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Literal

from ..tools import redact

if TYPE_CHECKING:
    from .kube import Kube

MANAGED_BY = "app.kubernetes.io/managed-by"
MANAGER = "seo-agent-manager"

log = logging.getLogger("seo_agent.lab")

LabMode = Literal["sandbox", "k3s-ro"]
CaptureMode = Literal["none", "png", "gif"]

LAB_CONTAINER = "lab"
LAB_ROLE_LABEL = "seo-agent/lab-mode"
LAB_JOB_LABEL = "seo-agent/lab-job"

_LAB_RUN_TOKEN_CONTEXT = b"seo-agent/internal/lab/run v1"


class LabUnavailable(Exception):
    """The lab ran nothing: it refused the token, is not configured, is down or did not answer. Not about a command."""


class LabCommandRefused(Exception):
    """The lab will not run this one command (HTTP 422: it fails the mode's safety rules)."""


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
_STRIP_ATTRS_RE = re.compile(r'\s+(?:verify|capture)\s*=\s*"[^"]*"')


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


def extract_verifiable_blocks(body_mdx: str, *, max_commands: int = 5, max_gifs: int = 2) -> list[VerifiableBlock]:
    """Find fenced code blocks tagged with `verify="sandbox"|"k3s-ro"` (capped by max_commands and max_gifs)."""
    out: list[VerifiableBlock] = []
    gifs = 0
    for m in _VERIFY_FENCE_RE.finditer(body_mdx or ""):
        attrs = m.group("attrs") or ""
        vm = _ATTR_VERIFY_RE.search(attrs)
        if not vm:
            continue
        if len(out) >= max_commands:
            break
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
        out.append(VerifiableBlock(index=len(out) + 1, lang=m.group("lang") or "bash", mode=mode, capture=capture, command=cmd, full_match=m.group(0)))
    return out


def strip_verify_fence_attrs(body_mdx: str) -> str:
    """Remove custom `verify="..."` and `capture="..."` attributes from code fences so rendered MDX stays clean."""
    def _clean(m: re.Match[str]) -> str:
        attrs = _STRIP_ATTRS_RE.sub("", m.group("attrs") or "")
        return f"{m.group('indent')}{m.group('fence')}{m.group('lang')}{attrs}\n{m.group('code')}{m.group('indent')}{m.group('fence')}"

    return _VERIFY_FENCE_RE.sub(_clean, body_mdx or "")


def build_lab_job(
    template: dict[str, Any],
    *,
    job_name: str,
    namespace: str,
    mode: LabMode,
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
    runner_timeout_s: int | None = None,
) -> dict[str, Any]:
    """Build a single-shot ephemeral Kubernetes Job in `namespace` (`jithendar`) for one lab verification."""
    job = copy.deepcopy(template)
    labels = {MANAGED_BY: MANAGER, LAB_ROLE_LABEL: mode, LAB_JOB_LABEL: job_name}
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
    # Sandbox pods NEVER get a Kubernetes API token. k3s-ro pods mount the read-only SA token from the template.
    if mode == "sandbox":
        pod_spec["automountServiceAccountToken"] = False
    for c in pod_spec.get("containers") or []:
        if c.get("name") != LAB_CONTAINER:
            continue
        if "image" in c:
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
        c["env"] = list(env_map.values())
    return job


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
    ):
        self.kube = kube
        self.namespace = namespace
        self.sandbox_template = load_template_lab(sandbox_template_path) if sandbox_template_path else None
        self.k3s_ro_template = load_template_lab(k3s_ro_template_path) if k3s_ro_template_path else None
        self.callback_base_url = callback_base_url.rstrip("/")
        self.timeout_s = timeout_s
        self.ttl_s = ttl_s
        self.build = build
        self.start_timeout_s = start_timeout_s or timeout_s  # 0 = the same as the command's time
        self.tool_cache_url = tool_cache_url
        self.install_attempts = install_attempts
        self.install_wait_s = install_wait_s
        self._pending: dict[str, _PendingLab] = {}

    async def _wait_started(self, job_name: str, fut: asyncio.Future[dict[str, Any]], poll_s: float = 1.0) -> bool:
        """Wait until the lab container starts (or the answer already came), at most start_timeout_s."""
        loop = asyncio.get_running_loop()
        end = loop.time() + self.start_timeout_s
        while not fut.done():
            started = await _container_started(self.kube, self.namespace, job_name)
            if started is None or started:
                return True
            left = end - loop.time()
            if left <= 0:
                return False
            await asyncio.wait({fut}, timeout=min(poll_s, left))
        return True

    def submit_callback(self, job_id: str, token: str, payload: dict[str, Any]) -> bool:
        pending = self._pending.get(job_id)
        if pending is None or not hmac.compare_digest(pending.token, token):
            return False
        if not pending.future.done():
            pending.future.set_result(payload)
        return True

    async def run(self, *, mode: LabMode, command: str, capture: CaptureMode = "none", run_hint: str = "") -> dict[str, Any]:
        if mode == "k3s-ro":
            validate_k3s_ro_command(command)
            template = self.k3s_ro_template
        else:
            template = self.sandbox_template
        if template is None:
            raise LabValidationError(f"lab template for mode {mode!r} is not configured")
        if not self.namespace or not self.callback_base_url:
            raise LabValidationError("lab namespace or callback URL is not configured")

        job_id = secrets.token_hex(6)
        hint = re.sub(r"[^a-z0-9-]", "", run_hint.lower())[:18].strip("-")
        name = f"seo-lab-{hint + '-' if hint else ''}{job_id}"[:57]
        token = secrets.token_urlsafe(32)
        loop = asyncio.get_running_loop()
        fut: asyncio.Future[dict[str, Any]] = loop.create_future()
        self._pending[job_id] = _PendingLab(token=token, future=fut)

        job = build_lab_job(
            template,
            job_name=name,
            namespace=self.namespace,
            mode=mode,
            command=command,
            capture=capture,
            callback_url=f"{self.callback_base_url}/internal/lab/callback/{job_id}",
            callback_token=token,
            deadline_s=self.start_timeout_s + self.timeout_s + 15,  # the Job's own clock includes the image pull
            runner_timeout_s=self.timeout_s + 5,
            ttl_s=self.ttl_s,
            build=self.build,
            tool_cache_url=self.tool_cache_url,
            install_attempts=self.install_attempts,
            install_wait_s=self.install_wait_s,
        )
        try:
            await self.kube.create_job(self.namespace, job)
            # The command's time starts when the lab container does, not while the node pulls a new lab image (a
            # 636 MB image took 97 s, so every first run on a node timed out at 45 s: KAN-92).
            if not await self._wait_started(name, fut):
                return {
                    "exit_code": 124, "stdout": "", "media_mime": None, "media_b64": None, "timed_out": True, "not_started": True,
                    "stderr": f"ephemeral lab pod did not start within {self.start_timeout_s}s (pulling the lab image?)",
                }
            result = await asyncio.wait_for(fut, timeout=self.timeout_s)
            # Re-redact defensively on the manager side before returning to the flow runner.
            result["stdout"] = redact_terminal_output(str(result.get("stdout") or ""))[:12_000]
            result["stderr"] = redact_terminal_output(str(result.get("stderr") or ""))[:4_000]
            return result
        except TimeoutError:
            # timed_out: no answer from the lab pod (it may still have been pulling the image). Not about the command.
            return {"exit_code": 124, "stdout": "", "stderr": f"ephemeral lab job timed out after {self.timeout_s}s", "media_mime": None, "media_b64": None, "timed_out": True}
        finally:
            self._pending.pop(job_id, None)
            try:
                await self.kube.delete_job(self.namespace, name)
            except Exception as e:  # best effort; ttlSecondsAfterFinished also cleans up
                log.warning(f"could not delete ephemeral lab job {name}: {e}")


async def _container_started(kube: Any, namespace: str, job_name: str) -> bool | None:
    """Whether the Job's lab container is running or has run. None when the pods cannot be read (then the command's
    time starts at once, as before)."""
    list_pods = getattr(kube, "list_pods", None)
    if list_pods is None:
        return None
    try:
        pods = await list_pods(namespace, f"{LAB_JOB_LABEL}={job_name}")
    except Exception:
        return None
    for pod in pods:
        for cs in (pod.get("status") or {}).get("containerStatuses") or []:
            state = cs.get("state") or {}
            if cs.get("name") == LAB_CONTAINER and ("running" in state or "terminated" in state):
                return True
    return False


def load_template_lab(path: str) -> dict[str, Any]:
    """Load a lab Job template YAML and verify it has a container named `lab`."""
    import yaml

    with open(path, encoding="utf-8") as f:
        template = yaml.safe_load(f)
    containers = template["spec"]["template"]["spec"]["containers"]
    if not any(c.get("name") == LAB_CONTAINER for c in containers):
        raise LabValidationError(f'{path}: no container named "{LAB_CONTAINER}"')
    return template
