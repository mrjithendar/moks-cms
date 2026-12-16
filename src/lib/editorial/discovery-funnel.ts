import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { sourceStates } from "./discovery";
import { ledgerOf, type DiscoveryLedger } from "./discovery-ledger";
import {
  discoveryFunnelSchema,
  groupReasons,
  outcomeCounts,
  reconcile,
  sumFunnels,
  VALID_BUCKETS,
  type DiscoveryFunnel,
  type FunnelTopic,
  type OutcomeBucket,
  type ReasonGroup,
  type ValidationCheck,
} from "./discovery-funnel-policy";

/**
 * Editorial → Discovery (D-304, KAN-12): each topic discovery run's funnel, from the raw candidates to the calendar.
 * The flow's own part (raw → new topics) is on the run's seo_sync_jobs row (detail.funnel, discovery.ts
 * discoveryFinish); what happened to its new topics since is read from seo_topic_candidates (first_run_id = the run),
 * so validation and scheduling numbers are always current. Pure rules: discovery-funnel-policy.ts.
 */

export type FunnelRun = {
  runId: string | null;
  at: string;
  status: string;
  trigger: string;
  error: string | null;
  /** Null for a run from before D-304 (no funnel recorded): only its totals are known. */
  funnel: DiscoveryFunnel | null;
  /** The run's ledger (Phase 04; decisions, accounting and zero-result reasons since KAN-169), or null before. */
  ledger: DiscoveryLedger | null;
  totals: { topics: number | null; created: number | null; updated: number | null };
  sources: Record<string, { status: string; found: number }>;
  /** Where the run's new topics are now. */
  outcomes: Record<OutcomeBucket, number>;
  valid: number;
  /** New topics the run made that are still on record (a deleted topic's row may be gone). */
  tracked: number;
  unaccounted: number;
};

type JobRow = { started_at: string; status: string; trigger: string; error: string | null; correlation_id: string | null; detail: Record<string, unknown> | null };
type TopicRow = {
  id: string;
  first_run_id: string;
  title: string;
  improved_title: string | null;
  status: string;
  validation_status: string;
  validation: { scores?: Record<string, number>; checks?: ValidationCheck[]; by?: string } | null;
  validation_explanation: string | null;
  validation_evidence: { url?: string; title?: string }[] | null;
};

const iso = (v: unknown) => new Date(String(v)).toISOString();

/** A stored funnel, or null when the row has none or it does not parse (an older run). */
export function funnelOf(detail: Record<string, unknown> | null | undefined): DiscoveryFunnel | null {
  const r = discoveryFunnelSchema.safeParse(detail?.funnel);
  return detail?.funnel && r.success ? r.data : null;
}

export function topicOf(r: TopicRow): FunnelTopic {
  return {
    id: r.id,
    title: r.improved_title || r.title,
    status: r.status,
    validationStatus: r.validation_status,
    scores: r.validation?.scores ?? null,
    checks: Array.isArray(r.validation?.checks) ? r.validation!.checks! : [],
    explanation: r.validation_explanation,
    evidence: (Array.isArray(r.validation_evidence) ? r.validation_evidence : []).filter((e): e is { url: string; title?: string } => typeof e?.url === "string"),
  };
}

/** The new topics these runs made (not the ones discovery itself kept as invalid: those are in alreadyCovered). */
export async function runTopics(db: Db, runIds: string[]): Promise<Map<string, FunnelTopic[]>> {
  const out = new Map<string, FunnelTopic[]>();
  if (!runIds.length) return out;
  const rows = rowsOf<TopicRow>(
    await db.execute(sql`
      select id, first_run_id, title, improved_title, status, validation_status, validation, validation_explanation, validation_evidence
      from seo_topic_candidates
      where first_run_id = any(${`{${runIds.map((r) => `"${r.replace(/["\\]/g, "")}"`).join(",")}}`}::text[]) and coalesce(validation ->> 'by', '') <> 'discovery'`),
  );
  for (const r of rows) out.set(r.first_run_id, [...(out.get(r.first_run_id) ?? []), topicOf(r)]);
  return out;
}

export function runOf(j: JobRow, topics: FunnelTopic[]): FunnelRun {
  const d = j.detail ?? {};
  const funnel = funnelOf(d);
  const outcomes = outcomeCounts(topics);
  const sources = Object.fromEntries(
    Object.entries((d.sources as Record<string, { status?: string; found?: number }> | undefined) ?? {}).map(([k, v]) => [k, { status: String(v?.status ?? ""), found: Number(v?.found ?? 0) }]),
  );
  return {
    runId: j.correlation_id,
    at: iso(j.started_at),
    status: j.status,
    trigger: j.trigger,
    error: j.error,
    funnel,
    ledger: ledgerOf(d),
    totals: { topics: typeof d.topics === "number" ? d.topics : null, created: typeof d.created === "number" ? d.created : null, updated: typeof d.updated === "number" ? d.updated : null },
    sources,
    outcomes,
    valid: (Object.entries(outcomes) as [OutcomeBucket, number][]).reduce((n, [k, v]) => n + (VALID_BUCKETS.has(k) ? v : 0), 0),
    tracked: topics.length,
    unaccounted: funnel ? reconcile(funnel).unaccounted : 0,
  };
}

export type DiscoveryDashboard = {
  runs: FunnelRun[];
  /** The period's funnel, summed over the runs that recorded one. */
  total: DiscoveryFunnel;
  /** Runs in the period from before D-304, with no funnel. */
  legacyRuns: number;
  outcomes: Record<OutcomeBucket, number>;
  valid: number;
  reasons: ReasonGroup[];
  /** Valid topics waiting for a calendar slot now, whichever run found them. */
  backlogNow: number;
  sourceStates: Record<string, { lastStatus: string | null; lastFound: number | null; lastAttemptAt: string | null; lastError: string | null }>;
  /** The run picked with ?run=, with its own reasons and discovery's own drops. */
  selected: (FunnelRun & { reasons: ReasonGroup[] }) | null;
  /** True when the period had more runs with a funnel record than are read (the newest 200 are). */
  truncated: boolean;
};

/** Runs with a funnel record read for one period, newest first. */
const MAX_FUNNEL_RUNS = 200;

/**
 * The dashboard: the period's runs (newest first, at most 200), their funnels and where their topics went. The period
 * is `from` to `to` (or the last `days` days, 7 by default); with `runIds` it is exactly those runs, whatever their
 * date (the Discovery page's "Latest 10").
 */
export async function discoveryDashboard(
  opts: { days?: number; from?: Date; to?: Date; runIds?: string[] | null; runId?: string | null; now?: Date } = {},
  db?: Db,
): Promise<DiscoveryDashboard> {
  db ??= await getDb();
  const now = opts.now ?? new Date();
  const since = (opts.from ?? new Date(now.getTime() - (opts.days ?? 7) * 86_400_000)).toISOString();
  // With runIds the runs themselves are the period (their sync records start a moment after the runs do).
  const scope = opts.runIds
    ? sql`and correlation_id = any(${`{${opts.runIds.map((r) => `"${r.replace(/["\\]/g, "")}"`).join(",")}}`}::text[])`
    : opts.to
      ? sql`and started_at >= ${since}::timestamptz and started_at < ${opts.to.toISOString()}::timestamptz`
      : sql`and started_at >= ${since}::timestamptz`;
  const read =
    opts.runIds && !opts.runIds.length
      ? []
      : rowsOf<JobRow>(
          await db.execute(sql`
            select started_at, status, trigger, error, correlation_id, detail from seo_sync_jobs
            where job_type = 'editorial_discovery' ${scope}
            order by started_at desc limit ${MAX_FUNNEL_RUNS + 1}`),
        );
  const truncated = read.length > MAX_FUNNEL_RUNS;
  const jobs = read.slice(0, MAX_FUNNEL_RUNS);
  let selectedJob: JobRow | undefined;
  if (opts.runId) {
    selectedJob = jobs.find((j) => j.correlation_id === opts.runId);
    if (!selectedJob) {
      [selectedJob] = rowsOf<JobRow>(
        await db.execute(sql`select started_at, status, trigger, error, correlation_id, detail from seo_sync_jobs where job_type = 'editorial_discovery' and correlation_id = ${opts.runId} limit 1`),
      );
    }
  }
  const ids = [...new Set([...jobs, ...(selectedJob ? [selectedJob] : [])].map((j) => j.correlation_id).filter((x): x is string => Boolean(x)))];
  const [byRun, states, backlog] = await Promise.all([
    runTopics(db, ids),
    sourceStates(db),
    db.execute(sql`select count(*)::int as n from seo_topic_candidates where status = 'new' and validation_status = 'valid' and calendar_id is null`),
  ]);
  const runs = jobs.map((j) => runOf(j, (j.correlation_id && byRun.get(j.correlation_id)) || []));
  const allTopics = jobs.flatMap((j) => (j.correlation_id && byRun.get(j.correlation_id)) || []);
  const outcomes = outcomeCounts(allTopics);
  const selected = selectedJob ? { ...runOf(selectedJob, (selectedJob.correlation_id && byRun.get(selectedJob.correlation_id)) || []), reasons: groupReasons((selectedJob.correlation_id && byRun.get(selectedJob.correlation_id)) || [], 5) } : null;
  return {
    runs,
    total: sumFunnels(runs.flatMap((r) => (r.funnel ? [r.funnel] : []))),
    legacyRuns: runs.filter((r) => !r.funnel).length,
    outcomes,
    valid: (Object.entries(outcomes) as [OutcomeBucket, number][]).reduce((n, [k, v]) => n + (VALID_BUCKETS.has(k) ? v : 0), 0),
    reasons: groupReasons(allTopics),
    backlogNow: Number(rowsOf<{ n: number }>(backlog)[0]?.n ?? 0),
    sourceStates: Object.fromEntries([...states.values()].map((s) => [s.source, { lastStatus: s.last_status, lastFound: s.last_found, lastAttemptAt: s.last_attempt_at ? iso(s.last_attempt_at) : null, lastError: s.last_error }])),
    selected,
    truncated,
  };
}
