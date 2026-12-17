import { runtimeEnv } from "@/lib/runtime-env";
import { sql } from "drizzle-orm";
import type { Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { timelineStageDetailsEnabled } from "@/lib/lineage";
import type { SessionUser } from "@/lib/session";

/**
 * KAN-205 / D-410: the stage records of a Calendar item's runs (seo_stage_executions, migration 0121), for the
 * timeline's expandable stage details. Read-only. What a record holds: the stage and its attempt, the outcome, the
 * models, the prompt version and the first characters of its sha256, the configuration digest, the skill references,
 * tokens, cost with its source, the time taken and the trace id. Never prompt or answer text.
 *
 * Missing telemetry is shown as missing, never invented: a run with no records has an empty list ("no stage details
 * recorded"), a record with no trace id says "no trace recorded", a cost LiteLLM did not report says its source is
 * unknown. Trace ids and trace links are for real admins only (`traceLinks`; a demo account reads as an admin but is
 * not one), and a link is built only from TRACE_UI_URL (an https address with no credentials, query or fragment).
 */

export type CostSource = "litellm_header" | "estimated" | "unknown";

export type TimelineStage = {
  stage: string;
  attempt: number;
  status: string;
  errorType: string | null;
  models: string[];
  promptVersion: string | null;
  /** The first 12 characters of the system prompt's sha256: enough to tell versions apart, not the text. */
  promptDigest: string | null;
  configDigest: string;
  skills: string[];
  tokens: number;
  llmCalls: number;
  costUsd: number;
  costSource: CostSource;
  durationMs: number;
  startedAt: string;
  /** Admins only (null otherwise, and when none was recorded). */
  traceId: string | null;
  traceUrl: string | null;
  /** A trace was recorded for the stage (true even when its id is hidden from this viewer). */
  traced: boolean;
};

/** May this viewer see trace ids and links? Admins only; a demo account (read-only "admin") may not. */
export const canSeeTraces = (user: Pick<SessionUser, "role" | "demo"> | null | undefined) => Boolean(user && user.role === "admin" && !user.demo);

/** The trace's page in the trace UI (TRACE_UI_URL, e.g. Jaeger behind the admin access gateway), or null. */
export function traceHref(traceId: string | null, env: Record<string, string | undefined> = process.env): string | null {
  if (!traceId || !/^[0-9a-f]{32}$/.test(traceId)) return null;
  const raw = (env.TRACE_UI_URL ?? "").trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash) return null;
    return `${u.toString().replace(/\/+$/, "")}/trace/${traceId}`;
  } catch {
    return null;
  }
}

const SOURCES = new Set<CostSource>(["litellm_header", "estimated", "unknown"]);
const usd = (v: unknown) => Math.round(Number(v ?? 0) * 1e6) / 1e6;
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const json = (v: unknown): unknown => {
  if (typeof v !== "string") return v;
  try {
    return JSON.parse(v);
  } catch {
    return null;
  }
};

function skillLabels(v: unknown): string[] {
  const arr = json(v);
  if (!Array.isArray(arr)) return [];
  return arr.flatMap((s) => (s && typeof s === "object" && typeof (s as Record<string, unknown>).name === "string" ? [`${(s as Record<string, string>).name}@${(s as Record<string, string>).version ?? "?"}`] : []));
}

/** Postgres "undefined table": the migration was rolled back (or not applied yet). */
const missingTable = (e: unknown) => {
  const err = e as { code?: string; cause?: { code?: string }; message?: string } | null;
  return err?.code === "42P01" || err?.cause?.code === "42P01" || /seo_stage_executions.*does not exist|relation .* does not exist/i.test(String(err?.message ?? ""));
};

/**
 * The stage records of `runIds`, by run, oldest first (attempt order within a stage). Null when stage details are
 * switched off (EDITORIAL_TIMELINE_STAGE_DETAILS=false) or the table is not there.
 */
export async function stagesForRuns(runIds: string[], opts: { traceLinks: boolean; env?: Record<string, string | undefined> }, db: Db): Promise<Map<string, TimelineStage[]> | null> {
  const env = await runtimeEnv(opts.env);
  if (!timelineStageDetailsEnabled(env)) return null;
  const ids = runIds.filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  const out = new Map<string, TimelineStage[]>(ids.map((id) => [id, []]));
  if (!ids.length) return out;
  let rows: Record<string, unknown>[];
  try {
    rows = rowsOf<Record<string, unknown>>(
      await db.execute(sql`
        select s.run_id::text as run_id, s.stage, s.attempt, s.status, s.error_type, s.models, s.prompt_version, s.prompt_sha256,
          s.config_sha256, s.skill_refs, s.total_tokens, s.llm_calls, s.cost_usd, s.cost_source, s.duration_ms, s.started_at, s.trace_id
        from seo_stage_executions s
        where s.run_id::text in (${sql.join(
          ids.map((id) => sql`${id}`),
          sql`, `,
        )})
        order by s.started_at, s.stage, s.attempt`),
    );
  } catch (e) {
    if (missingTable(e)) return null;
    throw e;
  }
  for (const r of rows) {
    const traceId = typeof r.trace_id === "string" && /^[0-9a-f]{32}$/.test(r.trace_id) ? r.trace_id : null;
    const source = String(r.cost_source ?? "unknown") as CostSource;
    const stage: TimelineStage = {
      stage: String(r.stage),
      attempt: Number(r.attempt ?? 1),
      status: String(r.status),
      errorType: (r.error_type as string | null) ?? null,
      models: strings(r.models).slice(0, 5),
      promptVersion: (r.prompt_version as string | null) || null,
      promptDigest: typeof r.prompt_sha256 === "string" ? r.prompt_sha256.slice(0, 12) : null,
      configDigest: String(r.config_sha256 ?? "").slice(0, 12),
      skills: skillLabels(r.skill_refs).slice(0, 10),
      tokens: Number(r.total_tokens ?? 0),
      llmCalls: Number(r.llm_calls ?? 0),
      costUsd: usd(r.cost_usd),
      costSource: SOURCES.has(source) ? source : "unknown",
      durationMs: Number(r.duration_ms ?? 0),
      startedAt: new Date(String(r.started_at)).toISOString(),
      traceId: opts.traceLinks ? traceId : null,
      traceUrl: opts.traceLinks ? traceHref(traceId, env) : null,
      traced: traceId !== null,
    };
    out.get(String(r.run_id))?.push(stage);
  }
  return out;
}

/**
 * What a set of runs' stages really spent: each (run, stage, attempt) once. The table's unique index already refuses
 * a second row for one attempt; this is the same rule for rows read from anywhere else (a replayed callback, a merge).
 */
export function stageSpend(rows: { runId: string; stage: string; attempt: number; costUsd: number }[]): number {
  const seen = new Map<string, number>();
  for (const r of rows) {
    const k = `${r.runId}\u0000${r.stage}\u0000${r.attempt}`;
    if (!seen.has(k)) seen.set(k, r.costUsd);
  }
  return usd([...seen.values()].reduce((a, b) => a + b, 0));
}
