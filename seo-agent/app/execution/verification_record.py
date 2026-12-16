"""One verification record per tested code example (Phase 10, D-349).

The lab already keeps, for every marked block of a draft, a recording (`lab_evidence`, D-202) and a transcript entry
(`lab_transcript`, KAN-127). Neither says, in one place and in fixed words, what an editor or a reader needs to trust a
tested example: which article and revision it belongs to, what kind of example it is, where it ran (image digest, CPU,
tool versions), what was expected and what happened, how long it took, when, with a checksum over all of it, and one
outcome from a closed set.

This module builds that record. It is deterministic and calls no model.

**Outcomes.** Exactly seven, and only one of them is a pass:

- `passed`: the trusted collector (the lab manager, or the local demo runner) saw the block run and exit as its
  markers expect; no lab trouble.
- `failed`: the block ran and did not do what it should (wrong exit code, output that misses its expected output).
- `skipped`: the block was not run on purpose (`lab="skip"`, or an earlier block of its session failed).
- `unsupported`: the lab will not or cannot run this kind of command (a daemon, cloud keys, remote hosts, a refused
  command, a write outside the lab's folder, a syntax check for a language the lab cannot check).
- `environment_unavailable`: the lab could not run it this time (a missing tool, an emulator that did not start, no
  pod, no answer, the lab down).
- `evidence_expired`: it passed once, but longer ago than the evidence's allowed age (`expire()`).
- `needs_human_verification`: the lab ran something but it does not prove the example (a syntax check only, its own
  timeout, a hidden setup that failed, a working folder it could not make).

A record is `passed` only when the collector reported an exit code that its markers accept and the transcript says
the block passed. A record built with anything less is never a pass (`classify` enforces it; a test covers it).

**Sanitizing.** Output and commands are redacted again here (secrets, e-mail addresses, JWTs, bearer tokens, private
IPs), and cluster-internal names are replaced: Kubernetes service host names, lab Job names, Deployment pod names,
AWS-style node names (`ip-10-0-1-2`), internal host names (`*.internal`, `*.local`, `*.lan`, `*.corp`), IP addresses
(public too), `password=`-style values, scratch paths and the lab's run token. Arbitrary node and pod names have no
fixed shape, so the reader's page (moks-cms verification-summary.ts) shows no output at all for a `k3s-ro` block, which
reads the site's own cluster. The record keeps the image digest (a content hash, not a location) and drops
the registry path.

Standard library plus the lab's own redaction; the demo script imports it too.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import re
from collections.abc import Iterable, Mapping
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from .evidence import STDERR_MAX, STDOUT_MAX
from .lab import redact_terminal_output

# 2 (KAN-182): records built since the lab signs attestation v2 (output digest, runtime facts, subject). Readers accept 1.
SCHEMA = 2

Outcome = Literal["passed", "failed", "skipped", "unsupported", "environment_unavailable", "evidence_expired", "needs_human_verification"]
OUTCOMES: tuple[Outcome, ...] = ("passed", "failed", "skipped", "unsupported", "environment_unavailable", "evidence_expired", "needs_human_verification")
# What a failure to verify means for a reader, in words; never shown for a pass.
NOT_PASSED: frozenset[str] = frozenset(OUTCOMES) - {"passed"}

Category = Literal["shell", "python", "kubernetes", "helm", "terraform", "docker", "postgresql", "api", "browser", "configuration"]
CATEGORIES: tuple[Category, ...] = ("shell", "python", "kubernetes", "helm", "terraform", "docker", "postgresql", "api", "browser", "configuration")

# How much output a record keeps: the reader sees an excerpt, the editor has the full recording (lab_evidence).
OUTPUT_MAX = 4_000
COMMAND_MAX = 8_000
# Evidence older than this is `evidence_expired` (the weekly re-verification, D-291, keeps live posts well inside it).
EVIDENCE_MAX_AGE_DAYS = 30

# The collectors whose results a record may trust. A record from anything else is never a pass.
TRUSTED_COLLECTORS = frozenset({"lab-manager", "local-demo"})

_LANG_CATEGORY: dict[str, Category] = {
    "python": "python", "py": "python", "python3": "python",
    "hcl": "terraform", "terraform": "terraform", "tf": "terraform",
    "dockerfile": "docker", "docker": "docker",
    "sql": "postgresql", "psql": "postgresql", "postgresql": "postgresql", "pgsql": "postgresql",
    "yaml": "configuration", "yml": "configuration", "json": "configuration", "toml": "configuration", "ini": "configuration",
    "http": "api", "rest": "api",
}
# First matching command decides; order matters (helm before kubernetes: `helm template | kubectl apply`).
_COMMAND_CATEGORY: tuple[tuple[re.Pattern[str], Category], ...] = (
    (re.compile(r"\b(?:playwright|chromium|LAB_BROWSER_WS)\b"), "browser"),
    (re.compile(r"(?m)^\s*(?:\S+/)?(?:pg_dump|pg_restore|pg_basebackup|pg_ctl|initdb|psql|createdb|dropdb|pg_verifybackup)\b|\b(?:pg_dump|pg_restore|psql|initdb)\s"), "postgresql"),
    (re.compile(r"\bhelm\s"), "helm"),
    (re.compile(r"\b(?:kubectl|kustomize|kind|k3d|vcluster)\s"), "kubernetes"),
    (re.compile(r"\b(?:terraform|tofu)\s"), "terraform"),
    (re.compile(r"\b(?:docker|buildctl|podman)\s"), "docker"),
    (re.compile(r"\b(?:curl|http|httpie|wget)\s+(?:-\S+\s+)*['\"]?https?://"), "api"),
    (re.compile(r"(?m)^\s*python3?\s"), "python"),
    (re.compile(r"\b(?:yq|jq|yamllint|xmlstarlet)\s"), "configuration"),
)

_SVC_HOST_RE = re.compile(r"\b[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*\.svc(\.cluster\.local)?\b", re.I)
_LAB_JOB_RE = re.compile(r"\bseo-lab-[a-z0-9-]+\b", re.I)
_SCRATCH_RE = re.compile(r"(?<![\w/])/(?:scratch|srv/lab-scratch|lab-scratch|var/lab)/[^\s'\"]*")
_TMP_RUN_RE = re.compile(r"(?<![\w/])/tmp/(?:lab|pytest|moks-lab)[^\s'\"]*")
_TOKEN_ENV_RE = re.compile(r"\b(LAB_CALLBACK_TOKEN|LAB_CALLBACK_URL|KUBECONFIG|LAB_RUN_ID)=\S+")
_DIGEST_RE = re.compile(r"sha256:[0-9a-f]{64}")
_SECRET_KV_RE = re.compile(r"\b((?:[a-z][a-z0-9_]*)?(?:token|secret|password|passwd|pwd|api_key|apikey))\s*([=:])\s*\S+", re.I)
_INTERNAL_HOST_RE = re.compile(r"\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:internal|local|localdomain|lan|corp|intranet|home\.arpa)\b", re.I)
_AWS_NODE_RE = re.compile(r"\bip-\d{1,3}-\d{1,3}-\d{1,3}-\d{1,3}\b", re.I)
_IPV4_RE = re.compile(r"(?<![\w.])(?!127\.|0\.0\.0\.0)(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}(?::\d{1,5})?(?![\w.])")
# Full (three colons or more) or compressed (`::`) IPv6; a clock time like 12:34:56 has two colons and is kept.
_IPV6_RE = re.compile(r"(?<![\w:])(?:(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:){1,6}(?::[0-9a-f]{1,4}){1,6})(?![\w:])", re.I)
_POD_RE = re.compile(r"\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?-[a-z0-9]{9,10}-[a-z0-9]{5}\b")


def sanitize(text: str, *, limit: int = OUTPUT_MAX, infra: bool = True) -> str:
    """`text` safe to keep in a record and to show a reader: the lab's redaction (secrets, e-mail, JWT, bearer tokens,
    private IPs), then cluster-internal names and paths, capped at `limit` characters (cut text ends in "…").

    `infra=False` for an article's own command: it is public already, and it must stay as the article shows it so the
    page can match it, so addresses and host names in it are kept (secrets and lab paths are still removed)."""
    s = redact_terminal_output(str(text or ""))
    s = _TOKEN_ENV_RE.sub(lambda m: f"{m.group(1)}=[redacted]", s)
    s = _SECRET_KV_RE.sub(lambda m: f"{m.group(1)}{m.group(2)}[redacted]", s)
    s = _SVC_HOST_RE.sub("<cluster-service>", s)
    if infra:
        s = _INTERNAL_HOST_RE.sub("<internal-host>", s)
        s = _AWS_NODE_RE.sub("<node>", s)
        s = _IPV4_RE.sub("<address>", s)
        s = _IPV6_RE.sub("<address>", s)
        s = _POD_RE.sub("<pod>", s)
    s = _LAB_JOB_RE.sub("<lab-run>", s)
    s = _SCRATCH_RE.sub("<lab-workdir>", s)
    s = _TMP_RUN_RE.sub("<lab-workdir>", s)
    if len(s) > limit:
        s = s[: limit - 1] + "…"
    return s


def digest_only(image_id: str) -> str | None:
    """`sha256:…` from an image reference or a pod's imageID (`ghcr.io/x/y@sha256:…`); None when there is none."""
    m = _DIGEST_RE.search(str(image_id or ""))
    return m.group(0) if m else None


def category_of(lang: str, command: str) -> Category:
    """The kind of example a block is, from its fence language and then the commands it runs; `shell` otherwise."""
    by_lang = _LANG_CATEGORY.get((lang or "").strip().lower())
    if by_lang:
        return by_lang
    for rx, cat in _COMMAND_CATEGORY:
        if rx.search(command or ""):
            return cat
    return "shell"


def block_id(block: int, command: str) -> str:
    """A stable identifier for a code block: its place in the revision and a hash of its text (`b3-1a2b3c4d`)."""
    return f"b{int(block)}-{hashlib.sha256((command or '').strip().encode()).hexdigest()[:8]}"


def classify(*, transcript_outcome: str | None, lab_class: str | None, exit_status: int | None, exit_ok: bool, collector: str) -> tuple[Outcome, str]:
    """The record's outcome and a short reason, from what the flow knew about the block.

    `transcript_outcome`: the block's KAN-127 transcript outcome (passed, failed, output_mismatch, syntax_checked,
    skipped, not_verified, not_run). `lab_class`: what the flow decided when the block did not pass (one of OUTCOMES,
    or None). `exit_ok`: the block's markers accept `exit_status`. A pass needs all of: a trusted collector, an exit
    status, `exit_ok`, the transcript's `passed` and no other class."""
    t = (transcript_outcome or "").strip()
    # Only the transcript's own `passed` can make a pass: a class of `passed` says nothing more, so it is dropped.
    cls = lab_class if lab_class in OUTCOMES and lab_class != "passed" else None
    if t == "passed" and cls is None:
        if collector not in TRUSTED_COLLECTORS:
            return "needs_human_verification", f"the result came from {collector or 'an unknown source'}, not a trusted collector"
        if exit_status is None or not exit_ok:
            return "needs_human_verification", "no exit status the block's markers accept was recorded"
        return "passed", "ran and exited as expected"
    if t == "output_mismatch":
        return "failed", "ran, but printed something other than its expected output"
    if t == "failed":
        return "failed", f"exited {exit_status}" if exit_status is not None else "failed"
    if t == "syntax_checked":
        return "needs_human_verification", "syntax checked only; the block was not run"
    if cls is not None:
        return cls, {
            "skipped": "not run",
            "unsupported": "the lab cannot run this kind of command",
            "environment_unavailable": "the lab could not run it this time",
            "needs_human_verification": "the lab's run does not prove this example",
            "failed": "failed",
            "evidence_expired": "the evidence is too old",
            "passed": "",
        }[cls]
    if t == "skipped":
        return "skipped", "not run (lab=\"skip\")"
    return "environment_unavailable", "the lab did not run it"


# Lab attestation (Phase 15 review follow-up): the checksum above is unkeyed, so anyone who can store a record can
# compute it. A pass shown to readers needs the lab manager's own signature over what it ran.
#
# Version 1 signed the mode, the time and, per item, the command digest, exit code and timeout. Version 2 (KAN-182)
# adds, per item, the SHA-256 of the output exactly as the record keeps it (`record_output`), and for the run the
# runtime facts the lab manager saw itself (`runtime_facts`: image digest, CPU type, emulation, runtime class, whether
# the pod had a Kubernetes API token, its own throwaway cluster, whether its Job was deleted), what the run was for
# (`subject`: the article and the draft revision the flow named) and the record schema. The reader's page
# (moks-cms verification-summary.ts) accepts both: v2 as a full attestation, v1 as a partial one (its output and where
# it ran are not signed, so the page claims neither).
ATTESTATION_VERSION = 2
ATTESTATION_VERSIONS = (1, 2)
_ATTESTATION_CONTEXT = b"moks-cms/lab-attestation v1"  # the key's derivation, unchanged so v1 records still verify
# KAN-126 session tags, which the published article does not have (moks-cms reverify.ts TAG_LINE / TAG_TRAILING).
_TAG_LINE_RE = re.compile(r"^[ \t]*#[ \t]*lab:(?:session|background|wait|export)\b.*$")
_TAG_TRAILING_RE = re.compile(r"[ \t]+#[ \t]*lab:(?:session|background|wait|export)\b.*$")
_BLOCK_LINE_RE = re.compile(r"^[ \t]*#[ \t]*lab:block=(\d+)[ \t]*$", re.M)
# Container runtimes that put a kernel boundary between the run and the node (KAN-132 / Phase 16 installs one).
SANDBOXED_RUNTIMES = frozenset({"gvisor", "runsc", "kata", "kata-containers", "kata-qemu", "kata-fc", "sysbox", "sysbox-runc"})


def attestation_key(agent_token: str) -> bytes:
    """The lab manager's signing key: HMAC-SHA256 of the agent token with a fixed context; b"" without a token.

    Only the seo-agent and the web app hold SEO_AGENT_TOKEN; flow-run pods, which build and post records, do not
    (execution/lab.py lab_run_token). Rotating the token retires every earlier attestation."""
    return hmac.new(agent_token.encode(), _ATTESTATION_CONTEXT, hashlib.sha256).digest() if agent_token else b""


def command_digest(command: str) -> str:
    """sha256 of a command as readers see it: session tag lines and trailing tags removed, each line trimmed, blank
    lines dropped, joined with newlines. moks-cms verification-summary.ts computes the same from `shownLines`."""
    lines = [_TAG_TRAILING_RE.sub("", ln).strip() for ln in str(command or "").split("\n") if not _TAG_LINE_RE.match(ln)]
    return hashlib.sha256("\n".join(ln for ln in lines if ln).encode()).hexdigest()


def record_output(stdout: Any, stderr: Any) -> str:
    """The output a record keeps for a block: stdout and stderr capped as the transcript caps them (evidence.STDOUT_MAX,
    STDERR_MAX), joined, then `sanitize`d. `build_record` and `attest_run` both use it, so the lab manager signs the
    very text the record stores and the reader's page can check it (KAN-182)."""
    out = str(stdout or "")[:STDOUT_MAX]
    err = str(stderr or "")[:STDERR_MAX]
    return sanitize((out.rstrip("\n") + ("\n" + err.rstrip("\n") if err.strip() else "")).strip("\n"))


def output_digest(output: str) -> str:
    """sha256 of a record's stored output (UTF-8). moks-cms verification-summary.ts computes the same."""
    return hashlib.sha256(str(output).encode()).hexdigest()


def runtime_facts(mode: str, result: Mapping[str, Any]) -> dict[str, Any]:
    """Where a run ran, from what the lab manager saw itself (the pod's status and the Job it built), never from the
    pod's report: the reader's page words its isolation claims from these facts only. Unknown facts are None."""
    env: Mapping[str, Any] = result["environment"] if isinstance(result.get("environment"), Mapping) else {}
    cleanup: Mapping[str, Any] = result["cleanup"] if isinstance(result.get("cleanup"), Mapping) else {}
    runtime_class = str(env.get("runtime_class") or "").strip() or None
    return {
        "mode": mode,
        "image_digest": digest_only(str(env.get("image_digest") or "")),
        "arch": str(env.get("arch") or "") or None,
        "emulated": bool(env.get("emulated")),
        "runtime_class": runtime_class,
        "api_token": env.get("api_token") if isinstance(env.get("api_token"), bool) else None,
        "cluster": "vcluster" if result.get("cluster") == "vcluster" or isinstance(result.get("vcluster"), Mapping) else None,
        "job_deleted": cleanup.get("job_deleted") if isinstance(cleanup.get("job_deleted"), bool) else None,
    }


def environment_label(mode: str, runtime: Mapping[str, Any] | None) -> str:
    """A plain name for where a block ran, from facts only (`runtime_facts`); no isolation is claimed without them.
    moks-cms verification-summary.ts `environmentLabel` words it the same way."""
    if mode == "k3s-ro":
        return "Read-only access to a live Kubernetes cluster"
    if not runtime:
        return "Lab run (where it ran was not recorded)"
    name = "Short-lived lab container"
    if runtime.get("cluster") == "vcluster":
        name += " with its own temporary Kubernetes cluster"
    rc = str(runtime.get("runtime_class") or "").lower()
    if rc in SANDBOXED_RUNTIMES:
        name += f" ({rc} sandboxed runtime)"
    return name


def _canonical(value: Any) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()


def attest_run(
    key: bytes, *, mode: str, command: str, attest: str, result: Mapping[str, Any], at: str, subject: Mapping[str, Any] | None = None,
) -> dict[str, Any] | None:
    """The lab manager's signed statement (attestation v2) of what one run ran, how each part exited and what it
    printed, and where it ran; None without a key.

    `command` is what the lab ran. A session (`# lab:block=N` lines) gets one item per block, with that block's exit
    code and output from the pod's per-block results. Any other run gets one item: `attest`, the article's own code that
    the caller wrapped in a script (setup, markers, teardown), when it appears in `command` verbatim; else `command`.
    `subject` is what the caller says the run is for ({article_id, revision_id}); it binds the attestation to that
    article and draft, so a record copied to another post does not verify there."""
    if not key:
        return None
    timed_out = bool(result.get("timed_out"))
    marks = list(_BLOCK_LINE_RE.finditer(command))
    items: list[dict[str, Any]] = []
    if marks:
        per = {b.get("block"): b for b in result.get("blocks") or [] if isinstance(b, Mapping) and isinstance(b.get("block"), int)}
        for i, m in enumerate(marks):
            n = int(m.group(1))
            code = command[m.end() : marks[i + 1].start() if i + 1 < len(marks) else len(command)]
            b = per.get(n) or {}
            rc = b.get("exit_code")
            items.append({
                "block": n, "command_sha256": command_digest(code), "exit_code": rc if isinstance(rc, int) else None,
                "timed_out": bool(b.get("timed_out")) or timed_out, "output_sha256": output_digest(record_output(b.get("stdout"), b.get("stderr"))),
            })
    else:
        rc = result.get("exit_code")
        ran = attest if attest.strip() and attest.strip() in command else command
        items.append({
            "block": None, "command_sha256": command_digest(ran), "exit_code": rc if isinstance(rc, int) else None, "timed_out": timed_out,
            "output_sha256": output_digest(record_output(result.get("stdout"), result.get("stderr"))),
        })
    subj = {k: (str(subject.get(k)) if subject.get(k) else None) for k in ("article_id", "revision_id")} if isinstance(subject, Mapping) else None
    body: dict[str, Any] = {
        "v": ATTESTATION_VERSION, "record_schema": SCHEMA, "mode": mode, "at": at, "items": items,
        "runtime": runtime_facts(mode, result), "subject": subj if subj and any(subj.values()) else None,
    }
    return {**body, "sig": hmac.new(key, _canonical(body), hashlib.sha256).hexdigest()}


def verify_attestation(key: bytes, att: Any) -> bool:
    """The attestation's signature is the lab manager's (same canonical JSON as `attest_run`), for a known version."""
    if not key or not isinstance(att, Mapping) or not isinstance(att.get("sig"), str) or att.get("v") not in ATTESTATION_VERSIONS:
        return False
    body = {k: v for k, v in att.items() if k != "sig"}
    return hmac.compare_digest(hmac.new(key, _canonical(body), hashlib.sha256).hexdigest(), att["sig"])


AttestationLevel = Literal["full", "partial"]


def check_record_attestation(
    key: bytes, record: Mapping[str, Any], *, article_id: str | None = None, revision_id: str | None = None,
) -> tuple[AttestationLevel | None, str]:
    """Whether the lab manager attested this record's pass, and how fully: ("full", "") for a v2 attestation whose
    signature, mode, command, block, exit code, output digest and subject all match; ("partial", "") for a valid v1
    attestation (command and exit code signed, output and runtime not); (None, reason) otherwise. `article_id` and
    `revision_id` are where the record is read from; a v2 subject that names another fails. The web app's
    `verifyAttestation` (verification-summary.ts) applies the same rules."""
    att = record.get("lab_attestation")
    if not key:
        return None, "no attestation key"
    if not isinstance(att, Mapping):
        return None, "no lab attestation"
    if not verify_attestation(key, att):
        return None, "signature does not match"
    if str(att.get("mode") or "") != (str(record.get("mode") or "") or "sandbox"):
        return None, "for another mode"
    if not str(att.get("at") or ""):
        return None, "undated"
    digest = command_digest(str(record.get("command") or ""))
    item = next(
        (i for i in att.get("items") or [] if isinstance(i, Mapping) and i.get("command_sha256") == digest and (i.get("block") is None or i.get("block") == record.get("block"))),
        None,
    )
    if item is None:
        return None, "for another command"
    if item.get("exit_code") != 0 or item.get("timed_out") is True:
        return None, "the lab saw it fail"
    if att.get("v") == 1:
        return "partial", ""
    if item.get("output_sha256") != output_digest(str(record.get("output") or "")):
        return None, "output changed after the lab signed it"
    raw_subject = att.get("subject")
    subj: Mapping[str, Any] = raw_subject if isinstance(raw_subject, Mapping) else {}
    for k, want in (("article_id", article_id), ("revision_id", revision_id)):
        if subj.get(k) and want and str(subj[k]) != str(want):
            return None, "signed for another article"
    return "full", ""


def checksum(record: Mapping[str, Any]) -> str:
    """sha256 over the record's canonical JSON (sorted keys, no spaces), without its own `checksum` field."""
    body = {k: v for k, v in record.items() if k != "checksum"}
    return hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False, default=str).encode()).hexdigest()


def verify_checksum(record: Mapping[str, Any]) -> bool:
    return bool(record.get("checksum")) and record.get("checksum") == checksum(record)


def build_record(
    *,
    article_id: str | None,
    revision_id: str | None,
    block: int,
    lang: str,
    mode: str,
    command: str,
    transcript: Mapping[str, Any] | None,
    lab_class: str | None,
    exit_ok: bool,
    expected: str,
    expected_output: str | None = None,
    result: Mapping[str, Any] | None = None,
    tool_versions: Mapping[str, str] | None = None,
    conditions: Iterable[str] = (),
    collector: str = "lab-manager",
    environment_name: str | None = None,
    verified_at: str | None = None,
) -> dict[str, Any]:
    """One record for one marked block. `result` is the lab's result for the block (exit_code, stdout, stderr, timing,
    environment, cleanup); `transcript` its KAN-127 entry; `lab_class` the flow's class when it did not pass."""
    t = dict(transcript or {})
    res = dict(result or {})
    raw_exit = t.get("exit_code", res.get("exit_code") if result is not None else None)
    exit_status = int(raw_exit) if isinstance(raw_exit, int) else None
    outcome, reason = classify(transcript_outcome=str(t.get("outcome") or ""), lab_class=lab_class, exit_status=exit_status, exit_ok=exit_ok, collector=collector)
    env: dict[str, Any] = res["environment"] if isinstance(res.get("environment"), dict) else {}
    cleanup: dict[str, Any] = res["cleanup"] if isinstance(res.get("cleanup"), dict) else {}
    stdout = str(t.get("stdout") if "stdout" in t else res.get("stdout") or "")
    stderr = str(t.get("stderr") if "stderr" in t else res.get("stderr") or "")
    output = record_output(stdout, stderr)
    seconds = t.get("seconds")
    if not isinstance(seconds, int | float):
        timing: dict[str, Any] = res["timing"] if isinstance(res.get("timing"), dict) else {}
        seconds = timing.get("command_s") if isinstance(timing.get("command_s"), int | float) else None
    actual = (
        f"exit {exit_status}" if exit_status is not None else f"not run: {reason}"
    ) + (" (output differs from the expected output)" if t.get("outcome") == "output_mismatch" else "")
    rec: dict[str, Any] = {
        "schema": SCHEMA,
        "article_id": str(article_id) if article_id else None,
        "revision_id": str(revision_id) if revision_id else None,
        "block": int(block),
        "block_id": block_id(block, command),
        "category": category_of(lang, command),
        "mode": mode,
        "command": sanitize(command, limit=COMMAND_MAX, infra=False),
        "environment": {
            "name": environment_name or environment_label(mode, runtime_facts(mode, res) if result is not None else None),
            "image_digest": digest_only(str(env.get("image_digest") or "")),
            "arch": str(env.get("arch") or "") or None,
            "emulated": bool(env.get("emulated")),
            "emulators": sorted({str(e) for e in res.get("emulators") or []}),
            "conditions": [sanitize(str(c), limit=300) for c in conditions if str(c).strip()],
        },
        "tool_versions": {str(k): str(v) for k, v in sorted((tool_versions or {}).items()) if str(v).strip()},
        "exit_status": exit_status,
        "expected_result": expected + (" and the expected output" if expected_output else ""),
        "expected_output": sanitize(expected_output, limit=OUTPUT_MAX) if expected_output else None,
        "actual_result": actual,
        "output": output,
        "duration_s": round(float(seconds), 2) if isinstance(seconds, int | float) else None,
        "verified_at": verified_at or datetime.now(UTC).isoformat(timespec="seconds"),
        "outcome": outcome,
        "reason": reason,
        "collector": collector,
        # job_deleted: the lab manager's delete of the run's Job was accepted; verified: the collector checked that
        # nothing of the run is left (the local demo does). None: not known.
        "cleanup": {k: (cleanup.get(k) if isinstance(cleanup.get(k), bool) else None) for k in ("job_deleted", "verified")},
        # The lab manager's signed statement of the run (attest_run), copied as it came: the reader's page shows a pass
        # only when it verifies. None when the lab gave none (no agent token, an older lab, the local demo).
        "lab_attestation": dict(res["attestation"]) if isinstance(res.get("attestation"), dict) else None,
    }
    # D-408 (KAN-195): the CMS row of this run's countersigned evidence (v3), when the CMS accepted it. Only then, so
    # records without one keep their earlier shape and checksum.
    if isinstance(res.get("evidence_id"), str) and res["evidence_id"]:
        rec["lab_evidence_id"] = res["evidence_id"]
    rec["checksum"] = checksum(rec)
    return rec


def expire(records: Iterable[Mapping[str, Any]], now: datetime, max_age_days: int = EVIDENCE_MAX_AGE_DAYS) -> list[dict[str, Any]]:
    """Records with a pass older than `max_age_days` turned into `evidence_expired` (checksum recomputed); others as
    they are. A record with no readable date that claims a pass is expired too: an undated pass proves nothing."""
    out: list[dict[str, Any]] = []
    limit = now - timedelta(days=max_age_days)
    for r in records:
        rec = dict(r)
        if rec.get("outcome") == "passed":
            try:
                at = datetime.fromisoformat(str(rec.get("verified_at")))
                stale = (at if at.tzinfo else at.replace(tzinfo=UTC)) < limit
            except ValueError:
                stale = True
            if stale:
                rec.update({"outcome": "evidence_expired", "reason": f"passed more than {max_age_days} days ago"})
                rec["checksum"] = checksum(rec)
        out.append(rec)
    return out


def summary(records: Iterable[Mapping[str, Any]]) -> dict[str, Any]:
    """Counts by outcome, and whether every record passed (never true for an empty list)."""
    recs = list(records)
    counts = {o: 0 for o in OUTCOMES}
    for r in recs:
        o = str(r.get("outcome"))
        counts[o if o in counts else "needs_human_verification"] += 1
    return {"total": len(recs), "counts": counts, "all_passed": bool(recs) and counts["passed"] == len(recs)}
