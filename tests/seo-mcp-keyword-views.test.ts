import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDbForTests, type Db } from "@/db";
import { freshDb } from "./db-helpers";
import { settingsInput } from "./seo-fixtures";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const { data } = await import("@/lib/seo-agent/callbacks-v4");
const K = await import("@/lib/seo-intel/keywords");
const { serpHistory } = await import("@/lib/seo-intel/dataforseo");
const { saveSeoSettings } = await import("@/lib/seo-intel/settings");

/**
 * The admin MCP's get_keyword_opportunities read model (GET /data/keywords): cannibalization and content gaps answer
 * with the same functions as the Keyword opportunities page (not the keyword table), paged for seo-agent's cursor;
 * gaps carry DataForSEO's numbers for the cluster head and the "Asked on site" questions. And get_tracked_keywords
 * returns every stored top result, not the first five.
 */
const ASOF = "2026-11-08";
const day = (n: number) => new Date(Date.parse(`${ASOF}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
let db: Db;
const env = { ...process.env };

async function seed(query: string, page: string, o: { days: number; impressions: number; clicks?: number; position: number }) {
  const rows = [];
  for (let d = 0; d < o.days; d++) rows.push(sql`(${day(d)}, ${`https://jithendar.com${page}`}, ${query}, 'web', 'mobile', 'ind', ${o.clicks ?? 0}, ${o.impressions}, ${(o.clicks ?? 0) / o.impressions}, ${o.position})`);
  await db.execute(sql`insert into seo_gsc_query_daily (date, page, query, search_type, device, country, clicks, impressions, ctr, position) values ${sql.join(rows, sql`, `)}`);
}
const cluster = (id: number, parent: string, queries: string[]) => db.execute(sql`insert into seo_query_clusters (query, cluster_id, parent_topic, source) values ${sql.join(queries.map((q) => sql`(${q}, ${id}, ${parent}, 'rule')`), sql`, `)}`);
const metrics = (query: string, volume: number | null, kd: number | null, intent: string | null) =>
  db.execute(sql`insert into seo_keyword_metrics (query, location_code, language_code, search_volume, keyword_difficulty, main_intent) values (${query}, 2356, 'en', ${volume}, ${kd}, ${intent})`);
const kw = async (params: Record<string, string>) => (await data("keywords", new URLSearchParams(params))) as Record<string, unknown> & { total: number; rows: Record<string, unknown>[] };

beforeEach(async () => {
  db = await freshDb();
  await saveSeoSettings(settingsInput(), "admin");
  process.env.SITE_URL = "https://jithendar.com";
});
afterEach(() => {
  process.env = { ...env };
  setDbForTests(undefined);
});

describe("get_keyword_opportunities: cannibalization", () => {
  beforeEach(async () => {
    // Three queries split across two pages (28 days each); one looks like personal data.
    await seed("istio mtls", "/blog/istio", { days: 28, impressions: 10, clicks: 1, position: 6 });
    await seed("istio mtls", "/blog/mesh", { days: 28, impressions: 8, position: 7 });
    await seed("argo rollouts canary", "/blog/argo", { days: 28, impressions: 4, position: 9 });
    await seed("argo rollouts canary", "/blog/rollouts", { days: 28, impressions: 2, position: 14 });
    await seed("mail me at someone@example.org", "/blog/a", { days: 28, impressions: 3, position: 20 });
    await seed("mail me at someone@example.org", "/blog/b", { days: 28, impressions: 3, position: 21 });
    // One page only: not cannibalization (it was in the keyword table's "every query" fallback before).
    await seed("helm values schema", "/blog/helm", { days: 28, impressions: 30, position: 2 });
  });

  it("answers with the split per query (not the keyword table), safe queries only, and a total for the cursor", async () => {
    const r = await kw({ view: "cannibalization", limit: "25", offset: "0" });
    expect(r).toMatchObject({ view: "cannibalization", source: "Google Search Console (web)", period: { start: day(27), end: ASOF }, total: 3 });
    expect(r.notes).toMatch(/share = /);
    expect(r.rows.map((x) => x.query)).toEqual(["istio mtls", "argo rollouts canary"]); // the personal-data query is dropped
    const istio = r.rows[0] as { impressions: number; pages: { page: string; share: number; impressions: number; daysTop: number }[]; volatility: number; fix: { action: string } };
    expect(istio.impressions).toBe(504);
    expect(istio.pages.map((x) => [x.page, x.impressions, x.daysTop])).toEqual([["https://jithendar.com/blog/istio", 280, 28], ["https://jithendar.com/blog/mesh", 224, 0]]);
    expect(istio.pages[0]!.share).toBeCloseTo(280 / 504);
    expect(istio.volatility).toBe(0);
    expect(istio.fix.action).toBe("consolidate");
    expect(r.rows.some((x) => x.query === "helm values schema")).toBe(false);
  });

  it("pages by query in SQL with the agent's own limit and offset", async () => {
    const first = await kw({ view: "cannibalization", limit: "1", offset: "0" });
    expect(first.total).toBe(3);
    expect(first.rows.map((x) => x.query)).toEqual(["istio mtls"]);
    const second = await kw({ view: "cannibalization", limit: "1", offset: "1" });
    expect(second.rows.map((x) => x.query)).toEqual(["argo rollouts canary"]);
    expect((await kw({ view: "cannibalization", limit: "1", offset: "2" })).rows).toEqual([]); // the unsafe one, dropped
    // min_impressions = the query's total: istio mtls (504) only
    expect((await kw({ view: "cannibalization", min_impressions: "200" })).rows.map((x) => x.query)).toEqual(["istio mtls"]);
    // q (contains) narrows the queries, and the total with them
    expect(await kw({ view: "cannibalization", q: "ROLLOUTS" })).toMatchObject({ total: 1, rows: [expect.objectContaining({ query: "argo rollouts canary" })] });
    // The admin page's list ignores the offset (it does not page)
    expect((await K.cannibalization(K.parseKwParams({ view: "cannibalization", offset: "1" }))).map((x) => x.query)[0]).toBe("istio mtls");
  });
});

describe("get_keyword_opportunities: content gaps", () => {
  beforeEach(async () => {
    // Cluster 1: the parent topic has no metrics → the highest-impression query that has them is the head.
    await seed("gpu scheduling kubernetes", "/blog/gpu", { days: 28, impressions: 10, position: 25 });
    await seed("kubernetes gpu scheduler", "/blog/gpu", { days: 28, impressions: 5, position: 22 });
    await seed("volcano gpu scheduling", "/blog/gpu", { days: 28, impressions: 2, position: 28 });
    await cluster(1, "gpu scheduling kubernetes", ["gpu scheduling kubernetes", "kubernetes gpu scheduler", "volcano gpu scheduling"]);
    await metrics("kubernetes gpu scheduler", 1300, 41, "informational");
    await metrics("volcano gpu scheduling", 90, 12, "informational");
    // Cluster 2: the parent topic has metrics → it is the head, though another query has more impressions.
    await seed("terraform state lock", "/blog/tf", { days: 28, impressions: 3, position: 30 });
    await seed("terraform state locking dynamodb", "/blog/tf", { days: 28, impressions: 6, position: 18 });
    await cluster(2, "terraform state lock", ["terraform state lock", "terraform state locking dynamodb"]);
    await metrics("terraform state lock", 720, 30, "informational");
    await metrics("terraform state locking dynamodb", 2400, 55, "commercial");
    // Cluster 3: a metrics row with no data (kept so it is not bought again) → no head, nulls.
    await seed("helm chart testing", "/blog/helm", { days: 28, impressions: 4, position: 40 });
    await cluster(3, "helm chart testing", ["helm chart testing"]);
    await metrics("helm chart testing", null, null, null);
    // Cluster 4: the parent topic looks like personal data → never returned.
    await seed("call me +1 555 123 4567", "/blog/x", { days: 28, impressions: 8, position: 50 });
    await cluster(4, "call me +1 555 123 4567", ["call me +1 555 123 4567"]);
    // Cluster 5: a page already ranks well → not a gap.
    await seed("istio mtls", "/blog/istio", { days: 28, impressions: 20, position: 4 });
    await cluster(5, "istio mtls", ["istio mtls"]);
    // Asked on site: one safe cluster; one whose label is personal data but which has a safe question.
    await db.execute(sql`insert into seo_ask_gaps (normalized, sample_question, asked, cluster_id, cluster_label) values
      ('how to schedule gpu workloads volcano', 'How to schedule GPU workloads with Volcano?', 3, 11, 'how to schedule gpu workloads volcano'),
      ('email me at a@b.co about etcd', 'email me at a@b.co about etcd', 5, 12, 'email me at a@b.co about etcd'),
      ('how do i rotate etcd certificates', 'How do I rotate etcd certificates?', 1, 12, 'email me at a@b.co about etcd')`);
  });

  it("answers with the content gaps (not the keyword table), the head's DataForSEO numbers and each top query's own", async () => {
    const r = await kw({ view: "gaps", limit: "25", offset: "0" });
    expect(r).toMatchObject({ view: "gaps", source: "Google Search Console (web)", period: { start: day(27), end: ASOF }, total: 4 });
    expect(r.notes).toMatch(/at least 50 impressions/);
    expect(r.rows.map((x) => x.parentTopic)).toEqual(["gpu scheduling kubernetes", "terraform state lock", "helm chart testing"]);
    const [gpu, tf, helm] = r.rows;
    expect(gpu).toMatchObject({ clusterId: 1, queries: 3, impressions: 476, clicks: 0, bestPosition: 22, headQuery: "kubernetes gpu scheduler", volume: 1300, difficulty: 41, intent: "informational" });
    expect(gpu!.topQueries).toEqual([
      { query: "gpu scheduling kubernetes", volume: null, difficulty: null },
      { query: "kubernetes gpu scheduler", volume: 1300, difficulty: 41 },
      { query: "volcano gpu scheduling", volume: 90, difficulty: 12 },
    ]);
    expect(tf).toMatchObject({ headQuery: "terraform state lock", volume: 720, difficulty: 30, intent: "informational" });
    expect(tf!.topQueries).toEqual([{ query: "terraform state locking dynamodb", volume: 2400, difficulty: 55 }, { query: "terraform state lock", volume: 720, difficulty: 30 }]);
    expect(helm).toMatchObject({ headQuery: null, volume: null, difficulty: null, intent: null });
    // q matches a cluster by its parent topic or any of its queries
    expect((await kw({ view: "gaps", q: "volcano" })).rows.map((x) => x.clusterId)).toEqual([1]);
    expect(await kw({ view: "gaps", q: "terraform state lock" })).toMatchObject({ total: 1, rows: [expect.objectContaining({ clusterId: 2 })] });
    expect((await kw({ view: "gaps", q: "100%_" })).total).toBe(0);
  });

  it("sends the 'Asked on site' clusters with the first page only, under their own source, never a personal-data label", async () => {
    const r = await kw({ view: "gaps" });
    const asked = r.askedOnSite as { source: string; clusters: { clusterId: number; label: string; asked: number; status: string; onCalendar: boolean; questions: { question: string; asked: number }[] }[] };
    expect(asked.source).toMatch(/^Ask the Blog/);
    expect(asked.clusters).toEqual([
      expect.objectContaining({ clusterId: 11, label: "how to schedule gpu workloads volcano", asked: 3, status: "open", onCalendar: false, questions: [expect.objectContaining({ question: "How to schedule GPU workloads with Volcano?", asked: 3 })] }),
      expect.objectContaining({ clusterId: 12, label: "How do I rotate etcd certificates?", asked: 1, questions: [expect.objectContaining({ question: "How do I rotate etcd certificates?" })] }),
    ]);
    expect(JSON.stringify(r)).not.toContain("a@b.co");
    expect(JSON.stringify(r)).not.toContain("555 123");
    const page2 = await kw({ view: "gaps", limit: "2", offset: "2" });
    expect(page2.total).toBe(4);
    expect(page2.rows.map((x) => x.parentTopic)).toEqual(["helm chart testing"]); // the 4th (personal data) is dropped
    expect("askedOnSite" in page2).toBe(false);
    const page1 = await kw({ view: "gaps", limit: "2", offset: "0" });
    expect(page1.rows.map((x) => x.parentTopic)).toEqual(["gpu scheduling kubernetes", "terraform state lock"]);
  });

  it("keeps the admin page's shape: topQueries as text, the metrics alongside", async () => {
    const [gpu] = await K.contentGaps(K.parseKwParams({ view: "gaps", offset: "5" })); // the page does not page
    expect(gpu!.topQueries).toEqual(["gpu scheduling kubernetes", "kubernetes gpu scheduler", "volcano gpu scheduling"]);
    expect(gpu!.topQueryMetrics.map((m) => m.query)).toEqual(gpu!.topQueries);
    expect(gpu).toMatchObject({ headQuery: "kubernetes gpu scheduler", volume: 1300, difficulty: 41, intent: "informational" });
  });
});

describe("get_tracked_keywords: every stored top result", () => {
  it("returns all ten results, so the domains ranking above the site are complete when it ranks 6–10", async () => {
    await db.execute(sql`insert into seo_tracked_keywords (query) values ('argo cd sync waves')`);
    const top = Array.from({ length: 10 }, (_, i) => ({ position: i + 1, domain: i === 7 ? "jithendar.com" : `site${i + 1}.example`, url: `https://${i === 7 ? "jithendar.com" : `site${i + 1}.example`}/p`, title: `Result ${i + 1}` }));
    await db.execute(sql`insert into seo_serp_ranks (query, checked_on, location_code, language_code, position, url, ai_overview, top_results) values ('argo cd sync waves', current_date - 1, 2356, 'en', 8, 'https://jithendar.com/p', false, ${JSON.stringify(top)}::jsonb)`);
    const serp = await serpHistory(["argo cd sync waves"]);
    expect(serp.get("argo cd sync waves")!.latest!.top).toHaveLength(10);
    const r = (await data("tracked-keywords", new URLSearchParams())) as { rows: { google: { position: number; top: { position: number; domain: string }[] } }[] };
    const g = r.rows[0]!.google;
    expect(g.position).toBe(8);
    expect(g.top.filter((x) => x.position < g.position).map((x) => x.domain)).toEqual(["site1.example", "site2.example", "site3.example", "site4.example", "site5.example", "site6.example", "site7.example"]);
    expect(g.top.at(-1)).toEqual({ position: 10, domain: "site10.example", url: "https://site10.example/p", title: "Result 10" });
  });
});
