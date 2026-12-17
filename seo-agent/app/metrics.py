"""Prometheus metrics. Labels are low-cardinality by construction: flow/step/crew/status/purpose/server/tool come from
fixed sets, never from article ids, questions, URLs or client ids (the *_label helpers collapse anything else to
"other")."""

from __future__ import annotations

import json
from typing import Any

from prometheus_client import CollectorRegistry, Counter, Gauge, Histogram

REGISTRY = CollectorRegistry(auto_describe=True)

# The flows with a metric label of their own; app/flows/__init__.py adds every flow in SPECS (D-184), so one added
# there never counts as "other". The names here only keep a label for a flow a release removes.
FLOWS = {
    "find_content_topics_flow",
    "validate_calendar_topic_flow",
    "schedule_topic_flow",
    "editorial_feedback_flow",
    "gsc_sync_flow",
    "ga4_sync_flow",
    "tech_audit_flow",
    "search_submission_flow",
    "rag_sync_flow",
    "report_data_flow",
    "report_email_flow",
    "alt_text_flow",
    "content_export_flow",
    "seo_backfill_flow",
    "recommendations_flow",
    "keywords_refresh_flow",
    "outcomes_flow",
    "retention_flow",
    "content_maintenance_flow",
    "drafts_digest_flow",
    "auto_links_flow",
    "link_check_flow",
    "dataforseo_keywords_flow",
    "serp_ranks_flow",
    "backlinks_flow",
    "ai_visibility_flow",
    "weekly_recommendations_flow",
    "optimize_article_flow",
    "internal_linking_flow",
    "new_article_flow",
    "content_research_agent_flow",
    "draft_topic_flow",
    "add_images_to_draft_flow",
    "publish_flow",
    "reindex_flow",
    "ask_gaps_flow",
    "report_flow",
    "news_job_flow",
    "news_ingest_flow",
    "news_train_flow",
    "seo_ml_flow",
    "promotion_flow",
    "content_ideas_flow",
    "seo_intel_sync_flow",
    "rag_reindex_flow",
    "x_topic_spikes_flow",
    "backup_flow",
    "image_generation_flow",
    "video_generation_flow",
}
CREWS = {"optimization", "editorial", "report", "news", "promotion", "visual", "editorial_intelligence", "visual_quality", "performance_intelligence"}
PURPOSES = {"draft", "regenerate", "crew", "report", "ask_grade", "ask_answer", "classify", "ml_label", "news.crew", "news.classify", "news.vision", "news.style", "news.playground", "crew.prompt_review", "news.crew.prompt_review", "other"}
MCP_SERVERS = {"public", "admin"}
_BUCKETS = (0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300, 600, 1800)

LAB_SERVICE_WAKE = Histogram(
    "seo_lab_service_wake_seconds",
    "Time a lab run waited for a scale-to-zero lab service (tool cache, emulator pool) to answer, by outcome (D-237).",
    ["service", "outcome"],
    buckets=_BUCKETS,
    registry=REGISTRY,
)
# The lab's fact-check (lab_verify, D-230 and the lab plan's "Grafana" item). Fixed label sets: outcome and kind below,
# `tool` only names a tool on app/data/lab_tools.toml (lab_tool_label), never a command a draft made up.
LAB_COMMAND_OUTCOMES = {"verified", "failed", "cant_verify", "refused", "missing_tool", "read_only", "emulator_unavailable", "not_started", "timed_out", "lab_unavailable", "skipped"}
LAB_WARNING_KINDS = {"failover", "fallback", "emulator", "version_differs"}
LAB_FAILOVER_LAYERS = {"node", "arch", "digest", "qemu", "other"}
LAB_COMMANDS = Counter("seo_lab_commands_total", "Shell commands the lab fact-check handled, by outcome (D-230).", ["outcome"], registry=REGISTRY)
LAB_VERIFIED_WITH = Counter("seo_lab_verified_with_total", "Lab passes that carry a warning, by kind: failover, fallback, emulator, version_differs.", ["kind"], registry=REGISTRY)
LAB_TOOL_INSTALLS = Counter("seo_lab_tool_installs_total", "Tools lab runs installed from the tool cache (D-225), by tool and outcome (installed, failed).", ["tool", "outcome"], registry=REGISTRY)
LAB_FALLBACKS = Counter(
    "seo_lab_fallbacks_total",
    "Fallbacks lab runs took, by layer (tool: a drop-in ran for a listed tool; failover: node/arch/digest; emulator: sidecar or pool) and what ran.",
    ["layer", "to"],
    registry=REGISTRY,
)
# D-406 (KAN-193): Lab Jobs run only on the dedicated linux-lab worker. Fixed label sets: LAB_QUEUE_REASONS.
LAB_QUEUE_REASONS = {"paused", "target_disabled", "maintenance", "worker_unavailable", "capacity", "unschedulable", "quota"}
LAB_WORKER_AVAILABLE = Gauge("seo_lab_worker_available", "1 when the dedicated Lab worker (linux-lab) can take a Lab Job, 0 when it is absent, NotReady, cordoned or misconfigured, -1 when the nodes could not be read.", registry=REGISTRY)
LAB_QUEUED = Counter("seo_lab_runs_queued_total", "Lab runs that had to wait for the dedicated worker, by reason (no fallback to other workers, D-406).", ["reason"], registry=REGISTRY)
LAB_QUEUE_EXPIRED = Counter("seo_lab_runs_queue_expired_total", "Lab runs that waited their whole queue time and did not start, by reason (D-406).", ["reason"], registry=REGISTRY)
LAB_QUEUE_DEPTH = Gauge("seo_lab_runs_waiting", "Lab runs waiting for the dedicated worker now (this replica).", registry=REGISTRY)
LAB_PLACEMENT_REFUSED = Counter("seo_lab_placement_refused_total", "Lab objects the manager refused to create because they were not pinned to the dedicated worker, or pods that landed elsewhere (D-406).", ["where"], registry=REGISTRY)
LAB_RUNS_INTERRUPTED = Counter("seo_lab_runs_interrupted_total", "Lab runs whose pod was lost before it answered (node lost, pod failed), D-406.", registry=REGISTRY)
# KAN-195 (D-408): signed Lab evidence v3 per run, by result (signed, rejected, off) and reason (lab_evidence.REJECT_REASONS
# or ""). KAN-197 (D-409): the Lab's own state for alerts: runs waiting on a Lab pod now, and the Lab target's Ready state
# the last time the status endpoint read it (-1: not read or not allowed).
LAB_EVIDENCE = Counter("seo_lab_evidence_total", "Lab runs and their signed evidence (v3), by result (signed, rejected, off) and reject reason.", ["result", "reason"], registry=REGISTRY)
LAB_RUNS_IN_FLIGHT = Gauge("seo_lab_runs_in_flight", "Lab runs whose Job was created and whose result has not come back yet (this replica).", registry=REGISTRY)
LAB_TARGET_READY = Gauge("seo_lab_target_ready", "1 when the Lab target's node reported Ready and schedulable at the last status read, 0 when not, -1 when unknown.", registry=REGISTRY)
LAB_TARGET_READY.set(-1)
FLOW_RUNS = Counter("seo_flow_runs_total", "Flow runs by final status.", ["flow", "status"], registry=REGISTRY)
FLOW_DURATION = Histogram("seo_flow_duration_seconds", "Flow run wall-clock duration.", ["flow"], buckets=_BUCKETS, registry=REGISTRY)
# D-176 workflows: attempts that ended in a retry (by the kind of failure), and the starts of workflows waiting for a run.
FLOW_RETRIES = Counter("seo_flow_retries_total", "Flow run attempts that will be retried, by kind of failure.", ["flow", "error_type"], registry=REGISTRY)
# KAN-177 (D-391): stage checkpoints. result: written (a complete stage recorded), reused (a resumed run skipped the
# stage), no_checkpoint / inputs_changed / brief_not_complete / unavailable (a resumed run ran the stage again).
STAGE_CHECKPOINTS = Counter("seo_flow_stage_checkpoints_total", "Stage checkpoints written and looked up by resumed runs, by result.", ["flow", "stage", "result"], registry=REGISTRY)
# KAN-206 (D-411): recovery. Failures by kind (transient | terminal | ambiguous); reconciliations of uncertain effects by
# result (committed: the effect was found, absent: the reconciler showed it never happened, manual: nobody can tell);
# orphaned runs resumed from their last valid checkpoint; attempts waiting for a person to reconcile them (from the
# stage ledger, set by the sweep). A resumed or retried attempt is never counted in seo_flow_runs_total: only the run's
# final end is.
FLOW_FAILURES = Counter("seo_flow_failures_classified_total", "Flow run attempts that failed, by kind of failure (D-411).", ["flow", "kind"], registry=REGISTRY)
FLOW_RECONCILIATIONS = Counter("seo_flow_reconciliations_total", "Uncertain side effects reconciled by idempotency key, by result (D-411).", ["result"], registry=REGISTRY)
FLOW_RESUMES = Counter("seo_flow_resumes_total", "Interrupted runs resumed from their last valid checkpoint (D-411).", ["flow"], registry=REGISTRY)
FLOW_NEEDS_RECONCILIATION = Gauge("seo_flow_needs_reconciliation", "Stage attempts whose side effect nobody could confirm or rule out: a person reconciles them (D-411).", registry=REGISTRY)
FLOW_RETRY_BUDGET_EXHAUSTED = Counter("seo_flow_retry_budget_exhausted_total", "Model calls not retried because their run used its retry budget (D-411).", registry=REGISTRY)
LLM_CIRCUIT_OPEN = Gauge("seo_llm_circuit_open", "1 while the circuit of a model alias is open (calls fail fast), D-411.", ["provider"], registry=REGISTRY)
LLM_CIRCUIT_TRANSITIONS = Counter("seo_llm_circuit_transitions_total", "Circuit breaker state changes per model alias, by the state entered (D-411).", ["provider", "to"], registry=REGISTRY)
LLM_FAILOVERS = Counter("seo_llm_failovers_total", "Model calls sent to an approved failover alias while the first one's circuit was open (D-411).", ["provider", "to"], registry=REGISTRY)
WORKFLOW_EVENTS = Counter("seo_workflow_events_total", "Event triggers fired when a run ended, by outcome.", ["workflow", "outcome"], registry=REGISTRY)
STEP_DURATION = Histogram("seo_flow_step_duration_seconds", "Flow step duration.", ["flow", "step"], buckets=_BUCKETS, registry=REGISTRY)
CREW_RUNS = Counter("seo_crew_runs_total", "Crew runs by result.", ["crew", "status"], registry=REGISTRY)
# Skill registry (D-177, app/skill_registry): one per crew run × agent × skill considered; skill = a registry skill's name or "admin".
SKILL_EXECUTIONS = Counter("seo_crew_skill_executions_total", "Skills considered for crew agents, by result (loaded, skipped, failed).", ["skill", "status"], registry=REGISTRY)
LLM_TOKENS = Counter("seo_llm_tokens_total", "LLM tokens (input + output + cache).", ["model", "purpose"], registry=REGISTRY)
LLM_COST = Counter("seo_llm_cost_usd_total", "Estimated LLM cost in USD.", ["purpose"], registry=REGISTRY)
# KAN-162 (D-395): the editorial emergency mode (Calendar → Emergency control) as the agent last read it: 1 for the mode
# in force, 0 for the others; and when it was set (the web app's modeChangedAt), for the "not Normal for a day" alert.
EDITORIAL_MODES = ("normal", "drain", "stop", "approval_only")
EDITORIAL_MODE = Gauge("seo_editorial_mode", "1 for the editorial emergency mode in force (normal, drain, stop, approval_only).", ["mode"], registry=REGISTRY)
EDITORIAL_MODE_SINCE = Gauge("seo_editorial_mode_changed_timestamp_seconds", "When the editorial emergency mode was last changed (0: never).", registry=REGISTRY)


def set_editorial_mode(mode: str, since: float | None = None) -> None:
    for m in EDITORIAL_MODES:
        EDITORIAL_MODE.labels(mode=m).set(1 if m == mode else 0)
    if since is not None:
        EDITORIAL_MODE_SINCE.set(since)


DRAFTS_AWAITING = Gauge("seo_drafts_awaiting_review", "Drafts in ready_for_review (from the web app).", registry=REGISTRY)
ASK_REQUESTS = Counter("seo_ask_requests_total", "Ask-the-Blog requests by outcome.", ["outcome"], registry=REGISTRY)
REINDEX_CHUNKS = Counter("seo_embeddings_reindex_chunks_total", "Chunks (re)embedded.", registry=REGISTRY)
LAST_SUCCESS = Gauge("seo_flow_last_success_timestamp_seconds", "Last succeeded run per flow (from seo_flow_runs).", ["flow"], registry=REGISTRY)
MCP_REQUESTS = Counter("seo_mcp_requests_total", "MCP tool/resource/prompt calls.", ["server", "tool", "status"], registry=REGISTRY)
MCP_AUTH_FAILURES = Counter("seo_mcp_auth_failures_total", "Rejected MCP bearer tokens (missing, invalid, expired, revoked, wrong audience).", ["server"], registry=REGISTRY)
# v5 RAG quality (docs/seo/RAG.md). Labels: `mode` ∈ {vector, hybrid}.
RAG_CHUNK_TOKENS = Histogram(
    "seo_rag_chunk_tokens", "Tokens of each embedded chunk input (title + heading path + text), at reindex.", buckets=(32, 64, 128, 192, 256, 320, 384, 448, 480, 512, 1024), registry=REGISTRY
)
RAG_CHUNKS_TRUNCATED = Counter("seo_rag_chunks_truncated_total", "Embedded inputs longer than the model's 512 tokens (their tail is not embedded). Must stay 0.", registry=REGISTRY)
RAG_RETRIEVAL_MODE = Gauge("seo_rag_retrieval_mode", "1 for the retrieval mode in use (RAG_MODE).", ["mode"], registry=REGISTRY)
RAG_EVAL_RECALL3 = Gauge("seo_rag_eval_recall_at_3", "Recall@3 of the latest retrieval evaluation run against the live index.", registry=REGISTRY)
RAG_MODES = {"vector", "hybrid"}
# The shared moks-rag service (app/moks_rag.py). `op` ∈ MOKS_RAG_OPS, `outcome` ∈ MOKS_RAG_OUTCOMES: one count per
# request (after its retries), not per attempt.
MOKS_RAG_OPS = {"ingest", "delete", "query", "list"}
MOKS_RAG_OUTCOMES = {"ok", "error", "refused"}
MOKS_RAG_REQUESTS = Counter("seo_moks_rag_requests_total", "Requests to the shared moks-rag service, by operation and outcome (refused = a write outside the agent's own collection, never sent).", ["op", "outcome"], registry=REGISTRY)
MOKS_RAG_SECONDS = Histogram("seo_moks_rag_request_seconds", "Time of one moks-rag request, retries included.", ["op"], buckets=_BUCKETS, registry=REGISTRY)
# The cross-encoder reranker (app/reranker.py). `outcome` ∈ RERANK_OUTCOMES. The histogram is the model's own time for
# one search, observed when the computation ends, so work that outlived its search's deadline is counted too.
RERANK_OUTCOMES = {"applied", "unavailable", "busy", "timeout", "error"}
RAG_RERANK = Counter("seo_rag_rerank_total", "Searches with the reranker switched on, by outcome (anything but applied kept the fused order).", ["outcome"], registry=REGISTRY)
RAG_RERANK_SECONDS = Histogram(
    "seo_rag_rerank_seconds", "Cross-encoder time for one search's candidates.", buckets=(0.025, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.75, 1, 2, 5, 10), registry=REGISTRY
)

# v5 SEO-side ML (docs/seo/ML.md). `model` ∈ ML_MODELS, `status` ∈ ML_RUN_STATUSES, `metric` ∈ the fixed names in
# app/seo_ml/train.py EXPORTED: all bounded.
ML_MODELS = {"decay", "query_clusters", "intent", "priority", "related"}
ML_RUN_STATUSES = {"activated", "rule_kept", "needs_review", "fallback_to_rule", "failed"}
ML_TRAIN_RUNS = Counter("seo_ml_train_runs_total", "seo_ml_flow model trainings by outcome (fallback_to_rule = an active model lost to the rule).", ["model", "status"], registry=REGISTRY)
ML_MODEL_ACTIVE = Gauge("seo_ml_model_active", "1 when the model's latest version is active (the web app uses it in auto mode).", ["model"], registry=REGISTRY)
ML_METRIC = Gauge("seo_ml_metric", "Held-out metric of the latest version (model) and of the rule on the same data.", ["model", "metric"], registry=REGISTRY)
ML_FLOW_CONSECUTIVE_FAILURES = Gauge("seo_ml_flow_consecutive_failures", "Failed seo_ml_flow runs in a row (from seo_flow_runs).", registry=REGISTRY)

MCP_DURATION = Histogram("seo_mcp_request_duration_seconds", "MCP call duration.", ["server", "tool"], buckets=_BUCKETS, registry=REGISTRY)

ASK_OUTCOMES = {"answered", "fallback", "refused", "cached", "rate_limited", "disabled", "budget", "error"}

# MCP tool names are a fixed registry (app/mcp); anything else is "other".
MCP_TOOLS: set[str] = set()


def lab_tool_label(name: str) -> str:
    """A tool on the lab's tool list keeps its name; anything else is "other" (bounded label set)."""
    try:
        from .execution.lab_tools import catalogue

        cat = catalogue()
        return name if cat.tool(name) is not None or name in cat.base_commands else "other"
    except Exception:
        return "other"


def lab_failover_layer(label: str) -> str:
    """lab.py's failover label ("another node (not …)", "the other CPU type (…)", "the previous good lab image (…)") → layer."""
    if label.startswith("the other CPU type under qemu"):  # KAN-110
        return "qemu"
    return "node" if label.startswith("another node") else "arch" if label.startswith("the other CPU type") else "digest" if label.startswith("the previous good lab image") else "other"


def purpose_label(purpose: str) -> str:
    return purpose if purpose in PURPOSES else "other"


def flow_label(flow: str) -> str:
    return flow if flow in FLOWS else "other"


_PROVIDERS: set[str] = set()
PROVIDERS_MAX = 20


def provider_label(alias: str) -> str:
    """A model alias as a label: the first PROVIDERS_MAX distinct aliases as they are, any later one "other"."""
    a = (alias or "").strip()[:80] or "default"
    if a in _PROVIDERS:
        return a
    if len(_PROVIDERS) < PROVIDERS_MAX:
        _PROVIDERS.add(a)
        return a
    return "other"


def crew_label(crew: str) -> str:
    return crew if crew in CREWS else "other"


def mcp_tool_label(tool: str) -> str:
    return tool if tool in MCP_TOOLS else "other"


# --- News desk (docs/news/RUNBOOK.md "Metrics"). `news_job` is the news job id (not `job`, which Prometheus sets to the
# scrape job): bounded because the web app refuses more than
# MAX_NEWS_JOBS (25) jobs; every other label comes from a fixed set below.
MAX_NEWS_JOBS = 25
NEWS_SOURCE_TYPES = {"rss", "atom", "json_api", "github_releases", "sitemap", "html_allowlisted"}
NEWS_DECISIONS = {"selected", "rejected"}
NEWS_DRAFT_STATUSES = {"ready_for_review", "failed_quality", "incomplete", "paused_budget", "dry_run", "failed", "duplicate"}
NEWS_GATES = {"source_similarity", "grounding", "quotes", "value", "style", "seo", "duplicate", "web_validation"}
NEWS_IMAGE_PROVIDERS = {"template", "litellm", "gemini", "openai"}
NEWS_COST_KINDS = {"llm", "image"}
NEWS_MODELS = {"classifier", "ranker"}

NEWS_RUNS = Counter("news_runs_total", "News job runs by final status.", ["news_job", "status"], registry=REGISTRY)
NEWS_RUN_DURATION = Histogram("news_run_duration_seconds", "News job run duration.", ["news_job"], buckets=_BUCKETS, registry=REGISTRY)
NEWS_ITEMS_FETCHED = Counter("news_items_fetched_total", "Feed items fetched (before dedupe).", ["source_type"], registry=REGISTRY)
NEWS_SOURCE_ERRORS = Counter("news_source_errors_total", "Source fetch/parse failures.", ["source_type"], registry=REGISTRY)
NEWS_CANDIDATES = Counter("news_candidates_total", "Scored candidates by decision.", ["decision"], registry=REGISTRY)
NEWS_DRAFTS = Counter("news_drafts_total", "News drafts by outcome.", ["status"], registry=REGISTRY)
NEWS_QUALITY_FAILURES = Counter("news_quality_failures_total", "Drafts failing a quality gate (one count per failed gate).", ["gate"], registry=REGISTRY)
NEWS_IMAGES = Counter("news_images_generated_total", "Cover images by provider and outcome.", ["provider", "status"], registry=REGISTRY)
NEWS_COST = Counter("news_cost_usd_total", "News desk spend in USD.", ["kind"], registry=REGISTRY)
NEWS_MODEL_AUC = Gauge("news_model_auc", "Held-out AUC (ranker) / macro F1 (classifier) of the active model.", ["model"], registry=REGISTRY)
NEWS_BUDGET_RATIO = Gauge("news_budget_used_ratio", "News spend / cap for the current period.", ["scope"], registry=REGISTRY)
NEWS_SOURCE_FAILING_SINCE = Gauge("news_source_failing_seconds", "Seconds since the longest-failing enabled source last succeeded (0 = all healthy).", registry=REGISTRY)
NEWS_JOB_CONSECUTIVE_FAILURES = Gauge("news_job_consecutive_failures", "Consecutive failed runs per job.", ["news_job"], registry=REGISTRY)

# Editorial automation (moks-cms D-150 to D-157). Fixed label sets; a run pod's counts reach the manager (D-114).
EDITORIAL_TOPIC_SOURCES = {"x_trend", "x_search", "news", "gsc_gap", "content_idea", "dataforseo"}
EDITORIAL_TOPICS_FOUND = Counter("seo_editorial_topics_found_total", "Topics a discovery run stored, by source (a topic found in several places counts once for each).", ["source"], registry=REGISTRY)
EDITORIAL_TOPIC_RESEARCH = Counter("seo_editorial_topic_research_total", "Topics validate_calendar_topic_flow decided (D-178), by outcome: valid, invalid, held, failed.", ["outcome"], registry=REGISTRY)
EDITORIAL_PLANNED = Counter("seo_editorial_topics_planned_total", "Topics schedule_topic_flow tried to put on the calendar (D-178), by planned_by (ranking) and outcome (scheduled, no_slot, skipped).", ["planned_by", "outcome"], registry=REGISTRY)
EDITORIAL_SOURCE_RUNS = Counter("seo_editorial_discovery_source_total", "Topic sources find_content_topics_flow asked (D-178), by source and status: succeeded, empty, failed, skipped (off), not_due.", ["source", "status"], registry=REGISTRY)
DISCOVERY_DECISIONS = Counter("seo_discovery_decisions_total", "Decisions find_content_topics_flow recorded for raw topic candidates (D-378, KAN-169), by decision: created, merged_into, duplicate_of, seen_before, already_covered, no_demand, unusable, over_cap, source_error.", ["decision"], registry=REGISTRY)
DISCOVERY_ACCOUNTING_ERRORS = Counter("seo_discovery_accounting_errors_total", "Topic discovery runs whose candidate decisions did not add up to the raw candidates (D-378); each one fails the run as accounting_error.", registry=REGISTRY)
EDITORIAL_TOPIC_MODEL = Counter("seo_editorial_topic_model_trainings_total", "SEO feedback runs, by result: activated, not_better, collecting_data.", ["result"], registry=REGISTRY)


def topic_source_label(source: str) -> str:
    return source if source in EDITORIAL_TOPIC_SOURCES else "other"

NEWS_JOB_LAST_DRAFT = Gauge("news_job_last_draft_timestamp_seconds", "Last draft that reached review, per job.", ["news_job"], registry=REGISTRY)
NEWS_QUALITY_FAILURE_RATIO = Gauge("news_quality_failure_ratio_7d", "Share of drafts failing quality over 7 days.", registry=REGISTRY)


def one_of(value: str, allowed: set[str]) -> str:
    return value if value in allowed else "other"


# Image prompts refused before the image call because they ask a model to draw evidence (KAN-179, D-381): `rule` is
# one of app/fake_evidence.py RULES, `source` is crew (the Visual crew's prompt) or as_written (the person's or the
# site's prompt, sent without the crew).
FAKE_EVIDENCE_SOURCES = {"crew", "as_written"}
FAKE_EVIDENCE_REFUSALS = Counter("seo_visual_fake_evidence_refusals_total", "Image prompts refused because they ask for fabricated evidence (KAN-179), by rule and source.", ["rule", "source"], registry=REGISTRY)


def record_fake_evidence_refusal(rule: str, source: str) -> None:
    from .fake_evidence import RULES

    FAKE_EVIDENCE_REFUSALS.labels(one_of(rule, set(RULES)), one_of(source, FAKE_EVIDENCE_SOURCES)).inc()


# --- LLM call outcomes and reindex reuse (docs/seo/RAG.md). `outcome` ∈ LLM_OUTCOMES.
LLM_OUTCOMES = {"ok", "invalid", "truncated", "refused", "cancelled"}
LLM_CALLS = Counter("seo_llm_calls_total", "LLM calls booked, by outcome (truncated = stop_reason max_tokens; cancelled = stream closed early).", ["purpose", "outcome"], registry=REGISTRY)
REINDEX_REUSED = Counter("seo_embeddings_reindex_reused_total", "Chunks whose stored embedding was reused (same text, moved within the article).", registry=REGISTRY)


def llm_outcome_label(outcome: str) -> str:
    return one_of(outcome, LLM_OUTCOMES)


# --- CrewAI internals (docs/seo/OPERATIONS.md "Observability"): one sample per crew run, task and tool call.
# `crew` is crew_label(); `agent` is an agent key of that crew (a fixed set, AGENT_KEYS); `tool` is an allowlisted tool.
AGENT_KEYS = {"analyst", "editor", "reviewer", "researcher", "writer", "seo_editor", "copywriter", "strategist", "planner", "fact_checker", "art_director", "seo_strategist", "quality_reviewer", "visual_auditor", "performance_analyst",
              # G-EV-5 (Phase 15): the report, visual and news crews' agents, which were all counted as "agent"
              "site_analyst", "prompt_engineer", "diagram_writer", "infographic_writer", "librarian", "agent"}
TOOL_STATUSES = {"ok", "error", "timeout", "cancelled"}
CREW_DURATION = Histogram("seo_crew_duration_seconds", "Crew run wall-clock duration, by result.", ["crew", "status"], buckets=_BUCKETS, registry=REGISTRY)
CREW_TOKENS = Counter("seo_crew_tokens_total", "Tokens spent by crew runs.", ["crew"], registry=REGISTRY)
CREW_COST = Counter("seo_crew_cost_usd_total", "Estimated cost of crew runs in USD.", ["crew"], registry=REGISTRY)
TASK_DURATION = Histogram("seo_crew_task_duration_seconds", "Crew task duration (sequential crews: from the previous task's end).", ["crew", "agent"], buckets=_BUCKETS, registry=REGISTRY)
TOOL_CALLS = Counter("seo_crew_tool_calls_total", "Tool calls made by crew agents, by result.", ["crew", "tool", "status"], registry=REGISTRY)
TOOL_DURATION = Histogram("seo_crew_tool_duration_seconds", "Tool call duration.", ["crew", "tool"], buckets=_BUCKETS, registry=REGISTRY)
# Specialized agents (app/agents, Phase 3): one execution of one agent, retries included.
AGENT_RUNS = Counter("seo_agent_runs_total", "Specialized agent executions by result (completed, failed, budget).", ["crew", "agent", "status"], registry=REGISTRY)
AGENT_DURATION = Histogram("seo_agent_duration_seconds", "Specialized agent execution duration, retries included.", ["crew", "agent"], buckets=_BUCKETS, registry=REGISTRY)


def agent_label(agent: str | None) -> str:
    return one_of(agent or "agent", AGENT_KEYS)


def tool_label(tool: str) -> str:
    from .tools import ALL_TOOLS

    return tool if tool in ALL_TOOLS else "other"


# --- Isolated execution (D-114): a run pod's metrics, carried to the long-lived manager -------------------------------
# A run pod is gone before Prometheus could scrape it. It saves what it counted on its run row (app/runner.py) and the
# execution manager adds that to its own metrics (app/execution/manager.py), which Prometheus scrapes as before.
_CARRIED = ("counter", "gauge", "histogram")


def _collectors() -> dict[str, Any]:
    collectors: list[Any] = list(REGISTRY._collector_to_names)
    return {c._name: c for c in collectors if getattr(c, "_type", None) in _CARRIED}


def snapshot() -> dict[str, Any]:
    """Every sample now: {name: {"type", "rows": {labels as JSON: value | [bucket counts, sum]}}}."""
    out: dict[str, Any] = {}
    for name, c in _collectors().items():
        children = list(c._metrics.items()) if c._labelnames else [((), c)]
        rows: dict[str, Any] = {}
        for labels, child in children:
            key = json.dumps(list(labels))
            rows[key] = [[b.get() for b in child._buckets], child._sum.get()] if c._type == "histogram" else child._value.get()
        out[name] = {"type": c._type, "rows": rows}
    return out


def changes(before: dict[str, Any], after: dict[str, Any]) -> dict[str, Any]:
    """What happened between two snapshots: counter and histogram increases, and gauges that were set."""
    out: dict[str, Any] = {}
    for name, metric in after.items():
        old = (before.get(name) or {}).get("rows") or {}
        rows: dict[str, Any] = {}
        for key, value in metric["rows"].items():
            if metric["type"] == "counter":
                grew = value - old.get(key, 0.0)
                if grew > 0:
                    rows[key] = grew
            elif metric["type"] == "gauge":
                if key not in old or old[key] != value:
                    rows[key] = value
            else:
                buckets, total = value
                had, had_total = old.get(key) or [[0.0] * len(buckets), 0.0]
                grew = [b - h for b, h in zip(buckets, had, strict=True)]
                if any(grew):
                    rows[key] = [grew, total - had_total]
        if rows:
            out[name] = {"type": metric["type"], "rows": rows}
    return out


def apply(delta: dict[str, Any]) -> None:
    """Adds a run pod's changes to this process's metrics. A metric or label set this release does not have is skipped."""
    mine = _collectors()
    for name, metric in delta.items():
        c = mine.get(name)
        if c is None or c._type != metric.get("type"):
            continue
        for key, value in (metric.get("rows") or {}).items():
            labels = json.loads(key)
            if len(labels) != len(c._labelnames):
                continue
            child = c.labels(*labels) if labels else c
            if c._type == "counter":
                child.inc(value)
            elif c._type == "gauge":
                child.set(value)
            elif len(value[0]) == len(child._buckets):
                for bucket, n in zip(child._buckets, value[0], strict=True):
                    if n:
                        bucket.inc(n)
                child._sum.inc(value[1])
