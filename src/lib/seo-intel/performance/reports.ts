import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { rowsOf } from "@/db/rows";

/**
 * Read side of the performance intelligence reports (D-182): what seo_strategist_flow and content_performance_audit_flow
 * stored, for admin pages. The recommendations themselves are ordinary rows of the Recommendations list (origin
 * "crew"), reviewed there.
 */
export type ReportKind = "seo_strategy" | "content_performance";
export type ReportSummary = { id: string; kind: ReportKind; windowDays: number | null; runId: string | null; status: string; asOf: string | null; recommendations: number; createdAt: string };

const toSummary = (r: Record<string, unknown>): ReportSummary => ({
  id: String(r.id),
  kind: String(r.kind) as ReportKind,
  windowDays: r.window_days === null ? null : Number(r.window_days),
  runId: (r.run_id as string | null) ?? null,
  status: String(r.status),
  asOf: r.as_of ? String(r.as_of).slice(0, 10) : null,
  recommendations: Number(r.recommendations ?? 0),
  createdAt: new Date(String(r.created_at)).toISOString(),
});

export async function listPerformanceReports(f: { kind?: ReportKind; limit?: number; offset?: number } = {}): Promise<{ total: number; rows: ReportSummary[] }> {
  const db = await getDb();
  const limit = Math.max(1, Math.min(100, f.limit ?? 25));
  const offset = Math.max(0, f.offset ?? 0);
  const rows = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      select id, kind, window_days, run_id, status, as_of::text, recommendations, created_at, count(*) over ()::int as total
      from seo_performance_reports ${f.kind ? sql`where kind = ${f.kind}` : sql``}
      order by created_at desc limit ${limit} offset ${offset}`),
  );
  return { total: Number(rows[0]?.total ?? 0), rows: rows.map(toSummary) };
}

export async function getPerformanceReport(id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const db = await getDb();
  const [r] = rowsOf<Record<string, unknown>>(await db.execute(sql`select *, as_of::text as as_of from seo_performance_reports where id = ${id}`));
  if (!r) return null;
  const articles = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      select a.article_id::text, a.path, a.labels, a.metrics, a.deep, a.health, a.summary, a.findings, a.refresh_needed, p.title
      from seo_performance_articles a left join post p on p.id = a.article_id where a.report_id = ${id} order by a.deep desc, a.path`),
  );
  const recs = rowsOf<Record<string, unknown>>(await db.execute(sql`select id::text, category, rule_key, problem, review_status, implementation_status, priority_band, confidence from seo_recommendations where report_id = ${id} order by priority_score desc`));
  return {
    ...toSummary(r),
    periods: r.periods,
    freshness: r.freshness,
    summary: r.summary,
    analysis: r.analysis,
    check: r.check,
    usage: r.usage,
    articles: articles.map((a) => ({
      articleId: String(a.article_id),
      title: (a.title as string | null) ?? null,
      path: String(a.path),
      labels: (a.labels as string[] | null) ?? [],
      metrics: a.metrics,
      deep: Boolean(a.deep),
      health: (a.health as string | null) ?? null,
      summary: (a.summary as string | null) ?? null,
      findings: a.findings,
      refreshNeeded: (a.refresh_needed as boolean | null) ?? null,
    })),
    recommendationRows: recs.map((x) => ({ id: String(x.id), category: String(x.category), ruleKey: String(x.rule_key), problem: String(x.problem), reviewStatus: String(x.review_status), implementationStatus: String(x.implementation_status), band: String(x.priority_band), confidence: String(x.confidence) })),
  };
}
