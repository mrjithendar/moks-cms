import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { DISCOVERY_SOURCES } from "./discovery-policy";
import { getDiscoveryConfig, sourceDue, sourceStates } from "./discovery";
import { funnelOf, runTopics } from "./discovery-funnel";
import { outcomeCounts } from "./discovery-funnel-policy";
import { ledgerOf } from "./discovery-ledger";
import { explainRun, kindOf, nextEligible, runCounts, summarize, type DiscoveryPeriodChoice, type Execution, type ExecutionKind, type SourceOutcome } from "./discovery-activity-policy";

/**
 * Discovery Activity (Phase 5, D-309): every find_content_topics_flow run in a period, from seo_flow_runs (so a run
 * with nothing due, which leaves no sync record, is still listed with its reason), joined to its seo_sync_jobs row
 * (correlation_id = run id: the sources it asked and its funnel) and to the topics it created (first_run_id), whose
 * validation and scheduling are read as they are now. A sync record with no flow row (a run from before the workflow
 * engine) is listed from the record alone. Rules: discovery-activity-policy.ts.
 */

const MAX_RUNS = 1000;

type FlowRow = { run_id: string; status: string; outcome: string | null; result: Record<string, unknown> | null; error: string | null; triggered_by: string; actor: string | null; started_at: string; finished_at: string | null };
/** The topic names a run handed on (D-322), as discovery.ts records them; at most 20 short strings. */
const handedOnOf = (detail: Record<string, unknown> | null | undefined): string[] => {
  const v = detail?.handedOn;
  return Array.isArray(v) ? v.filter((t): t is string => typeof t === "string" && t.length > 0).slice(0, 20).map((t) => t.slice(0, 300)) : [];
};

type JobRow = { started_at: string; status: string; trigger: string; error: string | null; correlation_id: string | null; actor: string | null; detail: Record<string, unknown> | null };

const iso = (v: unknown) => new Date(String(v)).toISOString();
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function sourcesOf(job: JobRow | undefined, result: Record<string, unknown> | null): Record<string, SourceOutcome> {
  const jobSources = job?.detail?.sources;
  const fromJob = isObj(jobSources) ? jobSources : null;
  if (fromJob) {
    return Object.fromEntries(
      Object.entries(fromJob).map(([k, v]) => {
        const s = isObj(v) ? v : {};
        return [k, { status: String(s.status ?? ""), found: Number(s.found ?? 0), error: typeof s.error === "string" ? s.error : null, note: typeof s.note === "string" ? s.note : null }];
      }),
    );
  }
  // A run with no sync record (nothing asked) keeps only each source's status in its result.
  const runSources = result?.sources;
  const fromRun = isObj(runSources) ? runSources : {};
  return Object.fromEntries(Object.entries(fromRun).map(([k, v]) => [k, { status: String(v ?? ""), found: 0 }]));
}

function notesOf(job: JobRow | undefined, result: Record<string, unknown> | null): Record<string, string> {
  const runNotes = result?.notes;
  const jobNotes = job?.detail?.notes;
  const n = isObj(runNotes) ? runNotes : isObj(jobNotes) ? jobNotes : {};
  return Object.fromEntries(Object.entries(n).filter(([, v]) => typeof v === "string" && v).map(([k, v]) => [k, String(v).slice(0, 600)]));
}

export type ActivityExecution = Execution & {
  kind: ExecutionKind;
  explanation: string;
  counts: ReturnType<typeof runCounts>;
  /** When the next run of this flow started (the history is newest first), null for the newest. */
  nextRunAt: string | null;
};

export type DiscoveryActivity = {
  from: string;
  to: string;
  executions: ActivityExecution[];
  /** True when the period had more runs than are listed (the newest 1,000 are). */
  truncated: boolean;
  totals: ReturnType<typeof summarize>;
  next: ReturnType<typeof nextEligible> & { enabled: boolean; reasons: Record<string, string | null> };
};

/**
 * What the Discovery page's period covers in records: a window, and for "Latest 10" the newest runs themselves (their
 * ids, so the funnel reads exactly those runs). Discovery activity, the funnel and its Runs table all use one scope.
 */
export type DiscoveryScope = {
  from: Date;
  to: Date;
  /** "Latest 10": list at most this many runs, newest first; null for a date period. */
  latest: number | null;
  /** "Latest 10": the ids of those runs (flow runs and older sync records); null for a date period. */
  runIds: string[] | null;
};

/**
 * The newest `n` discovery runs, whatever their date: find_content_topics_flow runs, and sync records with no flow run
 * (runs from before the workflow engine). Newest first.
 */
export async function latestDiscoveryRuns(n: number, db?: Db): Promise<{ id: string | null; at: string }[]> {
  db ??= await getDb();
  const rows = rowsOf<{ id: string | null; started_at: string }>(
    await db.execute(sql`
      select id, started_at from (
        select run_id::text as id, started_at from seo_flow_runs where flow_name = 'find_content_topics_flow'
        union all
        select j.correlation_id as id, j.started_at from seo_sync_jobs j
        where j.job_type = 'editorial_discovery' and not exists (select 1 from seo_flow_runs r where r.flow_name = 'find_content_topics_flow' and r.run_id::text = j.correlation_id)
      ) t order by started_at desc limit ${n}`),
  );
  return rows.map((r) => ({ id: r.id, at: iso(r.started_at) }));
}

/** The page's period as records: a date period as it is; "Latest 10" as the window from the oldest of those runs to now. */
export async function resolveDiscoveryScope(period: DiscoveryPeriodChoice, now: Date, db?: Db): Promise<DiscoveryScope> {
  if (period.latest === null && period.from && period.to) return { from: period.from, to: period.to, latest: null, runIds: null };
  const n = period.latest ?? 10;
  const runs = await latestDiscoveryRuns(n, db);
  const oldest = runs.at(-1);
  // To just after the newest run, or now: whichever is later (a clock a little behind the database's still lists it).
  const to = runs[0] ? new Date(Math.max(now.getTime(), Date.parse(runs[0].at) + 1)) : now;
  return { from: oldest ? new Date(oldest.at) : now, to, latest: n, runIds: runs.flatMap((r) => (r.id ? [r.id] : [])) };
}

/**
 * The period's discovery executions, newest first, with their totals and when a source is next due. With `limit`,
 * only the newest that many are listed and counted ("Latest 10").
 */
export async function discoveryActivity(opts: { from: Date; to: Date; now?: Date; limit?: number | null }, db?: Db): Promise<DiscoveryActivity> {
  db ??= await getDb();
  const now = opts.now ?? new Date();
  const from = opts.from.toISOString();
  const to = opts.to.toISOString();
  const [flows, jobs] = await Promise.all([
    db.execute(sql`
      select run_id::text as run_id, status, outputs ->> 'outcome' as outcome, outputs -> 'result' as result, error, triggered_by, actor, started_at, finished_at
      from seo_flow_runs where flow_name = 'find_content_topics_flow' and started_at >= ${from}::timestamptz and started_at < ${to}::timestamptz
      order by started_at desc limit ${MAX_RUNS + 1}`),
    db.execute(sql`
      select started_at, status, trigger, error, correlation_id, actor, detail from seo_sync_jobs
      where job_type = 'editorial_discovery' and started_at >= ${new Date(opts.from.getTime() - 3_600_000).toISOString()}::timestamptz and started_at < ${new Date(opts.to.getTime() + 3_600_000).toISOString()}::timestamptz
      order by started_at desc limit ${MAX_RUNS + 1}`),
  ]);
  const flowRows = rowsOf<FlowRow>(flows);
  const truncated = flowRows.length > MAX_RUNS;
  const runs = flowRows.slice(0, MAX_RUNS);
  const jobRows = rowsOf<JobRow>(jobs);
  const jobByRun = new Map(jobRows.filter((j) => j.correlation_id).map((j) => [j.correlation_id!, j]));
  const runIds = new Set(runs.map((r) => r.run_id));
  // Sync records whose run is not in seo_flow_runs (older runs), inside the period itself.
  const orphans = jobRows.filter((j) => !(j.correlation_id && runIds.has(j.correlation_id)) && iso(j.started_at) >= from && iso(j.started_at) < to);

  const ids = [...runIds, ...orphans.map((j) => j.correlation_id).filter((x): x is string => Boolean(x))];
  const [byRun, states, config, scheduled, backlog] = await Promise.all([
    runTopics(db, ids),
    sourceStates(db),
    getDiscoveryConfig(db),
    db.execute(sql`
      select coalesce(sum(case when jsonb_typeof(outputs -> 'result' -> 'scheduled') = 'number' then (outputs -> 'result' ->> 'scheduled')::int else 0 end), 0)::int as n
      from seo_flow_runs where flow_name = 'schedule_topic_flow' and started_at >= ${from}::timestamptz and started_at < ${to}::timestamptz`),
    db.execute(sql`select count(*)::int as n from seo_topic_candidates where status = 'new' and validation_status = 'valid' and calendar_id is null`),
  ]);

  const base: Execution[] = [
    ...runs.map((r): Execution => {
      const job = jobByRun.get(r.run_id);
      const result = isObj(r.result) ? r.result : null;
      return {
        runId: r.run_id,
        at: iso(r.started_at),
        finishedAt: r.finished_at ? iso(r.finished_at) : null,
        runStatus: r.status,
        outcome: r.outcome,
        syncStatus: job?.status ?? null,
        trigger: r.triggered_by,
        actor: r.actor,
        error: r.error ?? job?.error ?? null,
        sources: sourcesOf(job, result),
        notes: notesOf(job, result),
        funnel: funnelOf(job?.detail),
        outcomes: outcomeCounts(byRun.get(r.run_id) ?? []),
        pendingValidation: Number(result?.pending_validation ?? 0) || 0,
        validWaiting: Number(result?.valid_waiting ?? 0) || 0,
        handedOn: handedOnOf(job?.detail),
        ledger: ledgerOf(job?.detail, result),
      };
    }),
    ...orphans.map(
      (j): Execution => ({
        runId: j.correlation_id,
        at: iso(j.started_at),
        finishedAt: null,
        runStatus: j.status === "failed" ? "failed" : "succeeded",
        outcome: null,
        syncStatus: j.status,
        trigger: j.trigger,
        actor: j.actor,
        error: j.error,
        sources: sourcesOf(j, null),
        notes: notesOf(j, null),
        funnel: funnelOf(j.detail),
        outcomes: outcomeCounts((j.correlation_id && byRun.get(j.correlation_id)) || []),
        pendingValidation: 0,
        validWaiting: 0,
        ledger: ledgerOf(j.detail),
      }),
    ),
  ]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, opts.limit ?? undefined);

  const executions = base.map((e, i): ActivityExecution => ({ ...e, kind: kindOf(e), explanation: explainRun(e), counts: runCounts(e), nextRunAt: i > 0 ? base[i - 1]!.at : null }));
  const due = DISCOVERY_SOURCES.map((k) => {
    const d = sourceDue(states.get(k), now, config.settings.intervals[k]);
    return { source: k, due: d.due, nextDueAt: d.nextDueAt, reason: d.reason };
  });
  return {
    from,
    to,
    executions,
    truncated,
    totals: summarize(base, Number(rowsOf<{ n: number }>(scheduled)[0]?.n ?? 0), Number(rowsOf<{ n: number }>(backlog)[0]?.n ?? 0)),
    next: { ...nextEligible(config.settings.enabled, due), enabled: config.settings.enabled, reasons: Object.fromEntries(due.map((d) => [d.source, d.reason])) },
  };
}
