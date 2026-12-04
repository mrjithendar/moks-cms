import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const score = await import("@/lib/editorial/ranking-score");
const policy = await import("@/lib/editorial/ranking-policy");
const ranking = await import("@/lib/editorial/ranking");
const discovery = await import("@/lib/editorial/discovery");
const pipeline = await import("@/lib/editorial/pipeline");
const editorialSettings = await import("@/lib/editorial/settings");

const S = (over: Partial<import("@/lib/editorial/ranking-policy").RankingSettings> = {}) => ({ ...policy.DEFAULT_RANKING_SETTINGS, ...over });
const topic = (over: Partial<import("@/lib/editorial/ranking-score").TopicInput> = {}): import("@/lib/editorial/ranking-score").TopicInput => ({ title: "Kubernetes 1.36 released", keywords: ["kubernetes"], category: "kubernetes", timeSensitive: true, signals: {}, firstSeenAt: "2027-06-15T00:00:00Z", sourceKinds: ["news"], ...over });
const ctx = (over: Partial<import("@/lib/editorial/ranking-score").TopicContext> = {}): import("@/lib/editorial/ranking-score").TopicContext => ({ metrics: [], intent: "explainer", onTheme: true, categoryClicks: null, bestCategoryClicks: null, ...over });

describe("topic factors and scores (pure)", () => {
  it("scales each factor to 0–1 against the batch and leaves a factor without data empty", () => {
    const a = { topic: topic({ signals: { x_velocity: 9, x_likes: 1000, site_covered: false }, firstSeenAt: "2027-06-15T06:00:00Z" }), ctx: ctx({ metrics: [{ query: "kubernetes 1.36", searchVolume: 9999, keywordDifficulty: 20, competition: 0.3, mainIntent: "informational", monthly: [100, 100, 100, 100, 100, 100] }] }) };
    const b = { topic: topic({ title: "Terraform state", signals: { news_burst: 2, site_covered: true }, firstSeenAt: "2027-06-10T06:00:00Z", sourceKinds: ["gsc_gap"] }), ctx: ctx({ onTheme: false }) };
    const batch = score.batchOf([a, b]);
    const fa = score.computeFactors(a.topic, a.ctx, batch, S({ intents: ["informational"], categories: { allowed: [], priorities: { kubernetes: 80 } } }));
    expect(fa).toMatchObject({ searchVolume: 1, keywordDifficulty: 0.8, competition: 0.7, evergreen: 1, trendVelocity: 1, socialEngagement: 1, contentGap: 1, topicRelevance: 1, freshness: 1, categoryPriority: 0.8, intentFit: 0 });
    const fb = score.computeFactors(b.topic, b.ctx, batch, S());
    expect(fb.searchVolume).toBeNull();
    expect(fb.intentFit).toBeNull(); // no intents chosen: not used
    expect(fb.contentGap).toBe(1); // a Search Console gap is a gap even when an article is similar
    expect(fb.freshness).toBe(0);
    expect(fb.trendVelocity).toBeCloseTo(Math.log1p(2) / Math.log1p(9), 5);
  });

  it("scores the weighted mean of the factors that have a value and a weight; a missing value is never a zero", () => {
    const f = { ...Object.fromEntries(policy.FACTORS.map((k) => [k, null])), searchVolume: 1, trendVelocity: 0.5, keywordDifficulty: null } as import("@/lib/editorial/ranking-score").Factors;
    const w = { ...policy.DEFAULT_RANKING_SETTINGS.weights, searchVolume: 30, trendVelocity: 10, keywordDifficulty: 50 };
    const s = score.scoreTopic(f, S({ weights: w }), null);
    expect(s.score).toBeCloseTo((1 * 30 + 0.5 * 10) / 40, 3);
    expect(s.method).toBe("weights");
    expect(s.missing).toEqual(["keywordDifficulty"]);
    expect(s.contributions.map((c) => c.factor)).toEqual(["searchVolume", "trendVelocity"]);
    expect(score.scoreTopic(f, S(), null).score).toBeNull(); // no weights: not scored
    expect(score.explain(score.scoreTopic(f, S(), null))).toMatch(/set the weights/);
    expect(score.explain(s, "Selected by admin.")).toMatch(/^Score 88%, mostly search volume 100%, trend velocity 50%\. No data for keyword difficulty\. Selected by admin\.$/);
  });

  it("uses the topic model only when asked and one is active, keeping the weighted score beside it", () => {
    const f = { ...Object.fromEntries(policy.FACTORS.map((k) => [k, null])), searchVolume: 1 } as import("@/lib/editorial/ranking-score").Factors;
    const model = { version: 3, coefficients: { searchVolume: 2, trendVelocity: 1 }, intercept: -1, means: { trendVelocity: 0.4 }, metrics: { auc: 0.71 }, nSamples: 120 };
    expect(score.modelScore(f, model)).toBeCloseTo(1 / (1 + Math.exp(-(-1 + 2 + 0.4))), 3);
    const w = { ...policy.DEFAULT_RANKING_SETTINGS.weights, searchVolume: 10 };
    expect(score.scoreTopic(f, S({ weights: w, useModel: false }), model)).toMatchObject({ method: "weights", score: 1 });
    expect(score.scoreTopic(f, S({ weights: w, useModel: true }), model)).toMatchObject({ method: "model v3", weighted: 1 });
    expect(score.evergreenOf([10, 10])).toBeNull();
    expect(score.evergreenOf([0, 0, 0, 0, 0, 0])).toBe(0);
  });
});

// --- database ------------------------------------------------------------------------------------------------------

let db: Db;
const env = { ...process.env };
const NOW = new Date("2027-06-15T04:30:00Z");

beforeEach(async () => {
  db = await freshDb();
  process.env.SEO_ORCHESTRATOR = "legacy"; // no agent: entries are created, nothing is drafted
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
});
afterEach(() => {
  setDbForTests(undefined);
  process.env = { ...env };
});

async function seedTopics() {
  await discovery.saveCandidates({
    runId: "r1",
    candidates: [
      { title: "Kubernetes 1.36 deprecates in-tree volume plugins", keywords: ["kubernetes 1.36"], timeSensitive: true, sources: [{ kind: "news", ref: "c1", url: "https://kubernetes.io/blog/1-36", title: "Kubernetes Blog", publisher: "kubernetes.io" }], signals: { news_burst: 3, news_source_count: 4, site_covered: false } },
      { title: "Terraform state locking with DynamoDB", keywords: ["terraform state lock"], sources: [{ kind: "gsc_gap", ref: "terraform state locking" }], signals: { gsc_impressions: 4200, site_covered: false } },
      { title: "Ingress TLS with cert-manager", keywords: ["cert-manager"], sources: [{ kind: "content_idea", ref: "i1" }], signals: { idea_score: 50, site_covered: true, site_similarity: 0.93 } },
    ],
  });
  await db.execute(sql`insert into seo_keyword_metrics (query, location_code, language_code, search_volume, keyword_difficulty, competition, main_intent) values ('kubernetes 1.36', 2356, 'en', 5400, 30, 0.2, 'informational'), ('terraform state lock', 2356, 'en', 900, 60, 0.6, 'informational')`);
  return Object.fromEntries((await discovery.listCandidates({})).map((c) => [c.title.split(" ")[0]!, c.id]));
}

const weights = { ...policy.DEFAULT_RANKING_SETTINGS.weights, searchVolume: 40, trendVelocity: 30, contentGap: 30 };
const candidate = async (id: string) => rowsOf<{ status: string; score: number | null; explanation: string; calendar_id: string | null; selected_by: string | null }>(await db.execute(sql`select status, score, explanation, calendar_id, selected_by from seo_topic_candidates where id = ${id}`))[0]!;

describe("ranking and selection", () => {
  it("scores and explains every open topic, and selects nothing without a minimum score", async () => {
    const ids = await seedTopics();
    await ranking.saveRankingSettings(S({ weights }), "admin");
    const r = await ranking.rankingScoreCallback({ runId: "s1" });
    expect(r.ranked).toBe(3);
    expect(r.selected).toEqual([]);
    const k8s = await candidate(ids.Kubernetes!);
    expect(k8s.score).toBeGreaterThan(0.9);
    expect(k8s.explanation).toMatch(/Ranked only: no minimum score is set/);
    // A topic the site already covers (and that is not news) is rejected with the article it repeats.
    const cert = await candidate(ids.Ingress!);
    expect(cert).toMatchObject({ status: "rejected" });
    expect(cert.explanation).toMatch(/already covers it/);
  });

  it("selects at or above the minimum score up to the cap, and a person's pick skips the score rules", async () => {
    const ids = await seedTopics();
    await ranking.saveRankingSettings(S({ weights, selection: { minScore: 0.5, maxPerRun: 1, afterDiscovery: false } }), "admin");
    const r = await ranking.rankingScoreCallback({ runId: "s1" });
    expect(r.selected.map((t: { id: string }) => t.id)).toEqual([ids.Kubernetes]);
    expect(await candidate(ids.Kubernetes!)).toMatchObject({ status: "selected", selected_by: "editorial-automation" });
    expect((await candidate(ids.Terraform!)).explanation).toMatch(/cap of 1/);
    const picked = await ranking.rankingScoreCallback({ runId: "s2", candidateIds: [ids.Terraform], actor: "admin@example.com" });
    expect(picked.selected.map((t: { id: string }) => t.id)).toEqual([ids.Terraform]);
    expect(await candidate(ids.Terraform!)).toMatchObject({ status: "selected", selected_by: "admin@example.com" });
  });

  it("turns a planned topic into a calendar entry with its plan, a proposed slot and its history, once", async () => {
    const ids = await seedTopics();
    await ranking.saveRankingSettings(S({ weights }), "admin");
    await ranking.rankingScoreCallback({ runId: "s1", candidateIds: [ids.Kubernetes] });
    const plan = { title: "Kubernetes 1.36 drops in-tree volume plugins: what to migrate", primaryKeyword: "kubernetes 1.36", secondaryKeywords: ["csi migration"], intent: "news", outline: ["What changed", "Who is affected", "What to do now"], gapAnalysis: "No migration guide on the site yet.", seoOpportunity: "Trending with 4 news sources.", category: null };
    const r = await ranking.rankingPlanCallback({ runId: "s1", candidateId: ids.Kubernetes, plan }, NOW);
    expect(r).toMatchObject({ existing: false, targetDate: "2027-06-15", targetTime: "10:02" });
    const [item] = rowsOf<{ title: string; brief: Record<string, unknown>; priority_score: number; fingerprint: string }>(await db.execute(sql`select title, brief, priority_score, fingerprint from seo_editorial_calendar where id = ${r.calendarId}`));
    expect(item).toMatchObject({ title: plan.title, fingerprint: `topic:${ids.Kubernetes}` });
    expect(item!.brief).toMatchObject({ source: "discovery", collection: "news", primaryKeyword: "kubernetes 1.36", secondaryKeywords: ["csi migration"], seoOpportunity: plan.seoOpportunity, assignedFlow: "new_article_flow", outline: plan.outline, sources: [{ url: "https://kubernetes.io/blog/1-36" }] });
    expect((item!.brief.topic as { candidateId: string }).candidateId).toBe(ids.Kubernetes);
    expect(await candidate(ids.Kubernetes!)).toMatchObject({ status: "scheduled", calendar_id: r.calendarId });
    const events = await pipeline.listEvents(r.calendarId!);
    expect(events.map((e) => e.state).reverse()).toEqual(["topic_selected", "calendar_created"]);
    expect(await ranking.rankingPlanCallback({ runId: "s1", candidateId: ids.Kubernetes, plan }, NOW)).toMatchObject({ existing: true, calendarId: r.calendarId });
    await expect(ranking.rankingPlanCallback({ runId: "s1", candidateId: ids.Terraform, plan })).rejects.toMatchObject({ status: 409 });
  });

  it("proposes evergreen topics after the preparation lead, and spreads categories when asked", async () => {
    const ids = await seedTopics();
    await editorialSettings.saveEditorialSettings({ ...editorialSettings.DEFAULT_EDITORIAL_SETTINGS, times: ["09:00"], preparation: { leadHours: 24 } }, { id: "admin", label: "admin" });
    await ranking.saveRankingSettings(S({ weights, spreadCategories: true }), "admin");
    await db.execute(sql`insert into seo_editorial_calendar (title, status, kind, category, target_date, target_time) values ('Another IaC piece', 'approved', 'editorial_idea', 'iac', '2027-06-16', '09:00')`);
    await ranking.rankingScoreCallback({ runId: "s1", candidateIds: [ids.Terraform] });
    const r = await ranking.rankingPlanCallback({ runId: "s1", candidateId: ids.Terraform, plan: { title: "Terraform state locking with DynamoDB", category: "iac" } }, NOW);
    // 24 h lead → earliest 2027-06-16 10:00 IST; publishing time 09:00 → 2027-06-17; nothing of iac on the 17th.
    expect(r).toMatchObject({ targetDate: "2027-06-17", targetTime: "09:00" });
  });

  it("lets a person reject and restore a topic, audited", async () => {
    const ids = await seedTopics();
    await ranking.decideTopic(ids.Terraform!, "reject", "Out of scope", { id: "admin", label: "admin@example.com" });
    expect(await candidate(ids.Terraform!)).toMatchObject({ status: "rejected", explanation: "Rejected by admin@example.com: Out of scope" });
    await ranking.decideTopic(ids.Terraform!, "restore", "", { id: "admin", label: "admin@example.com" });
    expect((await candidate(ids.Terraform!)).status).toBe("discovered");
    const audits = rowsOf<{ action: string }>(await db.execute(sql`select action from audit_log where target = ${ids.Terraform}`)).map((a) => a.action);
    expect(audits.sort()).toEqual(["editorial.topic.reject", "editorial.topic.restore"]);
    await expect(ranking.decideTopic(ids.Terraform!, "restore", "", { id: "admin", label: "admin" })).rejects.toMatchObject({ status: 409 });
  });

  it("queues open topics' keywords for DataForSEO only when asked", async () => {
    await seedTopics();
    const { staleKeywords } = await import("@/lib/seo-intel/dataforseo");
    const { getSeoSettings } = await import("@/lib/seo-intel/settings");
    const dfs = (await getSeoSettings()).dataforseo;
    expect(await staleKeywords(db, dfs, new Date())).not.toContain("terraform state locking with dynamodb");
    const withTopics = await staleKeywords(db, dfs, new Date(), { topics: true });
    expect(withTopics).toContain("terraform state locking with dynamodb");
    expect(withTopics).toContain("kubernetes 1.36 deprecates in-tree volume plugins");
  });
});
