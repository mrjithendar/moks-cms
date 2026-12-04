import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const v = await import("@/lib/editorial/validation");
const policy = await import("@/lib/editorial/ranking-policy");
const ranking = await import("@/lib/editorial/ranking");
const discovery = await import("@/lib/editorial/discovery");

const ON: import("@/lib/editorial/validation").ValidationSettings = { enabled: true, research: false, demand: { minImpressions: null, minSearchVolume: null, whenNoData: "pass" } };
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
const weights = { ...policy.DEFAULT_RANKING_SETTINGS.weights, contentGap: 50, topicRelevance: 50 };

beforeEach(async () => {
  db = await freshDb();
  process.env.SEO_ORCHESTRATOR = "legacy";
  delete process.env.SITE_URL;
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
});
afterEach(() => {
  setDbForTests(undefined);
  process.env = { ...env };
});

const post = (collection: string, slug: string, title: string) => ({ collection, slug, title, description: "A fixture description that is comfortably longer than seventy characters for tests.", body: "## Section\n\nSome text.", category: "kubernetes", tags: ["kubernetes"], contentType: "tutorial", status: "published", publishedAt: new Date("2026-10-29T00:00:00Z"), authorId: "admin" });

/** The Traefik case: a published project page that Search Console already shows for "next.js vs traefik". */
async function seed(opts: { secondArticle?: boolean } = {}) {
  const [p] = await db.insert(schema.post).values(post("projects", "nextjs-site-on-kubernetes", "How jithendar.com runs: a self-hosted Next.js platform on Kubernetes")).returning({ id: schema.post.id });
  const pages = ["https://jithendar.com/projects/nextjs-site-on-kubernetes"];
  if (opts.secondArticle) {
    await db.insert(schema.post).values(post("blog", "traefik-minikube-architecture-implementation", "Traefik on Minikube"));
    pages.push("https://jithendar.com/blog/traefik-minikube-architecture-implementation");
  }
  for (const day of ["2026-11-20", "2026-11-21", "2026-12-03"]) {
    await db.execute(sql`insert into seo_gsc_daily_totals (date, search_type, clicks, impressions, ctr, position) values (${day}, 'web', 10, 500, 0.02, 9)`);
    for (const page of pages) await db.execute(sql`insert into seo_gsc_query_daily (date, page, query, search_type, device, country, clicks, impressions, ctr, position) values (${day}, ${page}, 'next.js vs traefik', 'web', 'DESKTOP', 'ind', 0, 12, 0, 10.5)`);
  }
  // A Search Console content idea, as content_ideas_flow stores it, and the topic discovery made of it.
  const [idea] = rowsOf<{ id: string }>(await db.execute(sql`insert into seo_content_ideas (fingerprint, title, angle, target_query, score, source) values ('fp-traefik', 'Next.js vs Traefik: Why They Aren''t Alternatives', 'Two layers.', 'next.js vs traefik', 21, 'gsc') returning id`));
  await discovery.saveCandidates({ runId: "r1", candidates: [{ title: "Next.js vs Traefik: Why They Aren't Alternatives", summary: "Two layers, not alternatives.", keywords: ["next.js vs traefik"], category: "kubernetes", sources: [{ kind: "content_idea", ref: idea!.id, title: "Next.js vs Traefik" }], signals: { idea_score: 21, idea_source: "gsc", idea_target_query: "next.js vs traefik", site_covered: false } }] });
  const [t] = await discovery.listCandidates({});
  await ranking.saveRankingSettings({ ...policy.DEFAULT_RANKING_SETTINGS, weights, selection: { minScore: 0.5, maxPerRun: 1, afterDiscovery: false } }, "admin");
  return { topicId: t!.id, postId: p!.id, ideaId: idea!.id };
}

const topic = async (id: string) => rowsOf<{ status: string; explanation: string; validation: Record<string, unknown> | null; recommendation_id: string | null; validated_at: string | null }>(await db.execute(sql`select status, explanation, validation, recommendation_id, validated_at from seo_topic_candidates where id = ${id}`))[0]!;

describe("the gate in selection", () => {
  it("is off by default: the topic is selected as before", async () => {
    const { topicId } = await seed();
    expect(await v.getValidationSettings()).toEqual(v.DEFAULT_VALIDATION_SETTINGS);
    const r = await ranking.rankingScoreCallback({ runId: "s1" });
    expect(r.selected.map((t: { id: string }) => t.id)).toEqual([topicId]);
    expect(r.validation).toBeNull();
    expect(await topic(topicId)).toMatchObject({ status: "selected", validation: null, validated_at: null });
  });

  it("routes a topic an article already ranks for to Content audit instead of the calendar, and closes its content idea", async () => {
    const { topicId, postId, ideaId } = await seed();
    await v.saveValidationSettings(ON, "admin");
    const r = await ranking.rankingScoreCallback({ runId: "s1" });
    expect(r.selected).toEqual([]);
    expect(r.validation).toMatchObject({ valid: 0, update_existing: 1, technical: 0, rejected: 0, topics: [{ id: topicId, outcome: "update_existing" }] });
    const t = await topic(topicId);
    expect(t).toMatchObject({ status: "routed", validation: { outcome: "update_existing", target: { articleId: postId, impressions: 36 } } });
    expect(t.explanation).toMatch(/Not planned: your article “How jithendar\.com runs.*” \(\/projects\/nextjs-site-on-kubernetes\) already ranks for “next\.js vs traefik”/);
    const [rec] = rowsOf<{ id: string; category: string; article_id: string; query: string; review_status: string }>(await db.execute(sql`select id, category, article_id, query, review_status from seo_recommendations`));
    expect(rec).toMatchObject({ id: t.recommendation_id, category: "content_update", article_id: postId, query: "next.js vs traefik", review_status: "pending" });
    const evidence = rowsOf<{ metric: string }>(await db.execute(sql`select metric from seo_recommendation_evidence where recommendation_id = ${rec!.id}`)).map((e) => e.metric);
    expect(evidence.sort()).toEqual(["best_position", "clicks", "impressions", "topic"]);
    // Content audit's "Open recs" counts it on the article.
    const { contentOverview } = await import("@/lib/seo-intel/content");
    expect((await contentOverview()).find((a) => a.id === postId)).toMatchObject({ pendingRecommendations: 1 });
    expect(rowsOf<{ status: string }>(await db.execute(sql`select status from seo_content_ideas where id = ${ideaId}`))[0]!.status).toBe("dismissed");
    expect(rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from seo_editorial_calendar`))[0]!.n).toBe(0);
    expect(rowsOf<{ action: string }>(await db.execute(sql`select action from audit_log where target = ${topicId}`)).map((a) => a.action)).toEqual(["editorial.topic.routed"]);
    // Seen again by discovery: it stays routed.
    await discovery.saveCandidates({ runId: "r2", candidates: [{ title: "Next.js vs Traefik: Why They Aren't Alternatives", keywords: ["next.js vs traefik"], sources: [], signals: {} }] });
    expect((await topic(topicId)).status).toBe("routed");
  });

  it("sends a query two articles compete for to Technical SEO", async () => {
    const { topicId } = await seed({ secondArticle: true });
    await v.saveValidationSettings(ON, "admin");
    await ranking.rankingScoreCallback({ runId: "s1" });
    expect(await topic(topicId)).toMatchObject({ status: "routed", validation: { outcome: "technical" } });
    const suggestions = await v.technicalSuggestions();
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]!.problem).toMatch(/^2 of your articles rank for “next\.js vs traefik”/);
  });

  it("rejects below the demand minimum, and counts only validated topics towards the cap", async () => {
    const { topicId } = await seed();
    await discovery.saveCandidates({ runId: "r1", candidates: [{ title: "Gateway API migration from Ingress", keywords: ["gateway api migration"], category: "networking", sources: [{ kind: "gsc_gap", ref: "gateway api" }], signals: { site_covered: false } }] });
    // Category priorities put the Traefik topic first (score 100% against 55%); the cap is one topic.
    await ranking.saveRankingSettings({ ...policy.DEFAULT_RANKING_SETTINGS, weights: { ...policy.DEFAULT_RANKING_SETTINGS.weights, contentGap: 50, categoryPriority: 50 }, categories: { allowed: [], priorities: { kubernetes: 100, networking: 10 } }, selection: { minScore: 0.5, maxPerRun: 1, afterDiscovery: false } }, "admin");
    await v.saveValidationSettings({ ...ON, demand: { minImpressions: 100, minSearchVolume: null, whenNoData: "pass" } }, "admin");
    const r = await ranking.rankingScoreCallback({ runId: "s1" });
    expect(await topic(topicId)).toMatchObject({ status: "rejected", validation: { outcome: "rejected" } });
    expect((await topic(topicId)).explanation).toMatch(/too little demand: 36 impressions in 28 days/);
    // The other topic has no demand data and the owner lets such topics through: it takes the one place.
    expect(r.selected.map((t: { title: string }) => t.title)).toEqual(["Gateway API migration from Ingress"]);
    expect(rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from seo_recommendations`))[0]!.n).toBe(0);
  });

  it("validates a person's Select too, and Add anyway plans it with the override recorded", async () => {
    const { topicId } = await seed();
    await v.saveValidationSettings(ON, "admin");
    const picked = await ranking.rankingScoreCallback({ runId: "s1", candidateIds: [topicId], actor: "admin@example.com" });
    expect(picked.selected).toEqual([]);
    expect((await topic(topicId)).status).toBe("routed");
    await v.overrideTopic(topicId, "A comparison readers ask for", { id: "admin", label: "admin@example.com" });
    expect(await topic(topicId)).toMatchObject({ status: "discovered", validation: { override: { by: "admin@example.com", reason: "A comparison readers ask for" } } });
    const again = await ranking.rankingScoreCallback({ runId: "s2", candidateIds: [topicId], actor: "admin@example.com" });
    expect(again.selected.map((t: { id: string }) => t.id)).toEqual([topicId]);
    expect(await topic(topicId)).toMatchObject({ status: "selected", validation: { outcome: "valid", override: { by: "admin@example.com" } } });
    const plan = await ranking.rankingPlanCallback({ runId: "s2", candidateId: topicId, plan: { title: "Next.js vs Traefik: two layers" } });
    const [item] = rowsOf<{ brief: { topic: { validation: unknown } } }>(await db.execute(sql`select brief from seo_editorial_calendar where id = ${plan.calendarId}`));
    expect(item!.brief.topic.validation).toEqual({ outcome: "valid", reason: "Added anyway by admin@example.com: A comparison readers ask for" });
    expect(rowsOf<{ action: string }>(await db.execute(sql`select action from audit_log where target = ${topicId} order by created_at`)).map((a) => a.action)).toEqual(["editorial.topic.routed", "editorial.topic.override"]);
    await db.execute(sql`update seo_topic_candidates set status = 'scheduled' where id = ${topicId}`);
    await expect(v.overrideTopic(topicId, "", { id: "admin", label: "admin" })).rejects.toMatchObject({ status: 409 });
  });

  it("refuses settings that are not valid", async () => {
    await expect(v.saveValidationSettings({ enabled: true, demand: { minImpressions: 0, minSearchVolume: null, whenNoData: "pass" } }, "admin")).rejects.toMatchObject({ status: 400 });
    await expect(v.saveValidationSettings({ enabled: "yes" }, "admin")).rejects.toMatchObject({ status: 400 });
  });

  it("rolls back: routed topics become rejected and the columns go", async () => {
    await seed();
    await v.saveValidationSettings(ON, "admin");
    await ranking.rankingScoreCallback({ runId: "s1" });
    const down = readFileSync(path.resolve(import.meta.dirname, "../src/db/rollback/0072_topic_validation.down.sql"), "utf8").split("--> statement-breakpoint").map((x) => x.trim()).filter(Boolean);
    for (const s of down) await db.execute(sql.raw(s));
    expect(rowsOf<{ status: string }>(await db.execute(sql`select status from seo_topic_candidates`)).map((r) => r.status)).toEqual(["rejected"]);
    expect(rowsOf<{ c: string }>(await db.execute(sql`select column_name as c from information_schema.columns where table_name = 'seo_topic_candidates' and column_name in ('validation', 'validated_at', 'recommendation_id')`))).toEqual([]);
    await expect(db.execute(sql`update seo_topic_candidates set status = 'routed'`)).rejects.toThrow();
  });
});

// --- Research (D-162) ------------------------------------------------------------------------------------------------

describe("research results from topic_validation_flow", () => {
  /** A selected topic nothing ranks for yet (the cheap checks pass), with the Traefik project page published. */
  async function selected() {
    const { postId } = await seed();
    await discovery.saveCandidates({ runId: "r1", candidates: [{ title: "Gateway API migration from Ingress", summary: "Moving routes to Gateway API.", keywords: ["gateway api migration"], category: "kubernetes", sources: [{ kind: "content_idea", ref: "00000000-0000-4000-8000-000000000001" }], signals: { site_covered: false } }] });
    await v.saveValidationSettings({ ...ON, research: true }, "admin");
    const gateway = (await discovery.listCandidates({})).find((t) => t.title.startsWith("Gateway"))!.id;
    const r = await ranking.rankingScoreCallback({ runId: "s1", candidateIds: [gateway], actor: "admin@example.com" });
    return { r, gateway, postId };
  }
  const result = (candidateId: string, over: Record<string, unknown>) => v.validationResultCallback({ runId: "v1", candidateId, outcome: "valid", reason: "Gateway API is GA in Kubernetes and the site has no migration guide.", ...over });

  it("tells the selection run to hand over, and serves the topics without replacing their explanation", async () => {
    const { r, gateway } = await selected();
    expect(r).toMatchObject({ research: true, selected: [{ id: gateway }] });
    const before = await topic(gateway);
    const t = await v.validationTopicsCallback({ runId: "v1", candidateIds: [gateway, "11111111-1111-4111-8111-111111111111"] });
    expect(t.topics).toHaveLength(1);
    expect(t.topics[0]).toMatchObject({ id: gateway, status: "selected", title: "Gateway API migration from Ingress", queries: expect.arrayContaining(["gateway api migration"]) });
    expect(t.skipped).toEqual(["11111111-1111-4111-8111-111111111111"]);
    expect(t.researchRules).toEqual({ minSources: null, minSourcesNews: null });
    expect((await topic(gateway)).explanation).toBe(before.explanation);
  });

  it("keeps a valid topic selected with what was checked, and the plan carries it to the writer", async () => {
    const { gateway } = await selected();
    const out = await result(gateway, { premise: "true", facts: ["Gateway API v1.0 is GA (https://gateway-api.sigs.k8s.io/)"], caveats: ["Which controller the site runs"], sources: ["https://gateway-api.sigs.k8s.io/"] });
    expect(out).toMatchObject({ status: "selected", outcome: "valid", recommendationId: null });
    expect(await topic(gateway)).toMatchObject({ status: "selected", explanation: "Gateway API is GA in Kubernetes and the site has no migration guide.", validation: { outcome: "valid", research: { outcome: "valid", premise: "true", runId: "v1" } } });
    const plan = await ranking.rankingPlanCallback({ runId: "v1", candidateId: gateway, plan: { title: "Migrate from Ingress to Gateway API", seoOpportunity: "No guide on the site yet." } });
    const [item] = rowsOf<{ brief: { notes: string; topic: { validation: { research: { outcome: string } } } } }>(await db.execute(sql`select brief from seo_editorial_calendar where id = ${plan.calendarId}`));
    expect(item!.brief.notes).toBe("No guide on the site yet.\n\nChecked before planning: Gateway API v1.0 is GA (https://gateway-api.sigs.k8s.io/)\nDo not claim without checking: Which controller the site runs");
    expect(item!.brief.topic.validation.research.outcome).toBe("valid");
  });

  it("routes a topic the review says an existing article should answer to that article (Content audit)", async () => {
    const { gateway, postId } = await selected();
    const out = await result(gateway, { outcome: "update_existing", reason: "The project page already explains the ingress; add a Gateway API section.", targetPath: "/projects/nextjs-site-on-kubernetes", sectionHeading: "Moving to Gateway API", facts: ["The site runs Istio (kubernetes/README.md)"] });
    expect(out).toMatchObject({ status: "routed", outcome: "update_existing" });
    expect(await topic(gateway)).toMatchObject({ status: "routed", recommendation_id: out.recommendationId, validation: { outcome: "update_existing", target: { path: "/projects/nextjs-site-on-kubernetes", articleId: postId }, research: { outcome: "update_existing" } } });
    const [rec] = rowsOf<{ category: string; rule_key: string; article_id: string; proposed_action: string }>(await db.execute(sql`select category, rule_key, article_id, proposed_action from seo_recommendations where id = ${out.recommendationId}`));
    expect(rec).toMatchObject({ category: "content_update", rule_key: "content_update.topic_research", article_id: postId });
    expect(rec!.proposed_action).toBe("Add or update the section “Moving to Gateway API” so the article answers “gateway api migration”. Checked facts: The site runs Istio (kubernetes/README.md)");
    const evidence = rowsOf<{ metric: string; source: string }>(await db.execute(sql`select metric, source from seo_recommendation_evidence e join seo_recommendations r on r.id = e.recommendation_id where r.id = ${out.recommendationId} order by metric`));
    expect(evidence).toEqual([{ metric: "research", source: "model" }, { metric: "topic", source: "rule" }]);
  });

  it("holds the topic when the article the review named is not a published one", async () => {
    const { gateway } = await selected();
    const out = await result(gateway, { outcome: "update_existing", reason: "Update the old guide.", targetPath: "/blog/does-not-exist" });
    expect(out).toMatchObject({ status: "selected", outcome: "held", reason: expect.stringMatching(/^Held: the review says \/blog\/does-not-exist should answer it, but that is not a published article/) });
    expect(await topic(gateway)).toMatchObject({ status: "selected", recommendation_id: null, validation: { research: { outcome: "held" } } });
  });

  it("rejects with the reason, closes the content idea, and refuses a second result", async () => {
    const { gateway } = await selected();
    await db.execute(sql`insert into seo_content_ideas (id, fingerprint, title) values ('00000000-0000-4000-8000-000000000001', 'fp-gw', 'Gateway API')`);
    const out = await result(gateway, { outcome: "rejected", reason: "Rejected after research: the premise is false (Ingress is not removed in Kubernetes 1.36).", premise: "false" });
    expect(out).toMatchObject({ status: "rejected", outcome: "rejected" });
    expect(await topic(gateway)).toMatchObject({ status: "rejected", explanation: "Rejected after research: the premise is false (Ingress is not removed in Kubernetes 1.36).", validation: { outcome: "rejected", research: { premise: "false" } } });
    expect(rowsOf<{ status: string }>(await db.execute(sql`select status from seo_content_ideas where fingerprint = 'fp-gw'`))[0]!.status).toBe("dismissed");
    await expect(result(gateway, {})).rejects.toMatchObject({ status: 409 });
    await expect(v.validationResultCallback({ runId: "v1", candidateId: gateway, outcome: "maybe", reason: "x" })).rejects.toMatchObject({ status: 400 });
  });
});
