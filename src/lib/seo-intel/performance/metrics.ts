import { sql } from "drizzle-orm";
import type { Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { auditArticle } from "../audit-article";
import { loadArticles, type Article } from "../data";
import { expectedCtr } from "../queries";
import { keywordMetricsSql } from "../keyword-metrics-sql";
import type { SeoSettings } from "../settings";
import { daysBetween } from "../sqlutil";
import { periodsFor } from "./freshness";

/**
 * Per-article performance for one window (7, 30, 60 or 90 days) and the window before it (D-182): what
 * content_performance_audit_flow analyses. Everything is read from synced data and the published posts; nothing is
 * estimated in place of a measurement.
 *
 * Every value says what it is (`basis`):
 *   actual    measured: Search Console clicks, impressions and average position, CTR computed from them, GA4 sessions
 *             and engagement, the CMS's dates. A page the synced data covers but that had no impressions or sessions
 *             is an actual 0 (Search Console and GA4 leave such pages out).
 *   estimate  not a measurement: the CTR yardstick for a position (rule), DataForSEO search volume and difficulty,
 *             query intent labels.
 *   missing   the source has no data for the period (not synced, not connected, or the article was not published yet).
 *             The value is null, never 0.
 *
 * The window ends on the latest day Search Console has data for (GA4's when Search Console has none), so Search
 * Console's 2–3 day lag never reads as a drop. Signals use the thresholds already in SEO settings (low CTR, decay,
 * striking distance), which are written for 28 days of data and scaled to the window's length.
 */
export const WINDOW_DAYS = [7, 30, 60, 90] as const;
export type WindowDays = (typeof WINDOW_DAYS)[number];
export type Basis = "actual" | "estimate" | "missing";
export type MetricSource = "gsc" | "ga4" | "cms" | "rule" | "dataforseo";
export type MetricValue = { value: number | null; previous: number | null; basis: Basis; source: MetricSource; unit: string; note?: string };
export type QueryRow = { query: string; clicks: number; impressions: number; ctr: number | null; position: number | null; intent: string | null; searchVolume: number | null; difficulty: number | null };
export type SignalKey = "high_impressions_low_ctr" | "decay" | "striking_distance" | "outdated_references" | "intent_hint" | "new_in_window";
export type Signal = { key: SignalKey; detail: string };
export type ArticleWindow = {
  articleId: string;
  path: string;
  url: string;
  title: string;
  seoTitle: string | null;
  description: string;
  category: string;
  publishedAt: string | null;
  updatedAt: string | null;
  metrics: Record<string, MetricValue>;
  queries: QueryRow[];
  signals: Signal[];
};
export type Coverage = { current: number; previous: number; days: number };
export type Distribution = { metric: string; n: number; p25: number | null; median: number | null; p75: number | null };
export type WindowData = {
  windowDays: WindowDays;
  asOf: string | null;
  periods: { current: [string, string]; previous: [string, string] } | null;
  coverage: { gsc: Coverage; ga4: Coverage } | null;
  site: Record<string, MetricValue>;
  distribution: Distribution[];
  articles: ArticleWindow[];
  thresholds: Record<string, number>;
};

const TOP_QUERIES = 10;
type Agg = { clicks: number; impressions: number; posImpr: number; impr4pos: number };
type Ga = { sessions: number; engaged: number; views: number; duration: number };

const num = (v: unknown): number => Number(v ?? 0);
const round = (v: number, d = 4) => Math.round(v * 10 ** d) / 10 ** d;

/** Map every URL Search Console or GA4 reports for an article (its canonical URL and the URL map's old ones) to it. */
async function urlIndex(db: Db, articles: Article[]): Promise<Map<string, string>> {
  const out = new Map(articles.map((a) => [a.url, a.id]));
  const ids = new Set(articles.map((a) => a.id));
  for (const r of rowsOf<{ url: string; article_id: string }>(await db.execute(sql`select url, article_id::text from seo_url_map where article_id is not null`))) {
    if (ids.has(r.article_id) && !out.has(r.url)) out.set(r.url, r.article_id);
  }
  return out;
}

async function gscByArticle(db: Db, range: [string, string], index: Map<string, string>): Promise<Map<string, Agg>> {
  const rows = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      select page, sum(clicks)::float8 as clicks, sum(impressions)::float8 as impressions,
        sum(position * impressions) filter (where position is not null)::float8 as pos_impr, sum(impressions) filter (where position is not null)::float8 as impr_pos
      from seo_gsc_page_daily where search_type = 'web' and date between ${range[0]} and ${range[1]} group by page`),
  );
  const out = new Map<string, Agg>();
  for (const r of rows) {
    const id = index.get(String(r.page));
    if (!id) continue;
    const a = out.get(id) ?? { clicks: 0, impressions: 0, posImpr: 0, impr4pos: 0 };
    a.clicks += num(r.clicks);
    a.impressions += num(r.impressions);
    a.posImpr += num(r.pos_impr);
    a.impr4pos += num(r.impr_pos);
    out.set(id, a);
  }
  return out;
}

async function ga4ByArticle(db: Db, range: [string, string], index: Map<string, string>): Promise<Map<string, Ga>> {
  const rows = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      select landing_page, sum(sessions)::float8 as sessions, sum(engaged_sessions)::float8 as engaged, sum(screen_page_views)::float8 as views, sum(user_engagement_duration)::float8 as duration
      from seo_ga4_page_daily where date between ${range[0]} and ${range[1]} group by landing_page`),
  );
  const out = new Map<string, Ga>();
  for (const r of rows) {
    const id = index.get(String(r.landing_page));
    if (!id) continue;
    const a = out.get(id) ?? { sessions: 0, engaged: 0, views: 0, duration: 0 };
    a.sessions += num(r.sessions);
    a.engaged += num(r.engaged);
    a.views += num(r.views);
    a.duration += num(r.duration);
    out.set(id, a);
  }
  return out;
}

async function coverage(db: Db, table: "gsc" | "ga4", range: [string, string]): Promise<number> {
  const q =
    table === "gsc"
      ? sql`select count(distinct date)::int as n from seo_gsc_daily_totals where search_type = 'web' and date between ${range[0]} and ${range[1]}`
      : sql`select count(distinct date)::int as n from seo_ga4_page_daily where date between ${range[0]} and ${range[1]}`;
  return num(rowsOf<{ n: number }>(await db.execute(q))[0]?.n);
}

function quantile(sorted: number[], q: number): number | null {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return round(sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo), 2);
}

export function distributionOf(articles: ArticleWindow[], metric: string): Distribution {
  const vals = articles
    .map((a) => a.metrics[metric])
    .filter((m): m is MetricValue => Boolean(m && m.basis === "actual" && m.value !== null))
    .map((m) => m.value!)
    .sort((x, y) => x - y);
  return { metric, n: vals.length, p25: quantile(vals, 0.25), median: quantile(vals, 0.5), p75: quantile(vals, 0.75) };
}

/** A value for a period the source covered on `covered` of `days` days (0 = missing). */
function measured(value: number | null, covered: number, days: number, label: string, period: [string, string]): { value: number | null; basis: Basis; note?: string } {
  if (covered === 0) return { value: null, basis: "missing", note: `no ${label} data for ${period[0]}..${period[1]}` };
  return { value, basis: "actual", ...(covered < days ? { note: `${label} covers ${covered} of ${days} days` } : {}) };
}

export async function windowData(db: Db, s: SeoSettings, windowDays: WindowDays, now = new Date()): Promise<WindowData> {
  const articles = await loadArticles(db);
  const t = s.thresholds;
  const scale = windowDays / 28;
  const thresholds = {
    lowCtrMinImpressions: round(t.lowCtrMinImpressions * scale, 1),
    lowCtrRatio: t.lowCtrRatio,
    decayMinClicks: round(t.decayMinClicks * scale, 1),
    decayDropRatio: t.decayDropRatio,
    strikingMinImpressions: round(t.strikingMinImpressions * scale, 1),
    strikingPositionMin: t.strikingPositionMin,
    strikingPositionMax: t.strikingPositionMax,
  };
  const [latest] = rowsOf<{ gsc: string | null; ga4: string | null }>(
    await db.execute(sql`select (select max(date)::text from seo_gsc_daily_totals where search_type = 'web') as gsc, (select max(date)::text from seo_ga4_page_daily) as ga4`),
  );
  const asOf = latest?.gsc ?? latest?.ga4 ?? null;
  if (!asOf) return { windowDays, asOf: null, periods: null, coverage: null, site: {}, distribution: [], articles: [], thresholds };
  const periods = periodsFor(asOf, windowDays);
  const { current: cur, previous: prev } = periods;
  const index = await urlIndex(db, articles);
  const [gCur, gPrev, aCur, aPrev, covGscCur, covGscPrev, covGaCur, covGaPrev] = await Promise.all([
    gscByArticle(db, cur, index),
    gscByArticle(db, prev, index),
    ga4ByArticle(db, cur, index),
    ga4ByArticle(db, prev, index),
    coverage(db, "gsc", cur),
    coverage(db, "gsc", prev),
    coverage(db, "ga4", cur),
    coverage(db, "ga4", prev),
  ]);

  // Queries per article (current window), with intent labels and DataForSEO estimates where they exist.
  const qRows = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      select page, query, sum(clicks)::float8 as clicks, sum(impressions)::float8 as impressions,
        sum(position * impressions) filter (where position is not null)::float8 as pos_impr, sum(impressions) filter (where position is not null)::float8 as impr_pos
      from seo_gsc_query_daily where search_type = 'web' and date between ${cur[0]} and ${cur[1]} group by page, query`),
  );
  const byArticleQuery = new Map<string, Map<string, Agg>>();
  for (const r of qRows) {
    const id = index.get(String(r.page));
    if (!id) continue;
    const m = byArticleQuery.get(id) ?? new Map<string, Agg>();
    const q = String(r.query);
    const a = m.get(q) ?? { clicks: 0, impressions: 0, posImpr: 0, impr4pos: 0 };
    a.clicks += num(r.clicks);
    a.impressions += num(r.impressions);
    a.posImpr += num(r.pos_impr);
    a.impr4pos += num(r.impr_pos);
    m.set(q, a);
    byArticleQuery.set(id, m);
  }
  const topQueries = new Map<string, [string, Agg][]>();
  for (const [id, m] of byArticleQuery) topQueries.set(id, [...m.entries()].sort((x, y) => y[1].impressions - x[1].impressions).slice(0, TOP_QUERIES));
  const allQueries = [...new Set([...topQueries.values()].flat().map(([q]) => q))];
  const intents = new Map<string, string>();
  const dfs = new Map<string, { volume: number | null; kd: number | null }>();
  if (allQueries.length) {
    const arr = `{${allQueries.map((q) => `"${q.replace(/["\\]/g, "\\$&")}"`).join(",")}}`;
    for (const r of rowsOf<{ query: string; intent: string }>(await db.execute(sql`select query, intent from seo_query_intents where query = any(${arr}::text[])`))) intents.set(r.query, r.intent);
    for (const r of rowsOf<{ query: string; search_volume: number | null; keyword_difficulty: number | null }>(await db.execute(sql`select query, search_volume, keyword_difficulty from ${keywordMetricsSql()} km where query = any(${arr}::text[])`))) {
      dfs.set(r.query, { volume: r.search_volume === null ? null : num(r.search_volume), kd: r.keyword_difficulty === null ? null : num(r.keyword_difficulty) });
    }
  }

  const knownPaths = new Set(articles.map((a) => a.path));
  const out: ArticleWindow[] = [];
  for (const a of articles) {
    const published = a.publishedAt ? a.publishedAt.toISOString().slice(0, 10) : null;
    const notYet = (end: string) => Boolean(published && published > end);
    const g = gCur.get(a.id) ?? { clicks: 0, impressions: 0, posImpr: 0, impr4pos: 0 };
    const gp = gPrev.get(a.id) ?? { clicks: 0, impressions: 0, posImpr: 0, impr4pos: 0 };
    const ga = aCur.get(a.id) ?? { sessions: 0, engaged: 0, views: 0, duration: 0 };
    const gap = aPrev.get(a.id) ?? { sessions: 0, engaged: 0, views: 0, duration: 0 };
    const metrics: Record<string, MetricValue> = {};
    const put = (name: string, source: MetricSource, unit: string, curV: number | null, prevV: number | null, covC: number, covP: number, label: string) => {
      const c = measured(curV, covC, windowDays, label, cur);
      const pm = measured(prevV, covP, windowDays, label, prev);
      // Published part-way through the previous window: its previous value covers only the days it was live.
      const partial = Boolean(published && published > prev[0] && published <= prev[1]);
      const p = notYet(prev[1]) ? { value: null, basis: "missing" as Basis, note: "not published in the previous window" } : partial && pm.basis === "actual" ? { ...pm, note: [pm.note, `published ${published}, so live for only part of it`].filter(Boolean).join("; ") } : pm;
      const notes = [c.note, p.note && `previous: ${p.note}`].filter(Boolean).join("; ");
      metrics[name] = { value: c.value, previous: p.value, basis: c.basis, source, unit, ...(notes ? { note: notes } : {}) };
    };
    const pos = (x: Agg) => (x.impr4pos > 0 ? round(x.posImpr / x.impr4pos, 2) : null);
    const ctr = (x: Agg) => (x.impressions > 0 ? round(x.clicks / x.impressions) : null);
    put("clicks", "gsc", "clicks", g.clicks, gp.clicks, covGscCur, covGscPrev, "Search Console");
    put("impressions", "gsc", "impressions", g.impressions, gp.impressions, covGscCur, covGscPrev, "Search Console");
    put("ctr", "gsc", "ratio", ctr(g), ctr(gp), covGscCur, covGscPrev, "Search Console");
    put("position", "gsc", "position", pos(g), pos(gp), covGscCur, covGscPrev, "Search Console");
    if (metrics.position!.basis === "actual" && metrics.position!.value === null) metrics.position = { ...metrics.position!, basis: "missing", note: "no impressions, so no average position" };
    if (metrics.ctr!.basis === "actual" && metrics.ctr!.value === null) metrics.ctr = { ...metrics.ctr!, basis: "missing", note: "no impressions, so no CTR" };
    put("sessions", "ga4", "sessions", ga.sessions, gap.sessions, covGaCur, covGaPrev, "GA4");
    put("engaged_sessions", "ga4", "sessions", ga.engaged, gap.engaged, covGaCur, covGaPrev, "GA4");
    put("engagement_rate", "ga4", "ratio", ga.sessions ? round(ga.engaged / ga.sessions) : null, gap.sessions ? round(gap.engaged / gap.sessions) : null, covGaCur, covGaPrev, "GA4");
    put("avg_engagement_seconds", "ga4", "seconds", ga.sessions ? round(ga.duration / ga.sessions, 1) : null, gap.sessions ? round(gap.duration / gap.sessions, 1) : null, covGaCur, covGaPrev, "GA4");
    put("views", "ga4", "views", ga.views, gap.views, covGaCur, covGaPrev, "GA4");
    for (const k of ["engagement_rate", "avg_engagement_seconds"]) if (metrics[k]!.basis === "actual" && metrics[k]!.value === null) metrics[k] = { ...metrics[k]!, basis: "missing", note: "no sessions in the window" };
    const position = metrics.position!.value;
    if (position !== null) metrics.expected_ctr = { value: expectedCtr(position), previous: null, basis: "estimate", source: "rule", unit: "ratio", note: "CTR yardstick for this average position (a rule of thumb, not a measurement)" };
    if (published) metrics.age_days = { value: Math.max(0, daysBetween(published, now.toISOString().slice(0, 10))), previous: null, basis: "actual", source: "cms", unit: "days" };

    const queries: QueryRow[] = (topQueries.get(a.id) ?? []).map(([q, x]) => ({ query: q, clicks: x.clicks, impressions: x.impressions, ctr: ctr(x), position: pos(x), intent: intents.get(q) ?? null, searchVolume: dfs.get(q)?.volume ?? null, difficulty: dfs.get(q)?.kd ?? null }));

    // Signals from the thresholds in SEO settings (scaled to the window), and from the content audit's own checks.
    const signals: Signal[] = [];
    const sameCoverage = covGscCur === windowDays && covGscPrev === windowDays && !notYet(prev[0]);
    if (published && published >= cur[0]) signals.push({ key: "new_in_window", detail: `published ${published}, inside the window: period comparisons do not apply` });
    if (g.impressions >= thresholds.lowCtrMinImpressions && position !== null && metrics.ctr!.value !== null && metrics.ctr!.value < expectedCtr(position) * t.lowCtrRatio) {
      signals.push({ key: "high_impressions_low_ctr", detail: `${g.impressions} impressions at average position ${position}, CTR ${metrics.ctr!.value} vs yardstick ${expectedCtr(position)} × ${t.lowCtrRatio}` });
    }
    if (sameCoverage && gp.clicks >= thresholds.decayMinClicks && gp.clicks > 0 && (gp.clicks - g.clicks) / gp.clicks >= t.decayDropRatio) {
      signals.push({ key: "decay", detail: `clicks ${gp.clicks} → ${g.clicks} (−${round(((gp.clicks - g.clicks) / gp.clicks) * 100, 1)}%), at or past the decay threshold of ${t.decayDropRatio * 100}%` });
    }
    if (position !== null && position >= t.strikingPositionMin && position <= t.strikingPositionMax && g.impressions >= thresholds.strikingMinImpressions) {
      signals.push({ key: "striking_distance", detail: `average position ${position} with ${g.impressions} impressions` });
    }
    const audit = auditArticle(a, { knownPaths, now, topQueries: queries.map((q) => q.query) });
    for (const f of audit.findings) {
      if (f.check === "outdated_tech") signals.push({ key: "outdated_references", detail: f.message });
      if (f.check === "intent_match") signals.push({ key: "intent_hint", detail: f.message });
    }
    out.push({
      articleId: a.id,
      path: a.path,
      url: a.url,
      title: a.title,
      seoTitle: a.seoTitle,
      description: (a.seoDescription || a.description).slice(0, 300),
      category: a.category,
      publishedAt: a.publishedAt ? a.publishedAt.toISOString() : null,
      updatedAt: a.updatedAt ? a.updatedAt.toISOString() : null,
      metrics,
      queries,
      signals,
    });
  }

  // Site totals: Search Console's own daily totals and GA4 summed over every landing page.
  const [st] = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      select (select sum(clicks)::float8 from seo_gsc_daily_totals where search_type = 'web' and date between ${cur[0]} and ${cur[1]}) as c_clicks,
        (select sum(impressions)::float8 from seo_gsc_daily_totals where search_type = 'web' and date between ${cur[0]} and ${cur[1]}) as c_impr,
        (select sum(clicks)::float8 from seo_gsc_daily_totals where search_type = 'web' and date between ${prev[0]} and ${prev[1]}) as p_clicks,
        (select sum(impressions)::float8 from seo_gsc_daily_totals where search_type = 'web' and date between ${prev[0]} and ${prev[1]}) as p_impr,
        (select sum(sessions)::float8 from seo_ga4_page_daily where date between ${cur[0]} and ${cur[1]}) as c_sessions,
        (select sum(sessions)::float8 from seo_ga4_page_daily where date between ${prev[0]} and ${prev[1]}) as p_sessions`),
  );
  const site: Record<string, MetricValue> = {};
  const siteMetric = (name: string, source: MetricSource, unit: string, c: unknown, p: unknown, covC: number, covP: number, label: string) => {
    const cc = measured(c === null ? 0 : num(c), covC, windowDays, label, cur);
    const pp = measured(p === null ? 0 : num(p), covP, windowDays, label, prev);
    const notes = [cc.note, pp.note && `previous: ${pp.note}`].filter(Boolean).join("; ");
    site[name] = { value: cc.value, previous: pp.value, basis: cc.basis, source, unit, ...(notes ? { note: notes } : {}) };
  };
  siteMetric("clicks", "gsc", "clicks", st?.c_clicks ?? null, st?.p_clicks ?? null, covGscCur, covGscPrev, "Search Console");
  siteMetric("impressions", "gsc", "impressions", st?.c_impr ?? null, st?.p_impr ?? null, covGscCur, covGscPrev, "Search Console");
  siteMetric("sessions", "ga4", "sessions", st?.c_sessions ?? null, st?.p_sessions ?? null, covGaCur, covGaPrev, "GA4");

  return {
    windowDays,
    asOf,
    periods,
    coverage: { gsc: { current: covGscCur, previous: covGscPrev, days: windowDays }, ga4: { current: covGaCur, previous: covGaPrev, days: windowDays } },
    site,
    distribution: ["clicks", "impressions", "ctr", "sessions", "engagement_rate"].map((m) => distributionOf(out, m)),
    articles: out,
    thresholds,
  };
}
