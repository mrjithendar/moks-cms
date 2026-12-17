import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { FAILED_RUN_STATUSES, lineageRunIdsSql, runCostSql } from "./costs";
import { stagesForRuns, type TimelineStage } from "./lineage";
import { EVENT_STAGE, FLOW_STAGE, parseKey, WORKFLOW_STAGE_LABEL, type WorkflowStageId } from "./workspace";

/**
 * KAN-180 / D-392: one Calendar item's execution timeline. Every flow run in the item's lineage (the D-394 lineage:
 * runs linked to the item, its topics, article or drafts, and the runs they started; or, for a topic with no Calendar
 * item yet, the topic's runs and their children), every lifecycle change (seo_lifecycle_events), every pipeline state
 * (seo_calendar_events) and every audited admin action on the item, its topics or its drafts (audit_log), in time order.
 * Each run carries its cost under the D-394 rule (the same figure as the item's "AI cost" section), tokens, the number of
 * booked model calls and kept transcripts, a summary of its inputs and outputs, its error, its trace (correlation) id and
 * links to its logs, its parent run and the checkpoint it resumed from (KAN-177).
 *
 * Read-only, admins only, one paged statement. What is never shown: prompts, model answers, transcripts' text, audit
 * details (an Improve request's instructions are a prompt) and any input or output field whose name says it holds text,
 * a prompt or a secret (summarizeFields).
 */

export const TIMELINE_PAGE_SIZE = 25;
export const TIMELINE_PAGE_MAX = 100;

export type TimelineKind = "run" | "lifecycle" | "event" | "audit";
export type TimelineField = { key: string; value: string };
export type TimelineLink = { label: string; href: string };
export type TimelineCheckpoint = { stage: string; reused: boolean; reason: string | null; fromRun: string | null };

export type TimelineEntry = {
  kind: TimelineKind;
  /** Unique within the timeline: `run:<uuid>`, `lifecycle:<id>`, `event:<id>`, `audit:<uuid>`. */
  id: string;
  at: string;
  finishedAt: string | null;
  durationMs: number | null;
  /** The workflow stage it belongs to, when known (runs by flow, pipeline states by state). */
  stage: WorkflowStageId | null;
  stageLabel: string | null;
  /** The flow name, `Draft: researching → drafting`, the pipeline state, or the audited action. */
  title: string;
  /** A run's status; the new state of a lifecycle change or pipeline state; an audit's severity. */
  outcome: string;
  failed: boolean;
  actor: string | null;
  /** Runs only: the run's cost under D-394 (recorded incl. earlier attempts, or the ledger, whichever is larger). */
  costUsd: number | null;
  tokens: number | null;
  /** Booked model calls (seo_llm_usage) and kept transcripts (seo_flow_run_calls, pruned by retention). */
  calls: number | null;
  transcripts: number | null;
  attempt: number | null;
  maxAttempts: number | null;
  step: string | null;
  inputs: TimelineField[];
  outputs: TimelineField[];
  checkpoint: TimelineCheckpoint | null;
  error: string | null;
  /** The run's correlation id (the trace id its logs and model calls carry). */
  traceId: string | null;
  runId: string | null;
  parentRunId: string | null;
  note: string | null;
  links: TimelineLink[];
  /**
   * KAN-205 (D-410): a run's stage records (stage, attempt, models, prompt and configuration digests, tokens, cost and
   * its source, trace). Null for other kinds and when stage details are off or not available; [] when none was recorded.
   */
  stages: TimelineStage[] | null;
};

export type { TimelineStage };

export type TimelinePage = {
  entries: TimelineEntry[];
  /** Entries in the whole timeline (every page). */
  total: number;
  page: number;
  pages: number;
  pageSize: number;
  /** Over the whole timeline, not only this page. */
  runs: number;
  failedRuns: number;
  costUsd: number;
  /** KAN-205: stage records were read for this page's runs (off by switch, or the table is not there: false). */
  stageDetails: boolean;
};

export type TimelineIds = { calendarId: string | null; topicId: string | null };

// --- Field summaries (pure) -----------------------------------------------------------------------------------------

/** A key whose value may be a prompt, generated text or a secret: never shown, only counted. */
const HIDDEN = /prompt|instruction|system|message|secret|token|password|passphrase|credential|api_?key|access_?key|private|cookie|auth|session|signature|body|content|html|markdown|mdx|text|response|answer|comment|note|transcript|excerpt|snippet|query|email|ip$/i;
const MAX_FIELDS = 8;
const MAX_VALUE = 80;

/** One value as a short label: scalars as they are (strings cut at 80 characters), lists and objects by their size. */
function shortValue(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (typeof v === "number") return Number.isFinite(v) ? String(Math.round(v * 1e6) / 1e6) : null;
  if (typeof v === "string") {
    // A URL with a query string may be signed: show its address without the query.
    const s = /^https?:\/\//i.test(v) ? v.replace(/[?#].*$/, "") : v;
    const one = s.replace(/\s+/g, " ").trim();
    return one.length > MAX_VALUE ? `${one.slice(0, MAX_VALUE - 1)}…` : one;
  }
  if (Array.isArray(v)) return `${v.length} item${v.length === 1 ? "" : "s"}`;
  if (typeof v === "object") {
    const n = Object.keys(v as object).length;
    return `${n} field${n === 1 ? "" : "s"}`;
  }
  return null;
}

/**
 * A run's inputs or outputs (or a lifecycle change's detail) as at most eight short `key: value` pairs, in key order.
 * Keys that may hold prompts, generated text, notes or secrets are left out and counted in a last `hidden` pair, so a
 * reader knows something was there. Deterministic and pure.
 */
export function summarizeFields(obj: unknown, skip: readonly string[] = []): TimelineField[] {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return [];
  const out: TimelineField[] = [];
  let hidden = 0;
  for (const key of Object.keys(obj as Record<string, unknown>).sort()) {
    if (skip.includes(key)) continue;
    const raw = (obj as Record<string, unknown>)[key];
    if (raw === null || raw === undefined || raw === "") continue;
    if (HIDDEN.test(key)) {
      hidden++;
      continue;
    }
    const value = shortValue(raw);
    if (value !== null) out.push({ key, value });
  }
  const shown = out.slice(0, MAX_FIELDS);
  const more = out.length - shown.length;
  if (more > 0) shown.push({ key: "more", value: `${more} more field${more === 1 ? "" : "s"}` });
  if (hidden > 0) shown.push({ key: "hidden", value: `${hidden} field${hidden === 1 ? "" : "s"} with text or prompts not shown` });
  return shown;
}

/** The KAN-177 checkpoint a resumed run reported in its outputs ({stage, reused, reason} or {stage, reused, from_run}). */
export function checkpointOf(outputs: unknown): TimelineCheckpoint | null {
  const c = outputs && typeof outputs === "object" ? (outputs as Record<string, unknown>).checkpoint : null;
  if (!c || typeof c !== "object" || Array.isArray(c)) return null;
  const r = c as Record<string, unknown>;
  if (typeof r.stage !== "string") return null;
  const fromRun = typeof r.from_run === "string" && UUID.test(r.from_run) ? r.from_run : null;
  return { stage: r.stage, reused: r.reused === true, reason: typeof r.reason === "string" ? r.reason.slice(0, 60) : null, fromRun };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FAILED = new Set<string>([...FAILED_RUN_STATUSES, "timed_out"]);
const FAILED_STATE = /(^|_)failed$|^rejected$|^invalid$/;
const usd = (v: unknown) => Math.round(Number(v ?? 0) * 1e6) / 1e6;
const iso = (v: unknown) => (v ? new Date(String(v)).toISOString() : null);
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const json = (v: unknown): unknown => (typeof v === "string" ? safeParse(v) : v);
function safeParse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}
const FIELD_NAME: Record<string, string> = { topic: "Topic", validation: "Validation", draft: "Draft", asset: "Images", publication: "Publication" };
const ERROR_MAX = 500;

/** A flow run's error as stored, cut to 500 characters, with anything after `prompt:` or `system:` dropped. */
export function shortError(e: unknown): string | null {
  if (e === null || e === undefined || e === "") return null;
  const s = String(e).replace(/\b(prompt|system)\s*[:=][\s\S]*$/i, "$1: [not shown]");
  return s.length > ERROR_MAX ? `${s.slice(0, ERROR_MAX - 1)}…` : s;
}

function toEntry(r: Record<string, unknown>): TimelineEntry {
  const kind = String(r.kind) as TimelineKind;
  const at = iso(r.at)!;
  const finishedAt = iso(r.finished_at);
  const status = String(r.status ?? "");
  const base = {
    kind,
    at,
    finishedAt,
    durationMs: finishedAt ? Math.max(0, new Date(finishedAt).getTime() - new Date(at).getTime()) : null,
    actor: (r.actor as string | null) ?? null,
    costUsd: null,
    tokens: null,
    calls: null,
    transcripts: null,
    attempt: null,
    maxAttempts: null,
    step: null,
    inputs: [] as TimelineField[],
    outputs: [] as TimelineField[],
    checkpoint: null,
    error: null,
    traceId: null,
    runId: null,
    parentRunId: null,
    note: null,
    links: [] as TimelineLink[],
    stages: null,
  };
  if (kind === "run") {
    const runId = String(r.id);
    const flow = String(r.title);
    const stage = FLOW_STAGE[flow] ?? null;
    const outputs = json(r.b);
    const checkpoint = checkpointOf(outputs);
    const parent = r.parent ? String(r.parent) : null;
    const draftId = r.draft_id ? String(r.draft_id) : null;
    const links: TimelineLink[] = [{ label: "Logs, steps and model calls", href: `/admin/crewai/runs/${runId}` }];
    if (parent) links.push({ label: "Started by run", href: `/admin/crewai/runs/${parent}` });
    if (checkpoint?.fromRun) links.push({ label: "Research reused from run", href: `/admin/crewai/runs/${checkpoint.fromRun}` });
    if (draftId) links.push({ label: "Draft review", href: `/admin/review/${draftId}` });
    return {
      ...base,
      id: `run:${runId}`,
      stage,
      stageLabel: stage ? WORKFLOW_STAGE_LABEL[stage] : null,
      title: flow,
      outcome: status,
      failed: FAILED.has(status),
      costUsd: usd(r.cost),
      tokens: num(r.tokens),
      calls: num(r.calls),
      transcripts: num(r.transcripts),
      attempt: num(r.attempt),
      maxAttempts: num(r.max_attempts),
      step: (r.step as string | null) ?? null,
      inputs: summarizeFields(json(r.a)),
      outputs: summarizeFields(outputs, ["checkpoint"]),
      checkpoint,
      error: shortError(r.error),
      traceId: (r.trace as string | null) ?? null,
      runId,
      parentRunId: parent,
      links,
    };
  }
  if (kind === "lifecycle") {
    const field = String(r.title);
    const from = (r.from_state as string | null) ?? null;
    return {
      ...base,
      id: `lifecycle:${String(r.id)}`,
      stage: null,
      stageLabel: null,
      title: `${FIELD_NAME[field] ?? field}: ${from && from !== status ? `${from} → ${status}` : status}`,
      outcome: status,
      failed: FAILED_STATE.test(status),
      inputs: summarizeFields(json(r.b)),
      note: r.note ? String(r.note).slice(0, ERROR_MAX) : null,
    };
  }
  if (kind === "event") {
    const stage = EVENT_STAGE[status] ?? null;
    return {
      ...base,
      id: `event:${String(r.id)}`,
      stage,
      stageLabel: stage ? WORKFLOW_STAGE_LABEL[stage] : null,
      title: status,
      outcome: status,
      failed: FAILED_STATE.test(status),
      note: r.note ? String(r.note).slice(0, ERROR_MAX) : null,
    };
  }
  // audit: the action, who and when; the detail is never read (it can hold an Improve request's instructions).
  return { ...base, id: `audit:${String(r.id)}`, stage: null, stageLabel: null, title: String(r.title), outcome: status || "info", failed: false };
}

/**
 * One page of an item's timeline, oldest first within the page. `page` null opens the last page (the newest entries),
 * so a recent failure is on screen; a page past the end shows the last page. One statement: the lineage, the four
 * sources, the totals and the page.
 */
export async function timelineOf(
  ids: TimelineIds,
  opts: { page?: number | null; pageSize?: number; traceLinks?: boolean; env?: Record<string, string | undefined> } = {},
  db?: Db,
): Promise<TimelinePage> {
  db ??= await getDb();
  const size = Math.min(TIMELINE_PAGE_MAX, Math.max(1, Math.trunc(opts.pageSize ?? TIMELINE_PAGE_SIZE)));
  const page = opts.page === null || opts.page === undefined ? null : Math.max(1, Math.trunc(opts.page));
  const cal = ids.calendarId;
  const topic = ids.topicId;
  if (!cal && !topic) return { entries: [], total: 0, page: 1, pages: 1, pageSize: size, runs: 0, failedRuns: 0, costUsd: 0, stageDetails: false };
  const post = sql`(select c.post_id::text from seo_editorial_calendar c where c.id = ${cal}::uuid)`;
  const runIds = lineageRunIdsSql(sql`${cal}::text`, post, sql`${topic}::text`);
  const failed = sql.raw([...FAILED].map((s) => `'${s}'`).join(", "));
  const rows = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      with targets as (
        select array_remove(array[${cal}::text, ${topic}::text], null)
          || coalesce((select array_agg(d.id::text) from seo_drafts d where d.calendar_id = ${cal}::uuid), '{}'::text[])
          || coalesce((select array_agg(t.id::text) from seo_topic_candidates t where t.calendar_id = ${cal}::uuid), '{}'::text[]) as ids
      ),
      e as (
        select 'run'::text as kind, 0 as ord, r.run_id::text as id, r.started_at as at, r.finished_at, r.flow_name as title, r.status, r.actor,
          ${runCostSql("r")} as cost, r.tokens, r.attempt, r.max_attempts, r.current_step as step, r.error, r.correlation_id as trace,
          r.parent_run_id::text as parent, r.draft_id::text as draft_id, r.inputs as a, r.outputs as b, null::text as from_state, null::text as note
        from seo_flow_runs r where r.run_id in ${runIds}
        union all
        select 'lifecycle', 1, l.id::text, l.at, null, l.field, l.to_state, l.actor, null, null, null, null, null, null, null, null, null, null, l.detail, l.from_state, l.reason
        from seo_lifecycle_events l where ${cal}::uuid is not null and l.calendar_id = ${cal}::uuid
        union all
        select 'event', 2, ev.id::text, ev.at, null, ev.state, ev.state, ev.actor, null, null, null, null, null, null, null, null, null, null, null, ev.from_state, ev.note
        from seo_calendar_events ev where ${cal}::uuid is not null and ev.calendar_id = ${cal}::uuid
        union all
        select 'audit', 3, au.id::text, au.created_at, null, au.action, au.severity, au.actor, null, null, null, null, null, null, null, null, null, null, null, null, null
        from audit_log au cross join targets tg where au.target = any(tg.ids)
      ),
      n as (
        select count(*)::int as total,
          count(*) filter (where kind = 'run')::int as runs,
          count(*) filter (where kind = 'run' and status in (${failed}))::int as failed_runs,
          coalesce(sum(cost) filter (where kind = 'run'), 0)::float8 as cost_usd,
          greatest(1, ceil(count(*)::numeric / ${size}))::int as pages
        from e
      ),
      p as (select n.*, least(coalesce(${page}::int, n.pages), n.pages) as page from n)
      select p.total, p.runs, p.failed_runs, p.cost_usd, p.pages, p.page, x.*
      from p left join lateral (
        select e.*,
          case when e.kind = 'run' then (select count(*) from seo_llm_usage u where u.run_id = e.id)::int end as calls,
          case when e.kind = 'run' then (select count(*) from seo_flow_run_calls c where c.run_id = e.id::uuid)::int end as transcripts
        from e order by e.at, e.ord, e.id
        offset (p.page - 1) * ${size} limit ${size}
      ) x on true
      order by x.at, x.ord, x.id`),
  );
  const head = rows[0];
  const entries = rows.filter((r) => r.kind !== null && r.kind !== undefined).map(toEntry);
  // KAN-205 (D-410): this page's runs' stage records; trace ids and links only for a real admin (opts.traceLinks).
  const pageRuns = entries.flatMap((e) => (e.kind === "run" && e.runId ? [e.runId] : []));
  const stages = await stagesForRuns(pageRuns, { traceLinks: opts.traceLinks === true, env: opts.env }, db);
  if (stages) for (const e of entries) if (e.kind === "run" && e.runId) e.stages = stages.get(e.runId) ?? [];
  return {
    entries,
    total: Number(head?.total ?? 0),
    page: Number(head?.page ?? 1),
    pages: Number(head?.pages ?? 1),
    pageSize: size,
    runs: Number(head?.runs ?? 0),
    failedRuns: Number(head?.failed_runs ?? 0),
    costUsd: usd(head?.cost_usd),
    stageDetails: stages !== null,
  };
}

/**
 * The ids a Calendar row's key (`c:<uuid>` or `t:<uuid>`) stands for: a topic's own Calendar item when it has one.
 * Null when the key is malformed or names nothing.
 */
export async function timelineIdsForKey(key: string, db?: Db): Promise<TimelineIds | null> {
  const k = parseKey(key);
  if (!k) return null;
  db ??= await getDb();
  if (k.kind === "c") {
    const [c] = rowsOf<{ id: string }>(await db.execute(sql`select id::text as id from seo_editorial_calendar where id = ${k.id}::uuid`));
    return c ? { calendarId: c.id, topicId: null } : null;
  }
  const [t] = rowsOf<{ id: string; calendar_id: string | null }>(await db.execute(sql`select id::text as id, calendar_id::text as calendar_id from seo_topic_candidates where id = ${k.id}::uuid`));
  return t ? { calendarId: t.calendar_id, topicId: t.id } : null;
}
