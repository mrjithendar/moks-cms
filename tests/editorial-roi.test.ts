import { sql } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { OutcomeWindow } from "@/lib/editorial/feedback";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";

let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", async (orig) => ({ ...(await orig<typeof import("@/lib/session")>()), getSessionUser: async () => currentUser }));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [] }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }), usePathname: () => "/admin/calendar", redirect: () => {}, notFound: () => {} }));

const roi = await import("@/lib/editorial/roi");
const feedback = await import("@/lib/editorial/feedback");
const cal = await import("@/lib/seo-intel/calendar");

const ADMIN = { id: "admin", role: "admin" as const, label: "admin@example.com" };
const ADMIN_SESSION = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() } as SessionUser;
let db: Db;
const env = { ...process.env };

beforeEach(async () => {
  db = await freshDb();
  process.env.SEO_ORCHESTRATOR = "legacy";
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
});
afterEach(() => {
  setDbForTests(undefined);
  process.env = { ...env };
  currentUser = null;
});

const w = (clicks: number, keyEvents: number | null = null): OutcomeWindow => ({ start: "2027-03-02", end: "2027-03-29", clicks, impressions: clicks * 20, ctr: null, position: 8, sessions: keyEvents === null ? null : clicks, engagedSessions: null, keyEvents });
const cost = (usd: number, runs = 1) => ({ generationUsd: usd, refreshUsd: 0, runs });
const NOT_ANALYSED = { state: "not_analysed" } as const;

describe("cost per organic click and conversions (pure, KAN-173)", () => {
  it("divides cost by clicks only when the window is measured, priced and has clicks", () => {
    expect(roi.costPerClick(1, 2, { clicks: 40 })).toEqual({ state: "value", usd: 0.025 });
    // The acceptance criterion: zero clicks says "no clicks yet", never 0, Infinity or NaN.
    expect(roi.costPerClick(1, 2, { clicks: 0 })).toEqual({ state: "no_clicks" });
    expect(roi.costPerClickLabel(roi.costPerClick(1, 2, { clicks: 0 }))).toBe("no clicks yet");
    expect(roi.costPerClick(1, 2, null)).toEqual({ state: "not_measured" });
    expect(roi.costPerClick(0, 0, { clicks: 30 })).toEqual({ state: "no_cost" });
    expect(roi.costPerClickLabel({ state: "value", usd: 0.025 })).toBe("$0.025");
    expect(roi.costPerClickLabel({ state: "value", usd: 1.5 })).toBe("$1.50");
  });

  it("reads GA4 key events as conversions, and says when GA4 is not connected", () => {
    expect(roi.conversionsOf(w(10, 3))).toEqual({ state: "value", n: 3 });
    expect(roi.conversionsOf(w(10, 0))).toEqual({ state: "value", n: 0 });
    expect(roi.conversionsOf(w(10, null))).toEqual({ state: "no_ga4" });
    expect(roi.conversionsLabel(roi.conversionsOf(w(10, null)))).toBe("GA4 not connected");
    expect(roi.conversionsOf(null)).toEqual({ state: "not_measured" });
  });

  it("works out an article's ROI from its cost and windows", () => {
    const a = roi.articleRoi({ cost: { generationUsd: 0.5, refreshUsd: 0.1, runs: 3 }, d28: w(30, 2), d90: w(120, 5) }, NOT_ANALYSED);
    expect(a).toMatchObject({ costUsd: 0.6, clicks28: 30, clicks90: 120, costPerClick28: { state: "value", usd: 0.02 }, costPerClick90: { state: "value", usd: 0.005 }, conversions28: { state: "value", n: 2 }, conversions90: { state: "value", n: 5 } });
    const z = roi.articleRoi({ cost: cost(0.4), d28: w(0), d90: null }, NOT_ANALYSED);
    expect(z).toMatchObject({ clicks28: 0, clicks90: null, costPerClick28: { state: "no_clicks" }, costPerClick90: { state: "not_measured" } });
  });

  it("sums a cohort: cost per click only over priced, measured articles", () => {
    const priced = roi.articleRoi({ cost: cost(1), d28: w(50, null), d90: null }, NOT_ANALYSED);
    const zero = roi.articleRoi({ cost: cost(1), d28: w(0, null), d90: null }, NOT_ANALYSED);
    const handWritten = roi.articleRoi({ cost: cost(0, 0), d28: w(100, null), d90: null }, NOT_ANALYSED);
    const waiting = roi.articleRoi({ cost: cost(2), d28: null, d90: null }, { state: "decaying", method: "rule", analysisDate: "2027-04-01", reviewed: false });
    const c = roi.cohortRoi("x", [priced, zero, handWritten, waiting]);
    // $2 over the 50 clicks of the two priced, measured articles; the hand-written article's clicks are not counted.
    expect(c).toMatchObject({ articles: 4, costUsd: 4, measured28: 3, clicks28: 150, costPerClick28: { state: "value", usd: 0.04 }, measured90: 0, costPerClick90: { state: "not_measured" }, conversions28: null, decaying: 1 });
    expect(roi.cohortRoi("y", [zero]).costPerClick28).toEqual({ state: "no_clicks" });
    expect(roi.cohortRoi("y", [handWritten]).costPerClick28).toEqual({ state: "no_cost" });
  });
});

/** A published calendar article with its URL in the URL map. */
async function published(title: string, publishedAt: string, category = "kubernetes") {
  const id = (await cal.createItemWithMeta({ title, category }, { source: "discovery", brief: { topic: { candidateId: "11111111-1111-4111-8111-111111111111", score: 0.6, method: "weights", factors: {}, sourceKinds: ["news"] } } }))!;
  const { postId } = await cal.createDraftFromItem(id, ADMIN);
  await db.execute(sql`update post set status = 'published', published_at = ${publishedAt}::timestamptz where id = ${postId}`);
  const [p] = rowsOf<{ collection: string; slug: string }>(await db.execute(sql`select collection, slug from post where id = ${postId}`));
  const url = `https://jithendar.com/${p!.collection}/${p!.slug}`;
  await db.execute(sql`insert into seo_url_map (url, path, article_id) values (${url}, ${`/${p!.collection}/${p!.slug}`}, ${postId})`);
  return { id, postId, url };
}

/** Search Console from `from` through `to`, `clicks` per day for each URL. */
async function gsc(urls: string[], from: string, to: string, clicks = 2) {
  for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
    const day = d.toISOString().slice(0, 10);
    await db.execute(sql`insert into seo_gsc_daily_totals (date, search_type, clicks, impressions, ctr, position) values (${day}, 'web', 10, 500, 0.02, 9) on conflict do nothing`);
    for (const url of urls) await db.execute(sql`insert into seo_gsc_page_daily (date, page, search_type, device, country, clicks, impressions, ctr, position) values (${day}, ${url}, 'web', 'DESKTOP', 'ind', ${clicks}, 50, 0.04, 8)`);
  }
}

async function run(calendarId: string, usd: number, startedAt = "2027-02-28T10:00:00Z") {
  await db.execute(sql`insert into seo_flow_runs (run_id, flow_name, target_id, status, cost_usd, started_at, triggered_by, calendar_ids) values (gen_random_uuid(), 'draft_article_flow', 'x', 'succeeded', ${usd}, ${startedAt}::timestamptz, 'manual', ${`{${calendarId}}`}::text[])`);
}

async function decayFinding(postId: string, analysisDate: string, ruleKey = "content_decay.rule", status = "pending") {
  await db.execute(sql`
    insert into seo_recommendations (fingerprint, article_id, category, rule_key, problem, proposed_action, analysis_date, priority_score, priority_band, confidence, expected_impact, review_status)
    values (${`decay-${postId}-${analysisDate}`}, ${postId}, 'content_decay', ${ruleKey}, 'Clicks fell', 'Refresh it', ${analysisDate}, 0.5, 'medium', 'medium', 'medium', ${status})`);
}

describe("content ROI in Results (KAN-173, D-399)", () => {
  it("combines cost, 28/90-day clicks, key events and decay per article and per cohort, without GA4", async () => {
    const a = await published("Kubernetes 1.36 storage changes", "2027-03-01T09:00:00Z");
    const zero = await published("A page nobody clicked", "2027-03-01T09:00:00Z", "aws");
    await gsc([a.url], "2027-03-01", "2027-06-01");
    await gsc([zero.url], "2027-03-01", "2027-06-01", 0);
    await run(a.id, 0.6);
    await run(zero.id, 0.3);
    // The latest site analysis (2027-06-01) found decay on `a`; an older finding on `zero` is no longer current.
    await decayFinding(zero.postId, "2027-05-01");
    await decayFinding(a.postId, "2027-06-01", "content_decay.stl");
    await feedback.captureTopicOutcomes(new Date("2027-06-02T00:00:00Z"));

    const v = await feedback.resultsView(feedback.parseResultsQuery({}), new Date("2027-06-02T00:00:00Z"));
    const ra = v.roi.byArticle[a.id]!;
    expect(ra).toMatchObject({ costUsd: 0.6, clicks28: 56, clicks90: 180, costPerClick28: { state: "value", usd: 0.0107 }, costPerClick90: { state: "value", usd: 0.0033 }, conversions28: { state: "no_ga4" } });
    expect(ra.decay).toEqual({ state: "decaying", method: "model", analysisDate: "2027-06-01", reviewed: false });
    const rz = v.roi.byArticle[zero.id]!;
    expect(rz).toMatchObject({ clicks28: 0, costPerClick28: { state: "no_clicks" }, costPerClick90: { state: "no_clicks" } });
    expect(rz.decay).toEqual({ state: "not_flagged", analysisDate: "2027-06-01" });

    expect(v.roi.totals).toMatchObject({ articles: 2, costUsd: 0.9, clicks28: 56, clicks90: 180, costPerClick28: { state: "value", usd: 0.0161 }, conversions28: null, decaying: 1 });
    expect(v.roi.byCategory.map((c) => [c.key, c.costPerClick28.state])).toEqual([["aws", "no_clicks"], ["kubernetes", "value"]]);
    expect(v.roi.byMonth.map((c) => c.key)).toEqual(["2027-03"]);
    expect(v.roi.bySource.map((c) => c.key)).toEqual(["news"]);

    // The Results page shows it: a Return column per article and the cohorts as one expandable section (no tab, no page).
    const { ResultsSection } = await import("@/components/editorial/workspace/ResultsSection");
    const html = renderToStaticMarkup(ResultsSection({ data: { q: v.query, view: v }, raw: {}, timeZone: "UTC" }));
    expect(html).toContain(">Return</th>");
    expect(html).toContain("Per click, 28 days: no clicks yet");
    expect(html).toContain("Per click, 28 days: $0.0107");
    expect(html).toContain("Key events: GA4 not connected in 28 days");
    expect(html).toContain("Decaying (decay model)");
    expect(html).toMatch(/<details[^>]*data-testid="roi-cohorts"[^>]*><summary[^>]*>Content ROI: \$0\.90 AI cost; per organic click in the first 28 days: \$0\.0161/);
    expect(html).toContain("kind=cohorts");
    // Only groupings with more than one cohort get a table (two categories here; one source, one month).
    expect(html).toContain("<h4 class=\"text-sm font-semibold text-fg\">By category</h4>");
    expect(html).not.toContain("By month published");
    expect(html).not.toMatch(/role="tab"/);
  });

  it("counts GA4 key events as conversions once GA4 is connected, and an approved decay finding stays flagged", async () => {
    const a = await published("Terraform state locking", "2027-03-01T09:00:00Z");
    await gsc([a.url], "2027-03-01", "2027-03-30");
    await db.execute(sql`insert into seo_ga4_page_daily (date, landing_page, channel_group, device, country, new_vs_returning, sessions, engaged_sessions, key_events) values ('2027-03-05', ${a.url}, 'Organic Search', 'desktop', 'India', 'new', 5, 3, 2), ('2027-03-30', ${a.url}, 'Organic Search', 'desktop', 'India', 'new', 1, 1, 1)`);
    await run(a.id, 0.28);
    await decayFinding(a.postId, "2027-03-20", "content_decay.rule", "approved");
    await feedback.captureTopicOutcomes(new Date("2027-04-02T00:00:00Z"));
    const v = await feedback.resultsView(feedback.parseResultsQuery({}), new Date("2027-04-02T00:00:00Z"));
    const r = v.roi.byArticle[a.id]!;
    // Key events inside the first 28 days only (the 2027-03-30 one is day 29).
    expect(r.conversions28).toEqual({ state: "value", n: 2 });
    expect(r.conversions90).toEqual({ state: "not_measured" });
    expect(r.costPerClick28).toEqual({ state: "value", usd: 0.005 });
    expect(r.decay).toMatchObject({ state: "decaying", method: "rule", reviewed: true });
    expect(v.roi.totals.conversions28).toBe(2);
  });

  it("says not analysed before any site analysis, and exports per-article and per-cohort CSV, admins only", async () => {
    const a = await published("=cmd() Article", "2027-03-01T09:00:00Z");
    const b = await published("Hand-written article", "2027-03-01T09:00:00Z", "aws");
    await gsc([a.url, b.url], "2027-03-01", "2027-03-30");
    await run(a.id, 0.56);
    await feedback.captureTopicOutcomes(new Date("2027-04-02T00:00:00Z"));
    const { GET } = await import("@/app/api/admin/editorial/results/export/route");

    expect((await GET(new Request("http://localhost/api/admin/editorial/results/export?kind=cohorts"))).status).toBe(401);
    currentUser = ADMIN_SESSION;
    const lines = (await (await GET(new Request("http://localhost/api/admin/editorial/results/export"))).text()).trim().split("\n");
    // The new columns come last, so the existing columns keep their positions.
    expect(lines[0]).toMatch(/,d90_ranking_keywords,total_cost_usd,clicks_28d,clicks_90d,cost_per_click_28d_usd,cost_per_click_28d_note,cost_per_click_90d_usd,cost_per_click_90d_note,conversions_28d,conversions_28d_note,conversions_90d,conversions_90d_note,decay,decay_method$/);
    const rowA = lines.find((l) => l.startsWith("'=cmd() Article"))!;
    expect(rowA.endsWith(",0.56,56,,0.01,,,not measured yet,,GA4 not connected,,not measured yet,not_analysed,")).toBe(true);
    const rowB = lines.find((l) => l.startsWith("Hand-written article"))!;
    expect(rowB.endsWith(",0,56,,,no AI cost recorded,,not measured yet,,GA4 not connected,,not measured yet,not_analysed,")).toBe(true);

    const res = await GET(new Request("http://localhost/api/admin/editorial/results/export?kind=cohorts"));
    expect(res.headers.get("content-disposition")).toContain("editorial-roi-cohorts-all-");
    const cohorts = (await res.text()).trim().split("\n");
    expect(cohorts[0]).toBe("cohort,key,articles,total_cost_usd,measured_28d,clicks_28d,cost_per_click_28d_usd,cost_per_click_28d_note,measured_90d,clicks_90d,cost_per_click_90d_usd,cost_per_click_90d_note,conversions_28d,conversions_90d,decaying");
    expect(cohorts[1]).toBe("all,all,2,0.56,2,112,0.01,,0,0,,not measured yet,,,0");
    expect(cohorts).toContain("category,aws,1,0,1,56,,no AI cost recorded,0,0,,not measured yet,,,0");
    expect(cohorts).toContain("month,2027-03,2,0.56,2,112,0.01,,0,0,,not measured yet,,,0");
  });
});
