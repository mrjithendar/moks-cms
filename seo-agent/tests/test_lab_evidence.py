"""KAN-195 (D-408): signed Lab evidence v3. Per-run keys from a root only the Lab Manager holds, validation against the
facts the manager saw before signing, tamper and replay cases, and the key never reaching a Lab Job."""

from __future__ import annotations

import base64
import hashlib
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from app.execution.lab_evidence import (
    DEFAULT_TARGET,
    KEY_ENV,
    REJECT_REASONS,
    UNASSIGNED_TARGET,
    build_envelope,
    canonical,
    evidence_for_run,
    job_env_has_no_key,
    kind_of,
    root_key,
    run_key,
    sign_envelope,
    target_of,
    validate_run,
    verify_envelope,
)
from app.execution.verification_record import command_digest, output_digest, record_output

NOW = datetime(2026, 12, 16, 12, 0, tzinfo=UTC)
KEY = "k" * 40
ENV = {KEY_ENV: KEY, "SEO_LAB_TARGET_NODES": "lab-node-1"}
DIGEST = "sha256:" + "b" * 64


def result(**over: Any) -> dict[str, Any]:
    r: dict[str, Any] = {
        "exit_code": 0, "stdout": "hello\n", "stderr": "", "timed_out": False,
        "environment": {"image_digest": DIGEST, "arch": "amd64", "emulated": False, "runtime_class": None, "api_token": False},
        "cleanup": {"job_deleted": True},
        "job": {"name": "seo-lab-abc", "uid": "uid-1", "node": "lab-node-1", "created_at": (NOW - timedelta(seconds=30)).isoformat(), "finished_at": (NOW - timedelta(seconds=5)).isoformat()},
    }
    r.update(over)
    return r


def signed(**over: Any) -> dict[str, Any]:
    env, why = evidence_for_run(mode="sandbox", command="echo hello", attest="", result=result(**over), subject={"article_id": "post-1", "revision_id": "draft-1"}, tools={"bash": "5.2"}, env=ENV, now=NOW)
    assert why is None and env is not None
    return env


def test_no_key_means_no_evidence_and_a_short_key_is_no_key() -> None:
    assert evidence_for_run(mode="sandbox", command="x", attest="", result=result(), subject=None, env={}, now=NOW) == (None, None)
    assert root_key({KEY_ENV: "short"}) == b""


def test_a_genuine_envelope_binds_the_run_and_verifies() -> None:
    env = signed()
    assert env["v"] == 3 and env["subject"] == {"article_id": "post-1", "revision_id": "draft-1"}
    assert env["target"] == DEFAULT_TARGET and env["kind"] == "container" and env["os"] == "linux"
    assert env["job"] == {"name": "seo-lab-abc", "uid": "uid-1", "attempt": 1, "node": "lab-node-1"}
    assert env["kid"] == {"scheme": "run-hmac-sha256", "target": "linux-lab", "job_uid": "uid-1", "attempt": 1}
    assert env["image_digest"] == DIGEST and env["tools"] == {"bash": "5.2"} and env["cleanup"] == {"job_deleted": True}
    assert env["items"] == [{"block": None, "command_sha256": command_digest("echo hello"), "exit_code": 0, "timed_out": False, "output_sha256": output_digest("hello"), "output_chars": 5}]
    assert env["times"]["duration_ms"] == 25_000 and env["times"]["expires_at"] == (NOW + timedelta(days=30)).isoformat(timespec="seconds")
    assert verify_envelope(root_key(ENV), env) == (True, "")


@pytest.mark.parametrize(
    ("path", "value"),
    [
        (("items", 0, "exit_code"), 1),
        (("items", 0, "output_sha256"), "0" * 64),
        (("subject", "article_id"), "post-2"),
        (("mode",), "k3s-ro"),
        (("kind",), "gui"),
        (("target",), "cluster"),
        (("image_digest",), "sha256:" + "c" * 64),
        (("times", "expires_at"), "2027-12-16T12:00:00+00:00"),
        (("job", "node"), "worker-3"),
        (("cleanup", "job_deleted"), False),
    ],
)
def test_any_edit_breaks_the_signature(path: tuple[Any, ...], value: Any) -> None:
    env = signed()
    obj: Any = env
    for p in path[:-1]:
        obj = obj[p]
    obj[path[-1]] = value
    assert verify_envelope(root_key(ENV), env)[0] is False


def test_another_runs_key_or_another_root_does_not_verify() -> None:
    env = signed()
    # The same body signed under another run's key (a replayed signature with a new identity) fails.
    forged = {**env, "kid": {**env["kid"], "job_uid": "uid-2"}, "job": {**env["job"], "uid": "uid-2"}}
    assert verify_envelope(root_key(ENV), forged) == (False, "signature does not match")
    assert verify_envelope(root_key({KEY_ENV: "z" * 40}), env) == (False, "signature does not match")
    # The key id must name the job it signs.
    assert verify_envelope(root_key(ENV), {**env, "kid": {**env["kid"], "attempt": 2}})[1] == "key id does not match the job"
    assert run_key(root_key(ENV), env["kid"]) != run_key(root_key(ENV), {**env["kid"], "attempt": 2})


def test_v2_attestations_and_unsigned_bodies_are_not_v3_evidence() -> None:
    assert verify_envelope(root_key(ENV), {"v": 2, "sig": "0" * 64}) == (False, "not v3 evidence")
    body = build_envelope(mode="sandbox", command="echo hello", attest="", result=result(), subject=None, tools=None, now=NOW, env=ENV)
    assert verify_envelope(root_key(ENV), body) == (False, "no signature")
    assert verify_envelope(b"", sign_envelope(root_key(ENV), body)) == (False, "no evidence key")


@pytest.mark.parametrize(
    ("over", "why"),
    [
        ({"not_started": True}, "not started"),
        ({"job": {}}, "no job identity"),
        ({"environment": {"image_digest": ""}}, "no image digest"),
        ({"job": {"name": "j", "uid": "u", "created_at": NOW.isoformat(), "finished_at": (NOW - timedelta(seconds=1)).isoformat()}}, "times out of order"),
        ({"job": {"name": "j", "uid": "u", "created_at": NOW.isoformat(), "finished_at": (NOW + timedelta(hours=1)).isoformat()}}, "times out of order"),
        ({"stdout": "x" * 12_001}, "output over the limit"),
        ({"stdout": "-----BEGIN RSA PRIVATE KEY-----\nabc"}, "secret left in output"),
        ({"media_b64": base64.b64encode(b"png").decode(), "media_mime": "text/html"}, "media type not allowed"),
        ({"media_b64": "not base64!", "media_mime": "image/png"}, "media unreadable"),
    ],
)
def test_runs_the_manager_cannot_vouch_for_are_not_signed(over: dict[str, Any], why: str) -> None:
    assert why in REJECT_REASONS
    assert validate_run(result(**over), now=NOW, env=ENV) == why
    assert evidence_for_run(mode="sandbox", command="x", attest="", result=result(**over), subject=None, env=ENV, now=NOW) == (None, why)


def test_a_failed_run_is_signed_as_failed_not_refused() -> None:
    env = signed(exit_code=2, stdout="", stderr="boom")
    assert env["items"][0]["exit_code"] == 2 and env["items"][0]["output_sha256"] == output_digest(record_output("", "boom"))


def test_target_comes_from_the_node_the_pod_ran_on_never_from_the_request() -> None:
    assert target_of("lab-node-1", ENV) == "linux-lab"
    assert target_of("worker-3", ENV) == UNASSIGNED_TARGET
    assert target_of("lab-node-1", {}) == UNASSIGNED_TARGET  # no node list: nothing counts as the Lab target
    assert signed(job={**result()["job"], "node": "worker-3"})["target"] == "cluster"
    strict = {**ENV, "SEO_LAB_EVIDENCE_REQUIRE_TARGET": "1"}
    assert validate_run(result(job={**result()["job"], "node": "worker-3"}), now=NOW, env=strict) == "outside the lab target"


@pytest.mark.parametrize(
    ("mode", "over", "kind"),
    [
        ("k3s-ro", {}, "live-read"),
        ("sandbox", {"environment": {"emulated": True}}, "emulation"),
        ("sandbox", {"emulators": ["localstack"]}, "emulation"),
        ("sandbox", {"emulators": ["browser"]}, "container"),
        ("sandbox", {"cluster": "vcluster"}, "kubernetes"),
        ("sandbox", {"display": ":1"}, "gui"),
        ("sandbox", {}, "container"),
    ],
)
def test_kind_tells_gui_container_kubernetes_and_emulation_apart(mode: str, over: dict[str, Any], kind: str) -> None:
    assert kind_of(mode, over) == kind


def test_media_is_bound_by_checksum_and_never_claimed_redacted() -> None:
    png = b"\x89PNG fake"
    env = signed(media_b64=base64.b64encode(png).decode(), media_mime="image/png")
    assert env["media"] == [{"sha256": hashlib.sha256(png).hexdigest(), "mime": "image/png", "bytes": len(png), "redaction": "unchecked"}]


def test_session_blocks_each_get_an_item_and_retries_count_as_attempts() -> None:
    cmd = "# lab:block=1\necho a\n# lab:block=2\nfalse\n"
    blocks = [{"block": 1, "exit_code": 0, "stdout": "a", "stderr": ""}, {"block": 2, "exit_code": 1, "stdout": "", "stderr": ""}]
    env, _ = evidence_for_run(mode="sandbox", command=cmd, attest="", result=result(blocks=blocks, failover_tried=["another node: started"]), subject=None, env=ENV, now=NOW)
    assert env is not None
    assert [(i["block"], i["exit_code"]) for i in env["items"]] == [(1, 0), (2, 1)]
    assert env["job"]["attempt"] == 2 and env["kid"]["attempt"] == 2


def test_the_body_has_no_floats_so_both_languages_sign_the_same_bytes() -> None:
    env = signed()

    def walk(v: Any) -> None:
        assert not isinstance(v, float), v
        if isinstance(v, dict):
            for x in v.values():
                walk(x)
        if isinstance(v, list):
            for x in v:
                walk(x)

    walk(env)
    assert canonical({"b": 1, "a": "é"}) == '{"a":"é","b":1}'.encode()


def test_the_evidence_key_never_reaches_a_lab_job() -> None:
    from app.execution.lab import build_lab_job

    tpl = {"apiVersion": "batch/v1", "kind": "Job", "metadata": {}, "spec": {"template": {"metadata": {}, "spec": {"containers": [{"name": "lab", "image": "x", "env": []}]}}}}
    job = build_lab_job(tpl, job_name="seo-lab-x", namespace="moks-lab", mode="sandbox", command="echo hi", capture="none", callback_url="http://cb", callback_token="tok", deadline_s=30, ttl_s=60)
    env = {KEY_ENV: KEY, "SEO_AGENT_TOKEN": "a" * 40}
    assert job_env_has_no_key(job, env)
    assert not job_env_has_no_key({"env": [{"name": KEY_ENV, "value": KEY}]}, env)


def test_the_lab_endpoint_attaches_signed_evidence_and_verifies_it(monkeypatch: pytest.MonkeyPatch) -> None:
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from app.llm import FakeLlm, MemorySpendStore, UsageLedger
    from app.main import create_app, memory_container
    from tests.conftest import FakeWebApp, settings

    monkeypatch.setenv(KEY_ENV, KEY)
    monkeypatch.setenv("SEO_LAB_TARGET_NODES", "lab-node-1")

    class Lab:
        async def run(self, **kw: Any) -> dict[str, Any]:
            r = result()
            r["job"] = {**r["job"], "created_at": (datetime.now(UTC) - timedelta(seconds=20)).isoformat(), "finished_at": datetime.now(UTC).isoformat()}
            if kw["command"] == "nojob":
                r.pop("job")
            return r

    c = memory_container(settings(), llm=FakeLlm(UsageLedger(MemorySpendStore())), web=FakeWebApp())
    c.lab = Lab()  # type: ignore[assignment]
    auth = {"Authorization": "Bearer " + "t" * 40}
    with TestClient(create_app(c)) as client:
        got = client.post("/internal/lab/run", json={"mode": "sandbox", "command": "echo hello", "article_id": "post-1", "revision_id": "draft-1"}, headers=auth).json()
        nojob = client.post("/internal/lab/run", json={"mode": "sandbox", "command": "nojob"}, headers=auth).json()
        ok = client.post("/internal/lab/evidence/verify", json={"envelope": got["evidence"]}, headers=auth).json()
        bad = client.post("/internal/lab/evidence/verify", json={"envelope": {**got["evidence"], "mode": "k3s-ro"}}, headers=auth).json()
        # Flow-run pods hold the lab run token, not the agent token: they cannot ask.
        from app.execution.lab import lab_run_token

        denied = client.post("/internal/lab/evidence/verify", json={"envelope": got["evidence"]}, headers={"Authorization": f"Bearer {lab_run_token('c' * 40)}"})
    assert got["evidence"]["v"] == 3 and got["evidence"]["subject"]["article_id"] == "post-1" and got["attestation"]["v"] == 2
    assert "evidence" not in nojob and nojob["evidence_rejected"] == "no job identity"
    assert ok == {"valid": True, "reason": ""} and bad == {"valid": False, "reason": "signature does not match"}
    assert denied.status_code == 401
