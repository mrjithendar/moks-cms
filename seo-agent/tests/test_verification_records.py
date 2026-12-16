"""D-349 (Phase 10): one verification record per marked block, with the fixed outcome set; never a pass by default."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from app.execution.verification_record import (
    CATEGORIES,
    NOT_PASSED,
    OUTCOMES,
    attest_run,
    attestation_key,
    block_id,
    build_record,
    category_of,
    check_record_attestation,
    checksum,
    classify,
    command_digest,
    digest_only,
    environment_label,
    expire,
    output_digest,
    record_output,
    runtime_facts,
    sanitize,
    summary,
    verify_attestation,
    verify_checksum,
)
from tests.conftest import FakeWebApp
from tests.test_drafting_and_lab import TWO_COMMANDS, _lab_flow

DIGEST = "sha256:" + "a" * 64
THREE = TWO_COMMANDS + '\n\n```bash verify="sandbox"\ndocker run --rm alpine true\n```'


def test_seven_outcomes_and_only_one_is_a_pass() -> None:
    assert OUTCOMES == ("passed", "failed", "skipped", "unsupported", "environment_unavailable", "evidence_expired", "needs_human_verification")
    assert NOT_PASSED == set(OUTCOMES) - {"passed"}


@pytest.mark.parametrize(
    ("transcript", "cls", "exit_status", "exit_ok", "collector", "want"),
    [
        ("passed", None, 0, True, "lab-manager", "passed"),
        ("passed", None, 0, True, "local-demo", "passed"),
        # A pass needs a trusted collector, an exit status and the markers' consent.
        ("passed", None, 0, True, "the-article", "needs_human_verification"),
        ("passed", None, None, True, "lab-manager", "needs_human_verification"),
        ("passed", None, 1, False, "lab-manager", "needs_human_verification"),
        # Anything the flow classed as not passed is never a pass, whatever the transcript says.
        ("passed", "environment_unavailable", 0, True, "lab-manager", "environment_unavailable"),
        ("failed", None, 2, False, "lab-manager", "failed"),
        ("output_mismatch", None, 0, True, "lab-manager", "failed"),
        ("syntax_checked", None, 0, False, "lab-manager", "needs_human_verification"),
        ("skipped", None, None, False, "lab-manager", "skipped"),
        ("skipped", "unsupported", None, False, "lab-manager", "unsupported"),
        ("not_run", "skipped", None, False, "lab-manager", "skipped"),
        ("not_run", None, None, False, "lab-manager", "environment_unavailable"),
        ("not_verified", "environment_unavailable", 127, False, "lab-manager", "environment_unavailable"),
        ("", None, None, False, "lab-manager", "environment_unavailable"),
        # A class of "passed" adds nothing: only the transcript's own pass can make one (Phase 15 review, 10 LOW).
        ("skipped", "passed", None, False, "lab-manager", "skipped"),
        ("not_run", "passed", 0, True, "lab-manager", "environment_unavailable"),
        ("passed", "passed", 0, True, "lab-manager", "passed"),
    ],
)
def test_classify(transcript: str, cls: str | None, exit_status: int | None, exit_ok: bool, collector: str, want: str) -> None:
    assert classify(transcript_outcome=transcript, lab_class=cls, exit_status=exit_status, exit_ok=exit_ok, collector=collector)[0] == want


@pytest.mark.parametrize(
    ("lang", "command", "want"),
    [
        ("bash", "kubectl get pods -A", "kubernetes"),
        ("bash", "helm template ./chart | kubectl apply -f -", "helm"),
        ("hcl", 'resource "x" "y" {}', "terraform"),
        ("bash", "terraform validate", "terraform"),
        ("bash", "docker build -t app .", "docker"),
        ("bash", 'pg_dump --format=custom -f shop.dump shop', "postgresql"),
        ("sql", "select 1", "postgresql"),
        ("python", "print(1)", "python"),
        ("bash", "python3 -c 'print(1)'", "python"),
        ("bash", "curl -s https://api.example.com/v1/items", "api"),
        ("bash", "python3 shot.py  # uses LAB_BROWSER_WS", "browser"),
        ("yaml", "a: 1", "configuration"),
        ("bash", "yq '.spec' deploy.yaml", "configuration"),
        ("bash", "ls -la", "shell"),
    ],
)
def test_category(lang: str, command: str, want: str) -> None:
    assert category_of(lang, command) == want
    assert want in CATEGORIES


def test_sanitize_hides_secrets_and_cluster_internals() -> None:
    raw = (
        "token=sk-abcdefghijklmnopqrstuvwxyz123456\nAuthorization: Bearer abcdefghijklmnopqrstuv\n"
        "connected to 10.42.0.17 and seo-agent.jithendar.svc.cluster.local:8080\n"
        "pod seo-lab-draft-1a2b3c4d done in /scratch/run-77/work\nLAB_CALLBACK_TOKEN=xyz KUBECONFIG=/x/y\nmail me@jithendar.com\n"
    )
    s = sanitize(raw)
    for leak in ("sk-abcdef", "abcdefghijklmnopqrstuv", "10.42.0.17", "svc.cluster.local", "seo-lab-draft", "/scratch/run-77", "=xyz", "/x/y", "me@jithendar.com"):
        assert leak not in s, leak
    assert "<cluster-service>" in s and "<lab-run>" in s and "<lab-workdir>" in s and "<private-ip>" in s
    assert len(sanitize("x" * 10_000, limit=100)) == 100


def test_sanitize_hides_node_pod_and_host_names_and_public_addresses() -> None:
    """Phase 15 review (08-14), finding 1: what a reader could see of the site's own cluster."""
    raw = (
        "web-6d4cf56db6-x7k2p   1/1   Running   ip-10-0-1-23\n"
        "connected to db.internal:5432 from 203.0.113.7 (2001:db8:85a3::8a2e:370:7334)\n"
        "node ip-172-31-5-9.ec2.internal ready, password=abc, api_key: xyz123\n"
        "listening on 127.0.0.1:8080 at 12:34:56\n"
    )
    s = sanitize(raw)
    for leak in ("web-6d4cf56db6-x7k2p", "ip-10-0-1-23", "db.internal", "203.0.113.7", "2001:db8", "ip-172-31-5-9", "ec2.internal", "=abc", "xyz123"):
        assert leak not in s, leak
    assert "127.0.0.1:8080" in s and "12:34:56" in s
    # An article's own command stays as the article shows it, so the page can still match it.
    assert sanitize("curl -s http://203.0.113.10:8080/healthz", infra=False) == "curl -s http://203.0.113.10:8080/healthz"
    r = _passed(command="curl -s http://203.0.113.10:8080/healthz")
    assert r["command"] == "curl -s http://203.0.113.10:8080/healthz"


FIXTURE = Path(__file__).parent / "fixtures" / "lab" / "verification-record.json"
# A record from before KAN-182 (attestation v1), kept as it was written: readers must still accept it, as partial.
FIXTURE_V1 = Path(__file__).parent / "fixtures" / "lab" / "verification-record-v1.json"
FIXTURE_RESULT: dict[str, Any] = {
    "exit_code": 0, "stdout": "; Archive créé ✓\n; Format: CUSTOM\n", "stderr": "",
    "environment": {"image_digest": "sha256:" + "c" * 64, "arch": "arm64", "emulated": False, "runtime_class": None, "api_token": False},
    "cleanup": {"job_deleted": True},
}


def test_shared_fixture_is_a_record_this_code_builds() -> None:
    """The web page verifies the same file (tests/verification-summary.test.tsx): both sides hash records alike."""
    stored = json.loads(FIXTURE.read_text(encoding="utf-8"))
    assert verify_checksum(stored)
    assert stored["duration_s"] == 2.0 and "✓" in stored["output"]
    cmd = "pg_restore --list shop.dump"
    res = dict(FIXTURE_RESULT)
    res["attestation"] = attest_run(
        attestation_key("fixture-agent-token"), mode="sandbox", command="set -e\n" + cmd + "\n", attest=cmd, result=res,
        at="2026-12-15T10:00:00+00:00", subject={"article_id": "post-1", "revision_id": "draft-1"},
    )
    rebuilt = build_record(
        article_id="post-1", revision_id="draft-1", block=2, lang="bash", mode="sandbox", command=cmd,
        transcript={"outcome": "passed", "exit_code": 0, "stdout": "; Archive créé ✓\n; Format: CUSTOM\n", "stderr": "", "seconds": 2},
        lab_class=None, exit_ok=True, expected="exit 0", result=res,
        tool_versions={"pg_restore": "17.2"}, conditions=["PostgreSQL 17 in a container"], verified_at="2026-12-15T10:00:00+00:00",
    )
    assert rebuilt == stored
    assert verify_attestation(attestation_key("fixture-agent-token"), stored["lab_attestation"])
    assert check_record_attestation(attestation_key("fixture-agent-token"), stored, article_id="post-1", revision_id="draft-1") == ("full", "")


def test_v1_records_still_verify_as_a_partial_attestation() -> None:
    """KAN-182 rollout: records signed before v2 keep their pass, marked partial (output and runtime not signed)."""
    old = json.loads(FIXTURE_V1.read_text(encoding="utf-8"))
    assert old["lab_attestation"]["v"] == 1 and verify_checksum(old)
    assert check_record_attestation(attestation_key("fixture-agent-token"), old) == ("partial", "")


KEY = attestation_key("agent-token-" + "x" * 30)


def test_attestation_signs_what_the_lab_ran() -> None:
    """Phase 15 review follow-up: the unkeyed checksum can be recomputed by anyone who stores a record; the lab
    manager's signature cannot without the agent token."""
    att = attest_run(KEY, mode="sandbox", command="pg_dump -Fc shop > shop.dump", attest="", result={"exit_code": 0}, at="2026-12-16T00:00:00+00:00")
    assert att is not None and verify_attestation(KEY, att)
    assert att["items"] == [{"block": None, "command_sha256": command_digest("pg_dump -Fc shop > shop.dump"), "exit_code": 0, "timed_out": False, "output_sha256": output_digest("")}]
    # Another key, or any change, fails.
    assert not verify_attestation(attestation_key("someone-else"), att)
    for change in (
        {"mode": "k3s-ro"}, {"at": "2027-01-01T00:00:00+00:00"}, {"items": [{**att["items"][0], "exit_code": 1}]},
        {"items": [{**att["items"][0], "output_sha256": output_digest("forged")}]}, {"runtime": {**att["runtime"], "runtime_class": "gvisor"}},
        {"subject": {"article_id": "other-post", "revision_id": None}}, {"v": 1},
    ):
        assert not verify_attestation(KEY, {**att, **change})
    assert not verify_attestation(KEY, {k: v for k, v in att.items() if k != "sig"})
    assert not verify_attestation(b"", att)
    # No agent token, no attestation (fail closed).
    assert attest_run(b"", mode="sandbox", command="true", attest="", result={"exit_code": 0}, at="x") is None
    assert attestation_key("") == b""


def test_attestation_names_the_articles_code_inside_a_script_and_each_session_block() -> None:
    script = "__lab_log=$(mktemp)\nIFS= read -r -d '' __lab_step <<'T' || true\npsql -c 'select 1'\nT\nexit 0\n"
    att = attest_run(KEY, mode="sandbox", command=script, attest="psql -c 'select 1'  \n", result={"exit_code": 0}, at="t")
    assert att is not None and att["items"][0]["command_sha256"] == command_digest("psql -c 'select 1'")
    # Code that is not in the script is not attested: the script itself is.
    other = attest_run(KEY, mode="sandbox", command=script, attest="rm -rf /", result={"exit_code": 0}, at="t")
    assert other is not None and other["items"][0]["command_sha256"] == command_digest(script)
    session = "# lab:block=1\n# lab:session=pg\ncreatedb shop\n# lab:block=3\npsql shop -c 'select 1'  # lab:session=pg"
    res = {"exit_code": 1, "blocks": [{"block": 1, "exit_code": 0, "stdout": "CREATE DATABASE\n"}, {"block": 3, "exit_code": 2, "timed_out": True, "stderr": "boom"}]}
    s = attest_run(KEY, mode="sandbox", command=session, attest="", result=res, at="t")
    assert s is not None and s["items"] == [
        {"block": 1, "command_sha256": command_digest("createdb shop"), "exit_code": 0, "timed_out": False, "output_sha256": output_digest("CREATE DATABASE")},
        {"block": 3, "command_sha256": command_digest("psql shop -c 'select 1'"), "exit_code": 2, "timed_out": True, "output_sha256": output_digest("boom")},
    ]


def test_command_digest_ignores_session_tags_indentation_and_blank_lines() -> None:
    assert command_digest("# lab:session=x\n  a  \n\n b # lab:export=Y") == command_digest("a\nb")
    assert command_digest("a\nb") != command_digest("a\nc")


def test_record_carries_the_attestation_it_was_given() -> None:
    att = attest_run(KEY, mode="sandbox", command="sshd -t", attest="", result={"exit_code": 0}, at="t")
    r = _passed(result={"exit_code": 0, "attestation": att})
    assert r["lab_attestation"] == att and verify_checksum(r)
    assert _passed()["lab_attestation"] is None


def test_digest_and_block_id() -> None:
    assert digest_only(f"ghcr.io/mrjithendar/moks-cms-lab@{DIGEST}") == DIGEST
    assert digest_only("ghcr.io/x:latest") is None
    assert block_id(3, "echo hi") == block_id(3, "echo hi\n") and block_id(3, "echo hi") != block_id(4, "echo hi")


def _passed(**over: Any) -> dict[str, Any]:
    kw: dict[str, Any] = {
        "article_id": "post-1", "revision_id": "draft-1", "block": 1, "lang": "bash", "mode": "sandbox", "command": "sshd -t",
        "transcript": {"outcome": "passed", "exit_code": 0, "stdout": "ok\n", "stderr": "", "seconds": 0.4},
        "lab_class": None, "exit_ok": True, "expected": "exit 0",
        "result": {"exit_code": 0, "environment": {"image_digest": DIGEST, "arch": "arm64", "emulated": False}, "cleanup": {"job_deleted": True}},
        "tool_versions": {"sshd": "9.6"},
    }
    kw.update(over)
    return build_record(**kw)


def test_record_has_every_field_and_a_valid_checksum() -> None:
    r = _passed()
    for key in (
        "article_id", "revision_id", "block_id", "category", "command", "environment", "tool_versions", "exit_status", "output",
        "expected_result", "actual_result", "duration_s", "verified_at", "checksum", "outcome", "collector", "cleanup",
    ):
        assert key in r, key
    assert r["outcome"] == "passed" and r["exit_status"] == 0 and r["actual_result"] == "exit 0"
    assert r["environment"]["image_digest"] == DIGEST and r["environment"]["arch"] == "arm64"
    assert r["cleanup"] == {"job_deleted": True, "verified": None}
    assert r["duration_s"] == 0.4 and r["tool_versions"] == {"sshd": "9.6"}
    assert verify_checksum(r)
    tampered = {**r, "outcome": "failed"}
    assert not verify_checksum(tampered)
    assert checksum(tampered) != r["checksum"]


def test_a_block_the_lab_never_ran_is_not_a_pass() -> None:
    r = _passed(transcript={"outcome": "not_run", "exit_code": None}, result=None, exit_ok=False)
    assert r["outcome"] == "environment_unavailable" and r["exit_status"] is None and r["actual_result"].startswith("not run")


def test_expired_evidence() -> None:
    now = datetime(2026, 12, 16, tzinfo=UTC)
    fresh = _passed(verified_at=(now - timedelta(days=3)).isoformat())
    old = _passed(verified_at=(now - timedelta(days=40)).isoformat())
    undated = {**_passed(), "verified_at": "yesterday"}
    failed = _passed(transcript={"outcome": "failed", "exit_code": 2}, exit_ok=False, verified_at=(now - timedelta(days=90)).isoformat())
    got = expire([fresh, old, undated, failed], now)
    assert [g["outcome"] for g in got] == ["passed", "evidence_expired", "evidence_expired", "failed"]
    assert all(verify_checksum(g) for g in got[:2])


def test_summary_never_claims_all_passed_for_a_partial_or_empty_set() -> None:
    assert summary([])["all_passed"] is False
    assert summary([_passed()])["all_passed"] is True
    s = summary([_passed(), _passed(block=2, transcript={"outcome": "skipped"}, exit_ok=False)])
    assert s["all_passed"] is False and s["counts"]["passed"] == 1 and s["counts"]["skipped"] == 1


async def test_draft_lab_writes_one_record_per_marked_block(web: FakeWebApp) -> None:
    async def lab(blk: Any) -> dict[str, Any]:
        if blk.command == "sshd -t":
            return {"exit_code": 0, "stdout": "ok from 10.1.2.3\n", "stderr": "", "timing": {"command_s": 0.4}, "environment": {"image_digest": DIGEST, "arch": "amd64", "emulated": False}, "cleanup": {"job_deleted": True}}
        return {"exit_code": 2, "stdout": "", "stderr": "key.pub: No such file"}

    flow = _lab_flow(web, THREE, lab_run=lab)
    await flow.verify()
    recs = flow.state.document["verification_records"]
    assert [(r["block"], r["outcome"]) for r in recs] == [(1, "passed"), (2, "failed"), (3, "unsupported")]
    assert recs[0]["environment"]["image_digest"] == DIGEST and "10.1.2.3" not in recs[0]["output"]
    assert recs[0]["revision_id"] == str(flow.state.draft_id) and recs[0]["collector"] == "lab-manager"
    assert all(verify_checksum(r) for r in recs)


async def test_lab_down_gives_environment_unavailable_records(web: FakeWebApp) -> None:
    from app.execution.lab import LabUnavailable

    async def down(blk: Any) -> dict[str, Any]:
        raise LabUnavailable("HTTP 503")

    flow = _lab_flow(web, TWO_COMMANDS, lab_run=down)
    await flow.verify()
    assert {r["outcome"] for r in flow.state.document["verification_records"]} == {"environment_unavailable"}


async def test_skip_marker_and_missing_tool(web: FakeWebApp) -> None:
    body = '```bash verify="sandbox" lab="skip"\necho hi\n```\n\n```bash verify="sandbox"\nterraform version\n```\n'

    async def lab(blk: Any) -> dict[str, Any]:
        return {"exit_code": 127, "stdout": "", "stderr": "bash: terraform: command not found"}

    flow = _lab_flow(web, body, lab_run=lab)
    await flow.verify()
    assert [r["outcome"] for r in flow.state.document["verification_records"]] == ["skipped", "environment_unavailable"]


# --- KAN-182: attestation v2 (output, runtime, subject) and the tamper matrix ------------------------------------

V2_CMD = "pg_dump -Fc shop > shop.dump"
V2_RESULT: dict[str, Any] = {
    "exit_code": 0, "stdout": "dumped 3 tables\n", "stderr": "",
    "environment": {"image_digest": DIGEST, "arch": "amd64", "emulated": False, "runtime_class": None, "api_token": False},
    "cleanup": {"job_deleted": True},
}


def _v2_record(**over: Any) -> dict[str, Any]:
    res = {**V2_RESULT, **over.pop("result", {})}
    res["attestation"] = attest_run(KEY, mode=over.pop("mode", "sandbox"), command=V2_CMD, attest="", result=res, at=datetime.now(UTC).isoformat(timespec="seconds"), subject={"article_id": "post-1", "revision_id": "draft-1"})
    return build_record(
        article_id="post-1", revision_id="draft-1", block=1, lang="bash", mode=str(res["attestation"]["mode"]), command=V2_CMD,
        transcript={"outcome": "passed", "exit_code": 0, "stdout": res["stdout"], "stderr": res["stderr"], "seconds": 1.0},
        lab_class=None, exit_ok=True, expected="exit 0", result=res,
    )


def _rechecksum(r: dict[str, Any], **change: Any) -> dict[str, Any]:
    """What someone who can write the record would do: change it and recompute the (unkeyed) checksum."""
    out = {**r, **change}
    out["checksum"] = checksum(out)
    return out


def test_record_output_is_what_the_lab_signs() -> None:
    """The lab manager and the flow pod compute the stored output the same way, so a genuine record verifies in full."""
    r = _v2_record()
    assert r["output"] == record_output(V2_RESULT["stdout"], V2_RESULT["stderr"]) == "dumped 3 tables"
    assert r["lab_attestation"]["items"][0]["output_sha256"] == output_digest(r["output"])
    assert check_record_attestation(KEY, r, article_id="post-1", revision_id="draft-1") == ("full", "")
    # Long output is capped exactly as the transcript caps it, on both sides.
    long = {"stdout": "x" * 20_000, "stderr": "y" * 9_000}
    assert check_record_attestation(KEY, _v2_record(result=long))[0] == "full"
    # Secrets and lab names are removed before signing: the signed output is the sanitized one.
    leaky = _v2_record(result={"stdout": "token=abc123 from seo-lab-7f3a2 at 10.0.4.12\n"})
    assert "abc123" not in leaky["output"] and check_record_attestation(KEY, leaky)[0] == "full"


@pytest.mark.parametrize(
    ("label", "change", "reason"),
    [
        ("output edited after signing", {"output": "dumped 4 tables"}, "output changed after the lab signed it"),
        ("output emptied", {"output": ""}, "output changed after the lab signed it"),
        ("mode changed", {"mode": "k3s-ro"}, "for another mode"),
        ("command swapped", {"command": "pg_dump --help"}, "for another command"),
        ("outcome forged on a failed run", None, "the lab saw it fail"),
        ("attestation removed", {"lab_attestation": None}, "no lab attestation"),
        ("runtime claimed sandboxed", "runtime", "signature does not match"),
    ],
)
def test_tamper_matrix(label: str, change: Any, reason: str) -> None:
    if label == "outcome forged on a failed run":
        r = _v2_record(result={"exit_code": 1})
    elif change == "runtime":
        r = _v2_record()
        att = dict(r["lab_attestation"])
        att["runtime"] = {**att["runtime"], "runtime_class": "gvisor"}
        r = _rechecksum(r, lab_attestation=att)
    else:
        r = _rechecksum(_v2_record(), **change)
    assert verify_checksum(r)  # the unkeyed checksum cannot catch any of these
    assert check_record_attestation(KEY, r, article_id="post-1", revision_id="draft-1") == (None, reason), label


def test_a_record_copied_to_another_post_does_not_verify() -> None:
    r = _v2_record()
    assert check_record_attestation(KEY, r, article_id="post-2", revision_id="draft-1") == (None, "signed for another article")
    assert check_record_attestation(KEY, r, article_id="post-1", revision_id="draft-9") == (None, "signed for another article")
    # Editing the record's own ids does not help: the signed subject is what counts.
    moved = _rechecksum(r, article_id="post-2", revision_id="draft-2")
    assert check_record_attestation(KEY, moved, article_id="post-2", revision_id="draft-2") == (None, "signed for another article")


def test_an_expired_v2_pass_is_still_expired() -> None:
    old = (datetime.now(UTC) - timedelta(days=31)).isoformat(timespec="seconds")
    r = _rechecksum(_v2_record(), verified_at=old)
    assert expire([r], datetime.now(UTC))[0]["outcome"] == "evidence_expired"


def test_runtime_facts_come_from_the_manager_and_name_no_isolation_without_them() -> None:
    facts = runtime_facts("sandbox", {**V2_RESULT, "cluster": "vcluster"})
    assert facts == {"mode": "sandbox", "image_digest": DIGEST, "arch": "amd64", "emulated": False, "runtime_class": None, "api_token": False, "cluster": "vcluster", "job_deleted": True}
    assert runtime_facts("sandbox", {})["api_token"] is None and runtime_facts("sandbox", {})["job_deleted"] is None
    assert environment_label("sandbox", facts) == "Short-lived lab container with its own temporary Kubernetes cluster"
    assert environment_label("sandbox", {**facts, "cluster": None, "runtime_class": "gvisor"}) == "Short-lived lab container (gvisor sandboxed runtime)"
    assert environment_label("sandbox", {**facts, "runtime_class": "runc"}).endswith("cluster")  # an ordinary runtime claims nothing
    assert environment_label("k3s-ro", None) == "Read-only access to a live Kubernetes cluster"
    assert environment_label("sandbox", None) == "Lab run (where it ran was not recorded)"
    for label in (environment_label("sandbox", facts), environment_label("sandbox", None)):
        assert "isolated" not in label.lower() and "disposable" not in label.lower()


def test_unknown_attestation_versions_never_verify() -> None:
    att = attest_run(KEY, mode="sandbox", command="true", attest="", result={"exit_code": 0}, at="t")
    assert att is not None
    body = {k: v for k, v in att.items() if k != "sig"} | {"v": 3}
    import hashlib as _h
    import hmac as _hm

    forged = {**body, "sig": _hm.new(KEY, json.dumps(body, sort_keys=True, separators=(",", ":")).encode(), _h.sha256).hexdigest()}
    assert not verify_attestation(KEY, forged)
