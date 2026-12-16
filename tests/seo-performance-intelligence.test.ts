import { sql } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [] }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }), usePathname: () => "/admin/recommendations", redirect: () => {}, notFound: () => {} }));
vi.mock("@/lib/session", () => {
  const admin = { id: "admin", role: "admin", label: "admin@example.com" };
  return { getSessionUser: async () => admin, requireRole: async () => admin, requireUser: async () => admin };
});

const { windowData } = await import("@/lib/seo-intel/performance/metrics");
const { dataFreshness, periodsFor } = await import("@/lib/seo-intel/performance/freshness");
const { strategyData } = await import("@/lib/seo-intel/performance/strategy");
const cb = await import("@/lib/seo-intel/performance/callbacks");
const { listPerformanceReports, getPerformanceReport } = await import("@/lib/seo-intel/performance/reports");
const { DEFAULT_SEO_SETTINGS } = await import("@/lib/seo-intel/settings");
const { storeCandidate, updateRecommendation, listRecommendations } = await import("@/lib/seo-intel/recommendations");
const { eligibleRecommendations } = await import("@/lib/seo-intel/drafts");
const { siteOrigin } = await import("@/lib/seo-intel/urls");

/**
 * Phase 9 (D-182): the web app's side of seo_strategist_flow and content_performance_audit_flow. Measurements come from
 * synced Search Console / GA4 rows and the published posts; every number says whether it is actual, an estimate or
 * missing (null, never 0); the stores write reports and pending recommendations only, and a crew recommendation feeds
 * no draft until a person approves it.
 */
const S = DEFAULT_SEO_SETTINGS;
const NOW = new Date("2026-12-06T12:00:00Z");
const ORIGIN = siteOrigin().origin;
const url = (slug: string) => `${ORIGIN}/blog/${slug}`;
const QUERY = "cert-manager troubleshooting";
let db: Db;
const ids: Record<string, string> = {};

async function post(slug: string, publishedAt: string, status = "published") {
  const [p] = await db
    .insert(schema.post)
    .values({ collection: "blog", slug, title: `Article ${slug}`, description: "A description of the article for readers.", body: "## Intro\n\nText.", category: "kubernetes", tags: [], contentType: "tutorial", status, publishedAt: new Date(publishedAt), authorId: "admin" })
    .returning();
  ids[slug] = p!.id;
  return p!.id;
}

function days(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
  return out;
}

type Row = { slug: string; clicks: number; impressions: number; position: number; query: string };
/** One day of Search Console: the site total and each page's (and its query's) numbers. */
async function gscDay(day: string, rows: Row[]) {
  const clicks = rows.reduce((a, r) => a + r.clicks, 0);
  const impressions = rows.reduce((a, r) => a + r.impressions, 0);
  await db.execute(sql`insert into seo_gsc_daily_totals (date, search_type, clicks, impressions, ctr, position) values (${day}, 'web', ${clicks}, ${impressions}, 0.02, 8)`);
  for (const r of rows) {
    await db.execute(sql`insert into seo_gsc_page_daily (date, page, search_type, device, country, clicks, impressions, ctr, position) values (${day}, ${url(r.slug)}, 'web', 'DESKTOP', 'ind', ${r.clicks}, ${r.impressions}, ${r.clicks / r.impressions}, ${r.position})`);
    await db.execute(sql`insert into seo_gsc_query_daily (date, page, query, search_type, device, country, clicks, impressions, ctr, position) values (${day}, ${url(r.slug)}, ${r.query}, 'web', 'DESKTOP', 'ind', ${r.clicks}, ${r.impressions}, ${r.clicks / r.impressions}, ${r.position})`);
  }
}

/**
 * Fourteen days of Search Console, 2026-11-21..2026-12-04 (a 7-day window and the 7 days before):
 *   cert   published long ago; 20 clicks/day before 2026-11-28, 5 after, 400 impressions/day; position 4 → 6
 *   fresh  published 2026-11-30, inside the current window
 *   part   published 2026-11-24, part-way through the previous window; shares cert's query (cannibalization)
 * No GA4 at all.
 */
async function seedSearchConsole() {
  for (const day of days("2026-11-21", "2026-12-04")) {
    const before = day <= "2026-11-27";
    const rows: Row[] = [{ slug: "cert", clicks: before ? 20 : 5, impressions: 400, position: before ? 4 : 6, query: QUERY }];
    if (day >= "2026-11-30") rows.push({ slug: "fresh", clicks: 3, impressions: 60, position: 9, query: "fresh query" });
    if (day >= "2026-11-24") rows.push({ slug: "part", clicks: 2, impressions: 40, position: 12, query: QUERY });
    await gscDay(day, rows);
  }
}

beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
  await post("cert", "2025-03-01T09:00:00Z");
  await post("fresh", "2026-11-30T09:00:00Z");
  await post("part", "2026-11-24T09:00:00Z");
  await post("unpublished", "2026-11-01T09:00:00Z", "draft");
});
afterEach(() => setDbForTests(undefined));

describe("window metrics (content_performance_audit_flow's data)", () => {
  it("measures each article over the window and the one before, keeps missing data empty and estimates apart", async () => {
    await seedSearchConsole();
    const w = await windowData(db, S, 7, NOW);
    expect(w.asOf).toBe("2026-12-04"); // the latest Search Console day, not today: the sync lag never reads as a drop
    expect(w.periods).toEqual({ current: ["2026-11-28", "2026-12-04"], previous: ["2026-11-21", "2026-11-27"] });
    expect(w.periods).toEqual(periodsFor("2026-12-04", 7));
    expect(w.coverage).toEqual({ gsc: { current: 7, previous: 7, days: 7 }, ga4: { current: 0, previous: 0, days: 7 } });
    expect(w.articles.map((a) => a.path).sort()).toEqual(["/blog/cert", "/blog/fresh", "/blog/part"]); // drafts are not analysed

    const cert = w.articles.find((a) => a.path === "/blog/cert")!;
    expect(cert.metrics.clicks).toEqual({ value: 35, previous: 140, basis: "actual", source: "gsc", unit: "clicks" });
    expect(cert.metrics.impressions).toMatchObject({ value: 2800, previous: 2800, basis: "actual" });
    expect(cert.metrics.ctr).toMatchObject({ value: 0.0125, previous: 0.05, basis: "actual", unit: "ratio" });
    expect(cert.metrics.position).toMatchObject({ value: 6, previous: 4, basis: "actual" });
    expect(cert.metrics.expected_ctr).toMatchObject({ value: 0.03, basis: "estimate", source: "rule" }); // the yardstick is not a measurement
    // GA4 never synced: missing, with a reason, never 0.
    expect(cert.metrics.sessions).toMatchObject({ value: null, previous: null, basis: "missing", source: "ga4" });
    expect(cert.metrics.sessions!.note).toContain("no GA4 data for 2026-11-28..2026-12-04");
    expect(cert.metrics.age_days).toMatchObject({ value: 645, basis: "actual", source: "cms" });
    expect(cert.queries[0]).toMatchObject({ query: QUERY, clicks: 35, impressions: 2800, intent: null, searchVolume: null });
    // Thresholds from SEO settings, scaled from 28 days to 7.
    expect(w.thresholds).toMatchObject({ lowCtrMinImpressions: S.thresholds.lowCtrMinImpressions / 4, decayMinClicks: S.thresholds.decayMinClicks / 4, decayDropRatio: S.thresholds.decayDropRatio });
    expect(cert.signals.map((g) => g.key)).toEqual(expect.arrayContaining(["high_impressions_low_ctr", "decay", "striking_distance"]));

    const fresh = w.articles.find((a) => a.path === "/blog/fresh")!;
    expect(fresh.metrics.clicks).toMatchObject({ value: 15, previous: null, basis: "actual", note: "previous: not published in the previous window" });
    expect(fresh.signals.map((g) => g.key)).toContain("new_in_window");
    expect(fresh.signals.map((g) => g.key)).not.toContain("decay");

    const part = w.articles.find((a) => a.path === "/blog/part")!;
    expect(part.metrics.clicks).toMatchObject({ value: 14, previous: 8, basis: "actual" });
    expect(part.metrics.clicks!.note).toContain("published 2026-11-24, so live for only part of it");
    expect(part.signals.map((g) => g.key)).not.toContain("decay"); // a partial previous window is no basis for decay

    expect(w.site.clicks).toMatchObject({ value: 35 + 15 + 14, previous: 140 + 8, basis: "actual" });
    expect(w.site.sessions).toMatchObject({ value: null, basis: "missing" });
    expect(w.distribution.find((d) => d.metric === "clicks")).toEqual({ metric: "clicks", n: 3, p25: 14.5, median: 15, p75: 25 });
    expect(w.distribution.find((d) => d.metric === "sessions")).toEqual({ metric: "sessions", n: 0, p25: null, median: null, p75: null });
  });

  it("says how much of the window a source covers and gives no decay signal on unequal coverage", async () => {
    await seedSearchConsole();
    await db.execute(sql`delete from seo_gsc_daily_totals where date in ('2026-12-01', '2026-12-02')`);
    const w = await windowData(db, S, 7, NOW);
    expect(w.coverage!.gsc).toEqual({ current: 5, previous: 7, days: 7 });
    const cert = w.articles.find((a) => a.path === "/blog/cert")!;
    expect(cert.metrics.clicks!.note).toContain("Search Console covers 5 of 7 days");
    expect(cert.signals.map((g) => g.key)).not.toContain("decay");
  });

  it("uses GA4 alone when Search Console has nothing, and marks Search Console missing", async () => {
    await db.execute(sql`insert into seo_ga4_page_daily (date, landing_page, channel_group, device, country, new_vs_returning, sessions, engaged_sessions, user_engagement_duration, screen_page_views) values ('2026-12-03', ${url("cert")}, 'Organic Search', 'desktop', 'India', 'new', 5, 4, 300, 7)`);
    const w = await windowData(db, S, 30, NOW);
    expect(w.asOf).toBe("2026-12-03");
    const cert = w.articles.find((a) => a.path === "/blog/cert")!;
    expect(cert.metrics.clicks).toMatchObject({ value: null, previous: null, basis: "missing" });
    expect(cert.metrics.position).toMatchObject({ value: null, basis: "missing" });
    expect(cert.metrics.expected_ctr).toBeUndefined(); // no position, no yardstick
    expect(cert.metrics.sessions).toMatchObject({ value: 5, previous: null, basis: "actual" });
    expect(cert.metrics.sessions!.note).toContain("GA4 covers 1 of 30 days");
    expect(cert.metrics.engagement_rate).toMatchObject({ value: 0.8, basis: "actual" });
    expect(cert.metrics.avg_engagement_seconds).toMatchObject({ value: 60, basis: "actual" });
    const fresh = w.articles.find((a) => a.path === "/blog/fresh")!;
    expect(fresh.metrics.sessions).toMatchObject({ value: 0, basis: "actual" }); // covered day, no sessions: a measured 0
    expect(fresh.metrics.engagement_rate).toMatchObject({ value: null, basis: "missing", note: "no sessions in the window" });
  });

  it("has no window at all without synced data, and the data callback says no_data", async () => {
    const w = await windowData(db, S, 30, NOW);
    expect(w).toMatchObject({ asOf: null, periods: null, coverage: null, articles: [] });
    const r = await cb.auditDataCallback({ runId: "run-1", windowDays: 30 }, NOW);
    expect(r.status).toBe("no_data");
    expect(r.freshness.map((f) => f.source)).toEqual(["gsc", "ga4", "dataforseo_keywords", "serp_ranks", "cms"]);
    expect((await cb.strategyDataCallback({ runId: "run-1" }, NOW)).status).toBe("no_data");
  });

  it("accepts only 7, 30, 60 and 90 days", async () => {
    for (const windowDays of [7, 30, 60, 90]) await expect(cb.auditDataCallback({ runId: "r", windowDays }, NOW)).resolves.toMatchObject({ windowDays });
    for (const windowDays of [0, 14, 28, 365]) await expect(cb.auditDataCallback({ runId: "r", windowDays }, NOW)).rejects.toMatchObject({ status: 400 });
  });
});

describe("data freshness", () => {
  it("reports each source's latest day, age, coverage and last sync, with no stale threshold", async () => {
    await db.execute(sql`delete from seo_integrations`);
    await db.execute(sql`insert into seo_integrations (provider, status) values ('gsc', 'connected'), ('ga4', 'not_configured')`);
    let f = await dataFreshness(db, S, { now: NOW, window: ["2026-11-28", "2026-12-04"], env: {} });
    const by = () => Object.fromEntries(f.map((x) => [x.source, x]));
    expect(by().gsc).toMatchObject({ state: "no_data", configured: true, latestDate: null, ageDays: null, coverage: { days: 7, covered: 0 } });
    expect(by().ga4).toMatchObject({ state: "not_configured", configured: false });
    expect(by().dataforseo_keywords).toMatchObject({ state: "not_configured", configured: false }); // switched off / no credentials
    expect(by().serp_ranks).toMatchObject({ state: "not_configured" });
    expect(by().cms).toMatchObject({ state: "ok", note: "3 published articles, read live" });

    await seedSearchConsole();
    await db.execute(sql`insert into seo_sync_jobs (job_type, trigger, status, started_at, finished_at, rows_written, correlation_id) values ('gsc_sync', 'schedule', 'succeeded', '2026-12-05T01:00:00Z', '2026-12-05T01:05:00Z', 120, 'a')`);
    f = await dataFreshness(db, S, { now: NOW, window: ["2026-11-28", "2026-12-04"], env: {} });
    expect(by().gsc).toMatchObject({ state: "ok", latestDate: "2026-12-04", ageDays: 2, coverage: { from: "2026-11-28", to: "2026-12-04", days: 7, covered: 7 }, lastSync: { status: "succeeded", rows: 120 } });
    expect(by().gsc!.note).toBe("data through 2026-12-04 (2 days old); covers 7 of 7 days of 2026-11-28..2026-12-04; last sync succeeded, 120 rows");

    // The newest sync failed: the data stops where it stops, and the report says why.
    await db.execute(sql`insert into seo_sync_jobs (job_type, trigger, status, started_at, finished_at, rows_written, error, correlation_id) values ('gsc_sync', 'schedule', 'failed', '2026-12-06T01:00:00Z', '2026-12-06T01:01:00Z', 0, 'Search Console API 403', 'b')`);
    // GA4 synced but wrote nothing (a property receiving no hits looks like this).
    await db.execute(sql`insert into seo_ga4_page_daily (date, landing_page, channel_group, device, country, new_vs_returning, sessions) values ('2026-12-01', ${url("cert")}, 'Direct', 'desktop', 'India', 'new', 1)`);
    await db.execute(sql`insert into seo_sync_jobs (job_type, trigger, status, started_at, finished_at, rows_written, correlation_id) values ('ga4_sync', 'schedule', 'succeeded', '2026-12-06T02:00:00Z', '2026-12-06T02:01:00Z', 0, 'c')`);
    f = await dataFreshness(db, S, { now: NOW, window: ["2026-11-28", "2026-12-04"], env: {} });
    expect(by().gsc).toMatchObject({ state: "last_sync_failed", latestDate: "2026-12-04", lastSync: { status: "failed", error: "Search Console API 403" } });
    expect(by().gsc!.note).toContain("last sync failed (Search Console API 403)");
    expect(by().ga4).toMatchObject({ state: "no_rows", latestDate: "2026-12-01", ageDays: 5, coverage: { covered: 1, days: 7 } });
  });
});

describe("strategy facts (seo_strategist_flow's data)", () => {
  it("numbers its facts and marks DataForSEO numbers as estimates, live ranks as actual, gaps as missing", async () => {
    await seedSearchConsole();
    await db.execute(sql`insert into seo_keyword_metrics (query, location_code, language_code, search_volume, keyword_difficulty, cpc, main_intent) values (${QUERY}, 2840, 'en', 1300, 35, 1.2, 'informational')`);
    await db.execute(sql`insert into seo_serp_ranks (query, checked_on, location_code, language_code, position, url) values (${QUERY}, '2026-12-05', 2840, 'en', 7, ${url("cert")})`);
    const d = await strategyData(db, S, NOW);
    expect(d.asOf).toBe("2026-12-04");
    expect(d.periods).toEqual({ current: ["2026-11-07", "2026-12-04"], previous: ["2026-10-10", "2026-11-06"] });
    expect(d.facts.map((f) => f.id)).toEqual(d.facts.map((_f, i) => `F${i + 1}`));
    expect(d.articles.map((a) => a.path).sort()).toEqual(["/blog/cert", "/blog/fresh", "/blog/part"]);
    expect(d.articles.find((a) => a.path === "/blog/cert")).toMatchObject({ id: ids.cert, clicks: 7 * 20 + 7 * 5, impressions: 14 * 400 });

    const site = d.facts.find((f) => f.kind === "site")!;
    // Search Console has no rows for the previous 28 days: previous values are missing, not 0.
    expect(site.metrics.find((m) => m.name === "clicks")).toMatchObject({ value: 35 + 140 + 15 + 22, previous: null, basis: "actual", note: "no Search Console data for 2026-10-10..2026-11-06" });
    expect(site.metrics.find((m) => m.name === "sessions")).toMatchObject({ value: null, basis: "missing", note: "no GA4 data for this period" });

    const q = d.facts.find((f) => f.kind === "query" && f.query === QUERY)!;
    const qm = Object.fromEntries(q.metrics.map((m) => [m.name, m]));
    expect(qm.impressions).toMatchObject({ value: 14 * 400 + 11 * 40, previous: null, basis: "actual" });
    expect(qm.search_volume).toMatchObject({ value: 1300, basis: "estimate", source: "dataforseo" });
    expect(qm.keyword_difficulty).toMatchObject({ value: 35, basis: "estimate" });
    expect(qm.cpc_usd).toMatchObject({ value: 1.2, basis: "estimate" });
    expect(qm.live_google_rank).toMatchObject({ value: 7, basis: "actual", source: "dataforseo", period: "2026-12-05" });
    expect(qm.ranking_pages).toMatchObject({ value: 2, basis: "actual" });
    expect(q.text).toContain("intent informational (estimate)");
    const other = Object.fromEntries(d.facts.find((f) => f.kind === "query" && f.query === "fresh query")!.metrics.map((m) => [m.name, m]));
    expect(other.search_volume).toMatchObject({ value: null, basis: "missing", note: "no DataForSEO data" });
    expect(other.live_google_rank).toMatchObject({ value: null, basis: "missing", note: "not a tracked keyword" });

    const cannibal = d.facts.find((f) => f.kind === "cannibal")!;
    expect(cannibal).toMatchObject({ query: QUERY, path: "/blog/cert", articleId: ids.cert });
    expect(cannibal.text).toContain("2 of the site's articles get impressions (/blog/cert, /blog/part)");
    expect(d.counts.cannibalization).toBe(1);
    for (const f of d.facts) for (const m of f.metrics) expect(["actual", "estimate", "missing"]).toContain(m.basis);
  });
});

// --- store callbacks --------------------------------------------------------------------------------------------------

const ev = (over: Record<string, unknown> = {}) => ({ metric: "ctr", period: "2026-11-28..2026-12-04", value: 0.0125, source: "gsc", basis: "actual", detail: { previous: 0.05 }, ...over });
const rec = (over: Record<string, unknown> = {}) => ({
  kind: "metadata",
  articleId: ids.cert,
  query: QUERY,
  problem: "CTR is 1.25% against a 3% yardstick at position 6.",
  action: "Rewrite the title around the troubleshooting steps the queries ask for.",
  rationale: "Measured CTR is well under the yardstick (an estimate).",
  expectedImpact: "",
  priority: "high",
  evidence: [ev(), ev({ metric: "expected_ctr", value: 0.03, source: "rule", basis: "estimate", detail: undefined })],
  ...over,
});
const metric = (value: number | null, basis = "actual") => ({ value, previous: null, basis, source: "gsc", unit: "clicks" });
const auditBody = (over: Record<string, unknown> = {}) => ({
  runId: "run-1",
  windowDays: 7,
  status: "complete",
  asOf: "2026-12-04",
  periods: { current: ["2026-11-28", "2026-12-04"], previous: ["2026-11-21", "2026-11-27"] },
  freshness: [{ source: "gsc", state: "ok" }],
  summary: { articles: 2 },
  analysis: {},
  check: { removed: [] },
  usage: { executions: 2 },
  articles: [
    { articleId: ids.cert, path: "/blog/cert", labels: ["declining", "high_impressions_low_ctr"], metrics: { clicks: metric(35), sessions: metric(null, "missing") }, deep: true, health: "declining", summary: "Clicks fell.", findings: [{ metric: "clicks" }], refreshNeeded: true },
    { articleId: "00000000-0000-4000-8000-000000000999", path: "/blog/gone", labels: [], metrics: {}, deep: false },
  ],
  recommendations: [rec(), rec({ kind: "refresh", articleId: ids.unpublished, problem: "An unpublished article is not a target." })],
  ...over,
});

const recRows = async () =>
  rowsOf<{ id: string; origin: string; review_status: string; report_id: string | null; category: string; rule_key: string; problem: string; confidence: string; ai_explanation: string | null; ai_prompt_version: string | null; url: string | null }>(
    await db.execute(sql`select id, origin, review_status, report_id::text, category, rule_key, problem, confidence, ai_explanation, ai_prompt_version, url from seo_recommendations where origin = 'crew' order by created_at`),
  );

describe("storing a report (recommendation-only)", () => {
  it("stores the report, the per-article results and pending crew recommendations with evidence bases", async () => {
    const postsBefore = rowsOf(await db.execute(sql`select id, title, description, seo_title, seo_description, canonical_url, published_at, updated_at, status, version from post order by id`));
    const res = await cb.auditStoreCallback(auditBody());
    expect(res.recommendations).toEqual({ created: 1, refreshed: 0, reviewed: 0, dropped: 1 }); // the unpublished target is dropped
    expect(res.articles).toBe(1); // the deleted article is skipped

    const [report] = rowsOf<Record<string, unknown>>(await db.execute(sql`select kind, window_days, run_id, status, as_of::text, recommendations from seo_performance_reports`));
    expect(report).toEqual({ kind: "content_performance", window_days: 7, run_id: "run-1", status: "complete", as_of: "2026-12-04", recommendations: 1 });
    const [art] = rowsOf<Record<string, unknown>>(await db.execute(sql`select path, labels, deep, health, refresh_needed, metrics from seo_performance_articles`));
    expect(art).toMatchObject({ path: "/blog/cert", labels: ["declining", "high_impressions_low_ctr"], deep: true, health: "declining", refresh_needed: true });
    expect((art!.metrics as Record<string, { value: number | null; basis: string }>).sessions).toMatchObject({ value: null, basis: "missing" });

    const [r] = await recRows();
    expect(r).toMatchObject({ origin: "crew", review_status: "pending", report_id: res.reportId, category: "low_ctr", rule_key: "crew.content_performance.metadata", confidence: "medium", ai_explanation: "Measured CTR is well under the yardstick (an estimate).", ai_prompt_version: "performance-audit-v1", url: `${ORIGIN}/blog/cert` });
    const evidence = rowsOf<{ metric: string; basis: string | null; source: string }>(await db.execute(sql`select metric, basis, source from seo_recommendation_evidence where recommendation_id = ${r!.id} order by metric`));
    expect(evidence).toEqual([
      { metric: "ctr", basis: "actual", source: "gsc" },
      { metric: "expected_ctr", basis: "estimate", source: "rule" },
    ]);

    // Nothing on the site changed: the posts are exactly as they were, and no draft was made.
    expect(rowsOf(await db.execute(sql`select id, title, description, seo_title, seo_description, canonical_url, published_at, updated_at, status, version from post order by id`))).toEqual(postsBefore);
    expect(rowsOf(await db.execute(sql`select id from seo_drafts`))).toEqual([]);

    const list = await listRecommendations({ status: "pending" });
    const listed = list.rows.find((i) => i.id === r!.id) as unknown as { origin: string; reportId: string; evidence: { basis: string | null }[] };
    expect(listed).toMatchObject({ origin: "crew", reportId: res.reportId });
    expect(listed.evidence.map((e) => e.basis).sort()).toEqual(["actual", "estimate"]);

    expect(await listPerformanceReports({ kind: "content_performance" })).toMatchObject({ total: 1, rows: [{ id: res.reportId, windowDays: 7, recommendations: 1 }] });
    expect(await getPerformanceReport(res.reportId)).toMatchObject({ kind: "content_performance", windowDays: 7, articles: [expect.objectContaining({ path: "/blog/cert", title: "Article cert" })], recommendationRows: [expect.objectContaining({ id: r!.id, reviewStatus: "pending" })] });
  });

  it("replaces the report when a run stores twice, refreshes its pending recommendations and leaves reviewed ones alone", async () => {
    const first = await cb.auditStoreCallback(auditBody());
    const second = await cb.auditStoreCallback(auditBody());
    expect(second.recommendations).toMatchObject({ created: 0, refreshed: 1 });
    expect(rowsOf(await db.execute(sql`select id from seo_performance_reports`))).toHaveLength(1);
    expect(second.reportId).not.toBe(first.reportId);
    const [r] = await recRows();
    expect(r!.report_id).toBe(second.reportId);

    await updateRecommendation(r!.id, { reviewStatus: "rejected", note: "not now" }, "admin@example.com");
    const third = await cb.auditStoreCallback(auditBody({ runId: "run-2", recommendations: [rec({ problem: "A different description of the same CTR problem." })] }));
    expect(third.recommendations).toMatchObject({ created: 0, reviewed: 1 });
    const [after] = await recRows();
    expect(after).toMatchObject({ review_status: "rejected", problem: r!.problem, report_id: second.reportId });
  });

  it("stores the strategy's new topics without an article and its article changes", async () => {
    const res = await cb.strategyStoreCallback({
      runId: "run-s",
      status: "partial",
      asOf: "2026-12-04",
      periods: null,
      freshness: [],
      summary: { problem: "the strategist failed" },
      recommendations: [
        rec({ kind: "new_topic", articleId: null, title: "Migrating from Ingress to Gateway API", query: "gateway api migration", problem: "No article answers a query with growing impressions.", evidence: [ev({ metric: "impressions", value: 1200, basis: "actual" }), ev({ metric: "search_volume", value: 2400, source: "dataforseo", basis: "estimate" })] }),
        rec({ kind: "cannibalization", articleId: ids.part }),
      ],
    });
    expect(res.recommendations).toMatchObject({ created: 2, dropped: 0 });
    const rows = await recRows();
    const topic = rows.find((x) => x.category === "content_gap")!;
    expect(topic).toMatchObject({ rule_key: "crew.seo_strategy.new_topic", url: null, ai_prompt_version: "seo-strategy-v1", confidence: "medium" });
    expect(topic.problem).toBe("Migrating from Ingress to Gateway API: No article answers a query with growing impressions.");
    expect(rows.find((x) => x.category === "cannibalization")).toMatchObject({ rule_key: "crew.seo_strategy.cannibalization", url: `${ORIGIN}/blog/part` });
    const [report] = rowsOf<Record<string, unknown>>(await db.execute(sql`select kind, window_days, status from seo_performance_reports`));
    expect(report).toEqual({ kind: "seo_strategy", window_days: null, status: "partial" });
  });

  it("refuses bodies outside the contract", async () => {
    await expect(cb.auditStoreCallback(auditBody({ windowDays: 14 }))).rejects.toMatchObject({ status: 400 });
    await expect(cb.auditStoreCallback(auditBody({ recommendations: [rec({ evidence: [] })] }))).rejects.toMatchObject({ status: 400 }); // no evidence, no recommendation
    await expect(cb.auditStoreCallback(auditBody({ recommendations: [rec({ evidence: [ev({ basis: "guess" })] })] }))).rejects.toMatchObject({ status: 400 });
    await expect(cb.auditStoreCallback(auditBody({ recommendations: [rec({ kind: "republish" })] }))).rejects.toMatchObject({ status: 400 });
    await expect(cb.strategyStoreCallback({ runId: "x", status: "done", asOf: null, periods: null, freshness: [] })).rejects.toMatchObject({ status: 400 });
    expect(rowsOf(await db.execute(sql`select id from seo_performance_reports`))).toEqual([]);
  });

  it("shows reviewers who proposed it, that nothing changes before approval, and what each evidence number is", async () => {
    await cb.auditStoreCallback(auditBody());
    type Page = (p: { searchParams: Promise<Record<string, string>> }) => Promise<React.ReactElement>;
    const Recs = (await import("@/app/admin/(growth)/recommendations/page")).default as unknown as Page;
    const html = renderToStaticMarkup(await Recs({ searchParams: Promise.resolve({ status: "pending" }) }));
    expect(html).toContain("proposed by the Content Performance Analyst: nothing changes until you approve it");
    // D-336: the evidence is a list of plain figures under Details, each saying its period, source and basis.
    expect(html).toMatch(/expected ctr[\s\S]{0,40}<span class="text-fg-subtle">\([^)]*, estimate\)<\/span>/);
    expect(html).toMatch(/>ctr[\s\S]{0,40}<span class="text-fg-subtle">\([^)]*, measured\)<\/span>/);
  });

  it("rates confidence by the evidence: only measurements high, mixed medium, none low", () => {
    type E = Parameters<typeof cb.confidenceOf>[0];
    expect(cb.confidenceOf([ev()] as E)).toBe("high");
    expect(cb.confidenceOf([ev(), ev({ basis: "estimate" })] as E)).toBe("medium");
    expect(cb.confidenceOf([ev({ basis: "estimate" }), ev({ basis: "missing", value: null })] as E)).toBe("low");
  });
});

describe("approval before any change", () => {
  it("keeps a pending crew recommendation out of automatic drafting until a person approves it", async () => {
    // A rules recommendation in an auto-eligible category feeds drafting while pending (unchanged behaviour)...
    await storeCandidate(
      db,
      { fingerprint: "rules-1", category: "low_ctr", ruleKey: "low_ctr", articleId: ids.cert!, url: url("cert"), query: "other query", problem: "Low CTR for other query.", proposedAction: "Rewrite the title.", evidence: [{ metric: "ctr", period: "p", value: 0.01, source: "gsc" }], inputs: { relevance: 1 }, confidence: "high", expectedImpact: "Qualitative only." },
      S,
      "2026-12-04",
    );
    // ...a crew one in the same category does not.
    await cb.auditStoreCallback(auditBody());
    const [crew] = await recRows();
    const eligible = async () => (await eligibleRecommendations(db, S, ids.cert!, "blog")).map((r) => ({ id: r.id, approved: r.approved }));
    expect((await eligible()).map((r) => r.id)).not.toContain(crew!.id);
    expect(await eligible()).toHaveLength(1);

    await updateRecommendation(crew!.id, { reviewStatus: "approved" }, "admin@example.com");
    expect(await eligible()).toContainEqual({ id: crew!.id, approved: true });
  });

  it("does not offer a crew-only article to the weekly drafts until its recommendation is approved", async () => {
    // Search Console fresh, so the weekly run asks for no sync; no synced rows, so the rules find nothing for "fresh".
    await db.execute(sql`insert into seo_sync_jobs (job_type, trigger, status, started_at, finished_at, correlation_id) values ('gsc_sync', 'schedule', 'succeeded', ${NOW.toISOString()}, ${NOW.toISOString()}, 'x')`);
    await cb.auditStoreCallback(auditBody({ articles: [], recommendations: [rec({ articleId: ids.fresh })] }));
    const [crew] = await recRows();
    const { weeklyCandidates } = await import("@/lib/seo-agent/callbacks");
    const offered = async () => (await weeklyCandidates({ limit: 10 }, NOW)).items.flatMap((i) => i.recommendationIds);
    expect(await offered()).not.toContain(crew!.id);
    await db.execute(sql`delete from seo_drafts`);
    await updateRecommendation(crew!.id, { reviewStatus: "approved" }, "admin@example.com");
    expect(await offered()).toContain(crew!.id);
  });
});
