"""seo-agent settings, from environment variables only (docs/seo/AGENTS.md lists them all).

Secrets (LITELLM_API_KEY, LITELLM_ASK_API_KEY, SEO_AGENT_TOKEN, SEO_AGENT_CALLBACK_TOKEN, DATABASE_URL, SEO_AGENT_DATABASE_URL) come from
Kubernetes Secrets and are never logged, returned by an endpoint or put into a prompt. A run pod gets them as files
(SEO_AGENT_SECRETS_DIR, load_secret_files) rather than in its pod spec's environment.
"""

from __future__ import annotations

import logging
import os
import re
from collections.abc import Mapping, MutableMapping
from dataclasses import dataclass, field

from .execution.lab import LARGE_CPU as LAB_LARGE_CPU
from .execution.lab import LARGE_MEMORY as LAB_LARGE_MEMORY
from .execution.lab_build import LAB_BUILD_IMAGE
from .execution.lab_emulators import parse_names as parse_emulator_names
from .execution.lab_vcluster import parse_namespaces

# Third-party telemetry off before crewai is imported anywhere (crewai_core 1.15.30 reads these at import/first use).
# OTEL_SDK_DISABLED is deliberately NOT set: it would also switch off this service's own OpenTelemetry tracing.
# CREWAI_STORAGE_DIR points CrewAI's local storage at an emptyDir: nothing may write SQLite there (the flows use the
# Postgres persistence, app/runs.py, and a test asserts no .db file appears), but if a code path ever tried, it must
# not land in the read-only image.
for _k, _v in {
    "CREWAI_DISABLE_TELEMETRY": "true",
    "CREWAI_DISABLE_TRACKING": "true",
    "CREWAI_TRACING_ENABLED": "false",
    "CREWAI_DISABLE_VERSION_CHECK": "true",
    "CREWAI_STORAGE_DIR": "/tmp/crewai",  # noqa: S108 - emptyDir in the pod
}.items():
    os.environ.setdefault(_k, _v)

# Official documentation only (the host or a subdomain). Keep equal to moks-cms/src/lib/seo-agent/config.ts.
DEFAULT_DOCS_ALLOWLIST = (
    "kubernetes.io",
    "docs.aws.amazon.com",
    "developer.hashicorp.com",
    "docs.python.org",
    "docs.crewai.com",
    "modelcontextprotocol.io",
    "minikube.sigs.k8s.io",
    "helm.sh",
    "docs.docker.com",
    "istio.io",
    "developer.konghq.com",
    "docs.konghq.com",
    "argo-cd.readthedocs.io",
    "karpenter.sh",
    "keda.sh",
    "velero.io",
    "docs.cilium.io",
    "linkerd.io",
    "prometheus.io",
    "prometheus.github.io",
    "grafana.com",
    "opentelemetry.io",
    "docs.github.com",
    "docs.gitlab.com",
    "docs.ansible.com",
    "developers.cloudflare.com",
    "cloud.google.com",
    "learn.microsoft.com",
    "www.postgresql.org",
    "redis.io",
    "nextjs.org",
    "react.dev",
    "nodejs.org",
    "developer.mozilla.org",
    "web.dev",
    "developer.chrome.com",
    "go.dev",
    "fastapi.tiangolo.com",
    "docs.pydantic.dev",
    "docs.claude.com",
    "platform.claude.com",
    "docs.langchain.com",
    "man7.org",
    "man.openbsd.org",
    "www.openssh.com",
    "manpages.debian.org",
    "documentation.ubuntu.com",
    "docs.redhat.com",
    "wiki.archlinux.org",
    "cert-manager.io",
    "letsencrypt.org",
    "datatracker.ietf.org",
    "www.freedesktop.org",
    "sigs.k8s.io",  # Kubernetes SIG projects: kwok, kind, cluster-api, kustomize, gateway-api (2026-12-14)
    "systemd.io",
    "docs.kernel.org",
    "www.gnu.org",
)


SECRETS_DIR_ENV = "SEO_AGENT_SECRETS_DIR"


def load_secret_files(env: MutableMapping[str, str] | None = None) -> list[str]:
    """A mounted Secret as settings: every file in SEO_AGENT_SECRETS_DIR named like an environment variable, unless that
    variable is set already. Values go into this process's own environment only. Returns the names taken."""
    env = os.environ if env is None else env
    directory = env.get(SECRETS_DIR_ENV, "")
    taken: list[str] = []
    if directory and os.path.isdir(directory):
        for name in sorted(os.listdir(directory)):
            path = os.path.join(directory, name)
            if re.fullmatch(r"[A-Z][A-Z0-9_]{0,99}", name) and os.path.isfile(path) and not env.get(name):
                with open(path, encoding="utf-8") as f:
                    env[name] = f.read().strip()
                taken.append(name)
    return taken


def _bool(name: str, default: bool, env: Mapping[str, str] | None = None) -> bool:
    v = (os.environ if env is None else env).get(name, "").strip().lower()
    if v in ("1", "true", "yes", "on"):
        return True
    if v in ("0", "false", "no", "off"):
        return False
    return default


def _float(name: str, default: float, env: Mapping[str, str] | None = None) -> float:
    try:
        v = float((os.environ if env is None else env).get(name, ""))
        return v if v >= 0 else default
    except ValueError:
        return default


def _similarity(raw: str) -> float | None:
    """SEO_LAB_EXPECT_SIMILARITY (KAN-125): a ratio above 0 and at most 1; unset or invalid = not used."""
    try:
        v = float(raw.strip())
    except ValueError:
        return None
    return v if 0 < v <= 1 else None


def _int(name: str, default: int, env: Mapping[str, str] | None = None) -> int:
    try:
        v = int((os.environ if env is None else env).get(name, ""))
        return v if v >= 0 else default
    except ValueError:
        return default


@dataclass(frozen=True)
class Settings:
    database_url: str = ""
    # Next.js admin API → seo-agent (bearer). Required: the service refuses to start without it in production.
    agent_token: str = ""
    # seo-agent → Next.js internal callback API (bearer), a different secret so one leaked direction is not both.
    callback_token: str = ""
    callback_url: str = "http://jithendar-com-internal.jithendar:9465"
    # LiteLLM (D-109, D-110; app/llm_gateway.py): its OpenAI-compatible API (…/v1) is the only way this service calls a
    # chat model. LiteLLM holds the provider keys, picks the provider and model behind each alias and enforces the
    # budgets (its team and virtual keys). Ask the Blog has its own key (and so its own budget in LiteLLM); without one it
    # uses the agent's key. Without a URL and a key every model call fails (there is no other provider).
    litellm_base_url: str = ""
    litellm_api_key: str = field(default="", repr=False)
    litellm_ask_api_key: str = field(default="", repr=False)
    # The aliases asked for (LITELLM_MODEL, LITELLM_MODEL_FAST): drafting and crews, and classifying and Ask the Blog.
    llm_model: str = "cms-claude-sonnet-latest"
    llm_model_fast: str = "ops-claude-haiku-latest"
    ask_enabled: bool = False
    crew_max_tokens_per_run: int = 150_000  # ≈ a normal 4-agent run is ~80k (docs/seo/COSTS.md); cache reads not counted (D-160)
    crew_timeout_s: int = 600
    crew_max_iter: int = 4
    crew_max_rpm: int = 20
    # Per-agent LiteLLM aliases, "<crew>.<agent>" → alias, e.g. {"editorial.writer": "moks-cms-quality"}.
    crew_models: dict[str, str] = field(default_factory=dict)
    # Per-agent max_iter overrides, "<crew>.<agent>" → turns (1–20), e.g. {"editorial.researcher": 10}; others use
    # crew_max_iter.
    crew_max_iters: dict[str, int] = field(default_factory=dict)
    # The LiteLLM alias that reviews a crew's tasks before it starts (app/crews/prompt_review.py, D-116). Empty: no review.
    crew_prompt_review_model: str = ""
    # Specialized agents (app/agents, D-175). The LiteLLM alias of each model tier (CMS_MODEL_PRIMARY, CMS_MODEL_FAST,
    # CMS_MODEL_VISION; empty = the service's aliases: llm_model for primary and vision, llm_model_fast for fast), and
    # per-agent "<crew>.<agent>" overrides of the time limit per attempt (CMS_AGENT_TIMEOUTS, seconds; others use
    # crew_timeout_s) and of the retries of a transient failure (CMS_AGENT_RETRIES, 0–5; others 1). SEO_CREW_MODELS sets
    # one agent's alias.
    agent_model_primary: str = ""
    agent_model_fast: str = ""
    agent_model_vision: str = ""
    agent_timeouts: dict[str, int] = field(default_factory=dict)
    agent_retries: dict[str, int] = field(default_factory=dict)
    # Per-request timeout of a LiteLLM call. A 16k-token article body on a larger model can take minutes.
    llm_timeout_s: float = 120.0
    fanout_concurrency: int = 2
    weekly_max_articles: int = 10
    # Phase 01 row 29 (G-AI-5): the most flagged articles one performance audit analyses in depth on cms-primary when
    # the run names no deep_max. It used to be every flagged article.
    performance_deep_max: int = 10
    embeddings_provider: str = "onnx"
    embeddings_model_dir: str = "/models/bge-small-en-v1.5"
    ollama_url: str = ""
    ollama_model: str = "nomic-embed-text"
    ollama_embed_dim: int = 0  # 0 = the model's known size (embeddings.OLLAMA_MODELS)
    embeddings_timeout_s: float = 300.0  # per request to Ollama; mk4's CPU bge-m3 takes ~12 s for a batch of 8
    embeddings_api_url: str = ""
    embeddings_api_key: str = ""
    # Added to DEFAULT_DOCS_ALLOWLIST (SEO_AGENT_DOCS_ALLOWLIST, Settings → Agent limits); see docs_allowlist below.
    docs_extra_hosts: tuple[str, ...] = ()
    ask_cache_ttl_s: int = 900
    ask_top_k: int = 6
    # Cosine pre-filter for retrieved chunks, calibrated per embeddings model on the eval set = the highest floor that
    # loses no expected answer (RAG.md "Score calibration"). load_settings takes the model's value from
    # app/calibration.py unless ASK_BLOG_MIN_SCORE is set. The index is moks-rag's (bge-m3): load_settings uses that model's 0.52.
    ask_min_score: float = 0.66
    ask_retention_days: int = 30
    # The cross-encoder reranker (app/reranker.py): off until switched on; RAG_RERANKER_DIR is set by the image.
    # 0 = no limit for the three limits: every candidate, no deadline, no cap on reranks running at once.
    rag_reranker_enabled: bool = False
    rag_reranker_dir: str = ""
    rag_reranker_threads: int = 2
    rag_reranker_candidates: int = 0
    rag_reranker_timeout_ms: int = 0
    rag_reranker_max_concurrent: int = 0
    production: bool = False
    otel_endpoint: str = ""
    # Langfuse (app/langfuse.py): agent and crew spans (metadata only, no prompt or answer text) also go to Langfuse's
    # OTLP endpoint when all three are set (LANGFUSE_HOST, LANGFUSE_PUBLIC_KEY, LANGFUSE_SECRET_KEY). Not deployed (D-51).
    langfuse_host: str = ""
    langfuse_public_key: str = field(default="", repr=False)
    langfuse_secret_key: str = field(default="", repr=False)
    service_name: str = "seo-agent"
    # v4: MCP (docs/seo/MCP.md). Both servers are off until switched on; the admin one only after OAuth is verified.
    site_url: str = "https://jithendar.com"
    public_mcp_enabled: bool = False
    admin_mcp_enabled: bool = False
    edge_port: int = 8090  # MCP listener (Kong → here only); the internal API stays on PORT (8080)
    mcp_allowed_hosts: tuple[str, ...] = ("jithendar.com", "www.jithendar.com")
    public_mcp_rpm_per_ip: int = 30
    public_mcp_daily_calls: int = 5000
    admin_mcp_rpm_per_token: int = 120
    admin_kickoffs_per_hour: int = 10
    # Tools an admin switched off (app/admin_settings group "mcp"). A tool named here is refused at once and is left
    # out of the tool list after a restart. Unknown names do nothing. Nothing here can add a tool.
    mcp_admin_tools_off: tuple[str, ...] = ()
    mcp_public_tools_off: tuple[str, ...] = ()
    # Flows that may NOT be started over MCP although the code's allowlist has them. It only narrows the allowlist.
    mcp_kickoffs_off: tuple[str, ...] = ()
    flow_timeout_s: int = 1800  # wall clock per flow run (crews have their own, shorter limit)
    # Where flow runs execute (D-114, docs/seo/EXECUTION.md): "local" = in the process that takes the kickoff;
    # "kubernetes" = one Job, so one pod, per run, made by the execution manager (app/execution/).
    flow_execution: str = "local"
    flow_runs_namespace: str = ""
    flow_job_template: str = ""  # the Job file with the deployment's pod spec (container "flow")
    flow_env_dir: str = ""  # the agent's ConfigMap mounted as files, passed on to each run pod
    # Runs that may have a pod at once, not counting runs started by another run. 0 = no limit.
    flow_max_concurrent: int = 0
    flow_pod_start_s: int = 600  # added to the flow's own limit for the Job's deadline: waiting for a node and starting
    # D-176 automatic retries of a workflow that may be retried (app/workflows/retry.py). 0 = none, the default.
    flow_retry_attempts: int = 0
    flow_retry_backoff_s: int = 60  # before the second attempt; doubled for each next one
    flow_retry_backoff_max_s: int = 3600  # the longest wait between two attempts
    # KAN-206 (D-411, app/workflows/stages.py, app/workflows/circuit.py). Every default keeps the behaviour before D-411.
    flow_auto_retry: bool = True  # False: no automatic retry or resume at all (the rollback's first step)
    flow_recovery: bool = False  # classify failures, resume interrupted runs from checkpoints, reconcile side effects
    flow_resume_attempts: int = 3  # attempts (the first included) an interrupted run may have through resumes
    llm_circuit_breaker: bool = False  # per model alias: open after llm_circuit_failures in llm_circuit_window_s
    llm_circuit_failures: int = 5
    llm_circuit_window_s: int = 60
    llm_circuit_cooldown_s: int = 60  # open this long, then one probe
    llm_failover: str = ""  # approved failover aliases "from=to,from2=to2"; empty: never fail over
    llm_retry_budget_per_run: int = 0  # retries of model calls per flow run; 0 = unlimited
    flow_job_keep_s: int = 30  # a finished Job and its pod are removed this long after they end
    flow_job_ttl_s: int = 600  # Kubernetes removes a finished Job after this if the manager did not
    # Ephemeral lab verification (namespace jithendar): short-lived Jobs spawned via seo-agent-manager for
    # command fact-checking and redacted terminal PNG/GIF captures during draft_topic_flow.
    lab_verification_enabled: bool = False
    lab_manager_url: str = ""
    lab_sandbox_job_template: str = ""
    lab_k3s_ro_job_template: str = ""
    lab_job_timeout_s: int = 45
    # How long a lab pod may take to start (pull its image, start its sidecar) before its command's time begins. 0 =
    # the same as lab_job_timeout_s. A new lab image is pulled once per node: 636 MB took 97 s on 2026-12-13 (KAN-92).
    lab_start_timeout_s: int = 0
    # KAN-188 (review finding 7): a flow's lab request that the seo-agent dropped while restarting is asked once more
    # after this many seconds (0: at once).
    lab_restart_retry_s: int = 20
    # D-233: what to try, in order, when a lab pod does not start: "node" (another node), "arch" (a node of the other
    # CPU type), "digest" (the image of the last run that started), "qemu" (KAN-110: the other CPU type's build of the
    # lab image on a node of this type, under qemu; needs k8s-deployments' binfmt DaemonSet). Empty = no failover. Each
    # layer is tried once. A run under qemu has the same time limit as any other (SEO_LAB_JOB_TIMEOUT_SECONDS).
    lab_failover: tuple[str, ...] = ()
    # D-406 (KAN-193): Lab Jobs run only on the dedicated linux-lab worker. How long a run waits (queues) for it when it
    # is absent, NotReady, cordoned, full, disabled or in maintenance in the CMS; 0 = the start time. Then the run does
    # not start; it never runs on another worker. SEO_LAB_DISPATCH_PAUSED=1 pauses dispatch (the rollback switch).
    lab_queue_wait_s: int = 0
    lab_dispatch_paused: bool = False
    # D-237 (KAN-105): > 0 = the tool cache may be scaled to zero; wait up to this long for it before a lab Job.
    lab_tool_cache_wake_s: int = 0
    # D-238: shared emulator pool names for sandbox runs (app/execution/lab_pool.py POOL); empty = off (owner's choice).
    lab_pool_emulators: tuple[str, ...] = ()
    # D-245: > 0 = pool emulators scale to zero (KEDA); wait up to this long for a run's pool pods before its lab Job.
    lab_pool_wake_s: int = 0
    # D-268 (KAN-111): how many sandbox runs may use the pool's browser at once (each gets its own Chromium in one pod).
    # 0 = no cap. Over the cap a run waits for a slot, at most the start timeout, then does not start.
    lab_browser_max_parallel: int = 0
    lab_job_ttl_s: int = 60
    lab_max_commands: int = 5
    lab_max_gifs: int = 2
    # KAN-125: the similarity (0 to 1) at which a block's expected output counts as matched when it is not an exact or
    # ellipsis match. No default (owner: no preset values): unset = only exact, regex and ellipsis matches count.
    lab_expect_similarity: float | None = None
    lab_callback_base_url: str = ""
    # D-225 (KAN-93): the in-cluster tool cache lab runs install `install = "cache"` tools from. Empty = off: those
    # tools are not offered to the writer, and a command that needs one is "not verified", as before.
    lab_tool_cache_url: str = ""
    # Tries per tool before its fallbacks, and seconds between tries. 1 and 0 = one try, no wait.
    lab_install_attempts: int = 1
    # D-273: the installs' own time (Python sets, npm tools, providers, brew), apart from the command's. 0 = the start
    # time (D-254). The owner set 300 s on 2026-12-14 for sentence-transformers (189 s live on 0.5 CPU).
    lab_install_timeout_s: int = 0
    lab_install_wait_s: float = 0.0
    # D-239 (KAN-100): the rootless BuildKit sidecar for `docker build` lines. Off until the owner sets its memory limit
    # and its state size; the CPU limit is optional. Needs seccomp/AppArmor Unconfined on that one container (never
    # privileged). The image defaults to the GHCR copy (D-251: lab images only from GHCR; .github/lab-emulator-images.txt);
    # SEO_LAB_BUILD_IMAGE replaces it.
    lab_build_image: str = LAB_BUILD_IMAGE
    lab_build_memory_limit: str = ""
    lab_build_state_size: str = ""
    lab_build_cpu_limit: str = ""
    # D-231 (KAN-96): emulators a sandbox run may get as sidecars in its pod ("moto,postgres"; app/data/lab_emulators.toml).
    # Empty = none: no emulator ever starts. CPU/memory per emulator (requests = limits; empty = not set) and how many
    # runs may have emulators at once (0 = no limit of its own) are the owner's to set.
    lab_emulators: tuple[str, ...] = ()
    lab_emulator_cpu: str = ""
    lab_emulator_memory: str = ""
    lab_emulator_max_runs: int = 0
    # D-288 (KAN-130): the large run size's lab container limits (owner 2026-12-14: 2 CPU / 2 GiB). A run or block asks
    # for it (size="large", lab:size=large); it takes one of the SEO_LAB_EMULATOR_MAX_RUNS slots. Default runs keep the
    # sandbox template's resources.
    lab_large_cpu: str = LAB_LARGE_CPU
    lab_large_memory: str = LAB_LARGE_MEMORY
    # D-302 (KAN-130): a throwaway vCluster per run that asks for one (cluster="vcluster"), made from this template in
    # one of these slot namespaces (D-325, owner 2026-12-14: moks-lab-1..4, one cluster per namespace, as many as
    # SEO_LAB_EMULATOR_MAX_RUNS). SEO_LAB_VCLUSTER_NAMESPACES (comma-separated); the older SEO_LAB_VCLUSTER_NAMESPACE
    # (one namespace) is read when it is unset. Both set = on; no code defaults.
    lab_vcluster_template: str = ""
    lab_vcluster_namespaces: tuple[str, ...] = ()
    # D-232 (KAN-97): the lab's research mode (Claude Code CLI in a lab pod, models through LiteLLM with a lab-only key
    # the owner creates, research tools served by this agent). Every value is the owner's; until all are set the mode
    # refuses to run (lab_research_missing). The key itself is never here: the research Job template reads it from a
    # Secret.
    lab_research_job_template: str = ""
    lab_research_llm_base_url: str = ""  # the in-cluster LiteLLM URL (Anthropic-compatible), e.g. http://litellm.rag…:4000
    lab_research_model: str = ""  # the LiteLLM alias the lab key may use
    lab_research_max_turns: int = 0  # 0 = not set
    lab_research_timeout_s: int = 0  # 0 = not set
    lab_research_crew: bool = False  # the Editorial Researcher may start research runs on its own (owner's decision)
    # KAN-109: research mode's fetch_page converts PDFs, Office files and pages whose text came back empty through
    # moks-rag's docling-serve. Empty = off. The timeout is the owner's; 0 = the web app client's (WEBAPP_TIMEOUT_S).
    research_docling_url: str = ""
    research_docling_timeout_s: int = 0
    require_grounding_sources: bool = False
    # Schedules (app/schedules.py): how late a missed fire time still runs, e.g. after the agent was down.
    schedule_catchup_min: int = 60
    # The shared moks-rag service (app/moks_rag.py): off unless both the URL and the token are set. The agent writes
    # only to its own collection and reads the web app's articles from the CMS collection.
    rag_api_url: str = ""
    rag_bearer_token: str = ""
    rag_seo_collection: str = "seo_intel"
    rag_cms_collection: str = "cms_content"
    # The author's GitHub repositories' documents (moks-rag's repo index, D-162): read by topic validation to check
    # claims about the author's own systems. "" = not used (rag-api must also let this agent's token read it).
    rag_repos_collection: str = ""
    rag_timeout_s: float = 120.0  # ingest: rag-api embeds every chunk on CPU before it answers (its own limit is 120 s)
    rag_query_timeout_s: float = 20.0  # one query: one embedding and a Qdrant search
    # The cannibalization check's semantic part (app/site_context.py): an existing article at least this similar to
    # the new article's keyword (cosine, in this service's embeddings model) is flagged. None = not used; the
    # keyword checks still run.
    rag_cannibalization_min_similarity: float | None = None

    @property
    def docs_allowlist(self) -> tuple[str, ...]:
        """Documentation hosts the crews may fetch (a host also allows its subdomains): the built-in list plus the extra
        hosts an admin or the deployment added. Computed, so a live change of docs_extra_hosts applies at once. The web
        app's fetcher allows the same hosts (src/lib/seo-agent/docs-hosts.ts, D-145)."""
        return DEFAULT_DOCS_ALLOWLIST + tuple(h for h in self.docs_extra_hosts if h not in DEFAULT_DOCS_ALLOWLIST)

    def lab_research_missing(self) -> list[str]:
        """The research mode's settings still unset or wrong (D-232): it runs only when this is empty."""
        need = {
            "SEO_LAB_RESEARCH_JOB_TEMPLATE": self.lab_research_job_template,
            "SEO_LAB_RESEARCH_LLM_BASE_URL": self.lab_research_llm_base_url,
            "SEO_LAB_RESEARCH_MODEL": self.lab_research_model,
            "SEO_LAB_RESEARCH_MAX_TURNS": self.lab_research_max_turns,
            "SEO_LAB_RESEARCH_TIMEOUT_SECONDS": self.lab_research_timeout_s,
        }
        missing = [k for k, v in need.items() if not v]
        # Phase 07, G-AI-2: the research CLI's model calls go through the same LiteLLM as every other call. A base URL
        # on another host would send them past LiteLLM's keys, budgets and spend logs, so the mode stays off.
        if self.lab_research_llm_base_url and self.litellm_base_url and _origin(self.lab_research_llm_base_url) != _origin(self.litellm_base_url):
            missing.append("SEO_LAB_RESEARCH_LLM_BASE_URL (on the LITELLM_BASE_URL host)")
        return missing

    @property
    def rag_enabled(self) -> bool:
        return bool(self.rag_api_url and self.rag_bearer_token)

    @property
    def admin_mcp_resource(self) -> str:
        """RFC 8707 resource indicator / token audience of the admin MCP server."""
        return f"{self.site_url.rstrip('/')}/mcp/admin"


def _origin(url: str) -> tuple[str, str]:
    """A URL's scheme and host:port, lower-case: where its requests go, whatever the path (/v1 or none)."""
    from urllib.parse import urlsplit

    u = urlsplit(url.strip().lower())
    return (u.scheme, u.netloc)


def _names(raw: str) -> tuple[str, ...]:
    """A comma-separated list of tool or flow names, lower-cased, without blanks or repeats."""
    return tuple(dict.fromkeys(n.strip().lower() for n in raw.split(",") if n.strip()))


# Admin MCP tools renamed when the admin's crew jobs became content flows (2026-11-23, app/mcp/news_tools.py). An old
# name already saved in MCP_ADMIN_TOOLS_OFF keeps the renamed tool switched off.
RENAMED_TOOLS = {"list_news_jobs": "list_content_flows", "get_news_job": "get_content_flow", "kickoff_news_job": "run_content_flow"}


def _tool_names(raw: str) -> tuple[str, ...]:
    """_names, with each renamed tool under its current name."""
    return tuple(dict.fromkeys(RENAMED_TOOLS.get(n, n) for n in _names(raw)))


# A LiteLLM model alias (its model_name): letters, digits and . _ : / @ - , up to 100 characters.
ALIAS_RE = r"[A-Za-z0-9][A-Za-z0-9._:/@-]{0,99}"


def _alias(raw: str) -> str:
    """One alias from the environment, or "" when it is empty or not an alias name."""
    import re

    v = (raw or "").strip()
    return v if re.fullmatch(ALIAS_RE, v) else ""


def _models(raw: str) -> dict[str, str]:
    """SEO_CREW_MODELS: JSON object of "<crew>.<agent>" → LiteLLM alias; anything malformed is ignored."""
    import json
    import re

    try:
        v = json.loads(raw) if raw.strip() else {}
    except ValueError:
        return {}
    if not isinstance(v, dict):
        return {}
    return {k: m for k, m in v.items() if isinstance(k, str) and isinstance(m, str) and re.fullmatch(r"[a-z_]+\.[a-z_]+", k) and re.fullmatch(ALIAS_RE, m)}


def _max_iters(raw: str) -> dict[str, int]:
    """SEO_CREW_MAX_ITERS: JSON object of "<crew>.<agent>" → max_iter (1–20); anything malformed is ignored."""
    import json
    import re

    try:
        v = json.loads(raw) if raw.strip() else {}
    except ValueError:
        return {}
    if not isinstance(v, dict):
        return {}
    return {k: n for k, n in v.items() if isinstance(k, str) and re.fullmatch(r"[a-z_]+\.[a-z_]+", k) and isinstance(n, int) and not isinstance(n, bool) and 1 <= n <= 20}


def _per_agent_ints(raw: str, lo: int, hi: int) -> dict[str, int]:
    """CMS_AGENT_TIMEOUTS / CMS_AGENT_RETRIES: JSON object of "<crew>.<agent>" → an integer in [lo, hi]; anything
    malformed is ignored."""
    import json
    import re

    try:
        v = json.loads(raw) if raw.strip() else {}
    except ValueError:
        return {}
    if not isinstance(v, dict):
        return {}
    return {k: n for k, n in v.items() if isinstance(k, str) and re.fullmatch(r"[a-z_]+\.[a-z_]+", k) and isinstance(n, int) and not isinstance(n, bool) and lo <= n <= hi}


def embeddings_model_name(provider: str, model_dir: str, ollama_model: str) -> str:
    """What make_embeddings(...).name will be, without loading the model (app/calibration.py keys on it)."""
    if provider == "onnx":
        return f"onnx:{os.path.basename(model_dir.rstrip('/'))}"
    if provider == "ollama":
        return f"ollama:{ollama_model}"
    return provider


def _pool_emulators(value: str) -> tuple[str, ...]:
    """SEO_LAB_POOL_EMULATORS: known pool names only; an unknown one is logged and left out (D-238)."""
    from app.execution.lab_pool import POOL

    names = tuple(n.strip() for n in value.split(",") if n.strip())
    unknown = [n for n in names if n not in POOL]
    if unknown:
        logging.getLogger(__name__).warning(f"SEO_LAB_POOL_EMULATORS: ignoring {', '.join(unknown)} (known: {', '.join(POOL)})")
    return tuple(n for n in names if n in POOL)

def load_settings(env: Mapping[str, str] | None = None) -> Settings:
    """`env` defaults to the process environment. The admin settings store (app/admin_settings) passes the
    environment with the admin's saved values laid over it, so a saved value wins over the deployment's and every
    clamp below applies to both."""
    from .calibration import BGE_M3

    env = os.environ if env is None else env
    docs = tuple(h.strip().lower() for h in env.get("SEO_AGENT_DOCS_ALLOWLIST", "").split(",") if h.strip())
    provider = env.get("EMBEDDINGS_PROVIDER", "onnx").strip().lower() or "onnx"
    model_dir = env.get("EMBEDDINGS_MODEL_DIR", Settings.embeddings_model_dir)
    ollama_model = env.get("OLLAMA_EMBED_MODEL", Settings.ollama_model)
    # Ask the Blog's floor reads the article index's cosine, and the index is moks-rag's (bge-m3, app/rag_index.py):
    # the default follows that model, whatever EMBEDDINGS_PROVIDER this service uses for its own vectors.
    floor = BGE_M3.ask_min_score
    return Settings(
        # Its own, narrower database role when one is configured (scripts/db-role.sql); otherwise the web app's.
        database_url=env.get("SEO_AGENT_DATABASE_URL", "").strip() or env.get("DATABASE_URL", ""),
        agent_token=env.get("SEO_AGENT_TOKEN", ""),
        callback_token=env.get("SEO_AGENT_CALLBACK_TOKEN", ""),
        callback_url=env.get("SEO_AGENT_CALLBACK_URL", Settings.callback_url).rstrip("/"),
        litellm_base_url=env.get("LITELLM_BASE_URL", "").strip().rstrip("/"),
        litellm_api_key=env.get("LITELLM_API_KEY", "").strip(),
        litellm_ask_api_key=env.get("LITELLM_ASK_API_KEY", "").strip(),
        llm_model=_alias(env.get("LITELLM_MODEL", "")) or Settings.llm_model,
        llm_model_fast=_alias(env.get("LITELLM_MODEL_FAST", "")) or Settings.llm_model_fast,
        ask_enabled=_bool("ASK_BLOG_ENABLED", False, env),
        crew_max_tokens_per_run=_int("CREW_MAX_TOKENS_PER_RUN", Settings.crew_max_tokens_per_run, env),
        crew_timeout_s=_int("CREW_TIMEOUT_SECONDS", Settings.crew_timeout_s, env),
        crew_max_iter=_int("CREW_MAX_ITER", Settings.crew_max_iter, env),
        crew_max_rpm=max(1, _int("CREW_MAX_RPM", Settings.crew_max_rpm, env)),
        crew_models=_models(env.get("SEO_CREW_MODELS", "")),
        crew_max_iters=_max_iters(env.get("SEO_CREW_MAX_ITERS", "")),
        crew_prompt_review_model=_alias(env.get("CREW_PROMPT_REVIEW_MODEL", "")),
        agent_model_primary=_alias(env.get("CMS_MODEL_PRIMARY", "")),
        agent_model_fast=_alias(env.get("CMS_MODEL_FAST", "")),
        agent_model_vision=_alias(env.get("CMS_MODEL_VISION", "")),
        agent_timeouts=_per_agent_ints(env.get("CMS_AGENT_TIMEOUTS", ""), 1, 86_400),
        agent_retries=_per_agent_ints(env.get("CMS_AGENT_RETRIES", ""), 0, 5),
        llm_timeout_s=max(30.0, min(900.0, _float("SEO_LLM_TIMEOUT_SECONDS", Settings.llm_timeout_s, env))),
        fanout_concurrency=max(1, _int("SEO_AGENT_FANOUT_CONCURRENCY", Settings.fanout_concurrency, env)),
        weekly_max_articles=_int("SEO_AGENT_WEEKLY_MAX_ARTICLES", Settings.weekly_max_articles, env),
        performance_deep_max=max(0, min(200, _int("SEO_PERFORMANCE_DEEP_MAX", Settings.performance_deep_max, env))),
        embeddings_provider=provider,
        embeddings_model_dir=model_dir,
        ollama_url=env.get("OLLAMA_URL", "").rstrip("/"),
        ollama_model=ollama_model,
        ollama_embed_dim=max(0, _int("OLLAMA_EMBED_DIM", 0, env)),
        embeddings_timeout_s=max(10.0, min(1800.0, _float("EMBEDDINGS_TIMEOUT_SECONDS", Settings.embeddings_timeout_s, env))),
        embeddings_api_url=env.get("EMBEDDINGS_API_URL", ""),
        embeddings_api_key=env.get("EMBEDDINGS_API_KEY", ""),
        docs_extra_hosts=tuple(dict.fromkeys(docs)),
        ask_cache_ttl_s=_int("ASK_BLOG_CACHE_TTL_SECONDS", Settings.ask_cache_ttl_s, env),
        ask_top_k=max(1, min(12, _int("ASK_BLOG_TOP_K", Settings.ask_top_k, env))),
        ask_min_score=max(0.0, min(0.95, _float("ASK_BLOG_MIN_SCORE", floor, env))),
        ask_retention_days=_int("ASK_BLOG_RETENTION_DAYS", Settings.ask_retention_days, env),
        rag_reranker_enabled=_bool("RAG_RERANKER_ENABLED", False, env),
        rag_reranker_dir=env.get("RAG_RERANKER_DIR", "").strip(),
        rag_reranker_threads=max(1, min(16, _int("RAG_RERANKER_THREADS", Settings.rag_reranker_threads, env))),
        rag_reranker_candidates=max(0, min(100, _int("RAG_RERANKER_CANDIDATES", 0, env))),
        rag_reranker_timeout_ms=max(0, min(30_000, _int("RAG_RERANKER_TIMEOUT_MS", 0, env))),
        rag_reranker_max_concurrent=max(0, min(64, _int("RAG_RERANKER_MAX_CONCURRENT", 0, env))),
        production=env.get("APP_ENV", "") == "production",
        otel_endpoint=env.get("OTEL_EXPORTER_OTLP_ENDPOINT", ""),
        langfuse_host=env.get("LANGFUSE_HOST", "").strip().rstrip("/"),
        langfuse_public_key=env.get("LANGFUSE_PUBLIC_KEY", "").strip(),
        langfuse_secret_key=env.get("LANGFUSE_SECRET_KEY", "").strip(),
        service_name=env.get("OTEL_SERVICE_NAME", "seo-agent"),
        site_url=(env.get("SITE_URL", "").strip() or Settings.site_url).rstrip("/"),
        public_mcp_enabled=_bool("PUBLIC_MCP_ENABLED", False, env),
        admin_mcp_enabled=_bool("ADMIN_MCP_ENABLED", False, env),
        edge_port=_int("SEO_AGENT_EDGE_PORT", Settings.edge_port, env),
        mcp_allowed_hosts=tuple(h.strip().lower() for h in env.get("MCP_ALLOWED_HOSTS", "").split(",") if h.strip()) or Settings.mcp_allowed_hosts,
        public_mcp_rpm_per_ip=max(1, _int("PUBLIC_MCP_RPM_PER_IP", Settings.public_mcp_rpm_per_ip, env)),
        public_mcp_daily_calls=_int("PUBLIC_MCP_DAILY_CALLS", Settings.public_mcp_daily_calls, env),
        admin_mcp_rpm_per_token=max(1, _int("ADMIN_MCP_RPM_PER_TOKEN", Settings.admin_mcp_rpm_per_token, env)),
        admin_kickoffs_per_hour=max(1, _int("ADMIN_MCP_KICKOFFS_PER_HOUR", Settings.admin_kickoffs_per_hour, env)),
        mcp_admin_tools_off=_tool_names(env.get("MCP_ADMIN_TOOLS_OFF", "")),
        mcp_public_tools_off=_names(env.get("MCP_PUBLIC_TOOLS_OFF", "")),
        mcp_kickoffs_off=_names(env.get("MCP_KICKOFFS_OFF", "")),
        flow_timeout_s=max(60, _int("SEO_FLOW_TIMEOUT_SECONDS", Settings.flow_timeout_s, env)),
        flow_execution=_execution(env.get("FLOW_EXECUTION", "")),
        flow_runs_namespace=env.get("FLOW_RUNS_NAMESPACE", "").strip(),
        flow_job_template=env.get("FLOW_JOB_TEMPLATE", "").strip(),
        flow_env_dir=env.get("FLOW_ENV_DIR", "").strip(),
        flow_max_concurrent=_int("FLOW_MAX_CONCURRENT", 0, env),
        flow_pod_start_s=max(60, _int("FLOW_POD_START_SECONDS", Settings.flow_pod_start_s, env)),
        flow_retry_attempts=min(10, max(0, _int("FLOW_RETRY_ATTEMPTS", 0, env))),
        flow_retry_backoff_s=max(1, _int("FLOW_RETRY_BACKOFF_SECONDS", Settings.flow_retry_backoff_s, env)),
        flow_retry_backoff_max_s=max(1, _int("FLOW_RETRY_BACKOFF_MAX_SECONDS", Settings.flow_retry_backoff_max_s, env)),
        flow_auto_retry=_bool("FLOW_AUTO_RETRY", True, env),
        flow_recovery=_bool("FLOW_RECOVERY", False, env),
        flow_resume_attempts=min(10, max(1, _int("FLOW_RESUME_ATTEMPTS", Settings.flow_resume_attempts, env))),
        llm_circuit_breaker=_bool("LLM_CIRCUIT_BREAKER", False, env),
        llm_circuit_failures=min(100, max(1, _int("LLM_CIRCUIT_FAILURES", Settings.llm_circuit_failures, env))),
        llm_circuit_window_s=min(3600, max(5, _int("LLM_CIRCUIT_WINDOW_SECONDS", Settings.llm_circuit_window_s, env))),
        llm_circuit_cooldown_s=min(3600, max(5, _int("LLM_CIRCUIT_COOLDOWN_SECONDS", Settings.llm_circuit_cooldown_s, env))),
        llm_failover=env.get("LLM_FAILOVER", "").strip()[:1000],
        llm_retry_budget_per_run=min(1000, max(0, _int("LLM_RETRY_BUDGET_PER_RUN", 0, env))),
        flow_job_keep_s=_int("FLOW_JOB_KEEP_SECONDS", Settings.flow_job_keep_s, env),
        flow_job_ttl_s=max(60, _int("FLOW_JOB_TTL_SECONDS", Settings.flow_job_ttl_s, env)),
        lab_verification_enabled=_bool("SEO_LAB_VERIFICATION_ENABLED", False, env),
        lab_manager_url=env.get("SEO_LAB_MANAGER_URL", "").strip().rstrip("/"),
        lab_sandbox_job_template=env.get("SEO_LAB_SANDBOX_JOB_TEMPLATE", "").strip(),
        lab_k3s_ro_job_template=env.get("SEO_LAB_K3S_RO_JOB_TEMPLATE", "").strip(),
        lab_job_timeout_s=max(5, min(180, _int("SEO_LAB_JOB_TIMEOUT_SECONDS", Settings.lab_job_timeout_s, env))),
        lab_start_timeout_s=max(0, _int("SEO_LAB_START_TIMEOUT_SECONDS", Settings.lab_start_timeout_s, env)),
        lab_restart_retry_s=max(0, min(120, _int("SEO_LAB_RESTART_RETRY_SECONDS", Settings.lab_restart_retry_s, env))),
        lab_tool_cache_wake_s=max(0, _int("SEO_LAB_TOOL_CACHE_WAKE_SECONDS", Settings.lab_tool_cache_wake_s, env)),
        lab_queue_wait_s=max(0, min(3600, _int("SEO_LAB_QUEUE_WAIT_SECONDS", Settings.lab_queue_wait_s, env))),
        lab_dispatch_paused=_bool("SEO_LAB_DISPATCH_PAUSED", False, env),
        lab_failover=tuple(x for x in (p.strip().lower() for p in env.get("SEO_LAB_FAILOVER", "").split(",")) if x in ("node", "arch", "digest", "qemu")),
        lab_pool_emulators=_pool_emulators(env.get("SEO_LAB_POOL_EMULATORS", "")),
        lab_pool_wake_s=max(0, _int("SEO_LAB_POOL_WAKE_SECONDS", Settings.lab_pool_wake_s, env)),
        lab_browser_max_parallel=max(0, _int("SEO_LAB_BROWSER_MAX_PARALLEL", Settings.lab_browser_max_parallel, env)),
        lab_job_ttl_s=max(10, min(600, _int("SEO_LAB_JOB_TTL_SECONDS", Settings.lab_job_ttl_s, env))),
        lab_max_commands=max(1, min(15, _int("SEO_LAB_MAX_COMMANDS", Settings.lab_max_commands, env))),
        lab_max_gifs=max(0, min(5, _int("SEO_LAB_MAX_GIFS", Settings.lab_max_gifs, env))),
        lab_expect_similarity=_similarity(env.get("SEO_LAB_EXPECT_SIMILARITY", "")),
        lab_callback_base_url=env.get("SEO_LAB_CALLBACK_BASE_URL", "").strip().rstrip("/"),
        lab_tool_cache_url=env.get("SEO_LAB_TOOL_CACHE_URL", "").strip().rstrip("/"),
        lab_install_attempts=max(1, _int("SEO_LAB_INSTALL_ATTEMPTS", Settings.lab_install_attempts, env)),
        lab_install_timeout_s=max(0, _int("SEO_LAB_INSTALL_TIMEOUT_SECONDS", Settings.lab_install_timeout_s, env)),
        lab_install_wait_s=max(0.0, _float("SEO_LAB_INSTALL_WAIT_SECONDS", Settings.lab_install_wait_s, env)),
        lab_build_image=env.get("SEO_LAB_BUILD_IMAGE", "").strip() or Settings.lab_build_image,
        lab_build_memory_limit=env.get("SEO_LAB_BUILD_MEMORY_LIMIT", "").strip(),
        lab_build_state_size=env.get("SEO_LAB_BUILD_STATE_SIZE", "").strip(),
        lab_build_cpu_limit=env.get("SEO_LAB_BUILD_CPU_LIMIT", "").strip(),
        lab_emulators=tuple(parse_emulator_names(env.get("SEO_LAB_EMULATORS", ""))),
        lab_emulator_cpu=env.get("SEO_LAB_EMULATOR_CPU", "").strip(),
        lab_emulator_memory=env.get("SEO_LAB_EMULATOR_MEMORY", "").strip(),
        lab_emulator_max_runs=max(0, _int("SEO_LAB_EMULATOR_MAX_RUNS", Settings.lab_emulator_max_runs, env)),
        lab_large_cpu=env.get("SEO_LAB_LARGE_CPU", "").strip() or Settings.lab_large_cpu,
        lab_large_memory=env.get("SEO_LAB_LARGE_MEMORY", "").strip() or Settings.lab_large_memory,
        lab_vcluster_template=env.get("SEO_LAB_VCLUSTER_TEMPLATE", "").strip(),
        lab_vcluster_namespaces=parse_namespaces(env.get("SEO_LAB_VCLUSTER_NAMESPACES", "") or env.get("SEO_LAB_VCLUSTER_NAMESPACE", "")),
        lab_research_job_template=env.get("SEO_LAB_RESEARCH_JOB_TEMPLATE", "").strip(),
        lab_research_llm_base_url=env.get("SEO_LAB_RESEARCH_LLM_BASE_URL", "").strip().rstrip("/"),
        lab_research_model=env.get("SEO_LAB_RESEARCH_MODEL", "").strip(),
        lab_research_max_turns=max(0, _int("SEO_LAB_RESEARCH_MAX_TURNS", 0, env)),
        lab_research_timeout_s=max(0, _int("SEO_LAB_RESEARCH_TIMEOUT_SECONDS", 0, env)),
        lab_research_crew=_bool("SEO_LAB_RESEARCH_CREW", False, env),
        research_docling_url=env.get("SEO_RESEARCH_DOCLING_URL", "").strip().rstrip("/"),
        research_docling_timeout_s=max(0, _int("SEO_RESEARCH_DOCLING_TIMEOUT_SECONDS", 0, env)),
        require_grounding_sources=_bool("SEO_REQUIRE_GROUNDING_SOURCES", False, env),
        schedule_catchup_min=max(2, min(1440, _int("SCHEDULE_CATCHUP_MINUTES", Settings.schedule_catchup_min, env))),
        rag_api_url=env.get("RAG_API_URL", "").strip().rstrip("/"),
        rag_bearer_token=env.get("RAG_BEARER_TOKEN", "").strip(),
        rag_seo_collection=_collection(env.get("RAG_SEO_COLLECTION", ""), Settings.rag_seo_collection),
        rag_cms_collection=_collection(env.get("RAG_CMS_COLLECTION", ""), Settings.rag_cms_collection),
        rag_repos_collection=_collection(env.get("RAG_REPOS_COLLECTION", ""), Settings.rag_repos_collection),
        rag_timeout_s=max(5.0, min(600.0, _float("RAG_TIMEOUT_SECONDS", Settings.rag_timeout_s, env))),
        rag_query_timeout_s=max(2.0, min(120.0, _float("RAG_QUERY_TIMEOUT_SECONDS", Settings.rag_query_timeout_s, env))),
        rag_cannibalization_min_similarity=_optional_score(env.get("RAG_CANNIBALIZATION_MIN_SIMILARITY", "")),
    )


def _execution(raw: str) -> str:
    """local or kubernetes. Anything else is refused at start: a typo must not quietly run flows in the service."""
    v = raw.strip().lower() or "local"
    if v not in ("local", "kubernetes"):
        raise ValueError(f"FLOW_EXECUTION is local or kubernetes, not {v!r}")
    return v


def _collection(raw: str, default: str) -> str:
    """A Qdrant collection name as rag-api accepts it (lower-case letters, digits, underscores); else the default."""
    import re

    v = raw.strip()
    return v if re.fullmatch(r"[a-z][a-z0-9_]{1,62}", v) else default


def _optional_score(raw: str) -> float | None:
    """A similarity between 0 and 1, or None when empty or not a number in that range (= not used)."""
    try:
        v = float(raw)
    except ValueError:
        return None
    return v if 0.0 < v <= 1.0 else None
