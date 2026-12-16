import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { rowsOf } from "@/db/rows";
import { getSeoSettings } from "./settings";
import { addDays } from "./sqlutil";

/**
 * Phase 14 (D-359): topic cluster coverage. For each query cluster the keywords refresh made (seo_query_clusters),
 * how much of its Search Console demand already lands on a page in the top 10, how many of the site's pages and
 * articles serve it, whether a Calendar item is already planned for it, and the editorial action that follows.
 *
 * Only measured data: Search Console's own impressions and positions over the last `days` days to its latest synced
 * day. A cluster is judged only with at least the content-gap minimum of impressions (Scoring & rules) and
 * MIN_QUERIES queries, so a thin cluster never produces an action. The action is a suggestion: adding the topic goes
 * through the Calendar's own validation, like any topic added by hand.
 */

/** A query counts as covered when its impression-weighted position over the window is on page one. */
export const COVERED_POSITION = 10;
/** The fewest queries a cluster needs before its coverage is judged. */
export const MIN_QUERIES = 3;
/** Below this share of the cluster's impressions on page one, the topic has no page that answers it. */
export const PLAN_ARTICLE_BELOW = 0.2;
/** At or above this share, the topic is covered. */
export const COVERED_AT = 0.6;

export type CoverageAction = "plan_article" | "plan_supporting" | "planned" | "covered";

export const COVERAGE_ACTION_LABEL: Record<CoverageAction, string> = {
  plan_article: "Plan an article",
  plan_supporting: "Plan a supporting article",
  planned: "Planned",
  covered: "Covered",
};

/** The action a cluster's coverage leads to (pure). */
export function coverageAction(c: { coveredShare: number; planned: number; uncovered: string[] }): { action: CoverageAction; reason: string } {
  const pct = `${Math.round(c.coveredShare * 100)}%`;
  if (c.planned > 0) return { action: "planned", reason: `${c.planned} Calendar ${c.planned === 1 ? "item is" : "items are"} already planned for this topic.` };
  if (c.coveredShare >= COVERED_AT) return { action: "covered", reason: `${pct} of its impressions already reach a page in the top ${COVERED_POSITION}.` };
  const head = c.uncovered[0];
  if (c.coveredShare < PLAN_ARTICLE_BELOW) {
    return { action: "plan_article", reason: `Only ${pct} of its impressions reach a page in the top ${COVERED_POSITION}: no page answers this topic yet${head ? `, starting with "${head}"` : ""}.` };
  }
  return { action: "plan_supporting", reason: `${pct} of its impressions reach the top ${COVERED_POSITION}; the queries that do not${head ? `, such as "${head}",` : ""} could have a supporting article linked to the main one.` };
}

export type CoverageRow = {
  clusterId: number;
  parentTopic: string;
  queries: number;
  coveredQueries: number;
  impressions: number;
  clicks: number;
  /** Share (0–1) of the cluster's impressions on queries whose position is in the top COVERED_POSITION. */
  coveredShare: number;
  /** Distinct pages of the site that showed for the cluster's queries, and how many of them are articles. */
  pages: number;
  articles: number;
  /** Open Calendar items (not published, not dropped, not in the trash) whose cluster or primary keyword is this topic. */
  planned: number;
  /** Up to five of the cluster's queries not on page one, most impressions first. */
  uncovered: string[];
  action: CoverageAction;
  reason: string;
};

export type CoveragePage = { asOf: string | null; period: { start: string; end: string } | null; minImpressions: number; total: number; rows: CoverageRow[] };

const textList = (v: unknown): string[] => {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v === "string" && v.startsWith("[")) return (JSON.parse(v) as unknown[]).map(String);
  return [];
};

/**
 * One page of topic coverage, the clusters with the most impressions not yet on page one first. Sorting and paging
 * are done in SQL; `total` counts every cluster with enough data.
 */
export async function topicCoveragePage(p: { days?: number; limit?: number; offset?: number } = {}): Promise<CoveragePage> {
  const days = Math.min(Math.max(Math.trunc(p.days ?? 90), 7), 480);
  const limit = Math.min(Math.max(Math.trunc(p.limit ?? 10), 1), 100);
  const offset = Math.max(Math.trunc(p.offset ?? 0), 0);
  const db = await getDb();
  const s = await getSeoSettings();
  const minImpressions = s.thresholds.gapMinImpressions;
  const [last] = rowsOf<{ d: string | null }>(await db.execute(sql`select max(date)::text as d from seo_gsc_query_daily where search_type = 'web'`));
  const asOf = last?.d ?? null;
  if (!asOf) return { asOf: null, period: null, minImpressions, total: 0, rows: [] };
  const start = addDays(asOf, -(days - 1));
  const rows = rowsOf<{ cluster_id: number; parent_topic: string; queries: number; covered_queries: number; impressions: number; clicks: number; covered_impressions: number; uncovered: unknown; pages: number; articles: number; planned: number; total_rows: number }>(
    await db.execute(sql`
      with q as (
        select d.query, sum(d.impressions)::float8 as impressions, sum(d.clicks)::float8 as clicks,
          sum(d.position * d.impressions) filter (where d.position is not null) / nullif(sum(d.impressions) filter (where d.position is not null), 0) as position
        from seo_gsc_query_daily d where d.search_type = 'web' and d.date between ${start} and ${asOf} group by d.query),
      g as (
        select c.cluster_id, c.parent_topic, count(*)::int as queries, count(*) filter (where q.position <= ${COVERED_POSITION})::int as covered_queries,
          sum(q.impressions)::float8 as impressions, sum(q.clicks)::float8 as clicks,
          coalesce(sum(q.impressions) filter (where q.position <= ${COVERED_POSITION}), 0)::float8 as covered_impressions,
          (array_agg(q.query order by q.impressions desc, q.query asc) filter (where q.position is null or q.position > ${COVERED_POSITION}))[1:5] as uncovered
        from q join seo_query_clusters c on c.query = q.query
        where not exists (select 1 from seo_keyword_ignores i where i.query = q.query)
        group by c.cluster_id, c.parent_topic
        having sum(q.impressions) >= ${minImpressions} and count(*) >= ${MIN_QUERIES}),
      paged as (
        select g.*, count(*) over () as total_rows from g
        order by g.impressions - g.covered_impressions desc, g.cluster_id asc limit ${limit} offset ${offset})
      select paged.cluster_id, paged.parent_topic, paged.queries, paged.covered_queries, paged.impressions, paged.clicks, paged.covered_impressions,
        to_jsonb(paged.uncovered) as uncovered, paged.total_rows, pg.pages, pg.articles, pl.planned
      from paged
      left join lateral (
        select count(distinct d.page)::int as pages, count(distinct m.article_id)::int as articles
        from seo_gsc_query_daily d
        join seo_query_clusters c2 on c2.query = d.query and c2.cluster_id = paged.cluster_id and c2.parent_topic = paged.parent_topic
        left join seo_url_map m on m.url = d.page
        where d.search_type = 'web' and d.date between ${start} and ${asOf} and d.impressions > 0) pg on true
      left join lateral (
        select count(*)::int as planned from seo_editorial_calendar e
        where e.status not in ('dropped', 'published') and e.published_at is null and e.trashed_at is null
          and (lower(e.cluster) = lower(paged.parent_topic)
            or lower(e.brief->>'primaryKeyword') in (select lower(c3.query) from seo_query_clusters c3 where c3.cluster_id = paged.cluster_id and c3.parent_topic = paged.parent_topic))) pl on true
      order by paged.impressions - paged.covered_impressions desc, paged.cluster_id asc`),
  );
  return {
    asOf,
    period: { start, end: asOf },
    minImpressions,
    total: Number(rows[0]?.total_rows ?? 0),
    rows: rows.map((r): CoverageRow => {
      const impressions = Number(r.impressions);
      const coveredShare = impressions > 0 ? Number(r.covered_impressions) / impressions : 0;
      const uncovered = textList(r.uncovered).filter(Boolean);
      const planned = Number(r.planned ?? 0);
      return {
        clusterId: Number(r.cluster_id),
        parentTopic: r.parent_topic,
        queries: Number(r.queries),
        coveredQueries: Number(r.covered_queries),
        impressions,
        clicks: Number(r.clicks),
        coveredShare,
        pages: Number(r.pages ?? 0),
        articles: Number(r.articles ?? 0),
        planned,
        uncovered,
        ...coverageAction({ coveredShare, planned, uncovered }),
      };
    }),
  };
}
