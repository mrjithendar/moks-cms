/**
 * Phase 07 in the admin (D-361): a calendar item's latest research brief with its evidence records, read in the row's
 * details and paged through the evidence API.
 *
 * Mocked vs live:
 * - REAL: PGlite Postgres with every migration (0100 included), saveResearch, the evidence route, loadRecordDetails and
 *   the server-rendered component.
 * - MOCKED: the session (an admin, or nobody), next/headers and next/cache.
 */
import { sql } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { ResearchBrief } from "@/lib/editorial/research-briefs";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [] }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", () => ({ getSessionUser: async () => currentUser, requireRole: async () => currentUser, requireUser: async () => currentUser }));

const view = await import("@/lib/editorial/research-evidence");
const briefs = await import("@/lib/editorial/research-briefs");
const cal = await import("@/lib/seo-intel/calendar");
const { ResearchEvidence } = await import("@/components/editorial/ResearchEvidence");
const { loadRecordDetails } = await import("@/components/editorial/workspace/RecordDetails");
const { workspaceRow } = await import("@/lib/editorial/workspace");

const ADMIN: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
const K8S = "https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/";
const AWS = "https://docs.aws.amazon.com/eks/latest/userguide/managed-node-groups.html";
const TF = "https://developer.hashicorp.com/terraform/language/v1.5.x/state";
let db: Db;
const env = { ...process.env };

beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  currentUser = ADMIN;
  delete process.env.SITE_URL;
});
afterEach(() => {
  setDbForTests(undefined);
  process.env = { ...env };
});

/** A brief as content_research_agent_flow stores it since D-347: Kubernetes, AWS and Terraform claims. */
const assessed = (calendarId: string, runId = "run-evidence-view") => ({
  calendarId,
  runId,
  status: "complete",
  topic: "Pod termination on EKS managed node groups",
  searchIntent: "informational",
  summary: "How a pod shuts down when its node is drained.",
  claims: [
    { id: "c1", claim: "Pods get a 30 second grace period by default", sourceIds: ["s1"], citedSourceIds: ["s1"], verified: true, support: "supported", evidenceIds: ["e1"] },
    { id: "c2", claim: "Managed node groups drain nodes before terminating them", sourceIds: ["s2"], citedSourceIds: ["s2"], verified: true, support: "not_retrieved" },
    { id: "c3", claim: "Terraform 1.9 stores state the same way", sourceIds: ["s3"], citedSourceIds: ["s3"], verified: true, support: "partial", evidenceIds: ["e2"] },
    { id: "c4", claim: "Nothing backs this one", sourceIds: [], verified: false, support: "no_source" },
  ],
  sources: [
    { id: "s1", url: K8S, title: "Pod Lifecycle", kind: "official_docs", tier: "official_docs", tierRank: 0, retrieved: true, stale: false },
    { id: "s2", url: AWS, title: "Managed node groups", kind: "official_docs", tier: "official_docs", tierRank: 0, retrieved: false },
    { id: "s3", url: TF, title: "State", kind: "official_docs", tier: "official_docs", version: "1.5", retrieved: true, stale: true, publishedAt: "2023-01-10" },
  ],
  conflicts: [{ topic: "Default grace period", positions: [{ claim: "30 seconds", sourceIds: ["s1"] }, { claim: "60 seconds", sourceIds: [] }], note: "The docs win" }],
  gaps: ["How long EKS waits for a drain before it gives up"],
  details: {
    version: 1,
    audience: "Platform engineers running EKS",
    researchQuestions: ["How long does a pod get to shut down?", "Does a managed node group drain first?"],
    evidence: [
      { id: "e1", claimId: "c1", sourceId: "s1", url: K8S, status: "supported", excerpt: "By default, all deletes are graceful within 30 seconds.", score: 0.82, method: "window", retrievedAt: "2026-12-16T01:00:00Z", version: "" },
      { id: "e2", claimId: "c3", sourceId: "s3", url: TF, status: "supported", excerpt: "Terraform stores state in a file named terraform.tfstate.", score: 0.7, method: "window", retrievedAt: "2026-12-16T01:00:05Z", version: "1.5", versionMismatch: "the claim names 1.9, the page documents 1.5" },
    ],
    evidenceSummary: { evidenceRecords: 2, duplicateEvidenceRate: 0, verified: 1 },
    freshness: { staleSources: [{ sourceId: "s3", url: TF, publishedAt: "2023-01-10T00:00:00Z" }], versionMismatches: [{ claimId: "c3", sourceId: "s3", note: "the claim names 1.9, the page documents 1.5" }], mixedVersions: [], staleAfterMonths: 18 },
  },
});

async function item(title = "Pod termination on EKS") {
  return (await cal.createItemWithMeta({ title, category: "kubernetes" }, { source: "manual" }))!;
}

const get = async (id: string, q = "") => {
  const mod = await import("@/app/api/admin/editorial/calendar/[id]/research/evidence/route");
  const res = await mod.GET(new Request(`https://jithendar.com/api/admin/editorial/calendar/${id}/research/evidence${q}`), { params: Promise.resolve({ id }) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

describe("research evidence view (pure)", () => {
  const brief = (claims: Partial<ResearchBrief["claims"][number]>[], details: ResearchBrief["details"] = {}): ResearchBrief => ({
    id: "r1",
    calendarId: "x",
    topicId: null,
    runId: "run",
    status: "complete",
    topic: "t",
    scope: "",
    searchIntent: "",
    summary: "",
    findings: [],
    claims: claims.map((c, i) => ({ id: `c${i + 1}`, claim: `claim ${i + 1}`, evidence: "", sourceIds: [], verified: false, confidence: null, note: "", ...c })),
    sources: [{ id: "s1", url: "https://docs.python.org/3/library/asyncio.html", title: "asyncio", publisher: "Python", publishedAt: null, accessedAt: "2026-12-16T00:00:00Z", reliability: "high", kind: "official_docs", note: "", tier: "official_docs" }],
    conflicts: [],
    gaps: [],
    outline: [],
    internalLinks: [],
    searchData: {},
    model: {},
    details,
    error: null,
    researchedAt: "2026-12-16T00:00:00Z",
    createdAt: "2026-12-16T00:00:00Z",
  });

  it("reads a brief stored before claims were checked as not assessed, never as supported", () => {
    const b = brief([{ verified: true, sourceIds: ["s1"] }, { verified: false }]);
    const o = view.researchOverview(b);
    expect(o).toMatchObject({ assessed: false, claims: 2, verified: 1 });
    expect(o.counts).toMatchObject({ unassessed: 2, supported: 0, unverified: 1 });
    const p = view.claimPage(b);
    expect(p.claims.map((c) => [c.support, c.cited.map((s) => s.title)])).toEqual([
      ["unassessed", ["asyncio"]],
      ["unassessed", []],
    ]);
  });

  it("pages the claims on its own terms and filters them by support", () => {
    const b = brief(Array.from({ length: 70 }, (_, i) => ({ support: i % 2 ? "supported" : "unsupported", verified: i % 2 === 1 })));
    expect(view.claimPage(b, { limit: 500 }).limit).toBe(view.CLAIM_PAGE_MAX);
    const p = view.claimPage(b, { filter: "supported", offset: 30, limit: 10 });
    expect(p).toMatchObject({ total: 35, offset: 30, filter: "supported" });
    expect(p.claims.map((c) => c.id)).toEqual(["c62", "c64", "c66", "c68", "c70"]);
    expect(view.claimPage(b, { filter: "unverified" }).total).toBe(35);
  });

  it("links only http(s) addresses and site paths", () => {
    expect(view.linkable("https://kubernetes.io/docs/")).toBe("https://kubernetes.io/docs/");
    expect(view.linkable("/blog/x")).toBe("/blog/x");
    for (const bad of ["javascript:alert(1)", "//evil.example/x", "data:text/html,x", "not a url"]) expect(view.linkable(bad)).toBeNull();
  });
});

describe("research evidence in the admin (D-361)", () => {
  it("shows each claim with whether retrieved text supports it, its excerpt, source tier, version and freshness", async () => {
    const id = await item();
    await briefs.saveResearch(assessed(id));
    const latest = (await briefs.getLatestResearch(id))!;
    const o = view.researchOverview(latest);
    expect(o).toMatchObject({ assessed: true, claims: 4, verified: 1, evidenceRecords: 2, audience: "Platform engineers running EKS", staleAfterMonths: 18 });
    expect(o.counts).toMatchObject({ supported: 1, partial: 1, not_retrieved: 1, no_source: 1, unverified: 3 });
    expect(o.staleSources.map((s) => s.url)).toEqual([TF]);
    expect(o.versionMismatches).toEqual([{ claimId: "c3", claim: "Terraform 1.9 stores state the same way", note: "the claim names 1.9, the page documents 1.5", source: expect.objectContaining({ id: "s3", version: "1.5" }) }]);

    const html = renderToStaticMarkup(<ResearchEvidence calendarId={id} overview={o} first={view.claimPage(latest)} tz="Asia/Singapore" />);
    expect(html).toContain("By default, all deletes are graceful within 30 seconds.");
    expect(html).toContain("Supported by retrieved text");
    expect(html).toContain("Source cited but not retrieved");
    expect(html).toContain("Official documentation");
    expect(html).toContain("Version mismatch: the claim names 1.9, the page documents 1.5");
    expect(html).toContain("How long does a pod get to shut down?");
    expect(html).toContain("Contradictory evidence");
    expect(html).toContain("How long EKS waits for a drain before it gives up");
    expect(html).toContain(`href="${K8S}"`);
    expect(html).not.toContain("<button"); // four claims fit one page: no paging
    expect(html).toContain("<select"); // a filter, not tabs
    expect(html).not.toMatch(/role="tab"/);
    expect(o.credibility).toBeNull(); // a brief stored before KAN-172 has no scores, and shows none
    expect(html).not.toContain("Source credibility");
  });

  it("shows each source's credibility score and factors, weakest first, with the ones below the minimum (KAN-172)", async () => {
    const id = await item();
    const factors = (tier: number, retrieval: number) => ({ tier, domain: 10, version: 10, freshness: 5, retrieval, corroboration: 0 });
    const b = assessed(id);
    b.sources[0] = { ...b.sources[0]!, credibility: { score: 85, factors: factors(30, 30), corroboratingHosts: ["lwn.net"] } } as never;
    b.sources[1] = { ...b.sources[1]!, credibility: { score: 55, factors: factors(30, 0) } } as never;
    b.details = { ...b.details, evidenceSummary: { ...b.details.evidenceSummary, credibility: { minimum: 60 } } as never };
    await briefs.saveResearch(b);
    const latest = (await briefs.getLatestResearch(id))!;
    const o = view.researchOverview(latest);
    expect(o.credibility).toMatchObject({ scored: 2, min: 55, median: 70, max: 85, minimum: 60, belowMinimum: 1 });
    expect(o.credibility!.sources.map((s) => s.id)).toEqual(["s2", "s1"]);
    const html = renderToStaticMarkup(<ResearchEvidence calendarId={id} overview={o} first={view.claimPage(latest)} tz="Asia/Singapore" />);
    expect(html).toContain("Source credibility");
    expect(html).toContain("1 below the minimum of 60");
    expect(html).toContain("read by the researcher 0");
    expect(html).toContain("agreed by lwn.net");
    expect(html).toContain("credibility 85");
  });

  it("KAN-175: a conflict the evidence check found shows in the Calendar research section with both sources", async () => {
    const id = await item();
    const b = assessed(id, "run-conflict");
    b.claims[0] = { id: "c1", claim: "Pods get a 30 second grace period by default", sourceIds: ["s1"], citedSourceIds: ["s1"], verified: false, support: "conflicting_sources", evidenceIds: ["e1"] };
    b.conflicts = [
      { topic: "Pods get a 30 second grace period by default", positions: [{ claim: "By default, all deletes are graceful within 30 seconds.", sourceIds: ["s1"] }, { claim: "Pods get 60 seconds to shut down by default.", sourceIds: ["s2"] }], note: "The sources disagree (30 s against 60 s)", origin: "deterministic", kind: "quantity", claimId: "c1", evidenceIds: ["e1", "e3"] } as never,
      { topic: "Drain timeout", positions: [{ claim: "5 minutes", sourceIds: ["s2"] }, { claim: "15 minutes", sourceIds: [] }], note: "", origin: "model_reported" } as never,
    ];
    await briefs.saveResearch(b);
    const latest = (await briefs.getLatestResearch(id))!;
    expect(latest.conflicts.map((c) => [c.origin, c.kind ?? null, c.claimId ?? null])).toEqual([
      ["deterministic", "quantity", "c1"],
      ["model_reported", null, null],
    ]);
    const o = view.researchOverview(latest);
    expect(o.counts).toMatchObject({ conflicting_sources: 1, supported: 0 });
    expect(view.claimPage(latest, { filter: "conflicting_sources" }).claims.map((c) => [c.id, c.verified])).toEqual([["c1", false]]);
    const html = renderToStaticMarkup(<ResearchEvidence calendarId={id} overview={o} first={view.claimPage(latest)} tz="Asia/Singapore" />);
    expect(html).toContain("Sources disagree (found by the evidence check, a person decides)");
    expect(html).toContain("Pods get 60 seconds to shut down by default.");
    expect(html).toContain("Reported by the researcher");
    expect(html).toContain(">Sources disagree<");
  });

  it("serves the claims a page at a time to an admin, and to nobody else", async () => {
    const id = await item();
    expect((await get(id)).status).toBe(404); // no brief yet
    await briefs.saveResearch(assessed(id));
    const all = await get(id, "?limit=2");
    expect(all.status).toBe(200);
    expect(all.body).toMatchObject({ total: 4, offset: 0, limit: 2 });
    expect((all.body.claims as { id: string; evidence: { id: string; excerpt: string }[] }[]).map((c) => [c.id, c.evidence.map((e) => e.id)])).toEqual([
      ["c1", ["e1"]],
      ["c2", []],
    ]);
    const partial = await get(id, "?filter=partial");
    expect((partial.body.claims as { id: string; evidence: { versionMismatch: string | null }[] }[])[0]).toMatchObject({ id: "c3", evidence: [{ versionMismatch: "the claim names 1.9, the page documents 1.5" }] });
    expect((await get(id, "?filter=bogus")).status).toBe(400);
    expect((await get(id, "?limit=51")).status).toBe(400);
    expect((await get("not-a-uuid")).status).toBe(404);
    currentUser = { ...ADMIN, role: "author" };
    expect((await get(id)).status).toBe(403);
    currentUser = null;
    expect((await get(id)).status).toBe(401);
  });

  it("loads the latest brief into the open row's details; an item with no brief has none", async () => {
    const id = await item();
    const other = await item("Python asyncio cancellation");
    await briefs.saveResearch(assessed(id, "run-old"));
    await db.execute(sql`update seo_editorial_research set researched_at = now() - interval '1 day' where run_id = 'run-old'`);
    const newer = assessed(id, "run-new");
    newer.claims = newer.claims.slice(0, 1);
    await briefs.saveResearch(newer);
    const row = (await workspaceRow(`c:${id}`))!;
    const data = await loadRecordDetails(row);
    expect(data.calendar!.research!.overview).toMatchObject({ runId: "run-new", claims: 1 });
    expect(data.calendar!.research!.first.claims.map((c) => c.id)).toEqual(["c1"]);
    const none = await loadRecordDetails((await workspaceRow(`c:${other}`))!);
    expect(none.calendar!.research).toBeNull();
    const [count] = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from seo_editorial_research`));
    expect(count!.n).toBe(2); // reading stores nothing
  });
});

describe("client bundle boundary (D-361)", () => {
  // ResearchEvidence is a client component; research-briefs.ts reaches the database. The production build refuses a
  // client component that imports server-only code, which Vitest would not notice.
  it("imports only types from research-briefs on the client side", async () => {
    const { readFileSync } = await import("node:fs");
    for (const file of ["src/lib/editorial/research-evidence.ts", "src/components/editorial/ResearchEvidence.tsx", "src/lib/editorial/research-vocabulary.ts"]) {
      const src = readFileSync(file, "utf8");
      const valueImports = [...src.matchAll(/^import\s+(?!type\b)[^;]*?from\s+"([^"]+)"/gms)].map((m) => m[1] ?? "");
      expect(valueImports.filter((m) => /research-briefs|@\/db|seo-agent|web-research/.test(m)), file).toEqual([]);
    }
  });
});
