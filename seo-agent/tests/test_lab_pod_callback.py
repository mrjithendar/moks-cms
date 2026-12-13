"""Lab callbacks go to the seo-agent pod that started the run (D-252): POD_IP when set, else the Service URL."""

from __future__ import annotations

import json
from typing import Any

import pytest

from app.execution.lab import LabManager, starter_callback_base

SERVICE = "http://seo-agent.jithendar.svc.cluster.local:8080"


def _template(tmp_path) -> str:
    p = tmp_path / "sandbox.yaml"
    p.write_text(json.dumps({"spec": {"template": {"spec": {"containers": [{"name": "lab", "image": "moks-cms-lab:test"}]}}}}), encoding="utf-8")
    return str(p)


def _manager(tmp_path, kube: Any = None, **kw: Any) -> LabManager:
    return LabManager(kube or object(), namespace="jithendar", sandbox_template_path=_template(tmp_path), k3s_ro_template_path="", callback_base_url=SERVICE + "/", starter="seo-agent-abc", timeout_s=5, **kw)  # type: ignore[arg-type]


def test_pod_ip_replaces_the_service_and_keeps_its_port() -> None:
    assert starter_callback_base(SERVICE, "10.42.1.17") == "http://10.42.1.17:8080"
    assert starter_callback_base("http://seo-agent:9000/", "10.42.1.17") == "http://10.42.1.17:9000"
    assert starter_callback_base("http://seo-agent", "10.42.1.17") == "http://10.42.1.17:8080"


def test_ipv6_pod_ip_is_bracketed() -> None:
    assert starter_callback_base(SERVICE, "fd00:10:42::1a") == "http://[fd00:10:42::1a]:8080"


@pytest.mark.parametrize("ip", ["", "  ", "not-an-ip", "$(status.podIP)"])
def test_no_or_bad_pod_ip_falls_back_to_the_service(ip: str) -> None:
    assert starter_callback_base(SERVICE + "/", ip) == SERVICE


def test_manager_reads_pod_ip_from_the_environment(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("POD_IP", "10.42.3.9")
    assert _manager(tmp_path).callback_base_url == "http://10.42.3.9:8080"
    monkeypatch.delenv("POD_IP")
    assert _manager(tmp_path).callback_base_url == SERVICE


class _Kube:
    def __init__(self) -> None:
        self.created: list[dict[str, Any]] = []
        self.mgr: LabManager | None = None

    async def create_job(self, namespace: str, job: dict[str, Any]) -> None:
        self.created.append(job)
        env = _env(job)
        assert self.mgr is not None
        self.mgr.submit_callback(env["LAB_CALLBACK_URL"].rsplit("/", 1)[-1], env["LAB_CALLBACK_TOKEN"], {"exit_code": 0, "stdout": "jq-1.7", "stderr": ""})

    async def delete_job(self, namespace: str, name: str) -> None:
        return None


def _env(job: dict[str, Any]) -> dict[str, Any]:
    return {e["name"]: e.get("value") for e in job["spec"]["template"]["spec"]["containers"][0]["env"]}


@pytest.mark.parametrize(("pod_ip", "base"), [("10.42.3.9", "http://10.42.3.9:8080"), ("fd00::9", "http://[fd00::9]:8080"), ("", SERVICE)])
async def test_a_command_job_calls_back_to_the_pod_that_started_it(tmp_path, pod_ip: str, base: str) -> None:
    kube = _Kube()
    mgr = _manager(tmp_path, kube=kube, pod_ip=pod_ip)
    kube.mgr = mgr
    res = await mgr.run(mode="sandbox", command="jq --version", capture="none", run_hint="t")
    assert res["exit_code"] == 0
    url = _env(kube.created[0])["LAB_CALLBACK_URL"]
    assert url.startswith(f"{base}/internal/lab/callback/")


async def test_a_research_job_calls_back_and_reaches_its_tools_on_the_pod_ip(tmp_path) -> None:
    template = tmp_path / "research.yaml"
    template.write_text(json.dumps({"spec": {"template": {"spec": {"containers": [{"name": "lab", "image": "lab:{build}"}]}}}}), encoding="utf-8")
    created: list[dict[str, Any]] = []

    class Kube:
        async def create_job(self, namespace: str, job: dict[str, Any]) -> None:
            created.append(job)
            env = _env(job)
            mgr.submit_callback(env["LAB_CALLBACK_URL"].rsplit("/", 1)[-1], env["LAB_CALLBACK_TOKEN"], {"exit_code": 0, "result_text": "{}"})

        async def delete_job(self, namespace: str, name: str) -> None:
            return None

    class Tools:
        def __init__(self) -> None:
            self.calls: list[Any] = []

    mgr = LabManager(Kube(), namespace="jithendar", sandbox_template_path="", k3s_ro_template_path="", callback_base_url=SERVICE, research_template_path=str(template),  # type: ignore[arg-type]
                     research_tools=lambda run_id, on_source: Tools(), research_llm_base_url="http://litellm:4000", research_model="lab-research", research_max_turns=3,
                     research_timeout_s=60, starter="seo-agent-abc", pod_ip="10.42.3.9")
    await mgr.research(question="q?", run_id="run-1")
    env = _env(created[0])
    assert env["LAB_CALLBACK_URL"].startswith("http://10.42.3.9:8080/internal/lab/callback/")
    assert env["LAB_RESEARCH_MCP_URL"].startswith("http://10.42.3.9:8080/internal/lab/research-mcp/")
