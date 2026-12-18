import "server-only";
import { context, propagation } from "@opentelemetry/api";
import { withLineageBaggage } from "../lineage";
import { agentToken } from "./config";
import { agentBaseUrl } from "./endpoint";

/**
 * Web app → seo-agent (ClusterIP, bearer SEO_AGENT_TOKEN), at the endpoint endpoint.ts resolves (SEO_AGENT_URL, the
 * admin's endpoint, or the one discovered). Used by the admin SEO routes (flow kickoffs, review decisions, run
 * status/cancel) and the public /api/ask proxy. Errors surface as AgentError with the agent's status, never its
 * internals; a disabled agent is a 503.
 */
export class AgentError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** The agent's own list of problems (a 422 for crew configuration or flow inputs), when it sent one. */
    readonly issues: string[] = [],
  ) {
    super(message);
  }
}

export type AgentDeps = { fetchImpl?: typeof fetch; env?: Record<string, string | undefined> };

/** One CrewAI flow run (seo_flow_runs), as seo-agent's GET /flows/runs/{id} returns it. */
export type RunView = {
  run_id: string;
  flow: string;
  target_id: string;
  draft_id: string | null;
  status: "queued" | "running" | "retrying" | "succeeded" | "failed" | "timed_out" | "cancelled" | "paused_budget";
  current_step: string | null;
  outcome: string | null;
  outputs: Record<string, unknown>;
  error: string | null;
  tokens: number;
  cost_usd: number;
  triggered_by: string;
  started_at: string | null;
  finished_at: string | null;
  state?: Record<string, unknown>;
};

/** POST /review/{draft_id}/decision: approve starts publish_flow (only with the approval the web app recorded). */
export type Decision = { decision: "approve" | "reject" | "regenerate"; approval_id?: string | null; accepted_change_ids?: string[]; edits?: Record<string, string>; feedback?: string | null; actor?: string | null };

/** Flows a person or a schedule may start with POST /flows/{name}/kickoff. publish_flow is not one of them.
 * crew_test_flow is the CrewAI console's crew Test run (seo-agent/app/flows/crew_test.py), and skill_test_flow the Skills
 * page's Test (seo-agent/app/flows/skill_test.py, D-183): both started by an admin only. claim_verification_flow is the
 * KAN-238 claim verification pilot, started from a draft's review page (lib/editorial/claim-pilot.ts). */
export type FlowName = "backup_flow" | "gsc_sync_flow" | "ga4_sync_flow" | "tech_audit_flow" | SeoJobFlowName | QueueFlowName | "weekly_recommendations_flow" | "optimize_article_flow" | "internal_linking_flow" | ResearchDraftingFlowName | "reindex_flow" | "ask_gaps_flow" | "report_flow" | "seo_ml_flow" | "seo_intel_sync_flow" | "rag_reindex_flow" | "x_topic_spikes_flow" | "find_content_topics_flow" | "reverify_published_flow" | "validate_calendar_topic_flow" | "schedule_topic_flow" | "editorial_feedback_flow" | "visual_auditor_flow" | "editorial_quality_flow" | "claim_verification_flow" | "promotion_flow" | "content_ideas_flow" | "crew_test_flow" | "skill_test_flow" | "custom_flow" | "image_generation_flow" | "video_generation_flow" | NewsFlowName;
/** Research-first drafting (D-179): research → draft → images, each started by the one before (workflow triggers); the
 * web app starts the first for a calendar draft and the console may start any again. */
export type ResearchDraftingFlowName = "content_research_agent_flow" | "draft_topic_flow" | "add_images_to_draft_flow";
/** The SEO jobs' own flows (D-170, seo-agent/app/flows/jobs.py): each runs one web app job, no model call. */
export type SeoJobFlowName = "recommendations_flow" | "keywords_refresh_flow" | "outcomes_flow" | "retention_flow" | "drafts_digest_flow" | "auto_links_flow" | "link_check_flow" | "dataforseo_keywords_flow" | "serp_ranks_flow" | "backlinks_flow" | "ai_visibility_flow" | "content_maintenance_flow";
/** The queue flows (D-171, seo-agent/app/flows/queue.py): each runs the queued jobs of one kind, no model call itself. */
export type QueueFlowName = "seo_backfill_flow" | "search_submission_flow" | "report_data_flow" | "report_email_flow" | "rag_sync_flow" | "alt_text_flow" | "content_export_flow";
/** News desk flows a person may start (docs/news/ARCHITECTURE.md). The dispatcher is started by its CronJob only. */
export type NewsFlowName = "news_job_flow" | "news_ingest_flow" | "news_train_flow";

export const DISABLED_MESSAGE = "The SEO agent is disabled: none was found. Add its endpoint under Admin → Settings → Integrations → SEO agent.";

async function call<T>(method: string, path: string, body: unknown, deps: AgentDeps = {}, timeoutMs = 15_000, extraHeaders: Record<string, string> = {}): Promise<T> {
  const token = agentToken(deps.env);
  if (!token) throw new AgentError("The SEO agent is not configured (SEO_AGENT_TOKEN).", 503);
  const base = await agentBaseUrl(deps);
  if (!base) throw new AgentError(DISABLED_MESSAGE, 503);
  let res: Response;
  // W3C traceparent of the current span (D-147): a kickoff is stored with it and its run, in its own pod, continues
  // the same trace (seo-agent app/runs.py), so a generation job is one trace from the request to the last callback.
  const headers: Record<string, string> = { ...extraHeaders, Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  propagation.inject(context.active(), headers);
  try {
    res = await (deps.fetchImpl ?? fetch)(`${base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
  } catch {
    throw new AgentError("The SEO agent is unreachable.", 503);
  }
  const text = await res.text();
  let data: unknown = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    /* non-JSON error page */
  }
  if (!res.ok) {
    const msg = (data as { error?: unknown; detail?: unknown }).error ?? (data as { detail?: unknown }).detail;
    const issues = (data as { issues?: unknown }).issues;
    throw new AgentError(typeof msg === "string" ? msg.slice(0, 500) : `SEO agent error (${res.status}).`, res.status, Array.isArray(issues) ? issues.filter((i): i is string => typeof i === "string").slice(0, 30) : []);
  }
  return data as T;
}

/** `idempotencyKey`: the agent returns the run an earlier kickoff with the same key made, finished or not (app/runs.py). */
export const kickoff = (flow: FlowName, inputs: Record<string, unknown>, opts: { triggeredBy?: "manual" | "cron"; actor?: string; idempotencyKey?: string } = {}, deps?: AgentDeps) =>
  call<{ run_id: string; status: string; existing: boolean }>(
    "POST",
    `/flows/${flow}/kickoff`,
    { inputs, triggered_by: opts.triggeredBy ?? "manual", actor: opts.actor ?? null },
    deps,
    undefined,
    // KAN-205 (LINEAGE_EXPORT_ENABLED): the Calendar item, draft and post ids as W3C baggage, beside the traceparent.
    withLineageBaggage(opts.idempotencyKey ? { "Idempotency-Key": opts.idempotencyKey.slice(0, 200) } : {}, inputs, deps?.env),
  );
/** One flow as the agent's GET /flows describes it (CrewAI console: Run with parameters, schedules, crews). */
export type AgentFlow = {
  name: string;
  inputs_schema: JsonSchema;
  approval_only: boolean;
  schedulable: boolean;
  mcp: boolean;
  crews: string[];
  /** Since the unified catalogue (agent 2026-11-24): what the admin's catalogue starts from (lib/crewai/catalog.ts syncFromAgent). */
  label?: string;
  description?: string;
  categories?: string[];
  start?: string;
  /** Whether a step flow may start it (not approval-only, not the console's test run). */
  flow_step?: boolean;
};
/** The JSON Schema subset Pydantic emits for the flows' input models. */
export type JsonSchema = {
  type?: string | string[];
  title?: string;
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  anyOf?: JsonSchema[];
  default?: unknown;
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  minLength?: number;
  maxItems?: number;
  pattern?: string;
  additionalProperties?: boolean | JsonSchema;
  $ref?: string;
  $defs?: Record<string, JsonSchema>;
};
/** One crew's editable configuration as the code defines it (seo-agent/app/crews/config.py catalogue). */
export type AgentCrew = {
  crew: string;
  label: string;
  description: string;
  prompt_version: string;
  default_hash: string;
  tools: string[];
  models: string[];
  replay_flows: string[];
  categories?: string[];
  agents: { key: string; role: string; goal: string; backstory: string; tools: string[]; max_tokens: number | null }[];
  tasks: { key: string; agent: string; label: string; instructions: string; expected_output: string; variables: string[]; contract: string; output_editable: boolean }[];
};
/** One command in the agent's ephemeral lab (D-206: the editor's Record now). Read-only kubectl → k3s-ro, else the sandbox. */
export type LabRunResult = { exit_code: number; stdout: string; stderr: string; timed_out?: boolean };
export const labRun = (body: { mode: "sandbox" | "k3s-ro"; command: string; run_hint?: string }, deps?: AgentDeps) =>
  call<LabRunResult>("POST", "/internal/lab/run", { capture: "none", ...body }, deps, 330_000);
export const flowCatalogue = (deps?: AgentDeps) => call<{ items: AgentFlow[] }>("GET", "/flows", undefined, deps, 8_000);
/** One tool an agent can be given (seo-agent/app/config_catalogue.py). */
export type AgentTool = { name: string; description: string; groups: string[]; read_only: boolean; custom: boolean; crews: string[]; agents: string[] };
/** Everything the agent defines in code that the configuration bundle describes (GET /config-catalogue, agent ≥ 2026-11-24). */
export type AgentConfigCatalogue = {
  format: number;
  service: string;
  version: string;
  crews: AgentCrew[];
  flows: AgentFlow[];
  tools: AgentTool[];
  custom_tools: string[];
  guardrails: { id: string; title: string; applies_to: string; text: string }[];
  models: string[];
};
export const configCatalogue = (deps?: AgentDeps) => call<AgentConfigCatalogue>("GET", "/config-catalogue", undefined, deps, 10_000);
export const validateFlowInputs = (flow: string, inputs: Record<string, unknown>, deps?: AgentDeps) => call<{ inputs: Record<string, unknown> }>("POST", `/flows/${encodeURIComponent(flow)}/validate`, { inputs }, deps, 8_000);
export const crewCatalogue = (deps?: AgentDeps) => call<{ items: AgentCrew[] }>("GET", "/crews", undefined, deps, 8_000);
/** POST /custom/validate: the agent's one check of a custom crew or flow spec (seo-agent/app/crews/custom.py,
 * app/flows/custom.py); 422 with the issues. `crews`: the custom crews a flow may name. */
export const validateCustomSpec = (kind: "crew" | "flow", spec: Record<string, unknown>, crews?: string[], deps?: AgentDeps) =>
  call<{ spec: Record<string, unknown> }>("POST", "/custom/validate", { kind, spec, ...(crews ? { crews } : {}) }, deps, 8_000);
/** POST /crews/{crew}/as-spec: a crew defined in code as a spec under a new key (Duplicate). */
export const crewAsSpec = (crew: string, body: { key: string; label: string; config: Record<string, unknown> | null }, deps?: AgentDeps) =>
  call<{ spec: Record<string, unknown>; dropped_tools: string[] }>("POST", `/crews/${encodeURIComponent(crew)}/as-spec`, body, deps, 8_000);
export const validateCrewConfig = (crew: string, config: Record<string, unknown>, deps?: AgentDeps) =>
  call<{ config: Record<string, unknown>; default_hash: string; prompt_version: string }>("POST", `/crews/${encodeURIComponent(crew)}/validate`, { config }, deps, 8_000);

/** GET /readyz: the agent is up and reaches its database (System status). */
export const agentReady = (deps?: AgentDeps) => call<{ status: string; vector?: boolean; notes?: unknown }>("GET", "/readyz", undefined, deps, 4_000);
export const getRun = (runId: string, deps?: AgentDeps) => call<RunView>("GET", `/flows/runs/${encodeURIComponent(runId)}`, undefined, deps, 5_000);
export const listRuns = (q: { flow?: string; status?: string; draftId?: string; limit?: number }, deps?: AgentDeps) => {
  const p = new URLSearchParams(Object.entries({ flow: q.flow, status: q.status, draft_id: q.draftId, limit: q.limit ? String(q.limit) : undefined }).filter((e): e is [string, string] => Boolean(e[1])));
  return call<{ items: RunView[] }>("GET", `/flows/runs?${p}`, undefined, deps, 5_000);
};
export const cancelRun = (runId: string, deps?: AgentDeps) => call<{ status: string }>("POST", `/flows/runs/${encodeURIComponent(runId)}/cancel`, {}, deps);
/** D-176: a run waiting to retry starts its next attempt now; a failed, timed-out or cancelled run starts once more as a new run. */
export const retryRun = (runId: string, actor: string | null, deps?: AgentDeps) =>
  call<{ run_id: string; status: string; existing?: boolean; retry?: string }>("POST", `/flows/runs/${encodeURIComponent(runId)}/retry`, { actor }, deps);
/** KAN-206 (D-411): a new run of an ended run that re-runs `stage` and the stages after it (their checkpoints were
 * invalidated first by lib/editorial/stage-checkpoints.ts requestStageReplay). `key`: the replay id; a repeat opens the same run. */
export const replayRun = (runId: string, body: { stage: string; key: string; actor: string | null }, deps?: AgentDeps) =>
  call<{ run_id: string; status: string; existing?: boolean }>("POST", `/flows/runs/${encodeURIComponent(runId)}/replay`, body, deps);
export const decide = (draftId: string, d: Decision, deps?: AgentDeps) => call<{ run_id?: string; status: string; existing?: boolean }>("POST", `/review/${encodeURIComponent(draftId)}/decision`, d, deps);
/**
 * D-181: start publish_flow for a calendar post's publication attempt (lib/editorial/publication.ts). The agent starts
 * it with trigger "publication" and the attempt's id as idempotency key; the flow claims the attempt, which the web app
 * grants only when the post is still eligible. Not reachable through /flows/{name}/kickoff.
 */
export const startPublication = (publicationId: string, deps?: AgentDeps) =>
  call<{ run_id?: string; status: string; existing?: boolean }>("POST", `/editorial/publications/${encodeURIComponent(publicationId)}/start`, {}, deps);

/** One workflow as the agent's engine defines it (GET /workflows, D-176, seo-agent/app/workflows/registry.py). */
export type AgentWorkflow = {
  name: string;
  version: string;
  declared: boolean;
  description: string;
  inputs_schema: JsonSchema;
  triggers: { manual: boolean; approval: boolean; schedule: boolean; mcp: boolean; events: { on: string; status?: string[] | string; [k: string]: unknown }[] };
  upstream: string[];
  downstream: string[];
  retry: { retryable: boolean; on: string[]; max_attempts: number | null; attempts_now: number };
  timeout_s: number | null;
  max_concurrent: number | null;
  credentials: string[] | null;
};
export const workflowDefinitions = (deps?: AgentDeps) => call<{ items: AgentWorkflow[] }>("GET", "/workflows", undefined, deps, 8_000);

/** One agent's skills: from skill_assignments.yaml ("git") and an admin's changes ("override", D-183). */
export type AgentSkillSet = {
  agent: string;
  git: string[];
  skills: { name: string; source: "git" | "override"; version: string | null; chars: number; override?: SkillAssignmentOverride }[];
  removed: { name: string; override: SkillAssignmentOverride }[];
  chars: number;
  limits: { skills: number; chars: number };
  error?: string;
};
export type SkillAssignmentOverride = { skill: string; agent: string; assigned: boolean; reason: string | null; updated_by: string | null; updated_at: string | null };
/** One of the seven Phase 3 agents as the code defines it (GET /agents, D-183, seo-agent/app/agents/describe.py). */
export type AgentDefinition = {
  ref: string;
  key: string;
  crew: string;
  name: string;
  role: string;
  goal: string;
  responsibilities: string[];
  tools: string[];
  mode: "crew" | "vision";
  tier: string;
  tier_alias: string;
  model_alias: string;
  alias_source: string;
  timeout_s: number;
  retries: number;
  max_tokens: number;
  prompt_version: string;
  input_model: string;
  output_model: string;
  input_schema: JsonSchema;
  output_schema: JsonSchema;
  skills?: AgentSkillSet;
};
export type AgentCatalogue = { crews: { key: string; name: string; description: string; agents: string[] }[]; agents: AgentDefinition[]; skills_available: boolean };
export const agentCatalogue = (deps?: AgentDeps) => call<AgentCatalogue>("GET", "/agents", undefined, deps, 8_000);

/** One file the lab's tool cache keeps (its GET /manifest, D-236). */
export type LabCacheFile = { tool: string; version: string; arch: string; sha256: string; url: string; in_r2: boolean; on_volume: boolean };
/** A lab setting in effect (seo-agent app/lab_settings.py). `set`: the deployment gives the key; null = worked out from others. */
export type LabSettingRow = { key: string; label: string; value: string | number | boolean; unit: string; set: boolean | null; where: string; note: string };
/** GET /internal/lab/settings (D-266, KAN-108): what the lab can do and the settings it runs with, read-only. */
export type LabSettings = {
  configured: boolean;
  configmap: string;
  tools: { source: string; base_commands: string[]; python_modules: string[]; items: { name: string; version: string; install: string; fallbacks: string[]; compat: string; provides: string[] }[] };
  python_sets: { source: string; items: { name: string; modules: string[]; commands: string[] }[] };
  npm_tools: { source: string; items: { name: string; package: string; commands: string[]; modules: string[] }[] };
  cache: {
    url: string;
    mirrors_setting: { key: string; where: string };
    manifest: { updated?: string; files?: LabCacheFile[]; mirrors?: string[]; skipped?: Record<string, string> } | null;
    error: string | null;
  };
  emulators: {
    pool: { source: string; setting: string; items: { name: string; service: string; enabled: boolean; demand: number; fallback: { name: string; service: string; demand: number } | null }[] };
    sidecars: { source: string; setting: string; items: { name: string; about: string; enabled: boolean; cpu: string; memory: string }[]; error: string | null };
    demand: Record<string, number>;
  };
  settings: LabSettingRow[];
};
export const labSettings = (deps?: AgentDeps) => call<LabSettings>("GET", "/internal/lab/settings", undefined, deps, 8_000);

/** D-406 (KAN-192, KAN-203): the Lab target as the agent discovers it from the Kubernetes API. No addresses. */
export type LabNodeView = {
  name: string;
  ready: boolean;
  cordoned: boolean;
  labels_ok: boolean;
  /** D-440: the node object's own name is worker-4 (a kubelet can set its own hostname label, not another node's name). */
  identity_ok: boolean;
  blocking_taints: string[];
  schedulable: boolean;
  reason: string | null;
  other_taints: string[];
  pressure: string[];
  os: string;
  arch: string;
  kubelet: string;
  allocatable: Record<string, string>;
};
export type LabWorkerView = { available: boolean; known: boolean; reason: string | null; nodes: LabNodeView[] };
export type LabDispatchView = { target: string; enabled: boolean; maintenance: boolean; concurrency: number; timeout_s: number | null; known: boolean };
export type LabTargetsDiscovery = {
  configured: boolean;
  target: string;
  policy: { node: string; node_selector: Record<string, string>; toleration: Record<string, string> | null; fallback: boolean };
  health: string;
  worker: LabWorkerView | null;
  dispatch: LabDispatchView | null;
  queue: { active: number; waiting: number; wait_s: number; paused: boolean } | null;
};
export type LabTargetProbe = {
  target: string;
  health: string;
  worker: LabWorkerView;
  capabilities: { id: string; ok: boolean; detail: string }[];
  probe: { exit_code: number | null; stderr: string | null; not_started: boolean | null; timed_out: boolean | null; queued: string | null; node: string | null } | null;
  dispatch: LabDispatchView;
  checked_at: string;
};
export const labTargetsDiscovery = (deps?: AgentDeps) => call<LabTargetsDiscovery>("GET", "/internal/lab/targets", undefined, deps, 8_000);
/** A probe runs one short Lab Job, so it may take as long as a pod start (it does not wait in the queue). */
export const probeLabTarget = (id: string, deps?: AgentDeps) => call<LabTargetProbe>("POST", `/internal/lab/targets/${encodeURIComponent(id)}/probe`, {}, deps, 300_000);

/** The skill registry (D-177): versioned SKILL.md packages in the agent's image. Text is never edited from the admin. */
export type RegistrySkill = {
  name: string;
  description: string;
  version: string | null;
  sha256: string | null;
  task_kinds: string[];
  requires: string[];
  owner: string | null;
  references: string[];
  chars: number;
  valid: boolean;
  active: boolean;
  state: { active: boolean; reason: string | null; updated_by: string | null; updated_at: string | null } | null;
  profiles: string[];
  issues: { severity: string; code: string; message: string; skill?: string | null }[];
  agents?: { ref: string; source: "git" | "override"; assigned: boolean }[];
};
export type SkillRegistryView = {
  valid: boolean;
  states_available: boolean;
  assignments_available?: boolean;
  skills: RegistrySkill[];
  profiles: { key: string; title: string; bind: string[]; skills: string[] }[];
  agents?: AgentSkillSet[];
  issues: { severity: string; code: string; message: string; skill?: string | null }[];
};
export type SkillAuditRow = { id?: number; actor: string; action: string; skill: string; version: string | null; detail: Record<string, unknown>; at: string };
export type SkillVersionRow = { name: string; version: string; sha256: string; registered_at: string };
export type SkillExecutionRow = { run_id: string; crew: string; agent: string; skill: string; source: string; version: string | null; sha256: string | null; status: string; reason: string | null; run_status: string | null; at: string };
export type SkillPreview = {
  skill: string;
  agent: string;
  valid: boolean;
  version: string | null;
  assigned: boolean;
  decision: { status: string; reason: string | null };
  rule: string;
  block: string | null;
  chars: number;
  agent_skills: AgentSkillSet;
  issues: { severity: string; code: string; message: string }[];
};
const skillPath = (name: string) => `/skills/registry/${encodeURIComponent(name)}`;
const qs = (o: Record<string, string | number | null | undefined>) => {
  const p = new URLSearchParams(Object.entries(o).filter((e): e is [string, string | number] => e[1] != null && e[1] !== "").map(([k, v]) => [k, String(v)]));
  return p.size ? `?${p}` : "";
};
export const skillRegistry = (deps?: AgentDeps) => call<SkillRegistryView>("GET", "/skills/registry", undefined, deps, 8_000);
export const setSkillActive = (name: string, active: boolean, actor: string, reason: string | null, deps?: AgentDeps) =>
  call<RegistrySkill["state"] & { name: string }>("POST", `${skillPath(name)}/${active ? "activate" : "deactivate"}`, { actor, reason }, deps);
export const setSkillAssignment = (name: string, agent: string, assigned: boolean, actor: string, reason: string | null, deps?: AgentDeps) =>
  call<AgentSkillSet>("POST", `${skillPath(name)}/${assigned ? "assign" : "unassign"}`, { actor, agent, reason }, deps);
export const resetSkillAssignment = (name: string, agent: string, actor: string, reason: string | null, deps?: AgentDeps) =>
  call<AgentSkillSet>("POST", `${skillPath(name)}/assignments/${encodeURIComponent(agent)}/reset`, { actor, reason }, deps);
export const previewSkill = (name: string, agent: string, deps?: AgentDeps) => call<SkillPreview>("POST", `${skillPath(name)}/preview`, { agent }, deps, 8_000);
/** KAN-183 (D-393): the registry's preview for one of the web app's admin skills (the current text or a stored version). */
export type AdminSkillPreview = Omit<SkillPreview, "version" | "agent_skills"> & { source: "admin"; version: number; sha256: string; agent_skills: AgentSkillSet | null; limits: { skills: number; chars: number } };
export const previewAdminSkill = (agent: string, skill: { name: string; description: string; instructions: string; agents: string[]; tags: string[]; version: number; enabled: boolean }, deps?: AgentDeps) =>
  call<AdminSkillPreview>("POST", "/skills/admin/preview", { agent, skill }, deps, 8_000);
export const skillAudit = (q: { skill?: string; limit?: number }, deps?: AgentDeps) => call<{ items: SkillAuditRow[] }>("GET", `/skills/registry/audit${qs(q)}`, undefined, deps, 8_000);
export const skillVersions = (q: { skill?: string }, deps?: AgentDeps) => call<{ items: SkillVersionRow[] }>("GET", `/skills/registry/versions${qs(q)}`, undefined, deps, 8_000);
export const skillExecutions = (q: { skill?: string; run_id?: string; limit?: number }, deps?: AgentDeps) => call<{ items: SkillExecutionRow[] }>("GET", `/skills/registry/executions${qs(q)}`, undefined, deps, 8_000);

export type AskTurn = { q: string; a: string };
/** Optional parts of a sitewide-chat question: earlier turns (follow-ups) and the article the reader has open. */
export type AskExtras = { history?: AskTurn[]; contextSlug?: string | null };

/** Streaming answer (server-sent events) for the public /api/ask proxy. */
export async function askStream(question: string, ipHash: string | null, deps: AgentDeps = {}, extras: AskExtras = {}): Promise<Response> {
  const token = agentToken(deps.env);
  if (!token) throw new AgentError("not configured", 503);
  const base = await agentBaseUrl(deps);
  if (!base) throw new AgentError("disabled", 503);
  const body: Record<string, unknown> = { question, ip_hash: ipHash, stream: true };
  if (extras.history?.length) body.history = extras.history;
  if (extras.contextSlug) body.context_slug = extras.contextSlug;
  const res = await (deps.fetchImpl ?? fetch)(`${base}/ask`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
    cache: "no-store",
  }).catch(() => {
    throw new AgentError("unreachable", 503);
  });
  if (!res.ok || !res.body) throw new AgentError(`agent ${res.status}`, res.status >= 500 ? 503 : res.status);
  return res;
}

/**
 * The article index (/admin/article-index; seo-agent app/rag_index.py, D-119): the shared moks-rag service's
 * `cms_content` collection, which Ask the Blog and the agents search. This site writes it (lib/rag/sync.ts); the agent
 * says whether it can reach it and how many posts it holds. `documents` is null when rag-api did not answer (`error`
 * says why) or the agent has no moks-rag connection (`reason`).
 */
export type ArticleIndexOverview = { backend: string; available: boolean; reason: string; collection: string | null; url: string | null; documents: number | null; error: string | null };

export const articleIndexOverview = (deps?: AgentDeps) => call<ArticleIndexOverview>("GET", "/article-index", undefined, deps, 30_000);

/**
 * The agent's view of LiteLLM, its only LLM gateway (D-110; GET /llm-status, seo-agent/app/llm_gateway.py): whether it
 * is configured and answers, its aliases, its keys' and their team's spend and budgets, and what each alias the key
 * may use points at. Read with the agent's own keys; never a key.
 */
export type AgentLlmKey = { caller: "agent" | "ask"; alias: string | null; spend_usd: number | null; max_budget_usd: number | null; budget_duration: string | null; budget_reset_at: string | null; models: string[]; tpm_limit: number | null; rpm_limit: number | null };
export type AgentLlmStatus = {
  gateway: "litellm";
  configured: boolean;
  base_url: string | null;
  aliases: { default: string; fast: string };
  /** An authenticated GET /v1/models answered (null: not configured). */
  healthy: boolean | null;
  checked_at: string;
  keys: AgentLlmKey[];
  team: { alias: string | null; spend_usd: number | null; max_budget_usd: number | null; budget_duration: string | null; budget_reset_at: string | null; models: string[] } | null;
  models: { name: string | null; target: string | null }[];
  errors: string[];
};

export const getLlmStatus = (deps?: AgentDeps) => call<AgentLlmStatus>("GET", "/llm-status", undefined, deps, 15_000);

// --- Admin-editable agent settings (seo-agent/app/admin_settings; GET /admin-settings, PUT /admin-settings/{group}) ---

export type AgentSettingType = "text" | "integer" | "number" | "boolean" | "select" | "list" | "secret";
export type AgentSettingValue = string | number | boolean | string[] | null;
export type AgentSettingField = {
  env: string;
  label: string;
  hint: string;
  type: AgentSettingType;
  /** "live": applies at once. "restart": stored, and applies when the agent restarts. */
  apply: "live" | "restart";
  unit: string | null;
  min: number | null;
  max: number | null;
  options: string[];
  source: "admin" | "deployment" | "default";
  updated_by: string | null;
  updated_at: string | null;
  restart_pending: boolean;
  /** Not sent for a secret. */
  value?: AgentSettingValue;
  default?: AgentSettingValue;
  /** The deployment's value when its environment variable is set, else null. */
  deployment?: AgentSettingValue;
  /** Secrets only: whether one is saved, whether the deployment has one, and whether it can be saved (the agent has its key). */
  set?: boolean;
  deployment_set?: boolean;
  editable?: boolean;
};
export type AgentSettingsGroup = { id: string; title: string; description: string; fields: AgentSettingField[]; restart_pending: boolean };
export type AgentSettingsView = { groups: AgentSettingsGroup[]; secrets_key_set: boolean; refresh_seconds: number; restart_pending: boolean };

export const getAgentSettings = (deps?: AgentDeps) => call<AgentSettingsView>("GET", "/admin-settings", undefined, deps, 8_000);
/** A field that is not sent stays as it is; null clears it (the deployment's value, then the default, applies). */
export const putAgentSettings = (group: string, values: Record<string, AgentSettingValue>, actor: string, deps?: AgentDeps) =>
  call<AgentSettingsView>("PUT", `/admin-settings/${encodeURIComponent(group)}`, { values, actor }, deps, 8_000);

/** POST /internal/lab/evidence/verify (KAN-195, D-408): whether a v3 envelope carries the Lab Manager's signature. */
export type LabEvidenceVerdict = { valid: boolean; reason: string };
export const verifyLabEvidence = (envelope: unknown, deps?: AgentDeps) => call<LabEvidenceVerdict>("POST", "/internal/lab/evidence/verify", { envelope }, deps, 8_000);

/** GET /internal/lab/status (KAN-197, D-409): the Lab target's node, Lab Jobs and runs in flight. Read-only. */
export type LabNodeStatus = {
  name: string;
  ready: boolean;
  ready_since: string | null;
  schedulable: boolean;
  /** D-440: the node is worker-4 by name and carries moks.io/gui=true. */
  lab_node: boolean;
  /** Taints Lab pods do not tolerate (worker-4 should have none): while any is set, Lab runs queue. */
  blocking_taints: string[];
  gui: boolean;
  pressure: string[];
  kubelet: string | null;
  allocatable: { cpu: string | null; memory: string | null };
};
export type LabJobStatus = { name: string; created_at: string | null; state: "waiting" | "running" | "succeeded" | "failed"; waiting_reason: string | null };
export type LabStatus = {
  checked_at: string;
  configured: boolean;
  target: { name: string; state: "ready" | "unavailable" | "not_joined" | "unknown" | "off"; nodes: LabNodeStatus[]; error: string | null };
  queue: { in_flight: number; jobs: LabJobStatus[]; waiting: number; error: string | null; demand: Record<string, number> };
};
export const labStatus = (deps?: AgentDeps) => call<LabStatus>("GET", "/internal/lab/status", undefined, deps, 8_000);
