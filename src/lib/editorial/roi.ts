import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { OutcomeRow, OutcomeWindow } from "./feedback";

/**
 * Content ROI (KAN-173, D-399): what each published calendar article cost against what it brought from organic search.
 * It only combines numbers that already exist, read-only:
 *
 * - cost: the article's AI cost so far (generation + refreshes, `OutcomeRow.cost`, KAN-159 / D-394: LiteLLM's price
 *   of every flow run in the item's lineage). A floor, never an estimate.
 * - clicks: Search Console clicks in its first 28 and first 90 days (the measured outcome windows, D-156 / D-351).
 * - conversions: GA4 key events in those windows: the events the owner marks as key events in GA4's own settings
 *   (Admin → Events), which `ga4_sync_flow` already reads per landing page. Null when GA4 is not connected.
 * - cost per organic click: cost ÷ clicks, only when the window is measured, the article has a recorded AI cost and
 *   clicks > 0; otherwise it says why ("no clicks yet", "not measured yet", "no AI cost recorded"). Never 0 or ∞.
 * - decay flag: the site analysis's own content-decay finding for the article (`seo_recommendations`, category
 *   `content_decay`), which already picks the STL model (seo_ml/decay.py) when it is active and the 28-vs-28-day rule
 *   otherwise. This reads that finding; it does not compute a second decay verdict.
 *
 * Every function here is pure except `decayFlags`, one indexed query. Nothing writes.
 */

export type CostPerClick =
  | { state: "value"; usd: number }
  /** Measured, priced, but no click yet. */
  | { state: "no_clicks" }
  /** The window's last day has not been synced yet. */
  | { state: "not_measured" }
  /** No AI cost recorded for the article (written by hand, or before costs were recorded). */
  | { state: "no_cost" };

export type Conversions = { state: "value"; n: number } | { state: "no_ga4" } | { state: "not_measured" };

export type DecayFlag =
  | { state: "decaying"; method: "model" | "rule"; analysisDate: string; reviewed: boolean }
  | { state: "not_flagged"; analysisDate: string }
  /** The site analysis has never run (no finding of any kind yet). */
  | { state: "not_analysed" };

export type ArticleRoi = {
  costUsd: number;
  costRuns: number;
  clicks28: number | null;
  clicks90: number | null;
  conversions28: Conversions;
  conversions90: Conversions;
  costPerClick28: CostPerClick;
  costPerClick90: CostPerClick;
  decay: DecayFlag;
};

export type CohortRoi = {
  key: string;
  articles: number;
  /** AI cost of every article in the cohort. */
  costUsd: number;
  measured28: number;
  clicks28: number;
  /** Cost per click over the articles measured at 28 days that have a recorded AI cost. */
  costPerClick28: CostPerClick;
  measured90: number;
  clicks90: number;
  costPerClick90: CostPerClick;
  /** GA4 key events over the measured windows that have GA4 numbers; null when none has. */
  conversions28: number | null;
  conversions90: number | null;
  decaying: number;
};

export type RoiView = {
  byArticle: Record<string, ArticleRoi>;
  totals: CohortRoi;
  bySource: CohortRoi[];
  byCategory: CohortRoi[];
  /** By month of publication (UTC, YYYY-MM), newest first. */
  byMonth: CohortRoi[];
};

const cents4 = (v: number) => Math.round(v * 10_000) / 10_000;

/** Cost per organic click: only when the window is measured, the cost is recorded and clicks > 0. */
export function costPerClick(costUsd: number, costRuns: number, w: Pick<OutcomeWindow, "clicks"> | null): CostPerClick {
  if (!w) return { state: "not_measured" };
  if (costRuns <= 0) return { state: "no_cost" };
  const clicks = Number(w.clicks ?? 0);
  if (!(clicks > 0)) return { state: "no_clicks" };
  return { state: "value", usd: cents4(costUsd / clicks) };
}

/** GA4 key events in a window: not measured yet, GA4 not connected (null), or the count. */
export function conversionsOf(w: Pick<OutcomeWindow, "keyEvents"> | null): Conversions {
  if (!w) return { state: "not_measured" };
  if (w.keyEvents === null || w.keyEvents === undefined) return { state: "no_ga4" };
  return { state: "value", n: Number(w.keyEvents) };
}

export function articleRoi(r: Pick<OutcomeRow, "cost" | "d28" | "d90">, decay: DecayFlag): ArticleRoi {
  const costUsd = cents4(r.cost.generationUsd + r.cost.refreshUsd);
  return {
    costUsd,
    costRuns: r.cost.runs,
    clicks28: r.d28 ? Number(r.d28.clicks ?? 0) : null,
    clicks90: r.d90 ? Number(r.d90.clicks ?? 0) : null,
    conversions28: conversionsOf(r.d28),
    conversions90: conversionsOf(r.d90),
    costPerClick28: costPerClick(costUsd, r.cost.runs, r.d28),
    costPerClick90: costPerClick(costUsd, r.cost.runs, r.d90),
    decay,
  };
}

/** One cohort's figures from its articles' ROI rows. */
export function cohortRoi(key: string, rois: ArticleRoi[]): CohortRoi {
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const window = (k: "28" | "90") => {
    const measured = rois.filter((r) => (k === "28" ? r.clicks28 : r.clicks90) !== null);
    const clicks = sum(measured.map((r) => (k === "28" ? r.clicks28! : r.clicks90!)));
    const priced = measured.filter((r) => r.costRuns > 0);
    const conv = measured.map((r) => (k === "28" ? r.conversions28 : r.conversions90)).filter((c): c is { state: "value"; n: number } => c.state === "value");
    const cpc: CostPerClick = !measured.length
      ? { state: "not_measured" }
      : !priced.length
        ? { state: "no_cost" }
        : costPerClick(sum(priced.map((r) => r.costUsd)), sum(priced.map((r) => r.costRuns)), { clicks: sum(priced.map((r) => (k === "28" ? r.clicks28! : r.clicks90!))) });
    return { measured: measured.length, clicks, cpc, conversions: conv.length ? sum(conv.map((c) => c.n)) : null };
  };
  const w28 = window("28");
  const w90 = window("90");
  return {
    key,
    articles: rois.length,
    costUsd: cents4(sum(rois.map((r) => r.costUsd))),
    measured28: w28.measured,
    clicks28: w28.clicks,
    costPerClick28: w28.cpc,
    measured90: w90.measured,
    clicks90: w90.clicks,
    costPerClick90: w90.cpc,
    conversions28: w28.conversions,
    conversions90: w90.conversions,
    decaying: rois.filter((r) => r.decay.state === "decaying").length,
  };
}

/** Cohorts by any grouping (an article may count under several keys, as Results' by-source breakdown does). */
export function cohorts(rows: OutcomeRow[], byArticle: Record<string, ArticleRoi>, keysOf: (r: OutcomeRow) => string[]): CohortRoi[] {
  const by = new Map<string, ArticleRoi[]>();
  for (const r of rows) {
    const roi = byArticle[r.calendarId];
    if (!roi) continue;
    for (const k of keysOf(r)) by.set(k, [...(by.get(k) ?? []), roi]);
  }
  return [...by.entries()].map(([k, rs]) => cohortRoi(k, rs)).sort((a, b) => b.articles - a.articles || a.key.localeCompare(b.key));
}

/**
 * The content-decay finding per article: decaying when the latest site analysis found decay (a pending finding it
 * refreshed) or a person approved a finding that is not implemented yet. `not_flagged` when the analysis ran and found
 * none; `not_analysed` before any analysis.
 */
export async function decayFlags(postIds: string[], db?: Db): Promise<Map<string, DecayFlag>> {
  db ??= await getDb();
  const out = new Map<string, DecayFlag>();
  const [latest] = rowsOf<{ d: string | null }>(await db.execute(sql`select max(analysis_date)::text as d from seo_recommendations`));
  const last = latest?.d ? String(latest.d).slice(0, 10) : null;
  for (const id of postIds) out.set(id, last ? { state: "not_flagged", analysisDate: last } : { state: "not_analysed" });
  if (!last || !postIds.length) return out;
  const ids = sql.join(postIds.map((id) => sql`${id}::uuid`), sql`, `);
  const rows = rowsOf<{ article_id: string; rule_key: string; analysis_date: string; review_status: string }>(
    await db.execute(sql`
      select article_id::text, rule_key, analysis_date::text, review_status from seo_recommendations
      where category = 'content_decay' and article_id in (${ids}) and implementation_status <> 'implemented'
        and ((review_status = 'pending' and analysis_date = ${last}::date) or review_status = 'approved')
      order by analysis_date desc`),
  );
  for (const r of rows) {
    if (out.get(r.article_id)?.state === "decaying") continue;
    out.set(r.article_id, { state: "decaying", method: r.rule_key === "content_decay.stl" ? "model" : "rule", analysisDate: String(r.analysis_date).slice(0, 10), reviewed: r.review_status === "approved" });
  }
  return out;
}

/** Everything Results shows about ROI, for its filtered rows. */
export async function roiView(rows: OutcomeRow[], groups: { sourcesOf: (r: OutcomeRow) => string[]; categoryOf: (r: OutcomeRow) => string }, db?: Db): Promise<RoiView> {
  const flags = await decayFlags(rows.map((r) => r.postId).filter((id): id is string => !!id), db);
  const byArticle: Record<string, ArticleRoi> = {};
  for (const r of rows) byArticle[r.calendarId] = articleRoi(r, (r.postId && flags.get(r.postId)) || { state: "not_analysed" });
  return {
    byArticle,
    totals: cohortRoi("all", Object.values(byArticle)),
    bySource: cohorts(rows, byArticle, groups.sourcesOf),
    byCategory: cohorts(rows, byArticle, (r) => [groups.categoryOf(r)]),
    byMonth: cohorts(rows, byArticle, (r) => [r.publishedAt.slice(0, 7)]).sort((a, b) => b.key.localeCompare(a.key)),
  };
}

// --- Words (Results page and its CSV export) ---------------------------------------------------------------------------

export const usd4 = (v: number) => `$${v.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: v < 1 ? 4 : 2 })}`;

/** Cost per click in words: the amount, or why there is none. */
export function costPerClickLabel(c: CostPerClick): string {
  return c.state === "value" ? usd4(c.usd) : c.state === "no_clicks" ? "no clicks yet" : c.state === "no_cost" ? "no AI cost recorded" : "not measured yet";
}

export function conversionsLabel(c: Conversions): string {
  return c.state === "value" ? c.n.toLocaleString("en-GB", { maximumFractionDigits: 0 }) : c.state === "no_ga4" ? "GA4 not connected" : "not measured yet";
}

export function decayLabel(d: DecayFlag): string {
  return d.state === "decaying" ? `Decaying (${d.method === "model" ? "decay model" : "28-day rule"}${d.reviewed ? ", approved, not yet acted on" : ""})` : d.state === "not_flagged" ? "No decay found" : "Not analysed yet";
}

/** The CSV cells for one article: a number column (blank when there is none) and a note column saying why. */
export function roiCsvCells(r: ArticleRoi): (string | number | null)[] {
  const cpc = (c: CostPerClick) => [c.state === "value" ? c.usd : null, c.state === "value" ? "" : costPerClickLabel(c)];
  const conv = (c: Conversions) => [c.state === "value" ? c.n : null, c.state === "value" ? "" : conversionsLabel(c)];
  return [r.costUsd, r.clicks28, r.clicks90, ...cpc(r.costPerClick28), ...cpc(r.costPerClick90), ...conv(r.conversions28), ...conv(r.conversions90), r.decay.state === "decaying" ? "decaying" : r.decay.state, r.decay.state === "decaying" ? r.decay.method : ""];
}
export const ROI_CSV_HEADER = ["total_cost_usd", "clicks_28d", "clicks_90d", "cost_per_click_28d_usd", "cost_per_click_28d_note", "cost_per_click_90d_usd", "cost_per_click_90d_note", "conversions_28d", "conversions_28d_note", "conversions_90d", "conversions_90d_note", "decay", "decay_method"] as const;

/** The cohort CSV (Results' "by cohort" export): one row per cohort. */
export const COHORT_CSV_HEADER = ["cohort", "key", "articles", "total_cost_usd", "measured_28d", "clicks_28d", "cost_per_click_28d_usd", "cost_per_click_28d_note", "measured_90d", "clicks_90d", "cost_per_click_90d_usd", "cost_per_click_90d_note", "conversions_28d", "conversions_90d", "decaying"] as const;
export function cohortCsvCells(kind: string, c: CohortRoi): (string | number | null)[] {
  const cpc = (x: CostPerClick) => [x.state === "value" ? x.usd : null, x.state === "value" ? "" : costPerClickLabel(x)];
  return [kind, c.key, c.articles, c.costUsd, c.measured28, c.clicks28, ...cpc(c.costPerClick28), c.measured90, c.clicks90, ...cpc(c.costPerClick90), c.conversions28, c.conversions90, c.decaying];
}
