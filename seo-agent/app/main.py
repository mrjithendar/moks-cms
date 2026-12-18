"""seo-agent: CrewAI Flows behind a small internal API, plus the MCP edge (app/mcp) on a second port.

Internal API (port 8080, ClusterIP; NetworkPolicy admits only the web pods, the trigger CronJobs and Prometheus).
Every endpoint except /healthz, /readyz and /metrics needs `Authorization: Bearer $SEO_AGENT_TOKEN`:

    GET  /flows                         every flow: input JSON Schema, schedulable, crews (CrewAI console)
    POST /flows/{flow_name}/validate    {inputs} → {inputs} as the flow would get them, or 422
    POST /flows/{flow_name}/kickoff     {inputs, triggered_by: cron|manual, actor?} → {run_id}; header Idempotency-Key:
                                        the same key again returns the run it started
    POST /schedules/dispatch            start every schedule and content flow that is due (one CronJob, every minute; app/schedules.py, app/news/dispatch.py)
    GET  /crews                         each crew's editable configuration as the code defines it (app/crews/config.py)
    POST /crews/{crew}/validate         {config} → {config} as it would be stored (only what differs), or 422
    POST /custom/validate               {kind: crew|flow, spec} → {spec} as it would run, or 422 {issues} (custom crews and flows)
    GET  /flows/runs                    ?flow=&status=&draft_id=&limit=
    GET  /flows/runs/{run_id}           status, current step, outputs, errors, cost, attempts (D-176)
    POST /flows/runs/{run_id}/cancel
    POST /flows/runs/{run_id}/retry     {actor?} a retrying run's next attempt now; a failed, timed-out or cancelled run
                                        once more as a new run (same inputs)
    GET  /workflows                     every workflow: version, input/output schema, triggers, dependencies, retry policy,
                                        time limit, runs at once, resources, credentials (app/workflows/, D-176)
    POST /review/{draft_id}/decision    {approve|reject|regenerate, approval_id, accepted_change_ids, edits, feedback}
    POST /editorial/publications/{id}/start  D-181: publish_flow for one calendar post's publication attempt (the web app's tick)
    POST /ask                           public RAG, proxied by the web app (rate-limited there)
    GET  /llm-status                    LiteLLM (the only model gateway, D-110): configured, reachable, aliases, keys' and team's spend and budgets
    GET  /admin-settings                settings an admin may change: schema, effective values, source, restart pending
    PUT  /admin-settings/{group}        {values, actor} → one group, validated, all or nothing (app/admin_settings)
    GET  /skills/registry               the skill registry (D-177): skills, versions, activation, profiles, problems
    POST /skills/registry/{name}/activate | /deactivate   {actor, reason?} → the skill's state (audited)
    POST /skills/registry/{name}/assign | /unassign   {actor, agent, reason?} → the agent's skills (audited, D-183;
                                        the database wins over skill_assignments.yaml)
    POST /skills/registry/{name}/assignments/{agent}/reset   {actor, reason?} → back to the YAML (audited)
    POST /skills/registry/{name}/preview   {agent} → whether the agent gets the skill now, why, and its exact text
    POST /skills/admin/preview   {agent, skill} → the same preview for one of the web app's admin skills (KAN-183)
    GET  /agents                        the three crews and seven agents (app/agents): role, tools, tier and alias,
                                        limits, input/output schemas, skills (D-183)
    GET  /skills/registry/audit         ?skill=&limit=   the audit trail, newest first
    GET  /skills/registry/versions      ?skill=          every version seen, with its sha256
    GET  /skills/registry/executions    ?run_id=&skill=&limit=   which skill versions each crew run's agents got
    GET  /healthz /readyz /metrics

publish_flow cannot be started through /flows/{name}/kickoff (403): only /review/{id}/decision with an approval, or
/editorial/publications/{id}/start for a calendar post's publication attempt (D-181; the web app checks every step).
"""

from __future__ import annotations

import asyncio
import hmac
import logging
import os
import re
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import Any, Literal

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, PlainTextResponse, StreamingResponse
from prometheus_client import generate_latest
from pydantic import BaseModel, ConfigDict, Field

from . import lineage, metrics, seo_intel, site_context, tracing
from .admin_settings import MemorySettingsStore, PgSettingsStore, SettingsInvalid, UnknownGroup
from .admin_settings import overview as settings_overview
from .admin_settings import save_group as save_settings_group
from .admin_settings.store import REFRESH_SECONDS as SETTINGS_REFRESH_SECONDS
from .admin_settings.store import apply_live as apply_live_settings
from .admin_settings.store import effective as effective_settings
from .agents import executions as agent_executions
from .agents.describe import describe as describe_agents
from .ask import AskService, MemoryAskLog, PgAskLog
from .ask_runtime import PgAskRuntime, StaticAskRuntime
from .config import Settings, load_secret_files, load_settings
from .crews import config as crew_config
from .crews.optimization import OptimizationCrew
from .crews.promotion import PromotionCrew
from .crews.report import ReportCrew
from .docling import DoclingClient
from .embeddings import HashEmbeddings
from .execution.evidence import LAB_COMMAND_MAX
from .execution.kube import Kube, KubeError
from .execution.lab import CaptureMode, LabManager, LabMode, LabValidationError, lab_run_token
from .execution.lab_build import BuildSidecar
from .execution.lab_targets import PgLabTargets
from .execution.manager import ExecutionManager
from .flows import CRON_FLOWS, SPECS, check_kickoff
from .flows import catalogue as flow_catalogue
from .flows.base import Deps
from .flows.switches import FlowSwitches
from .index import MemoryRetriever
from .lab_research import ResearchGate, build_research_mcp
from .langfuse import LangfuseConfig
from .llm import MemorySpendStore, PgSpendStore, UsageLedger
from .llm_gateway import Gateway, GatewayLlm, Resilience, gateway_status, list_aliases
from .logs import configure_logging
from .moks_rag import RagClient, RagError, RagWriteRefused
from .news.store import MemoryNewsStore, PgNewsStore
from .rag_index import MoksRagIndex
from .reranker import RerankGate
from .run_history import MemoryHistorySink, PgHistorySink, RecordingLlm, RunHistory
from .run_history import install as install_run_log
from .run_history import uninstall as uninstall_run_log
from .runs import FlowRunner, MemoryFlowPersistence, MemoryLocks, MemoryRunStore, PgAdvisoryLocks, PgFlowPersistence, PgRunStore, RunError, view
from .schedules import MemoryScheduleStore, PgScheduleStore, SchedulesUnavailable, discovery_precheck, reverify_precheck, schedule_precheck
from .schedules import dispatch as dispatch_schedules
from .schemas import AskRequest
from .seo_intel import MemoryRagDocStore, PgRagDocStore
from .seo_ml.store import MemoryMlStore, PgMlStore
from .services import publication, review
from .services.ask_pipeline import AskPipeline
from .services.content import ContentError
from .skill_registry import MemorySkillStore, PgSkillStore, UnknownSkill
from .skill_registry import install as install_skill_registry
from .skill_registry import runtime as skill_registry
from .tools import ToolContext
from .tracing import setup_tracing
from .webapp import WEBAPP_TIMEOUT_S, HttpWebApp
from .workflows.registry import default_registry
from .workflows.stages import DRAFT_EFFECT, Recovery, WebCheckpointStore, draft_reconciler

log = logging.getLogger("seo_agent")
ALIAS_REFRESH_SECONDS = 600  # how often the crew editor's alias list is read again from LiteLLM
VERSION = os.environ.get("GIT_SHA", "dev")


class Kickoff(BaseModel):
    model_config = ConfigDict(extra="forbid")
    inputs: dict[str, Any] = Field(default_factory=dict)
    triggered_by: Literal["cron", "manual"] = "manual"
    actor: str | None = Field(default=None, max_length=200)


class RetryBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    actor: str | None = Field(default=None, max_length=200)


class ReplayBody(BaseModel):
    """KAN-206 (D-411): replay one stage of an ended run. `key`: the web app's replay id (a repeat opens the same run)."""

    model_config = ConfigDict(extra="forbid")
    stage: str = Field(min_length=1, max_length=80, pattern=r"^[a-z0-9_.:-]+$")
    key: str = Field(min_length=1, max_length=80, pattern=r"^[A-Za-z0-9_-]+$")
    actor: str | None = Field(default=None, max_length=200)


class FlowInputs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    inputs: dict[str, Any] = Field(default_factory=dict)


class CrewConfigBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    config: dict[str, Any] = Field(default_factory=dict)


class IntelDocBody(BaseModel):
    """POST /seo-intel/documents: a competitor brief or a brand/style guideline for seo_intel (app/seo_intel.py)."""

    model_config = ConfigDict(extra="forbid")
    type: Literal["competitor_brief", "style_guide"]
    title: str = Field(min_length=1, max_length=300)
    text: str = Field(min_length=1, max_length=400_000)
    doc_id: str | None = Field(default=None, max_length=200, pattern=r"^[a-z_]*:?[A-Za-z0-9][A-Za-z0-9 _.-]*$")
    target_keyword: str = Field(default="", max_length=200)
    source: str = Field(default="", max_length=500)


class LinksBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(min_length=1, max_length=300)
    headings: list[str] = Field(default_factory=list, max_length=60)
    exclude: list[str] = Field(default_factory=list, max_length=20)  # paths or URLs not to suggest (the draft's own)


class CannibalizationBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    keyword: str = Field(min_length=1, max_length=200)
    topic: str = Field(default="", max_length=300)
    exclude: list[str] = Field(default_factory=list, max_length=20)


class LabRunBody(BaseModel):
    """POST /internal/lab/run. At module level: with `from __future__ import annotations`, FastAPI resolves an
    endpoint's annotations in the module, so a model defined inside create_app was read as a missing query
    parameter and every call was refused with 422."""

    mode: LabMode = "sandbox"
    command: str = Field(min_length=1, max_length=LAB_COMMAND_MAX)
    capture: CaptureMode = "none"
    run_hint: str = Field(default="", max_length=60)
    emulators: list[str] = Field(default_factory=list, max_length=10)  # D-231: the writer's emulators="…" tag
    purpose: str = Field(default="", max_length=200)  # D-274: what the run is for, in words, for its logs
    size: Literal["default", "large"] = "default"  # D-288: the writer's size="large" / lab:size=large
    cluster: Literal["", "vcluster"] = ""  # D-302: the writer's cluster="vcluster" / lab:cluster=vcluster
    # Phase 15 review: the article's own code when `command` wraps it in a script; the attestation names it.
    attest: str = Field(default="", max_length=LAB_COMMAND_MAX)
    # KAN-182: the article and draft revision the run is for; the attestation binds them (a copied record fails).
    article_id: str = Field(default="", max_length=80)
    revision_id: str = Field(default="", max_length=80)


class LabResearchBody(BaseModel):
    """POST /internal/lab/research (D-232): one question for the lab's research mode, for a flow run."""

    model_config = ConfigDict(extra="forbid")
    question: str = Field(min_length=3, max_length=4000)
    run_id: str = Field(min_length=1, max_length=80)
    run_hint: str = Field(default="", max_length=60)


class Decision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    decision: Literal["approve", "reject", "regenerate"]
    approval_id: str | None = Field(default=None, max_length=80)
    accepted_change_ids: list[str] = Field(default_factory=list, max_length=200)
    edits: dict[str, str] = Field(default_factory=dict)
    feedback: str | None = Field(default=None, max_length=2000)
    actor: str | None = Field(default=None, max_length=200)


@dataclass
class Container:
    settings: Settings
    deps: Deps
    runner: FlowRunner
    store: Any
    ask: AskService
    index: Any
    ledger: UsageLedger
    pool: Any = None
    sync_pool: Any = None
    ready: bool = False
    reasons: list[str] = field(default_factory=list)
    bg: list[asyncio.Task[Any]] = field(default_factory=list)
    history: RunHistory | None = None  # steps, log lines and model calls of every flow run (app/run_history.py)
    schedules: Any = field(default_factory=MemoryScheduleStore)  # seo_flow_schedules (app/schedules.py)
    clock: Callable[[], Any] | None = None  # tests: the dispatcher's "now"
    admin_settings: Any = field(default_factory=MemorySettingsStore)  # values saved from the admin (app/admin_settings)
    gateway: Gateway = field(default_factory=Gateway)  # LiteLLM, the only model gateway (app/llm_gateway.py, D-110)
    execution: ExecutionManager | None = None  # isolated execution only (D-114, app/execution/manager.py)
    execution_problem: str | None = None
    lab: LabManager | None = None  # ephemeral lab verification Jobs in namespace jithendar (app/execution/lab.py)


def _crews(deps: Deps) -> None:
    s, llm, web, ret = deps.settings, deps.llm, deps.web, deps.retriever
    deps.optimization_crew = deps.optimization_crew or (lambda: OptimizationCrew(s, llm, web, ret))
    deps.report_crew = deps.report_crew or (lambda: ReportCrew(s, llm, web, ret))
    deps.promotion_crew = deps.promotion_crew or (lambda: PromotionCrew(s, llm, web, ret))


def _ml(deps: Deps, store: Any, embeddings: Any) -> None:
    """v5 SEO-side ML (app/flows/ml.py). Queries are embedded as documents (no query prefix): they are clustered and
    classified against each other, not retrieved against passages."""

    async def embed(texts: list[str]) -> list[list[float]]:
        return await embeddings.embed(texts)

    deps.extra.setdefault("ml_store", store)
    deps.extra.setdefault("ml_embed", embed)
    deps.extra.setdefault("ml_embed_model", getattr(embeddings, "name", "unknown"))


def _news(deps: Deps, store: Any, embeddings: Any) -> None:
    """News desk dependencies (app/flows/news.py). Tests may pre-set any of these in deps.extra."""

    async def embed(texts: list[str]) -> list[list[float]]:
        return await embeddings.embed(texts)

    # Which model makes these vectors, and their size, travel with the function: stale stored vectors are re-embedded
    # and the cosine cutoffs follow the model (app/news/desk.py "The embeddings model", app/calibration.py). An embed
    # function put in its place without them (tests) keeps the behaviour from before.
    embed.model = embeddings.name  # type: ignore[attr-defined]
    embed.dim = embeddings.dim  # type: ignore[attr-defined]
    deps.extra.setdefault("news_store", store)
    deps.extra.setdefault("news_embed", embed)


def _rag(deps: Deps, client: RagClient | None, docs: Any) -> None:
    """The shared moks-rag service (app/moks_rag.py): the client (None = not configured) and the record of what the
    agent sent to seo_intel. Tests may pre-set either in deps.extra."""
    deps.extra.setdefault("rag", client)
    deps.extra.setdefault("rag_docs", docs)


async def build_container(settings: Settings, *, pool_max: int = 6, sync_pool_max: int = 2, prepare_schema: bool = True) -> Container:
    from psycopg.rows import dict_row
    from psycopg_pool import AsyncConnectionPool, ConnectionPool

    from .embeddings import make_embeddings

    kw = {"autocommit": True, "row_factory": dict_row, "prepare_threshold": None}  # PgBouncer (session mode) in front
    # check=: a connection the server or pooler closed while it sat idle is replaced instead of failing the next run.
    pool = AsyncConnectionPool(settings.database_url, min_size=1, max_size=pool_max, open=False, kwargs=kw, check=AsyncConnectionPool.check_connection)
    await pool.open(wait=True, timeout=30)
    sync_pool = ConnectionPool(settings.database_url, min_size=1, max_size=sync_pool_max, open=True, kwargs=kw, check=ConnectionPool.check_connection)  # CrewAI persistence
    # Values an admin saved win over the environment (app/admin_settings). Read before anything below is built, so
    # components that copy a value at start-up (timeouts) get the saved one. The connection itself always comes
    # from the environment: none of its settings can be saved from the admin.
    admin_settings = PgSettingsStore(pool)
    settings_note: str | None = None
    try:
        if prepare_schema:  # the service; a run pod only reads
            await admin_settings.ensure_schema()
        settings = effective_settings(await admin_settings.load(fresh=True))
    except Exception as e:  # the role cannot create the table, or the database is down: the deployment's values
        settings_note = f"admin settings table not available: {type(e).__name__}"
        log.warning("admin settings not loaded", extra={"event": "admin_settings_load_failed"})
    # LiteLLM is the only way to a model (D-110): it picks the provider and model behind each alias and holds the
    # budgets; the ledger only records each call. Without LITELLM_BASE_URL and LITELLM_API_KEY every model call fails.
    gateway = Gateway.from_settings(settings)
    ledger = UsageLedger(PgSpendStore(pool))
    web = HttpWebApp(settings.callback_url, settings.callback_token)
    history = RunHistory(PgHistorySink(pool), web.run_history_settings)
    llm = RecordingLlm(GatewayLlm(gateway, ledger, resilience=Resilience.from_settings(settings)), history)
    crew_config.remember_aliases(own=(gateway.model_default, gateway.model_fast))
    if gateway.configured:
        log.info("llm gateway: litellm", extra={"event": "llm_gateway", "base_url": gateway.base_url, "ask_key": bool(gateway.ask_api_key), "default_alias": gateway.model_default, "fast_alias": gateway.model_fast})
    else:
        log.warning("llm gateway: LiteLLM is not configured; every model call will fail", extra={"event": "llm_gateway_not_configured"})
    # The reranker's gate holds the shared Settings object, so its switch and limits apply live (app/reranker.py).
    reranker = RerankGate(settings)
    # The article index is moks-rag's cms_content (app/rag_index.py, D-119). The embeddings model below is still this
    # service's own, for the news desk and the SEO-side ML, which compare their own vectors with each other.
    embeddings = make_embeddings(settings)
    rag = RagClient.from_settings(settings)
    index = MoksRagIndex(rag, web, reranker=reranker)
    reasons: list[str] = [settings_note] if settings_note else []
    # The skill registry (D-177, app/skill_registry): its tables are the agent's own, made by the service; a run pod
    # only reads states and appends execution rows. The service also records the versions it ships (registration).
    # Every agent execution's durable row (D-183, app/agents/executions.py; the web app's migration 0080).
    agent_executions.install(agent_executions.PgExecutionStore(pool))
    # Every flow stage's immutable record (KAN-205, D-410, app/lineage.py; the web app's migration 0121).
    lineage.install(lineage.PgStageStore(pool))
    skills = install_skill_registry(PgSkillStore(pool))
    if prepare_schema:
        try:
            await skills.store.ensure_schema()
            await skills.register()
        except Exception as e:  # registry skills then wait for their activation states: runs go on without them
            reasons.append(f"skill registry tables not available: {type(e).__name__}")
            log.warning("skill registry schema or registration failed", extra={"event": "skill_registry_schema_failed", "error": type(e).__name__})
    if not skills.valid:
        reasons.append(f"skill registry: {sum(1 for i in skills.issues if i.severity == 'error')} problem(s), see GET /skills/registry")
    if reranker.enabled:  # load it now rather than on the first question; a failed load leaves search as it is
        await reranker.load()
        if reranker.load_error:
            reasons.append(f"reranker not loaded: {reranker.load_error}")
    if not index.available:
        reasons.append(f"article index: {index.reason}")
    store = PgRunStore(pool)
    deps = Deps(settings=settings, llm=llm, web=web, retriever=index, store=store, history=history)
    _crews(deps)
    _news(deps, PgNewsStore(pool), embeddings)
    _ml(deps, PgMlStore(pool), embeddings)
    _rag(deps, rag, PgRagDocStore(pool))
    runner = FlowRunner(SPECS, store, PgAdvisoryLocks(settings.database_url), lambda: PgFlowPersistence().bind(sync_pool), deps, timeout_s=settings.flow_timeout_s, policy=check_kickoff, workflows=default_registry())
    runner.switches = FlowSwitches(web)
    runner.recovery = Recovery.from_settings(settings, WebCheckpointStore(web), {DRAFT_EFFECT: draft_reconciler(web)})  # D-411: None unless FLOW_RECOVERY
    runner.isolated = settings.flow_execution == "kubernetes"  # D-114: this service only records runs
    deps.runner = runner
    # The admin's Ask the Blog settings (web app → `setting` row "ask_blog") apply on top of the environment's switch.
    ask = AskService(AskPipeline(deps), index, PgAskLog(pool), settings.ask_enabled, settings.ask_cache_ttl_s, runtime=PgAskRuntime(pool))
    c = Container(settings=settings, deps=deps, runner=runner, store=store, ask=ask, index=index, ledger=ledger, pool=pool, sync_pool=sync_pool, reasons=reasons, history=history, schedules=PgScheduleStore(pool), admin_settings=admin_settings, gateway=gateway)
    return c


def memory_container(settings: Settings, *, llm: Any, web: Any, retriever: Any = None, verify_delays: tuple[float, ...] = (0, 0, 0), history: bool = False, gateway: Any = None, **crews: Any) -> Container:
    """Everything in memory (tests): fake LLM and web app, in-memory runs/locks/persistence. `history=True` records
    the run history in a MemoryHistorySink (container.history.sink) and wraps the model with RecordingLlm."""
    retriever = retriever or MemoryRetriever()
    store = MemoryRunStore()
    install_skill_registry(MemorySkillStore())
    agent_executions.install(agent_executions.MemoryExecutionStore())
    lineage.install(lineage.MemoryStageStore())
    run_history = RunHistory(MemoryHistorySink(runs=store.rows), getattr(web, "run_history_settings", None)) if history else None
    if run_history is not None:
        llm = RecordingLlm(llm, run_history)

    async def no_sleep(_s: float) -> None:
        return None

    deps = Deps(settings=settings, llm=llm, web=web, retriever=retriever, store=store, sleep=no_sleep, verify_delays=verify_delays, history=run_history, **crews)
    _crews(deps)
    _news(deps, MemoryNewsStore(), HashEmbeddings())
    _ml(deps, MemoryMlStore(), HashEmbeddings())
    _rag(deps, None, MemoryRagDocStore())
    runner = FlowRunner(SPECS, store, MemoryLocks(), lambda: MemoryFlowPersistence().bind(store), deps, timeout_s=settings.flow_timeout_s, policy=check_kickoff, workflows=default_registry())
    runner.switches = FlowSwitches(web)
    runner.recovery = Recovery.from_settings(settings, WebCheckpointStore(web), {DRAFT_EFFECT: draft_reconciler(web)})  # D-411: None unless FLOW_RECOVERY
    runner.isolated = settings.flow_execution == "kubernetes"
    deps.runner = runner
    ledger = getattr(llm, "ledger", None) or UsageLedger(MemorySpendStore())
    ask = AskService(AskPipeline(deps), retriever, MemoryAskLog(), settings.ask_enabled, settings.ask_cache_ttl_s, runtime=StaticAskRuntime())
    gw = gateway if gateway is not None else (getattr(getattr(llm, "_inner", llm), "gw", None) or Gateway.from_settings(settings))
    c = Container(settings=settings, deps=deps, runner=runner, store=store, ask=ask, index=retriever, ledger=ledger, ready=True, history=run_history, gateway=gw)
    return c


async def _news_gauges(conn: Any) -> None:
    """Restart-safe alert inputs for the news desk (like D-18): computed from the tables, not process counters."""
    try:
        cur = await conn.execute(
            """select j.id::text as job,
                 (select count(*) from (select status from news_runs r where r.job_id = j.id and r.kind = 'job' and not r.dry_run and r.status not in ('queued', 'running') order by started_at desc limit 5) x
                  where x.status = 'failed')::int as recent_failed,
                 (select status from news_runs r where r.job_id = j.id and r.kind = 'job' and not r.dry_run and r.status not in ('queued', 'running') order by started_at desc limit 1) as last_status,
                 (select status from news_runs r where r.job_id = j.id and r.kind = 'job' and not r.dry_run and r.status not in ('queued', 'running') order by started_at desc offset 1 limit 1) as prev_status,
                 extract(epoch from (select max(created_at) from news_articles a where a.job_id = j.id and a.status in ('ready_for_review', 'published')))::float8 as last_draft
               from news_jobs j where j.deleted_at is null and j.enabled limit 25"""
        )
        for r in await cur.fetchall():
            consecutive = 2 if r["last_status"] == "failed" and r["prev_status"] == "failed" else (1 if r["last_status"] == "failed" else 0)
            metrics.NEWS_JOB_CONSECUTIVE_FAILURES.labels(news_job=r["job"]).set(consecutive)
            metrics.NEWS_JOB_LAST_DRAFT.labels(news_job=r["job"]).set(float(r["last_draft"] or 0))
        cur = await conn.execute(
            "select count(*) filter (where status = 'failed_quality')::float8 / nullif(count(*) filter (where status in ('failed_quality', 'ready_for_review', 'published', 'rejected', 'incomplete')), 0) as ratio from news_articles where created_at > now() - interval '7 days'"
        )
        row = await cur.fetchone()
        metrics.NEWS_QUALITY_FAILURE_RATIO.set(float(row["ratio"] or 0))
        cur = await conn.execute(
            "select coalesce(max(extract(epoch from (now() - coalesce(last_success_at, created_at)))), 0)::float8 as s from news_sources where enabled and deleted_at is null and consecutive_errors > 0"
        )
        metrics.NEWS_SOURCE_FAILING_SINCE.set(float((await cur.fetchone())["s"] or 0))
    except Exception:  # noqa: S110 - the news tables may not exist yet (migration 0017 not applied)
        pass


async def _ml_gauges(conn: Any) -> None:
    """seo_ml_flow failures in a row (restart-safe, from seo_flow_runs) and which models are active (seo_ml_models)."""
    try:
        cur = await conn.execute("select status from seo_flow_runs where flow_name = 'seo_ml_flow' and status in ('succeeded', 'failed') order by started_at desc limit 5")
        n = 0
        for r in await cur.fetchall():
            if r["status"] != "failed":
                break
            n += 1
        metrics.ML_FLOW_CONSECUTIVE_FAILURES.set(n)
        cur = await conn.execute("select kind from seo_ml_models where active")
        active = {r["kind"] for r in await cur.fetchall()}
        for k in metrics.ML_MODELS:
            metrics.ML_MODEL_ACTIVE.labels(model=k).set(1 if k in active else 0)
        cur = await conn.execute("select (metrics ->> 'recall@3')::float8 as r from seo_rag_eval_runs where config = 'live' order by at desc limit 1")
        row = await cur.fetchone()
        if row and row["r"] is not None:
            metrics.RAG_EVAL_RECALL3.set(float(row["r"]))
    except Exception:  # noqa: S110 - migration 0019 may not be applied yet
        pass


async def _gauges(c: Container) -> None:
    while True:
        try:
            if c.pool is not None:
                async with c.pool.connection() as conn:
                    cur = await conn.execute("select count(*)::int as n from seo_drafts where status = 'ready_for_review'")
                    metrics.DRAFTS_AWAITING.set(int((await cur.fetchone())["n"]))
                    cur = await conn.execute("select flow_name, extract(epoch from max(finished_at))::float8 as t from seo_flow_runs where status = 'succeeded' group by flow_name")
                    for r in await cur.fetchall():
                        metrics.LAST_SUCCESS.labels(flow=metrics.flow_label(r["flow_name"])).set(float(r["t"] or 0))
                    await _news_gauges(conn)
                    await _ml_gauges(conn)
            if isinstance(c.ask.log, PgAskLog):
                await c.ask.log.prune(c.settings.ask_retention_days)
        except Exception:  # noqa: S110 - gauges are best effort
            pass
        await asyncio.sleep(60)


async def _settings_refresh(c: Container) -> None:
    """Live settings saved through another replica (or straight in the table) reach this process within one period."""
    while True:
        await asyncio.sleep(SETTINGS_REFRESH_SECONDS)
        try:
            changed = apply_live_settings(c.settings, await c.admin_settings.load())
            if changed:
                log.info("admin settings applied", extra={"event": "admin_settings_applied", "settings": changed})
        except Exception:  # noqa: S110 - the next period tries again; the running values stay
            pass


async def _alias_refresh(c: Container) -> None:
    """The aliases LiteLLM lists for the agent's key, for the crew editor's model choices (crews/config.py models())."""
    while True:
        try:
            listed = await list_aliases(c.gateway)
            if listed is not None:
                crew_config.remember_aliases(listed=listed)
        except Exception:  # noqa: S110 - the list is a convenience; the last one (or the service's own aliases) stays
            pass
        await asyncio.sleep(ALIAS_REFRESH_SECONDS)


async def startup(c: Container) -> None:
    mode = getattr(getattr(c.index, "config", None), "mode", "hybrid")
    for m in metrics.RAG_MODES:
        metrics.RAG_RETRIEVAL_MODE.labels(mode=m).set(1 if m == mode else 0)
    rag_docs = c.deps.extra.get("rag_docs")
    if c.deps.extra.get("rag") is not None and rag_docs is not None:
        try:
            await rag_docs.ensure_schema()
        except Exception as e:  # the role cannot create it: seo_intel_sync_flow then cannot record what it sent
            c.reasons.append(f"seo_intel documents table not available: {type(e).__name__}")
            log.warning("seo_intel documents schema failed", extra={"event": "seo_intel_schema_failed"})
    try:
        await c.runner.recover()
    except Exception as e:  # e.g. the web app's migration 0016 not applied yet: start, report on /readyz
        c.reasons.append(f"run recovery failed: {type(e).__name__} (is migration 0016 applied?)")
        log.warning("run recovery failed", extra={"event": "recover_failed"})
    if c.runner.isolated:
        await _start_execution(c)
    c.ready = True
    c.bg.append(asyncio.create_task(_gauges(c)))
    c.bg.append(asyncio.create_task(_settings_refresh(c)))
    if c.gateway.configured and c.pool is not None:  # the service, not the tests: the crew editor's alias list
        c.bg.append(asyncio.create_task(_alias_refresh(c)))
    # Several agents (one per site pod, D-105): stop this process's runs another agent ended, sweep the orphans of
    # agents that are gone (app/runs.py).
    c.bg.append(asyncio.create_task(c.runner.maintain_forever()))
    if c.history is not None:  # started here, outside any run, so the writer's own log lines never enter a run's log
        install_run_log(c.history)
        c.bg.append(asyncio.create_task(c.history.run_forever()))


async def _start_execution(c: Container) -> None:
    """Isolated execution (D-114): the manager that makes a pod per run. Without it runs stay queued, never run here."""
    s = c.settings
    try:
        if not s.flow_runs_namespace or not s.flow_job_template:
            raise KubeError(0, "FLOW_RUNS_NAMESPACE and FLOW_JOB_TEMPLATE are required")
        if c.pool is not None:
            await c.store.isolated_active()  # fails until the web app's migration 0048 is applied
        kube = Kube.in_cluster()
    except Exception as e:
        c.execution_problem = f"isolated execution is not working, runs stay queued: {type(e).__name__}: {str(e)[:300]}"
        log.error(c.execution_problem, extra={"event": "execution_unavailable"})
        return
    c.execution = ExecutionManager(c.runner, kube, s)
    c.runner.wake = c.execution.wake
    c.bg.append(asyncio.create_task(c.execution.run_forever()))
    if s.lab_sandbox_job_template or s.lab_k3s_ro_job_template:
        try:
            cb_base = s.lab_callback_base_url or f"http://seo-agent.{s.flow_runs_namespace}.svc.cluster.local:8080"
            # KAN-109: research mode's fetch_page converts documents through Docling when the URL is set.
            docling = DoclingClient(s.research_docling_url, s.research_docling_timeout_s or WEBAPP_TIMEOUT_S) if s.research_docling_url else None
            c.lab = LabManager(
                kube,
                namespace=s.flow_runs_namespace,
                sandbox_template_path=s.lab_sandbox_job_template,
                k3s_ro_template_path=s.lab_k3s_ro_job_template,
                callback_base_url=cb_base,
                timeout_s=s.lab_job_timeout_s,
                start_timeout_s=s.lab_start_timeout_s,
                install_timeout_s=s.lab_install_timeout_s,
                failover=s.lab_failover,
                ttl_s=s.lab_job_ttl_s,
                build=VERSION,
                tool_cache_url=s.lab_tool_cache_url,
                install_attempts=s.lab_install_attempts,
                install_wait_s=s.lab_install_wait_s,
                tool_cache_wake_s=s.lab_tool_cache_wake_s,
                build_sidecar=BuildSidecar(image=s.lab_build_image, memory_limit=s.lab_build_memory_limit, state_size=s.lab_build_state_size, cpu_limit=s.lab_build_cpu_limit),
                pool_emulators=s.lab_pool_emulators,
                pool_wake_s=s.lab_pool_wake_s,
                browser_max_parallel=s.lab_browser_max_parallel,
                emulators_enabled=s.lab_emulators,
                emulator_cpu=s.lab_emulator_cpu,
                emulator_memory=s.lab_emulator_memory,
                emulator_max_runs=s.lab_emulator_max_runs,
                large_cpu=s.lab_large_cpu,
                large_memory=s.lab_large_memory,
                vcluster_template_path=s.lab_vcluster_template,
                vcluster_namespaces=s.lab_vcluster_namespaces,
                # D-232: the research mode; it refuses to run until the owner's settings are all set.
                research_template_path=s.lab_research_job_template,
                research_tools=lambda run_id, on_source: ToolContext(c.deps.web, c.index, s.docs_allowlist, on_source, run_id=run_id, docling=docling),
                rag=c.deps.extra.get("rag"),
                research_llm_base_url=s.lab_research_llm_base_url,
                research_model=s.lab_research_model,
                research_max_turns=s.lab_research_max_turns,
                research_timeout_s=s.lab_research_timeout_s,
                # D-406 (KAN-193): Lab Jobs only on linux-lab; a run queues (no fallback) while it cannot take them.
                queue_wait_s=s.lab_queue_wait_s,
                dispatch_paused=s.lab_dispatch_paused,
                target_dispatch=PgLabTargets(c.pool).dispatch if c.pool is not None else None,
            )
            from .execution.lab_status import bind_metrics as bind_lab_metrics

            bind_lab_metrics(c.lab)  # KAN-197: seo_lab_runs_in_flight
            log.info("ephemeral lab verification enabled", extra={"event": "lab_ready", "namespace": s.flow_runs_namespace, "callback_base": c.lab.callback_base_url})
            c.bg.append(asyncio.create_task(c.lab.delete_leftovers_forever()))  # D-247, D-249: Jobs nobody waits for any more
        except Exception as e:
            log.warning(f"ephemeral lab verification unavailable: {e}", extra={"event": "lab_unavailable"})
    log.info("flow runs execute in their own pods", extra={"event": "execution_kubernetes", "namespace": s.flow_runs_namespace})


def create_app(container: Container | None = None) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        async with research_mcp.session_manager.run():
            async with _lifespan(app):
                yield

    research_mcp = build_research_mcp()

    @asynccontextmanager
    async def _lifespan(app: FastAPI) -> AsyncIterator[None]:
        c = container
        owned = c is None
        if c is None:  # standalone (uvicorn app.main:create_app --factory); run() builds the container itself
            settings = load_settings()
            setup_tracing(settings.otel_endpoint, settings.service_name, VERSION, LangfuseConfig.from_settings(settings))
            c = await build_container(settings)
            await startup(c)
        app.state.c = c
        yield
        if owned:
            for t in c.bg:
                t.cancel()
            await _close_history(c)
            rag = c.deps.extra.get("rag")
            if rag is not None:
                await rag.close()
            if c.pool is not None:
                await c.pool.close()
            if c.sync_pool is not None:
                c.sync_pool.close()

    app = FastAPI(title="seo-agent", version=VERSION, docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    # D-232: the lab research run's tools (MCP), reachable only with that open run's token.
    app.mount("/internal/lab/research-mcp", ResearchGate(research_mcp.streamable_http_app(), lambda job_id, token: (app.state.c.lab.research_job(job_id, token) if getattr(app.state, "c", None) is not None and app.state.c.lab is not None else None)))

    def ctr(request: Request) -> Container:
        return request.app.state.c

    def auth(request: Request) -> None:
        c: Container = request.app.state.c
        token = c.settings.agent_token
        got = request.headers.get("authorization", "")
        if not token or not hmac.compare_digest(got.encode(), f"Bearer {token}".encode()):
            raise HTTPException(401, "unauthorized")

    def lab_auth(request: Request) -> None:
        """POST /internal/lab/run: the agent token, or the lab run token a flow-run pod derives from the callback
        token (execution/lab.py lab_run_token). Run pods have no agent token."""
        c: Container = request.app.state.c
        got = request.headers.get("authorization", "").encode()
        for token in (c.settings.agent_token, lab_run_token(c.settings.callback_token)):
            if token and hmac.compare_digest(got, f"Bearer {token}".encode()):
                return
        raise HTTPException(401, "unauthorized")

    @app.exception_handler(RunError)
    async def run_error(_r: Request, e: RunError) -> JSONResponse:
        return JSONResponse({"error": str(e)}, status_code=e.status)

    @app.exception_handler(ContentError)
    async def content_error(_r: Request, e: ContentError) -> JSONResponse:
        return JSONResponse({"error": str(e)}, status_code=400)

    @app.exception_handler(RagError)
    async def rag_error(_r: Request, e: RagError) -> JSONResponse:
        # Refused = never sent (a collection the agent may not touch); otherwise moks-rag answered with an error or not at all.
        return JSONResponse({"error": str(e), "request_id": e.request_id or None}, status_code=400 if isinstance(e, RagWriteRefused) else 502)

    @app.get("/healthz")
    async def healthz() -> dict[str, str]:
        return {"status": "ok", "version": VERSION}

    @app.get("/readyz")
    async def readyz(request: Request) -> JSONResponse:
        c = ctr(request)
        if not c.ready:
            return JSONResponse({"status": "starting"}, status_code=503)
        try:
            if c.pool is not None:
                async with c.pool.connection() as conn:
                    await conn.execute("select 1")
        except Exception:
            return JSONResponse({"status": "db_unavailable"}, status_code=503)
        execution = c.execution_problem or (c.execution.problem if c.execution is not None else None)
        return JSONResponse({"status": "ready", "vector": getattr(c.index, "available", False), "execution": c.settings.flow_execution, "notes": [*c.reasons, *([execution] if execution else [])]})

    @app.get("/metrics")
    async def metrics_ep() -> PlainTextResponse:
        return PlainTextResponse(generate_latest(metrics.REGISTRY).decode(), media_type="text/plain; version=0.0.4")

    # --- CrewAI console (D-98): the flow catalogue, Run with parameters, schedules, crew configuration ---

    @app.get("/flows", dependencies=[Depends(auth)])
    async def flows() -> dict[str, Any]:
        return {"items": flow_catalogue()}

    @app.get("/workflows", dependencies=[Depends(auth)])
    async def workflows(request: Request) -> dict[str, Any]:
        c = ctr(request)
        return {"items": c.runner.workflows.describe(c.settings)}

    @app.post("/flows/{flow_name}/validate", dependencies=[Depends(auth)])
    async def validate_inputs(flow_name: str, body: FlowInputs) -> Any:
        spec = SPECS.get(flow_name)
        if spec is None:
            raise HTTPException(404, f"unknown flow {flow_name}")
        try:
            return {"inputs": spec.input_model.model_validate(body.inputs).model_dump(exclude_none=True)}
        except ValueError as e:
            return JSONResponse({"error": f"invalid inputs for {flow_name}: {str(e)[:500]}"}, status_code=422)

    @app.post("/schedules/dispatch", dependencies=[Depends(auth)])
    async def dispatch(request: Request) -> JSONResponse:
        from datetime import datetime, timedelta

        from .news.config import load_news_settings
        from .news.dispatch import dispatch_jobs

        c = ctr(request)
        catchup = timedelta(minutes=c.settings.schedule_catchup_min)
        try:
            out = await dispatch_schedules(c.schedules, c.runner, schedulable=CRON_FLOWS, now=c.clock() if c.clock else None, catchup=catchup, prechecks={"reverify_published_flow": reverify_precheck(c.deps.web), "schedule_topic_flow": schedule_precheck(c.deps.web), "find_content_topics_flow": discovery_precheck(c.deps.web)})
        except SchedulesUnavailable as e:
            return JSONResponse({"error": str(e)}, status_code=503)
        # The content flows (AI & SEO → Flows → Content flows) on their own times, from the same tick (app/news/dispatch.py).
        news = c.deps.extra.get("news_store")
        if news is not None:
            try:
                enabled = load_news_settings(await news.settings_row(), c.deps.extra.get("env")).enabled
                out["jobs"] = await dispatch_jobs(news, c.runner, enabled=enabled, now=datetime.fromisoformat(out["at"]), catchup=catchup)
            except Exception as e:  # the schedules above already ran; say why the jobs did not
                log.warning("content flow dispatch failed", extra={"event": "job_dispatch_failed", "error": f"{type(e).__name__}: {str(e)[:300]}"})
                out["jobs"] = {"error": f"{type(e).__name__}: {str(e)[:300]}"}
        return JSONResponse(out)

    @app.get("/crews", dependencies=[Depends(auth)])
    async def crews() -> dict[str, Any]:
        return {"items": [crew_config.catalogue(c) for c in crew_config.registry().values()]}

    @app.get("/config-catalogue", dependencies=[Depends(auth)])
    async def config_catalogue() -> dict[str, Any]:
        """Everything code-defined that the web app's CrewAI configuration bundle describes: crews, flows, tools,
        guardrails and models, read from the registries (app/config_catalogue.py)."""
        from .config_catalogue import catalogue

        return catalogue(VERSION)

    @app.post("/custom/validate", dependencies=[Depends(auth)])
    async def custom_validate(request: Request) -> JSONResponse:
        """{kind: crew|flow, spec, crews?: [keys]} → {spec} as it would run, or 422 {issues}: the one check the web app
        runs before it saves a custom crew or flow (app/crews/custom.py, app/flows/custom.py)."""
        from .crews.custom import SpecError, validate_crew
        from .flows.custom import validate_flow

        body = await request.json()
        kind = body.get("kind") if isinstance(body, dict) else None
        try:
            if kind == "crew":
                return JSONResponse({"spec": validate_crew(body.get("spec")).model_dump()})
            if kind == "flow":
                crews = body.get("crews")
                return JSONResponse({"spec": validate_flow(body.get("spec"), set(crews) if isinstance(crews, list) else None).model_dump()})
        except SpecError as e:
            return JSONResponse({"error": "invalid spec", "issues": e.issues}, status_code=422)
        return JSONResponse({"error": "kind is crew or flow"}, status_code=422)

    @app.post("/crews/{crew}/as-spec", dependencies=[Depends(auth)])
    async def crew_as_spec(crew: str, request: Request) -> JSONResponse:
        """{key, label, config?} → {spec}: a crew defined in code (its defaults, plus `config`, the version the admin
        copies) as a spec crew under a new key: what Duplicate saves (app/crews/custom.py materialize)."""
        from .crews.custom import SpecError, materialize, validate_crew

        c = crew_config.registry().get(crew)
        if c is None:
            raise HTTPException(404, f"unknown crew {crew}")
        body = await request.json()
        body = body if isinstance(body, dict) else {}
        eff = crew_config.Effective(c, crew_config.lenient(c, body.get("config")), "version" if body.get("config") else "code")
        try:
            spec = validate_crew(materialize(eff, key=str(body.get("key") or ""), label=str(body.get("label") or "") or None))
        except SpecError as e:
            return JSONResponse({"error": "invalid spec", "issues": e.issues}, status_code=422)
        dropped = sorted({t for a in eff.agents() for t in a.tools} - {t for a in spec.agents for t in a.tools})
        return JSONResponse({"spec": spec.model_dump(), "dropped_tools": dropped})

    @app.post("/crews/{crew}/validate", dependencies=[Depends(auth)])
    async def validate_crew(crew: str, body: CrewConfigBody) -> JSONResponse:
        c = crew_config.registry().get(crew)
        if c is None:
            raise HTTPException(404, f"unknown crew {crew}")
        try:
            ov = crew_config.validate(c, body.config)
        except crew_config.OverlayError as e:
            return JSONResponse({"error": "the crew configuration is not valid", "issues": e.issues}, status_code=422)
        return JSONResponse({"config": crew_config.normalize(c, ov), "default_hash": crew_config.default_hash(c), "prompt_version": c.prompt_version})

    @app.post("/flows/{flow_name}/kickoff", dependencies=[Depends(auth)])
    async def kickoff(flow_name: str, body: Kickoff, request: Request) -> JSONResponse:
        r = await ctr(request).runner.kickoff(
            flow_name,
            body.inputs,
            triggered_by=body.triggered_by,
            actor=body.actor,
            correlation_id=request.headers.get("x-correlation-id"),
            idempotency_key=request.headers.get("idempotency-key"),
            # The caller's trace (the web app's request, D-147): the run continues it, in this process or its own pod.
            trace_parent=request.headers.get("traceparent"),
        )
        return JSONResponse(r, status_code=200 if r.get("existing") else 202)

    @app.get("/flows/runs", dependencies=[Depends(auth)])
    async def list_runs(request: Request, flow: str | None = None, status: str | None = None, draft_id: str | None = None, limit: int = 20) -> dict[str, Any]:
        rows = await ctr(request).store.list_runs(flow=flow, status=status, draft_id=draft_id, limit=limit)
        return {"items": [view(r) for r in rows]}

    @app.get("/flows/runs/{run_id}", dependencies=[Depends(auth)])
    async def get_run(run_id: str, request: Request) -> dict[str, Any]:
        r = await ctr(request).store.get(run_id)
        if not r:
            raise HTTPException(404, "run not found")
        return view(r, with_state=True)

    @app.post("/flows/runs/{run_id}/cancel", dependencies=[Depends(auth)])
    async def cancel_run(run_id: str, request: Request) -> dict[str, Any]:
        return await ctr(request).runner.cancel(run_id)

    @app.post("/flows/runs/{run_id}/retry", dependencies=[Depends(auth)])
    async def retry_run(run_id: str, body: RetryBody, request: Request) -> JSONResponse:
        r = await ctr(request).runner.retry(run_id, actor=body.actor)
        return JSONResponse(r, status_code=200 if r.get("existing") else 202)

    @app.post("/flows/runs/{run_id}/replay", dependencies=[Depends(auth)])
    async def replay_run(run_id: str, body: ReplayBody, request: Request) -> JSONResponse:
        r = await ctr(request).runner.replay(run_id, body.stage, key=body.key, actor=body.actor)
        return JSONResponse(r, status_code=200 if r.get("existing") else 202)

    @app.post("/review/{draft_id}/decision", dependencies=[Depends(auth)])
    async def decision(draft_id: str, body: Decision, request: Request) -> JSONResponse:
        c = ctr(request)
        r = await review.decide(c.runner, c.deps.web, draft_id, body.decision, approval_id=body.approval_id, accepted_change_ids=body.accepted_change_ids, edits=body.edits, feedback=body.feedback, actor=body.actor)
        return JSONResponse(r, status_code=202 if body.decision != "reject" else 200)

    @app.post("/editorial/publications/{publication_id}/start", dependencies=[Depends(auth)])
    async def start_publication(publication_id: str, request: Request) -> JSONResponse:
        # D-181: the web app's publication tick hands one eligible calendar post's attempt to publish_flow.
        r = await publication.start(ctr(request).runner, publication_id, correlation_id=request.headers.get("x-correlation-id"), trace_parent=request.headers.get("traceparent"))
        return JSONResponse(r, status_code=200 if r.get("existing") else 202)

    @app.post("/ask", dependencies=[Depends(auth)])
    async def ask(body: AskRequest, request: Request) -> Any:
        c = ctr(request)
        history = [t.model_dump() for t in body.history]
        if body.stream:
            return StreamingResponse(c.ask.stream(body.question, body.ip_hash, history, body.context_slug), media_type="text/event-stream", headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})
        return await c.ask.ask(body.question, body.ip_hash, history=history, context_slug=body.context_slug)

    # --- The article index: moks-rag's cms_content (app/rag_index.py), for /admin/article-index. ---

    @app.get("/article-index", dependencies=[Depends(auth)])
    async def article_index(request: Request) -> dict[str, Any]:
        index = ctr(request).index
        if not hasattr(index, "overview"):
            return {"backend": "memory", "available": bool(getattr(index, "available", False)), "reason": "", "collection": None, "url": None, "documents": None, "error": None}
        return dict(await index.overview())

    # --- The shared moks-rag service (app/moks_rag.py): seo_intel documents and drafting help from cms_content. ---

    def rag_of(request: Request) -> RagClient:
        rag = ctr(request).deps.extra.get("rag")
        if rag is None:
            raise HTTPException(503, "moks-rag is not configured (RAG_API_URL and RAG_BEARER_TOKEN)")
        return rag

    @app.get("/seo-intel/documents", dependencies=[Depends(auth)])
    async def seo_intel_documents(request: Request, type: str | None = None, limit: int = 200) -> dict[str, Any]:
        c = ctr(request)
        rag = c.deps.extra.get("rag")
        if type is not None and type not in seo_intel.DOC_TYPES:
            raise HTTPException(422, f"type is one of {', '.join(seo_intel.DOC_TYPES)}")
        rows = await c.deps.extra["rag_docs"].list(c.settings.rag_seo_collection, type, limit) if rag is not None else []
        return {"configured": rag is not None, "collection": c.settings.rag_seo_collection, "documents": rows}

    @app.post("/seo-intel/documents", dependencies=[Depends(auth)])
    async def seo_intel_put(body: IntelDocBody, request: Request) -> dict[str, Any]:
        rag, c = rag_of(request), ctr(request)
        try:
            doc = seo_intel.uploaded_doc(body.type, body.title, body.text, doc_id=body.doc_id, target_keyword=body.target_keyword, source=body.source)
        except ValueError as e:
            raise HTTPException(422, str(e)) from e
        return await seo_intel.put(rag, c.deps.extra["rag_docs"], doc)

    @app.delete("/seo-intel/documents/{doc_id}", dependencies=[Depends(auth)])
    async def seo_intel_delete(doc_id: str, request: Request) -> dict[str, Any]:
        rag, c = rag_of(request), ctr(request)
        if not re.fullmatch(r"(keyword_cluster|gsc_performance|competitor_brief|style_guide):[A-Za-z0-9_.-]{1,250}", doc_id):
            raise HTTPException(422, "doc_id is <type>:<name>, as GET /seo-intel/documents lists it")
        await seo_intel.remove(rag, c.deps.extra["rag_docs"], doc_id)
        return {"deleted": True, "doc_id": doc_id}

    @app.post("/site-context/internal-links", dependencies=[Depends(auth)])
    async def site_internal_links(body: LinksBody, request: Request) -> dict[str, Any]:
        rag, c = rag_of(request), ctr(request)
        links = await site_context.internal_links(rag, title=body.title, headings=body.headings, site_url=c.settings.site_url, exclude=body.exclude)
        return {"links": [x.out() for x in links]}

    @app.post("/site-context/cannibalization", dependencies=[Depends(auth)])
    async def site_cannibalization(body: CannibalizationBody, request: Request) -> dict[str, Any]:
        rag, c = rag_of(request), ctr(request)
        st = c.settings
        report = await site_context.cannibalization(rag, keyword=body.keyword, topic=body.topic, site_url=st.site_url, exclude=body.exclude, embed=c.deps.extra.get("ml_embed"), min_similarity=st.rag_cannibalization_min_similarity)
        return report.out()

    @app.get("/llm-status", dependencies=[Depends(auth)])
    async def llm_status(request: Request) -> dict[str, Any]:
        """LiteLLM, the only model gateway (D-110): configured, reachable with the agent's key, the aliases this service
        asks for and LiteLLM's view of its keys and their team (spend, budget, reset). Read only; never a key."""
        c = ctr(request)
        model = getattr(c.deps.llm, "_inner", c.deps.llm)
        return await gateway_status(c.gateway, model.client if isinstance(model, GatewayLlm) else None)

    @app.get("/admin-settings", dependencies=[Depends(auth)])
    async def admin_settings(request: Request) -> dict[str, Any]:
        c = ctr(request)
        return settings_overview(await c.admin_settings.load(fresh=True), c.settings)

    @app.put("/admin-settings/{group}", dependencies=[Depends(auth)])
    async def save_admin_settings(group: str, request: Request) -> Any:
        try:
            body = await request.json()
        except ValueError:
            body = None
        if not isinstance(body, dict):
            return JSONResponse({"error": "send a JSON object"}, status_code=422)
        c = ctr(request)
        try:
            return await save_settings_group(c.admin_settings, c.settings, group, body.get("values"), body.get("actor"))
        except UnknownGroup:
            return JSONResponse({"error": "no such settings group"}, status_code=404)
        except SettingsInvalid as e:
            return JSONResponse({"error": "the settings are not valid", "issues": e.issues}, status_code=422)

    @app.get("/skills/registry", dependencies=[Depends(auth)])
    async def skills_registry() -> dict[str, Any]:
        """The skill registry (D-177, app/skill_registry): every installed skill (version, sha256, task kinds,
        dependencies, valid, active and who changed that), the profiles, and every problem found."""
        return await skill_registry().overview()

    @app.post("/skills/registry/{name}/{action}", dependencies=[Depends(auth)])
    async def skills_registry_state(name: str, action: str, request: Request) -> Any:
        """One skill: activate or deactivate it for every agent {actor, reason?}; assign it to one agent or take it away
        {actor, agent, reason?} (the database wins over the YAML, D-183); or preview it for one agent {agent}. Changes
        are audited. The skill's text never changes here: it is package files in the image."""
        if action not in ("activate", "deactivate", "assign", "unassign", "preview"):
            return JSONResponse({"error": "use activate, deactivate, assign, unassign or preview"}, status_code=404)
        try:
            body = await request.json()
        except ValueError:
            body = None
        if not isinstance(body, dict):
            return JSONResponse({"error": "send a JSON object (actor, agent, reason as the action needs)"}, status_code=422)
        reg = skill_registry()
        try:
            if action == "preview":
                return await reg.preview(name, body.get("agent"))
            if action in ("assign", "unassign"):
                return await reg.set_assignment(name, body.get("agent"), action == "assign", body.get("actor"), body.get("reason"))
            st = await reg.set_active(name, action == "activate", body.get("actor"), body.get("reason"))
        except UnknownSkill:
            return JSONResponse({"error": "no such skill"}, status_code=404)
        except ValueError as e:  # AssignmentError included: a dependency, a per-agent limit, an unknown agent
            return JSONResponse({"error": str(e)}, status_code=422)
        return {"name": name, **st.as_dict()}

    @app.post("/skills/admin/preview", dependencies=[Depends(auth)])
    async def skills_admin_preview(request: Request) -> Any:
        """KAN-183 (D-393): the registry's preview for one of the web app's admin skills {agent, skill}: whether the
        agent gets it, why, and the exact block in its instructions. The web app sends the skill (the current text or a
        stored version); nothing is read from or written to the web app here, and no model is called."""
        try:
            body = await request.json()
        except ValueError:
            body = None
        if not isinstance(body, dict) or not isinstance(body.get("skill"), dict):
            return JSONResponse({"error": "send a JSON object {agent, skill}"}, status_code=422)
        try:
            return await skill_registry().preview_admin(body["skill"], body.get("agent"))
        except ValueError as e:  # AssignmentError included
            return JSONResponse({"error": str(e)}, status_code=422)

    @app.post("/skills/registry/{name}/assignments/{agent}/reset", dependencies=[Depends(auth)])
    async def skills_registry_reset(name: str, agent: str, request: Request) -> Any:
        """Drop an admin's assignment change for one skill and agent: skill_assignments.yaml decides again. Audited."""
        try:
            body = await request.json()
        except ValueError:
            body = None
        if not isinstance(body, dict):
            return JSONResponse({"error": "send a JSON object with actor and, optionally, reason"}, status_code=422)
        try:
            return await skill_registry().reset_assignment(name, agent, body.get("actor"), body.get("reason"))
        except UnknownSkill:
            return JSONResponse({"error": "no such skill"}, status_code=404)
        except ValueError as e:
            return JSONResponse({"error": str(e)}, status_code=422)

    @app.get("/agents", dependencies=[Depends(auth)])
    async def agents_catalogue(request: Request) -> dict[str, Any]:
        """The three crews and seven agents as the code defines them, with this deployment's aliases and limits and each
        agent's skills. Read-only: an agent's definition is code."""
        return await describe_agents(ctr(request).settings, skill_registry())

    @app.get("/skills/registry/audit", dependencies=[Depends(auth)])
    async def skills_registry_audit(skill: str | None = None, limit: int = 100) -> dict[str, Any]:
        return {"items": await skill_registry().audit(skill, limit)}

    @app.get("/skills/registry/versions", dependencies=[Depends(auth)])
    async def skills_registry_versions(skill: str | None = None) -> dict[str, Any]:
        return {"items": await skill_registry().versions(skill)}

    @app.get("/skills/registry/executions", dependencies=[Depends(auth)])
    async def skills_registry_executions(run_id: str | None = None, skill: str | None = None, limit: int = 100) -> dict[str, Any]:
        return {"items": await skill_registry().executions(run_id, skill, limit)}

    @app.post("/internal/lab/run", dependencies=[Depends(lab_auth)])
    async def internal_lab_run(body: LabRunBody, request: Request) -> dict[str, Any]:
        c = ctr(request)
        lineage.bind_baggage(request.headers.get("baggage"))  # KAN-205: the Lab Job carries the step's lineage ids
        if c.lab is None:
            raise HTTPException(503, "ephemeral lab verification is not configured")
        try:
            result = await c.lab.run(
                mode=body.mode, command=body.command, capture=body.capture, run_hint=body.run_hint, emulators=body.emulators,
                purpose=body.purpose, traceparent=request.headers.get("traceparent"), size=body.size, cluster=body.cluster,
            )
        except LabValidationError as e:
            raise HTTPException(422, str(e)) from e
        # Phase 15 review (D-349 addendum): sign what ran, with a key the flow pods that build records do not hold.
        if isinstance(result, dict) and not result.get("not_started"):
            from datetime import UTC, datetime

            from .execution.verification_record import attest_run, attestation_key

            att = attest_run(
                attestation_key(c.settings.agent_token), mode=body.mode, command=body.command, attest=body.attest, result=result,
                at=datetime.now(UTC).isoformat(timespec="seconds"), subject={"article_id": body.article_id, "revision_id": body.revision_id},
            )
            if att is not None:
                result = {**result, "attestation": att}
            # KAN-195 (D-408): signed Lab evidence v3, with a per-run key from SEO_LAB_EVIDENCE_KEY (this process only).
            from .execution.lab_evidence import evidence_for_run
            from .execution.lab_tools import catalogue as lab_catalogue
            from .execution.lab_tools import commands_in

            cat = lab_catalogue()
            tools = {n: t.version for n in commands_in(body.attest or body.command) if (t := cat.tool(n)) is not None and t.version}
            envelope, rejected = evidence_for_run(
                mode=body.mode, command=body.command, attest=body.attest, result=result, subject={"article_id": body.article_id, "revision_id": body.revision_id}, tools=tools,
            )
            metrics.LAB_EVIDENCE.labels("signed" if envelope else "rejected" if rejected else "off", rejected or "").inc()
            if envelope is not None:
                result = {**result, "evidence": envelope}
            elif rejected:
                result = {**result, "evidence_rejected": rejected}
        return result

    @app.get("/internal/lab/targets", dependencies=[Depends(auth)])
    async def internal_lab_targets(request: Request) -> dict[str, Any]:
        """D-406 (KAN-192, KAN-203): discovery of the Lab target from trusted Kubernetes state, no registration: the
        nodes that carry the Lab labels, whether a Lab Job can be placed now, the CMS's switches as the agent reads them,
        and this replica's queue. Read-only; the agent token only. Node names, readiness and capacity, no addresses."""
        from .execution.lab_placement import LAB_NODE_NAME, LAB_NODE_SELECTOR, LAB_TARGET_ID
        from .execution.lab_targets import health

        c = ctr(request)
        policy = {"node": LAB_NODE_NAME, "node_selector": LAB_NODE_SELECTOR, "toleration": None, "fallback": False}
        if c.lab is None:
            return {"configured": False, "target": LAB_TARGET_ID, "policy": policy, "health": "unknown", "worker": None, "dispatch": None, "queue": None}
        worker = await c.lab.worker()
        return {
            "configured": True, "target": LAB_TARGET_ID, "policy": policy, "health": health(worker), "worker": worker.public(),
            "dispatch": (await c.lab.dispatch()).public(), "queue": c.lab.queue(),
        }

    @app.post("/internal/lab/targets/{target_id}/probe", dependencies=[Depends(auth)])
    async def internal_lab_target_probe(target_id: str, request: Request) -> dict[str, Any]:
        """D-406 (KAN-192): probe a target: its node from the API and one short sandbox Lab Job through the Lab Manager.
        Only linux-lab exists; any other id is unsupported (422). The probe does not wait in the queue."""
        from .execution.lab_placement import LAB_TARGET_ID

        c = ctr(request)
        if target_id != LAB_TARGET_ID:
            raise HTTPException(422, f"unsupported Lab target {target_id!r}: only {LAB_TARGET_ID} can be probed (D-406)")
        if c.lab is None:
            raise HTTPException(503, "ephemeral lab verification is not configured")
        return await c.lab.probe()
    @app.get("/internal/lab/status", dependencies=[Depends(auth)])
    async def internal_lab_status(request: Request) -> dict[str, Any]:
        """KAN-197 (D-409): the Lab target's node, the Lab Jobs and their waiting reasons, the runs in flight. Read-only;
        no addresses, credentials or desktop details (execution/lab_status.py)."""
        from .execution.lab_status import lab_status

        c = ctr(request)
        kube = getattr(c.lab, "kube", None) if c.lab is not None else None
        return await lab_status(kube, c.lab, c.settings.flow_runs_namespace)

    @app.post("/internal/lab/evidence/verify", dependencies=[Depends(auth)])
    async def internal_lab_evidence_verify(request: Request) -> dict[str, Any]:
        """KAN-195 (D-408): whether a v3 evidence envelope carries this Lab Manager's signature. The web app asks before it
        countersigns; only the agent token may ask (flow-run pods cannot), and the answer says nothing about the key."""
        from .execution.lab_evidence import root_key, verify_envelope

        try:
            body = await request.json()
        except ValueError:
            body = None
        ok, reason = verify_envelope(root_key(), body.get("envelope") if isinstance(body, dict) else None)
        return {"valid": ok, "reason": reason}

    @app.get("/internal/lab/demand")
    async def internal_lab_demand(request: Request) -> dict[str, int]:
        """KEDA's metrics-api scaler (D-237, KAN-105): how many lab runs need each scale-to-zero service now. Counts
        only, no secrets; reachable from the keda namespace only (jithendar.com NetworkPolicy)."""
        c = ctr(request)
        return c.lab.demand() if c.lab is not None else {"tool_cache": 0, "emulator_pool": 0}

    @app.get("/internal/lab/settings", dependencies=[Depends(auth)])
    async def internal_lab_settings(request: Request) -> dict[str, Any]:
        """Settings → AI & SEO → Lab (D-266, KAN-108): the lab's tools, packages, cache contents, emulators and the
        settings in effect, each with where it is set. Read-only; the agent token only."""
        from .lab_settings import describe as describe_lab

        c = ctr(request)
        demand = c.lab.demand() if c.lab is not None else {}
        return await describe_lab(c.settings, configured=c.lab is not None, demand=demand, longest_run_s=c.lab.longest_run_s if c.lab is not None else None, env=os.environ)

    @app.post("/internal/lab/research", dependencies=[Depends(lab_auth)])
    async def internal_lab_research(body: LabResearchBody, request: Request) -> dict[str, Any]:
        c = ctr(request)
        lineage.bind_baggage(request.headers.get("baggage"))  # KAN-205
        if c.lab is None:
            raise HTTPException(503, "ephemeral lab verification is not configured")
        missing = c.settings.lab_research_missing()
        if missing:
            raise HTTPException(503, f"the lab's research mode is off until these are set: {', '.join(missing)}")
        try:
            out = await c.lab.research(question=body.question, run_id=body.run_id, run_hint=body.run_hint, traceparent=request.headers.get("traceparent"))
        except LabValidationError as e:
            raise HTTPException(503, str(e)) from e
        from .lab_research import book_research

        try:  # KAN-159: Lab research's spend in the ledger; a booking failure never loses the research answer
            await book_research(c.ledger, out, model=c.settings.lab_research_model, run_id=body.run_id)
        except Exception as e:  # the answer already cost money: report the failure, keep the answer
            log.warning("lab research cost not booked", extra={"event": "lab_research_not_booked", "run_id": body.run_id, "error": str(e)[:200]})
        return out

    @app.post("/internal/lab/callback/{job_id}")
    async def internal_lab_callback(job_id: str, request: Request) -> dict[str, Any]:
        c = ctr(request)
        if c.lab is None:
            raise HTTPException(503, "ephemeral lab verification is not configured")
        hdr = request.headers.get("authorization") or ""
        token = hdr[7:].strip() if hdr.lower().startswith("bearer ") else ""
        try:
            payload = await request.json()
        except ValueError as e:
            raise HTTPException(400, "invalid JSON") from e
        if not isinstance(payload, dict) or not token or not c.lab.submit_callback(job_id, token, payload):
            raise HTTPException(401, "invalid lab callback token")
        if (lin := lineage.bind_baggage(request.headers.get("baggage"))) is not None:  # KAN-205: the Job's lineage ids
            tracing.annotate(dict(lin.attrs()))
        return {"ok": True}

    return app


async def serve() -> None:
    import uvicorn

    from .mcp import create_edge_app

    settings = load_settings()
    if settings.production and (len(settings.agent_token) < 32 or len(settings.callback_token) < 32):
        raise RuntimeError("SEO_AGENT_TOKEN and SEO_AGENT_CALLBACK_TOKEN must be set (≥ 32 characters)")
    setup_tracing(settings.otel_endpoint, settings.service_name, VERSION, LangfuseConfig.from_settings(settings))
    c = await build_container(settings)
    await startup(c)
    internal = uvicorn.Server(uvicorn.Config(create_app(c), host="0.0.0.0", port=int(os.environ.get("PORT", "8080")), proxy_headers=False, access_log=False, lifespan="on"))  # noqa: S104 - ClusterIP
    # The edge sits behind Kong: its X-Forwarded-For is read explicitly (one trusted hop), not via proxy_headers.
    edge = uvicorn.Server(uvicorn.Config(create_edge_app(c), host="0.0.0.0", port=settings.edge_port, proxy_headers=False, access_log=False, lifespan="on", timeout_keep_alive=75))  # noqa: S104
    try:
        await asyncio.gather(internal.serve(), edge.serve())
    finally:
        for t in c.bg:
            t.cancel()
        await _close_history(c)
        await c.pool.close()
        c.sync_pool.close()


async def _close_history(c: Container) -> None:
    """Shutdown: stop copying records into run logs and write what is still queued."""
    if c.history is None:
        return
    uninstall_run_log()
    try:
        await asyncio.wait_for(c.history.close(), 10)
    except Exception:  # noqa: S110 - best effort at shutdown
        pass


def run() -> None:
    load_secret_files()
    configure_logging()
    asyncio.run(serve())


if __name__ == "__main__":
    run()
