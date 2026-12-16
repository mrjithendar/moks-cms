import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { audit } from "../audit";
import { log } from "../log";
import { recordEditorialOutcomeWindow } from "../metrics";
import { CallbackError } from "../seo-agent/callbacks";
import { addDays } from "../seo-intel/sqlutil";
import { TOPIC_FACTORS, TOPIC_WEIGHTS, type TopicFactor } from "./ranking-policy";
import { suggestOutcomeAction, type OutcomeAction, type Overlap } from "./outcome-actions";
import { aiCitationsByArticle, type ArticleCitations } from "@/lib/seo-intel/ai-citations";
import { calendarSourceSql } from "./source-sql";
import { costOverview, lineageRunIdsSql, runCostSql, type CostOverview } from "./costs";
import { roiView, type RoiView } from "./roi";

/**
 * The SEO feedback loop (D-156). Every published editorial calendar article gets a `seo_topic_outcomes` row: what was
 * predicted when its topic was selected (the factor values and score frozen in the calendar brief, D-151) and what it
 * measured in Search Console and GA4 over four windows counted from the day after publication: days 1–7, days 1–28,
 * days 29–56 and days 1–90 (D-351). A window is recorded only when the synced data reaches its last day (Search Console, and GA4 when GA4
 * is connected); until then it stays empty. Nothing is estimated or filled with zeros.
 *
 * The outcomes train the topic model (editorial_feedback_flow in the SEO agent): a logistic model over the ranking
 * factors predicting "more Search Console clicks in the first 28 days than the median calendar article". A model is
 * activated only when it ranks held-out articles better than the owner's weights (D-151 scoring); topic ranking uses
 * it only when the owner switches "use the topic model" on.
 */
export const WINDOWS = [
  { key: "d7", label: "First 7 days", from: 1, to: 7 },
  { key: "d28", label: "First 28 days", from: 1, to: 28 },
  { key: "d56", label: "Days 29–56", from: 29, to: 56 },
  { key: "d90", label: "First 90 days", from: 1, to: 90 },
] as const;
export type WindowKey = (typeof WINDOWS)[number]["key"];

export type OutcomeWindow = {
  start: string;
  end: string;
  clicks: number;
  impressions: number;
  ctr: number | null;
  position: number | null;
  /** GA4 (null when GA4 is not connected). */
  sessions: number | null;
  engagedSessions: number | null;
  keyEvents: number | null;
  /**
   * Distinct Search Console queries the article showed for in the window (D-351). Absent on windows measured before
   * migration 0103: read it with `?? null`.
   */
  rankingKeywords?: number | null;
};

const day = (v: unknown) => new Date(String(v)).toISOString().slice(0, 10);
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** The last day each source has synced (null: never synced). */
async function syncedThrough(db: Db): Promise<{ gsc: string | null; ga4: string | null }> {
  const [r] = rowsOf<{ gsc: string | null; ga4: string | null }>(
    await db.execute(sql`select (select max(date)::text from seo_gsc_daily_totals where search_type = 'web') as gsc, (select max(date)::text from seo_ga4_page_daily) as ga4`),
  );
  return { gsc: r?.gsc ? day(r.gsc) : null, ga4: r?.ga4 ? day(r.ga4) : null };
}

/** One article's Search Console and GA4 numbers over a window (every URL the article has had, from seo_url_map). */
async function measure(db: Db, postId: string, start: string, end: string, withGa4: boolean): Promise<OutcomeWindow> {
  const [g] = rowsOf<{ clicks: number | null; impressions: number | null; position: number | null }>(
    await db.execute(sql`
      select sum(clicks)::float8 as clicks, sum(impressions)::float8 as impressions,
        sum(position * impressions) filter (where position is not null) / nullif(sum(impressions) filter (where position is not null), 0) as position
      from seo_gsc_page_daily where search_type = 'web' and date between ${start} and ${end} and page in (select url from seo_url_map where article_id = ${postId})`),
  );
  const clicks = Number(g?.clicks ?? 0);
  const impressions = Number(g?.impressions ?? 0);
  const [k] = rowsOf<{ n: number | null }>(
    await db.execute(sql`
      select count(distinct query)::int as n from seo_gsc_query_daily
      where search_type = 'web' and date between ${start} and ${end} and impressions > 0 and page in (select url from seo_url_map where article_id = ${postId})`),
  );
  let ga4: { sessions: number | null; engaged: number | null; key: number | null } = { sessions: null, engaged: null, key: null };
  if (withGa4) {
    const [a] = rowsOf<{ sessions: number | null; engaged: number | null; key: number | null }>(
      await db.execute(sql`
        select coalesce(sum(sessions), 0)::float8 as sessions, coalesce(sum(engaged_sessions), 0)::float8 as engaged, coalesce(sum(key_events), 0)::float8 as key
        from seo_ga4_page_daily where date between ${start} and ${end} and landing_page in (select url from seo_url_map where article_id = ${postId})`),
    );
    ga4 = { sessions: num(a?.sessions), engaged: num(a?.engaged), key: num(a?.key) };
  }
  const position = num(g?.position);
  return { start, end, clicks, impressions, ctr: impressions ? Math.round((clicks / impressions) * 10000) / 10000 : null, position: position === null ? null : Math.round(position * 10) / 10, sessions: ga4.sessions, engagedSessions: ga4.engaged, keyEvents: ga4.key, rankingKeywords: Number(k?.n ?? 0) };
}

/**
 * Daily (the SEO "outcomes" job) and at the start of every editorial_feedback_flow run: add a row for every newly
 * published calendar article and record each window whose last day the synced data has reached.
 */
export async function captureTopicOutcomes(now = new Date(), db?: Db): Promise<{ tracked: number; added: number; measured: number }> {
  db ??= await getDb();
  const added = rowsOf<{ calendar_id: string }>(
    await db.execute(sql`
      insert into seo_topic_outcomes (calendar_id, candidate_id, post_id, published_at, category, source, source_kinds, factors, predicted, method)
      select c.id,
        case when (c.brief->'topic'->>'candidateId') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then (c.brief->'topic'->>'candidateId')::uuid end,
        p.id, p.published_at, coalesce(p.category, c.category), ${calendarSourceSql("c")},
        coalesce(array(select jsonb_array_elements_text(case when jsonb_typeof(c.brief->'topic'->'sourceKinds') = 'array' then c.brief->'topic'->'sourceKinds' else '[]'::jsonb end)), '{}'::text[]),
        case when jsonb_typeof(c.brief->'topic'->'factors') = 'object' then c.brief->'topic'->'factors' end,
        case when jsonb_typeof(c.brief->'topic'->'score') = 'number' then (c.brief->'topic'->>'score')::float8 end,
        nullif(c.brief->'topic'->>'method', '')
      from seo_editorial_calendar c join post p on p.id = c.post_id and p.deleted_at is null
      where c.status <> 'dropped' and p.status = 'published' and p.published_at is not null and p.published_at <= ${now.toISOString()}::timestamptz
      on conflict (calendar_id) do nothing
      returning calendar_id`),
  ).length;
  const through = await syncedThrough(db);
  const open = rowsOf<{ calendar_id: string; post_id: string; published_at: string; d7: unknown; d28: unknown; d56: unknown; d90: unknown }>(
    await db.execute(sql`select calendar_id, post_id, published_at, d7, d28, d56, d90 from seo_topic_outcomes where d7 is null or d28 is null or d56 is null or d90 is null order by published_at`),
  );
  const [tracked] = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from seo_topic_outcomes`));
  let measured = 0;
  if (through.gsc) {
    for (const r of open) {
      const first = addDays(day(r.published_at), 1);
      for (const w of WINDOWS) {
        if (r[w.key]) continue;
        const start = addDays(first, w.from - 1);
        const end = addDays(first, w.to - 1);
        // Recorded only once every connected source has synced the window's last day.
        if (end > through.gsc || (through.ga4 && end > through.ga4)) continue;
        const m = await measure(db, r.post_id, start, end, Boolean(through.ga4));
        await db.execute(sql`update seo_topic_outcomes set ${sql.raw(w.key)} = ${JSON.stringify(m)}::jsonb, updated_at = now() where calendar_id = ${r.calendar_id}`);
        recordEditorialOutcomeWindow(w.key);
        measured++;
      }
    }
  }
  if (added || measured) log.info("topic outcomes captured", { operation: "editorial_feedback", outcome: `${added} added, ${measured} windows measured` });
  return { tracked: Number(tracked?.n ?? 0), added, measured };
}

// --- Results (the calendar's Results view) ----------------------------------------------------------------------------

export type OutcomeRow = {
  calendarId: string;
  /** The discovered topic it came from (null: added by hand or from another source). */
  candidateId: string | null;
  postId: string | null;
  /** blog or news (null when the post is gone). */
  collection: string | null;
  title: string;
  path: string | null;
  publishedAt: string;
  category: string | null;
  source: string | null;
  sourceKinds: string[];
  predicted: number | null;
  method: string | null;
  d7: OutcomeWindow | null;
  d28: OutcomeWindow | null;
  d56: OutcomeWindow | null;
  d90: OutcomeWindow | null;
  /** What the article cost to make and to keep up (D-351); see `ArticleCost`. */
  cost: ArticleCost;
};

/**
 * Model spend on an article, as LiteLLM priced it, over the flow runs in its calendar item's lineage (the item, its
 * topics, its article, its drafts and the runs they started; failed runs and retried attempts included, KAN-159 /
 * D-394, lib/editorial/costs.ts): runs that started before publication count as generation, later runs as refresh.
 * Runs not linked to the item (site-wide jobs) are not counted, so this is a floor, never an estimate.
 */
export type ArticleCost = { generationUsd: number; refreshUsd: number; runs: number };

export type Group = { key: string; articles: number; measured: number; clicks28: number | null; impressions28: number | null; position28: number | null; predicted: number | null };

export type TopicModelRow = { version: number; active: boolean; nSamples: number; metrics: Record<string, number | null>; note: string | null; createdAt: string };

export type FeedbackSummary = {
  rows: OutcomeRow[];
  bySource: Group[];
  byCategory: Group[];
  /** Spearman rank correlation of the predicted score and the 28-day clicks, over articles with both. */
  agreement: { rho: number | null; n: number };
  syncedThrough: { gsc: string | null; ga4: string | null };
  models: TopicModelRow[];
};

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const round = (v: number | null, d = 1) => (v === null ? null : Math.round(v * 10 ** d) / 10 ** d);

function ranks(xs: number[]): number[] {
  const order = xs.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const r = new Array<number>(xs.length);
  for (let i = 0; i < order.length; ) {
    let j = i;
    while (j + 1 < order.length && order[j + 1]![0] === order[i]![0]) j++;
    for (let k = i; k <= j; k++) r[order[k]![1]] = (i + j) / 2 + 1;
    i = j + 1;
  }
  return r;
}

/** Spearman's rho (Pearson on ranks, ties averaged); null with fewer than three pairs or no variation. */
export function spearman(a: number[], b: number[]): number | null {
  if (a.length !== b.length || a.length < 3) return null;
  const ra = ranks(a);
  const rb = ranks(b);
  const ma = mean(ra)!;
  const mb = mean(rb)!;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < ra.length; i++) {
    num += (ra[i]! - ma) * (rb[i]! - mb);
    da += (ra[i]! - ma) ** 2;
    db += (rb[i]! - mb) ** 2;
  }
  return da && db ? Math.round((num / Math.sqrt(da * db)) * 1000) / 1000 : null;
}

function group(rows: OutcomeRow[], keysOf: (r: OutcomeRow) => string[]): Group[] {
  const by = new Map<string, OutcomeRow[]>();
  for (const r of rows) for (const k of keysOf(r)) by.set(k, [...(by.get(k) ?? []), r]);
  return [...by.entries()]
    .map(([key, rs]) => {
      const m = rs.filter((r) => r.d28);
      const pos = m.map((r) => r.d28!.position).filter((p): p is number => p !== null);
      const pred = rs.map((r) => r.predicted).filter((p): p is number => p !== null);
      return { key, articles: rs.length, measured: m.length, clicks28: round(mean(m.map((r) => r.d28!.clicks))), impressions28: round(mean(m.map((r) => r.d28!.impressions)), 0), position28: round(mean(pos)), predicted: round(mean(pred), 3) };
    })
    .sort((a, b) => b.articles - a.articles || a.key.localeCompare(b.key));
}

/** The measured published articles (newest first, at most 500), or just one Calendar item's when `calendarId` is given. */
async function readOutcomeRows(db: Db, calendarId?: string): Promise<OutcomeRow[]> {
  // KAN-159 (D-394): the item's whole lineage (topics, drafts, child runs) and each run's full cost (retried attempts,
  // booked calls and Lab research), the same rule as the Calendar item's "AI cost" section (lib/editorial/costs.ts).
  const runCost = runCostSql("r");
  const only = calendarId ? sql`and o.calendar_id = ${calendarId}` : sql``;
  return rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      select o.*, c.title, p.collection, case when p.id is not null then '/' || p.collection || '/' || p.slug end as path,
        fr.generation_usd, fr.refresh_usd, fr.cost_runs
      from seo_topic_outcomes o join seo_editorial_calendar c on c.id = o.calendar_id left join post p on p.id = o.post_id and p.deleted_at is null
      left join lateral (
        select coalesce(sum(${runCost}) filter (where r.started_at < o.published_at), 0)::float8 as generation_usd,
          coalesce(sum(${runCost}) filter (where r.started_at >= o.published_at), 0)::float8 as refresh_usd, count(*)::int as cost_runs
        from seo_flow_runs r where r.run_id in ${lineageRunIdsSql(sql`o.calendar_id`, sql`o.post_id`)}) fr on true
      -- D-283: a deleted or trashed item, or a deleted post, is no longer counted (its row stays, so a restore brings it back).
      -- D-295: nor an unpublished one, until it is published again.
      where c.status <> 'dropped' and p.id is not null and p.status = 'published' ${only}
      order by o.published_at desc limit 500`),
  ).map(
    (r): OutcomeRow => ({
      calendarId: String(r.calendar_id),
      candidateId: r.candidate_id ? String(r.candidate_id) : null,
      postId: r.post_id ? String(r.post_id) : null,
      collection: (r.collection as string | null) ?? null,
      title: String(r.title),
      path: (r.path as string | null) ?? null,
      publishedAt: new Date(String(r.published_at)).toISOString(),
      category: (r.category as string | null) ?? null,
      source: (r.source as string | null) ?? null,
      sourceKinds: Array.isArray(r.source_kinds) ? (r.source_kinds as string[]) : typeof r.source_kinds === "string" ? r.source_kinds.replace(/^\{|\}$/g, "").split(",").filter(Boolean) : [],
      predicted: num(r.predicted),
      method: (r.method as string | null) ?? null,
      d7: (r.d7 as OutcomeWindow | null) ?? null,
      d28: (r.d28 as OutcomeWindow | null) ?? null,
      d56: (r.d56 as OutcomeWindow | null) ?? null,
      d90: (r.d90 as OutcomeWindow | null) ?? null,
      cost: { generationUsd: Number(r.generation_usd ?? 0), refreshUsd: Number(r.refresh_usd ?? 0), runs: Number(r.cost_runs ?? 0) },
    }),
  );
}

export async function feedbackSummary(db?: Db): Promise<FeedbackSummary> {
  db ??= await getDb();
  const rows = await readOutcomeRows(db);
  const pairs = rows.filter((r) => r.predicted !== null && r.d28);
  const models = rowsOf<{ version: number; active: boolean; n_samples: number; metrics: Record<string, number | null>; note: string | null; created_at: string }>(
    await db.execute(sql`select version, active, n_samples, metrics, note, created_at from seo_topic_models order by version desc limit 20`),
  ).map((m) => ({ version: Number(m.version), active: Boolean(m.active), nSamples: Number(m.n_samples), metrics: m.metrics ?? {}, note: m.note, createdAt: new Date(String(m.created_at)).toISOString() }));
  return {
    rows,
    // A topic found in several places counts under each source; a calendar entry not from discovery under its own source.
    bySource: group(rows, (r) => (r.sourceKinds.length ? r.sourceKinds : [r.source ?? "unknown"])),
    byCategory: group(rows, (r) => [r.category ?? "none"]),
    agreement: { rho: spearman(pairs.map((r) => r.predicted!), pairs.map((r) => r.d28!.clicks)), n: pairs.length },
    syncedThrough: await syncedThrough(db),
    models,
  };
}

// --- The Results page: filters, headline figures, sorting and flags (D-216, KAN-64) -----------------------------------

export const RESULT_PERIODS = [
  { id: "30", label: "Last 30 days", days: 30 },
  { id: "90", label: "Last 90 days", days: 90 },
  { id: "365", label: "Last 365 days", days: 365 },
  { id: "all", label: "All time", days: null },
] as const;
export const RESULT_METRICS = [
  { id: "clicks", label: "Clicks" },
  { id: "impressions", label: "Impressions" },
  { id: "position", label: "Position" },
  { id: "sessions", label: "Sessions (GA4)" },
] as const;
export const RESULT_SORTS = ["published", "title", "predicted", "d7", "d28", "d56", "d90"] as const;

export type ResultPeriod = (typeof RESULT_PERIODS)[number]["id"];
export type ResultMetric = (typeof RESULT_METRICS)[number]["id"];
export type ResultSort = (typeof RESULT_SORTS)[number];

/** What the Results page shows, from its address (every value checked; anything unknown falls back to the default). */
export type ResultsQuery = { period: ResultPeriod; source: string; category: string; collection: string; metric: ResultMetric; sort: ResultSort; dir: "asc" | "desc" };

export function parseResultsQuery(raw: URLSearchParams | Record<string, string | string[] | undefined>): ResultsQuery {
  const get = (k: string) => {
    const v = raw instanceof URLSearchParams ? raw.get(k) : raw[k];
    return (Array.isArray(v) ? v[0] : v) ?? "";
  };
  const pick = <T extends string>(v: string, allowed: readonly T[], fallback: T): T => ((allowed as readonly string[]).includes(v) ? (v as T) : fallback);
  return {
    period: pick(get("period"), RESULT_PERIODS.map((p) => p.id), "all"),
    source: get("source").slice(0, 60),
    category: get("category").slice(0, 60),
    collection: get("collection").slice(0, 30),
    metric: pick(get("metric"), RESULT_METRICS.map((m) => m.id), "clicks"),
    sort: pick(get("sort"), RESULT_SORTS, "published"),
    dir: get("dir") === "asc" ? "asc" : "desc",
  };
}

/** The sources an article counts under: every place its topic was found, or its calendar source (as bySource). */
const sourcesOf = (r: OutcomeRow) => (r.sourceKinds.length ? r.sourceKinds : [r.source ?? "unknown"]);
const categoryOf = (r: OutcomeRow) => r.category ?? "none";

export function filterOutcomeRows(rows: OutcomeRow[], q: ResultsQuery, now = new Date()): OutcomeRow[] {
  const days = RESULT_PERIODS.find((p) => p.id === q.period)?.days ?? null;
  const since = days === null ? null : now.getTime() - days * 86_400_000;
  return rows.filter(
    (r) =>
      (since === null || new Date(r.publishedAt).getTime() >= since) &&
      (!q.source || sourcesOf(r).includes(q.source)) &&
      (!q.category || categoryOf(r) === q.category) &&
      (!q.collection || r.collection === q.collection),
  );
}

/** A window's last day, counted as captureTopicOutcomes counts it (from the day after publication). */
export function windowEnd(publishedAt: string, key: WindowKey): string {
  const w = WINDOWS.find((x) => x.key === key)!;
  return addDays(addDays(day(publishedAt), 1), w.to - 1);
}

/**
 * Where a window stands: measured; due (its last day is still ahead: it is measured the day after, once Search Console
 * has synced it); or waiting (its last day has passed but the synced data has not reached it yet).
 */
export function windowStatus(r: OutcomeRow, key: WindowKey, today: string): { state: "measured" } | { state: "due"; on: string } | { state: "waiting"; through: string } {
  if (r[key]) return { state: "measured" };
  const end = windowEnd(r.publishedAt, key);
  const on = addDays(end, 1);
  return on > today ? { state: "due", on } : { state: "waiting", through: end };
}

/** One number of a window, or null when it was not measured (position without impressions, sessions without GA4). */
export function metricOf(w: OutcomeWindow | null, m: ResultMetric): number | null {
  if (!w) return null;
  return m === "clicks" ? w.clicks : m === "impressions" ? w.impressions : m === "position" ? w.position : w.sessions;
}

/**
 * Articles that did much better or much worse than their topic score said: ranking the articles that have both a
 * predicted score and 28 days of clicks, "over" is predicted in the bottom third and measured in the top third of
 * clicks, "under" the reverse. Needs three such articles (as the rank correlation does).
 */
export function performanceFlags(rows: OutcomeRow[]): Record<string, "over" | "under"> {
  const pairs = rows.filter((r) => r.predicted !== null && r.d28);
  if (pairs.length < 3) return {};
  const third = (rank: number) => Math.min(2, Math.floor(((rank - 1) / pairs.length) * 3));
  const rp = ranks(pairs.map((r) => r.predicted!));
  const ra = ranks(pairs.map((r) => r.d28!.clicks));
  const out: Record<string, "over" | "under"> = {};
  pairs.forEach((r, i) => {
    const p = third(rp[i]!);
    const a = third(ra[i]!);
    if (p === 0 && a === 2) out[r.calendarId] = "over";
    else if (p === 2 && a === 0) out[r.calendarId] = "under";
  });
  return out;
}

/** Sorted copy; articles with no value for the sorted column always come last, whichever the direction. */
export function sortOutcomeRows(rows: OutcomeRow[], q: Pick<ResultsQuery, "sort" | "dir" | "metric">): OutcomeRow[] {
  const val = (r: OutcomeRow): number | string | null =>
    q.sort === "published" ? r.publishedAt : q.sort === "title" ? r.title.toLowerCase() : q.sort === "predicted" ? r.predicted : metricOf(r[q.sort], q.metric);
  const sign = q.dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const va = val(a);
    const vb = val(b);
    if (va === null || vb === null) return va === vb ? 0 : va === null ? 1 : -1;
    const c = typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb));
    return c * sign || b.publishedAt.localeCompare(a.publishedAt);
  });
}

/** How well the topic score ordered the articles, in words: good from 0.5, weak from 0.2, none below (or negative). */
export function agreementLabel(rho: number | null): "good" | "weak" | "none" | null {
  if (rho === null) return null;
  return rho >= 0.5 ? "good" : rho >= 0.2 ? "weak" : "none";
}

export type ResultsKpis = {
  published: number;
  measured28: number;
  meanClicks28: number | null;
  meanPosition28: number | null;
  agreement: { rho: number | null; n: number; label: ReturnType<typeof agreementLabel> };
  activeModel: TopicModelRow | null;
  /** The earliest day an article still without its 28-day window is due to be measured (null: none waiting). */
  nextDue28: string | null;
};

export function resultsKpis(rows: OutcomeRow[], models: TopicModelRow[], today: string): ResultsKpis {
  const m = rows.filter((r) => r.d28);
  const pairs = m.filter((r) => r.predicted !== null);
  const rho = spearman(pairs.map((r) => r.predicted!), pairs.map((r) => r.d28!.clicks));
  const due = rows
    .filter((r) => !r.d28)
    .map((r) => windowStatus(r, "d28", today))
    .map((s) => (s.state === "due" ? s.on : s.state === "waiting" ? today : null))
    .filter((d): d is string => d !== null)
    .sort();
  return {
    published: rows.length,
    measured28: m.length,
    meanClicks28: round(mean(m.map((r) => r.d28!.clicks))),
    meanPosition28: round(mean(m.map((r) => r.d28!.position).filter((p): p is number => p !== null))),
    agreement: { rho, n: pairs.length, label: agreementLabel(rho) },
    activeModel: models.find((x) => x.active) ?? null,
    nextDue28: due[0] ?? null,
  };
}

export type ResultsView = {
  query: ResultsQuery;
  today: string;
  /** Every tracked article before the filters (0: none published yet). */
  total: number;
  /** The filtered articles, sorted as asked. */
  rows: OutcomeRow[];
  kpis: ResultsKpis;
  bySource: Group[];
  byCategory: Group[];
  flags: Record<string, "over" | "under">;
  /** The suggested editorial action per calendar item (D-351); items with too little data have none. */
  actions: Record<string, OutcomeAction>;
  /** AI assistants' citations of each calendar item's article (D-360), from the stored AI visibility answers; absent when never cited. */
  aiCitations: Record<string, ArticleCitations>;
  options: { sources: string[]; categories: string[]; collections: string[] };
  syncedThrough: FeedbackSummary["syncedThrough"];
  models: TopicModelRow[];
  /** The period's AI cost by flow, model, crew agent, article and topic, failed work and LiteLLM drift (KAN-159, D-394). */
  cost: CostOverview;
  /** Content ROI per article and per cohort: cost, 28/90-day clicks, GA4 key events, cost per organic click, decay (KAN-173, D-399). */
  roi: RoiView;
};

/**
 * For each of `postIds`, the other article it shares most Search Console queries with over the 90 synced days up to
 * `through` (a query counts when both articles' pages had at least 5 impressions for it). Feeds the "consolidate"
 * suggestion (D-351); the Keywords cannibalization view lists the queries themselves.
 */
export async function articleOverlaps(postIds: string[], through: string | null, db?: Db): Promise<Map<string, Overlap>> {
  const out = new Map<string, Overlap>();
  if (!postIds.length || !through) return out;
  db ??= await getDb();
  const start = addDays(through, -89);
  const ids = sql.join(postIds.map((id) => sql`${id}::uuid`), sql`, `);
  const rows = rowsOf<{ post_id: string; other_id: string; other_title: string | null; shared: number }>(
    await db.execute(sql`
      with aq as (
        select m.article_id, q.query from seo_gsc_query_daily q join seo_url_map m on m.url = q.page
        where q.search_type = 'web' and q.date between ${start} and ${through} and m.article_id is not null
        group by m.article_id, q.query having sum(q.impressions) >= 5),
      pairs as (
        select a.article_id as post_id, b.article_id as other_id, count(*)::int as shared
        from aq a join aq b on a.query = b.query and a.article_id <> b.article_id
        where a.article_id in (${ids}) group by a.article_id, b.article_id)
      select distinct on (pairs.post_id) pairs.post_id::text, pairs.other_id::text, p.title as other_title, pairs.shared
      from pairs left join post p on p.id = pairs.other_id
      order by pairs.post_id, pairs.shared desc, pairs.other_id`),
  );
  for (const r of rows) out.set(String(r.post_id), { sharedQueries: Number(r.shared), otherTitle: r.other_title });
  return out;
}

/** Everything the Results page and its CSV export show, for one set of filters. */
export async function resultsView(q: ResultsQuery, now = new Date(), db?: Db): Promise<ResultsView> {
  const s = await feedbackSummary(db);
  const today = now.toISOString().slice(0, 10);
  const filtered = filterOutcomeRows(s.rows, q, now);
  const uniq = (xs: string[]) => [...new Set(xs)].sort();
  const overlaps = await articleOverlaps(filtered.map((r) => r.postId).filter((id): id is string => !!id), s.syncedThrough.gsc, db);
  const actions: Record<string, OutcomeAction> = {};
  for (const r of filtered) {
    const a = suggestOutcomeAction(r, r.postId ? overlaps.get(r.postId) : null);
    if (a) actions[r.calendarId] = a;
  }
  const citations = await aiCitationsByArticle(filtered.map((r) => r.postId).filter((id): id is string => !!id), today, db);
  const aiCitations: Record<string, ArticleCitations> = {};
  for (const r of filtered) {
    const c = r.postId ? citations.get(r.postId) : undefined;
    if (c) aiCitations[r.calendarId] = c;
  }
  return {
    query: q,
    today,
    total: s.rows.length,
    rows: sortOutcomeRows(filtered, q),
    kpis: resultsKpis(filtered, s.models, today),
    bySource: group(filtered, sourcesOf),
    byCategory: group(filtered, (r) => [categoryOf(r)]),
    flags: performanceFlags(filtered),
    actions,
    aiCitations,
    options: { sources: uniq(s.rows.flatMap(sourcesOf)), categories: uniq(s.rows.map(categoryOf)), collections: uniq(s.rows.map((r) => r.collection).filter((c): c is string => !!c)) },
    syncedThrough: s.syncedThrough,
    models: s.models,
    cost: await costOverview({ days: RESULT_PERIODS.find((p) => p.id === q.period)?.days ?? null, now }, db),
    roi: await roiView(filtered, { sourcesOf, categoryOf }, db),
  };
}

/** One Calendar item's measured results and its suggested next step (the Calendar item's report, D-370). */
export type ItemOutcome = { row: OutcomeRow; action: OutcomeAction | null; syncedThrough: FeedbackSummary["syncedThrough"] };

/**
 * The Results page's report for one published Calendar item, worked out exactly as `resultsView` does for its row
 * (same windows, same overlap rule, same suggestion), so the item and the Results page never disagree. Null when the
 * item has no measured outcome yet (not published, deleted or unpublished, or captured before its first window).
 */
export async function outcomeForItem(calendarId: string, db?: Db): Promise<ItemOutcome | null> {
  db ??= await getDb();
  const [row] = await readOutcomeRows(db, calendarId);
  if (!row) return null;
  const through = await syncedThrough(db);
  const overlaps = row.postId ? await articleOverlaps([row.postId], through.gsc, db) : new Map<string, Overlap>();
  return { row, action: suggestOutcomeAction(row, row.postId ? overlaps.get(row.postId) : null), syncedThrough: through };
}

// --- Callbacks for editorial_feedback_flow (src/lib/seo-agent/internal-server.ts) -----------------------------------

const runBody = z.object({ runId: z.string().min(1).max(200) });

/**
 * POST /editorial/feedback/training: capture outcomes now, then return the training rows (articles with frozen factors
 * and a 28-day window), oldest first, with schedule_topic_flow's fixed weights (D-178) for the baseline the model must beat.
 */
export async function feedbackTrainingCallback(raw: unknown) {
  const r = runBody.safeParse(raw ?? {});
  if (!r.success) throw new CallbackError("Invalid request: runId is required.", 400, "invalid");
  const db = await getDb();
  const capture = await captureTopicOutcomes(new Date(), db);
  const rows = rowsOf<{ calendar_id: string; published_at: string; factors: { values?: Record<string, unknown> } | Record<string, unknown> | null; predicted: number | null; d28: OutcomeWindow }>(
    await db.execute(sql`select calendar_id, published_at, factors, predicted, d28 from seo_topic_outcomes where d28 is not null and factors is not null order by published_at, calendar_id`),
  ).map((o) => {
    const f = (o.factors && "values" in o.factors && typeof o.factors.values === "object" ? o.factors.values : o.factors) as Record<string, unknown>;
    return {
      calendarId: o.calendar_id,
      publishedAt: new Date(String(o.published_at)).toISOString(),
      factors: Object.fromEntries(TOPIC_FACTORS.map((k) => [k, typeof f?.[k] === "number" && Number.isFinite(f[k]) ? (f[k] as number) : null])) as Record<TopicFactor, number | null>,
      predicted: num(o.predicted),
      clicks28: Number(o.d28.clicks ?? 0),
      impressions28: Number(o.d28.impressions ?? 0),
    };
  });
  return { ...capture, factors: TOPIC_FACTORS, weights: TOPIC_WEIGHTS, rows };
}

/** D-368: the fewest measured articles a passing topic model may rest on (seo-agent app/seo_ml/topics.py MIN_OUTCOMES). */
export const MIN_TOPIC_OUTCOMES = 50;

const factorRecord = z.partialRecord(z.enum(TOPIC_FACTORS), z.number().finite());
const modelBody = z.object({
  runId: z.string().min(1).max(200),
  passed: z.boolean(),
  coefficients: factorRecord,
  intercept: z.number().finite(),
  means: factorRecord,
  metrics: z.record(z.string().max(60), z.number().finite().nullable()),
  nSamples: z.number().int().min(0),
  note: z.string().max(1000),
});

/**
 * POST /editorial/feedback/model: store a trained topic model. It becomes the active one only when it passed the
 * evaluation (its held-out ranking beat the owner's weights with the confidence interval above zero). A retrain that
 * did not pass deactivates the current model too, so topics fall back to the weights at once (as seo_ml does).
 */
export async function feedbackModelCallback(raw: unknown) {
  const r = modelBody.safeParse(raw ?? {});
  if (!r.success) throw new CallbackError(`Invalid request: ${r.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).slice(0, 5).join("; ")}`, 400, "invalid");
  const b = r.data;
  if (b.passed && !((b.metrics.ci_low ?? -1) > 0)) throw new CallbackError("A model passes only when the lower end of its confidence interval is above zero.", 400, "invalid");
  if (b.passed && b.nSamples < MIN_TOPIC_OUTCOMES) throw new CallbackError(`A model passes only when it learned from at least ${MIN_TOPIC_OUTCOMES} measured articles.`, 400, "invalid");
  const db = await getDb();
  const [prev] = rowsOf<{ version: number }>(await db.execute(sql`select version from seo_topic_models where active limit 1`));
  await db.execute(sql`update seo_topic_models set active = false where active`);
  const [row] = rowsOf<{ version: number }>(
    await db.execute(sql`
      insert into seo_topic_models (version, coefficients, intercept, means, metrics, n_samples, active, note)
      values ((select coalesce(max(version), 0) + 1 from seo_topic_models), ${JSON.stringify(b.coefficients)}::jsonb, ${b.intercept}, ${JSON.stringify(b.means)}::jsonb, ${JSON.stringify({ ...b.metrics })}::jsonb, ${b.nSamples}, ${b.passed}, ${b.note})
      returning version`),
  );
  const version = Number(row!.version);
  await audit({ id: null, label: "editorial_feedback_flow" }, b.passed ? "editorial.topic_model.activated" : "editorial.topic_model.stored", `v${version}`, { runId: b.runId, passed: b.passed, previous: prev ? Number(prev.version) : null, metrics: b.metrics });
  log.info("topic model stored", { operation: "editorial_feedback", outcome: b.passed ? `v${version} active` : `v${version} inactive` });
  return { version, active: b.passed, previous: prev ? Number(prev.version) : null };
}
