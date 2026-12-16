import { sql, type SQL } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";

/**
 * KAN-159 / D-394: one read-only place that says what the AI work cost, per article (its whole lineage of flow runs,
 * failed ones included), per topic, flow, model and crew agent, and how much went on failed work. Nothing here writes,
 * and nothing changes a LiteLLM budget: LiteLLM stays the only place budgets are set (D-345 only reads them).
 *
 * Where a run's cost comes from. Two records exist and neither is complete on its own:
 * - seo_flow_runs.cost_usd is the latest attempt's cost as the agent added it up (model calls plus Lab research, which
 *   reports its own cost), and `attempts[].cost_usd` keeps the earlier attempts' costs when a run was retried. The
 *   agent's own total is cost_usd + the attempts' (seo-agent/app/runs.py).
 * - seo_llm_usage holds one row per model call LiteLLM priced (book_call), with the run, model and agent, and since
 *   KAN-159 one row per Lab research run too. Transcripts (seo_flow_run_calls) are pruned and are not used for cost.
 * A run's cost is the larger of the two, so a call that was never booked, a lost attempt or Lab research from before
 * it was booked never makes a run look cheaper than it was. `unledgeredUsd` says how much was only in the run record.
 */

/** Statuses whose whole cost went on work that produced nothing (the run ended without its result). */
export const FAILED_RUN_STATUSES = ["failed", "timed_out", "cancelled"] as const;
const FAILED = sql.raw(FAILED_RUN_STATUSES.map((s) => `'${s}'`).join(", "));

/** The earlier attempts' cost of the run aliased `r` (0 when none were kept, or a value is not a number). */
const attemptsUsd = (r: string) =>
  sql.raw(`coalesce((select sum(case when jsonb_typeof(a -> 'cost_usd') = 'number' then (a ->> 'cost_usd')::float8 else 0 end)
    from jsonb_array_elements(case when jsonb_typeof(${r}.attempts) = 'array' then ${r}.attempts else '[]'::jsonb end) a), 0)::float8`);
/** What the model-call ledger booked to the run aliased `r` (uses seo_llm_usage_run_idx). */
const ledgerUsd = (r: string) => sql.raw(`coalesce((select sum(u.cost_usd) from seo_llm_usage u where u.run_id = ${r}.run_id::text), 0)::float8`);

/** The run aliased `r`'s cost under the D-394 rule: max(recorded incl. earlier attempts, ledger). */
export function runCostSql(r = "r"): SQL {
  return sql`greatest(coalesce(${sql.raw(r)}.cost_usd, 0)::float8 + ${attemptsUsd(r)}, ${ledgerUsd(r)})`;
}

/**
 * The run ids in a Calendar item's lineage: runs linked to the item, to any of its topic candidates, to its article,
 * or to one of its drafts, and every run started from one of those (parent_run_id, any depth). A run with several
 * items counts fully in each, so per-article figures may add up to more than the period's total.
 * `cal` and `post` are SQL expressions (a bound value or an outer column). `topic` (KAN-180) adds the runs of one more
 * topic candidate: a topic not (yet) linked to the item, or a topic with no Calendar item (pass a null `cal`).
 */
export function lineageRunIdsSql(cal: SQL, post: SQL, topic: SQL = sql`null`): SQL {
  return sql`(with recursive lineage(run_id) as (
      select r0.run_id from seo_flow_runs r0
      where r0.calendar_ids @> array[(${cal})::text]
        or ((${post}) is not null and r0.article_ids @> array[(${post})::text])
        or ((${topic}) is not null and r0.topic_ids @> array[(${topic})::text])
        or r0.topic_ids && coalesce((select array_agg(t.id::text) from seo_topic_candidates t where t.calendar_id = (${cal})::uuid), '{}'::text[])
        or r0.draft_id in (select d.id from seo_drafts d where d.calendar_id = (${cal})::uuid)
      union
      select c.run_id from seo_flow_runs c join lineage l on c.parent_run_id = l.run_id
    ) select run_id from lineage)`;
}

const usd = (v: unknown) => Math.round(Number(v ?? 0) * 1e6) / 1e6;
const iso = (v: unknown) => (v ? new Date(String(v)).toISOString() : null);

export type CostRun = {
  runId: string;
  flow: string;
  status: string;
  startedAt: string | null;
  /** cost_usd + the earlier attempts' cost, as the run recorded it. */
  recordedUsd: number;
  /** The model-call ledger's total for the run (includes Lab research booked since KAN-159). */
  ledgerUsd: number;
  /** The run's cost: the larger of the two. */
  costUsd: number;
  /** Earlier (retried) attempts' cost. */
  attemptsUsd: number;
  /** Spent without a result: the whole cost of a failed, timed-out or cancelled run, else its earlier attempts. */
  wasteUsd: number;
  /** A child run (started by another run in the lineage). */
  child: boolean;
};

export type CostGroup = { key: string; usd: number; count: number };

export type ItemCost = {
  totalUsd: number;
  /** The runs' part of the total. */
  runsUsd: number;
  /** Model calls booked to one of the item's drafts outside any flow run. */
  directUsd: number;
  failedUsd: number;
  /** Recorded on runs but missing from the ledger (calls not booked, Lab research before KAN-159). */
  unledgeredUsd: number;
  runs: number;
  failedRuns: number;
  byFlow: CostGroup[];
  /** From the ledger, so it covers only booked calls; `count` is calls. */
  byModel: CostGroup[];
  /** The crew agent (or "lab_research", or "flow" for a flow's own calls) that made each booked call. */
  byAgent: CostGroup[];
  /** The most recent runs, newest first (at most 25). */
  recent: CostRun[];
};

const ITEM_RUN_LIMIT = 500;

/** What one Calendar item's AI work cost (D-394). Read-only; three queries, only for the item a person opened. */
export async function itemCost(calendarId: string, db?: Db): Promise<ItemCost> {
  db ??= await getDb();
  const [item] = rowsOf<{ post_id: string | null }>(await db.execute(sql`select post_id::text as post_id from seo_editorial_calendar where id = ${calendarId}::uuid`));
  const post = item?.post_id ?? null;
  const ids = lineageRunIdsSql(sql`${calendarId}::text`, sql`${post}::text`);
  const runs = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      select r.run_id::text as run_id, r.flow_name, r.status, r.started_at, (r.parent_run_id is not null and r.parent_run_id in ${ids}) as child,
        (coalesce(r.cost_usd, 0)::float8 + ${attemptsUsd("r")}) as recorded_usd, ${ledgerUsd("r")} as ledger_usd, ${attemptsUsd("r")} as attempts_usd, ${runCostSql("r")} as cost_usd
      from seo_flow_runs r where r.run_id in ${ids}
      order by r.started_at desc limit ${ITEM_RUN_LIMIT}`),
  ).map(toRun);
  const calls = rowsOf<{ model: string; agent: string | null; usd: number; calls: number }>(
    await db.execute(sql`
      select u.model, coalesce(u.agent, case when u.purpose = 'lab_research' then 'lab_research' else 'flow' end) as agent, sum(u.cost_usd)::float8 as usd, count(*)::int as calls
      from seo_llm_usage u where u.run_id in (select x.run_id::text from ${ids} x(run_id))
      group by 1, 2`),
  );
  const [direct] = rowsOf<{ usd: number }>(
    await db.execute(sql`
      select coalesce(sum(u.cost_usd), 0)::float8 as usd from seo_llm_usage u
      where u.run_id is null and u.draft_id in (select d.id from seo_drafts d where d.calendar_id = ${calendarId}::uuid)`),
  );
  const runsUsd = usd(runs.reduce((a, r) => a + r.costUsd, 0));
  const directUsd = usd(direct?.usd);
  return {
    totalUsd: usd(runsUsd + directUsd),
    runsUsd,
    directUsd,
    failedUsd: usd(runs.reduce((a, r) => a + r.wasteUsd, 0)),
    unledgeredUsd: usd(runs.reduce((a, r) => a + Math.max(0, r.recordedUsd - r.ledgerUsd), 0)),
    runs: runs.length,
    failedRuns: runs.filter((r) => isFailed(r.status)).length,
    byFlow: groupBy(runs.map((r) => ({ key: r.flow, usd: r.costUsd, count: 1 }))),
    byModel: groupBy(calls.map((c) => ({ key: c.model, usd: Number(c.usd), count: Number(c.calls) }))),
    byAgent: groupBy(calls.map((c) => ({ key: c.agent ?? "flow", usd: Number(c.usd), count: Number(c.calls) }))),
    recent: runs.slice(0, 25),
  };
}

const isFailed = (status: string) => (FAILED_RUN_STATUSES as readonly string[]).includes(status);

function toRun(r: Record<string, unknown>): CostRun {
  const status = String(r.status);
  const costUsd = usd(r.cost_usd);
  const attempts = usd(r.attempts_usd);
  return {
    runId: String(r.run_id),
    flow: String(r.flow_name),
    status,
    startedAt: iso(r.started_at),
    recordedUsd: usd(r.recorded_usd),
    ledgerUsd: usd(r.ledger_usd),
    costUsd,
    attemptsUsd: attempts,
    wasteUsd: isFailed(status) ? costUsd : Math.min(attempts, costUsd),
    child: Boolean(r.child),
  };
}

/** Groups by key, largest first (ties by key), amounts rounded to a millionth of a dollar. */
export function groupBy(xs: CostGroup[]): CostGroup[] {
  const by = new Map<string, CostGroup>();
  for (const x of xs) {
    const g = by.get(x.key) ?? { key: x.key, usd: 0, count: 0 };
    g.usd += x.usd;
    g.count += x.count;
    by.set(x.key, g);
  }
  return [...by.values()].map((g) => ({ ...g, usd: usd(g.usd) })).sort((a, b) => b.usd - a.usd || a.key.localeCompare(b.key));
}

export type CostOverview = {
  /** Start of the period (null: all time). */
  since: string | null;
  totalUsd: number;
  runs: number;
  failedUsd: number;
  failedRuns: number;
  unledgeredUsd: number;
  /** Runs linked to no Calendar item, topic, article or draft, and not started by a run that is (site-wide jobs, reports, discovery with no topic yet). */
  unattributedUsd: number;
  unattributedRuns: number;
  /** Booked calls whose run is not a flow run (news runs, Ask, older calls with no run): `count` is calls. */
  outsideRunsUsd: number;
  outsideRunsCalls: number;
  byFlow: (CostGroup & { failedUsd: number })[];
  byModel: CostGroup[];
  byAgent: CostGroup[];
  /** The costliest Calendar items in the period (their runs in the period; runs linked to several items count in each). */
  topItems: { calendarId: string; title: string; usd: number; runs: number }[];
  topTopics: { topicId: string; title: string; usd: number; runs: number }[];
  /** The last daily reconciliation against LiteLLM (D-394), or null before the first comparable pair of readings. */
  drift: CostDriftPoint | null;
};

const LIST = 10;

/** The period's AI cost for the Results page (D-394). Read-only; bounded lists. */
export async function costOverview(opts: { days: number | null; now?: Date }, db?: Db): Promise<CostOverview> {
  db ??= await getDb();
  const now = opts.now ?? new Date();
  const since = opts.days === null ? null : new Date(now.getTime() - opts.days * 86_400_000).toISOString();
  const inPeriod = since ? sql`r.started_at >= ${since}::timestamptz` : sql`true`;
  const callsInPeriod = since ? sql`u.at >= ${since}::timestamptz` : sql`true`;
  const runs = sql`(select r.run_id, r.flow_name, r.status, r.calendar_ids, r.topic_ids, r.article_ids, r.draft_id, r.parent_run_id, ${runCostSql("r")} as cost_usd,
      coalesce(r.cost_usd, 0)::float8 + ${attemptsUsd("r")} as recorded_usd, ${ledgerUsd("r")} as ledger_usd, ${attemptsUsd("r")} as attempts_usd
    from seo_flow_runs r where ${inPeriod})`;
  const waste = sql`case when rc.status in (${FAILED}) then rc.cost_usd else least(rc.attempts_usd, rc.cost_usd) end`;
  const linked = (x: string) =>
    sql.raw(`(cardinality(coalesce(${x}.calendar_ids, '{}')) > 0 or cardinality(coalesce(${x}.topic_ids, '{}')) > 0 or cardinality(coalesce(${x}.article_ids, '{}')) > 0 or ${x}.draft_id is not null)`);
  const [t] = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      with rc as ${runs}
      select coalesce(sum(rc.cost_usd), 0)::float8 as total, count(*)::int as runs,
        coalesce(sum(${waste}), 0)::float8 as failed, count(*) filter (where rc.status in (${FAILED}))::int as failed_runs,
        coalesce(sum(greatest(rc.recorded_usd - rc.ledger_usd, 0)), 0)::float8 as unledgered,
        coalesce(sum(rc.cost_usd) filter (where not ${linked("rc")} and not exists (select 1 from seo_flow_runs p where p.run_id = rc.parent_run_id and ${linked("p")})), 0)::float8 as unattributed,
        count(*) filter (where not ${linked("rc")} and not exists (select 1 from seo_flow_runs p where p.run_id = rc.parent_run_id and ${linked("p")}))::int as unattributed_runs
      from rc`),
  );
  const byFlow = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      with rc as ${runs}
      select rc.flow_name as key, sum(rc.cost_usd)::float8 as usd, count(*)::int as count, sum(${waste})::float8 as failed
      from rc group by rc.flow_name order by usd desc, key limit 25`),
  );
  const calls = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      select u.model, coalesce(u.agent, case when u.purpose = 'lab_research' then 'lab_research' else 'flow' end) as agent,
        (u.run_id is null or not exists (select 1 from seo_flow_runs r where r.run_id::text = u.run_id)) as outside,
        sum(u.cost_usd)::float8 as usd, count(*)::int as calls
      from seo_llm_usage u where ${callsInPeriod} group by 1, 2, 3`),
  );
  const topItems = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      with rc as ${runs}
      select c.id::text as id, c.title, sum(rc.cost_usd)::float8 as usd, count(*)::int as runs
      from rc cross join lateral unnest(rc.calendar_ids) as cid(id) join seo_editorial_calendar c on c.id::text = cid.id
      group by c.id, c.title order by usd desc, c.title limit ${LIST}`),
  );
  const topTopics = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      with rc as ${runs}
      select t.id::text as id, t.title, sum(rc.cost_usd)::float8 as usd, count(*)::int as runs
      from rc cross join lateral unnest(rc.topic_ids) as tid(id) join seo_topic_candidates t on t.id::text = tid.id
      group by t.id, t.title order by usd desc, t.title limit ${LIST}`),
  );
  const outside = calls.filter((c) => c.outside);
  return {
    since,
    totalUsd: usd(t?.total),
    runs: Number(t?.runs ?? 0),
    failedUsd: usd(t?.failed),
    failedRuns: Number(t?.failed_runs ?? 0),
    unledgeredUsd: usd(t?.unledgered),
    unattributedUsd: usd(t?.unattributed),
    unattributedRuns: Number(t?.unattributed_runs ?? 0),
    outsideRunsUsd: usd(outside.reduce((a, c) => a + Number(c.usd), 0)),
    outsideRunsCalls: outside.reduce((a, c) => a + Number(c.calls), 0),
    byFlow: byFlow.map((f) => ({ key: String(f.key), usd: usd(f.usd), count: Number(f.count), failedUsd: usd(f.failed) })),
    byModel: groupBy(calls.map((c) => ({ key: String(c.model), usd: Number(c.usd), count: Number(c.calls) }))).slice(0, 25),
    byAgent: groupBy(calls.map((c) => ({ key: String(c.agent), usd: Number(c.usd), count: Number(c.calls) }))).slice(0, 25),
    topItems: topItems.map((r) => ({ calendarId: String(r.id), title: String(r.title), usd: usd(r.usd), runs: Number(r.runs) })),
    topTopics: topTopics.map((r) => ({ topicId: String(r.id), title: String(r.title ?? ""), usd: usd(r.usd), runs: Number(r.runs) })),
    drift: (await lastCostDrift(db))?.points.at(-1) ?? null,
  };
}

// --- Daily reconciliation against LiteLLM (read-only) ---------------------------------------------------------------

export const COST_DRIFT_KEY = "llm_cost_drift";
export const COST_DRIFT_EVERY_SECONDS = 24 * 60 * 60;
const KEEP_POINTS = 31;

/** One LiteLLM spend reading, as the D-345 spend check stored it. */
export type SpendSnapshot = { at: string; scope: string; spendUsd: number; resetAt: string | null };

export type CostDriftPoint = {
  /** The two readings compared. */
  from: string;
  to: string;
  scope: string;
  /** LiteLLM's spend between the two readings. */
  litellmUsd: number;
  /** seo_llm_usage's booked cost between the same two times. */
  ledgerUsd: number;
  /** litellm − ledger: spend LiteLLM counted that the ledger never booked (positive), or the reverse. */
  driftUsd: number;
  /** ledger / litellm (null when LiteLLM spent nothing). */
  ratio: number | null;
  /** False when a budget reset or a change of scope came between the readings: the two cannot be compared. */
  comparable: boolean;
  reason?: "reset" | "scope_changed" | "spend_decreased";
};

export type CostDriftState = { last?: SpendSnapshot; points: CostDriftPoint[] };

/**
 * The spend to compare, from the D-345 reading: the team budget when there is one (it holds every key), else the
 * keys' budgets added up. Null when nothing was read yet or LiteLLM reported no budget with spend.
 */
export function spendSnapshot(reading: { checkedAt?: string; budgets?: { scope: string; spendUsd: number; resetAt: string | null }[] } | null): SpendSnapshot | null {
  if (!reading?.checkedAt || !reading.budgets?.length) return null;
  const team = reading.budgets.find((b) => b.scope === "team");
  if (team) return { at: reading.checkedAt, scope: "team", spendUsd: Number(team.spendUsd) || 0, resetAt: team.resetAt ?? null };
  const keys = reading.budgets.filter((b) => b.scope.startsWith("key:")).sort((a, b) => a.scope.localeCompare(b.scope));
  if (!keys.length) return null;
  return { at: reading.checkedAt, scope: keys.map((k) => k.scope).join("+"), spendUsd: keys.reduce((a, k) => a + (Number(k.spendUsd) || 0), 0), resetAt: keys.map((k) => k.resetAt ?? "").join("|") || null };
}

/** Compares two readings with the ledger's cost booked between them (pure). */
export function driftPoint(prev: SpendSnapshot, curr: SpendSnapshot, ledgerUsd: number): CostDriftPoint {
  const base = { from: prev.at, to: curr.at, scope: curr.scope, ledgerUsd: usd(ledgerUsd) };
  const reason = prev.scope !== curr.scope ? "scope_changed" : (prev.resetAt ?? null) !== (curr.resetAt ?? null) ? "reset" : curr.spendUsd < prev.spendUsd ? "spend_decreased" : undefined;
  if (reason) return { ...base, litellmUsd: 0, driftUsd: 0, ratio: null, comparable: false, reason };
  const litellmUsd = usd(curr.spendUsd - prev.spendUsd);
  return { ...base, litellmUsd, driftUsd: usd(litellmUsd - ledgerUsd), ratio: litellmUsd > 0 ? Math.round((ledgerUsd / litellmUsd) * 10000) / 10000 : null, comparable: true };
}

/** The stored reconciliation (null: never ran). */
export async function lastCostDrift(db: Db): Promise<CostDriftState | null> {
  const rows = rowsOf<{ value: CostDriftState | null }>(await db.execute(sql`select value from setting where key = ${COST_DRIFT_KEY}`));
  const v = rows[0]?.value;
  return v && Array.isArray(v.points) ? v : v ? { ...v, points: [] } : null;
}

/**
 * One daily reconciliation round (from the worker's tick; one replica claims each day). Reads the spend the D-345
 * check last stored and compares its growth since the previous round with what seo_llm_usage booked in the same
 * window. Writes only its own setting row; never calls LiteLLM's write APIs and never changes a budget.
 * Returns null when another replica had the round, or the new point (undefined on the first round: baseline only).
 */
export async function costDriftTick(now = new Date(), deps: { db?: Db } = {}): Promise<CostDriftPoint | null | undefined> {
  const db = deps.db ?? (await getDb());
  const { claimRound } = await import("../tick-claim");
  const claimed = (await claimRound(db, COST_DRIFT_KEY, COST_DRIFT_EVERY_SECONDS)) as Partial<CostDriftState> | null;
  if (claimed === null) return null;
  const { lastLlmSpendReading } = await import("../seo-agent/llm-spend-alert");
  const curr = spendSnapshot(await lastLlmSpendReading(db));
  const state: CostDriftState = { last: claimed.last, points: Array.isArray(claimed.points) ? claimed.points : [] };
  let point: CostDriftPoint | undefined;
  if (curr && state.last && curr.at !== state.last.at) {
    const [l] = rowsOf<{ usd: number }>(
      await db.execute(sql`select coalesce(sum(cost_usd), 0)::float8 as usd from seo_llm_usage where at > ${state.last.at}::timestamptz and at <= ${curr.at}::timestamptz`),
    );
    point = driftPoint(state.last, curr, Number(l?.usd ?? 0));
    state.points = [...state.points, point].slice(-KEEP_POINTS);
    const { log } = await import("../log");
    log.info("LLM cost reconciled with LiteLLM", { operation: "llm_cost_drift", outcome: point.comparable ? "compared" : (point.reason ?? "not_comparable"), scope: point.scope, litellmUsd: point.litellmUsd, ledgerUsd: point.ledgerUsd, driftUsd: point.driftUsd, at: now.toISOString() });
  }
  if (curr) state.last = curr;
  await db.execute(sql`update setting set value = ${JSON.stringify(state)}::jsonb, updated_at = now() where key = ${COST_DRIFT_KEY}`);
  return point;
}
