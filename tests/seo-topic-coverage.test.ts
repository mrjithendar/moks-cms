import { sql } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { freshDb } from "./db-helpers";
import { settingsInput } from "./seo-fixtures";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }), usePathname: () => "/admin/calendar" }));

const { coverageAction, topicCoveragePage } = await import("@/lib/seo-intel/topic-coverage");
const { saveSeoSettings } = await import("@/lib/seo-intel/settings");

/**
 * Phase 14 (D-359): topic cluster coverage. Each query cluster's share of Search Console impressions on page one, the
 * pages and articles serving it, the Calendar items planned for it, and the suggested action; thin clusters are left
 * out, the biggest uncovered demand comes first, and paging is done in SQL.
 */
const ASOF = "2026-11-08";
const day = (n: number) => new Date(Date.parse(`${ASOF}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
let db: Db;

async function seed(query: string, page: string, o: { impressions: number; clicks?: number; position: number; days?: number }) {
  const rows = [];
  for (let d = 0; d < (o.days ?? 10); d++) rows.push(sql`(${day(d)}, ${`https://jithendar.com${page}`}, ${query}, 'web', 'mobile', 'ind', ${o.clicks ?? 0}, ${o.impressions}, ${(o.clicks ?? 0) / o.impressions}, ${o.position})`);
  await db.execute(sql`insert into seo_gsc_query_daily (date, page, query, search_type, device, country, clicks, impressions, ctr, position) values ${sql.join(rows, sql`, `)}`);
}
const cluster = (id: number, parent: string, queries: string[]) =>
  db.execute(sql`insert into seo_query_clusters (query, cluster_id, parent_topic, source) values ${sql.join(queries.map((q) => sql`(${q}, ${id}, ${parent}, 'rule')`), sql`, `)}`);

beforeEach(async () => {
  db = await freshDb();
  await saveSeoSettings(settingsInput(), "admin"); // content-gap minimum: 50 impressions
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
  const [post] = await db
    .insert(schema.post)
    .values({ collection: "blog", slug: "istio-mtls", title: "Istio mTLS", description: "d", body: "b", category: "kubernetes", tags: [], contentType: "tutorial", status: "published", publishedAt: new Date("2026-05-01T00:00:00Z"), authorId: "admin" })
    .returning();
  await db.execute(sql`insert into seo_url_map (url, path, article_id) values ('https://jithendar.com/blog/istio-mtls', '/blog/istio-mtls', ${post!.id})`);

  // Istio mTLS: two of three queries on page one (most of the impressions), two pages, one an article: covered.
  await cluster(1, "istio mtls", ["istio mtls", "istio mtls strict", "istio mtls permissive mode"]);
  await seed("istio mtls", "/blog/istio-mtls", { impressions: 30, position: 4 });
  await seed("istio mtls strict", "/blog/mesh", { impressions: 10, position: 8 });
  await seed("istio mtls permissive mode", "/blog/istio-mtls", { impressions: 5, position: 22 });
  // Argo rollouts: nothing on page one: plan an article.
  await cluster(2, "argo rollouts", ["argo rollouts", "argo rollouts canary", "argo rollouts analysis"]);
  await seed("argo rollouts", "/blog/argo", { impressions: 20, position: 18 });
  await seed("argo rollouts canary", "/blog/argo", { impressions: 15, position: 25 });
  await seed("argo rollouts analysis", "/blog/argo", { impressions: 2, position: 30 });
  // Helm: about a third on page one: a supporting article.
  await cluster(3, "helm values", ["helm values", "helm values schema", "helm values override"]);
  await seed("helm values", "/blog/helm", { impressions: 10, position: 6 });
  await seed("helm values schema", "/blog/helm", { impressions: 12, position: 15 });
  await seed("helm values override", "/blog/helm", { impressions: 8, position: 19 });
  // Thin: two queries only, and too few impressions: never judged.
  await cluster(4, "kustomize", ["kustomize", "kustomize patches"]);
  await seed("kustomize", "/blog/k", { impressions: 30, position: 40 });
  await seed("kustomize patches", "/blog/k", { impressions: 30, position: 40 });
  await cluster(5, "cilium", ["cilium", "cilium bgp", "cilium mesh"]);
  await seed("cilium", "/blog/c", { impressions: 1, position: 40, days: 3 });
  await seed("cilium bgp", "/blog/c", { impressions: 1, position: 40, days: 3 });
  await seed("cilium mesh", "/blog/c", { impressions: 1, position: 40, days: 3 });
});
afterEach(() => setDbForTests(undefined));

describe("coverageAction", () => {
  it("plans an article, a supporting article, or nothing, and a planned item wins", () => {
    expect(coverageAction({ coveredShare: 0.05, planned: 0, uncovered: ["argo rollouts"] })).toMatchObject({ action: "plan_article" });
    expect(coverageAction({ coveredShare: 0.4, planned: 0, uncovered: ["helm values schema"] }).action).toBe("plan_supporting");
    expect(coverageAction({ coveredShare: 0.6, planned: 0, uncovered: [] }).action).toBe("covered");
    expect(coverageAction({ coveredShare: 0.05, planned: 2, uncovered: ["x"] })).toMatchObject({ action: "planned", reason: "2 Calendar items are already planned for this topic." });
    expect(coverageAction({ coveredShare: 0.05, planned: 0, uncovered: ["argo rollouts"] }).reason).toContain('starting with "argo rollouts"');
  });
});

describe("topicCoveragePage", () => {
  it("measures each cluster with enough data, biggest uncovered demand first", async () => {
    const page = await topicCoveragePage();
    expect(page.asOf).toBe(ASOF);
    expect(page.minImpressions).toBe(50);
    expect(page.total).toBe(3); // kustomize (2 queries) and cilium (9 impressions) are left out
    expect(page.rows.map((r) => [r.parentTopic, r.action])).toEqual([
      ["argo rollouts", "plan_article"], // 370 impressions off page one
      ["helm values", "plan_supporting"], // 200
      ["istio mtls", "covered"], // 50
    ]);
    const istio = page.rows.find((r) => r.parentTopic === "istio mtls")!;
    expect(istio).toMatchObject({ queries: 3, coveredQueries: 2, impressions: 450, pages: 2, articles: 1, planned: 0, uncovered: ["istio mtls permissive mode"] });
    expect(istio.coveredShare).toBeCloseTo(400 / 450);
    const argo = page.rows[0]!;
    expect(argo).toMatchObject({ coveredShare: 0, uncovered: ["argo rollouts", "argo rollouts canary", "argo rollouts analysis"], articles: 0 });
  });

  it("counts an open Calendar item by its cluster or primary keyword, but not a dropped or published one", async () => {
    await db.execute(sql`insert into seo_editorial_calendar (title, status, kind, brief) values ('Argo Rollouts canary guide', 'approved', 'editorial_idea', '{"primaryKeyword":"Argo Rollouts Canary"}'::jsonb)`);
    await db.execute(sql`insert into seo_editorial_calendar (title, status, kind, cluster) values ('Helm values', 'dropped', 'editorial_idea', 'helm values')`);
    await db.execute(sql`insert into seo_editorial_calendar (title, status, kind, cluster, published_at) values ('Helm values 2', 'published', 'editorial_idea', 'helm values', now())`);
    const rows = (await topicCoveragePage()).rows;
    expect(rows.find((r) => r.parentTopic === "argo rollouts")).toMatchObject({ planned: 1, action: "planned" });
    expect(rows.find((r) => r.parentTopic === "helm values")).toMatchObject({ planned: 0, action: "plan_supporting" });
  });

  it("pages in SQL and honours ignored queries", async () => {
    const second = await topicCoveragePage({ limit: 1, offset: 1 });
    expect(second.total).toBe(3);
    expect(second.rows.map((r) => r.parentTopic)).toEqual(["helm values"]);
    // Ignoring two argo queries leaves it under the minimum of three queries.
    await db.execute(sql`insert into seo_keyword_ignores (query) values ('argo rollouts canary'), ('argo rollouts analysis')`);
    expect((await topicCoveragePage()).rows.map((r) => r.parentTopic)).toEqual(["helm values", "istio mtls"]);
  });

  it("is empty with no Search Console data", async () => {
    await db.execute(sql`delete from seo_gsc_query_daily`);
    expect(await topicCoveragePage()).toMatchObject({ asOf: null, total: 0, rows: [] });
  });
});

describe("Calendar → Results → Topic coverage", () => {
  it("shows the clusters with an Add topic action for the uncovered ones and a pager", async () => {
    const { TopicCoverageCard } = await import("@/components/editorial/workspace/TopicCoverageCard");
    const data = await topicCoveragePage({ limit: 2 });
    const html = renderToStaticMarkup(TopicCoverageCard({ data, page: 1, keep: { panels: "results", tcpage: "1" }, pageSize: 2 }));
    expect(html).toContain("Topic coverage");
    expect(html).toContain("Plan an article");
    expect(html).toContain("Plan a supporting article");
    expect(html).toContain("Add topic");
    expect(html).toContain("Page 1 of 2");
    expect(html).toMatch(/href="[^"]*tcpage=2/);
  });
});
