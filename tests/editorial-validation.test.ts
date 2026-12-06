import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const v = await import("@/lib/editorial/validation");

const ON: import("@/lib/editorial/validation").ValidationSettings = { enabled: true, demand: { minImpressions: null, minSearchVolume: null, whenNoData: "pass" } };
const A = (id: string, p: string) => [`https://jithendar.com${p}`, { id, title: `Article ${id}`, path: p }] as const;
const articles = new Map([A("p1", "/projects/nextjs-site-on-kubernetes"), A("p2", "/blog/traefik-minikube-architecture-implementation")]);
const row = (page: string, query: string, impressions: number, position: number | null, clicks = 0) => ({ page: `https://jithendar.com${page}`, query, impressions, clicks, position });
const W: [string, string] = ["2026-11-06", "2026-12-03"];
const input = (over: Partial<import("@/lib/editorial/validation").JudgeInput> = {}): import("@/lib/editorial/validation").JudgeInput => ({ timeSensitive: false, queries: ["next.js vs traefik"], rows: [], articles, searchVolume: null, window: W, ...over });

describe("the verdict (pure)", () => {
  it("treats word order, stop words, dots and plurals as the same query", () => {
    expect(v.queryKey("next.js vs traefik")).toBe(v.queryKey("Traefik vs Next.js"));
    expect(v.queryKey("next.js vs traefik")).toBe(v.queryKey("traefik and nextjs"));
    expect(v.queryKey("kubernetes operators")).toBe(v.queryKey("kubernetes operator"));
    expect(v.queryKey("next.js vs traefik")).not.toBe(v.queryKey("next.js traefik ingress"));
    expect(v.topicQueries({ title: "Next.js vs Traefik: Why They Aren't Alternatives", keywords: ["next.js vs traefik"], signals: { idea_target_query: "Next.js  vs Traefik", gsc_queries: ["traefik vs next.js"] } })).toEqual(["next.js vs traefik: why they aren't alternatives", "next.js vs traefik", "traefik vs next.js"]);
  });

  it("sends a topic one of your articles already ranks for to that article (Content audit)", () => {
    const r = v.judge(input({ rows: [row("/projects/nextjs-site-on-kubernetes", "next.js vs traefik", 37, 10.5), row("/projects/nextjs-site-on-kubernetes", "traefik vs next.js", 9, 10.6)] }), ON);
    expect(r.outcome).toBe("update_existing");
    expect(r.target).toMatchObject({ articleId: "p1", path: "/projects/nextjs-site-on-kubernetes", query: "next.js vs traefik", impressions: 46 });
    expect(r.target!.position).toBeCloseTo(10.5, 1);
    expect(r.reason).toMatch(/^Not planned: your article “Article p1” \(\/projects\/nextjs-site-on-kubernetes\) already ranks for “next\.js vs traefik” \(position 10\.5, 46 impressions in 28 days\)\. Update it instead \(Content audit\)\.$/);
    expect(r.checks.map((c) => [c.key, c.result])).toEqual([["search_console", "fail"], ["demand", "skipped"]]);
  });

  it("sends a query two of your articles compete for to Technical SEO", () => {
    const r = v.judge(input({ rows: [row("/projects/nextjs-site-on-kubernetes", "next.js vs traefik", 37, 10.5), row("/blog/traefik-minikube-architecture-implementation", "traefik vs next.js", 20, 7)] }), ON);
    expect(r.outcome).toBe("technical");
    expect(r.competing.map((c) => c.articleId)).toEqual(["p2", "p1"]); // best position first
    expect(r.reason).toMatch(/2 of your articles already rank for/);
  });

  it("passes when no article ranks in the top 20, or only a page that is not an article", () => {
    expect(v.judge(input({ rows: [row("/projects/nextjs-site-on-kubernetes", "next.js vs traefik", 5, 34)] }), ON)).toMatchObject({ outcome: "valid", reason: "Validated: no article of yours ranks in the top 20 for its queries (best: /projects/nextjs-site-on-kubernetes, position 34.0)." });
    expect(v.judge(input({ rows: [row("/", "next.js vs traefik", 40, 4)] }), ON).outcome).toBe("valid");
    expect(v.judge(input(), ON).reason).toBe("Validated: none of its queries brought your site impressions in the last 28 days.");
    expect(v.judge(input({ window: null }), ON).checks[0]).toMatchObject({ result: "skipped", detail: "Search Console has not synced yet." });
  });

  it("rejects below the owner's demand minimum, before routing anything", () => {
    const rows = [row("/projects/nextjs-site-on-kubernetes", "next.js vs traefik", 46, 10.5)];
    const r = v.judge(input({ rows }), { ...ON, demand: { minImpressions: 100, minSearchVolume: null, whenNoData: "pass" } });
    expect(r.outcome).toBe("rejected");
    expect(r.reason).toBe("Rejected: too little demand: 46 impressions in 28 days, no search volume, below your minimum (100 impressions in 28 days).");
    // Either minimum is enough.
    expect(v.judge(input({ rows, searchVolume: 900 }), { ...ON, demand: { minImpressions: 100, minSearchVolume: 500, whenNoData: "pass" } }).outcome).toBe("update_existing");
  });

  it("decides a topic without demand data as the owner chose, only when a minimum is set", () => {
    const min = { minImpressions: 100, minSearchVolume: null };
    expect(v.judge(input(), { ...ON, demand: { ...min, whenNoData: "pass" } }).outcome).toBe("valid");
    expect(v.judge(input(), { ...ON, demand: { ...min, whenNoData: "reject" } })).toMatchObject({ outcome: "rejected", reason: expect.stringMatching(/^Rejected: no demand data/) });
    expect(v.judge(input(), { ...ON, demand: { minImpressions: null, minSearchVolume: null, whenNoData: "reject" } }).outcome).toBe("valid");
  });

  it("holds news only to the repeat check, and lets a person's Add anyway through", () => {
    const rows = [row("/projects/nextjs-site-on-kubernetes", "next.js vs traefik", 46, 3)];
    expect(v.judge(input({ rows, timeSensitive: true }), { ...ON, demand: { minImpressions: 1000, minSearchVolume: null, whenNoData: "reject" } })).toMatchObject({ outcome: "valid", reason: "Validated: time-sensitive news is only checked for repeats." });
    const o = { by: "admin@example.com", at: "2027-06-15T00:00:00Z", reason: "A different angle" };
    expect(v.judge(input({ rows, override: o }), ON)).toMatchObject({ outcome: "valid", reason: "Added anyway by admin@example.com: A different angle", override: o });
  });

  it("turns a routed topic into a recommendation with its evidence", () => {
    const routed = v.judge(input({ rows: [row("/projects/nextjs-site-on-kubernetes", "next.js vs traefik", 46, 10.5, 0)] }), ON);
    const c = v.recommendationFor({ id: "t1", title: "Next.js vs Traefik", summary: "Two layers, not alternatives." }, routed, 400);
    expect(c).toMatchObject({ category: "content_update", ruleKey: "content_update.topic_validation", articleId: "p1", query: "next.js vs traefik", confidence: "medium" });
    expect(c.proposedAction).toMatch(/^Answer “next\.js vs traefik” on this article instead: .* What the topic was about: Two layers, not alternatives\.$/);
    expect(c.evidence.map((e) => e.metric)).toEqual(["impressions", "best_position", "clicks", "topic"]);
    // Same article and query (any word order): the same recommendation, refreshed rather than duplicated.
    const again = v.judge(input({ rows: [row("/projects/nextjs-site-on-kubernetes", "traefik vs next.js", 46, 10.5)] }), ON);
    expect(v.recommendationFor({ id: "t2", title: "x", summary: "" }, again, 400).fingerprint).toBe(c.fingerprint);
    const tech = v.judge(input({ rows: [row("/projects/nextjs-site-on-kubernetes", "next.js vs traefik", 37, 10.5), row("/blog/traefik-minikube-architecture-implementation", "next.js vs traefik", 20, 7)] }), ON);
    expect(v.recommendationFor({ id: "t1", title: "Next.js vs Traefik", summary: "" }, tech, 400)).toMatchObject({ category: "cannibalization", articleId: "p2", evidence: expect.arrayContaining([expect.objectContaining({ metric: "competing_position", value: 10.5 })]) });
  });
});

// --- database ------------------------------------------------------------------------------------------------------

let db: Db;
const env = { ...process.env };

beforeEach(async () => {
  db = await freshDb();
});
afterEach(() => {
  setDbForTests(undefined);
  process.env = { ...env };
});

/**
 * The gate's use in validate_calendar_topic_flow (D-178) is tested in editorial-topic-flows.test.ts; here: its settings
 * and the D-161 migration's rollback.
 */
describe("settings and rollback", () => {
  it("starts off, and refuses settings that are not valid", async () => {
    expect(await v.getValidationSettings()).toEqual(v.DEFAULT_VALIDATION_SETTINGS);
    await expect(v.saveValidationSettings({ enabled: true, demand: { minImpressions: 0, minSearchVolume: null, whenNoData: "pass" } }, "admin")).rejects.toMatchObject({ status: 400 });
    await expect(v.saveValidationSettings({ enabled: "yes" }, "admin")).rejects.toMatchObject({ status: 400 });
    await v.saveValidationSettings(ON, "admin");
    expect(await v.getValidationSettings()).toEqual(ON);
  });

  it("rolls back 0072 (after 0075): routed topics become rejected and the columns go", async () => {
    await db.execute(sql`insert into seo_topic_candidates (fingerprint, title, status, validation_status) values ('f1', 'Routed one', 'routed', 'invalid')`);
    const steps = (file: string) => readFileSync(path.resolve(import.meta.dirname, file), "utf8").split("--> statement-breakpoint").map((x) => x.trim()).filter(Boolean);
    for (const s of [...steps("../src/db/rollback/0075_editorial_topic_flows.down.sql"), ...steps("../src/db/rollback/0072_topic_validation.down.sql")]) await db.execute(sql.raw(s));
    expect(rowsOf<{ status: string }>(await db.execute(sql`select status from seo_topic_candidates`)).map((r) => r.status)).toEqual(["rejected"]);
    expect(rowsOf<{ c: string }>(await db.execute(sql`select column_name as c from information_schema.columns where table_name = 'seo_topic_candidates' and column_name in ('validation', 'validated_at', 'recommendation_id')`))).toEqual([]);
    await expect(db.execute(sql`update seo_topic_candidates set status = 'routed'`)).rejects.toThrow();
  });
});
