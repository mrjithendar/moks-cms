import { sql } from "drizzle-orm";
import type { Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { loadAnalysisData } from "../data";
import { runRules, type Candidate, type Evidence } from "../rules";
import { inMarketSql, keywordMetricsSql } from "../keyword-metrics-sql";
import { scoreOf } from "../scoring";
import type { SeoSettings } from "../settings";
import type { Basis, MetricSource } from "./metrics";

/**
 * What seo_strategist_flow's SEO Strategist reads (D-182): a set of numbered facts, each with the numbers it rests on
 * and what each number is (actual, estimate, missing), built from data the site already has:
 *
 *   site        Search Console clicks and impressions and GA4 sessions, latest 28 days with data vs the 28 before
 *   rule        the existing recommendation rules on the same data (rules.ts): low CTR (metadata), striking distance
 *               (keyword opportunities), decay (declining visibility), content gaps, internal links, outdated
 *               references, stale cornerstones. Reused, not re-implemented
 *   query       the top queries by impressions with their change, average position, live Google rank (DataForSEO),
 *               search volume and difficulty (DataForSEO, estimates), intent label and cluster
 *   cluster     query clusters (the keyword refresh job's clusters) with their demand and how many articles rank
 *   cannibal    queries where two or more of the site's articles get impressions
 *
 * The strategist must cite facts by id; seo_strategist_flow drops anything it says that no fact supports. The data
 * is capped (the strongest items of each kind) so the prompt stays bounded.
 */
export type MetricFact = { name: string; value: number | null; previous: number | null; unit: string; basis: Basis; source: MetricSource; period: string; note?: string };
export type FactKind = "site" | "rule" | "query" | "cluster" | "cannibal";
export type Fact = { id: string; kind: FactKind; subject: string; text: string; path: string | null; query: string | null; articleId: string | null; metrics: MetricFact[] };
export type StrategyData = {
  asOf: string | null;
  periods: { current: [string, string]; previous: [string, string] } | null;
  facts: Fact[];
  articles: { id: string; path: string; title: string; category: string; publishedAt: string | null; clicks: number | null; impressions: number | null }[];
  counts: Record<string, number>;
};

const PER_RULE_CATEGORY = 12;
const TOP_QUERIES = 40;
const TOP_CLUSTERS = 15;
const TOP_CANNIBAL = 12;

const range = (r: [string, string]) => `${r[0]}..${r[1]}`;
const num = (v: unknown) => Number(v ?? 0);
const r4 = (v: number) => Math.round(v * 10_000) / 10_000;

/** Evidence source → what the number is. */
export function basisOf(source: string): Basis {
  return source === "gsc" || source === "ga4" || source === "cms" || source === "crawl" ? "actual" : "estimate";
}

function evidenceToMetrics(e: Evidence[]): MetricFact[] {
  return e.map((x) => ({
    name: x.metric,
    value: x.value,
    previous: null,
    unit: "",
    basis: x.basis ?? (x.value === null && !x.valueText ? "missing" : basisOf(x.source)),
    source: (["gsc", "ga4", "cms", "dataforseo"].includes(x.source) ? x.source : "rule") as MetricSource,
    period: x.period,
    ...(x.valueText ? { note: x.valueText.slice(0, 200) } : {}),
  }));
}

export async function strategyData(db: Db, s: SeoSettings, now = new Date()): Promise<StrategyData> {
  const market = { locationCode: s.dataforseo.locationCode, languageCode: s.dataforseo.languageCode }; // D-364: one market only
  const d = await loadAnalysisData(db);
  const facts: Fact[] = [];
  const next = () => `F${facts.length + 1}`;
  const pathOf = (url: string | null) => {
    if (!url) return null;
    const a = d.articleByUrl.get(url);
    if (a) return a.path;
    try {
      return new URL(url).pathname;
    } catch {
      return null;
    }
  };
  const articles = d.articles.map((a) => {
    const m = d.pages.get(a.url);
    return { id: a.id, path: a.path, title: a.title, category: a.category, publishedAt: a.publishedAt ? a.publishedAt.toISOString().slice(0, 10) : null, clicks: m ? m.cur.clicks : d.periods ? 0 : null, impressions: m ? m.cur.impressions : d.periods ? 0 : null };
  });
  if (!d.periods || !d.asOf) return { asOf: null, periods: null, facts, articles, counts: {} };
  const cur = d.periods.cur;
  const prev = d.periods.prev;

  // Site totals.
  const [st] = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      select (select sum(clicks)::float8 from seo_gsc_daily_totals where search_type = 'web' and date between ${cur[0]} and ${cur[1]}) as c_clicks,
        (select sum(impressions)::float8 from seo_gsc_daily_totals where search_type = 'web' and date between ${cur[0]} and ${cur[1]}) as c_impr,
        (select sum(clicks)::float8 from seo_gsc_daily_totals where search_type = 'web' and date between ${prev[0]} and ${prev[1]}) as p_clicks,
        (select sum(impressions)::float8 from seo_gsc_daily_totals where search_type = 'web' and date between ${prev[0]} and ${prev[1]}) as p_impr,
        (select count(distinct date)::int from seo_gsc_daily_totals where search_type = 'web' and date between ${prev[0]} and ${prev[1]}) as gsc_cov_p,
        (select count(distinct date)::int from seo_ga4_page_daily where date between ${cur[0]} and ${cur[1]}) as ga_cov_c,
        (select count(distinct date)::int from seo_ga4_page_daily where date between ${prev[0]} and ${prev[1]}) as ga_cov_p,
        (select sum(sessions)::float8 from seo_ga4_page_daily where date between ${cur[0]} and ${cur[1]}) as c_sessions,
        (select sum(sessions)::float8 from seo_ga4_page_daily where date between ${prev[0]} and ${prev[1]}) as p_sessions`),
  );
  const gaMissing = num(st?.ga_cov_c) === 0;
  // Search Console not synced for the previous period: its previous values are missing, not 0.
  const prevMissing = num(st?.gsc_cov_p) === 0;
  const prevOf = (v: unknown): { previous: number | null; note?: string } => (prevMissing ? { previous: null, note: `no Search Console data for ${range(prev)}` } : { previous: v === null || v === undefined ? 0 : num(v) });
  facts.push({
    id: next(),
    kind: "site",
    subject: "site",
    text: `Whole site, ${range(cur)} vs ${range(prev)}`,
    path: null,
    query: null,
    articleId: null,
    metrics: [
      { name: "clicks", value: num(st?.c_clicks), ...prevOf(st?.p_clicks), unit: "clicks", basis: "actual", source: "gsc", period: range(cur) },
      { name: "impressions", value: num(st?.c_impr), ...prevOf(st?.p_impr), unit: "impressions", basis: "actual", source: "gsc", period: range(cur) },
      gaMissing
        ? { name: "sessions", value: null, previous: null, unit: "sessions", basis: "missing", source: "ga4", period: range(cur), note: "no GA4 data for this period" }
        : { name: "sessions", value: num(st?.c_sessions), previous: num(st?.ga_cov_p) === 0 ? null : num(st?.p_sessions), unit: "sessions", basis: "actual", source: "ga4", period: range(cur), ...(num(st?.ga_cov_p) === 0 ? { note: "no GA4 data for the previous period" } : {}) },
    ],
  });

  // The existing rules: the strongest candidates of each category.
  const { candidates } = runRules(d, s, now);
  const bands = { high: s.thresholds.bandHigh, medium: s.thresholds.bandMedium };
  const byCat = new Map<string, { c: Candidate; score: number }[]>();
  for (const c of candidates) {
    const list = byCat.get(c.category) ?? [];
    list.push({ c, score: scoreOf(c.inputs, s.weights, bands).score });
    byCat.set(c.category, list);
  }
  const counts: Record<string, number> = {};
  for (const [cat, list] of byCat) {
    counts[cat] = list.length;
    for (const { c } of list.sort((x, y) => y.score - x.score).slice(0, PER_RULE_CATEGORY)) {
      facts.push({ id: next(), kind: "rule", subject: cat, text: c.problem.slice(0, 500), path: pathOf(c.url), query: c.query, articleId: c.articleId, metrics: evidenceToMetrics(c.evidence) });
    }
  }

  // Top queries site-wide, with their previous-period numbers and the estimates that exist for them.
  const q = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      with c as (
        select query, sum(clicks)::float8 as clicks, sum(impressions)::float8 as impressions,
          sum(position * impressions) filter (where position is not null) / nullif(sum(impressions) filter (where position is not null), 0) as position,
          count(distinct page)::int as pages
        from seo_gsc_query_daily where search_type = 'web' and date between ${cur[0]} and ${cur[1]} group by query
      ), p as (
        select query, sum(clicks)::float8 as clicks, sum(impressions)::float8 as impressions
        from seo_gsc_query_daily where search_type = 'web' and date between ${prev[0]} and ${prev[1]} group by query
      )
      select c.query, c.clicks, c.impressions, c.position, c.pages, p.clicks as p_clicks, p.impressions as p_impr,
        k.search_volume, k.keyword_difficulty, k.cpc, coalesce(k.main_intent, i.intent) as intent, coalesce(ml.cluster_label, qc.parent_topic) as cluster,
        (select r.position from seo_serp_ranks r where r.query = c.query and r.device = 'desktop' and ${inMarketSql("r", market)} order by r.checked_on desc limit 1) as live_rank,
        (select r.checked_on::text from seo_serp_ranks r where r.query = c.query and r.device = 'desktop' and ${inMarketSql("r", market)} order by r.checked_on desc limit 1) as live_on
      from c left join p on p.query = c.query left join ${keywordMetricsSql(market)} k on k.query = c.query left join seo_query_intents i on i.query = c.query
        left join seo_ml_query_clusters ml on ml.query = c.query left join seo_query_clusters qc on qc.query = c.query
      order by c.impressions desc limit ${TOP_QUERIES}`),
  );
  for (const r of q) {
    const clicks = num(r.clicks);
    const impressions = num(r.impressions);
    const metrics: MetricFact[] = [
      { name: "clicks", value: clicks, ...prevOf(r.p_clicks), unit: "clicks", basis: "actual", source: "gsc", period: range(cur) },
      { name: "impressions", value: impressions, ...prevOf(r.p_impr), unit: "impressions", basis: "actual", source: "gsc", period: range(cur) },
      { name: "ctr", value: impressions ? r4(clicks / impressions) : null, previous: null, unit: "ratio", basis: impressions ? "actual" : "missing", source: "gsc", period: range(cur) },
      { name: "position", value: r.position === null ? null : Math.round(num(r.position) * 10) / 10, previous: null, unit: "position", basis: r.position === null ? "missing" : "actual", source: "gsc", period: range(cur) },
      { name: "ranking_pages", value: num(r.pages), previous: null, unit: "pages", basis: "actual", source: "gsc", period: range(cur) },
    ];
    metrics.push(
      r.live_rank === undefined || r.live_on === null
        ? { name: "live_google_rank", value: null, previous: null, unit: "position", basis: "missing", source: "dataforseo", period: "latest", note: "not a tracked keyword" }
        : { name: "live_google_rank", value: r.live_rank === null ? null : num(r.live_rank), previous: null, unit: "position", basis: "actual", source: "dataforseo", period: String(r.live_on), ...(r.live_rank === null ? { note: "not in the checked results" } : {}) },
    );
    metrics.push(
      r.search_volume === null || r.search_volume === undefined
        ? { name: "search_volume", value: null, previous: null, unit: "searches/month", basis: "missing", source: "dataforseo", period: "monthly", note: "no DataForSEO data" }
        : { name: "search_volume", value: num(r.search_volume), previous: null, unit: "searches/month", basis: "estimate", source: "dataforseo", period: "monthly" },
    );
    if (r.keyword_difficulty !== null && r.keyword_difficulty !== undefined) metrics.push({ name: "keyword_difficulty", value: num(r.keyword_difficulty), previous: null, unit: "0-100", basis: "estimate", source: "dataforseo", period: "latest" });
    if (r.cpc !== null && r.cpc !== undefined) metrics.push({ name: "cpc_usd", value: num(r.cpc), previous: null, unit: "USD", basis: "estimate", source: "dataforseo", period: "latest" });
    const label = [r.intent ? `intent ${r.intent} (estimate)` : null, r.cluster ? `cluster "${r.cluster}"` : null].filter(Boolean).join(", ");
    facts.push({ id: next(), kind: "query", subject: String(r.query), text: `Query "${r.query}"${label ? `: ${label}` : ""}`, path: null, query: String(r.query), articleId: null, metrics });
  }

  // Clusters: demand per cluster and how many of the site's articles get impressions for it.
  const cl = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      with q as (
        select g.query, g.page, sum(g.clicks)::float8 as clicks, sum(g.impressions)::float8 as impressions
        from seo_gsc_query_daily g where g.search_type = 'web' and g.date between ${cur[0]} and ${cur[1]} group by g.query, g.page
      )
      select coalesce(ml.cluster_label, qc.parent_topic) as cluster, count(distinct q.query)::int as queries, sum(q.clicks)::float8 as clicks,
        sum(q.impressions)::float8 as impressions, count(distinct q.page)::int as pages
      from q left join seo_ml_query_clusters ml on ml.query = q.query left join seo_query_clusters qc on qc.query = q.query
      where coalesce(ml.cluster_label, qc.parent_topic) is not null
      group by 1 order by sum(q.impressions) desc limit ${TOP_CLUSTERS}`),
  );
  for (const r of cl) {
    facts.push({
      id: next(),
      kind: "cluster",
      subject: String(r.cluster),
      text: `Query cluster "${r.cluster}" (grouping by the keyword refresh job, a model output)`,
      path: null,
      query: null,
      articleId: null,
      metrics: [
        { name: "queries", value: num(r.queries), previous: null, unit: "queries", basis: "actual", source: "gsc", period: range(cur) },
        { name: "clicks", value: num(r.clicks), previous: null, unit: "clicks", basis: "actual", source: "gsc", period: range(cur) },
        { name: "impressions", value: num(r.impressions), previous: null, unit: "impressions", basis: "actual", source: "gsc", period: range(cur) },
        { name: "pages_with_impressions", value: num(r.pages), previous: null, unit: "pages", basis: "actual", source: "gsc", period: range(cur) },
      ],
    });
  }

  // Cannibalization: queries two or more of the site's articles get impressions for.
  const byQuery = new Map<string, { page: string; clicks: number; impressions: number; position: number | null }[]>();
  for (const r of d.pageQuery) {
    if (!d.articleByUrl.has(r.page) || r.impressions <= 0) continue;
    const list = byQuery.get(r.query) ?? [];
    list.push(r);
    byQuery.set(r.query, list);
  }
  const shared = [...byQuery.entries()].filter(([, l]) => l.length >= 2).sort((x, y) => y[1].reduce((a, b) => a + b.impressions, 0) - x[1].reduce((a, b) => a + b.impressions, 0));
  counts.cannibalization = shared.length;
  for (const [query, list] of shared.slice(0, TOP_CANNIBAL)) {
    const pages = list.sort((x, y) => y.impressions - x.impressions).slice(0, 4);
    facts.push({
      id: next(),
      kind: "cannibal",
      subject: query,
      text: `"${query}": ${list.length} of the site's articles get impressions (${pages.map((p) => d.articleByUrl.get(p.page)!.path).join(", ")})`,
      path: d.articleByUrl.get(pages[0]!.page)!.path,
      query,
      articleId: d.articleByUrl.get(pages[0]!.page)!.id,
      metrics: pages.flatMap((p) => {
        const path = d.articleByUrl.get(p.page)!.path;
        return [
          { name: `impressions ${path}`, value: p.impressions, previous: null, unit: "impressions", basis: "actual" as Basis, source: "gsc" as MetricSource, period: range(cur) },
          { name: `clicks ${path}`, value: p.clicks, previous: null, unit: "clicks", basis: "actual" as Basis, source: "gsc" as MetricSource, period: range(cur) },
          { name: `position ${path}`, value: p.position === null ? null : Math.round(p.position * 10) / 10, previous: null, unit: "position", basis: (p.position === null ? "missing" : "actual") as Basis, source: "gsc" as MetricSource, period: range(cur) },
        ];
      }),
    });
  }
  return { asOf: d.asOf, periods: { current: cur, previous: prev }, facts, articles, counts };
}
