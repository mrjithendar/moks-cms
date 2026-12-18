"""What the lab can do and the settings it runs with, read-only (D-266, KAN-108): GET /internal/lab/settings, for the
admin's Settings → AI & SEO → Lab section.

Every value here stays in Git: the tool list (app/data/lab_tools.toml), the Python sets (lab/python-sets.toml), the npm
tools (lab/npm/), the emulator lists (app/data/lab_emulators.toml, app/execution/lab_pool.py) and the environment of
the seo-agent Deployment (ConfigMap seo-agent-config). Each setting says where it is set and whether it is set at all,
so the page shows the unset ones. Nothing is changed from here.

The tool cache's contents come from its GET /manifest (D-236), with the mirrors it serves: the agent may reach the
cache on port 8080 (the cache's NetworkPolicy). A cache that is asleep (scale to zero, D-237) or unreachable gives an
`error` in place of the manifest; this call never wakes it.
"""

from __future__ import annotations

import asyncio
import json
import tomllib
import urllib.request
from collections.abc import Awaitable, Callable, Mapping
from pathlib import Path
from typing import Any

from .config import Settings
from .execution import lab_emulators
from .execution.lab_pool import FALLBACKS, POOL
from .execution.lab_tools import catalogue

TOOLS_FILE = "seo-agent/app/data/lab_tools.toml"
SETS_FILE = "seo-agent/lab/python-sets.toml"
NPM_FILE = "seo-agent/lab/npm/npm-tools.toml"
EMULATORS_FILE = "seo-agent/app/data/lab_emulators.toml"
POOL_FILE = "seo-agent/app/execution/lab_pool.py"
CONFIGMAP = "seo-agent-config"
CACHE_MIRRORS_KEY = "LAB_TOOL_CACHE_MIRRORS"
CACHE_DEPLOYMENT = "lab-tool-cache"
LAB_DIR = Path(__file__).resolve().parents[1] / "lab"  # seo-agent/lab in the repo, /srv/lab in the image
MANIFEST_TIMEOUT_S = 3.0

ManifestFetch = Callable[[str], Awaitable[dict[str, Any]]]


async def fetch_manifest(cache_url: str) -> dict[str, Any]:
    def get() -> dict[str, Any]:
        with urllib.request.urlopen(f"{cache_url}/manifest", timeout=MANIFEST_TIMEOUT_S) as r:  # noqa: S310 - in-cluster URL from settings
            data = json.loads(r.read(4 << 20))
        if not isinstance(data, dict):
            raise ValueError("the manifest is not a JSON object")
        return data

    return await asyncio.to_thread(get)


def _toml(path: Path) -> dict[str, Any]:
    try:
        return tomllib.loads(path.read_text(encoding="utf-8"))
    except (OSError, tomllib.TOMLDecodeError):
        return {}


def _npm_version(tool_dir: Path) -> str:
    """The one exact version lab/npm/<tool>/package.json names ("" when the folder is not in this image)."""
    try:
        deps = json.loads((tool_dir / "package.json").read_text(encoding="utf-8")).get("dependencies") or {}
    except (OSError, ValueError):
        return ""
    return next((f"{k} {v}" for k, v in deps.items()), "")


def tools() -> dict[str, Any]:
    cat = catalogue()
    return {
        "source": TOOLS_FILE,
        "base_commands": list(cat.base_commands),
        "python_modules": list(cat.python_modules),
        "items": [
            {"name": t.name, "version": t.version, "install": t.install, "fallbacks": list(t.fallbacks), "compat": t.compat, "provides": list(t.provides)}
            for t in cat.tools
        ],
    }


def python_sets(lab_dir: Path = LAB_DIR) -> dict[str, Any]:
    raw = _toml(lab_dir / "python-sets.toml").get("sets") or {}
    return {
        "source": SETS_FILE,
        "items": [{"name": name, "modules": list(s.get("modules") or ()), "commands": list(s.get("commands") or ())} for name, s in raw.items()],
    }


def npm_tools(lab_dir: Path = LAB_DIR) -> dict[str, Any]:
    raw = _toml(lab_dir / "npm" / "npm-tools.toml").get("tools") or {}
    return {
        "source": NPM_FILE,
        "items": [
            {"name": name, "package": _npm_version(lab_dir / "npm" / name), "commands": list(t.get("commands") or ()), "modules": list(t.get("modules") or ())}
            for name, t in raw.items()
        ],
    }


def emulators(s: Settings, demand: Mapping[str, int]) -> dict[str, Any]:
    pool_on = set(s.lab_pool_emulators)
    pool = []
    for e in POOL.values():
        fb = FALLBACKS.get(e.name)
        pool.append({
            "name": e.name, "service": e.service, "enabled": e.name in pool_on, "demand": int(demand.get(e.service, 0)),
            "fallback": {"name": fb.name, "service": fb.service, "demand": int(demand.get(fb.service, 0))} if fb else None,
        })
    try:
        catalogue_ = lab_emulators.emulators()
        error = ""
    except (OSError, ValueError) as e:
        catalogue_, error = {}, str(e)[:300]
    sidecar_on = set(lab_emulators.enabled_names(list(s.lab_emulators), catalogue_))
    sidecars = [
        {"name": e.name, "about": e.about, "enabled": e.name in sidecar_on, "cpu": s.lab_emulator_cpu or e.cpu, "memory": s.lab_emulator_memory or e.memory}
        for e in catalogue_.values()
    ]
    return {
        "pool": {"source": POOL_FILE, "setting": "SEO_LAB_POOL_EMULATORS", "items": pool},
        "sidecars": {"source": EMULATORS_FILE, "setting": "SEO_LAB_EMULATORS", "items": sidecars, "error": error or None},
        "demand": dict(demand),
    }


def _row(key: str, label: str, value: Any, env: Mapping[str, str], *, unit: str = "", note: str = "", where: str = CONFIGMAP) -> dict[str, Any]:
    """`set`: whether the deployment gives the key (False = the code's default is in effect)."""
    return {"key": key, "label": label, "value": value, "unit": unit, "set": bool(env.get(key, "").strip()), "where": where, "note": note}


def _derived(label: str, value: Any, note: str, unit: str = "") -> dict[str, Any]:
    """A value worked out from other settings: no key of its own (`set` is None)."""
    return {"key": "", "label": label, "value": value, "unit": unit, "set": None, "where": "", "note": note}


def limits(s: Settings, env: Mapping[str, str], longest_run_s: int | None) -> list[dict[str, Any]]:
    """The settings in effect: value after the agent's clamps, whether the deployment sets it, and where."""
    install_s = (s.lab_install_timeout_s or s.lab_start_timeout_s) if s.lab_tool_cache_url else 0
    build_on = bool(s.lab_build_image and s.lab_build_memory_limit and s.lab_build_state_size)
    research_missing = s.lab_research_missing()
    rows = [
        _row("SEO_LAB_VERIFICATION_ENABLED", "Lab fact-check", s.lab_verification_enabled, env),
        _row("SEO_LAB_JOB_TIMEOUT_SECONDS", "Job timeout (the command)", s.lab_job_timeout_s, env, unit="s", note="5 to 180"),
        _row("SEO_LAB_START_TIMEOUT_SECONDS", "Start timeout (pod start)", s.lab_start_timeout_s or s.lab_job_timeout_s, env, unit="s", note="unset = the job timeout"),
        _row("SEO_LAB_RESTART_RETRY_SECONDS", "Retry after a seo-agent restart", s.lab_restart_retry_s, env, unit="s", note="one more try for a run the restart dropped, 0 to 120 (KAN-188)"),
        _row("SEO_LAB_INSTALL_TIMEOUT_SECONDS", "Install time", install_s, env, unit="s", note="unset = the start timeout while the tool cache is on, else 0 (D-254, D-273)"),
        _row("SEO_LAB_INSTALL_ATTEMPTS", "Install attempts", s.lab_install_attempts, env),
        _row("SEO_LAB_INSTALL_WAIT_SECONDS", "Wait between install attempts", s.lab_install_wait_s, env, unit="s"),
        _row("SEO_LAB_TOOL_CACHE_URL", "Tool cache", s.lab_tool_cache_url or "off", env),
        _row("SEO_LAB_TOOL_CACHE_WAKE_SECONDS", "Tool cache wake", s.lab_tool_cache_wake_s, env, unit="s", note="0 = always on, no wait"),
        _row("SEO_LAB_POOL_WAKE_SECONDS", "Emulator pool wake", s.lab_pool_wake_s, env, unit="s", note="0 = always on, no wait"),
        _row("SEO_LAB_BROWSER_MAX_PARALLEL", "Browser runs at once", s.lab_browser_max_parallel or "no limit", env, note="over it a run waits up to the start timeout (D-268)"),
        _row("SEO_LAB_FAILOVER", "Failover order", ", ".join(s.lab_failover) or "off", env, note="digest and qemu only; node and arch are skipped, Lab Jobs run only on linux-lab (D-233, D-264, D-406)"),
        _row("SEO_LAB_QUEUE_WAIT_SECONDS", "Queue wait for linux-lab", s.lab_queue_wait_s or s.lab_start_timeout_s or s.lab_job_timeout_s, env, unit="s", note="unset = the start timeout; then the run does not start, no fallback (D-406)"),
        _row("SEO_LAB_DISPATCH_PAUSED", "Lab dispatch paused", s.lab_dispatch_paused, env, note="the rollback switch: runs queue, nothing is created (D-406)"),
        _row("SEO_LAB_JOB_TTL_SECONDS", "Finished Job kept for", s.lab_job_ttl_s, env, unit="s"),
        _row("SEO_LAB_MAX_COMMANDS", "Commands per draft", s.lab_max_commands, env),
        _row("SEO_LAB_MAX_GIFS", "Recordings per draft", s.lab_max_gifs, env),
        _row("SEO_LAB_EXPECT_SIMILARITY", "Expected output similarity", s.lab_expect_similarity if s.lab_expect_similarity is not None else "unset", env, note="0 to 1; unset = exact, regex and ellipsis matches only (KAN-125, no default)"),
        _row("SEO_LAB_EMULATOR_MAX_RUNS", "Runs with emulators or the large size at once", s.lab_emulator_max_runs or "no limit", env),
        _row("SEO_LAB_LARGE_CPU", "Large run CPU", s.lab_large_cpu, env, note="size=\"large\" runs (D-288)"),
        _row("SEO_LAB_LARGE_MEMORY", "Large run memory", s.lab_large_memory, env, note="size=\"large\" runs (D-288)"),
        _row("SEO_LAB_VCLUSTER_NAMESPACES", "vCluster slot namespaces", ", ".join(s.lab_vcluster_namespaces) or "off", env, note="one throwaway cluster per namespace at a time, per cluster=\"vcluster\" run (D-302, D-325)"),
        _row("SEO_LAB_VCLUSTER_TEMPLATE", "vCluster template", s.lab_vcluster_template or "off", env, note="the rendered vCluster chart (D-302)"),
        _row("SEO_LAB_EMULATOR_CPU", "Emulator CPU (every sidecar)", s.lab_emulator_cpu or "per emulator", env),
        _row("SEO_LAB_EMULATOR_MEMORY", "Emulator memory (every sidecar)", s.lab_emulator_memory or "per emulator", env),
        _derived("BuildKit (image builds)", build_on, "on when SEO_LAB_BUILD_MEMORY_LIMIT and SEO_LAB_BUILD_STATE_SIZE are set (D-239)"),
        _row("SEO_LAB_BUILD_IMAGE", "BuildKit image", s.lab_build_image, env, note="unset = the image the code pins"),
        _row("SEO_LAB_BUILD_MEMORY_LIMIT", "BuildKit memory", s.lab_build_memory_limit or "unset", env),
        _row("SEO_LAB_BUILD_STATE_SIZE", "BuildKit state size", s.lab_build_state_size or "unset", env),
        _row("SEO_LAB_BUILD_CPU_LIMIT", "BuildKit CPU", s.lab_build_cpu_limit or "unset", env),
        _derived("Research mode", not research_missing, f"off until set: {', '.join(research_missing)}" if research_missing else "every research setting is set (D-232)"),
        _row("SEO_LAB_RESEARCH_MODEL", "Research model alias", s.lab_research_model or "unset", env),
        _row("SEO_LAB_RESEARCH_MAX_TURNS", "Research turns", s.lab_research_max_turns or "unset", env),
        _row("SEO_LAB_RESEARCH_TIMEOUT_SECONDS", "Research timeout", s.lab_research_timeout_s or "unset", env, unit="s" if s.lab_research_timeout_s else ""),
        _row("SEO_LAB_RESEARCH_CREW", "Researcher may start research runs", s.lab_research_crew, env),
    ]
    if longest_run_s is not None:
        rows.append(_derived("Longest a lab run may take", longest_run_s, "pool wake + two pod starts + install time + job timeout (D-260)", "s"))
    return rows


async def cache(s: Settings, fetch: ManifestFetch = fetch_manifest) -> dict[str, Any]:
    out: dict[str, Any] = {"url": s.lab_tool_cache_url, "mirrors_setting": {"key": CACHE_MIRRORS_KEY, "where": f"Deployment {CACHE_DEPLOYMENT}"}, "manifest": None, "error": None}
    if not s.lab_tool_cache_url:
        out["error"] = "the tool cache is off (SEO_LAB_TOOL_CACHE_URL is unset)"
        return out
    try:
        out["manifest"] = await fetch(s.lab_tool_cache_url)
    except Exception as e:  # asleep (scale to zero), refused by the NetworkPolicy, or a bad answer
        out["error"] = f"the tool cache did not answer: {type(e).__name__}: {str(e)[:200]}"
    return out


async def describe(s: Settings, *, configured: bool, demand: Mapping[str, int], longest_run_s: int | None, env: Mapping[str, str], fetch: ManifestFetch = fetch_manifest, lab_dir: Path = LAB_DIR) -> dict[str, Any]:
    return {
        "configured": configured,
        "configmap": CONFIGMAP,
        "tools": tools(),
        "python_sets": python_sets(lab_dir),
        "npm_tools": npm_tools(lab_dir),
        "cache": await cache(s, fetch),
        "emulators": emulators(s, demand),
        "settings": limits(s, env, longest_run_s),
    }
