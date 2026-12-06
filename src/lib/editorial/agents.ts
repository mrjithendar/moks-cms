import "server-only";
import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";

/**
 * Agent execution history (D-183): seo_agent_executions (migration 0080), one row per execution of one of the seven
 * Phase 3 agents, written by the SEO agent (seo-agent/app/agents/executions.py) and only read here. For AI & automation
 * → Agents: per agent, how often it ran, how often it failed and why, tokens, cost and time; and its latest executions.
 */

export const AGENT_REF = /^[a-z][a-z0-9_]{1,39}\.[a-z][a-z0-9_]{1,39}$/;
/** A registry skill's name (seo-agent/app/skill_registry/package.py NAME_RE), at most 64 characters. */
export const SKILL_NAME = /^(?=.{1,64}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;

export type AgentStats = {
  agentRef: string;
  executions: number;
  completed: number;
  failed: number;
  budget: number;
  llmCalls: number;
  totalTokens: number;
  costUsd: number;
  medianMs: number | null;
  lastAt: string | null;
  lastError: { code: string | null; message: string | null; at: string; runId: string | null } | null;
  topErrors: { code: string; count: number }[];
};

export type AgentExecution = {
  executionId: string;
  runId: string | null;
  crew: string;
  agent: string;
  agentRef: string;
  promptVersion: string;
  mode: string;
  status: "completed" | "failed" | "budget";
  errorCode: string | null;
  errorMessage: string | null;
  attempts: number;
  modelAlias: string;
  models: string[];
  llmCalls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
  costUsd: number;
  toolCalls: string[];
  skills: string[];
  traceId: string | null;
  startedAt: string;
  durationMs: number;
  flow: string | null;
  runNumber: number | null;
};

const iso = (v: unknown): string | null => (v == null ? null : v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString());
const arr = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === "string" ? v.replace(/^\{|\}$/g, "").split(",").filter(Boolean).map((x) => x.replace(/^"|"$/g, "")) : []);

/** Migration 0080 applied? Pages say so instead of failing while it is not. */
export async function hasAgentExecutions(db?: Db): Promise<boolean> {
  const d = db ?? (await getDb());
  const [r] = rowsOf<{ ok: boolean }>(await d.execute(sql`select to_regclass('seo_agent_executions') is not null as ok`));
  return Boolean(r?.ok);
}

/** Every agent that ran in the last `days` days (default 30), keyed by "<crew>.<agent>". */
export async function agentStats(opts: { days?: number; now?: Date } = {}, db?: Db): Promise<Map<string, AgentStats>> {
  const d = db ?? (await getDb());
  const days = Math.min(365, Math.max(1, Math.trunc(opts.days ?? 30)));
  const since = sql`${(opts.now ?? new Date()).toISOString()}::timestamptz - make_interval(days => ${days})`;
  const [totals, errors, lasts] = await Promise.all([
    d
      .execute(
        sql`select agent_ref, count(*)::int as executions, count(*) filter (where status = 'completed')::int as completed,
          count(*) filter (where status = 'failed')::int as failed, count(*) filter (where status = 'budget')::int as budget,
          coalesce(sum(llm_calls), 0)::int as llm_calls, coalesce(sum(total_tokens), 0)::bigint as total_tokens, coalesce(sum(cost_usd), 0)::float8 as cost_usd,
          percentile_cont(0.5) within group (order by duration_ms) filter (where status = 'completed') as median_ms, max(started_at) as last_at
        from seo_agent_executions where started_at > ${since} group by agent_ref`,
      )
      .then((x) => rowsOf<Record<string, unknown>>(x)),
    d
      .execute(sql`select agent_ref, coalesce(error_code, status) as code, count(*)::int as n from seo_agent_executions where started_at > ${since} and status <> 'completed' group by 1, 2 order by 1, 3 desc`)
      .then((x) => rowsOf<Record<string, unknown>>(x)),
    d
      .execute(
        sql`select distinct on (agent_ref) agent_ref, error_code, error_message, started_at, run_id from seo_agent_executions
        where started_at > ${since} and status <> 'completed' order by agent_ref, started_at desc`,
      )
      .then((x) => rowsOf<Record<string, unknown>>(x)),
  ]);
  const out = new Map<string, AgentStats>();
  for (const r of totals) {
    const ref = String(r.agent_ref);
    out.set(ref, {
      agentRef: ref,
      executions: Number(r.executions),
      completed: Number(r.completed),
      failed: Number(r.failed),
      budget: Number(r.budget),
      llmCalls: Number(r.llm_calls),
      totalTokens: Number(r.total_tokens),
      costUsd: Number(r.cost_usd),
      medianMs: r.median_ms == null ? null : Math.round(Number(r.median_ms)),
      lastAt: iso(r.last_at),
      lastError: null,
      topErrors: [],
    });
  }
  for (const e of errors) out.get(String(e.agent_ref))?.topErrors.push({ code: String(e.code), count: Number(e.n) });
  for (const l of lasts) {
    const s = out.get(String(l.agent_ref));
    if (s) s.lastError = { code: l.error_code ? String(l.error_code) : null, message: l.error_message ? String(l.error_message) : null, at: iso(l.started_at)!, runId: l.run_id ? String(l.run_id) : null };
  }
  for (const s of out.values()) s.topErrors = s.topErrors.slice(0, 3);
  return out;
}

/** One agent's executions, newest first, with the workflow run each ran in. */
export async function agentExecutions(agentRef: string, opts: { status?: "completed" | "failed" | "budget" | "errors" | null; limit?: number; offset?: number } = {}, db?: Db): Promise<AgentExecution[]> {
  if (!AGENT_REF.test(agentRef)) return [];
  const d = db ?? (await getDb());
  const limit = Math.min(200, Math.max(1, Math.trunc(opts.limit ?? 50)));
  const offset = Math.max(0, Math.trunc(opts.offset ?? 0));
  const status = opts.status === "errors" ? sql`and e.status <> 'completed'` : opts.status ? sql`and e.status = ${opts.status}` : sql``;
  const rows = rowsOf<Record<string, unknown>>(
    await d.execute(
      sql`select e.*, r.flow_name, r.run_number from seo_agent_executions e left join seo_flow_runs r on r.run_id = e.run_id
        where e.agent_ref = ${agentRef} ${status} order by e.started_at desc limit ${limit} offset ${offset}`,
    ),
  );
  return rows.map((r) => ({
    executionId: String(r.execution_id),
    runId: r.run_id ? String(r.run_id) : null,
    crew: String(r.crew),
    agent: String(r.agent),
    agentRef: String(r.agent_ref),
    promptVersion: String(r.prompt_version ?? ""),
    mode: String(r.mode ?? "crew"),
    status: String(r.status) as AgentExecution["status"],
    errorCode: r.error_code ? String(r.error_code) : null,
    errorMessage: r.error_message ? String(r.error_message) : null,
    attempts: Number(r.attempts ?? 1),
    modelAlias: String(r.model_alias ?? ""),
    models: arr(r.models),
    llmCalls: Number(r.llm_calls ?? 0),
    inputTokens: Number(r.input_tokens ?? 0),
    outputTokens: Number(r.output_tokens ?? 0),
    cacheReadTokens: Number(r.cache_read_tokens ?? 0),
    totalTokens: Number(r.total_tokens ?? 0),
    costUsd: Number(r.cost_usd ?? 0),
    toolCalls: arr(r.tool_calls),
    skills: arr(r.skills),
    traceId: r.trace_id ? String(r.trace_id) : null,
    startedAt: iso(r.started_at)!,
    durationMs: Number(r.duration_ms ?? 0),
    flow: r.flow_name ? String(r.flow_name) : null,
    runNumber: r.run_number == null ? null : Number(r.run_number),
  }));
}

export type SkillUsage = { flow: string | null; agentRef: string; executions: number; failed: number; lastAt: string; versions: string[] };

/**
 * Where a registry skill was really used in the last `days` days: the workflows and agents whose executions had it
 * (seo_agent_executions.skills holds "name@version"). From what ran, so it never drifts from the code.
 */
export async function skillUsage(skill: string, opts: { days?: number; now?: Date } = {}, db?: Db): Promise<SkillUsage[]> {
  if (!SKILL_NAME.test(skill)) return [];
  const d = db ?? (await getDb());
  const days = Math.min(365, Math.max(1, Math.trunc(opts.days ?? 30)));
  const since = sql`${(opts.now ?? new Date()).toISOString()}::timestamptz - make_interval(days => ${days})`;
  const prefix = `${skill}@`;
  const rows = rowsOf<Record<string, unknown>>(
    await d.execute(
      sql`select r.flow_name, e.agent_ref, count(*)::int as n, count(*) filter (where e.status <> 'completed')::int as failed, max(e.started_at) as last_at,
          array(select distinct s from seo_agent_executions x2, unnest(x2.skills) s where x2.agent_ref = e.agent_ref and starts_with(s, ${prefix}) and x2.started_at > ${since} order by s) as versions
        from seo_agent_executions e left join seo_flow_runs r on r.run_id = e.run_id
        where e.started_at > ${since} and exists (select 1 from unnest(e.skills) s where starts_with(s, ${prefix}))
        group by r.flow_name, e.agent_ref order by n desc limit 50`,
    ),
  );
  return rows.map((r) => ({ flow: r.flow_name ? String(r.flow_name) : null, agentRef: String(r.agent_ref), executions: Number(r.n), failed: Number(r.failed), lastAt: iso(r.last_at)!, versions: arr(r.versions).map((v) => v.slice(prefix.length)) }));
}
