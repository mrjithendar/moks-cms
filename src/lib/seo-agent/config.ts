/**
 * SEO switches (docs/seo/FLOWS.md, DECISIONS.md D-54 …).
 *
 * Which path SEO work takes: "crewai" (v4) sends every AI workflow and scheduled SEO job through the seo-agent's CrewAI
 * Flows (drafting, approval → publish_flow, rejection, regeneration, and the sync/audit/recommendations/report jobs,
 * triggered by Kubernetes CronJobs; the in-process scheduler then skips those job types); "legacy" keeps v2's direct
 * Claude path (job queue + Message Batches) and the in-process scheduler. It is "crewai" exactly when the seo-agent is
 * found and answers (endpoint.ts: orchestrator(), agentStatus()); otherwise the agent is disabled.
 */
export type Orchestrator = "legacy" | "crewai";

/**
 * SEO_ORCHESTRATOR as an override: "legacy" forces the agent off, "crewai" (or the v3 alias "langgraph": the LangGraph
 * runtime no longer exists) forces it on without probing; unset or anything else: "auto" (find the agent).
 */
export function orchestratorSetting(env: Record<string, string | undefined> = process.env): Orchestrator | "auto" {
  const v = env.SEO_ORCHESTRATOR?.trim().toLowerCase();
  return v === "crewai" || v === "langgraph" ? "crewai" : v === "legacy" ? "legacy" : "auto";
}

/** Web app → seo-agent bearer token. */
export const agentToken = (env: Record<string, string | undefined> = process.env) => env.SEO_AGENT_TOKEN?.trim() || null;
/** seo-agent → web app callback bearer token (a different secret). */
export const callbackToken = (env: Record<string, string | undefined> = process.env) => env.SEO_AGENT_CALLBACK_TOKEN?.trim() || null;

/**
 * Port of the cluster-internal callback listener on the web pods (0 = off). Off when SEO_ORCHESTRATOR=legacy; otherwise
 * it listens whenever SEO_AGENT_CALLBACK_TOKEN is set (internal-server.ts), because the agent may be found at any time.
 */
export function callbackPort(env: Record<string, string | undefined> = process.env): number {
  if (orchestratorSetting(env) === "legacy") return 0;
  const n = Number(env.SEO_AGENT_CALLBACK_PORT ?? 9465);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : 0;
}

/**
 * Ask the Blog deployment switch: ASK_BLOG_ENABLED=true allows the public widget and /api/ask. Default off. Whether
 * they are actually on is then the admin's setting (lib/seo-agent/ask-settings.ts, askState()): both must be on.
 */
export const askEnabled = (env: Record<string, string | undefined> = process.env) => env.ASK_BLOG_ENABLED?.trim().toLowerCase() === "true";

/** Documentation domains the editorial crew may read (through the SSRF-safe fetcher). Same default as seo-agent. */
export const DEFAULT_DOCS_ALLOWLIST = [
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
  "sigs.k8s.io", // Kubernetes SIG projects: kwok, kind, cluster-api, kustomize, gateway-api (2026-12-14)
  "systemd.io",
  "docs.kernel.org",
  "www.gnu.org",
];

/** Public read-only MCP server switch (mirrors seo-agent's PUBLIC_MCP_ENABLED; the site shows how to connect only then). */
export const publicMcpEnabled = (env: Record<string, string | undefined> = process.env) => env.PUBLIC_MCP_ENABLED?.trim().toLowerCase() === "true";
/** Admin MCP switch (mirrors seo-agent's ADMIN_MCP_ENABLED): the OAuth endpoints refuse new authorizations while off. */
export const adminMcpEnabled = (env: Record<string, string | undefined> = process.env) => env.ADMIN_MCP_ENABLED?.trim().toLowerCase() === "true";

/**
 * Job types whose schedule is a built-in flow schedule in crewai mode (seo_flow_schedules, migration 0037); the
 * in-process scheduler (seoTick) skips them then. Every other job type is still scheduled by seoTick from SEO
 * settings, and in crewai mode it starts that job's own flow (D-170, seo-intel/job-flows.ts), so every SEO job runs
 * as a CrewAI flow run.
 */
export const FLOW_OWNED_JOBS = ["gsc_sync", "ga4_sync", "technical_scan", "recommendations", "drafts_weekly", "report_weekly", "report_monthly"] as const;

/**
 * Phase 01 row 28 (G-DUP-4): which built-in flow schedule (seo_flow_schedules, migration 0037) covers each job type in
 * FLOW_OWNED_JOBS. Three job types have no flow of their own and two flows cover more than one: the weekly
 * recommendations schedule refreshes the recommendation rules in its prepare step and drafts the week's articles (so
 * `recommendations` and `drafts_weekly` are weekly, not unscheduled), and report_flow writes both reports.
 * `recommendations_flow` stays as the on-demand run (Run now, the generate button); no schedule of its own is needed.
 */
export const FLOW_OWNED_JOB_SCHEDULES = {
  gsc_sync: "gsc_sync_flow",
  ga4_sync: "ga4_sync_flow",
  technical_scan: "tech_audit_flow",
  recommendations: "weekly_recommendations_flow",
  drafts_weekly: "weekly_recommendations_flow",
  report_weekly: "report_flow",
  report_monthly: "report_flow",
} as const satisfies Record<(typeof FLOW_OWNED_JOBS)[number], string>;

/**
 * The built-in documentation hosts plus the deployment's SEO_AGENT_DOCS_ALLOWLIST, which adds hosts (D-145; it used
 * to replace the list). The hosts an admin saved in the agent's Settings are added by docs-hosts.ts (docsHosts).
 */
export function docsAllowlist(env: Record<string, string | undefined> = process.env): string[] {
  const extra = (env.SEO_AGENT_DOCS_ALLOWLIST ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  return [...new Set([...DEFAULT_DOCS_ALLOWLIST, ...extra])];
}
