import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import {
  isEmerging,
  opportunityFactors,
  rankByOpportunity,
  scoreOpportunity,
  topicAssessmentOf,
  topicOutcome,
  validationChecks,
  type OpportunityFactors,
  type OpportunityInput,
} from "@/lib/editorial/opportunity";
import { DEFAULT_OPPORTUNITY_WEIGHTS, OPPORTUNITY_FACTORS, opportunityWeightsOf, opportunityWeightsSchema, rankingSettingsSchema } from "@/lib/editorial/ranking-policy";
import { judge, type ValidationSettings } from "@/lib/editorial/validation";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

/**
 * Phase 05 (D-343): explainable, reproducible opportunity scoring; unavailable data is never a 0; emerging topics are
 * not rejected for missing search history; seven outcomes; twelve checks; audited editor overrides.
 */

const base = (over: Partial<OpportunityInput> = {}): OpportunityInput => ({
  searchVolume: null,
  keywordDifficulty: null,
  searchConsole: { synced: false, impressions: 0, bestPosition: null, ranking: 0 },
  scores: {},
  signals: {},
  overlapPath: "",
  categoryPriority: null,
  ...over,
});

describe("opportunity factors and score (pure)", () => {
  it("keeps unavailable data apart from a measured zero", () => {
    const none = opportunityFactors(base());
    expect(none.search_demand).toMatchObject({ value: null, status: "unavailable" });
    const zero = opportunityFactors(base({ searchVolume: 0 }));
    expect(zero.search_demand).toMatchObject({ value: 0, status: "measured" });

    const scores = { relevance: 0.8, audience_relevance: 0.8, originality: 0.6, evidence_potential: 0.6 };
    const withoutDemand = scoreOpportunity(opportunityFactors(base({ scores })));
    const withZeroDemand = scoreOpportunity(opportunityFactors(base({ scores, searchVolume: 0 })));
    // Unavailable: left out and its weight not counted. Measured 0: counted, so the score is lower.
    expect(withoutDemand.unavailable).toContain("search_demand");
    expect(withZeroDemand.unavailable).not.toContain("search_demand");
    expect(withoutDemand.score!).toBeGreaterThan(withZeroDemand.score!);
    expect(withoutDemand.coverage).toBeLessThan(withZeroDemand.coverage);
    expect(withoutDemand.explanation).toContain("No data for search demand");
    expect(withoutDemand.explanation).toContain("not counted as 0");
  });

  it("explains every factor: measured, judged or no data, with what it rests on", () => {
    const f = opportunityFactors(
      base({
        searchVolume: 1000,
        keywordDifficulty: 30,
        searchConsole: { synced: true, impressions: 400, bestPosition: 12, ranking: 1 },
        scores: { relevance: 0.9, audience_relevance: 0.7, trending_potential: 0.5, originality: 0.8, evidence_potential: 0.4 },
        signals: { news_source_count: 4 },
        categoryPriority: 80,
      }),
    );
    expect(f.search_demand.status).toBe("measured");
    expect(f.search_demand.basis).toContain("1,000 searches a month");
    expect(f.topical_relevance).toMatchObject({ value: 0.8, status: "judged" });
    expect(f.content_gap).toMatchObject({ value: 0.25, status: "measured" });
    expect(f.ranking_opportunity.value).toBeCloseTo((0.7 + 0.8) / 2, 6);
    expect(f.trending_signals.status).toBe("measured");
    expect(f.business_value).toMatchObject({ value: 0.8, status: "measured" });
    expect(f.original_evidence.value).toBeCloseTo(0.6, 6);
    const o = scoreOpportunity(f);
    expect(o.coverage).toBe(1);
    expect(o.unavailable).toEqual([]);
    // The contributions add up to the score.
    expect(Object.values(o.contributions).reduce((a, b) => a + b, 0)).toBeCloseTo(o.score!, 5);
  });

  it("scores the same input the same way every time, under any weights", () => {
    const input = base({ searchVolume: 2400, keywordDifficulty: 55, scores: { relevance: 0.7, audience_relevance: 0.6, trending_potential: 0.3 }, categoryPriority: 60 });
    const a = scoreOpportunity(opportunityFactors(input));
    const b = scoreOpportunity(opportunityFactors(structuredClone(input)));
    expect(b).toEqual(a);
    const w = { ...DEFAULT_OPPORTUNITY_WEIGHTS, search_demand: 50, topical_relevance: 5, content_gap: 5 };
    expect(scoreOpportunity(opportunityFactors(input), w)).toEqual(scoreOpportunity(opportunityFactors(input), w));
    expect(scoreOpportunity(opportunityFactors(input), w).score).not.toBe(a.score);
  });

  it("ranks deterministically: score, then coverage, then validation score, then newest, then id", () => {
    const f = (v: number | null): OpportunityFactors => Object.fromEntries(OPPORTUNITY_FACTORS.map((k) => [k, v === null ? { value: null, status: "unavailable", basis: "" } : { value: v, status: "measured", basis: "" }])) as OpportunityFactors;
    const partial = (v: number): OpportunityFactors => ({ ...f(v), search_demand: { value: null, status: "unavailable", basis: "" } });
    const topics = [
      { id: "e", factors: null, validationScore: 0.9 },
      { id: "d", factors: f(0.5), validationScore: 0.2, lastSeenAt: "2026-12-01T00:00:00Z" },
      { id: "c", factors: f(0.5), validationScore: 0.2, lastSeenAt: "2026-12-10T00:00:00Z" },
      { id: "b", factors: partial(0.5), validationScore: 0.9 },
      { id: "a", factors: f(0.9), validationScore: 0.1 },
      { id: "f", factors: f(0.5), validationScore: 0.2, lastSeenAt: "2026-12-10T00:00:00Z" },
    ];
    const order = (xs: typeof topics) => rankByOpportunity(xs).map((r) => r.topic.id);
    expect(order(topics)).toEqual(["a", "c", "f", "d", "b", "e"]);
    // Input order does not matter.
    expect(order([...topics].reverse())).toEqual(["a", "c", "f", "d", "b", "e"]);
    expect(rankByOpportunity(topics).map((r) => r.rank)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("validates the weights: whole percentages that add up to 100; bad saved weights fall back to the defaults", () => {
    expect(opportunityWeightsSchema.safeParse(DEFAULT_OPPORTUNITY_WEIGHTS).success).toBe(true);
    expect(OPPORTUNITY_FACTORS.reduce((n, k) => n + DEFAULT_OPPORTUNITY_WEIGHTS[k], 0)).toBe(100);
    expect(opportunityWeightsSchema.safeParse({ ...DEFAULT_OPPORTUNITY_WEIGHTS, search_demand: 21 }).success).toBe(false);
    expect(opportunityWeightsSchema.safeParse({ ...DEFAULT_OPPORTUNITY_WEIGHTS, search_demand: 19.5, topical_relevance: 20.5 }).success).toBe(false);
    expect(opportunityWeightsOf({ opportunityWeights: { ...DEFAULT_OPPORTUNITY_WEIGHTS, search_demand: 90 } })).toEqual(DEFAULT_OPPORTUNITY_WEIGHTS);
    // Older saved settings without weights still parse.
    expect(rankingSettingsSchema.safeParse({ categories: { allowed: [], priorities: {} }, selection: { maxPerRun: 1 }, lookupKeywords: true, spreadCategories: true }).success).toBe(true);
  });
});

describe("outcomes, checks and emerging topics (pure)", () => {
  it("reads the seven outcomes from the stored columns", () => {
    expect(topicOutcome({ status: "new", validationStatus: "new" })).toBe("new");
    expect(topicOutcome({ status: "new", validationStatus: "valid" })).toBe("valid");
    expect(topicOutcome({ status: "scheduled", validationStatus: "valid" })).toBe("valid");
    expect(topicOutcome({ status: "rejected", validationStatus: "invalid" })).toBe("invalid");
    expect(topicOutcome({ status: "new", validationStatus: "held" })).toBe("held");
    expect(topicOutcome({ status: "new", validationStatus: "failed" })).toBe("failed");
    expect(topicOutcome({ status: "rejected", validationStatus: "invalid", validation: { decision: "merged" } })).toBe("merged");
    expect(topicOutcome({ status: "routed", validationStatus: "invalid" })).toBe("refresh");
  });

  it("calls a new topic from X or news emerging, and an old or search-only one not", () => {
    const now = new Date("2026-12-15T00:00:00Z");
    expect(isEmerging({ firstSeenAt: "2026-12-10T00:00:00Z", sources: [{ kind: "news" }] }, now)).toBe(true);
    expect(isEmerging({ firstSeenAt: "2026-12-10T00:00:00Z", sources: [{ kind: "gsc_gap" }], signals: { x_velocity: 3 } }, now)).toBe(true);
    expect(isEmerging({ firstSeenAt: "2026-12-10T00:00:00Z", sources: [{ kind: "gsc_gap" }] }, now)).toBe(false);
    expect(isEmerging({ firstSeenAt: "2026-10-01T00:00:00Z", sources: [{ kind: "news" }] }, now)).toBe(false);
  });

  it("does not reject an emerging topic for missing search demand, even when the owner rejects topics without data", () => {
    const strict: ValidationSettings = { enabled: true, demand: { minImpressions: 10, minSearchVolume: 100, whenNoData: "reject" } };
    const input = { timeSensitive: false, queries: ["ebpf scheduler"], rows: [], articles: new Map(), searchVolume: null, window: ["2026-11-17", "2026-12-14"] as [string, string] };
    expect(judge(input, strict).outcome).toBe("rejected");
    const v = judge({ ...input, emerging: true }, strict);
    expect(v.outcome).toBe("valid");
    expect(v.checks.find((c) => c.key === "demand")).toMatchObject({ result: "skipped" });
    // Measured demand below the minimum still counts for an emerging topic: only missing data is forgiven.
    expect(judge({ ...input, emerging: true, searchVolume: 5 }, strict).outcome).toBe("rejected");
  });

  it("gives all twelve checks, with no data shown as no data", () => {
    const checks = validationChecks({
      scores: { relevance: 0.9, audience_relevance: 0.2, source_availability: 0.1 },
      searchIntent: "informational",
      overlapPath: "",
      duplicateOf: null,
      searchConsole: { synced: false, impressions: 0, bestPosition: null, ranking: 0 },
      demand: { value: null, status: "unavailable", basis: "" },
      emerging: true,
      timeSensitive: false,
      evidenceCount: 0,
    });
    expect(checks.map((c) => c.key)).toEqual(["niche", "audience", "search_intent", "existing_articles", "duplicates", "cannibalization", "search_demand", "freshness", "technical_relevance", "originality", "trustworthy_sources", "practical_value"]);
    const by = Object.fromEntries(checks.map((c) => [c.key, c.result]));
    expect(by).toMatchObject({ niche: "pass", audience: "fail", cannibalization: "unavailable", search_demand: "unavailable", trustworthy_sources: "fail", practical_value: "unavailable" });
    expect(checks.find((c) => c.key === "search_demand")!.detail).toContain("not held against it");
  });

  it("reads an older topic without an assessment as its outcome alone", () => {
    const a = topicAssessmentOf({ status: "new", validationStatus: "valid", validation: { outcome: "valid", scores: {} } });
    expect(a).toMatchObject({ outcome: "valid", record: null, factors: null, opportunity: null, checks: [], editorDecision: null });
    expect(topicAssessmentOf({ status: "new", validationStatus: "new", validation: null }).outcome).toBe("new");
  });
});

// --- Stored by the validation callback (PGlite) -----------------------------------------------------------------------

let db: Db;
const env = { ...process.env };
const NOW = new Date("2027-06-15T04:30:00Z");

const flows = await import("@/lib/editorial/topic-flows");
const discovery = await import("@/lib/editorial/discovery");
const ranking = await import("@/lib/editorial/ranking");
const validation = await import("@/lib/editorial/validation");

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

type Row = { id: string; status: string; validation_status: string; validation: Record<string, unknown>; validation_explanation: string | null; sources: { kind: string; url?: string }[] };
const topic = async (id: string) => rowsOf<Row>(await db.execute(sql`select * from seo_topic_candidates where id = ${id}`))[0]!;
const valid = (candidateId: string, over: Record<string, unknown> = {}) => ({
  candidateId,
  outcome: "valid",
  improvedTitle: "eBPF-based schedulers in Linux 6.19",
  angle: "What changes for platform teams",
  audience: "Platform engineers",
  format: "explainer",
  targetKeyword: "sched_ext",
  keywords: ["sched_ext", "ebpf scheduler"],
  score: 0.8,
  scores: { relevance: 0.9, audience_relevance: 0.8, trending_potential: 0.7, originality: 0.7 },
  suggestedCategory: "devops-sre",
  searchIntent: "informational",
  assessment: { technical_relevance: 0.9, practical_value: 0.8, source_availability: 0.8, evidence_potential: 0.6 },
  explanation: "Worth an article.",
  evidence: [{ url: "https://kernel.org/x", title: "Release", note: "" }],
  ...over,
});

async function seed(titles: string[], firstSeen?: string[]): Promise<string[]> {
  const r = await discovery.saveCandidates({
    runId: "disc-1",
    candidates: titles.map((title, i) => ({ title, summary: `Summary ${i}`, keywords: [title.split(" ")[0]!.toLowerCase()], sources: [{ kind: "news" as const, ref: `c${i}`, url: `https://example.org/${i}` }], signals: { news_source_count: i + 2 } })),
  });
  if (firstSeen) for (const [i, id] of r.createdIds.entries()) await db.execute(sql`update seo_topic_candidates set first_seen_at = ${firstSeen[i]!}::timestamptz where id = ${id}`);
  return r.createdIds;
}

describe("validation stores the record, the score breakdown and the checks", () => {
  it("records every field, scores without inventing demand and keeps the checks", async () => {
    const [id] = await seed(["Linux 6.19 sched_ext eBPF schedulers"], ["2027-06-14T00:00:00Z"]);
    await flows.validationClaimCallback({ runId: "run-a", limit: 5, candidateIds: [] }, NOW);
    const r = await flows.validationResultCallback({ runId: "run-a", results: [valid(id!)] }, NOW);
    expect(r.results[0]).toMatchObject({ outcome: "valid", status: "new", stored: true });
    type Stored = { decision: string; emerging: boolean; record: unknown; topicChecks: unknown[]; opportunity: { version: string; scoreAtValidation: number; factors: Record<string, { value: number | null; status: string }> } };
    const v = (await topic(id!)).validation as unknown as Stored;
    expect(v.decision).toBe("valid");
    expect(v.emerging).toBe(true);
    expect(v.record).toMatchObject({ originalTitle: "Linux 6.19 sched_ext eBPF schedulers", improvedTitle: "eBPF-based schedulers in Linux 6.19", primaryKeyword: "sched_ext", secondaryKeywords: ["ebpf scheduler"], searchIntent: "informational", targetAudience: "Platform engineers", articleAngle: "What changes for platform teams", recommendedContentType: "explainer" });
    expect(v.opportunity.version).toBe("opportunity-v1");
    expect(v.opportunity.factors.search_demand).toMatchObject({ value: null, status: "unavailable" });
    expect(v.opportunity.factors.trending_signals?.status).toBe("measured");
    expect(v.opportunity.scoreAtValidation).toBeGreaterThan(0);
    expect(v.topicChecks).toHaveLength(12);
    // Read back through Topics: the same score under the current (default) weights.
    const a = topicAssessmentOf({ status: "new", validationStatus: "valid", validation: v as unknown as Record<string, unknown> });
    expect(a.opportunity!.score).toBe(v.opportunity.scoreAtValidation);
  });

  it("merges a valid topic that repeats an older valid one, and adds its sources there", async () => {
    // Found under different words (discovery kept both); the strategist's improved title shows they are the same topic.
    const [older, newer] = await seed(["Kubernetes 1.36 deprecates in-tree volume plugins", "What the next Kubernetes release removes"], ["2027-06-10T00:00:00Z", "2027-06-14T00:00:00Z"]);
    expect(newer).toBeTruthy();
    await db.execute(sql`update seo_topic_candidates set validation_status = 'valid' where id = ${older!}`);
    await flows.validationClaimCallback({ runId: "run-a", limit: 5, candidateIds: [newer!] }, NOW);
    const r = await flows.validationResultCallback({ runId: "run-a", results: [valid(newer!, { improvedTitle: "Kubernetes 1.36 deprecates the in-tree volume plugins" })] }, NOW);
    expect(r.results[0]).toMatchObject({ outcome: "invalid", status: "rejected", reason: expect.stringContaining("Merged with the open topic") });
    const t = await topic(newer!);
    expect(t.validation).toMatchObject({ decision: "merged", mergedInto: { id: older } });
    expect(topicOutcome({ status: t.status, validationStatus: t.validation_status, validation: t.validation })).toBe("merged");
    expect((await topic(older!)).sources.map((s) => s.url)).toEqual(["https://example.org/0", "https://example.org/1"]);
    const [audit] = rowsOf<{ action: string }>(await db.execute(sql`select action from audit_log where target = ${newer!} and action = 'editorial.topic.merged'`));
    expect(audit).toBeTruthy();
  });

  it("holds a valid topic the strategist found too few trustworthy sources for", async () => {
    const [id] = await seed(["Unverified rumour about a new cloud region"]);
    await flows.validationClaimCallback({ runId: "run-a", limit: 5, candidateIds: [] }, NOW);
    const r = await flows.validationResultCallback({ runId: "run-a", results: [valid(id!, { assessment: { source_availability: 0.1 } })] }, NOW);
    expect(r.results[0]).toMatchObject({ outcome: "held", status: "new", reason: expect.stringContaining("too few trustworthy sources") });
    expect((await topic(id!)).validation.decision).toBe("held");
  });

  it("takes an older runner's result (no assessment, category or intent) as before", async () => {
    const [id] = await seed(["Argo CD sync waves and hooks"]);
    await flows.validationClaimCallback({ runId: "run-a", limit: 5, candidateIds: [] }, NOW);
    const old = valid(id!);
    delete (old as Record<string, unknown>).assessment;
    delete (old as Record<string, unknown>).suggestedCategory;
    delete (old as Record<string, unknown>).searchIntent;
    const r = await flows.validationResultCallback({ runId: "run-a", results: [old] }, NOW);
    expect(r.results[0]).toMatchObject({ outcome: "valid", stored: true });
    expect((await topic(id!)).validation.topicChecks).toHaveLength(12);
  });

  it("does not reject an emerging topic without demand data when the owner rejects topics without data", async () => {
    await validation.saveValidationSettings({ enabled: true, demand: { minImpressions: null, minSearchVolume: 100, whenNoData: "reject" } }, "admin");
    const [id] = await seed(["Linux 6.19 sched_ext eBPF schedulers"], ["2027-06-14T00:00:00Z"]);
    await flows.validationClaimCallback({ runId: "run-a", limit: 5, candidateIds: [] }, NOW);
    const r = await flows.validationResultCallback({ runId: "run-a", results: [valid(id!)] }, NOW);
    expect(r.results[0]).toMatchObject({ outcome: "valid", status: "new" });
  });
});

describe("a person overrides validation with an audited reason", () => {
  it("keeps who, why and what validation had decided, on the topic and in the audit log", async () => {
    const [a, b] = await seed(["Terraform state locking with DynamoDB", "Prometheus remote write tuning"]);
    await db.execute(sql`update seo_topic_candidates set status = 'rejected', validation_status = 'invalid' where id = ${a!}`);
    await flows.vouchForTopic(a!, "I run this in production", { id: "admin", label: "admin@example.com" });
    const ta = await topic(a!);
    expect(ta.validation.editorDecision).toMatchObject({ action: "override", by: "admin@example.com", reason: "I run this in production", from: { status: "rejected", validationStatus: "invalid", outcome: "invalid" } });
    const [auditA] = rowsOf<{ detail: Record<string, unknown> }>(await db.execute(sql`select detail from audit_log where target = ${a!} and action = 'editorial.topic.override'`));
    expect(auditA!.detail).toMatchObject({ reason: "I run this in production", before: { outcome: "invalid" }, after: { status: "new", validationStatus: "valid", outcome: "valid" } });

    await db.execute(sql`update seo_topic_candidates set validation_status = 'valid' where id = ${b!}`);
    await ranking.decideTopic(b!, "reject", "Covered by a talk already", { id: "admin", label: "admin@example.com" });
    const tb = await topic(b!);
    expect(tb.validation.editorDecision).toMatchObject({ action: "reject", reason: "Covered by a talk already", from: { outcome: "valid" } });
    const assessment = topicAssessmentOf({ status: tb.status, validationStatus: tb.validation_status, validation: tb.validation });
    expect(assessment.editorDecision?.reason).toBe("Covered by a talk already");
    const [auditB] = rowsOf<{ detail: Record<string, unknown> }>(await db.execute(sql`select detail from audit_log where target = ${b!} and action = 'editorial.topic.reject'`));
    expect(auditB!.detail).toMatchObject({ before: { status: "new", validationStatus: "valid" }, after: { status: "rejected" } });
  });
});
