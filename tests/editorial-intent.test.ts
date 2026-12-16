import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { bestOverlap, compareIntent, intentSignature, OVERLAP_THRESHOLD, storedOverlap, versionsDiffer, type OverlapSupport } from "@/lib/editorial/intent";
import { topicOutcome, validationChecks } from "@/lib/editorial/opportunity";
import { isNearDuplicateTitle } from "@/lib/seo-intel/editorial";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

/**
 * KAN-160 (D-385): keyword cannibalization and overlapping search intent are found before writing. The fixture is shared
 * with seo-agent/tests/test_intent.py, so the TypeScript and Python rules cannot drift apart.
 */
type Pair = { a: string; b: string; why: string; support?: OverlapSupport; score?: number; rule?: string };
const fixture = JSON.parse(readFileSync(path.join(__dirname, "..", "seo-agent", "tests", "fixtures", "intent_overlap.json"), "utf8")) as {
  signatures: { title: string; intent: string; primary: string | null; products: string[]; versions: string[] }[];
  overlapping: Pair[];
  distinct: Pair[];
};

describe("intent signatures and overlap (pure, shared fixture)", () => {
  it("classifies intent and names the entities and versions of a title", () => {
    expect(fixture.signatures.length).toBeGreaterThanOrEqual(8);
    for (const c of fixture.signatures) {
      const s = intentSignature(c.title);
      expect({ title: c.title, intent: s.intent, primary: s.primary, products: s.products, versions: s.versions }).toEqual({ title: c.title, intent: c.intent, primary: c.primary, products: c.products, versions: c.versions });
    }
  });

  it("detects the ten overlapping pairs, with the score Python gives too", () => {
    expect(fixture.overlapping).toHaveLength(10);
    for (const p of fixture.overlapping) {
      const c = compareIntent(intentSignature(p.a), intentSignature(p.b), p.support);
      expect({ pair: `${p.a} | ${p.b}`, overlap: c.overlap, rule: c.rule, score: c.score }).toEqual({ pair: `${p.a} | ${p.b}`, overlap: true, rule: "same_intent", score: p.score });
      expect(c.score).toBeGreaterThanOrEqual(OVERLAP_THRESHOLD);
      if (!p.support) expect(compareIntent(intentSignature(p.b), intentSignature(p.a)).overlap).toBe(true);
    }
  });

  it("keeps the ten distinct pairs apart for the stated reason, whatever the evidence", () => {
    expect(fixture.distinct).toHaveLength(10);
    for (const p of fixture.distinct) {
      const c = compareIntent(intentSignature(p.a), intentSignature(p.b));
      expect({ pair: `${p.a} | ${p.b}`, overlap: c.overlap, rule: c.rule }).toEqual({ pair: `${p.a} | ${p.b}`, overlap: false, rule: p.rule });
      expect(compareIntent(intentSignature(p.a), intentSignature(p.b), { rag: 0.99, gsc: 5 }).overlap).toBe(false);
    }
  });

  it("reads cost and saving words as one need (intent-v2: reduce costs, cutting spend)", () => {
    const a = intentSignature("Reduce EKS costs with Spot instances");
    const b = intentSignature("Cutting Amazon EKS spend using Spot capacity");
    expect(a.expanded).toEqual(["cost", "eks", "reduce", "spot"]);
    expect(b.expanded).toEqual(a.expanded);
    expect(compareIntent(a, b)).toMatchObject({ overlap: true, rule: "same_intent", score: 1 });
    expect(compareIntent(intentSignature("How to reduce EKS costs"), intentSignature("Lowering your Amazon EKS spend"))).toMatchObject({ overlap: true, score: 0.88 });
    expect(compareIntent(intentSignature("Reduce EKS costs"), intentSignature("Reduce EKS pod startup latency")).overlap).toBe(false);
  });

  it("catches what the title near-duplicate check misses (the regression on master)", () => {
    // The known failure case of the ticket: no shared title, same search need.
    expect(isNearDuplicateTitle("Karpenter on EKS", ["EKS autoscaling"])).toBeNull();
    expect(compareIntent(intentSignature("Karpenter on EKS"), intentSignature("EKS autoscaling")).overlap).toBe(true);
    const missed = fixture.overlapping.filter((p) => !isNearDuplicateTitle(p.a, [p.b]));
    expect(missed.length).toBeGreaterThanOrEqual(5);
  });

  it("needs RAG or Search Console evidence for a looser match, and ignores junk evidence", () => {
    const [a, b] = [intentSignature("Terraform state locking with S3 and DynamoDB"), intentSignature("How to configure Terraform remote state locking on AWS S3")];
    expect(compareIntent(a, b).overlap).toBe(false);
    expect(compareIntent(a, b, { gsc: 2 }).overlap).toBe(true);
    expect(compareIntent(a, b, { rag: 0.9 }).overlap).toBe(true);
    expect(compareIntent(a, b, { rag: Number.NaN, gsc: -1 }).overlap).toBe(false);
    expect(versionsDiffer(["1.35"], ["1.35.2"])).toBe(false);
    expect(versionsDiffer(["1.34"], ["1.35"])).toBe(true);
  });

  it("picks the strongest target deterministically and says what it is", () => {
    const m = bestOverlap(["Karpenter on EKS"], [
      { kind: "calendar", id: "c1", title: "EKS autoscaling" },
      { kind: "article", id: "p1", title: "EKS autoscaling", path: "/blog/eks-autoscaling" },
      { kind: "topic", id: "t1", title: "GKE autoscaling with Cluster Autoscaler" },
    ]);
    expect(m?.target).toMatchObject({ kind: "article", id: "p1" });
    const stored = storedOverlap(m!, true);
    expect(stored).toMatchObject({ version: "intent-v2", outcome: "update_existing", target: { kind: "article", path: "/blog/eks-autoscaling" }, signature: { primary: "karpenter" } });
    expect(stored.reason).toContain("your article “EKS autoscaling” (/blog/eks-autoscaling)");
    expect(storedOverlap(m!, false).outcome).toBe("kept");
    expect(bestOverlap(["Karpenter on EKS"], [{ kind: "topic", id: "t1", title: "GKE autoscaling with Cluster Autoscaler" }])).toBeNull();
  });

  it("turns the overlap into the existing-articles or duplicates check, keeping twelve checks", () => {
    const base = { scores: {}, searchIntent: "", overlapPath: "", duplicateOf: null, searchConsole: { synced: false, impressions: 0, bestPosition: null, ranking: 0 }, demand: { value: null, status: "unavailable" as const, basis: "" }, emerging: false, timeSensitive: false, evidenceCount: 0 };
    const article = validationChecks({ ...base, intentOverlap: { outcome: "update_existing", target: { kind: "article", title: "EKS autoscaling", path: "/blog/eks" }, reason: "Asks the same as your article." } });
    expect(article).toHaveLength(12);
    expect(article.find((c) => c.key === "existing_articles")).toMatchObject({ result: "fail", detail: "Asks the same as your article." });
    const calendar = validationChecks({ ...base, intentOverlap: { outcome: "kept", target: { kind: "calendar", title: "EKS autoscaling", path: null }, reason: "Kept." } });
    expect(calendar.find((c) => c.key === "duplicates")).toMatchObject({ result: "warning" });
  });
});

// --- Validation and discovery (PGlite) --------------------------------------------------------------------------------

let db: Db;
const env = { ...process.env };
const NOW = new Date("2027-06-15T04:30:00Z");
const flows = await import("@/lib/editorial/topic-flows");
const discovery = await import("@/lib/editorial/discovery");
const { renderMetrics } = await import("@/lib/metrics");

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

type Row = { id: string; status: string; validation_status: string; validation: Record<string, unknown> & { intentOverlap?: { outcome: string; score: number; target: { kind: string; id: string; path: string | null }; reason: string } }; validation_explanation: string | null; recommendation_id: string | null };
const topic = async (id: string) => rowsOf<Row>(await db.execute(sql`select * from seo_topic_candidates where id = ${id}`))[0]!;
const valid = (candidateId: string, over: Record<string, unknown> = {}) => ({
  candidateId,
  outcome: "valid",
  improvedTitle: "",
  keywords: [],
  scores: { relevance: 0.9, audience_relevance: 0.8 },
  assessment: { source_availability: 0.8 },
  explanation: "Worth an article.",
  ...over,
});

async function seed(title: string, firstSeen = "2027-06-14T00:00:00Z", signals: Record<string, unknown> = {}): Promise<string> {
  const r = await discovery.saveCandidates({ runId: `disc-${title}`, candidates: [{ title, summary: "", keywords: [], sources: [{ kind: "news" as const, ref: title, url: `https://example.org/${encodeURIComponent(title)}` }], signals }] });
  const id = r.createdIds[0]!;
  expect(id).toBeTruthy();
  await db.execute(sql`update seo_topic_candidates set first_seen_at = ${firstSeen}::timestamptz where id = ${id}`);
  return id;
}

async function publish(slug: string, title: string) {
  await db.insert(schema.post).values({ collection: "blog", slug, title, description: "d", category: "devops-sre", contentType: "mdx", authorId: "admin", status: "published", publishedAt: new Date("2027-05-01T00:00:00Z") });
}

async function validate(id: string, over: Record<string, unknown> = {}) {
  await flows.validationClaimCallback({ runId: "run-a", limit: 5, candidateIds: [id] }, NOW);
  return flows.validationResultCallback({ runId: "run-a", results: [valid(id, over)] }, NOW);
}

describe("validation routes or merges a topic that asks the same as an existing item", () => {
  it("routes a topic to update the published article it overlaps (EKS autoscaling vs Karpenter on EKS)", async () => {
    const id = await seed("Karpenter on EKS");
    await publish("eks-autoscaling", "EKS autoscaling");
    const r = await validate(id, { overlaps: [{ path: "/blog/eks-autoscaling", similarity: 0.82 }] });
    expect(r.results[0]).toMatchObject({ outcome: "invalid", status: "routed", reason: expect.stringContaining("your article “EKS autoscaling” (/blog/eks-autoscaling)") });
    const t = await topic(id);
    expect(t.recommendation_id).toBeTruthy();
    expect(t.validation).toMatchObject({ routedTo: "content_audit", target: { path: "/blog/eks-autoscaling" }, decision: "refresh" });
    expect(t.validation.intentOverlap).toMatchObject({ outcome: "update_existing", target: { kind: "article", path: "/blog/eks-autoscaling" } });
    expect(t.validation.intentOverlap!.reason).toContain("similarity 0.82");
    const checks = t.validation.topicChecks as { key: string; result: string }[];
    expect(checks).toHaveLength(12);
    expect(checks.find((c) => c.key === "existing_articles")!.result).toBe("fail");
    const [rec] = rowsOf<{ rule_key: string; problem: string }>(await db.execute(sql`select rule_key, problem from seo_recommendations where id = ${t.recommendation_id}`));
    expect(rec).toMatchObject({ rule_key: "content_update.topic_research", problem: expect.stringContaining("Karpenter on EKS") });
    const [audit] = rowsOf<Record<string, unknown>>(await db.execute(sql`select * from audit_log where target = ${id} and action = 'editorial.topic.routed'`));
    expect(JSON.stringify(audit)).toContain("intentOverlap");
    expect(await renderMetrics()).toMatch(/moks_editorial_topic_intent_overlap_total\{outcome="update_existing"\} [1-9]/);
  });

  it("merges a topic into an older open topic that asks the same in other words", async () => {
    const older = await seed("How to set up Karpenter on Amazon EKS", "2027-06-10T00:00:00Z");
    await db.execute(sql`update seo_topic_candidates set validation_status = 'valid' where id = ${older}`);
    const newer = await seed("Installing Karpenter on EKS: a step-by-step guide");
    const r = await validate(newer);
    expect(r.results[0]).toMatchObject({ outcome: "invalid", status: "rejected" });
    const t = await topic(newer);
    expect(t.validation).toMatchObject({ decision: "merged", mergedInto: { id: older } });
    expect(topicOutcome({ status: t.status, validationStatus: t.validation_status, validation: t.validation as { decision?: string; mergedInto?: unknown } })).toBe("merged");
    expect(t.validation.intentOverlap).toMatchObject({ outcome: "merge", target: { kind: "topic", id: older } });
  });

  it("merges a topic into a calendar entry no topic stands behind", async () => {
    const id = await seed("Troubleshooting Kubernetes CrashLoopBackOff errors");
    const [cal] = rowsOf<{ id: string }>(await db.execute(sql`insert into seo_editorial_calendar (title, status, kind, brief, evidence) values ('Fix CrashLoopBackOff in Kubernetes pods', 'approved', 'editorial_idea', '{}'::jsonb, '[]'::jsonb) returning id`));
    const r = await validate(id);
    expect(r.results[0]).toMatchObject({ outcome: "invalid", status: "rejected" });
    const t = await topic(id);
    expect(t.validation).toMatchObject({ decision: "merged", mergedInto: { id: cal!.id, kind: "calendar" } });
    expect(t.validation.intentOverlap).toMatchObject({ outcome: "merge", target: { kind: "calendar", id: cal!.id } });
    const [audit] = rowsOf<{ id: string }>(await db.execute(sql`select id from audit_log where target = ${id} and action = 'editorial.topic.merged'`));
    expect(audit).toBeTruthy();
  });

  it("keeps a person's own topic valid and only shows the overlap", async () => {
    const id = await seed("Karpenter on EKS", "2027-06-14T00:00:00Z", { manual: { by: "admin" } });
    await publish("eks-autoscaling", "EKS autoscaling");
    const r = await validate(id);
    expect(r.results[0]).toMatchObject({ outcome: "valid", status: "new" });
    expect((await topic(id)).validation.intentOverlap).toMatchObject({ outcome: "kept", target: { kind: "article" } });
  });

  it("leaves distinct topics alone: same keyword, different version; how-to vs comparison", async () => {
    const id = await seed("Kubernetes 1.36 release notes");
    const other = await seed("How to install Argo CD");
    await publish("k8s-135", "Kubernetes 1.35 release notes");
    await publish("argocd-vs-flux", "Argo CD vs Flux CD");
    for (const x of [id, other]) {
      const r = await validate(x);
      expect(r.results[0]).toMatchObject({ outcome: "valid", status: "new" });
      expect((await topic(x)).validation.intentOverlap).toBeUndefined();
    }
  });
});

describe("discovery records an intent overlap through decision accounting", () => {
  it("keeps the candidate as an invalid topic with the decision already_covered / same_search_intent", async () => {
    await db.execute(sql`insert into seo_editorial_calendar (title, status, kind, brief, evidence) values ('EKS autoscaling', 'approved', 'editorial_idea', '{}'::jsonb, '[]'::jsonb)`);
    const r = await discovery.saveCandidates({ runId: "run-1", candidates: [{ candidateKey: "news:karpenter", title: "Karpenter on EKS", sources: [{ kind: "news" as const, ref: "k" }], signals: {} }] });
    expect(r.created).toBe(0);
    expect(r.decisions).toEqual([expect.objectContaining({ decision: "already_covered", rule: "same_search_intent", target: "EKS autoscaling" })]);
    expect(r.decisions[0]!.detail).toMatchObject({ intent: "informational", version: "intent-v2" });
    const [kept] = rowsOf<{ status: string; validation: { checks: { key: string }[] } }>(await db.execute(sql`select status, validation from seo_topic_candidates where title = 'Karpenter on EKS'`));
    expect(kept).toMatchObject({ status: "rejected", validation: { checks: [{ key: "intent_overlap" }] } });
  });
});
