"""GET /internal/lab/settings (D-266, KAN-108): the lab's tools, packages, cache, emulators and settings, read-only."""

from __future__ import annotations

import json
import threading
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest

from app import lab_settings
from app.execution.lab import LabManager
from app.execution.lab_pool import FALLBACKS, POOL
from app.execution.lab_tools import catalogue
from tests.conftest import settings


async def _no_manifest(url: str) -> dict[str, Any]:
    raise AssertionError("the cache is off: nothing to fetch")


async def test_it_lists_every_tool_set_and_npm_tool_from_the_repo() -> None:
    out = await lab_settings.describe(settings(), configured=False, demand={}, longest_run_s=None, env={}, fetch=_no_manifest)
    names = [t["name"] for t in out["tools"]["items"]]
    assert names == [t.name for t in catalogue().tools]
    terraform = next(t for t in out["tools"]["items"] if t["name"] == "terraform")
    assert terraform["install"] in ("image", "cache") and terraform["fallbacks"] == ["tofu"] and terraform["version"]
    assert out["tools"]["source"] == "seo-agent/app/data/lab_tools.toml"
    sets = {s["name"]: s for s in out["python_sets"]["items"]}
    assert "boto3" in sets["boto3"]["modules"] and "ansible" in sets["devops"]["commands"]
    npm = {t["name"]: t for t in out["npm_tools"]["items"]}
    assert npm["cdk"]["package"].startswith("aws-cdk ") and npm["cdk"]["commands"] == ["cdk"]
    assert out["cache"]["error"] and "SEO_LAB_TOOL_CACHE_URL" in out["cache"]["error"] and out["cache"]["manifest"] is None


async def test_emulators_show_the_pool_with_fallbacks_the_sidecars_and_their_demand() -> None:
    s = settings(lab_pool_emulators=("redpanda", "browser"), lab_emulators=("all",))
    out = await lab_settings.describe(s, configured=True, demand={"lab-pool-redpanda": 2, "lab-pool-kafka": 1}, longest_run_s=600, env={}, fetch=_no_manifest)
    pool = {e["name"]: e for e in out["emulators"]["pool"]["items"]}
    assert list(pool) == list(POOL)
    assert pool["redpanda"]["enabled"] and pool["browser"]["enabled"] and not pool["opensearch"]["enabled"]
    assert pool["redpanda"]["demand"] == 2 and pool["redpanda"]["fallback"] == {"name": "kafka", "service": "lab-pool-kafka", "demand": 1}
    assert pool["opensearch"]["fallback"]["name"] == FALLBACKS["opensearch"].name and pool["keycloak"]["fallback"] is None
    sidecars = out["emulators"]["sidecars"]["items"]
    assert sidecars and all(e["enabled"] for e in sidecars)  # "all"


async def test_settings_say_the_value_in_effect_whether_it_is_set_and_where() -> None:
    s = settings(lab_job_timeout_s=60, lab_start_timeout_s=180, lab_tool_cache_url="http://cache:8080", lab_pool_wake_s=240)
    env = {"SEO_LAB_JOB_TIMEOUT_SECONDS": "60", "SEO_LAB_START_TIMEOUT_SECONDS": "180", "SEO_LAB_POOL_WAKE_SECONDS": "240"}

    async def manifest(url: str) -> dict[str, Any]:
        assert url == "http://cache:8080"
        return {"files": [], "mirrors": ["npm", "pypi"]}

    out = await lab_settings.describe(s, configured=True, demand={}, longest_run_s=900, env=env, fetch=manifest)
    rows = {r["label"]: r for r in out["settings"]}
    assert rows["Job timeout (the command)"] == {**rows["Job timeout (the command)"], "key": "SEO_LAB_JOB_TIMEOUT_SECONDS", "value": 60, "set": True, "where": "seo-agent-config"}
    assert rows["Install time"]["value"] == 180 and rows["Install time"]["set"] is False  # unset: the start timeout (D-273)
    assert rows["Emulator pool wake"]["value"] == 240
    assert rows["Tool cache wake"]["set"] is False and rows["Tool cache wake"]["value"] == 0  # unset: the default
    assert rows["BuildKit (image builds)"]["value"] is False
    assert rows["Research mode"]["value"] is False and "SEO_LAB_RESEARCH_MODEL" in rows["Research mode"]["note"]
    assert rows["Longest a lab run may take"]["value"] == 900
    assert out["cache"]["manifest"]["mirrors"] == ["npm", "pypi"] and out["cache"]["error"] is None


async def test_a_cache_that_does_not_answer_is_an_error_not_a_failure() -> None:
    async def asleep(url: str) -> dict[str, Any]:
        raise ConnectionRefusedError("connection refused")

    out = await lab_settings.cache(settings(lab_tool_cache_url="http://cache:8080"), asleep)
    assert out["manifest"] is None and "ConnectionRefusedError" in out["error"]


def test_a_missing_package_folder_gives_no_version(tmp_path: Path) -> None:
    (tmp_path / "npm").mkdir()
    (tmp_path / "npm" / "npm-tools.toml").write_text('[tools.x]\ncommands = ["x"]\n')
    assert lab_settings.npm_tools(tmp_path)["items"] == [{"name": "x", "package": "", "commands": ["x"], "modules": []}]
    assert lab_settings.python_sets(tmp_path)["items"] == []


def test_the_cache_manifest_names_its_mirrors_and_skipped_files(tmp_path: Path) -> None:
    from app.tool_cache import ToolCache, make_handler
    from app.tool_mirrors import Mirrors

    cache = ToolCache(catalogue(), tmp_path, download=lambda url: b"")
    mirrors = Mirrors(tmp_path, frozenset({"pypi", "npm"}), tmp_path)
    server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(cache, mirrors))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{server.server_address[1]}/manifest", timeout=5) as r:
            doc = json.loads(r.read())
    finally:
        server.shutdown()
    assert doc["mirrors"] == ["npm", "pypi"] and doc["skipped"] == {} and isinstance(doc["files"], list)


def test_the_endpoint_needs_the_agent_token() -> None:
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from app.execution.lab import lab_run_token
    from app.llm import FakeLlm, MemorySpendStore, UsageLedger
    from app.main import create_app, memory_container
    from tests.conftest import FakeWebApp

    c = memory_container(settings(), llm=FakeLlm(UsageLedger(MemorySpendStore())), web=FakeWebApp())
    c.lab = LabManager(None, namespace="jithendar", sandbox_template_path="", k3s_ro_template_path="", callback_base_url="http://cb")  # type: ignore[arg-type]
    with TestClient(create_app(c)) as client:
        assert client.get("/internal/lab/settings").status_code == 401
        # The lab run token a flow-run pod holds is not enough: this is for the web app.
        assert client.get("/internal/lab/settings", headers={"Authorization": f"Bearer {lab_run_token('c' * 40)}"}).status_code == 401
        r = client.get("/internal/lab/settings", headers={"Authorization": f"Bearer {'t' * 40}"})
        assert r.status_code == 200
        body = r.json()
        assert body["configured"] is True and body["configmap"] == "seo-agent-config"
        assert {"tools", "python_sets", "npm_tools", "cache", "emulators", "settings"} <= set(body)
        assert "tool_cache" in body["emulators"]["demand"]
