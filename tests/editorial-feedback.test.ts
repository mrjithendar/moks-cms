import { sql } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { OutcomeRow, OutcomeWindow } from "@/lib/editorial/feedback";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";

let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", async (orig) => ({ ...(await orig<typeof import("@/lib/session")>()), getSessionUser: async () => currentUser }));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [] }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }), usePathname: () => "/admin/calendar/results", redirect: () => {}, notFound: () => {} }));

const feedback = await import("@/lib/editorial/feedback");
const cal = await import("@/lib/seo-intel/calendar");

const ADMIN = { id: "admin", role: "admin" as const, label: "admin@example.com" };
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
});

const FACTORS = { seo_opportunity: 1, freshness: 0.5, search_intent: null, trending_potential: 0.8 };

/** A published calendar article from a discovered topic, with its URL in the URL map. */
async function published(title: string, publishedAt: string, topic: Record<string, unknown> | null = { candidateId: "11111111-1111-4111-8111-111111111111", score: 0.72, method: "weights", factors: FACTORS, sourceKinds: ["x_trend", "news"] }) {
  const id = (await cal.createItemWithMeta({ title, category: "kubernetes" }, { source: topic ? "discovery" : "manual", brief: topic ? { topic } : {} }))!;
  const { postId } = await cal.createDraftFromItem(id, ADMIN);
  await db.execute(sql`update post set status = 'published', published_at = ${publishedAt}::timestamptz where id = ${postId}`);
  const [p] = rowsOf<{ collection: string; slug: string }>(await db.execute(sql`select collection, slug from post where id = ${postId}`));
  const url = `https://jithendar.com/${p!.collection}/${p!.slug}`;
  await db.execute(sql`insert into seo_url_map (url, path, article_id) values (${url}, ${`/${p!.collection}/${p!.slug}`}, ${postId})`);
  return { id, postId, url };
}

/** Search Console synced from `from` through `to`: 2 clicks, 50 impressions at position 8 per day for each URL. */
async function gsc(urls: string[], from: string, to: string) {
  for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
    const day = d.toISOString().slice(0, 10);
    await db.execute(sql`insert into seo_gsc_daily_totals (date, search_type, clicks, impressions, ctr, position) values (${day}, 'web', 10, 500, 0.02, 9) on conflict do nothing`);
    for (const url of urls) await db.execute(sql`insert into seo_gsc_page_daily (date, page, search_type, device, country, clicks, impressions, ctr, position) values (${day}, ${url}, 'web', 'DESKTOP', 'ind', 2, 50, 0.04, 8)`);
  }
}

const outcome = async (id: string) => rowsOf<{ predicted: number | null; method: string | null; source: string | null; source_kinds: string[]; category: string | null; factors: Record<string, unknown> | null; d7: OutcomeWindow | null; d28: OutcomeWindow | null; d56: OutcomeWindow | null }>(await db.execute(sql`select * from seo_topic_outcomes where calendar_id = ${id}`))[0];

describe("calendar article outcomes (D-156)", () => {
  it("tracks a published calendar article and records each window once Search Console covers its last day", async () => {
    const a = await published("Kubernetes 1.36 removes in-tree volume plugins", "2027-03-01T09:00:00Z");
    // Not synced at all: tracked, nothing measured (never zeros).
    expect(await feedback.captureTopicOutcomes(new Date("2027-04-02T00:00:00Z"))).toEqual({ tracked: 1, added: 1, measured: 0 });
    expect(await outcome(a.id)).toMatchObject({ predicted: 0.72, method: "weights", source: "discovery", category: "kubernetes", factors: FACTORS, d7: null, d28: null, d56: null });
    expect((await outcome(a.id))!.source_kinds).toEqual(["x_trend", "news"]);

    await gsc([a.url], "2027-03-01", "2027-03-30");
    expect(await feedback.captureTopicOutcomes(new Date("2027-04-02T00:00:00Z"))).toEqual({ tracked: 1, added: 0, measured: 2 });
    const o = (await outcome(a.id))!;
    expect(o.d7).toEqual({ start: "2027-03-02", end: "2027-03-08", clicks: 14, impressions: 350, ctr: 0.04, position: 8, sessions: null, engagedSessions: null, keyEvents: null, rankingKeywords: 0 });
    expect(o.d28).toMatchObject({ start: "2027-03-02", end: "2027-03-29", clicks: 56, impressions: 1400 });
    expect(o.d56).toBeNull(); // days 29–56 end 2027-04-26: not synced yet
    expect(await feedback.captureTopicOutcomes(new Date("2027-04-02T00:00:00Z"))).toMatchObject({ measured: 0 }); // idempotent
  });

  it("waits for GA4 too once GA4 is connected, then records its sessions", async () => {
    const a = await published("Terraform state locking with DynamoDB", "2027-03-01T09:00:00Z");
    await gsc([a.url], "2027-03-01", "2027-03-30");
    await db.execute(sql`insert into seo_ga4_page_daily (date, landing_page, channel_group, device, country, new_vs_returning, sessions, engaged_sessions, key_events) values ('2027-03-03', ${a.url}, 'Organic Search', 'desktop', 'India', 'new', 5, 3, 1)`);
    // GA4 synced only through 2027-03-03: no window ends by then.
    expect(await feedback.captureTopicOutcomes(new Date("2027-04-02T00:00:00Z"))).toMatchObject({ measured: 0 });
    await db.execute(sql`insert into seo_ga4_page_daily (date, landing_page, channel_group, device, country, new_vs_returning, sessions, engaged_sessions, key_events) values ('2027-03-30', 'https://jithendar.com/other', 'Direct', 'desktop', 'India', 'new', 1, 1, 0)`);
    await feedback.captureTopicOutcomes(new Date("2027-04-02T00:00:00Z"));
    expect((await outcome(a.id))!.d7).toMatchObject({ clicks: 14, sessions: 5, engagedSessions: 3, keyEvents: 1 });
  });

  it("ignores drafts, scheduled posts and dropped entries", async () => {
    const a = await published("A dropped article", "2027-03-01T09:00:00Z");
    const b = await published("A future article", "2027-05-01T09:00:00Z");
    await db.execute(sql`update seo_editorial_calendar set status = 'dropped' where id = ${a.id}`);
    expect(await feedback.captureTopicOutcomes(new Date("2027-04-02T00:00:00Z"))).toMatchObject({ tracked: 0 });
    expect(await outcome(b.id)).toBeUndefined();
  });

  it("records the Calendar's source for an item with none, and leaves deleted items and posts out of Results (D-283)", async () => {
    const a = await published("An editorial idea with no source", "2027-03-01T09:00:00Z", null);
    const b = await published("A reader question", "2027-03-01T09:00:00Z", null);
    const c = await published("A post deleted later", "2027-03-01T09:00:00Z", null);
    await db.execute(sql`update seo_editorial_calendar set brief = brief - 'source' where id = ${a.id}`);
    await db.execute(sql`update seo_editorial_calendar set brief = brief || '{"source":"ask"}'::jsonb where id = ${b.id}`);
    await feedback.captureTopicOutcomes(new Date("2027-04-02T00:00:00Z"));
    expect((await outcome(a.id))!.source).toBe("editorial");
    expect((await outcome(b.id))!.source).toBe("ai");
    expect((await outcome(c.id))!.source).toBe("manual");
    await db.execute(sql`update post set deleted_at = now() where id = ${c.postId}`);
    await db.execute(sql`update seo_editorial_calendar set status = 'dropped' where id = ${b.id}`);
    const s = await feedback.feedbackSummary();
    expect(s.rows.map((r) => r.calendarId)).toEqual([a.id]);
    // The rows stay, so a restore brings them back.
    expect(await outcome(b.id)).toBeDefined();
  });

  it("leaves an unpublished article out of Results until it is published again (D-295)", async () => {
    const a = await published("Still live", "2027-03-01T09:00:00Z");
    const b = await published("Unpublished in the editor", "2027-03-01T09:00:00Z");
    await feedback.captureTopicOutcomes(new Date("2027-04-02T00:00:00Z"));
    await db.execute(sql`update post set status = 'draft' where id = ${b.postId}`);
    expect((await feedback.feedbackSummary()).rows.map((r) => r.calendarId)).toEqual([a.id]);
    await db.execute(sql`update post set status = 'published' where id = ${b.postId}`);
    expect((await feedback.feedbackSummary()).rows.map((r) => r.calendarId).sort()).toEqual([a.id, b.id].sort());
  });

  it("the SQL source rule is the Calendar's sourceOf for every brief source and kind (D-283)", async () => {
    const { calendarSourceSql } = await import("@/lib/editorial/source-sql");
    for (const kind of ["editorial_idea", "measured"])
      for (const source of [undefined, "", "ml", "analytics", "x", "news", "discovery", "ask", "promotion", "manual", "git", "something-else"]) {
        const brief = source === undefined ? {} : { source };
        const [r] = rowsOf<{ s: string }>(await db.execute(sql`select ${calendarSourceSql("c")} as s from (select ${JSON.stringify(brief)}::jsonb as brief, ${kind}::text as kind) c`));
        expect([kind, source, r!.s]).toEqual([kind, source, cal.sourceOf({ brief, kind })]);
      }
  });

  it("summarises by source and category, compares predicted with measured, and renders the Results view", async () => {
    const a = await published("Article one about storage", "2027-03-01T09:00:00Z");
    const b = await published("Article two about manual work", "2027-03-01T09:00:00Z", null);
    await gsc([a.url, b.url], "2027-03-01", "2027-03-30");
    await feedback.captureTopicOutcomes(new Date("2027-04-02T00:00:00Z"));
    const s = await feedback.feedbackSummary();
    expect(s.rows).toHaveLength(2);
    expect(s.bySource.map((g) => [g.key, g.articles, g.measured, g.clicks28])).toEqual([
      ["manual", 1, 1, 56],
      ["news", 1, 1, 56],
      ["x_trend", 1, 1, 56],
    ]);
    expect(s.agreement).toEqual({ rho: null, n: 1 });
    expect(s.syncedThrough).toEqual({ gsc: "2027-03-30", ga4: null });

    // D-313, D-315: Results is a Calendar sub-page, with its own query keys (rmetric, rsource…).
    const { loadResults, ResultsSection } = await import("@/components/editorial/workspace/ResultsSection");
    const Page = async ({ searchParams }: { searchParams: Promise<Record<string, string>> }) => {
      const raw = await searchParams;
      return ResultsSection({ data: await loadResults(raw), raw, timeZone: "Asia/Kolkata" });
    };
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-04-02T00:00:00Z") });
    try {
      const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
      expect(html).toContain('<section id="results"');
      expect(html).toContain("Articles published");
      expect(html).toContain("Predicted against measured");
      expect(html).toContain("The chart needs two articles"); // only one article has a predicted score
      expect(html).toContain(">56<"); // 28-day clicks in the window column (metric: clicks)
      expect(html).toContain("Next measured on 27 Apr 2027"); // days 29–56 end 26 Apr
      expect(html).toContain("no model trained yet");
      expect(html).toContain(`href="/admin/calendar?open=c:${a.id}"`);
      expect(html).toContain("/api/admin/editorial/results/export");
      // Two sources (manual and the topic's) and one category: the source breakdown is drawn, the category one is not.
      expect(html).toContain("By source");
      expect(html).not.toContain("By category");
      // 2026-12-15: one button size on the page (sm: min-h-9 px-3), and the breakdowns stack, never side by side.
      expect(html).not.toMatch(/min-h-1[12] px-[45]/);
      for (const label of ["Ranking settings", "Export CSV", "Measure and train now", "Apply", "Clicks"]) expect(html).toMatch(new RegExp(`class="[^"]*min-h-9 px-3 text-sm[^"]*"[^>]*>(<[^>]+>)*${label}<`));
      expect(html).not.toContain("xl:grid-cols-2");

      const impressions = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ rmetric: "impressions", rsource: "manual", status: "published" }) }));
      // Its links keep the address's other keys.
      expect(impressions).toContain('href="/admin/calendar?status=published&amp;rperiod=all&amp;rsource=manual&amp;panels=planner%2Cresults#results"');
      expect(impressions).toContain('<input type="hidden" name="status" value="published"/>');
      expect(impressions).toContain(">1,400<");
      expect(impressions).toContain("Article two about manual work");
      expect(impressions).not.toContain("Article one about storage");
    } finally {
      vi.useRealTimers();
    }
  });

  it("Spearman's rho (pure)", () => {
    expect(feedback.spearman([1, 2, 3, 4], [10, 20, 30, 40])).toBe(1);
    expect(feedback.spearman([1, 2, 3, 4], [40, 30, 20, 10])).toBe(-1);
    expect(feedback.spearman([1, 2], [1, 2])).toBeNull();
    expect(feedback.spearman([1, 1, 1], [1, 2, 3])).toBeNull();
  });
});

describe("feedback callbacks for editorial_feedback_flow", () => {
  it("returns the training rows: frozen factors, 28-day clicks, the fixed ranking weights", async () => {
    const a = await published("Article with outcomes", "2026-09-01T09:00:00Z");
    await published("Manual article without factors", "2026-09-01T09:00:00Z", null);
    await gsc([a.url], "2026-09-01", "2026-09-30");
    const r = await feedback.feedbackTrainingCallback({ runId: "run-1" });
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ calendarId: a.id, clicks28: 56, impressions28: 1400, predicted: 0.72, factors: { seo_opportunity: 1, freshness: 0.5, search_intent: null, trending_potential: 0.8, audience_relevance: null, editorial_priority: null } });
    expect(r.weights).toEqual({ seo_opportunity: 0.25, trending_potential: 0.2, audience_relevance: 0.2, freshness: 0.15, search_intent: 0.1, editorial_priority: 0.1 });
    await expect(feedback.feedbackTrainingCallback({})).rejects.toMatchObject({ status: 400 });
  });

  it("activates a model that passed, deactivates it when a retrain does not pass, and refuses a pass without a positive interval", async () => {
    const body = { runId: "run-1", coefficients: { seo_opportunity: 2.1, freshness: 0.2 }, intercept: -1, means: { seo_opportunity: 0.5, freshness: 0.5 }, nSamples: 120 };
    expect(await feedback.feedbackModelCallback({ ...body, passed: true, metrics: { auc_model: 0.9, auc_weights: 0.6, ci_low: 0.12, ci_high: 0.4 }, note: "passed" })).toEqual({ version: 1, active: true, previous: null });
    const { activeTopicModel } = await import("@/lib/editorial/ranking");
    expect(await activeTopicModel()).toMatchObject({ version: 1, coefficients: { seo_opportunity: 2.1 } });
    expect(await feedback.feedbackModelCallback({ ...body, passed: false, metrics: { auc_model: 0.6, auc_weights: 0.62, ci_low: -0.1, ci_high: 0.05 }, note: "not better" })).toEqual({ version: 2, active: false, previous: 1 });
    expect(await activeTopicModel()).toBeNull();
    await expect(feedback.feedbackModelCallback({ ...body, passed: true, metrics: { ci_low: -0.01 }, note: "x" })).rejects.toMatchObject({ status: 400 });
    await expect(feedback.feedbackModelCallback({ ...body, coefficients: { notAFactor: 1 }, passed: false, metrics: {}, note: "x" })).rejects.toMatchObject({ status: 400 });
    // D-368: too few measured articles to learn from: a "pass" is refused and nothing changes.
    await expect(feedback.feedbackModelCallback({ ...body, nSamples: feedback.MIN_TOPIC_OUTCOMES - 1, passed: true, metrics: { ci_low: 0.2 }, note: "x" })).rejects.toMatchObject({ status: 400 });
    const audit = rowsOf<{ action: string }>(await db.execute(sql`select action from audit_log where action like 'editorial.topic_model.%' order by created_at`));
    expect(audit.map((x) => x.action)).toEqual(["editorial.topic_model.activated", "editorial.topic_model.stored"]);
  });
});

/** A row for the pure Results helpers: `clicks28` null means no 28-day window yet. */
function row(id: string, o: { publishedAt?: string; predicted?: number | null; clicks28?: number | null; position?: number | null; sources?: string[]; category?: string | null; collection?: string | null } = {}): OutcomeRow {
  const w = (clicks: number): OutcomeWindow => ({ start: "2027-03-02", end: "2027-03-29", clicks, impressions: clicks * 10, ctr: 0.1, position: o.position === undefined ? 8 : o.position, sessions: null, engagedSessions: null, keyEvents: null });
  return {
    calendarId: id,
    candidateId: null,
    postId: null,
    collection: o.collection === undefined ? "blog" : o.collection,
    title: `Article ${id}`,
    path: null,
    publishedAt: o.publishedAt ?? "2027-03-01T09:00:00.000Z",
    category: o.category === undefined ? "kubernetes" : o.category,
    source: "discovery",
    sourceKinds: o.sources ?? ["news"],
    predicted: o.predicted === undefined ? 0.5 : o.predicted,
    method: "weights",
    d7: null,
    d28: o.clicks28 === null || o.clicks28 === undefined ? null : w(o.clicks28),
    d56: null,
    d90: null,
    cost: { generationUsd: 0, refreshUsd: 0, runs: 0 },
  };
}

describe("Results page helpers (D-216, KAN-64)", () => {
  it("reads the address, falling back to the defaults for anything unknown", () => {
    expect(feedback.parseResultsQuery({})).toEqual({ period: "all", source: "", category: "", collection: "", metric: "clicks", sort: "published", dir: "desc" });
    expect(feedback.parseResultsQuery(new URLSearchParams("period=90&metric=position&sort=d28&dir=asc&source=news&category=k8s&collection=news"))).toEqual({ period: "90", source: "news", category: "k8s", collection: "news", metric: "position", sort: "d28", dir: "asc" });
    expect(feedback.parseResultsQuery({ period: "7", metric: "ctr", sort: "drop table", dir: "sideways" })).toMatchObject({ period: "all", metric: "clicks", sort: "published", dir: "desc" });
  });

  it("filters by period, source (any place the topic was found), category and collection", () => {
    const now = new Date("2027-04-02T00:00:00Z");
    const rows = [row("old", { publishedAt: "2026-12-01T00:00:00Z" }), row("x", { sources: ["x_trend", "news"], category: null }), row("n", { collection: "news" })];
    const q = feedback.parseResultsQuery({});
    expect(feedback.filterOutcomeRows(rows, { ...q, period: "90" }, now).map((r) => r.calendarId)).toEqual(["x", "n"]);
    expect(feedback.filterOutcomeRows(rows, { ...q, source: "x_trend" }, now).map((r) => r.calendarId)).toEqual(["x"]);
    expect(feedback.filterOutcomeRows(rows, { ...q, category: "none" }, now).map((r) => r.calendarId)).toEqual(["x"]);
    expect(feedback.filterOutcomeRows(rows, { ...q, collection: "news" }, now).map((r) => r.calendarId)).toEqual(["n"]);
  });

  it("says when a window is measured, when it is due, and when it waits for synced data", () => {
    const r = row("a", { clicks28: 10 }); // published 1 Mar: days 1–7 end 8 Mar, days 29–56 end 26 Apr
    expect(feedback.windowEnd(r.publishedAt, "d7")).toBe("2027-03-08");
    expect(feedback.windowStatus(r, "d28", "2027-04-02")).toEqual({ state: "measured" });
    expect(feedback.windowStatus(r, "d56", "2027-04-02")).toEqual({ state: "due", on: "2027-04-27" });
    expect(feedback.windowStatus(r, "d7", "2027-04-02")).toEqual({ state: "waiting", through: "2027-03-08" });
    expect(feedback.metricOf(r.d28, "impressions")).toBe(100);
    expect(feedback.metricOf(r.d28, "sessions")).toBeNull();
    expect(feedback.metricOf(null, "clicks")).toBeNull();
  });

  it("flags articles far better or worse than predicted, only with three or more", () => {
    const rows = [row("low-pred-high-clicks", { predicted: 0.1, clicks28: 90 }), row("mid", { predicted: 0.5, clicks28: 50 }), row("high-pred-low-clicks", { predicted: 0.9, clicks28: 5 }), row("unmeasured", { predicted: 0.2, clicks28: null })];
    expect(feedback.performanceFlags(rows)).toEqual({ "low-pred-high-clicks": "over", "high-pred-low-clicks": "under" });
    expect(feedback.performanceFlags(rows.slice(0, 2))).toEqual({});
  });

  it("sorts by any column with missing values last in both directions", () => {
    const rows = [row("a", { clicks28: 5, position: 12 }), row("b", { clicks28: null }), row("c", { clicks28: 50, position: 3 })];
    const ids = (sort: "d28" | "predicted", dir: "asc" | "desc", metric: "clicks" | "position" = "clicks") => feedback.sortOutcomeRows(rows, { sort, dir, metric }).map((r) => r.calendarId);
    expect(ids("d28", "desc")).toEqual(["c", "a", "b"]);
    expect(ids("d28", "asc")).toEqual(["a", "c", "b"]);
    expect(ids("d28", "asc", "position")).toEqual(["c", "a", "b"]);
  });

  it("works out the headline figures, the agreement in words and the next 28-day measurement", () => {
    expect([0.8, 0.5, 0.3, 0.2, 0.1, -0.4, null].map(feedback.agreementLabel)).toEqual(["good", "good", "weak", "weak", "none", "none", null]);
    const rows = [row("a", { predicted: 0.2, clicks28: 10, position: 10 }), row("b", { predicted: 0.5, clicks28: 20, position: 6 }), row("c", { predicted: 0.8, clicks28: 30, position: null }), row("d", { publishedAt: "2027-03-20T08:00:00Z", clicks28: null })];
    const k = feedback.resultsKpis(rows, [{ version: 2, active: true, nSamples: 30, metrics: {}, note: null, createdAt: "2027-03-01T00:00:00.000Z" }], "2027-04-02");
    expect(k).toMatchObject({ published: 4, measured28: 3, meanClicks28: 20, meanPosition28: 8, agreement: { rho: 1, n: 3, label: "good" }, activeModel: { version: 2 } });
    expect(k.nextDue28).toBe("2027-04-18"); // published 20 Mar: days 1–28 end 17 Apr
  });
});

describe("90-day results, ranking queries, cost and suggested actions (D-351)", () => {
  it("measures the first 90 days with ranking queries, adds LiteLLM cost per article and suggests consolidating overlapping articles", async () => {
    const a = await published("Kubernetes 1.36 removes in-tree volume plugins", "2027-03-01T09:00:00Z");
    const b = await published("Migrating off in-tree volume plugins", "2027-03-01T09:00:00Z", null);
    await gsc([a.url, b.url], "2027-03-01", "2027-06-01");
    for (const q of ["in-tree volume plugins", "csi migration", "kubernetes 1.36 storage", "only a"]) {
      await db.execute(sql`insert into seo_gsc_query_daily (date, query, page, search_type, device, country, clicks, impressions, ctr, position) values ('2027-05-01', ${q}, ${a.url}, 'web', 'DESKTOP', 'ind', 1, 10, 0.1, 8)`);
      if (q !== "only a") await db.execute(sql`insert into seo_gsc_query_daily (date, query, page, search_type, device, country, clicks, impressions, ctr, position) values ('2027-05-01', ${q}, ${b.url}, 'web', 'DESKTOP', 'ind', 1, 10, 0.1, 9)`);
    }
    // Two linked flow runs: one before publication (generation), one after (a refresh); an unlinked site-wide run is not counted.
    // KAN-159 (D-394): the drafting run was retried (its failed first attempt cost 0.08) and started a research run (0.05).
    await db.execute(sql`insert into seo_flow_runs (run_id, flow_name, target_id, status, cost_usd, attempts, started_at, triggered_by, calendar_ids) values ('aaaaaaaa-0000-4000-8000-000000000001', 'draft_article_flow', 'x', 'succeeded', 0.42, '[{"attempt": 1, "status": "failed", "cost_usd": 0.08}]'::jsonb, '2027-02-28T10:00:00Z', 'manual', ${`{${a.id}}`}::text[])`);
    await db.execute(sql`insert into seo_flow_runs (run_id, flow_name, target_id, status, cost_usd, started_at, triggered_by, parent_run_id) values (gen_random_uuid(), 'content_research_flow', 'r', 'succeeded', 0.05, '2027-02-28T10:05:00Z', 'flow', 'aaaaaaaa-0000-4000-8000-000000000001')`);
    await db.execute(sql`insert into seo_flow_runs (run_id, flow_name, target_id, status, cost_usd, started_at, triggered_by, article_ids) values (gen_random_uuid(), 'refresh_article_flow', 'y', 'succeeded', 0.1, '2027-04-10T10:00:00Z', 'manual', ${`{${a.postId}}`}::text[])`);
    await db.execute(sql`insert into seo_flow_runs (run_id, flow_name, target_id, status, cost_usd, started_at, triggered_by) values (gen_random_uuid(), 'site_audit_flow', 'site', 'succeeded', 5, '2027-03-10T10:00:00Z', 'cron')`);

    await feedback.captureTopicOutcomes(new Date("2027-06-02T00:00:00Z"));
    const o = rowsOf<{ d90: OutcomeWindow | null }>(await db.execute(sql`select d90 from seo_topic_outcomes where calendar_id = ${a.id}`))[0]!;
    expect(o.d90).toMatchObject({ start: "2027-03-02", end: "2027-05-30", clicks: 180, impressions: 4500, rankingKeywords: 4 });

    const v = await feedback.resultsView(feedback.parseResultsQuery({}), new Date("2027-06-02T00:00:00Z"));
    const row = v.rows.find((r) => r.calendarId === a.id)!;
    expect(row.cost).toEqual({ generationUsd: 0.55, refreshUsd: 0.1, runs: 3 });
    expect(v.rows.find((r) => r.calendarId === b.id)!.cost).toEqual({ generationUsd: 0, refreshUsd: 0, runs: 0 });
    expect(v.actions[a.id]).toMatchObject({ action: "consolidate" });
    expect(v.actions[a.id]!.reason).toContain("Shares 3 search queries with “Migrating off in-tree volume plugins”");

    const { ResultsSection } = await import("@/components/editorial/workspace/ResultsSection");
    const html = renderToStaticMarkup(ResultsSection({ data: { q: v.query, view: v }, raw: {}, timeZone: "UTC" }));
    expect(html).toContain("First 90 days");
    expect(html).toContain("Suggested: Consolidate");
    expect(html).toContain("AI cost $0.55 to write, $0.10 on refreshes");
    // KAN-159: the period's AI cost is one expandable section of the Results page (no tab, no new page).
    expect(html).toContain('data-testid="cost-overview"');
    expect(html).toMatch(/<summary[^>]*>AI cost: \$/);
    // D-370: the suggestion opens the article's Calendar item, not a page outside the Calendar.
    expect(html).toContain(`href="/admin/calendar?open=c:${a.id}">Act on it in the Calendar item`);
    expect(html).not.toContain(`href="/admin/keywords?view=cannibalization"`);
  });

  it("the Calendar item shows the same report as its Results row, and links on to where to act (D-370)", async () => {
    const a = await published("Kubernetes 1.36 removes in-tree volume plugins", "2027-03-01T09:00:00Z");
    const b = await published("Migrating off in-tree volume plugins", "2027-03-01T09:00:00Z", null);
    await gsc([a.url, b.url], "2027-03-01", "2027-06-01");
    for (const q of ["in-tree volume plugins", "csi migration", "kubernetes 1.36 storage"]) {
      for (const url of [a.url, b.url]) await db.execute(sql`insert into seo_gsc_query_daily (date, query, page, search_type, device, country, clicks, impressions, ctr, position) values ('2027-05-01', ${q}, ${url}, 'web', 'DESKTOP', 'ind', 1, 10, 0.1, 8)`);
    }
    await feedback.captureTopicOutcomes(new Date("2027-06-02T00:00:00Z"));
    const v = await feedback.resultsView(feedback.parseResultsQuery({}), new Date("2027-06-02T00:00:00Z"));

    const item = (await feedback.outcomeForItem(a.id))!;
    expect(item.row).toEqual(v.rows.find((r) => r.calendarId === a.id));
    expect(item.action).toEqual(v.actions[a.id]);
    expect(item.action).toMatchObject({ action: "consolidate" });
    // An item with no measured outcome has no report.
    expect(await feedback.outcomeForItem("00000000-0000-0000-0000-000000000000")).toBeNull();

    const { ItemResults } = await import("@/components/editorial/workspace/RecordDetails");
    const html = renderToStaticMarkup(ItemResults({ outcome: item, today: "2027-06-02" }));
    expect(html).toContain("First 7 days:");
    expect(html).toContain("First 90 days:");
    expect(html).toContain("Suggested next step: Consolidate.");
    expect(html).toContain(`href="/admin/keywords?view=cannibalization">Open the overlapping queries`);

    // An article with too little data says so instead of suggesting anything.
    const quiet = renderToStaticMarkup(ItemResults({ outcome: { ...item, action: null }, today: "2027-06-02" }));
    expect(quiet).toContain("No suggested next step");
  });
});

describe("suggested editorial actions (pure, D-351)", () => {
  const w = (o: Partial<OutcomeWindow>): OutcomeWindow => ({ start: "2027-03-02", end: "2027-03-29", clicks: 0, impressions: 0, ctr: null, position: null, sessions: null, engagedSessions: null, keyEvents: null, ...o });
  const base = { collection: "blog", d56: null, d90: null } as const;
  let suggest: typeof import("@/lib/editorial/outcome-actions").suggestOutcomeAction;
  beforeEach(async () => {
    suggest = (await import("@/lib/editorial/outcome-actions")).suggestOutcomeAction;
  });

  it("suggests nothing before 28 days or on too little data", () => {
    expect(suggest({ ...base, d28: null })).toBeNull();
    expect(suggest({ ...base, d28: w({ clicks: 5, impressions: 80, ctr: 0.06, position: 12 }) })).toBeNull(); // under 100 impressions
    expect(suggest({ ...base, d28: w({ clicks: 50, impressions: 900, ctr: 0.055, position: 4 }) })).toBeNull(); // doing fine
    expect(suggest({ ...base, d28: w({ impressions: 100 }) }, { sharedQueries: 2, otherTitle: "x" })).toBeNull(); // 2 shared queries is not enough
  });

  it("maps each pattern to one editorial action", () => {
    expect(suggest({ ...base, d28: w({ impressions: 900, clicks: 30, ctr: 0.03, position: 6 }) }, { sharedQueries: 3, otherTitle: null })?.action).toBe("consolidate");
    expect(suggest({ ...base, d28: w({ clicks: 40, impressions: 800, ctr: 0.05, position: 5 }), d56: w({ clicks: 20, impressions: 600 }) })).toMatchObject({ action: "refresh", reason: expect.stringContaining("50% lower") });
    expect(suggest({ ...base, collection: "news", d28: w({ clicks: 40, impressions: 800, ctr: 0.05, position: 5 }), d56: w({ clicks: 2, impressions: 60 }) })?.action).not.toBe("refresh"); // news is expected to fade
    expect(suggest({ ...base, d28: w({ clicks: 15, impressions: 30, ctr: 0.5, position: 3 }), d56: w({ clicks: 1 }) })?.action).not.toBe("refresh"); // under 20 clicks
    expect(suggest({ ...base, d28: w({ clicks: 2, impressions: 400, ctr: 0.005, position: 4 }) })?.action).toBe("review_intent");
    expect(suggest({ ...base, d28: w({ clicks: 3, impressions: 300, ctr: 0.01, position: 13 }) })?.action).toBe("improve_article");
    expect(suggest({ ...base, d28: w({ clicks: 0, impressions: 150, ctr: 0, position: 34 }) })?.action).toBe("add_internal_links");
    expect(suggest({ ...base, d28: w({ impressions: 12, position: 40 }) })).toMatchObject({ action: "review_intent", reason: expect.stringContaining("Only 12 impressions") });
    // The 90-day window, once measured, is what the position rules read.
    expect(suggest({ ...base, d28: w({ clicks: 3, impressions: 300, ctr: 0.01, position: 13 }), d90: w({ clicks: 80, impressions: 2000, ctr: 0.04, position: 6 }) })).toBeNull();
  });

  it("says where each action is taken, and the Calendar item is the first stop (D-370)", async () => {
    const m = await import("@/lib/editorial/outcome-actions");
    expect(m.calendarItemHref("abc")).toBe("/admin/calendar?open=c:abc");
    expect([m.actionHref("refresh", "p1"), m.actionPlace("refresh")]).toEqual(["/admin/posts/p1", "Open in the editor"]);
    expect([m.actionHref("consolidate", "p1"), m.actionPlace("consolidate")]).toEqual(["/admin/keywords?view=cannibalization", "Open the overlapping queries"]);
    expect([m.actionHref("add_internal_links", "p1"), m.actionPlace("add_internal_links")]).toEqual(["/admin/links/suggestions", "Open link suggestions"]);
  });
});

describe("Results CSV export (D-216)", () => {
  it("exports the filtered articles with every window number, admins only, formula-safe", async () => {
    const a = await published("=HYPERLINK(\"x\") Article one", "2027-03-01T09:00:00Z");
    await published("Article two about manual work", "2027-03-01T09:00:00Z", null);
    await gsc([a.url], "2027-03-01", "2027-03-30");
    await feedback.captureTopicOutcomes(new Date("2027-04-02T00:00:00Z"));
    const { GET } = await import("@/app/api/admin/editorial/results/export/route");
    const url = "http://localhost/api/admin/editorial/results/export?source=x_trend";

    currentUser = null;
    expect((await GET(new Request(url))).status).toBe(401);
    currentUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() } as SessionUser;
    const res = await GET(new Request(url));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    const lines = (await res.text()).trim().split("\n");
    expect(lines[0]).toContain("title,path,published_at,collection,category,sources,predicted,method,vs_prediction,suggested_action,generation_cost_usd,refresh_cost_usd,ai_cited_answers,ai_answers,ai_citations_lost,d7_start,d7_end,d7_clicks");
    expect(lines[0]).toContain(",d90_start,d90_end,d90_clicks,d90_impressions,d90_ctr,d90_position,d90_sessions,d90_engaged_sessions,d90_key_events,d90_ranking_keywords");
    expect(lines).toHaveLength(2); // only the article found on X
    expect(lines[1]).toMatch(/^"'=HYPERLINK\(""x""\) Article one",/);
    expect(lines[1]).toContain(",x_trend news,0.72,weights,,,0,0,0,0,0,2027-03-02,2027-03-08,14,350,");
    currentUser = null;
  });
});

describe("AI citations per article (D-360)", () => {
  const P = (n: number, provider = "claude") => ({ promptId: `p${n}`, prompt: `prompt ${n}`, provider: provider as "claude", runOn: "", cited: false });

  it("summarizes the answers and reports a lost citation only with enough history", async () => {
    const { summarizeCitations } = await import("@/lib/seo-intel/ai-citations");
    const weeks = (cited: boolean[], base = P(1)) => cited.map((c, i) => ({ ...base, runOn: `2027-03-0${i + 1}`, cited: c }));
    // Cited twice, then left out twice: lost, with the last citing day.
    const lost = summarizeCitations([...weeks([true, true, false, false]), ...weeks([false, true], P(2, "perplexity"))]);
    expect(lost).toMatchObject({ citedAnswers: 3, answers: 6, prompts: 2, providers: ["claude", "perplexity"], lastCitedOn: "2027-03-02" });
    expect(lost.lost).toEqual([{ prompt: "prompt 1", provider: "claude", lastCitedOn: "2027-03-02" }]);
    // One earlier citation, or only one answer without it: not enough to say.
    expect(summarizeCitations(weeks([true, false, false])).lost).toEqual([]);
    expect(summarizeCitations(weeks([true, true, false])).lost).toEqual([]);
    expect(summarizeCitations(weeks([true, true, false, true])).lost).toEqual([]);
  });

  it("matches cited URLs to articles by path, ignores errors and other pages, and shows it in Results and the CSV", async () => {
    const a = await published("Kubernetes 1.36 removes in-tree volume plugins", "2027-03-01T09:00:00Z");
    const b = await published("Migrating off in-tree volume plugins", "2027-03-01T09:00:00Z", null);
    await gsc([a.url, b.url], "2027-03-01", "2027-04-01");
    await feedback.captureTopicOutcomes(new Date("2027-04-02T00:00:00Z"));
    const [p] = rowsOf<{ id: string }>(await db.execute(sql`insert into seo_ai_prompts (prompt) values ('how to migrate in-tree volumes') returning id`));
    const answer = (provider: string, day: string, urls: string[], error: string | null = null) =>
      db.execute(sql`insert into seo_ai_answers (prompt_id, provider, run_on, cited, cited_urls, error) values (${p!.id}, ${provider}, ${day}, ${urls.length > 0}, ${JSON.stringify(urls)}::jsonb, ${error})`);
    // Claude cited article a (with a query string and a trailing slash) for two weeks, then not for two: lost.
    await answer("claude", "2027-03-05", [`${a.url}/?utm=x`]);
    await answer("claude", "2027-03-12", [`${a.url}#intro`]);
    await answer("claude", "2027-03-19", []);
    await answer("claude", "2027-03-26", ["https://jithendar.com/about"]);
    // Perplexity cited it once; Google errored (not an answer); an old answer is outside the window.
    await answer("perplexity", "2027-03-26", [a.url.replace("https://", "http://")]);
    await answer("google_ai_overview", "2027-03-26", [a.url], "no_ai_overview");
    await answer("chatgpt", "2026-12-01", [a.url]);

    const v = await feedback.resultsView({ period: "all", source: "", category: "", collection: "", metric: "clicks", sort: "published", dir: "desc" }, new Date("2027-04-02T00:00:00Z"));
    expect(v.aiCitations[b.id]).toBeUndefined();
    expect(v.aiCitations[a.id]).toMatchObject({ citedAnswers: 3, answers: 5, prompts: 1, providers: ["claude", "perplexity"], lastCitedOn: "2027-03-26" });
    expect(v.aiCitations[a.id]!.lost).toEqual([{ prompt: "how to migrate in-tree volumes", provider: "claude", lastCitedOn: "2027-03-12" }]);

    const { ResultsSection } = await import("@/components/editorial/workspace/ResultsSection");
    const html = renderToStaticMarkup(ResultsSection({ data: { q: v.query, view: v }, raw: {}, timeZone: "UTC" }));
    expect(html).toContain("Cited by AI in 3 of 5 answers (Claude, Perplexity), last on 26 Mar 2027.");
    expect(html).toContain("Check freshness");
    expect(html).toContain("Claude stopped citing it for “how to migrate in-tree volumes” after 12 Mar 2027.");
  });
});
