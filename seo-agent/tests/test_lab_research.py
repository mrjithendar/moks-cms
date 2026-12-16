"""The lab's research mode (D-232, KAN-97): the Claude Code CLI researches one question in a lab pod, with research
tools served by the agent over MCP (the run's own token), models through LiteLLM with the lab's own key."""

from __future__ import annotations

import json
import subprocess
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from app import lab_runner
from app.config import load_settings
from app.execution.lab import LabManager, LabValidationError, build_lab_job
from app.lab_research import (
    ALLOWED_CLI_TOOLS,
    DENIED_CLI_TOOLS,
    SYSTEM_RULES,
    ResearchGate,
    ResearchJob,
    build_research_mcp,
    cli_usage,
    lab_research_on,
    research_cost,
    shape_result,
)
from app.tools import LAB_RESEARCH, ToolContext
from tests.conftest import settings

READY = {
    "SEO_LAB_RESEARCH_JOB_TEMPLATE": "/etc/seo-agent/lab-templates/research-job.yaml",
    "SEO_LAB_RESEARCH_LLM_BASE_URL": "http://litellm.rag.svc.cluster.local:4000/",
    "SEO_LAB_RESEARCH_MODEL": "lab-research",
    "SEO_LAB_RESEARCH_MAX_TURNS": "12",
    "SEO_LAB_RESEARCH_TIMEOUT_SECONDS": "300",
}


def test_the_mode_is_off_until_every_owner_setting_is_there() -> None:
    off = load_settings({})
    assert off.lab_research_missing() == list(READY) and off.lab_research_crew is False
    on = load_settings({**READY, "SEO_LAB_RESEARCH_CREW": "true"})
    assert on.lab_research_missing() == [] and on.lab_research_llm_base_url == "http://litellm.rag.svc.cluster.local:4000"
    assert (on.lab_research_max_turns, on.lab_research_timeout_s, on.lab_research_crew) == (12, 300, True)
    assert lab_research_on(replace(on, lab_manager_url="http://seo-agent:8080")) is True
    assert lab_research_on(replace(on, lab_manager_url="")) is False  # no lab to ask
    assert lab_research_on(replace(on, lab_research_crew=False, lab_manager_url="http://seo-agent:8080")) is False
    assert lab_research_on(replace(on, lab_research_model="", lab_manager_url="http://seo-agent:8080")) is False
    # Phase 07, G-AI-2: the research CLI uses the same LiteLLM as everything else, whatever path either URL carries.
    same = load_settings({**READY, "SEO_LAB_RESEARCH_CREW": "true", "LITELLM_BASE_URL": "http://litellm.rag.svc.cluster.local:4000/v1"})
    assert same.lab_research_missing() == []
    other = load_settings({**READY, "SEO_LAB_RESEARCH_CREW": "true", "LITELLM_BASE_URL": "http://litellm.rag.svc.cluster.local:4000/v1", "SEO_LAB_RESEARCH_LLM_BASE_URL": "https://api.anthropic.com"})
    assert other.lab_research_missing() == ["SEO_LAB_RESEARCH_LLM_BASE_URL (on the LITELLM_BASE_URL host)"]
    assert lab_research_on(replace(other, lab_manager_url="http://seo-agent:8080")) is False


def test_the_cli_tool_lists_are_the_same_in_the_pod_and_the_agent() -> None:
    assert lab_runner.RESEARCH_ALLOWED == ALLOWED_CLI_TOOLS
    assert lab_runner.RESEARCH_DENIED == DENIED_CLI_TOOLS
    assert lab_runner.RESEARCH_RULES == SYSTEM_RULES
    assert not {"Bash", "WebFetch", "WebSearch", "Edit", "Write"} & set(ALLOWED_CLI_TOOLS)


def test_a_research_job_has_no_kubernetes_token_and_no_tool_cache() -> None:
    template = {"spec": {"template": {"spec": {"containers": [{"name": "lab", "image": "lab:{build}", "env": [{"name": "ANTHROPIC_AUTH_TOKEN", "valueFrom": {"secretKeyRef": {"name": "seo-lab-research", "key": "litellm-key", "optional": True}}}]}]}}}}
    job = build_lab_job(template, job_name="seo-lab-research-x", namespace="jithendar", mode="research", command="Research this", capture="none", callback_url="http://cb", callback_token="t", deadline_s=400, ttl_s=60, tool_cache_url="http://cache", extra_env={"LAB_RESEARCH_MCP_URL": "http://seo-agent:8080/internal/lab/research-mcp/abc", "ANTHROPIC_BASE_URL": "http://litellm:4000"})
    pod = job["spec"]["template"]["spec"]
    env = {e["name"]: e for e in pod["containers"][0]["env"]}
    assert pod["automountServiceAccountToken"] is False
    assert "LAB_TOOL_CACHE_URL" not in env
    assert env["LAB_MODE"]["value"] == "research" and env["LAB_RESEARCH_MCP_URL"]["value"].endswith("/abc")
    assert "secretKeyRef" in env["ANTHROPIC_AUTH_TOKEN"]["valueFrom"]  # the key stays in the template's Secret


def test_the_runner_starts_the_cli_locked_down(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    seen: dict[str, Any] = {}

    def fake_run(argv, cwd, env, **kw):  # type: ignore[no-untyped-def]
        seen.update(argv=argv, env=env, mcp=json.loads(Path(argv[argv.index("--mcp-config") + 1]).read_text()))
        answer = {"type": "result", "subtype": "success", "is_error": False, "num_turns": 4, "total_cost_usd": 0.12, "result": '{"summary": "s"}'}
        return subprocess.CompletedProcess(argv, 0, json.dumps(answer), "")

    assert lab_runner.run_research("q", 60, str(tmp_path), runner=fake_run)["exit_code"] == 2  # nothing set up: never runs
    for k, v in {"LAB_RESEARCH_MCP_URL": "http://seo-agent:8080/internal/lab/research-mcp/j1", "LAB_CALLBACK_TOKEN": "tok", "LAB_RESEARCH_MAX_TURNS": "7", "ANTHROPIC_BASE_URL": "http://litellm:4000", "ANTHROPIC_AUTH_TOKEN": "lab-key", "ANTHROPIC_MODEL": "lab-research"}.items():
        monkeypatch.setenv(k, v)
    out = lab_runner.run_research("Question?", 60, str(tmp_path), runner=fake_run)
    assert out == {"exit_code": 0, "result_text": '{"summary": "s"}', "cli": {"subtype": "success", "is_error": False, "num_turns": 4, "total_cost_usd": 0.12, "duration_ms": None, "usage": None}, "stderr": ""}
    argv = seen["argv"]
    assert argv[:3] == ["claude", "-p", "Question?"] and argv[argv.index("--max-turns") + 1] == "7" and argv[argv.index("--model") + 1] == "lab-research"
    assert "--strict-mcp-config" in argv and argv[argv.index("--disallowedTools") + 1].startswith("WebFetch,WebSearch,Bash")
    assert seen["mcp"] == {"mcpServers": {"research": {"type": "http", "url": "http://seo-agent:8080/internal/lab/research-mcp/j1", "headers": {"Authorization": "Bearer tok"}}}}
    assert "LAB_CALLBACK_TOKEN" not in seen["env"] and seen["env"]["DISABLE_AUTOUPDATER"] == "1" and seen["env"]["HOME"].startswith(str(tmp_path))


class _Ctx:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str]] = [("web_search", "kubernetes 1.36 release")]


def test_only_sources_a_tool_fetched_count_as_read() -> None:
    job = ResearchJob("j", "t", _Ctx(), read={"https://kubernetes.io/releases/": "Releases"})
    answer = {"summary": "K8s 1.36 is out.", "findings": [{"claim": "1.36 released", "sources": ["https://kubernetes.io/releases/#v1-36", "https://blog.example/made-up"]}], "sources": [{"url": "https://kubernetes.io/releases/", "title": "Releases"}, {"url": "https://blog.example/made-up"}], "commands": [], "open_questions": ["date?"]}
    r = shape_result({"exit_code": 0, "result_text": "Here you go:\n" + json.dumps(answer), "cli": {"num_turns": 3, "total_cost_usd": 0.05}}, job)
    assert r["status"] == "answered" and r["untrusted"] is True and r["turns"] == 3
    assert r["findings"][0]["sources"] == [{"url": "https://kubernetes.io/releases/#v1-36", "read": True}, {"url": "https://blog.example/made-up", "read": False}]
    assert [s["read"] for s in r["sources"]] == [True, False]
    assert r["tool_calls"] == [{"tool": "web_search", "input": "kubernetes 1.36 release"}] and r["pages_read"] == [{"url": "https://kubernetes.io/releases/", "title": "Releases"}]
    assert shape_result({"exit_code": 0, "result_text": "no json here"}, job)["status"] == "unparsed"
    assert shape_result({"exit_code": 1, "stderr": "401 from LiteLLM"}, job)["reason"] == "401 from LiteLLM"
    assert shape_result({"exit_code": 124, "timed_out": True, "stderr": "slow"}, job)["status"] == "failed"


class _Kube:
    def __init__(self) -> None:
        self.mgr: LabManager | None = None
        self.created: list[dict[str, Any]] = []
        self.deleted: list[str] = []

    async def create_job(self, namespace: str, job: dict[str, Any]) -> None:
        self.created.append(job)
        mgr = self.mgr
        assert mgr is not None
        job_id = next(iter(mgr._research))
        rj = mgr._research[job_id]
        assert mgr.research_job(job_id, "wrong") is None and mgr.research_job(job_id, rj.token) is rj
        await rj.ctx.fetch_allowlisted_docs("https://kubernetes.io/releases/")  # a research tool fetched a page
        mgr.submit_callback(job_id, rj.token, {"exit_code": 0, "result_text": json.dumps({"summary": "ok", "sources": [{"url": "https://kubernetes.io/releases/", "title": "R"}]}), "cli": {"num_turns": 2}})

    async def delete_job(self, namespace: str, name: str) -> None:
        self.deleted.append(name)


class _Tools:
    def __init__(self, on_source: Any) -> None:
        self.on_source, self.calls = on_source, []

    async def fetch_allowlisted_docs(self, url: str) -> str:
        self.on_source(url, "Releases")
        return "page"


async def test_the_manager_runs_one_research_job_and_closes_its_tools(tmp_path: Path) -> None:
    template = tmp_path / "research.yaml"
    template.write_text(json.dumps({"spec": {"template": {"spec": {"containers": [{"name": "lab", "image": "lab:{build}"}]}}}}), encoding="utf-8")
    kube = _Kube()
    kw: dict[str, Any] = {"namespace": "jithendar", "sandbox_template_path": "", "k3s_ro_template_path": "", "callback_base_url": "http://seo-agent:8080", "research_template_path": str(template), "research_tools": lambda run_id, on_source: _Tools(on_source)}
    off = LabManager(kube, **kw)  # type: ignore[arg-type]
    with pytest.raises(LabValidationError, match="off until these are set: SEO_LAB_RESEARCH_LLM_BASE_URL, SEO_LAB_RESEARCH_MODEL"):
        await off.research(question="q?", run_id="r1")
    mgr = LabManager(kube, **kw, research_llm_base_url="http://litellm:4000", research_model="lab-research", research_max_turns=5, research_timeout_s=60)  # type: ignore[arg-type]
    kube.mgr = mgr
    with pytest.raises(LabValidationError, match="belongs to a flow run"):
        await mgr.research(question="q?", run_id="")
    r = await mgr.research(question="What changed in Kubernetes 1.36?", run_id="run-1", run_hint="run-1")
    assert r["status"] == "answered" and r["sources"] == [{"url": "https://kubernetes.io/releases/", "title": "R", "read": True}]
    env = {e["name"]: e.get("value") for e in kube.created[0]["spec"]["template"]["spec"]["containers"][0]["env"]}
    assert env["LAB_MODE"] == "research" and env["LAB_RESEARCH_MAX_TURNS"] == "5" and env["ANTHROPIC_MODEL"] == "lab-research"
    assert env["LAB_RESEARCH_MCP_URL"].startswith("http://seo-agent:8080/internal/lab/research-mcp/")
    assert "What changed in Kubernetes 1.36?" in env["LAB_COMMAND"]
    assert mgr._research == {} and mgr._pending == {} and kube.deleted  # the run's tools close with it
    # D-406: a research Job is pinned to the dedicated Lab worker like every Lab Job.
    from app.execution.lab_placement import placement_problems

    assert placement_problems({**kube.created[0], "kind": "Job"}) == []


def test_the_research_tools_answer_only_the_runs_own_token() -> None:
    from starlette.applications import Starlette
    from starlette.routing import Mount
    from starlette.testclient import TestClient

    class Ctx:
        def __init__(self) -> None:
            self.calls: list[tuple[str, str]] = []

        async def web_search(self, query: str) -> str:
            return f"results for {query}"

    job = ResearchJob("j1", "tok", Ctx())
    mcp = build_research_mcp()
    gate = ResearchGate(mcp.streamable_http_app(), lambda job_id, token: job if (job_id, token) == ("j1", "tok") else None)

    from contextlib import asynccontextmanager

    @asynccontextmanager
    async def lifespan(_app: Any):  # type: ignore[no-untyped-def]
        async with mcp.session_manager.run():
            yield

    app = Starlette(routes=[Mount("/internal/lab/research-mcp", gate)], lifespan=lifespan)
    hdr = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json"}
    call = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "web_search", "arguments": {"query": "k8s"}}}
    with TestClient(app) as client:
        assert client.post("/internal/lab/research-mcp/j1/", json=call, headers={**hdr, "Authorization": "Bearer nope"}).status_code == 401
        assert client.post("/internal/lab/research-mcp/j2/", json=call, headers={**hdr, "Authorization": "Bearer tok"}).status_code == 401
        listed = client.post("/internal/lab/research-mcp/j1/", json={"jsonrpc": "2.0", "id": 0, "method": "tools/list"}, headers={**hdr, "Authorization": "Bearer tok"})
        assert listed.status_code == 200, listed.text
        assert {t["name"] for t in listed.json()["result"]["tools"]} == {"web_search", "official_site", "fetch_page", "release_versions", "search_site", "search_knowledge"}
        r = client.post("/internal/lab/research-mcp/j1/", json=call, headers={**hdr, "Authorization": "Bearer tok"})
        assert r.status_code == 200 and r.json()["result"]["content"][0]["text"] == "results for k8s"


async def test_the_researcher_tool_refuses_unless_switched_on_and_keeps_only_read_sources() -> None:
    off = ToolContext(None, None, ())
    assert "lab_research_refused" in await off.lab_research("What is new?")
    seen: list[str] = []

    async def ask(q: str) -> dict[str, Any]:
        return {"status": "answered", "sources": [{"url": "https://kubernetes.io/a", "title": "A", "read": True}, {"url": "https://x.example/b", "read": False}]}

    reset = LAB_RESEARCH.set(ask)
    try:
        ctx = ToolContext(None, None, (), on_source=lambda u, t: seen.append(u))
    finally:
        LAB_RESEARCH.reset(reset)
    out = await ctx.lab_research("What changed in Kubernetes 1.36?")
    assert "https://kubernetes.io/a" in out and seen == ["https://kubernetes.io/a"]  # the unread source is not counted as read


async def test_a_research_run_counts_toward_the_crew_token_cap() -> None:
    """G-AI-3: inside a crew run, each lab research run's tokens and cost go into the run's totals and its token cap;
    once the cap is reached the tool refuses to start another research run."""
    from app.crews.common import CrewRun

    asked: list[str] = []

    async def ask(q: str) -> dict[str, Any]:
        asked.append(q)
        return {"status": "answered", "cost_usd": 0.4, "usage": {"input_tokens": 6000, "output_tokens": 1000, "cache_read_tokens": 40000}, "sources": []}

    reset = LAB_RESEARCH.set(ask)
    try:
        ctx = ToolContext(None, None, ())
    finally:
        LAB_RESEARCH.reset(reset)
    run = CrewRun(max_tokens=10_000)
    ctx.crew_run = run
    await ctx.lab_research("What changed in Kubernetes 1.36?")
    assert (run.tokens, run.capped_tokens, round(run.cost_usd, 2)) == (47_000, 7_000, 0.4)  # cache reads are not capped
    await ctx.lab_research("What changed in Terraform 1.14?")
    assert run.capped_tokens == 14_000
    out = await ctx.lab_research("What changed in Python 3.14?")
    assert "lab_research_refused" in out and "token cap" in out and len(asked) == 2


def test_the_researcher_gets_the_tool_only_when_switched_on() -> None:
    from app.flows.content_research import researcher_spec

    assert "lab_research" not in researcher_spec({}).tools
    spec = researcher_spec({}, lab_research=True)
    assert "lab_research" in spec.tools and spec.prompt_version.endswith("+lab")


def test_the_endpoint_says_which_settings_are_missing() -> None:
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from app.execution.lab import lab_run_token
    from app.llm import FakeLlm, MemorySpendStore, UsageLedger
    from app.main import create_app, memory_container
    from tests.conftest import FakeWebApp

    c = memory_container(settings(), llm=FakeLlm(UsageLedger(MemorySpendStore())), web=FakeWebApp())
    c.lab = LabManager(None, namespace="jithendar", sandbox_template_path="", k3s_ro_template_path="", callback_base_url="http://cb")  # type: ignore[arg-type]
    body = {"question": "What changed?", "run_id": "r1"}
    with TestClient(create_app(c)) as client:
        assert client.post("/internal/lab/research", json=body).status_code == 401
        r = client.post("/internal/lab/research", json=body, headers={"Authorization": f"Bearer {lab_run_token('c' * 40)}"})
        assert r.status_code == 503 and "SEO_LAB_RESEARCH_JOB_TEMPLATE" in r.json()["detail"]
        assert client.post("/internal/lab/research-mcp/x/", json={}, headers={"Authorization": "Bearer y"}).status_code == 401


def test_a_research_run_reports_its_tokens_and_cost() -> None:
    """G-AI-3: the CLI's token usage reaches the researcher's answer, so the run can count it; an older lab image that
    sends no usage still reports its cost."""
    job = ResearchJob("j", "t", _Ctx(), read={})
    usage = {"input_tokens": 1200, "output_tokens": 300, "cache_read_input_tokens": 5000, "cache_creation_input_tokens": 800, "server_tool_use": {"web_search_requests": 0}}
    r = shape_result({"exit_code": 0, "result_text": json.dumps({"summary": "s"}), "cli": {"num_turns": 3, "total_cost_usd": 0.07, "usage": usage}}, job)
    assert r["usage"] == {"input_tokens": 1200, "output_tokens": 300, "cache_read_tokens": 5000, "cache_write_tokens": 800}
    assert research_cost(r) == (0.07, r["usage"])
    old = shape_result({"exit_code": 0, "result_text": json.dumps({"summary": "s"}), "cli": {"total_cost_usd": 0.02}}, job)
    assert old["usage"] == {} and research_cost(old) == (0.02, {})
    assert research_cost({"cost_usd": None}) == (0.0, {}) and research_cost({"cost_usd": float("nan")}) == (0.0, {}) and research_cost({"cost_usd": True}) == (0.0, {})
    assert cli_usage({"input_tokens": -5, "output_tokens": "9", "cache_read_input_tokens": True}) == {}


async def test_a_research_run_is_booked_in_the_ledger_once_with_its_flow_run() -> None:
    """KAN-159 (D-394): Lab research's LiteLLM spend lands in seo_llm_usage with the flow run, so an article's cost and
    the daily drift against LiteLLM include it. The cost is the CLI's (LiteLLM's prices), never estimated. A failed run
    that spent is booked as an error; a run that never started (no cost, no tokens) books nothing."""
    from app.lab_research import book_research
    from app.llm import MemorySpendStore, UsageLedger

    store = MemorySpendStore()
    ledger = UsageLedger(store)
    answered = {"status": "answered", "cost_usd": 0.42, "usage": {"input_tokens": 6000, "output_tokens": 1000, "cache_read_tokens": 40000}}
    assert await book_research(ledger, answered, model="lab-research", run_id="run-1") == pytest.approx(0.42)
    row = store.rows[0]
    assert (row["purpose"], row["model"], row["run_id"], row["agent"], row["outcome"], row["error_code"]) == ("lab_research", "lab-research", "run-1", "lab_research", "ok", None)
    assert (row["cost_usd"], row["input_tokens"], row["output_tokens"], row["cache_read_tokens"]) == (pytest.approx(0.42), 6000, 1000, 40000)

    failed = {"status": "failed", "cost_usd": 0.1, "usage": {"input_tokens": 900}}
    assert await book_research(ledger, failed, model="lab-research", run_id="run-2") == pytest.approx(0.1)
    assert (store.rows[1]["outcome"], store.rows[1]["error_code"]) == ("error", "lab_research_failed")

    never_started = {"status": "failed", "exit_code": 124, "cost_usd": None, "usage": {}}
    assert await book_research(ledger, never_started, model="lab-research", run_id="run-3") == 0.0
    weird = {"status": "answered", "cost_usd": float("nan"), "usage": {"input_tokens": True}}
    assert await book_research(ledger, weird, model="lab-research", run_id="run-4") == 0.0
    assert len(store.rows) == 2


async def test_research_outside_a_crew_cap_is_still_booked_and_a_refused_one_is_not() -> None:
    """KAN-159 failure cases: Lab research a flow asks for outside any crew's token cap is booked like any other run
    (the endpoint books every run it does); a crew's tool refuses over its cap before the lab is asked, so nothing is
    spent and nothing is booked."""
    from app.crews.common import CrewRun
    from app.lab_research import book_research
    from app.llm import MemorySpendStore, UsageLedger

    store = MemorySpendStore()
    ledger = UsageLedger(store)

    async def ask(q: str) -> dict[str, Any]:  # what the endpoint does: research, then book
        out = {"status": "answered", "cost_usd": 0.3, "usage": {"input_tokens": 9000, "output_tokens": 2000}, "sources": []}
        await book_research(ledger, out, model="lab-research", run_id="run-9")
        return out

    reset = LAB_RESEARCH.set(ask)
    try:
        ctx = ToolContext(None, None, ())
    finally:
        LAB_RESEARCH.reset(reset)
    await ctx.lab_research("No crew cap here: a flow step asked directly")
    assert len(store.rows) == 1 and store.rows[0]["run_id"] == "run-9"
    run = CrewRun(max_tokens=10_000)
    ctx.crew_run = run
    await ctx.lab_research("First under the cap")
    assert "lab_research_refused" in await ctx.lab_research("Over the cap now")
    assert len(store.rows) == 2  # the refused call cost nothing and booked nothing
