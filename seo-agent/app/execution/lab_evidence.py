"""Signed Lab evidence, attestation v3 (Phase 22, KAN-195 with KAN-182, D-408).

Attestation v2 (verification_record.attest_run) signs what one run ran, its exit codes, the sha256 of its stored output
and a few runtime facts, with one HMAC key derived from SEO_AGENT_TOKEN. The web app holds that token too, so it could
sign a record itself (lab-architecture.md finding F2), and a v2 attestation does not bind the Kubernetes Job, its
attempt, the recipe, the tools, the times, the media or the cleanup.

Evidence v3 is a second, separate statement about the same run:

- **What it binds.** The article and revision, the blocks (command digest, exit code, timeout, output digest and size),
  the execution target, the mode and the kind of environment (container, Kubernetes, GUI, emulation, live read), the
  Job's name, UID and attempt, the node it ran on, the image and recipe digests, the OS, the tool versions from the
  lab's own tool list, the times (created, finished, signed, expires), the media checksums and the cleanup.
- **Who signs, with what.** The Lab Manager (this seo-agent process), never a Lab Pod. The root key is
  SEO_LAB_EVIDENCE_KEY, a secret only the seo-agent Deployment holds (not the web app, not flow-run pods, never a Lab
  Job: `job_env_has_no_key` is checked by a test). Each run is signed with its own key, derived from the root and the
  run's identity (`run_key`: target, Job UID, attempt), so a key never signs two runs.
- **Countersigning.** The web app cannot check an HMAC it has no key for. At ingestion it asks the Lab Manager
  (`verify_envelope`, POST /internal/lab/evidence/verify, agent token) whether the lab signature is genuine, then runs
  its own checks (subject, freshness, replay, media) and countersigns with a key only it holds
  (moks-cms src/lib/lab/evidence.ts). A reader's "signed" pass needs both: neither side alone can make one.
- **Validated before signing.** `validate_run` checks the run against the facts the Lab Manager saw itself (the Job it
  created and the API server's answer, the pod's status, its own clock) and against limits (output size, media size and
  type, secrets left in output). A run that fails gets no evidence; the reason is kept (`evidence_rejected`).

Nothing here changes a v1 or v2 attestation: readers of those keep working unchanged. Without SEO_LAB_EVIDENCE_KEY no
evidence is written (the rollback: unset the key; readers keep showing v2 levels).

Standard library only.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
import os
import re
from collections.abc import Mapping
from datetime import UTC, datetime, timedelta
from typing import Any

from .verification_record import EVIDENCE_MAX_AGE_DAYS, SCHEMA, command_digest, digest_only, output_digest, record_output

EVIDENCE_VERSION = 3
_ROOT_CONTEXT = b"moks-cms/lab-evidence v3"
KEY_ENV = "SEO_LAB_EVIDENCE_KEY"
# The logical execution target a run counts for when it ran on one of these nodes (Phase 19/20 name the target and
# route to it). A run elsewhere is recorded as target "cluster" and is never described as a run on linux-lab.
TARGET_ENV = "SEO_LAB_TARGET_NAME"
TARGET_NODES_ENV = "SEO_LAB_TARGET_NODES"
REQUIRE_TARGET_ENV = "SEO_LAB_EVIDENCE_REQUIRE_TARGET"
DEFAULT_TARGET = "linux-lab"
UNASSIGNED_TARGET = "cluster"

# Limits on what a run may hand in for signing. The manager already caps stdout at 12 000 and stderr at 4 000
# characters (lab.py); a run past them was not capped and is refused.
STDOUT_LIMIT = 12_000
STDERR_LIMIT = 4_000
MEDIA_MAX_BYTES = 10_000_000
MEDIA_TYPES = frozenset({"image/png", "image/gif", "image/webp", "video/webm", "video/mp4"})
# A Job runs for minutes; anything over a day is not a clock this manager kept.
MAX_RUN_SECONDS = 24 * 3600

# Why a run got no evidence. A fixed set: the metric's reason label and the admin page's words.
REJECT_REASONS = (
    "not started",
    "no job identity",
    "no image digest",
    "outside the lab target",
    "times out of order",
    "output over the limit",
    "secret left in output",
    "media over the limit",
    "media type not allowed",
    "media unreadable",
)

# Secrets that must never survive into stored output (the manager already redacted; this is the check, not the fix).
_SECRET_LEFT_RE = re.compile(
    r"-----BEGIN [A-Z ]*PRIVATE KEY-----"
    r"|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b"
    r"|\bgh[pousr]_[A-Za-z0-9]{30,}\b"
    r"|\bgithub_pat_[A-Za-z0-9_]{30,}\b"
    r"|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}"
    r"|\b(?:Bearer)\s+[A-Za-z0-9._~+/=-]{20,}"
)
_BLOCK_LINE_RE = re.compile(r"^[ \t]*#[ \t]*lab:block=(\d+)[ \t]*$", re.M)


def canonical(value: Any) -> bytes:
    """The bytes every v3 signature covers: JSON with sorted keys, no spaces, UTF-8 (moks-cms canonicalRecordJson)."""
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()


def root_key(env: Mapping[str, str] | None = None) -> bytes:
    """The evidence root key from SEO_LAB_EVIDENCE_KEY (at least 32 characters), b"" without one: then no evidence."""
    raw = (env if env is not None else os.environ).get(KEY_ENV, "")
    if len(raw) < 32:
        return b""
    return hmac.new(raw.encode(), _ROOT_CONTEXT, hashlib.sha256).digest()


def run_key(root: bytes, kid: Mapping[str, Any]) -> bytes:
    """The run's own signing key: HMAC of the root over the run's identity (target, Job UID, attempt)."""
    ident = {"target": str(kid.get("target") or ""), "job_uid": str(kid.get("job_uid") or ""), "attempt": int(kid.get("attempt") or 0)}
    return hmac.new(root, b"run\0" + canonical(ident), hashlib.sha256).digest()


def target_of(node: str, env: Mapping[str, str] | None = None) -> str:
    """The logical target a node belongs to: SEO_LAB_TARGET_NAME (default linux-lab) for a node on SEO_LAB_TARGET_NODES,
    else "cluster". With no node list configured nothing counts as the lab target."""
    e = env if env is not None else os.environ
    nodes = {n.strip() for n in str(e.get(TARGET_NODES_ENV, "")).split(",") if n.strip()}
    return (str(e.get(TARGET_ENV, "")).strip() or DEFAULT_TARGET) if node and node in nodes else UNASSIGNED_TARGET


def kind_of(mode: str, result: Mapping[str, Any]) -> str:
    """The kind of environment, from what the manager saw: live-read (k3s-ro), emulation (another CPU type under qemu,
    or a service emulator answered), kubernetes (its own temporary cluster), gui (a display session), else container.
    The page words each differently: an emulated service is never described as the real one."""
    env: Mapping[str, Any] = result["environment"] if isinstance(result.get("environment"), Mapping) else {}
    if mode == "k3s-ro":
        return "live-read"
    if env.get("emulated") or [e for e in result.get("emulators") or [] if e != "browser"]:
        return "emulation"
    if result.get("cluster") == "vcluster" or isinstance(result.get("vcluster"), Mapping):
        return "kubernetes"
    if result.get("display") or result.get("gui"):
        return "gui"
    return "container"


def _iso(dt: datetime) -> str:
    return dt.astimezone(UTC).isoformat(timespec="seconds")


def _parse(at: Any) -> datetime | None:
    try:
        d = datetime.fromisoformat(str(at))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=UTC)


def media_items(result: Mapping[str, Any]) -> tuple[list[dict[str, Any]], str | None]:
    """The run's captures as (sha256, mime, bytes, redaction) items, and a reject reason when one is unusable. The lab
    cannot prove a picture is free of secrets, so redaction is "unchecked": the CMS shows such media to staff only."""
    raw = result.get("media_b64")
    if not raw:
        return [], None
    mime = str(result.get("media_mime") or "")
    if mime not in MEDIA_TYPES:
        return [], "media type not allowed"
    try:
        data = base64.b64decode(str(raw), validate=True)
    except (binascii.Error, ValueError):
        return [], "media unreadable"
    if not data:
        return [], "media unreadable"
    if len(data) > MEDIA_MAX_BYTES:
        return [], "media over the limit"
    return [{"sha256": hashlib.sha256(data).hexdigest(), "mime": mime, "bytes": len(data), "redaction": "unchecked"}], None


def validate_run(result: Mapping[str, Any], *, now: datetime, env: Mapping[str, str] | None = None) -> str | None:
    """Why this run may not be signed (one of REJECT_REASONS), or None. Every check uses what the manager saw itself:
    the Job it created and the API server's UID for it, the pod's status, its own clock and the caps it applied."""
    e = env if env is not None else os.environ
    if result.get("not_started"):
        return "not started"
    job: Mapping[str, Any] = result["job"] if isinstance(result.get("job"), Mapping) else {}
    if not str(job.get("uid") or "") or not str(job.get("name") or ""):
        return "no job identity"
    environment: Mapping[str, Any] = result["environment"] if isinstance(result.get("environment"), Mapping) else {}
    if not digest_only(str(environment.get("image_digest") or "")):
        return "no image digest"
    if str(e.get(REQUIRE_TARGET_ENV, "")).strip() in ("1", "true", "yes") and target_of(str(job.get("node") or ""), e) == UNASSIGNED_TARGET:
        return "outside the lab target"
    created, finished = _parse(job.get("created_at")), _parse(job.get("finished_at"))
    if created is None or finished is None or finished < created or finished > now + timedelta(minutes=5) or (finished - created).total_seconds() > MAX_RUN_SECONDS:
        return "times out of order"
    outs = [(result.get("stdout"), result.get("stderr"))] + [(b.get("stdout"), b.get("stderr")) for b in result.get("blocks") or [] if isinstance(b, Mapping)]
    for out, err in outs:
        if len(str(out or "")) > STDOUT_LIMIT or len(str(err or "")) > STDERR_LIMIT:
            return "output over the limit"
        if _SECRET_LEFT_RE.search(record_output(out, err)):
            return "secret left in output"
    return media_items(result)[1]


def _items(command: str, attest: str, result: Mapping[str, Any]) -> list[dict[str, Any]]:
    """One item per block (a session) or one for the run: what attest_run signs, plus the stored output's size."""
    timed_out = bool(result.get("timed_out"))
    marks = list(_BLOCK_LINE_RE.finditer(command))
    out: list[dict[str, Any]] = []
    if marks:
        per = {b.get("block"): b for b in result.get("blocks") or [] if isinstance(b, Mapping) and isinstance(b.get("block"), int)}
        for i, m in enumerate(marks):
            n = int(m.group(1))
            code = command[m.end() : marks[i + 1].start() if i + 1 < len(marks) else len(command)]
            b = per.get(n) or {}
            rc = b.get("exit_code")
            stored = record_output(b.get("stdout"), b.get("stderr"))
            out.append({
                "block": n, "command_sha256": command_digest(code), "exit_code": rc if isinstance(rc, int) and not isinstance(rc, bool) else None,
                "timed_out": bool(b.get("timed_out")) or timed_out, "output_sha256": output_digest(stored), "output_chars": len(stored),
            })
        return out
    rc = result.get("exit_code")
    ran = attest if attest.strip() and attest.strip() in command else command
    stored = record_output(result.get("stdout"), result.get("stderr"))
    return [{
        "block": None, "command_sha256": command_digest(ran), "exit_code": rc if isinstance(rc, int) and not isinstance(rc, bool) else None,
        "timed_out": timed_out, "output_sha256": output_digest(stored), "output_chars": len(stored),
    }]


def build_envelope(
    *, mode: str, command: str, attest: str, result: Mapping[str, Any], subject: Mapping[str, Any] | None, tools: Mapping[str, str] | None,
    now: datetime, env: Mapping[str, str] | None = None, max_age_days: int = EVIDENCE_MAX_AGE_DAYS,
) -> dict[str, Any]:
    """The unsigned v3 body for a run that passed `validate_run`. Times are ISO with offset; sizes and durations are
    integers (no floats, so both languages serialize the body the same way)."""
    job: Mapping[str, Any] = result["job"] if isinstance(result.get("job"), Mapping) else {}
    environment: Mapping[str, Any] = result["environment"] if isinstance(result.get("environment"), Mapping) else {}
    cleanup: Mapping[str, Any] = result["cleanup"] if isinstance(result.get("cleanup"), Mapping) else {}
    recipe: Mapping[str, Any] = result["recipe"] if isinstance(result.get("recipe"), Mapping) else {}
    node = str(job.get("node") or "")
    target = target_of(node, env)
    attempt = 1 + len(result.get("failover_tried") or [])
    created, finished = _parse(job.get("created_at")), _parse(job.get("finished_at"))
    subj = {k: (str(subject.get(k))[:80] if subject.get(k) else None) for k in ("article_id", "revision_id")} if isinstance(subject, Mapping) else {"article_id": None, "revision_id": None}
    media, _ = media_items(result)
    return {
        "v": EVIDENCE_VERSION,
        "record_schema": SCHEMA,
        "kid": {"scheme": "run-hmac-sha256", "target": target, "job_uid": str(job.get("uid")), "attempt": attempt},
        "subject": subj,
        "target": target,
        "mode": mode,
        "kind": kind_of(mode, result),
        "job": {"name": str(job.get("name") or ""), "uid": str(job.get("uid") or ""), "attempt": attempt, "node": node or None},
        "image_digest": digest_only(str(environment.get("image_digest") or "")),
        "recipe_digest": digest_only(str(recipe.get("digest") or "")),
        "os": "linux",
        "arch": str(environment.get("arch") or "") or None,
        "emulated": bool(environment.get("emulated")),
        "emulators": sorted({str(x) for x in result.get("emulators") or [] if str(x) != "browser"}),
        "runtime_class": str(environment.get("runtime_class") or "") or None,
        "api_token": environment.get("api_token") if isinstance(environment.get("api_token"), bool) else None,
        "tools": {str(k): str(v) for k, v in sorted((tools or {}).items()) if str(v).strip()},
        "times": {
            "created_at": _iso(created) if created else None,
            "finished_at": _iso(finished) if finished else None,
            "duration_ms": int(((finished - created).total_seconds()) * 1000) if created and finished else None,
            "signed_at": _iso(now),
            "expires_at": _iso(now + timedelta(days=max_age_days)),
        },
        "items": _items(command, attest, result),
        "media": media,
        "cleanup": {"job_deleted": cleanup.get("job_deleted") if isinstance(cleanup.get("job_deleted"), bool) else None},
    }


def sign_envelope(root: bytes, body: Mapping[str, Any]) -> dict[str, Any]:
    """The body with `lab_sig`, the HMAC of its canonical JSON under the run's own key."""
    return {**body, "lab_sig": hmac.new(run_key(root, body.get("kid") or {}), canonical(dict(body)), hashlib.sha256).hexdigest()}


def verify_envelope(root: bytes, envelope: Any) -> tuple[bool, str]:
    """Whether a v3 envelope carries this Lab Manager's signature: (True, "") or (False, reason). Constant-time compare."""
    if not root:
        return False, "no evidence key"
    if not isinstance(envelope, Mapping) or envelope.get("v") != EVIDENCE_VERSION:
        return False, "not v3 evidence"
    sig = envelope.get("lab_sig")
    if not isinstance(sig, str) or not re.fullmatch(r"[0-9a-f]{64}", sig):
        return False, "no signature"
    kid = envelope.get("kid")
    if not isinstance(kid, Mapping) or kid.get("scheme") != "run-hmac-sha256" or not kid.get("job_uid") or kid.get("target") != envelope.get("target"):
        return False, "no key id"
    job = envelope.get("job")
    if not isinstance(job, Mapping) or job.get("uid") != kid.get("job_uid") or job.get("attempt") != kid.get("attempt"):
        return False, "key id does not match the job"
    body = {k: v for k, v in envelope.items() if k != "lab_sig"}
    want = hmac.new(run_key(root, kid), canonical(body), hashlib.sha256).hexdigest()
    return (True, "") if hmac.compare_digest(want, sig) else (False, "signature does not match")


def evidence_for_run(
    *, mode: str, command: str, attest: str, result: Mapping[str, Any], subject: Mapping[str, Any] | None, tools: Mapping[str, str] | None = None,
    env: Mapping[str, str] | None = None, now: datetime | None = None,
) -> tuple[dict[str, Any] | None, str | None]:
    """(signed envelope, None), (None, reject reason) or (None, None) when evidence is off (no key)."""
    root = root_key(env)
    if not root:
        return None, None
    at = now or datetime.now(UTC)
    why = validate_run(result, now=at, env=env)
    if why:
        return None, why
    return sign_envelope(root, build_envelope(mode=mode, command=command, attest=attest, result=result, subject=subject, tools=tools, now=at, env=env)), None


def job_env_has_no_key(job: Mapping[str, Any], env: Mapping[str, str] | None = None) -> bool:
    """True when nothing in a Lab Job's spec carries the evidence key or the agent token (values or names)."""
    e = env if env is not None else os.environ
    secrets_ = [v for v in (e.get(KEY_ENV, ""), e.get("SEO_AGENT_TOKEN", "")) if v]
    text = json.dumps(job, default=str)
    return KEY_ENV not in text and "SEO_AGENT_TOKEN" not in text and not any(s in text for s in secrets_)
