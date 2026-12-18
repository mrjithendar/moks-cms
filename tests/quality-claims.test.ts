import fs from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { fakeR2 } from "./fake-r2";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
const r2 = fakeR2();
vi.mock("@/lib/storage", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/storage")>()), ...r2 }));

const claims = await import("@/lib/editorial/quality/claims");
const polarity = await import("@/lib/editorial/quality/polarity");
const quantities = await import("@/lib/editorial/quality/quantities");
const { evidenceOf } = await import("@/lib/editorial/quality/facts");
const checks = await import("@/lib/editorial/quality/checks");
const store = await import("@/lib/editorial/quality/store");
const service = await import("@/lib/editorial/quality/service");
const review = await import("@/lib/editorial/quality/claim-review");
const { approvalBlockers } = await import("@/lib/editorial/quality/gate");
const { getQualityReport, qualitySummaryForPost } = await import("@/lib/editorial/quality/report");
const cal = await import("@/lib/seo-intel/calendar");

type Ctx = import("@/lib/editorial/quality/claims").ClaimContext;
type Evidence = import("@/lib/editorial/quality/types").EvidenceItem;
type Stored = import("@/lib/editorial/quality/types").StoredCheck;
type Result = import("@/lib/editorial/quality/types").CheckResult;

/**
 * Phase 11 (D-355): claim-to-evidence. Every material factual claim of an article is matched against the evidence on
 * record (research quotes, retrieved source excerpts, Lab output, the author's notes), classified, and — in an article
 * the crew wrote — holds approval until it is backed, fixed or accepted by a person. A model's opinion is never evidence.
 */

const ev = (over: Partial<Evidence> = {}): Evidence => ({ kind: "research", ref: "research:1", text: "", url: "https://example.org/a", version: null, stale: false, versionMismatch: false, retrievedAt: null, ...over });
const ctx = (over: Partial<Ctx> = {}): Ctx => ({ aiDrafted: true, evidence: [], unverified: [], reviews: {}, ...over });
const one = (body: string, c: Ctx) => {
  const out = claims.evaluateClaims(body, c);
  expect(out).toHaveLength(1);
  return out[0]!;
};

describe("the claim patterns shared with the writing check", () => {
  it("match the fixture the Python tests read too", () => {
    const fixture = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../seo-agent/tests/fixtures/claim_patterns.json"), "utf8")) as { cases: { text: string; first_person: boolean; production: boolean; number: boolean; quantity: boolean }[] };
    expect(fixture.cases.length).toBeGreaterThanOrEqual(10);
    for (const c of fixture.cases) {
      expect([c.text, claims.FIRST_PERSON.test(c.text)]).toEqual([c.text, c.first_person]);
      expect([c.text, claims.PRODUCTION.test(c.text)]).toEqual([c.text, c.production]);
      expect([c.text, claims.NUMBER_CLAIMS.test(c.text)]).toEqual([c.text, c.number]);
      expect([c.text, quantities.quantityClaim(c.text)]).toEqual([c.text, c.quantity]); // KAN-164
    }
  });
});

describe("polarity contradictions shared with the research evidence check (KAN-161)", () => {
  type PolarityCase = { claim: string; evidence: string; conflict: string | null; claimWord?: string; evidenceWord?: string };
  const fixture = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../seo-agent/tests/fixtures/claim_polarity.json"), "utf8")) as { cases: PolarityCase[] };

  it("match the fixture the Python tests read too: every kind both ways, and the controls stay consistent", () => {
    expect(fixture.cases.length).toBeGreaterThanOrEqual(30);
    const kinds = new Set(fixture.cases.map((c) => c.conflict));
    for (const k of ["negation", "direction", "state", "bound", "order", "truth", null]) expect(kinds.has(k as string | null)).toBe(true);
    for (const c of fixture.cases) {
      const got = polarity.polarityContradiction(c.claim, c.evidence);
      const want = c.conflict ? { kind: c.conflict, claimWord: c.claimWord, evidenceWord: c.evidenceWord } : null;
      expect([c.claim, c.evidence, got && { kind: got.kind, claimWord: got.claimWord, evidenceWord: got.evidenceWord }]).toEqual([c.claim, c.evidence, want]);
    }
  });

  it("names both words in the reason a reviewer reads", () => {
    expect(polarity.polarityReason({ kind: "direction", claimWord: "reduces", evidenceWord: "increases" })).toBe('The evidence says "increases"; the article says "reduces".');
    expect(polarity.polarityReason({ kind: "negation", claimWord: "", evidenceWord: "not" })).toContain('negates it ("not")');
    expect(polarity.polarityReason({ kind: "negation", claimWord: "never", evidenceWord: "" })).toContain('The article negates it ("never")');
  });
});

describe("claim extraction", () => {
  it("finds figures, versions, dates, production and first-hand claims in prose, with their section, and skips code, tables and plain steps", () => {
    const body = [
      "Intro without a claim, just context for the reader.",
      "",
      "## Results",
      "",
      "Cold starts dropped by 40% after the change. Create a Gateway first and then the routes.",
      "",
      "- Kubernetes 1.29 removed the old flag.",
      "",
      "```bash",
      "echo 'this is 99% fast and released in 2020'",
      "```",
      "",
      "| tool | speed |",
      "| a | 50% |",
      "",
      "## Background",
      "",
      "The project was released in 2019 and is used in production by large teams. We migrated three clusters to it.",
    ].join("\n");
    const out = claims.extractClaims(body);
    expect(out.map((c) => [c.section, c.kinds])).toEqual([
      ["Results", ["number", "quantity"]],
      ["Results", ["version"]],
      ["Background", ["date", "production"]],
      ["Background", ["first_hand"]],
    ]);
    expect(out.map((c) => c.position)).toEqual([0, 1, 2, 3]);
    // The key is the normalised sentence: formatting does not change it, a word does.
    expect(claims.claimKeyOf("Cold starts dropped by **40%**.")).toBe(claims.claimKeyOf("cold  starts dropped by 40%."));
    expect(claims.claimKeyOf("Cold starts dropped by 40%.")).not.toBe(claims.claimKeyOf("Cold starts dropped by 45%."));
  });

  it("marks opinions as not material", () => {
    const [c] = claims.extractClaims("I think it is about 30% easier to read than the old config.");
    expect(c).toMatchObject({ opinion: true, material: false });
    expect(one("I think it is about 30% easier to read than the old config.", ctx()).verdict).toBe("opinion");
  });
});

describe("verdicts (deterministic: evidence text, never a model's word)", () => {
  const BODY = "Cold starts dropped by 40% after enabling the cache.";

  it("supported: the evidence states it with the same figures", () => {
    const c = one(BODY, ctx({ evidence: [ev({ text: "Enabling the cache, cold starts dropped by 40% in the benchmark." })] }));
    expect(c).toMatchObject({ verdict: "supported", confidence: "medium", method: "research", blocking: false, sourceUrl: "https://example.org/a" });
    expect(c.evidence?.kind).toBe("research");
    // A retrieved excerpt or Lab output is stronger evidence than the research brief's quote.
    expect(one(BODY, ctx({ evidence: [ev({ kind: "excerpt", text: "cold starts dropped by 40% after enabling the cache" })] })).confidence).toBe("high");
  });

  it("contradicted: the same statement with other figures (medium for a quantity in the same dimension, low for plain numbers: a person confirms)", () => {
    const c = one(BODY, ctx({ evidence: [ev({ text: "Cold starts dropped by 15% after enabling the cache." })] }));
    // KAN-164: 40% and 15% are both percentages: compared as values, not digits.
    expect(c).toMatchObject({ verdict: "contradicted", confidence: "medium", method: "quantity_compare", blocking: true });
    expect(c.reason).toContain("states 15%; the article says 40%");
    const plain = one("The chart lists over 120 maintainers in the project.", ctx({ evidence: [ev({ text: "The chart lists over 45 maintainers in the project." })] }));
    expect(plain).toMatchObject({ verdict: "contradicted", confidence: "low", blocking: true });
  });

  it("unsupported: nothing states it, or the research flagged it as not verified", () => {
    expect(one(BODY, ctx())).toMatchObject({ verdict: "unsupported", method: "no_evidence", blocking: true });
    expect(one(BODY, ctx({ unverified: ["Cold starts dropped by 40% after enabling the cache"] }))).toMatchObject({ verdict: "unsupported", method: "research_unverified" });
  });

  it("outdated: the evidence names a newer version of the same product, or the source is stale", () => {
    const c = one("Kubernetes 1.27 adds the sidecar containers feature.", ctx({ evidence: [ev({ text: "Kubernetes 1.29 adds the sidecar containers feature as beta." })] }));
    expect(c).toMatchObject({ verdict: "outdated", method: "version_compare", applicableVersion: "kubernetes 1.27" });
    expect(one(BODY, ctx({ evidence: [ev({ text: "cold starts dropped by 40% after enabling the cache", stale: true })] })).verdict).toBe("outdated");
  });

  it("requires human review: first-hand statements and unretrieved citations in an article a person wrote", () => {
    const human = ctx({ aiDrafted: false });
    expect(one("We migrated three clusters to Gateway API last spring.", human)).toMatchObject({ verdict: "needs_review", blocking: false });
    expect(one(BODY, human)).toMatchObject({ verdict: "needs_review", blocking: false });
    expect(one(`${BODY.slice(0, -1)} ([report](https://example.org/r)).`, ctx())).toMatchObject({ verdict: "needs_review", method: "cited_not_retrieved", sourceUrl: "https://example.org/r" });
  });

  it("a first-hand claim in a crew draft needs Lab output or the author's notes, not research", () => {
    const text = "We benchmarked the proxy at 5,000 requests per second.";
    expect(one(text, ctx({ evidence: [ev({ text: "The proxy handles 5,000 requests per second in benchmarks." })] })).verdict).toBe("unsupported");
    expect(one(text, ctx({ evidence: [ev({ kind: "author_notes", ref: "brief:notes", text: "I benchmarked the proxy at 5,000 requests per second on one node." })] }))).toMatchObject({ verdict: "supported", method: "author_notes" });
    expect(one(text, ctx({ evidence: [ev({ kind: "lab", ref: "lab:1", text: "$ bench proxy\nproxy: 5,000 requests per second" })] }))).toMatchObject({ verdict: "supported", confidence: "high" });
  });

  // KAN-161: the factual regression set's tests 1 and 2 (both "supported" before: every word but one matched).
  it("contradicted: the evidence states the same thing with the opposite direction or a negation (high confidence, blocks)", () => {
    const t1 = one("The database reduces memory consumption by 30%.", ctx({ evidence: [ev({ kind: "excerpt", ref: "evidence:e1", text: "The database increases memory consumption by 30%." })] }));
    expect(t1).toMatchObject({ verdict: "contradicted", confidence: "high", method: "polarity_direction", blocking: true, evidenceRef: "evidence:e1" });
    expect(t1.reason).toContain('"increases"');
    expect(t1.reason).toContain('"reduces"');
    expect(t1.evidence?.excerpt).toContain("increases memory consumption");
    const t2 = one("Kubernetes 1.30 supports automatic database replication.", ctx({ evidence: [ev({ text: "Kubernetes 1.30 does not support automatic database replication." })] }));
    expect(t2).toMatchObject({ verdict: "contradicted", confidence: "high", method: "polarity_negation", blocking: true });
    expect(t2.reason).toContain('"not"');
  });

  it("contradicted by polarity: enabled/disabled, minimum/maximum and before/after; an opposite item never supports", () => {
    const pairs: [string, string, string][] = [
      ["Pod security admission is enabled by default since version 1.25.", "Pod security admission is disabled by default since version 1.25.", "polarity_state"],
      ["The service needs a minimum of three replicas for 99.9% availability.", "The service needs a maximum of three replicas for 99.9% availability.", "polarity_bound"],
      ["The controller drains each node before it terminates the instance in 2024.", "The controller drains each node after it terminates the instance in 2024.", "polarity_order"],
    ];
    for (const [claim, evidence, method] of pairs) expect(one(claim, ctx({ evidence: [ev({ text: evidence })] }))).toMatchObject({ verdict: "contradicted", method, blocking: true });
  });

  it("contradicted with medium confidence when other evidence states it as written (the sources disagree)", () => {
    const c = one("The database reduces memory consumption by 30%.", ctx({ evidence: [ev({ text: "The database reduces memory consumption by 30%." }), ev({ kind: "excerpt", ref: "evidence:e2", text: "The database increases memory consumption by 30%." })] }));
    expect(c).toMatchObject({ verdict: "contradicted", confidence: "medium", method: "polarity_direction", evidenceRef: "evidence:e2", blocking: true });
    expect(c.reason).toContain("a person decides which is right");
  });

  it("shows the contradicting sentence of a long evidence item", () => {
    const filler = "Unrelated setup notes about the cluster and its namespaces. ".repeat(10);
    const c = one("The database reduces memory consumption by 30%.", ctx({ evidence: [ev({ kind: "excerpt", text: `${filler}In our tests the database increases memory consumption by 30%. ${filler}` })] }));
    expect(c.verdict).toBe("contradicted");
    expect(c.evidence?.excerpt).toBe("In our tests the database increases memory consumption by 30%.");
  });

  it("stays supported for the same polarity, a paraphrase and 'not only … but also'", () => {
    expect(one("Kubernetes 1.30 supports automatic database replication.", ctx({ evidence: [ev({ text: "Kubernetes 1.30 supports automatic database replication for StatefulSets." })] })).verdict).toBe("supported");
    expect(one("The proxy not only caches 40% of responses but also compresses them.", ctx({ evidence: [ev({ text: "The proxy caches 40% of responses and compresses them." })] })).verdict).toBe("supported");
    expect(one("Legacy clients are not unsupported in version 2.4.", ctx({ evidence: [ev({ text: "Legacy clients are supported in version 2.4." })] })).verdict).not.toBe("contradicted");
  });

  it("a high-confidence contradiction blocks an article a person wrote too; a figures-only contradiction does not", () => {
    const human = ctx({ aiDrafted: false, evidence: [ev({ kind: "author_notes", ref: "notes", text: "The database increases memory consumption by 30%." })] });
    expect(one("The database reduces memory consumption by 30%.", human)).toMatchObject({ verdict: "contradicted", confidence: "high", blocking: true });
    expect(one("Cold starts dropped by 40% after enabling the cache.", ctx({ aiDrafted: false, evidence: [ev({ text: "Cold starts dropped by 15% after enabling the cache." })] }))).toMatchObject({ verdict: "contradicted", confidence: "medium", blocking: false });
    expect(claims.claimBlocks({ material: true, verdict: "contradicted", confidence: "high", review: { decision: "accepted", by: "a", at: "t", note: null } }, false)).toBe(false);
    expect(claims.claimBlocks({ material: true, verdict: "contradicted", review: null }, true)).toBe(true);
    expect(claims.claimBlocks({ material: false, verdict: "contradicted", confidence: "high", review: null }, false)).toBe(false);
  });

  it("judges a whole article with mixed evidence claim by claim", () => {
    const body = [
      "## Memory",
      "",
      "The database reduces memory consumption by 30%. Kubernetes 1.30 supports automatic database replication.",
      "",
      "Cold starts dropped by 40% after enabling the cache. The scheduler places 20% of pods on spot nodes.",
    ].join("\n");
    const out = claims.evaluateClaims(body, ctx({
      evidence: [
        ev({ kind: "excerpt", ref: "evidence:1", text: "The database increases memory consumption by 30%." }),
        ev({ kind: "excerpt", ref: "evidence:2", text: "Kubernetes 1.30 does not support automatic database replication." }),
        ev({ kind: "excerpt", ref: "evidence:3", text: "Cold starts dropped by 40% after enabling the cache." }),
      ],
    }));
    expect(out.map((c) => [c.verdict, c.method, c.blocking])).toEqual([
      ["contradicted", "polarity_direction", true],
      ["contradicted", "polarity_negation", true],
      ["supported", "excerpt", false],
      ["unsupported", "no_evidence", true],
    ]);
    const claimCheck = checks.evidenceChecks(facts({ body, claimContext: ctx() }), out).find((r) => r.checkId === "claim_evidence")!;
    expect(claimCheck).toMatchObject({ status: "failed", evidence: { polarity: { polarity_direction: 1, polarity_negation: 1 }, verdicts: { contradicted: 2, supported: 1, unsupported: 1 } } });
  });

  it("keeps the research's contradicting excerpts as evidence, so the article's claim is checked against them", () => {
    const research = { claims: [], sources: [], details: { evidence: [
      { id: "e1", status: "contradicted", excerpt: "The database increases memory consumption by 30%.", url: "https://example.org/a" },
      { id: "e2", status: "unsupported", excerpt: "Something else entirely.", url: "https://example.org/b" },
    ] } };
    const got = evidenceOf({ research, document: null, brief: null });
    expect(got.evidence.map((e) => e.ref)).toEqual(["evidence:e1"]);
  });

  it("a person's decision: accepting unblocks, rejecting always blocks", () => {
    const key = claims.claimKeyOf(BODY);
    const at = "2027-06-15T00:00:00Z";
    expect(one(BODY, ctx({ reviews: { [key]: { decision: "accepted", by: "a@example.com", at, note: null } } })).blocking).toBe(false);
    expect(one(BODY, ctx({ aiDrafted: false, reviews: { [key]: { decision: "rejected", by: "a@example.com", at, note: "Wrong figure" } } })).blocking).toBe(true);
  });
});

describe("conflicting research sources (KAN-175, D-380)", () => {
  const K8S = "https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/";
  const BLOG = "https://blog.example.org/pod-shutdown";
  const research = (origin: string) => ({
    claims: [{ id: "c1", claim: "The default termination grace period is 30 seconds.", sourceIds: ["s1"], support: "conflicting_sources", verified: false }],
    sources: [{ id: "s1", url: K8S }, { id: "s2", url: BLOG }],
    conflicts: [{ topic: "The default termination grace period is 30 seconds.", origin, kind: "quantity", positions: [{ claim: "The default termination grace period is 30 seconds.", sourceIds: ["s1"] }, { claim: "Kubernetes gives every pod a default termination grace period of 60 seconds.", sourceIds: ["s2"] }], note: "The sources disagree (30 s against 60 s)." }],
    details: { evidence: [] },
  });
  const conflictsOf = (origin: string) => evidenceOf({ research: research(origin), document: null, brief: null }).sourceConflicts;

  it("reads only the conflicts the evidence check found, with each side's source", () => {
    expect(conflictsOf("deterministic")).toEqual([{ claim: "The default termination grace period is 30 seconds.", kind: "quantity", sides: [{ text: "The default termination grace period is 30 seconds.", url: K8S }, { text: "Kubernetes gives every pod a default termination grace period of 60 seconds.", url: BLOG }], note: "The sources disagree (30 s against 60 s)." }]);
    expect(conflictsOf("model_reported")).toEqual([]); // a model's report is never evidence either way
    expect(conflictsOf(undefined as never)).toEqual([]); // briefs saved before KAN-175
  });

  it("holds an AI draft that states either side until a person decides, and names both sources", () => {
    for (const body of ["The default termination grace period is 30 seconds.", "Kubernetes gives every pod a default termination grace period of 60 seconds."]) {
      const v = one(body, ctx({ sourceConflicts: conflictsOf("deterministic"), evidence: [ev({ text: "The default termination grace period is 30 seconds.", url: K8S })] }));
      expect(v).toMatchObject({ verdict: "needs_review", method: "conflicting_sources", blocking: true });
      expect(v.reason).toContain(K8S);
      expect(v.reason).toContain(BLOG);
    }
  });

  it("does not block a person's own article, and a person's acceptance unblocks an AI draft", () => {
    const body = "The default termination grace period is 30 seconds.";
    const c = { sourceConflicts: conflictsOf("deterministic") };
    expect(one(body, ctx({ ...c, aiDrafted: false })).blocking).toBe(false);
    const key = claims.claimKeyOf(body);
    expect(one(body, ctx({ ...c, reviews: { [key]: { decision: "accepted", by: "a@example.com", at: "2027-06-15T00:00:00Z", note: "Docs win" } } })).blocking).toBe(false);
  });

  it("leaves an unrelated claim to the usual checks, and a model-reported conflict resolves nothing", () => {
    const other = one("Kubernetes 1.30 deprecates the flowcontrol v1beta3 API.", ctx({ sourceConflicts: conflictsOf("deterministic") }));
    expect(other.method).not.toBe("conflicting_sources");
    const reported = one("The default termination grace period is 30 seconds.", ctx({ sourceConflicts: conflictsOf("model_reported"), evidence: [ev({ text: "The default termination grace period is 30 seconds.", url: K8S })] }));
    expect(reported.method).not.toBe("conflicting_sources");
  });

  it("checks a plain statement (no figure or marker) only when the evidence states the opposite or the sources disagree on it", () => {
    const body = "Caching makes queries slower on large tables.";
    expect(claims.evaluateClaims(body, ctx())).toEqual([]);
    expect(claims.evaluateClaims(body, ctx({ evidence: [ev({ text: "Read replicas spread the load across nodes." })] }))).toEqual([]);
    const got = one(body, ctx({ evidence: [ev({ text: "Caching makes queries faster on large tables." })] }));
    expect(got).toMatchObject({ verdict: "contradicted", kinds: [], blocking: true });
    const side = one("Graceful shutdown is enabled by default for every pod.", ctx({ sourceConflicts: [{ claim: "Graceful shutdown is enabled by default for every pod.", kind: "direction", sides: [{ text: "Graceful shutdown is enabled by default for every pod.", url: K8S }, { text: "Graceful shutdown is disabled by default for every pod.", url: BLOG }], note: "" }] }));
    expect(side).toMatchObject({ verdict: "needs_review", method: "conflicting_sources" });
  });

  it("reads a version mismatch the research stored as a note (not a boolean) as a mismatch", () => {
    const got = evidenceOf({ research: { claims: [], sources: [], details: { evidence: [{ id: "e1", status: "partial", excerpt: "Terraform stores state in terraform.tfstate.", url: "https://developer.hashicorp.com/terraform/language/v1.5.x/state", versionMismatch: "the claim names 1.9, the page documents 1.5" }] } }, document: null, brief: null });
    expect(got.evidence.map((e) => e.versionMismatch)).toEqual([true]);
  });
});

// --- checks -----------------------------------------------------------------------------------------------------------

/** Minimal facts for the evidence checks: each test sets what it needs. */
function facts(over: Partial<import("@/lib/editorial/quality/checks").QualityFacts> & { body?: string; aiDrafted?: boolean } = {}) {
  const { body = "Create a Gateway, then one HTTPRoute per Ingress rule.", aiDrafted = true, ...rest } = over;
  return {
    now: new Date("2027-06-15T04:30:00Z"),
    post: { id: "p1", collection: "blog", slug: "s", path: "/blog/s", url: "https://example.com/blog/s", title: "T", description: "D", body, category: "k", tags: [], contentType: "article", seoTitle: null, seoDescription: null, focusKeyphrase: null, canonicalUrl: null, featuredImage: null, socialImage: null, socialTitle: null, socialDescription: null, customJsonLd: null, noindex: false, sources: [{ title: "Docs", url: "https://gateway-api.sigs.k8s.io/" }], status: "draft", version: 1, publishedAt: null, updatedAt: null },
    calendar: null,
    draft: aiDrafted ? { id: "d1", calendarId: "c1", flags: [], sources: ["https://gateway-api.sigs.k8s.io/"], kind: "new_article" } : null,
    research: null,
    topic: null,
    topicGateOn: false,
    images: [],
    requested: [],
    duplicates: [],
    similar: null,
    internalLinks: [],
    cannibalization: [],
    siblings: { sameTopic: [], samePost: [], sameTitle: [] },
    publishIssues: [],
    outline: false,
    customJsonLdError: null,
    aiLabelsOn: true,
    earlierApproval: null,
    settings: { enabled: true, images: { minWidth: null, minHeight: null, maxBytes: null }, duplicateSimilarity: null },
    claimContext: ctx({ aiDrafted }),
    researchSources: [],
    ...rest,
  } as unknown as import("@/lib/editorial/quality/checks").QualityFacts;
}
const status = (results: Result[], id: string) => results.find((r) => r.checkId === id)?.status;
const stored = (results: Result[]) => results.map((r) => ({ ...r, ...checks.CHECK_BY_ID.get(r.checkId)! })) as unknown as Stored[];

describe("source credibility and fail-closed evidence (KAN-172)", () => {
  const BODY = "Cold starts dropped by 40% after enabling the cache.";
  const FARM = "https://content-farm.example.net/cold-starts";
  const research = (score: number | null) => ({
    status: "complete",
    sources: [{ id: "s1", url: FARM, ...(score === null ? {} : { credibility: { score, factors: { tier: 3, domain: 0, version: 10, freshness: 5, retrieval: 30, corroboration: 0 } } }) }],
    claims: [{ id: "c1", claim: BODY, evidence: BODY, sourceIds: ["s1"], verified: true, support: "supported" }],
    details: { evidence: [{ id: "e1", claimId: "c1", sourceId: "s1", url: FARM, status: "supported", excerpt: BODY }] },
  });
  const evidence = (score: number | null) => evidenceOf({ research: research(score), document: null, brief: null }).evidence;

  it("a crew-draft claim whose only support is a source below the minimum is unsupported and blocks", () => {
    expect(evidence(48).map((e) => e.credibility)).toEqual([48, 48]);
    const c = one(BODY, ctx({ evidence: evidence(48), minCredibility: 60 }));
    expect(c).toMatchObject({ verdict: "unsupported", method: "low_credibility", confidence: "high", blocking: true });
    expect(c.reason).toContain("content-farm.example.net");
    expect(c.reason).toContain("48, below the minimum of 60");
    expect(c.reason).toContain("Cite a source that scores at least 60");
  });

  it("a source at or above the minimum, an unscored source (older briefs), a person's article and no minimum all keep the old verdict", () => {
    expect(one(BODY, ctx({ evidence: evidence(60), minCredibility: 60 })).verdict).toBe("supported");
    expect(one(BODY, ctx({ evidence: evidence(null), minCredibility: 60 })).verdict).toBe("supported");
    expect(one(BODY, ctx({ aiDrafted: false, evidence: evidence(48), minCredibility: 60 })).verdict).toBe("supported");
    expect(one(BODY, ctx({ evidence: evidence(48), minCredibility: 0 })).verdict).toBe("supported");
    // A strong source beside the weak one supports it.
    const strong = ev({ kind: "excerpt", ref: "evidence:e9", text: BODY, url: "https://docs.example.com/cache", credibility: 85 });
    expect(one(BODY, ctx({ evidence: [...evidence(48), strong], minCredibility: 60 }))).toMatchObject({ verdict: "supported", evidenceRef: "evidence:e9" });
  });

  it("from the research brief to the quality blockers: a weak-only claim is a critical blocker with the gate off", () => {
    const f = facts({ body: BODY, settings: { enabled: false, images: { minWidth: null, minHeight: null, maxBytes: null }, duplicateSimilarity: null }, claimContext: ctx({ evidence: evidence(48), minCredibility: 60 }) });
    const results = checks.ruleChecks(f);
    const claim = results.find((r) => r.checkId === "claim_evidence")!;
    expect(claim.status).toBe("failed");
    expect(claim.explanation).toContain("rest only on sources below the credibility minimum");
    expect(claim.evidence).toMatchObject({ lowCredibility: 1, aiDrafted: true });
    expect(results.find((r) => r.checkId === "research_sources")!.evidence).toMatchObject({ aiDrafted: true });
    expect(checks.criticalBlockers(stored(results)).map((b) => b.checkId)).toContain("claim_evidence");
    // The same brief with a credible source: no claim blocker.
    const ok = checks.ruleChecks(facts({ body: BODY, claimContext: ctx({ evidence: evidence(85), minCredibility: 60 }) }));
    expect(checks.criticalBlockers(stored(ok)).map((b) => b.checkId)).not.toContain("claim_evidence");
  });

  it("fails closed: missing or unverified evidence checks are critical unless the article is known to be a person's", () => {
    const ids = (xs: { checkId: string }[]) => xs.map((x) => x.checkId);
    // No result at all (a run that stopped before its checks): every evidence check is critical.
    expect(ids(checks.criticalBlockers([]))).toEqual(expect.arrayContaining(["claim_evidence", "research_sources", "factual_evidence"]));
    // Missing research for a crew draft with no claim result is critical; for a person's article (research check says so) it is not.
    const noResearch = { checkId: "research_sources", status: "failed" as const, explanation: "none", evidence: { counts: {}, aiDrafted: true } };
    expect(ids(checks.criticalBlockers([noResearch]))).toContain("research_sources");
    expect(ids(checks.criticalBlockers([{ ...noResearch, evidence: { counts: {}, aiDrafted: false } }]))).not.toContain("research_sources");
    // A person's article: no fact-check (no crew draft) is not critical.
    const person = [
      { checkId: "claim_evidence", status: "passed" as const, explanation: "ok", evidence: { aiDrafted: false, material: 2 } },
      { checkId: "factual_evidence", status: "unverified" as const, explanation: "No fact-check", evidence: {} },
    ];
    expect(ids(checks.criticalBlockers(person))).not.toContain("factual_evidence");
    // Runs of the earlier check version keep the old rule: only failures are critical.
    expect(checks.criticalBlockers([], "quality-v1")).toEqual([]);
  });
});

describe("quantities with units (KAN-164)", () => {
  type Fixture = {
    extract: { text: string; quantities: { raw: string; family: string; dimension: string; base: string; binary: string | null }[] }[];
    compare: { a: string; b: string; result: string }[];
  };
  const fixture = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../seo-agent/tests/fixtures/quantities.json"), "utf8")) as Fixture;

  it("reads every quantity of the shared fixture as the Python side does (sizes, CPU, durations, retention, rates, ports, counts, %, pp, money)", () => {
    expect(fixture.extract.length + fixture.compare.length).toBeGreaterThanOrEqual(60);
    for (const c of fixture.extract) {
      const got = quantities.quantitiesOf(c.text).map((q) => ({ raw: q.raw, family: q.family, dimension: q.dimension, base: q.base, binary: q.binary }));
      expect([c.text, got]).toEqual([c.text, c.quantities]);
    }
  });

  it("compares quantities in base units: MB vs GB, GiB vs GB, seconds vs minutes, percent vs percentage points", () => {
    for (const c of fixture.compare) {
      const [a] = quantities.quantitiesOf(c.a);
      const [b] = quantities.quantitiesOf(c.b);
      expect([c.a, c.b, quantities.compareQuantities(a!, b!)]).toEqual([c.a, c.b, c.result]);
      expect([c.b, c.a, quantities.compareQuantities(b!, a!)]).toEqual([c.b, c.a, c.result]);
    }
    // Exact arithmetic: no float rounding in 1.5 GiB, 0.1 s or 2h30m.
    expect(quantities.quantitiesOf("1.5 GiB")[0]!.base).toBe("1610612736");
    expect(quantities.quantitiesOf("0.1 s")[0]!.base).toBe("100000000");
    expect(quantities.quantitiesOf("0.3 ms")[0]!.base).toBe("300000");
  });

  // Factual regression set, tests 3 to 5: on master these sentences produced no claim at all.
  it("tests 3-5: a size, a retention and a timeout are material claims that need evidence (unsupported and blocking in a crew draft)", () => {
    for (const s of ["The database requires 8 GB of memory.", "The system retains backups for 7 days.", "The server timeout is 30 seconds."]) {
      const [c] = claims.extractClaims(s);
      expect(c?.kinds).toContain("quantity");
      expect(one(s, ctx())).toMatchObject({ verdict: "unsupported", method: "no_evidence", blocking: true, material: true });
    }
    expect(quantities.quantitiesOf("The system retains backups for 7 days.")[0]!.dimension).toBe("retention");
    expect(quantities.quantitiesOf("The database requires 8 GB of memory.")[0]!.dimension).toBe("memory");
  });

  it("supports a quantity stated in another unit of the same dimension", () => {
    const cases: [string, string][] = [
      ["The database requires 8 GB of memory.", "The database requires 8192 MB of memory."],
      ["The server timeout is 30 seconds.", "The server timeout is 0.5 minutes."],
      ["The proxy timeout is 500ms by default.", "The proxy timeout is 0.5 s by default."],
      ["Each pod requests 250m CPU.", "Each pod requests 0.25 cores of CPU."],
      ["The nightly job runs for 2h30m.", "The nightly job runs for 150 minutes."],
      ["The service listens on port 8080.", "The service listens on port 8080 over HTTP."],
    ];
    for (const [claim, evidence] of cases) expect([claim, one(claim, ctx({ evidence: [ev({ kind: "excerpt", text: evidence })] })).verdict]).toEqual([claim, "supported"]);
  });

  it("contradicts a quantity the evidence states with another value in the same dimension, naming both", () => {
    const cases: [string, string, string, string][] = [
      ["The database requires 8 GB of memory.", "The database requires 16 GB of memory.", "16 GB", "8 GB"],
      ["The system retains backups for 7 days.", "Backups are retained by the system for 30 days.", "30 days", "7 days"],
      ["The ingress listens on port 443.", "The ingress listens on port 8443.", "port 8443", "port 443"],
      ["The server timeout is 30 seconds.", "The server timeout is 60 seconds.", "60 seconds", "30 seconds"],
      ["The deployment runs 3 replicas.", "The deployment runs 5 replicas.", "5 replicas", "3 replicas"],
    ];
    for (const [claim, evidence, evq, cq] of cases) {
      const c = one(claim, ctx({ evidence: [ev({ kind: "excerpt", ref: "evidence:q", text: evidence })] }));
      expect([claim, c.verdict, c.method, c.confidence, c.blocking]).toEqual([claim, "contradicted", "quantity_compare", "medium", true]);
      expect(c.reason).toContain(`states ${evq}; the article says ${cq}`);
      expect(c.evidenceRef).toBe("evidence:q");
    }
  });

  it("never lets a quantity in another dimension or scale stand in for it", () => {
    // seconds vs MB, percent vs percentage points, dollars vs euros: incomparable, so not supported
    expect(one("The server timeout is 30 seconds.", ctx({ evidence: [ev({ text: "The server timeout is 30 MB." })] })).verdict).not.toBe("supported");
    expect(one("Error rates fell by 5% last quarter.", ctx({ evidence: [ev({ text: "Error rates fell by 5 percentage points last quarter." })] })).verdict).not.toBe("supported");
    expect(one("The plan costs $100 per month.", ctx({ evidence: [ev({ text: "The plan costs €100 per month." })] })).verdict).not.toBe("supported");
    // GB against GiB: a person checks which unit is meant
    const gib = one("The database requires 8 GB of memory.", ctx({ evidence: [ev({ text: "The database requires 8 GiB of memory." })] }));
    expect(gib).toMatchObject({ verdict: "needs_review", method: "quantity_unit", blocking: true });
    expect(gib.reason).toContain("8 GiB");
    // A different value in an unrelated sentence does not contradict
    expect(one("The database requires 8 GB of memory.", ctx({ evidence: [ev({ text: "Uploads are capped at 16 GB per object in the bucket." })] })).verdict).toBe("unsupported");
  });

  it("a quantity in a long evidence item: the equal value anywhere supports; the conflicting sentence is shown", () => {
    const filler = "Unrelated notes about namespaces and labels. ".repeat(8);
    const supported = one("The database requires 8 GB of memory.", ctx({ evidence: [ev({ kind: "excerpt", text: `${filler}The database requires 8 GB of memory for the index. ${filler}` })] }));
    expect(supported.verdict).toBe("supported");
    const contradicted = one("The database requires 8 GB of memory.", ctx({ evidence: [ev({ kind: "excerpt", text: `${filler}The database requires at least 16 GiB of memory. ${filler}` })] }));
    expect(contradicted).toMatchObject({ verdict: "contradicted", method: "quantity_compare" });
    expect(contradicted.evidence?.excerpt).toBe("The database requires at least 16 GiB of memory.");
  });

  it("reads what each figure is a figure of, as the Python side does (the shared associate fixture)", () => {
    type Associate = { claim: string; evidence: string; ok: boolean; conflicts?: string[][]; ambiguous?: string[][]; unclear?: string[][]; misplaced?: string[][] };
    const cases = (JSON.parse(fs.readFileSync(path.resolve(__dirname, "../seo-agent/tests/fixtures/quantities.json"), "utf8")) as { associate: Associate[] }).associate;
    expect(cases.length).toBeGreaterThanOrEqual(30);
    for (const c of cases) {
      const m = quantities.matchQuantities(quantities.quantitiesOf(c.claim), quantities.quantitiesOf(c.evidence));
      const got = {
        ok: m.ok,
        conflicts: m.conflicts.map((x) => [x.claim.raw, x.evidence.raw]),
        ambiguous: m.ambiguous.map((x) => [x.claim.raw, x.evidence.raw]),
        unclear: m.unclear.map((x) => [x.claim.raw, ...x.evidence.map((e) => e.raw), x.facet]),
        misplaced: m.misplaced.map((x) => [x.claim.raw, x.evidence.raw, x.facet]),
      };
      const want = { ok: c.ok, conflicts: c.conflicts ?? [], ambiguous: c.ambiguous ?? [], unclear: c.unclear ?? [], misplaced: c.misplaced ?? [] };
      expect([c.claim, c.evidence, got]).toEqual([c.claim, c.evidence, want]);
    }
  });

  describe("quantity and entity association (KAN-164 follow-up: matching numbers alone never support)", () => {
    const judged = (claim: string, evidence: string, aiDrafted = true) => one(claim, ctx({ aiDrafted, evidence: [ev({ kind: "excerpt", ref: "evidence:a", text: evidence })] }));

    it("case 1: the same figure for storage does not support a figure for memory", () => {
      const c = judged("The database requires 8 GB of memory.", "The database requires 8 GB of storage.");
      expect(c).toMatchObject({ verdict: "unsupported", method: "quantity_context", blocking: true });
      expect(c.verdict).not.toBe("supported");
      expect(c.reason).toContain("8 GB for storage, not for memory");
      // in an article a person wrote, a person reviews it
      expect(judged("The database requires 8 GB of memory.", "The database requires 8 GB of storage.", false)).toMatchObject({ verdict: "needs_review", method: "quantity_context" });
    });

    it("case 2: another value for memory contradicts, even when the same digits appear for storage", () => {
      const c = judged("The database requires 8 GB of memory.", "The database requires 16 GB of memory and 8 GB of storage.");
      expect(c).toMatchObject({ verdict: "contradicted", method: "quantity_compare", blocking: true });
      expect(c.reason).toContain("states 16 GB; the article says 8 GB");
    });

    it("case 3: the client's timeout does not support the server's; the server's other value contradicts", () => {
      const c = judged("The server timeout is 30 seconds.", "The server timeout is 60 seconds and the client timeout is 30 seconds.");
      expect(c).toMatchObject({ verdict: "contradicted", method: "quantity_compare", blocking: true });
      expect(c.reason).toContain("states 60 seconds; the article says 30 seconds");
    });

    it("ambiguous evidence needs review: a figure the source gives for two things the claim does not tell apart", () => {
      const timeout = judged("The timeout is 30 seconds.", "The server timeout is 60 seconds and the client timeout is 30 seconds.");
      expect(timeout).toMatchObject({ verdict: "needs_review", method: "quantity_context", confidence: "low", blocking: true });
      expect(timeout.reason).toContain("30 seconds for the client and 60 seconds for the server");
      const env = judged("The database requires 8 GB of memory.", "The database requires 8 GB of memory in production and 16 GB in staging.");
      expect(env).toMatchObject({ verdict: "needs_review", method: "quantity_context", blocking: true });
    });

    it("DevOps negatives: requests vs limits, read vs write, source vs destination, environments, versions, minimum vs maximum, percentiles, old vs new values, another component", () => {
      const cases: [string, string, string][] = [
        ["The memory limit is 512Mi.", "The pod requests 512Mi of memory and is limited to 1Gi of memory.", "1Gi"],
        ["Write throughput is 250 MB/s.", "Read throughput is 250 MB/s and write throughput is 100 MB/s.", "100 MB/s"],
        ["The destination bucket keeps objects for 30 days.", "The source bucket keeps objects for 30 days and the destination bucket keeps them for 90 days.", "90 days"],
        ["The production pool has 10 connections.", "The staging pool has 10 connections, while the production pool has 50 connections.", "50 connections"],
        ["In Kubernetes 1.30 the default is 30 seconds.", "In Kubernetes 1.29 the default is 30 seconds, and in 1.30 it is 60 seconds.", "60 seconds"],
        ["The node pool keeps a minimum of 10 nodes.", "The node pool keeps a minimum of 3 nodes and a maximum of 10 nodes.", "3 nodes"],
        ["The p99 latency is 250 ms.", "The p50 latency is 250 ms and the p99 latency is 900 ms.", "900 ms"],
        ["The timeout is 30 seconds.", "The timeout was increased from 30 seconds to 60 seconds.", "60 seconds"],
        ["The database requires 8 GB of memory.", "The web tier requires 8 GB of memory and the database requires 16 GB of memory.", "16 GB"],
        ["Egress is capped at 100 Mbps.", "Ingress is capped at 100 Mbps and egress at 50 Mbps.", "50 Mbps"],
      ];
      for (const [claim, evidence, other] of cases) {
        const c = judged(claim, evidence);
        expect([claim, c.verdict, c.method, c.blocking]).toEqual([claim, "contradicted", "quantity_compare", true]);
        expect(c.reason).toContain(`states ${other};`);
      }
      // a figure of another period is neither support nor a contradiction
      expect(judged("The managed plan costs $49 per month.", "The managed plan costs $499 per year.").verdict).toBe("unsupported");
      // CPU against memory: no figure of the claim's kind at all
      expect(judged("The API pod requests 500m of CPU.", "The API pod requests 512Mi of memory.").verdict).toBe("unsupported");
    });

    it("DevOps positives: the figure of the right thing supports, in any unit of its dimension", () => {
      const cases: [string, string][] = [
        ["The client timeout is 30 seconds.", "The server timeout is 60 seconds and the client timeout is 30 seconds."],
        ["The database requires 8 GB of memory.", "The database requires 8 GB of memory and 16 GB of storage."],
        ["Each node has 4 vCPUs.", "Each node has 16 GB of memory and 4 vCPUs."],
        ["The memory request is 512Mi.", "The pod requests 512Mi of memory and is limited to 1Gi of memory."],
        ["Read throughput is 250 MB/s.", "Read throughput is 250 MB/s and write throughput is 100 MB/s."],
        ["The production pool has 50 connections.", "The staging pool has 10 connections, while the production pool has 50 connections."],
        ["In Kubernetes 1.30 the default is 60 seconds.", "In Kubernetes 1.29 the default is 30 seconds, and in 1.30 it is 60 seconds."],
        ["The node pool scales to a maximum of 10 nodes.", "The node pool keeps a minimum of 3 nodes and a maximum of 10 nodes."],
        ["The timeout is 60 seconds.", "The timeout was increased from 30 seconds to 60 seconds."],
        ["The server timeout is 30 seconds.", "The client timeout is 30 seconds and the server timeout is 0.5 minutes."],
        ["Kafka retains logs for 7 days by default.", "Kafka's default retention period for logs is 7 days."],
      ];
      for (const [claim, evidence] of cases) expect([claim, judged(claim, evidence).verdict]).toEqual([claim, "supported"]);
    });

    it("review round 2 (KAN-164): an equal figure of another entity, role, metric or time never supports", () => {
      // the four reported cases, verbatim
      expect(judged("The API uses 8 GB of memory.", "The worker uses 8 GB of memory.")).toMatchObject({ verdict: "unsupported", blocking: true });
      expect(judged("The server timeout is 30 seconds.", "The server timeout was 30 seconds before the update. The server timeout is now 60 seconds.")).toMatchObject({
        verdict: "contradicted",
        method: "quantity_compare",
        blocking: true,
      });
      expect(judged("The primary database needs 8 GB of memory.", "The replica database needs 8 GB of memory.")).toMatchObject({ verdict: "unsupported", blocking: true });
      expect(judged("The API latency decreased by 20%.", "The API error rate decreased by 20%.")).toMatchObject({ verdict: "unsupported", blocking: true });
      // the listed variations, in other words than the reported sentences
      const blocked: [string, string, string][] = [
        ["The production cluster runs 12 nodes.", "The staging cluster runs 12 nodes.", "unsupported"],
        ["Background workers time out after 15 minutes.", "The API gateway times out after 15 minutes.", "unsupported"],
        ["The destination bucket stores 2 TB of data.", "The source bucket stores 2 TB of data.", "unsupported"],
        ["Each pod requests 2 CPU cores.", "Each pod requests 2 GB of memory.", "unsupported"],
        ["The p99 latency of the checkout service is 300 ms.", "The checkout service has an average latency of 300 ms.", "unsupported"],
        ["The p95 latency is 120 ms.", "The p99 latency is 120 ms.", "unsupported"],
        ["The error rate dropped by 15%.", "Latency dropped by 15%.", "unsupported"],
        ["The cache TTL is 10 minutes.", "The cache TTL was 10 minutes. It is now 5 minutes.", "contradicted"],
        ["The job takes 40 minutes.", "Before the migration the job took 40 minutes; after the migration it takes 12 minutes.", "contradicted"],
        ["Each node has 64 GB of memory.", "The cluster has 64 GB of memory in total.", "unsupported"],
        ["The plan costs $20 per month.", "The plan costs $20 per year.", "unsupported"],
        ["The container memory limit is 2 GiB.", "The container requests 2 GiB of memory.", "unsupported"],
        ["PostgreSQL 16 supports 100 connections by default.", "PostgreSQL 15 supports 100 connections by default.", "unsupported"],
      ];
      for (const [claim, evidence, verdict] of blocked) {
        const c = judged(claim, evidence);
        expect([claim, c.verdict, c.blocking]).toEqual([claim, verdict, true]);
      }
      // ambiguous evidence goes to a person
      for (const [claim, evidence] of [
        ["The database needs 8 GB of memory.", "The primary database needs 16 GB of memory and the replica needs 8 GB."],
        ["The latency is 200 ms.", "The p50 latency is 200 ms and the p99 latency is 900 ms."],
      ]) expect([claim, judged(claim!, evidence!)]).toMatchObject([claim, { verdict: "needs_review", method: "quantity_context", blocking: true }]);
      // the right thing's figure, in other words, still supports
      for (const [claim, evidence] of [
        ["The worker uses 8 GB of memory.", "Each worker consumes 8 GB of memory."],
        ["The server timeout is 60 seconds.", "The server timeout was 30 seconds before the update. The server timeout is now 60 seconds."],
        ["The API error rate decreased by 20%.", "After the release, the API's error rate fell by 20%."],
        ["The cluster has 64 GB of memory in total.", "Across the cluster there is 64 GB of memory in total."],
        ["The plan costs $240 per year.", "The plan is billed at $240 per year."],
      ]) expect([claim, judged(claim!, evidence!).verdict]).toEqual([claim, "supported"]);
    });

    it("KAN-175: a rewording that keeps the same numbers is not a contradiction; another number still is", () => {
      const claim = "Rotating every 90 days, with renewal at 60 days, leaves 30 days to notice a failure.";
      // "90-day" and "30-day" are read as quantities, so the same figures support
      expect(quantities.quantitiesOf("a 90-day lifetime and a 512-MiB limit").map((q) => q.raw)).toEqual(["90-day", "512-MiB"]);
      expect(judged(claim, "Renewing 60 days into a 90-day lifetime leaves a 30-day window to notice a failure.")).toMatchObject({ verdict: "supported", blocking: false });
      // the same number in another form ("on day 60", "the 60th day") needs a person, never a contradiction
      for (const evidence of ["Certificates rotate every 90 days, with renewal on day 60, which leaves 30 days to notice a failure.", "Certificates rotate every 90 days and renew at the 60th day, which leaves 30 days to notice a failure."]) {
        const c = judged(claim, evidence);
        expect([evidence, c.verdict, c.method, c.blocking]).toEqual([evidence, "needs_review", "quantity_context", true]);
        expect(c.reason).toContain("figures in another arrangement or form");
      }
      expect(quantities.unreadFigure(quantities.quantitiesOf("renewal at 60 days")[0]!, "renewal on day 60")).toBe(true);
      expect(quantities.unreadFigure(quantities.quantitiesOf("renewal at 60 days")[0]!, "renewal on day 45")).toBe(false);
      // a figure attached to another part of the sentence ("a 90-day certificate ... renewal at 60 days") is no contradiction
      expect(judged(claim, "Rotating a 90-day certificate with renewal at 60 days leaves a 30-day window to notice a failure.").verdict).not.toBe("contradicted");
      // real contradictions keep their verdict
      for (const [evidence, other] of [
        ["Renewing 60 days into a 90-day lifetime leaves a 20-day window to notice a failure.", "20-day"],
        ["Certificates rotate every 90 days, with renewal at 45 days, which leaves 45 days to notice a failure.", "45 days"],
      ]) {
        const c = judged(claim, evidence!);
        expect([evidence, c.verdict, c.method, c.blocking]).toEqual([evidence, "contradicted", "quantity_compare", true]);
        expect(c.reason).toContain(`states ${other}`);
      }
    });

    it("KAN-175 Case 2: an old value is never support; the current one supports; before and after are two states, not a reversal", () => {
      const was = "The server timeout was 30 seconds before the update. The server timeout is now 60 seconds.";
      // the old value stated as the current one is contradicted, however the change is written
      for (const evidence of [
        was,
        "The server timeout was previously 30 seconds and is currently 60 seconds.",
        "The server timeout used to be 30 seconds, but it is 60 seconds since the 2.0 release.",
        "Before the update, the server timeout was 30 seconds. After the update, the server timeout is 60 seconds.",
      ]) {
        const c = judged("The server timeout is 30 seconds.", evidence);
        expect([evidence, c.verdict, c.method, c.blocking]).toEqual([evidence, "contradicted", "quantity_compare", true]);
      }
      expect(judged("The database needs 8 GB of memory.", "The database needed 8 GB of memory before the upgrade and needs 16 GB of memory since the upgrade.").verdict).toBe("contradicted");
      // an old value alone, with no current one, is never support
      expect(judged("The server timeout is 30 seconds.", "The server timeout was 30 seconds before the update.").verdict).not.toBe("supported");
      // the current value supports
      expect(judged("The server timeout is 60 seconds.", was)).toMatchObject({ verdict: "supported", blocking: false });
      expect(judged("The database needs 16 GB of memory.", "The database needed 8 GB of memory before the upgrade and needs 16 GB of memory since the upgrade.").verdict).toBe("supported");
      // a change from the old to the new value is the two states, not the order read the other way round
      expect(judged("Query latency dropped from 120 ms to 45 ms after the migration.", "Before the migration, query latency was 120 ms; after the migration it is 45 ms.")).toMatchObject({ verdict: "supported", blocking: false });
      // without figures, before against after is still an order contradiction
      expect(judged("Run the schema check after the migration.", "Run the schema check before the migration. After the migration, restart the pods.")).toMatchObject({ verdict: "contradicted", method: "polarity_order" });
    });
  });

  it("judges an article with mixed quantities claim by claim, and counts claims by kind", () => {
    const body = [
      "## Sizing",
      "",
      "The database requires 8 GB of memory. The system retains backups for 7 days. The server timeout is 30 seconds.",
      "",
      "The ingress listens on port 443. The cache holds 512 MiB of entries.",
    ].join("\n");
    const out = claims.evaluateClaims(body, ctx({
      evidence: [
        ev({ kind: "excerpt", ref: "evidence:1", text: "The database requires 8192 MB of memory." }),
        ev({ kind: "excerpt", ref: "evidence:2", text: "The system retains backups for 30 days." }),
        ev({ kind: "lab", ref: "lab:1", text: "$ kubectl get cm server -o yaml\nThe server timeout is 30s." }),
      ],
    }));
    expect(out.map((c) => [c.verdict, c.method, c.blocking])).toEqual([
      ["supported", "excerpt", false],
      ["contradicted", "quantity_compare", true],
      ["supported", "lab", false],
      ["unsupported", "no_evidence", true],
      ["unsupported", "no_evidence", true],
    ]);
    const claimCheck = checks.evidenceChecks(facts({ body, claimContext: ctx() }), out).find((r) => r.checkId === "claim_evidence")!;
    expect(claimCheck).toMatchObject({ status: "failed", evidence: { kinds: { quantity: 5 } } });
  });
});

describe("the Phase 11 checks", () => {
  it("claim evidence: fails on an unbacked claim in a crew draft, warns in a person's article, passes with no claim", () => {
    const body = "Cold starts dropped by 40% after enabling the cache.";
    expect(status(checks.ruleChecks(facts({ body })), "claim_evidence")).toBe("failed");
    expect(status(checks.ruleChecks(facts({ body, aiDrafted: false })), "claim_evidence")).toBe("warning");
    expect(status(checks.ruleChecks(facts()), "claim_evidence")).toBe("skipped");
    const backed = facts({ body, claimContext: ctx({ evidence: [ev({ text: "Cold starts dropped by 40% after enabling the cache." })] }) });
    expect(status(checks.ruleChecks(backed), "claim_evidence")).toBe("passed");
  });

  it("citation validity: a made-up or malformed link in a crew draft fails; another page of a known source warns", () => {
    expect(status(checks.ruleChecks(facts({ body: "Read the [docs](https://gateway-api.sigs.k8s.io/) first." })), "citation_validity")).toBe("passed");
    expect(status(checks.ruleChecks(facts({ body: "Read the [guide](https://gateway-api.sigs.k8s.io/guides/) first." })), "citation_validity")).toBe("warning");
    expect(status(checks.ruleChecks(facts({ body: "Read the [guide](https://totally-made-up-docs.io/guide) first." })), "citation_validity")).toBe("failed");
    expect(status(checks.ruleChecks(facts({ body: "Read the [guide](https://your-docs/guide) first." })), "citation_validity")).toBe("failed");
    // A person's own links are only checked for form.
    expect(status(checks.ruleChecks(facts({ aiDrafted: false, body: "Read the [guide](https://totally-made-up-docs.io/guide) first." })), "citation_validity")).toBe("passed");
  });

  it("execution evidence: a verify-marked block with no Lab run is unverified", () => {
    const body = "Run it:\n\n```bash verify=\"sandbox\"\nkubectl get gateways\n```\n";
    expect(status(checks.ruleChecks(facts({ body })), "execution_evidence")).toBe("unverified");
    expect(status(checks.ruleChecks(facts({ body: "Run `kubectl get gateways`." })), "execution_evidence")).toBe("skipped");
  });

  it("accessibility and references: vague link text and a footnote with no note warn", () => {
    expect(status(checks.ruleChecks(facts({ body: "Details are [here](/blog/x)." })), "accessibility")).toBe("warning");
    expect(status(checks.ruleChecks(facts({ body: "A claim with a note.[^1]" })), "references")).toBe("warning");
  });

  it("critical blockers outrank the score: a high score still has its blocker", () => {
    const results = checks.ruleChecks(facts({ body: "Cold starts dropped by 40% after enabling the cache." }));
    const s = stored(results);
    const blockers = checks.criticalBlockers(s);
    expect(blockers.map((b) => b.checkId)).toContain("claim_evidence");
    const score = checks.qualityScore(s)!;
    expect(score).toBeGreaterThan(0);
    expect(checks.readinessOf(s).readiness).toBe("blocked");
    // KAN-172: an unverified claim check of a crew draft is critical too (fail closed); a person's article keeps the old rule.
    expect(checks.criticalBlockers([{ ...s[0]!, checkId: "claim_evidence", status: "unverified", evidence: {} }]).map((b) => b.checkId)).toContain("claim_evidence");
    expect(checks.criticalBlockers([{ ...s[0]!, checkId: "claim_evidence", status: "unverified", evidence: { aiDrafted: false } }])).toEqual([]);
  });

  it("runs of the earlier check version are not blocked by checks added later", () => {
    const missing = checks.blockingFailures([], "quality-v1").map((f) => f.checkId);
    expect(missing).not.toContain("claim_evidence");
    expect(checks.blockingFailures([]).map((f) => f.checkId)).toContain("claim_evidence");
    expect(checks.qualityScore([])).toBeNull();
  });
});

// --- database: stored claims, decisions, approval ------------------------------------------------------------------

const ADMIN = { id: "admin", role: "admin" as const, label: "admin@example.com" };
const env = { ...process.env };
let db: Db;

beforeEach(async () => {
  db = await freshDb();
  process.env.SEO_ORCHESTRATOR = "crewai";
  process.env.SEO_AGENT_URL = "http://agent.test";
  process.env.SEO_AGENT_TOKEN = "test-token";
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
  // The agents are never reached in these tests: every kickoff is accepted and nothing reports back.
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ run_id: crypto.randomUUID(), status: "queued", existing: false }), { status: 202, headers: { "Content-Type": "application/json" } }));
});

afterEach(() => {
  setDbForTests(undefined);
  process.env = { ...env };
  vi.unstubAllGlobals();
});

const CLAIM = "Gateway API cut our p99 latency by 40% in production.";

/** A crew draft whose body makes one unbacked first-hand figure claim. */
async function crewDraft() {
  const id = (await cal.createItemWithMeta({ title: "Migrating to Gateway API", category: "kubernetes", targetDate: "2027-07-01", targetTime: "11:00" }, { source: "manual", brief: {} }))!;
  const { postId } = await cal.createDraftFromItem(id, ADMIN);
  await db.execute(sql`
    update post set body = ${`Gateway API replaces most Ingress features.\n\n## Results\n\n${CLAIM} Create one HTTPRoute per Ingress rule.`},
      sources = ${JSON.stringify([{ title: "Gateway API", url: "https://gateway-api.sigs.k8s.io/" }])}::jsonb
    where id = ${postId}`);
  const [p] = rowsOf<{ version: number }>(await db.execute(sql`select version from post where id = ${postId}`));
  await db.execute(sql`
    insert into seo_drafts (article_id, collection, kind, trigger, status, base_version, calendar_id, base_snapshot, flags, document)
    values (${postId}, 'blog', 'new_article', 'calendar', 'applied', ${p!.version}, ${id}, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb)`);
  return { id, postId: postId as string };
}

describe("stored claims and a person's decision", () => {
  it("a check run stores the claims; the claim blocks approval until an admin accepts it, and a rejection needs a note", async () => {
    const { id, postId } = await crewDraft();
    await service.startQualityRun({ calendarId: id, postId }, { trigger: "manual", actor: ADMIN, db });
    const run = (await store.latestRun(db, { calendarId: id }))!;

    const page = await review.listClaims(id, {}, db);
    expect(page).toMatchObject({ runId: run.id, current: true, total: 1, counts: { unsupported: 1, blocking: 1 } });
    const [c] = page.claims;
    expect(c).toMatchObject({ claim: CLAIM, section: "Results", verdict: "unsupported", blocking: true, kinds: ["number", "quantity"] });
    expect((await review.listClaims(id, { verdict: "supported" }, db)).claims).toEqual([]);
    expect((await review.listClaims(id, { verdict: "blocking", limit: 500 }, db)).limit).toBe(100);

    // Approval is refused while the claim blocks, whatever else passed.
    const blockers = await approvalBlockers({ calendarId: id, postId }, db);
    expect(blockers.map((b) => b.checkId)).toContain("claim_evidence");
    const rep = await getQualityReport(id);
    expect(rep.blockers.map((b) => b.checkId)).toContain("claim_evidence");
    expect(rep.claims.total).toBe(1);
    expect(typeof rep.score).toBe("number");
    expect(await qualitySummaryForPost(postId)).toMatchObject({ calendarId: id, current: true, blockingClaims: 1 });

    // Who may decide, and on what.
    await expect(review.reviewClaims(id, { id: "bot", role: "admin", label: "automation" }, { claimKeys: [c!.key], decision: "accepted" }, db)).rejects.toMatchObject({ status: 403 });
    await expect(review.reviewClaims(id, { id: "a2", role: "author", label: "author@example.com" }, { claimKeys: [c!.key], decision: "accepted" }, db)).rejects.toMatchObject({ status: 403 });
    await expect(review.reviewClaims(id, ADMIN, { claimKeys: ["0".repeat(32)], decision: "accepted" }, db)).rejects.toMatchObject({ status: 409 });
    await expect(review.reviewClaims(id, ADMIN, { claimKeys: [c!.key], decision: "rejected" }, db)).rejects.toMatchObject({ status: 400 });

    // Accepting: the claim checks are judged again at once, with no model.
    const accepted = await review.reviewClaims(id, ADMIN, { claimKeys: [c!.key], decision: "accepted" }, db);
    expect(accepted).toMatchObject({ changed: 1, runId: run.id, blocking: 0 });
    const after = await review.listClaims(id, {}, db);
    expect(after.claims[0]).toMatchObject({ blocking: false, review: { decision: "accepted", by: "admin@example.com" } });
    const claimCheck = (await store.runChecks(db, run.id)).find((x) => x.checkId === "claim_evidence");
    expect(claimCheck?.status).toBe("passed");
    expect((await approvalBlockers({ calendarId: id, postId }, db)).map((b) => b.checkId)).not.toContain("claim_evidence");
    const [audit] = rowsOf<{ action: string }>(await db.execute(sql`select action from audit_log where action = 'seo.calendar.quality_claims' and target = ${id}`));
    expect(audit).toBeTruthy();

    // Rejecting blocks again; clearing returns to the rules' verdict.
    expect((await review.reviewClaims(id, ADMIN, { claimKeys: [c!.key], decision: "rejected", note: "Not measured by us" }, db)).blocking).toBe(1);
    expect((await review.reviewClaims(id, ADMIN, { claimKeys: [c!.key], decision: "clear" }, db)).blocking).toBe(1);
    expect(rowsOf(await db.execute(sql`select 1 from seo_quality_claim_reviews where post_id = ${postId}`))).toHaveLength(0);

    // A decision is kept by sentence: a new run of the same text keeps it, an edited sentence asks again.
    await review.reviewClaims(id, ADMIN, { claimKeys: [c!.key], decision: "accepted" }, db);
    await service.startQualityRun({ calendarId: id, postId }, { trigger: "manual", actor: ADMIN, db });
    expect((await review.listClaims(id, {}, db)).claims[0]).toMatchObject({ blocking: false, review: { decision: "accepted" } });
    await db.execute(sql`update post set body = replace(body, '40%', '45%'), saved_at = now() where id = ${postId}`);
    await service.startQualityRun({ calendarId: id, postId }, { trigger: "manual", actor: ADMIN, db });
    expect((await review.listClaims(id, {}, db)).claims[0]).toMatchObject({ blocking: true, review: null });
  });

  it("with Quality review off, an unbacked claim in a crew draft still holds publishing (rules only, nothing written)", async () => {
    const { id, postId } = await crewDraft();
    const { publicationEligibility } = await import("@/lib/editorial/eligibility");
    const elig = await publicationEligibility(id, { mode: "schedule", db });
    expect(elig.reasons.find((r) => r.message.startsWith("Critical quality failures"))).toMatchObject({ code: "quality_failed", kind: "hold" });
    expect(rowsOf(await db.execute(sql`select 1 from seo_quality_runs where post_id = ${postId}`))).toHaveLength(0);
    // The quality report shows the same hold (it used to show none until a check run was stored), and the sentence.
    const rep = await getQualityReport(id);
    expect(rep).toMatchObject({ run: null, blockersFrom: "rules" });
    expect(rep.blockers.map((b) => b.checkId)).toContain("claim_evidence");
    expect(rep.ruleClaims.map((c) => c.claim)).toEqual([CLAIM]);
    expect(rowsOf(await db.execute(sql`select 1 from seo_quality_runs where post_id = ${postId}`))).toHaveLength(0);
    // The sentence changed to what the evidence supports (here: no figure): nothing critical is left.
    await db.execute(sql`update post set body = replace(body, ${CLAIM}, 'Gateway API made our routing rules easier to read.'), saved_at = now() where id = ${postId}`);
    const after = await publicationEligibility(id, { mode: "schedule", db });
    expect(after.reasons.some((r) => r.message.startsWith("Critical quality failures"))).toBe(false);
    expect((await getQualityReport(id)).blockers).toEqual([]);
  });

  it("KAN-161: a crew draft that states the opposite of the author's notes stores a contradicted claim and approval is refused", async () => {
    const { id, postId } = await crewDraft();
    await db.execute(sql`update seo_editorial_calendar set brief = coalesce(brief, '{}'::jsonb) || ${JSON.stringify({ authorNotes: "Measured on staging: the database increases memory consumption by 30%." })}::jsonb where id = ${id}`);
    await db.execute(sql`update post set body = replace(body, ${CLAIM}, 'The database reduces memory consumption by 30%.'), saved_at = now() where id = ${postId}`);
    await service.startQualityRun({ calendarId: id, postId }, { trigger: "manual", actor: ADMIN, db });
    const page = await review.listClaims(id, {}, db);
    expect(page.claims[0]).toMatchObject({ verdict: "contradicted", confidence: "high", method: "polarity_direction", blocking: true, evidenceRef: "notes" });
    expect(page.claims[0]!.reason).toContain('"increases"');
    expect(page.claims[0]!.evidence?.excerpt).toContain("increases memory consumption");
    expect((await approvalBlockers({ calendarId: id, postId }, db)).map((b) => b.checkId)).toContain("claim_evidence");
    // With Quality review off it still holds publishing: a critical blocker.
    const { publicationEligibility } = await import("@/lib/editorial/eligibility");
    expect((await publicationEligibility(id, { mode: "schedule", db })).reasons.some((r) => r.code === "quality_failed")).toBe(true);
  });

  it("a deleted post removes its claims and decisions", async () => {
    const { id, postId } = await crewDraft();
    await service.startQualityRun({ calendarId: id, postId }, { trigger: "manual", actor: ADMIN, db });
    const [c] = (await review.listClaims(id, {}, db)).claims;
    await review.reviewClaims(id, ADMIN, { claimKeys: [c!.key], decision: "accepted" }, db);
    await db.execute(sql`update seo_editorial_calendar set post_id = null where id = ${id}`);
    await db.execute(sql`delete from seo_drafts where article_id = ${postId}`);
    await db.execute(sql`delete from post where id = ${postId}`);
    expect(rowsOf(await db.execute(sql`select 1 from seo_quality_claims where post_id = ${postId}`))).toHaveLength(0);
    expect(rowsOf(await db.execute(sql`select 1 from seo_quality_claim_reviews where post_id = ${postId}`))).toHaveLength(0);
  });
});
