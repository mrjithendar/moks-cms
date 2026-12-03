"""Tests for article drafting improvements (allowlist, tool caching, cannibalization, patch reviewer, slimmer SEO editor)
and ephemeral lab verification (k3s-ro sanitizer, redaction, Job builder, LabManager, verify_and_capture step)."""

from __future__ import annotations

import asyncio
import base64
import json
from typing import Any

import pytest

from app import site_context
from app.config import DEFAULT_DOCS_ALLOWLIST
from app.crews.editorial import apply_review_patch
from app.execution.lab import (
    LabManager,
    LabValidationError,
    build_lab_job,
    extract_verifiable_blocks,
    redact_terminal_output,
    strip_verify_fence_attrs,
    validate_k3s_ro_command,
)
from app.flows.new_article import NewArticleFlow
from app.index import MemoryRetriever
from app.moks_rag import RagChunk
from app.schemas import FactCheckFlag, NewArticleDraft
from app.tools import ToolContext
from tests.conftest import FakeWebApp, hits, settings


def test_allowlist_includes_ssh_and_cert_manager_domains() -> None:
    for host in ("man.openbsd.org", "www.openssh.com", "manpages.debian.org", "cert-manager.io", "letsencrypt.org"):
        assert host in DEFAULT_DOCS_ALLOWLIST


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


def test_apply_review_patch_applies_surgical_edits_and_flags_unmatched() -> None:
    writer_body = "## Setup\n\nRun `sshd -t` and reload `ssh`."
    patch_json = json.dumps(
        {
            "edits": [
                {"find": "reload `ssh`", "replace": "reload `sshd`", "reason": "unit name"},
                {"find": "nonexistent snippet", "replace": "x", "reason": "typo"},
            ],
            "fact_check_flags": [{"claim": "systemd unit name", "reason": "depends on distro", "severity": "warning"}],
        }
    )
    body, flags, ok = apply_review_patch(writer_body, patch_json)
    assert ok is True
    assert "reload `sshd`" in body
    assert any("systemd unit name" in f.claim for f in flags)
    assert any("Unapplied reviewer edit" in f.claim for f in flags)


def test_apply_review_patch_falls_back_to_legacy_full_body() -> None:
    legacy = "## Setup\n\nCorrected text.\n\nNEEDS_FACT_CHECK:\n- version 9.8 | check release notes"
    body, flags, ok = apply_review_patch("old body", legacy)
    assert ok is True
    assert body == "## Setup\n\nCorrected text."
    assert len(flags) == 1 and flags[0].claim == "version 9.8"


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
            env = {e["name"]: e["value"] for e in job["spec"]["template"]["spec"]["containers"][0]["env"]}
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
    flow = NewArticleFlow()
    flow._deps = deps
    flow.state.draft_id = "00000000-0000-0000-0000-000000000001"
    flow.state.document = NewArticleDraft(
        title="SSH test",
        slug_suggestion="ssh-test",
        meta_description="Test meta description for SSH verification.",
        outline=["Test"],
        body_mdx='## Test\n\n```bash verify="sandbox" capture="png"\nsshd -t\n```\n\n```bash verify="sandbox"\nsshd --bad\n```',
    ).model_dump()

    await flow.verify_and_capture()
    doc = flow.state.document
    assert 'verify="' not in doc["body_mdx"]
    assert "![Verified terminal output for sshd -t](/media/seo/captures/lab-1.png)" in doc["body_mdx"]
    assert len(uploaded) == 1
    assert any(f["severity"] == "error" and "unknown flag --bad" in f["reason"] for f in doc["fact_check_flags"])
