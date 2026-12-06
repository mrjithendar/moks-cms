import { sql } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { OutcomeWindow } from "@/lib/editorial/feedback";
import { freshDb } from "./db-helpers";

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
    expect(o.d7).toEqual({ start: "2027-03-02", end: "2027-03-08", clicks: 14, impressions: 350, ctr: 0.04, position: 8, sessions: null, engagedSessions: null, keyEvents: null });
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

    const Page = (await import("@/app/admin/(growth)/calendar/results/page")).default as unknown as () => Promise<React.ReactElement>;
    const html = renderToStaticMarkup(await Page());
    expect(html).toContain("Predicted against measured");
    expect(html).toContain("56 clicks");
    expect(html).toContain("not yet");
    expect(html).toContain("No topic model yet");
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
    const audit = rowsOf<{ action: string }>(await db.execute(sql`select action from audit_log where action like 'editorial.topic_model.%' order by created_at`));
    expect(audit.map((x) => x.action)).toEqual(["editorial.topic_model.activated", "editorial.topic_model.stored"]);
  });
});
