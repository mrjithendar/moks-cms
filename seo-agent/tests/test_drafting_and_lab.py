"""Tests for article drafting improvements (allowlist, tool caching, cannibalization, patch reviewer, slimmer SEO editor)
and ephemeral lab verification (k3s-ro sanitizer, redaction, Job builder, LabManager, draft_topic_flow's verify step)."""

from __future__ import annotations

import base64
import dataclasses
import json
from typing import Any

import pytest

from app import site_context
from app.config import DEFAULT_DOCS_ALLOWLIST
from app.execution.lab import (
    LabManager,
    LabValidationError,
    build_lab_job,
    extract_verifiable_blocks,
    redact_terminal_output,
    strip_verify_fence_attrs,
    validate_k3s_ro_command,
)
from app.execution.lab_tools import catalogue as lab_tools_catalogue
from app.flows.draft_topic import DraftTopicFlow
from app.index import MemoryRetriever
from app.moks_rag import RagChunk
from app.schemas import NewArticleDraft
from app.tools import ToolContext
from tests.conftest import FakeWebApp, hits, settings


def test_allowlist_includes_ssh_and_cert_manager_domains() -> None:
    for host in ("man.openbsd.org", "www.openssh.com", "manpages.debian.org", "cert-manager.io", "letsencrypt.org"):
        assert host in DEFAULT_DOCS_ALLOWLIST


def test_extra_documentation_hosts_add_to_the_built_in_list() -> None:
    from app.config import load_settings

    assert load_settings({}).docs_allowlist == DEFAULT_DOCS_ALLOWLIST and load_settings({}).docs_extra_hosts == ()
    s = load_settings({"SEO_AGENT_DOCS_ALLOWLIST": " Docs.vllm.ai, kubernetes.io ,docs.vllm.ai"})
    assert s.docs_extra_hosts == ("docs.vllm.ai", "kubernetes.io")
    assert s.docs_allowlist == (*DEFAULT_DOCS_ALLOWLIST, "docs.vllm.ai")  # D-145: adds, never replaces


async def test_docs_fetch_keeps_no_temporary_failure_and_counts_a_refusal_by_the_web_app(web: FakeWebApp) -> None:
    slow, gone, moved = "https://kubernetes.io/slow", "https://kubernetes.io/gone", "https://kubernetes.io/moved"
    answers = {slow: {"status": 0, "error": "Request timed out."}, gone: {"status": 404, "error": "not found"}, moved: {"status": 0, "error": "Not fetched: github.com is outside the allowlist."}}
    calls: list[str] = []

    async def fetch_docs(url: str) -> dict[str, Any]:
        calls.append(url)
        return answers[url]

    web.fetch_docs = fetch_docs  # type: ignore[method-assign]
    ctx = ToolContext(web, MemoryRetriever(hits()), DEFAULT_DOCS_ALLOWLIST)
    for _ in range(2):
        for url in answers:
            await ctx.fetch_allowlisted_docs(url)
    # A timeout is tried once more by the tool itself (KAN-57) and again on the agent's next call: never cached.
    assert (calls.count(slow), calls.count(gone), calls.count(moved)) == (4, 1, 1)
    assert "temporary" in await ctx.fetch_allowlisted_docs(slow)
    assert ctx.refused_urls == [moved]  # a redirect off the allowlist is a refusal the reviewer hears about
    assert set(ctx.failed_docs) == {slow}  # a 404 is not a temporary failure

    await ctx.fetch_allowlisted_docs("http://kubernetes.io/docs/")  # the agent's own mistake: refused, not counted
    await ctx.fetch_allowlisted_docs("https://docs.vllm.ai/en/stable/")
    assert ctx.refused_urls == [moved, "https://docs.vllm.ai/en/stable/"]


async def test_a_docs_page_that_times_out_once_is_read_on_the_tool_s_own_retry(web: FakeWebApp) -> None:
    url = "https://developer.hashicorp.com/terraform/language/state"
    answers = [{"status": 0, "error": "Request timed out."}, {"status": 200, "title": "State", "body": "<main><p>Terraform stores state.</p></main>", "finalUrl": url}]
    read: list[str] = []

    async def fetch_docs(u: str) -> dict[str, Any]:
        return answers.pop(0)

    web.fetch_docs = fetch_docs  # type: ignore[method-assign]
    ctx = ToolContext(web, MemoryRetriever(hits()), DEFAULT_DOCS_ALLOWLIST, on_source=lambda u, _t: read.append(u))
    out = await ctx.fetch_allowlisted_docs(url)
    assert "Terraform stores state." in out and "fetch_failed" not in out
    assert read == [url] and ctx.failed_docs == [] and answers == []


async def test_tool_context_caches_fetches_and_returns_allowed_hosts_on_refusal(web: FakeWebApp) -> None:
    web.docs["https://kubernetes.io/docs/concepts/"] = "<main><p>Pods run containers.</p></main>"
    ctx = ToolContext(web, MemoryRetriever(hits()), ("kubernetes.io", "cert-manager.io"))

    # Refusal includes allowed_hosts and is cached across repeated attempts
    r1 = await ctx.fetch_allowlisted_docs("https://evil.example.com/x")
    r2 = await ctx.fetch_allowlisted_docs("https://evil.example.com/x")
    assert r1 == r2
    assert "cert-manager.io" in r1 and "kubernetes.io" in r1
    assert ctx.refused_urls == ["https://evil.example.com/x"]

    # Successful fetch is cached across agents (only 1 web.fetch_docs call)
    d1 = await ctx.fetch_allowlisted_docs("https://kubernetes.io/docs/concepts/")
    d2 = await ctx.fetch_allowlisted_docs("https://kubernetes.io/docs/concepts/")
    assert d1 == d2
    assert sum(1 for k, _ in web.calls if k == "fetch_docs") == 1


async def test_read_article_caches_and_strips_unfinished_todos(web: FakeWebApp) -> None:
    web.article_body = "## Intro\n\nReal text.\n\n{/* TODO(owner): run this command */}\nTODO(owner): confirm version\n\nMore text."
    ctx = ToolContext(web, MemoryRetriever(hits()), ("kubernetes.io",))
    a1 = await ctx.read_article("/blog/test-post")
    a2 = await ctx.read_article("/blog/test-post")
    assert a1 == a2
    assert "TODO(owner)" not in a1
    assert "unfinished_notes_removed" in a1
    assert sum(1 for k, _ in web.calls if k == "read_article") == 1


async def test_cannibalization_matches_hyphenated_titles() -> None:
    class FakeRag:
        async def query_cms(self, query: str, *, top_k: int = 10) -> list[RagChunk]:
            return [
                RagChunk(
                    id="c1",
                    doc_id="1",
                    text="cert-manager renews certificates automatically on k3s",
                    score=0.9,
                    metadata={
                        "status": "published",
                        "path": "/blog/lets-encrypt-k3s-cert-manager-automatic-renewal",
                        "title": "Let's Encrypt on k3s: How cert-manager Renews My Wildcard Certificate Automatically",
                    },
                )
            ]

    report = await site_context.cannibalization(
        FakeRag(),  # type: ignore[arg-type]
        keyword="how does cert manager renew certificate",
        site_url="https://jithendar.com",
    )
    assert report.flagged is True
    assert len(report.flagged_matches) == 1
    assert report.flagged_matches[0].path == "/blog/lets-encrypt-k3s-cert-manager-automatic-renewal"


@pytest.mark.parametrize(
    "cmd",
    [
        "kubectl get certificate -A",
        "kubectl describe certificate app-tls -n jithendar",
        "kubectl explain certificate.spec.renewBefore",
        "kubectl api-resources",
        "kubectl version --client",
    ],
)
def test_validate_k3s_ro_allows_safe_readonly_commands(cmd: str) -> None:
    argv = validate_k3s_ro_command(cmd)
    assert argv[0] == "kubectl"


@pytest.mark.parametrize(
    "bad",
    [
        "kubectl get secrets -A",
        "kubectl get pods,secret -n jithendar",
        "kubectl describe configmap app-env",
        "kubectl get cm -n jithendar",
        "kubectl delete pod foo",
        "kubectl apply -f x.yaml",
        "kubectl exec -it pod -- sh",
        "kubectl get pods | grep foo",
        "kubectl get pods; id",
        "kubectl get pods --kubeconfig=/tmp/k",
        "bash -c 'kubectl get pods'",
    ],
)
def test_validate_k3s_ro_rejects_unsafe_commands(bad: str) -> None:
    with pytest.raises(LabValidationError):
        validate_k3s_ro_command(bad)


def test_redact_terminal_output_masks_ips_tokens_and_emails() -> None:
    raw = "Node 10.42.0.15 and 192.168.1.50 Bearer abcdef1234567890 eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.sig123456789 ops@realcorp.io"
    red = redact_terminal_output(raw)
    assert "10.42.0.15" not in red and "192.168.1.50" not in red
    assert "abcdef1234567890" not in red and "eyJhbGciOiJIUzI1NiJ9" not in red
    assert "ops@realcorp.io" not in red


def test_extract_and_strip_verifiable_blocks_respects_caps() -> None:
    body = (
        '## Check\n\n```bash verify="sandbox" capture="gif"\nsshd -t\n```\n\n'
        '```bash verify="sandbox" capture="gif"\nssh-keygen -l\n```\n\n'
        '```bash verify="k3s-ro" capture="gif"\nkubectl get certificate -A\n```\n'
    )
    blocks = extract_verifiable_blocks(body, max_commands=5, max_gifs=1)
    assert len(blocks) == 3
    assert [b.capture for b in blocks] == ["gif", "png", "png"]
    cleaned = strip_verify_fence_attrs(body)
    assert 'verify="' not in cleaned and 'capture="' not in cleaned
    assert "```bash\nsshd -t\n```" in cleaned


def test_build_lab_job_enforces_sandbox_isolation() -> None:
    tpl = {
        "apiVersion": "batch/v1",
        "kind": "Job",
        "spec": {
            "template": {
                "spec": {
                    "automountServiceAccountToken": True,
                    "containers": [{"name": "lab", "image": "ghcr.io/mrjithendar/moks-cms-lab:{build}"}],
                }
            }
        },
    }
    job = build_lab_job(
        tpl,
        job_name="seo-lab-test-1",
        namespace="jithendar",
        mode="sandbox",
        command="sshd -t",
        capture="png",
        callback_url="http://seo-agent.jithendar:8080/internal/lab/callback/abc",
        callback_token="tok123",
        deadline_s=45,
        ttl_s=60,
        build="sha-1",
    )
    assert job["metadata"]["namespace"] == "jithendar"
    assert job["spec"]["backoffLimit"] == 0 and job["spec"]["ttlSecondsAfterFinished"] == 60
    assert job["spec"]["template"]["spec"]["automountServiceAccountToken"] is False
    assert job["spec"]["template"]["spec"]["containers"][0]["image"] == "ghcr.io/mrjithendar/moks-cms-lab:sha-1"


async def test_lab_manager_spawns_waits_for_callback_and_deletes_job(tmp_path) -> None:
    tpl_path = tmp_path / "sandbox.yaml"
    tpl_path.write_text(
        json.dumps(
            {
                "apiVersion": "batch/v1",
                "kind": "Job",
                "spec": {"template": {"spec": {"containers": [{"name": "lab", "image": "moks-cms-lab:test"}]}}},
            }
        ),
        encoding="utf-8",
    )

    class FakeKube:
        def __init__(self) -> None:
            self.created: list[dict[str, Any]] = []
            self.deleted: list[tuple[str, str]] = []
            self.mgr: LabManager | None = None

        async def create_job(self, namespace: str, job: dict[str, Any]) -> None:
            self.created.append(job)
            env = {e["name"]: e.get("value") for e in job["spec"]["template"]["spec"]["containers"][0]["env"]}
            job_id = env["LAB_CALLBACK_URL"].rsplit("/", 1)[-1]
            token = env["LAB_CALLBACK_TOKEN"]
            assert self.mgr is not None
            assert self.mgr.submit_callback(job_id, "wrong-token", {}) is False
            assert self.mgr.submit_callback(job_id, token, {"exit_code": 0, "stdout": "ok 10.0.0.5", "stderr": "", "media_mime": None, "media_b64": None}) is True

        async def delete_job(self, namespace: str, name: str) -> None:
            self.deleted.append((namespace, name))

    kube = FakeKube()
    mgr = LabManager(
        kube,  # type: ignore[arg-type]
        namespace="jithendar",
        sandbox_template_path=str(tpl_path),
        k3s_ro_template_path="",
        callback_base_url="http://seo-agent.jithendar:8080",
        timeout_s=5,
    )
    kube.mgr = mgr
    res = await mgr.run(mode="sandbox", command="sshd -t", capture="none", run_hint="16")
    assert res["exit_code"] == 0
    assert "<private-ip>" in res["stdout"] and "10.0.0.5" not in res["stdout"]
    assert len(kube.created) == 1 and len(kube.deleted) == 1 and kube.deleted[0][0] == "jithendar"


async def test_verify_and_capture_embeds_media_and_flags_failures(web: FakeWebApp) -> None:
    png_b64 = base64.b64encode(b"\x89PNG\r\n\x1a\nfake").decode("ascii")
    uploaded: list[dict[str, Any]] = []

    async def store_draft_media(draft_id: str, body: dict[str, Any]) -> dict[str, Any]:
        uploaded.append(body)
        return {"mediaId": "m1", "src": "/media/seo/captures/lab-1.png"}

    web.store_draft_media = store_draft_media  # type: ignore[attr-defined]

    async def fake_lab(blk: Any) -> dict[str, Any]:
        if "sshd -t" in blk.command:
            return {"exit_code": 0, "stdout": "ok", "stderr": "", "media_mime": "image/png", "media_b64": png_b64}
        return {"exit_code": 2, "stdout": "", "stderr": "unknown flag --bad", "media_mime": None, "media_b64": None}

    from app.flows.base import Deps
    from app.llm import FakeLlm, MemorySpendStore, UsageLedger
    from app.runs import MemoryRunStore

    deps = Deps(
        settings=settings(lab_verification_enabled=True),
        llm=FakeLlm(UsageLedger(MemorySpendStore())),
        web=web,
        retriever=MemoryRetriever(hits()),
        store=MemoryRunStore(),
        extra={"lab_run": fake_lab},
    )
    flow = DraftTopicFlow()
    flow._deps = deps
    flow.state.draft_id = "00000000-0000-0000-0000-000000000001"
    flow.state.document = NewArticleDraft(
        title="SSH test",
        slug_suggestion="ssh-test",
        meta_description="Test meta description for SSH verification.",
        outline=["Test"],
        body_mdx='## Test\n\n```bash verify="sandbox" capture="png"\nsshd -t\n```\n\n```bash verify="sandbox"\nsshd --bad\n```',
    ).model_dump()

    await flow.verify()
    doc = flow.state.document
    assert 'verify="' not in doc["body_mdx"]
    assert "![Verified terminal output for sshd -t](/media/seo/captures/lab-1.png)" in doc["body_mdx"]
    assert len(uploaded) == 1
    assert any(f["severity"] == "error" and "unknown flag --bad" in f["reason"] for f in doc["fact_check_flags"])


# --- Lab runs from flow-run pods (no agent token) --------------------------------------------------------------------

TWO_COMMANDS = '## Test\n\n```bash verify="sandbox"\nsshd -t\n```\n\n```bash verify="sandbox"\nssh-keygen -l -f key.pub\n```'


def _lab_flow(web: FakeWebApp, body: str, **kw: Any) -> DraftTopicFlow:
    from app.flows.base import Deps
    from app.llm import FakeLlm, MemorySpendStore, UsageLedger
    from app.runs import MemoryRunStore

    extra = {"lab_run": kw.pop("lab_run")} if "lab_run" in kw else {}
    flow = DraftTopicFlow()
    flow._deps = Deps(settings=settings(lab_verification_enabled=True, **kw), llm=FakeLlm(UsageLedger(MemorySpendStore())), web=web, retriever=MemoryRetriever(hits()), store=MemoryRunStore(), extra=extra)
    flow.state.draft_id = "00000000-0000-0000-0000-000000000001"
    flow.state.document = NewArticleDraft(title="SSH test", slug_suggestion="ssh-test", meta_description="Test meta description for SSH verification.", outline=["Test"], body_mdx=body).model_dump()
    return flow


def test_lab_run_token_is_derived_from_the_callback_token() -> None:
    from app.execution.lab import lab_run_token

    assert lab_run_token("") == ""
    token = lab_run_token("c" * 40)
    assert token == lab_run_token("c" * 40) and len(token) == 64
    assert token != "c" * 40 and token != lab_run_token("d" * 40)  # rotates with the callback token


def test_the_lab_endpoint_alone_accepts_the_lab_run_token() -> None:
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from app.execution.lab import lab_run_token
    from app.llm import FakeLlm, MemorySpendStore, UsageLedger
    from app.main import create_app, memory_container

    c = memory_container(settings(), llm=FakeLlm(UsageLedger(MemorySpendStore())), web=FakeWebApp())
    lab = {"Authorization": f"Bearer {lab_run_token('c' * 40)}"}
    body = {"mode": "sandbox", "command": "sshd -t"}
    with TestClient(create_app(c)) as client:
        # Past the token check, the memory container has no lab: 503, not 401.
        assert client.post("/internal/lab/run", json=body, headers=lab).status_code == 503
        assert client.post("/internal/lab/run", json=body, headers={"Authorization": "Bearer " + "t" * 40}).status_code == 503
        assert client.post("/internal/lab/run", json=body, headers={"Authorization": "Bearer " + "c" * 40}).status_code == 401
        assert client.post("/internal/lab/run", json=body).status_code == 401
        assert client.get("/admin-settings", headers=lab).status_code == 401  # no other endpoint takes it


def test_the_lab_endpoint_signs_what_it_ran() -> None:
    """Phase 15 review follow-up (D-349 addendum): each run's result carries the lab manager's attestation, signed with
    a key derived from the agent token, which the flow pods that post records do not hold."""
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from app.execution.verification_record import attestation_key, command_digest, output_digest, verify_attestation
    from app.llm import FakeLlm, MemorySpendStore, UsageLedger
    from app.main import create_app, memory_container

    class Lab:
        async def run(self, **kw: Any) -> dict[str, Any]:
            return {"exit_code": 0, "stdout": "ok", "stderr": "", "not_started": kw["command"] == "never"}

    c = memory_container(settings(), llm=FakeLlm(UsageLedger(MemorySpendStore())), web=FakeWebApp())
    c.lab = Lab()  # type: ignore[assignment]
    auth = {"Authorization": "Bearer " + "t" * 40}
    script = "IFS= read -r -d '' __lab_step <<'T' || true\nsshd -t\nT\n"
    with TestClient(create_app(c)) as client:
        got = client.post("/internal/lab/run", json={"mode": "sandbox", "command": script, "attest": "sshd -t", "article_id": "post-7", "revision_id": "draft-7"}, headers=auth).json()
        never = client.post("/internal/lab/run", json={"mode": "sandbox", "command": "never"}, headers=auth).json()
    att = got["attestation"]
    assert verify_attestation(attestation_key("t" * 40), att)
    assert att["mode"] == "sandbox" and att["items"] == [{"block": None, "command_sha256": command_digest("sshd -t"), "exit_code": 0, "timed_out": False, "output_sha256": output_digest("ok")}]
    # KAN-182: v2 binds the run to what it was for, and says where it ran only from what the manager knew.
    assert att["v"] == 2 and att["subject"] == {"article_id": "post-7", "revision_id": "draft-7"}
    assert att["runtime"]["api_token"] is None and att["runtime"]["image_digest"] is None
    assert "attestation" not in never  # nothing ran, nothing to sign


async def test_a_run_pod_without_the_agent_token_gets_its_commands_run(web: FakeWebApp, monkeypatch: pytest.MonkeyPatch) -> None:
    """The flow-run pod has the callback token only (no SEO_AGENT_TOKEN): its lab calls reach the real endpoint."""
    pytest.importorskip("fastapi")
    import httpx

    from app.llm import FakeLlm, MemorySpendStore, UsageLedger
    from app.main import create_app, memory_container

    runs: list[dict[str, Any]] = []

    class FakeLab:
        async def run(self, **kw: Any) -> dict[str, Any]:
            runs.append(kw)
            return {"exit_code": 0, "stdout": "ok", "stderr": "", "media_mime": None, "media_b64": None}

    c = memory_container(settings(), llm=FakeLlm(UsageLedger(MemorySpendStore())), web=FakeWebApp())
    c.lab = FakeLab()  # type: ignore[assignment]
    app = create_app(c)
    app.state.c = c  # what the lifespan does; ASGITransport does not run it
    real = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: real(transport=httpx.ASGITransport(app=app), **kw))

    flow = _lab_flow(web, TWO_COMMANDS, agent_token="", lab_manager_url="http://seo-agent.test")
    await flow.verify()
    assert [r["command"] for r in runs] == ["sshd -t", "ssh-keygen -l -f key.pub"]
    assert flow.state.document["fact_check_flags"] == []
    # The records the flow pod builds carry the lab manager's attestation, which the pod could not have made itself.
    from app.execution.verification_record import attestation_key, command_digest, verify_attestation

    recs = flow.state.document["verification_records"]
    assert [r["command"] for r in recs] == ["sshd -t", "ssh-keygen -l -f key.pub"]
    from app.execution.verification_record import check_record_attestation

    for r in recs:
        assert verify_attestation(attestation_key(c.settings.agent_token), r["lab_attestation"])
        assert r["lab_attestation"]["items"][0]["command_sha256"] == command_digest(r["command"])
        # KAN-182 integration: the record's stored output is what the lab manager signed, and it is bound to the draft.
        assert check_record_attestation(attestation_key(c.settings.agent_token), r, article_id=r["article_id"], revision_id=r["revision_id"]) == ("full", "")
        assert r["lab_attestation"]["subject"]["revision_id"] == r["revision_id"]


async def test_no_marked_command_says_why_nothing_ran(web: FakeWebApp, caplog: pytest.LogCaptureFixture) -> None:
    """Run #20 (Terraform): the lab was on, the writer marked nothing, and the run only said "blocks 0"."""
    calls: list[str] = []

    async def lab(blk: Any) -> dict[str, Any]:
        calls.append(blk.command)
        return {"exit_code": 0, "stdout": "ok", "stderr": "", "media_mime": None, "media_b64": None}

    body = '## Plan\n\n```hcl\nterraform {}\n```\n\n```bash\nterraform init\nterraform plan\n```\n\n~~~sh\nterraform fmt\n~~~'
    flow = _lab_flow(web, body, lab_run=lab)
    with caplog.at_level("INFO", logger="seo_agent.flows.draft_topic"):
        await flow.verify()
    assert calls == []
    messages = [r.getMessage() for r in caplog.records if getattr(r, "event", None) == "lab_nothing_marked"]
    assert messages == [
        "Lab verification ran nothing: the writer marked no command for the lab (2 shell blocks in the draft, none marked). "
        f"It marks only safe commands the lab can run: self-contained commands using {lab_tools_catalogue().describe()}; or read-only kubectl, without internet access"
    ]
    # D-279: shell blocks and nothing verified is one warning the editor can Mark fixed.
    assert [(f["claim"], f["severity"]) for f in flow.state.document["fact_check_flags"]] == [("No command was verified in the lab", "warning")]


async def test_a_tool_the_lab_lacks_is_a_warning_not_a_fact_check_error(web: FakeWebApp, caplog: pytest.LogCaptureFixture) -> None:
    """The Terraform calendar draft of 2026-12-04: "terraform: command not found" failed validation with 2 errors."""

    async def lab(blk: Any) -> dict[str, Any]:
        if blk.command.startswith("terraform"):
            return {"exit_code": 127, "stdout": "", "stderr": "/bin/bash: line 1: terraform: command not found\n", "media_mime": None, "media_b64": None}
        return {"exit_code": 0, "stdout": "OpenSSL 3.5.0", "stderr": "", "media_mime": None, "media_b64": None}

    body = '## Check\n\n```bash verify="sandbox"\nterraform version\n```\n\n```bash verify="sandbox"\nterraform plan -help\n```\n\n```bash verify="sandbox"\nopenssl version\n```'
    flow = _lab_flow(web, body, lab_run=lab)
    with caplog.at_level("INFO", logger="seo_agent.flows.draft_topic"):
        await flow.verify()
    reason = "Not verified: the lab has no terraform (its tools are listed in seo-agent/app/data/lab_tools.toml)"
    assert flow.state.document["fact_check_flags"] == [
        {"claim": "terraform version", "reason": reason, "severity": "warning"},
        {"claim": "terraform plan -help", "reason": reason, "severity": "warning"},
    ]
    done = [r for r in caplog.records if getattr(r, "event", None) == "lab_verified"]
    assert [r.getMessage() for r in done] == [
        "Lab verification: 1 verified, 0 failed, 2 not verified, 0 terminal capture(s) uploaded. "
        "The lab has no terraform: add it to seo-agent/app/data/lab_tools.toml to check such commands"
    ]
    assert done[0].missing_tools == ["terraform"]


def test_a_sandbox_command_runs_in_its_own_empty_writable_folder(tmp_path) -> None:
    """KAN-35: the lab started commands in /srv on a read-only root, so `mkdir -p skills/...` failed (D-195)."""
    from app.lab_runner import _run_command

    cmd = "mkdir -p skills/demo && echo x > skills/demo/SKILL.md && cat skills/demo/SKILL.md && ls -A . && pwd"
    rc, out, err = _run_command("sandbox", cmd, 10, scratch_root=str(tmp_path))
    assert (rc, err) == (0, "")
    lines = out.splitlines()
    assert lines[:2] == ["x", "skills"]  # the file written, and the only entry of a folder that started empty
    assert lines[2].startswith(str(tmp_path / "work-"))
    rc, out, _ = _run_command("sandbox", "ls -A", 10, scratch_root=str(tmp_path))
    assert (rc, out) == (0, "")  # nothing kept from the previous command
    assert list(tmp_path.iterdir()) == []  # every folder removed after its command


async def test_a_command_the_lab_cannot_write_for_is_a_warning_not_a_fact_check_error(web: FakeWebApp) -> None:
    """KAN-35: "mkdir: Read-only file system" failed "Vendor-Neutral AI Coding Harness" at validation with 1 error."""

    async def lab(blk: Any) -> dict[str, Any]:
        if blk.command.startswith("sshd"):
            return {"exit_code": 1, "stdout": "", "stderr": "mkdir: cannot create directory '/etc/ssh/x': Read-only file system\n", "media_mime": None, "media_b64": None}
        return {"exit_code": 1, "stdout": "", "stderr": "ssh-keygen: key.pub: No such file or directory\n", "media_mime": None, "media_b64": None}

    flow = _lab_flow(web, TWO_COMMANDS, lab_run=lab)
    await flow.verify()
    assert [(f["claim"], f["severity"]) for f in flow.state.document["fact_check_flags"]] == [
        ("No command was verified in the lab", "warning"),  # D-279
        ("sshd -t", "warning"),
        ("ssh-keygen -l -f key.pub", "error"),  # a real failure of the command is still an error
    ]
    assert flow.state.document["fact_check_flags"][1]["reason"].startswith("Not verified: the command writes outside the lab's writable folder")


async def test_a_lab_pod_that_never_answers_is_a_warning(web: FakeWebApp) -> None:
    async def lab(blk: Any) -> dict[str, Any]:
        return {"exit_code": 124, "stdout": "", "stderr": "ephemeral lab job timed out after 45s", "media_mime": None, "media_b64": None, "timed_out": True}

    flow = _lab_flow(web, TWO_COMMANDS, lab_run=lab)
    await flow.verify()
    assert [(f["claim"], f["reason"], f["severity"]) for f in flow.state.document["fact_check_flags"][1:]] == [
        ("sshd -t", "Not verified: the lab did not answer within 45 s", "warning"),
        ("ssh-keygen -l -f key.pub", "Not verified: the lab did not answer within 45 s", "warning"),
    ]


async def test_the_lab_manager_marks_its_own_timeout(tmp_path) -> None:
    template = tmp_path / "sandbox.yaml"
    template.write_text(json.dumps({"spec": {"template": {"spec": {"containers": [{"name": "lab", "image": "moks-cms-lab:test"}]}}}}), encoding="utf-8")

    class Kube:
        async def create_job(self, namespace: str, job: dict[str, Any]) -> None:
            return None

        async def delete_job(self, namespace: str, name: str) -> None:
            return None

    mgr = LabManager(Kube(), namespace="jithendar", sandbox_template_path=str(template), k3s_ro_template_path="", callback_base_url="http://seo-agent:8080", timeout_s=0)  # type: ignore[arg-type]
    res = await mgr.run(mode="sandbox", command="sleep 60")
    assert res["exit_code"] == 124 and res["timed_out"] is True


async def test_a_draft_without_shell_blocks_and_a_lab_that_is_off_say_so(web: FakeWebApp, caplog: pytest.LogCaptureFixture) -> None:
    flow = _lab_flow(web, "## Only prose\n\n```yaml\na: 1\n```")
    with caplog.at_level("INFO", logger="seo_agent.flows.draft_topic"):
        await flow.verify()
    assert any("(the draft has no shell block)" in r.getMessage() for r in caplog.records)

    off = _lab_flow(web, TWO_COMMANDS)
    off._deps.settings = dataclasses.replace(off._deps.settings, lab_verification_enabled=False)
    caplog.clear()
    with caplog.at_level("INFO", logger="seo_agent.flows.draft_topic"):
        await off.verify()
    assert [r.getMessage() for r in caplog.records if getattr(r, "event", None) == "lab_off"] == [
        "Lab verification is off (SEO_LAB_VERIFICATION_ENABLED), so no command in this draft was run"
    ]
    assert 'verify="' not in off.state.document["body_mdx"]


async def test_no_lab_manager_url_is_a_warning_not_silence(web: FakeWebApp, caplog: pytest.LogCaptureFixture) -> None:
    flow = _lab_flow(web, TWO_COMMANDS, lab_manager_url="")
    with caplog.at_level("INFO", logger="seo_agent.flows.draft_topic"):
        await flow.verify()
    warned = [r for r in caplog.records if r.levelname == "WARNING"]
    assert [r.getMessage() for r in warned] == ["Lab verification is on, but SEO_LAB_MANAGER_URL is not set: 2 marked commands not checked"]


async def test_an_unavailable_lab_is_one_note_not_a_flag_per_command(web: FakeWebApp) -> None:
    from app.execution.lab import LabUnavailable

    calls: list[str] = []

    async def down(blk: Any) -> dict[str, Any]:
        calls.append(blk.command)
        raise LabUnavailable("HTTP 401: unauthorized")

    flow = _lab_flow(web, TWO_COMMANDS, lab_run=down)
    await flow.verify()
    flags = flow.state.document["fact_check_flags"]
    assert calls == ["sshd -t"]  # stops asking after the first failure
    assert flags == [{"claim": "Lab verification", "reason": "The lab did not run (HTTP 401: unauthorized); 2 commands in this draft not checked", "severity": "warning"}]
    assert 'verify="' not in flow.state.document["body_mdx"]


async def test_a_command_the_lab_refuses_is_flagged_and_the_rest_still_run(web: FakeWebApp) -> None:
    from app.execution.lab import LabCommandRefused

    async def lab(blk: Any) -> dict[str, Any]:
        if blk.command == "sshd -t":
            raise LabCommandRefused("shell metacharacters are not allowed")
        return {"exit_code": 0, "stdout": "ok", "stderr": "", "media_mime": None, "media_b64": None}

    flow = _lab_flow(web, TWO_COMMANDS, lab_run=lab)
    await flow.verify()
    assert flow.state.document["fact_check_flags"] == [{"claim": "sshd -t", "reason": "Not verified: the lab will not run this command (shell metacharacters are not allowed)", "severity": "warning"}]


@pytest.mark.parametrize(
    ("status", "payload", "error", "message"),
    [
        (401, {"detail": "unauthorized"}, "LabUnavailable", "HTTP 401: unauthorized"),
        (503, {"detail": "ephemeral lab verification is not configured"}, "LabUnavailable", "HTTP 503: ephemeral lab verification is not configured"),
        (422, {"detail": "verb not allowed"}, "LabCommandRefused", "verb not allowed"),
        (422, {"detail": [{"type": "string_too_long", "msg": "String should have at most 2000 characters"}]}, "LabCommandRefused", "String should have at most 2000 characters"),
        # KAN-188: a 502 with no answer of the seo-agent's own is a restart: asked once more, then given up.
        (502, "bad gateway", "LabUnavailable", "^HTTP 502$"),
    ],
)
async def test_lab_errors_are_told_apart(web: FakeWebApp, monkeypatch: pytest.MonkeyPatch, status: int, payload: Any, error: str, message: str) -> None:
    import asyncio

    import httpx

    async def no_wait(s: float) -> None:
        return None

    monkeypatch.setattr(asyncio, "sleep", no_wait)

    from app.execution import lab as lab_module
    from app.execution.lab import lab_run_token

    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.headers.get("authorization", ""))
        return httpx.Response(status, json=payload)

    real = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: real(transport=httpx.MockTransport(handler), **kw))
    flow = _lab_flow(web, TWO_COMMANDS, agent_token="", lab_manager_url="http://seo-agent.test")
    blk = extract_verifiable_blocks(TWO_COMMANDS, max_commands=5, max_gifs=2)[0]
    with pytest.raises(getattr(lab_module, error), match=message):
        await flow._call_lab_manager(blk)
    assert seen == [f"Bearer {lab_run_token('c' * 40)}"] * (2 if status == 502 else 1)


async def test_no_answer_from_the_lab_is_unavailable(web: FakeWebApp, monkeypatch: pytest.MonkeyPatch) -> None:
    import asyncio

    import httpx

    async def no_wait(s: float) -> None:
        return None

    monkeypatch.setattr(asyncio, "sleep", no_wait)

    from app.execution.lab import LabUnavailable

    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused", request=request)

    real = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: real(transport=httpx.MockTransport(handler), **kw))
    flow = _lab_flow(web, TWO_COMMANDS, lab_manager_url="http://seo-agent.test")
    blk = extract_verifiable_blocks(TWO_COMMANDS, max_commands=5, max_gifs=2)[0]
    with pytest.raises(LabUnavailable, match="no answer from the seo-agent: ConnectError"):
        await flow._call_lab_manager(blk)


async def test_a_fallback_or_a_failed_install_is_named_in_the_flags(web: FakeWebApp) -> None:
    """D-225 (KAN-93): a drop-in fallback that ran is a warning naming it; a tool the cache could not install says why."""

    async def lab(blk: Any) -> dict[str, Any]:
        if blk.command.startswith("sshd"):
            return {"exit_code": 0, "stdout": "ok", "stderr": "", "media_mime": None, "media_b64": None, "installed": ["alttool 2.0.0"], "fallbacks": ["sshd → alttool 2.0.0"]}
        return {"exit_code": 127, "stdout": "", "stderr": "/bin/bash: line 1: ssh-keygen: command not found\n", "media_mime": None, "media_b64": None, "install_errors": ["ssh-keygen 1.0: cache answered 502"]}

    flow = _lab_flow(web, TWO_COMMANDS, lab_run=lab)
    await flow.verify()
    assert [(f["claim"], f["reason"], f["severity"]) for f in flow.state.document["fact_check_flags"]] == [
        ("sshd -t", "Verified with a fallback, not the tool the article names: sshd → alttool 2.0.0", "warning"),
        ("ssh-keygen -l -f key.pub", "Not verified: the lab has no ssh-keygen (could not install: ssh-keygen 1.0: cache answered 502) (its tools are listed in seo-agent/app/data/lab_tools.toml)", "warning"),
    ]


def _lab_template(tmp_path) -> str:
    template = tmp_path / "sandbox.yaml"
    template.write_text(json.dumps({"spec": {"template": {"spec": {"containers": [{"name": "lab", "image": "moks-cms-lab:test"}]}}}}), encoding="utf-8")
    return str(template)


def _pod(state: str) -> dict[str, Any]:
    return {"status": {"containerStatuses": [{"name": "istio-proxy", "state": {"running": {}}}, {"name": "lab", "state": {state: {}}}]}}


async def test_the_lab_command_time_starts_when_the_pod_does(tmp_path) -> None:
    """KAN-92: the new 636 MB lab image took 97 s to pull; the 45 s lab timeout counted the pull, so the first run on
    every node timed out. The command's time now starts when the lab container starts."""
    jobs: list[dict[str, Any]] = []

    class Kube:
        polls = 0

        async def create_job(self, namespace: str, job: dict[str, Any]) -> None:
            jobs.append(job)

        async def delete_job(self, namespace: str, name: str) -> None:
            return None

        async def list_pods(self, namespace: str, selector: str) -> list[dict[str, Any]]:
            assert selector == f"seo-agent/lab-job={jobs[0]['metadata']['name']}"
            Kube.polls += 1
            if Kube.polls < 3:
                return [_pod("waiting")]  # still pulling
            job_id = jobs[0]["metadata"]["name"].rsplit("-", 1)[-1]
            mgr.submit_callback(job_id, mgr._pending[job_id].token, {"exit_code": 0, "stdout": "ok", "stderr": ""})  # the pod answered
            return [_pod("running")]

    mgr = LabManager(Kube(), namespace="jithendar", sandbox_template_path=_lab_template(tmp_path), k3s_ro_template_path="", callback_base_url="http://cb", timeout_s=1, start_timeout_s=5)  # type: ignore[arg-type]
    orig = LabManager._wait_started
    LabManager._wait_started = lambda self, name, fut, poll_s=0.01, **kw: orig(self, name, fut, poll_s, **kw)  # type: ignore[method-assign]
    try:
        res = await mgr.run(mode="sandbox", command="echo ok")
    finally:
        LabManager._wait_started = orig  # type: ignore[method-assign]
    assert Kube.polls >= 3
    assert (res["exit_code"], res["stdout"]) == (0, "ok")
    spec = jobs[0]["spec"]
    assert spec["activeDeadlineSeconds"] == 5 + 1 + 15  # the Job's own clock includes the pull
    env = {e["name"]: e.get("value") for e in spec["template"]["spec"]["containers"][0]["env"]}
    assert env["LAB_TIMEOUT_SECONDS"] == "6"  # the command's own time is unchanged


async def test_a_lab_pod_that_never_starts_is_told_apart(tmp_path) -> None:
    class Kube:
        async def create_job(self, namespace: str, job: dict[str, Any]) -> None:
            return None

        async def delete_job(self, namespace: str, name: str) -> None:
            return None

        async def list_pods(self, namespace: str, selector: str) -> list[dict[str, Any]]:
            return [_pod("waiting")]

    mgr = LabManager(Kube(), namespace="jithendar", sandbox_template_path=_lab_template(tmp_path), k3s_ro_template_path="", callback_base_url="http://cb", timeout_s=5, start_timeout_s=1)  # type: ignore[arg-type]
    res = await mgr.run(mode="sandbox", command="echo ok")
    assert res["not_started"] is True and res["timed_out"] is True
    assert res["stderr"] == "ephemeral lab pod did not start within 1s (pulling the lab image?)"


async def test_a_lab_pod_that_did_not_start_is_a_warning(web: FakeWebApp) -> None:
    async def lab(blk: Any) -> dict[str, Any]:
        return {"exit_code": 124, "stdout": "", "stderr": "ephemeral lab pod did not start within 45s (pulling the lab image?)", "timed_out": True, "not_started": True}

    flow = _lab_flow(web, TWO_COMMANDS, lab_run=lab)
    await flow.verify()
    assert {(f["reason"], f["severity"]) for f in flow.state.document["fact_check_flags"] if f["claim"] != "No command was verified in the lab"} == {
        ("Not verified: the lab pod did not start in time (ephemeral lab pod did not start within 45s (pulling the lab image?))", "warning")
    }


def test_the_start_timeout_setting() -> None:
    from app.config import load_settings

    assert load_settings({}).lab_start_timeout_s == 0
    assert load_settings({"SEO_LAB_START_TIMEOUT_SECONDS": "150"}).lab_start_timeout_s == 150


# --- Lab pod failover (D-233, KAN-99) --------------------------------------------------------------------------------


def _pod_on(node: str, state: str, *, image_id: str = "", reason: str = "", unschedulable: bool = False) -> dict[str, Any]:
    lab: dict[str, Any] = {"name": "lab", "state": {state: ({"reason": reason, "message": "pull failed"} if reason else {})}, "imageID": image_id}
    conditions = [{"type": "PodScheduled", "status": "False", "reason": "Unschedulable", "message": "0/4 nodes are available"}] if unschedulable else []
    return {"spec": {"nodeName": node}, "status": {"containerStatuses": [lab], "conditions": conditions}}


class _FailoverKube:
    """Each Job gets the pod the test's `plan` gives for its attempt number; a pod that starts answers at once."""

    def __init__(self, plan: list[dict[str, Any]], answer: dict[str, Any]):
        self.plan, self.answer, self.jobs, self.mgr = plan, answer, [], None

    async def create_job(self, namespace: str, job: dict[str, Any]) -> None:
        self.jobs.append(job)

    async def delete_job(self, namespace: str, name: str) -> None:
        return None

    async def list_pods(self, namespace: str, selector: str) -> list[dict[str, Any]]:
        n = next(i for i, j in enumerate(self.jobs) if selector.endswith(j["metadata"]["name"]))
        pod = self.plan[n]
        if "running" in pod["status"]["containerStatuses"][0]["state"]:
            job_id = self.jobs[n]["metadata"]["name"].rsplit("-", 1)[-1]
            p = self.mgr._pending.get(job_id)  # type: ignore[attr-defined]
            if p is not None:
                self.mgr.submit_callback(job_id, p.token, dict(self.answer))  # type: ignore[attr-defined]
        return [pod]


def _failover_mgr(tmp_path, kube: _FailoverKube, failover: tuple[str, ...]) -> LabManager:
    mgr = LabManager(kube, namespace="jithendar", sandbox_template_path=_lab_template(tmp_path), k3s_ro_template_path="", callback_base_url="http://cb", timeout_s=2, start_timeout_s=1, failover=failover)  # type: ignore[arg-type]
    kube.mgr = mgr
    return mgr


def _affinity(job: dict[str, Any]) -> list[dict[str, Any]]:
    aff = job["spec"]["template"]["spec"].get("affinity") or {}
    terms = (aff.get("nodeAffinity") or {}).get("requiredDuringSchedulingIgnoredDuringExecution", {}).get("nodeSelectorTerms") or [{}]
    return terms[0].get("matchExpressions") or []


async def test_without_failover_a_pod_that_cannot_pull_its_image_is_reported_at_once(tmp_path) -> None:
    kube = _FailoverKube([_pod_on("worker-2", "waiting", reason="ImagePullBackOff")], {})
    res = await _failover_mgr(tmp_path, kube, ()).run(mode="sandbox", command="echo ok")
    assert res["not_started"] and res["stderr"].startswith("the node worker-2 could not pull the lab image (ImagePullBackOff")
    assert len(kube.jobs) == 1 and "failover_tried" not in res


SKIPPED_NODE = "another node: skipped (Lab Jobs run only on worker-4, D-440)"
SKIPPED_ARCH = "the other CPU type: skipped (Lab Jobs run only on worker-4, D-440)"
LAB_SELECTOR = {"kubernetes.io/hostname": "worker-4", "moks.io/gui": "true"}


async def test_a_pod_that_does_not_start_never_runs_on_another_node(tmp_path) -> None:
    """D-440 (KAN-193): the node and CPU-type layers of D-233 would move the run to another worker; they are skipped."""
    answer = {"exit_code": 0, "stdout": "ok", "stderr": "", "node": "worker-1", "arch": "amd64"}
    kube = _FailoverKube([_pod_on("worker-2", "waiting", reason="ErrImagePull"), _pod_on("worker-1", "running", image_id="ghcr.io/x/lab@sha256:" + "a" * 64)], answer)
    mgr = _failover_mgr(tmp_path, kube, ("node", "arch", "digest"))
    res = await mgr.run(mode="sandbox", command="echo ok")
    assert res["not_started"] and res["stderr"].startswith("the node worker-2 could not pull the lab image")
    assert res["failover_tried"] == [SKIPPED_NODE, SKIPPED_ARCH, "the previous good lab image: skipped (none recorded yet)"]
    assert len(kube.jobs) == 1 and _affinity(kube.jobs[0]) == []
    assert kube.jobs[0]["spec"]["template"]["spec"]["nodeSelector"] == LAB_SELECTOR
    env = {e["name"]: e for e in kube.jobs[0]["spec"]["template"]["spec"]["containers"][0]["env"]}
    assert env["LAB_NODE_NAME"]["valueFrom"] == {"fieldRef": {"fieldPath": "spec.nodeName"}}


async def test_the_previous_image_is_tried_on_the_same_dedicated_worker(tmp_path) -> None:
    good = "ghcr.io/x/lab@sha256:" + "b" * 64
    answer = {"exit_code": 0, "stdout": "ok", "stderr": "", "node": "worker-4", "arch": "amd64"}
    kube = _FailoverKube([_pod_on("worker-4", "waiting", reason="ErrImagePull"), _pod_on("worker-4", "running")], answer)
    mgr = _failover_mgr(tmp_path, kube, ("node", "arch", "digest"))
    mgr._node_arch = {"worker-4": "amd64"}
    mgr._good_image = good
    res = await mgr.run(mode="sandbox", command="echo ok")
    assert res["exit_code"] == 0
    assert res["failover_tried"] == [SKIPPED_NODE, SKIPPED_ARCH, "the previous good lab image (sha256:bbbbbbbbbbbb): started"]
    assert res["failover"] == ["the previous good lab image (sha256:bbbbbbbbbbbb)"]
    retry = kube.jobs[1]["spec"]["template"]["spec"]
    assert retry["containers"][0]["image"] == good
    # The retry is pinned like the first try and does not avoid the failed node: it is the only Lab worker.
    assert _affinity(kube.jobs[1]) == [] and retry["nodeSelector"] == LAB_SELECTOR
    assert "tolerations" not in retry  # D-440: worker-4 has no Lab taint, so Lab pods carry no Lab toleration


async def test_a_pod_the_dedicated_worker_cannot_take_queues_and_tries_no_failover(tmp_path) -> None:
    kube = _FailoverKube([_pod_on("", "waiting", unschedulable=True)], {})
    res = await _failover_mgr(tmp_path, kube, ("node", "arch", "digest")).run(mode="sandbox", command="echo ok")
    assert res["not_started"] and res["queued"] == "unschedulable"
    assert res["stderr"].startswith("worker-4 could not take the Lab pod within 1s") and "no other worker is used" in res["stderr"]
    assert "failover_tried" not in res and len(kube.jobs) == 1


async def test_a_command_that_ran_and_failed_is_never_run_again(tmp_path) -> None:
    kube = _FailoverKube([_pod_on("worker-1", "running")], {"exit_code": 1, "stdout": "", "stderr": "boom"})
    res = await _failover_mgr(tmp_path, kube, ("node",)).run(mode="sandbox", command="false")
    assert res["exit_code"] == 1 and len(kube.jobs) == 1 and "failover" not in res


async def test_a_failover_to_another_cpu_type_or_image_is_a_warning(web: FakeWebApp) -> None:
    async def lab(blk: Any) -> dict[str, Any]:
        layer = "another node (not worker-2)" if blk.command.startswith("sshd") else "the previous good lab image (sha256:bbbbbbbbbbbb)"
        return {"exit_code": 0, "stdout": "ok", "stderr": "", "failover": [layer]}

    flow = _lab_flow(web, TWO_COMMANDS, lab_run=lab)
    await flow.verify()
    assert [(f["claim"], f["reason"]) for f in flow.state.document["fact_check_flags"]] == [
        ("ssh-keygen -l -f key.pub", "Verified after a lab failover, on the previous good lab image (sha256:bbbbbbbbbbbb)"),
    ]


def test_the_failover_setting_reads_known_layers_only() -> None:
    from app.config import load_settings

    assert load_settings({"SEO_LAB_FAILOVER": "node, Digest,bogus"}).lab_failover == ("node", "digest")
    assert load_settings({}).lab_failover == ()
