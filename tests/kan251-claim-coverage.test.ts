/**
 * KAN-251: how many selected claims the pilot checked, and capped, partial, stale, empty and complete results kept
 * apart on the review page (lib/editorial/claim-pilot.ts, components/editorial/ClaimPilotPanel.tsx).
 *
 * - REAL: PostgreSQL (PGlite, every migration), the callback router, the admin route, publicationEligibility.
 * - MOCKED: the admin session, and the SEO agent's kickoff (fetch to its address).
 */
import { sql } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [] }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }), notFound: () => {} }));
let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", () => ({ getSessionUser: async () => currentUser, requireRole: async () => currentUser, requireUser: async () => currentUser }));

const pilot = await import("@/lib/editorial/claim-pilot");
const { handleCallback } = await import("@/lib/seo-agent/internal-server");
const { ClaimPilotPanel } = await import("@/components/editorial/ClaimPilotPanel");

const ADMIN: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
const TOKEN = "t".repeat(40);
const CB_ENV = { SEO_AGENT_CALLBACK_TOKEN: TOKEN };
const ON = { CLAIM_VERIFICATION_PILOT: "on" };
const BODY = "## Ports\n\nIstio's ingress gateway listens on port 443 by default.\n\nUnicode: café ✓\n";

let db: Db;
let kickoffs: { path: string; body: Record<string, unknown> }[] = [];

beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  currentUser = ADMIN;
  kickoffs = [];
  vi.stubEnv("SEO_AGENT_URL", "http://agent.test");
  vi.stubEnv("SEO_AGENT_TOKEN", "test-token");
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    kickoffs.push({ path: new URL(String(url)).pathname, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {} });
    return new Response(JSON.stringify({ run_id: "run-1", status: "queued", existing: false }), { status: 202, headers: { "Content-Type": "application/json" } });
  });
});
afterEach(() => {
  setDbForTests(undefined);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  currentUser = null;
});

/** A Calendar item with its draft post and the crew's new-article draft (handed to the CMS: superseded). */
async function calendarDraft(body: string | null = BODY, opts: { status?: string; news?: boolean } = {}) {
  const [p] = await db.insert(schema.post).values({ collection: "blog", slug: `istio-ports-${Math.random().toString(36).slice(2, 8)}`, title: "Istio ports", description: "d", category: "kubernetes", contentType: "mdx", authorId: "admin", body: body ?? "", status: "draft" }).returning();
  const [c] = rowsOf<{ id: string }>(
    await db.execute(sql`insert into seo_editorial_calendar (fingerprint, title, status, kind, post_id, brief, evidence) values (${`t:${p!.id}`}, 'Istio ports', 'in_review', 'editorial_idea', ${p!.id}, '{}'::jsonb, '[]'::jsonb) returning id`),
  );
  const doc = { title: "Istio ports", meta_description: "m", slug_suggestion: "istio-ports", ...(body === null ? {} : { body_mdx: body }), ...(opts.news ? { news: {} } : {}) };
  const [d] = rowsOf<{ id: string }>(
    await db.execute(sql`insert into seo_drafts (article_id, collection, kind, status, base_version, base_snapshot, calendar_id, document)
      values (${p!.id}, 'blog', 'new_article', ${opts.status ?? "superseded"}, 1, '{}'::jsonb, ${c!.id}, ${JSON.stringify(doc)}::jsonb) returning id`),
  );
  return { draftId: d!.id, calendarId: c!.id, postId: p!.id };
}

const cb = (method: string, p: string, body?: unknown) => handleCallback(method, `/internal/seo-agent${p}`, `Bearer ${TOKEN}`, body, CB_ENV);

const route = async (method: "POST" | "DELETE", draftId: string) => {
  const mod = await import("@/app/api/admin/seo/drafts/[id]/claim-verification/route");
  const req = new Request(`https://jithendar.com/api/admin/seo/drafts/${draftId}/claim-verification`, { method, headers: { origin: "https://jithendar.com", host: "jithendar.com" } });
  const res = await mod[method](req, { params: Promise.resolve({ id: draftId }) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

const result = (revision: string, over: Record<string, unknown> = {}) => ({
  revision,
  runId: "run-1",
  status: "complete",
  verifier: "moks-rag/claims-v1",
  model: "cms-primary",
  requestId: "req-1",
  claims: [
    {
      claim_id: "c1",
      text: "Istio's ingress gateway listens on port 443 by default.",
      verdict: "supported",
      reason: null,
      rationale: "The Istio docs state the gateway's default HTTPS port.",
      citations: [
        { citation_id: "e1", doc_id: "istio-gw", chunk_id: "3", collection: "cms_content", title: "Istio gateways", source_url: "https://istio.io/latest/docs/gateways/", excerpt: "The gateway listens on 443.", stance: "supports" },
        { citation_id: "e2", doc_id: "old", chunk_id: "1", collection: "cms_content", title: "Old mirror", source_url: "http://mirror.example/gw", excerpt: "443 too.", stance: "supports" },
      ],
      retrieval_attempts: 1,
    },
    { claim_id: "c2", text: "Unicode: café ✓", verdict: "insufficient_evidence", reason: "no_evidence", rationale: null, citations: [] },
  ],
  summary: { supported: 1, insufficient_evidence: 1 },
  latencyMs: 1830,
  usage: { llm_calls: 2, tokens: 3120, cost_usd: 0.0042 },
  ...over,
});


const cov = (over: Record<string, unknown> = {}) => ({ source: "model", selected: 2, checked: 2, unchecked: 0, limit: 25, cap_reached: false, over_cap: 0, duplicates: 0, ...over });
const html = (draftId: string, view: Awaited<ReturnType<typeof pilot.claimPilotView>>) => renderToStaticMarkup(ClaimPilotPanel({ draftId, view: view! }));
const store = async (draftId: string, body: unknown) => cb("POST", `/editorial/claims/${draftId}/result`, body);
const optedIn = async () => {
  const d = await calendarDraft();
  await route("POST", d.draftId);
  return d;
};

describe("coverage of the selected claims", () => {
  beforeEach(() => vi.stubEnv("CLAIM_VERIFICATION_PILOT", "on"));

  it("complete: every selected claim checked, worded as selected claims and stored with the revision it checked", async () => {
    const { draftId } = await optedIn();
    expect(await store(draftId, result(pilot.claimRevision(BODY), { coverage: cov() }))).toMatchObject({ status: 200, body: { stale: false } });
    const [row] = rowsOf<{ revision: string; summary: Record<string, unknown> }>(await db.execute(sql`select revision, summary from seo_claim_verifications where draft_id = ${draftId}`));
    expect(row!.revision).toBe(pilot.claimRevision(BODY));
    expect(row!.summary).toMatchObject({ supported: 1, insufficient_evidence: 1, coverage_selected: 2, coverage_checked: 2, coverage_unchecked: 0, coverage_limit: 25, coverage_cap_reached: false, coverage_source: "model" });
    const view = await pilot.claimPilotView(draftId, { env: ON });
    expect(view!.latest).toMatchObject({ state: "complete", coverage: { recorded: true, selected: 2, checked: 2, unchecked: 0, limit: 25, capReached: false } });
    const out = html(draftId, view);
    expect(out).toContain("Complete for the selected claims · 2 selected claims");
    expect(out).toContain("Checked 2 of 2 selected claims.");
    expect(out).toContain("not necessarily every claim in the article");
    expect(out).not.toContain("extraction limit");
    expect(out).toContain('data-coverage-state="complete"');
  });

  it("capped: the extraction limit was reached, so the article may hold claims that were not selected", async () => {
    const { draftId } = await optedIn();
    await store(draftId, result(pilot.claimRevision(BODY), { coverage: cov({ limit: 2, cap_reached: true, over_cap: 4 }) }));
    const view = await pilot.claimPilotView(draftId, { env: ON });
    expect(view!.latest).toMatchObject({ state: "capped", coverage: { capReached: true, limit: 2, overCap: 4 } });
    const out = html(draftId, view);
    expect(out).toContain("Extraction limit reached · 2 selected claims");
    expect(out).toContain("The extraction limit of 2 claims was reached (4 more claims found than the limit allows), so the article may hold claims that were not selected.");
  });

  it("partial: the time budget ran out before some selected claims were checked", async () => {
    const { draftId } = await optedIn();
    const r = result(pilot.claimRevision(BODY), { status: "partial", coverage: cov({ checked: 1, unchecked: 1 }) });
    (r.claims as { reason: string | null; verdict: string }[])[1]!.reason = "time_budget";
    await store(draftId, r);
    const view = await pilot.claimPilotView(draftId, { env: ON });
    expect(view!.latest).toMatchObject({ state: "partial", coverage: { checked: 1, unchecked: 1, selected: 2 } });
    const out = html(draftId, view);
    expect(out).toContain("Partial: some selected claims were not checked");
    expect(out).toContain("Checked 1 of 2 selected claims.");
    expect(out).toContain("The time budget ran out before 1 selected claim could be checked.");
  });

  it("partial and capped at once shows both", async () => {
    const { draftId } = await optedIn();
    await store(draftId, result(pilot.claimRevision(BODY), { status: "partial", coverage: cov({ checked: 1, unchecked: 1, limit: 2, cap_reached: true }) }));
    const out = html(draftId, await pilot.claimPilotView(draftId, { env: ON }));
    expect(out).toContain('data-coverage-state="partial"');
    expect(out).toContain("The time budget ran out before 1 selected claim");
    expect(out).toContain("The extraction limit of 2 claims was reached, so the article may hold claims");
  });

  it("empty: no claim selected is not the same as an article with no claims", async () => {
    const { draftId } = await optedIn();
    await store(draftId, result(pilot.claimRevision(BODY), { claims: [], summary: {}, coverage: cov({ selected: 0, checked: 0 }) }));
    const view = await pilot.claimPilotView(draftId, { env: ON });
    expect(view!.latest).toMatchObject({ state: "empty", coverage: { selected: 0 } });
    const out = html(draftId, view);
    expect(out).toContain("No claims selected · 0 selected claims");
    expect(out).toContain("No checkable claim was selected from this revision, so nothing was checked. That does not mean the article has no claims.");
    expect(out).not.toContain("Verification unavailable");
  });

  it("stale: coverage stays tied to the revision it checked, and the panel says the draft has moved on", async () => {
    const { draftId } = await optedIn();
    await store(draftId, result(pilot.claimRevision(BODY), { coverage: cov() }));
    await db.execute(sql`update seo_drafts set document = jsonb_set(document, '{body_mdx}', to_jsonb(${`${BODY}More.\n`}::text)) where id = ${draftId}`);
    const view = await pilot.claimPilotView(draftId, { env: ON });
    expect(view!.latest).toMatchObject({ stale: true, revision: pilot.claimRevision(BODY), state: "complete", coverage: { selected: 2 } });
    const out = html(draftId, view);
    expect(out).toContain("Stale: these results are for an earlier revision");
    expect(out).toContain("Checked 2 of 2 selected claims.");
  });

  it("a dependency error is a failure with no coverage, never an empty or partial result", async () => {
    const { draftId } = await optedIn();
    for (const status of ["timeout", "unavailable", "error"] as const) {
      await store(draftId, { revision: pilot.claimRevision(BODY), status, claims: [], error: "503 from moks-rag" });
      const view = await pilot.claimPilotView(draftId, { env: ON });
      expect(view!.latest).toMatchObject({ state: "failure", coverage: null, failure: true });
      const out = html(draftId, view);
      expect(out).toContain("Verification unavailable: ");
      expect(out).not.toContain("selected claim");
    }
    // A failed run that claims coverage is refused.
    expect((await store(draftId, { revision: pilot.claimRevision(BODY), status: "timeout", claims: [], coverage: cov({ selected: 0, checked: 0 }) })).status).toBe(400);
  });

  it("a historical row without coverage keys still renders accurately: counted from its claims, cap unknown", async () => {
    const { draftId } = await optedIn();
    const r = result(pilot.claimRevision(BODY), { status: "partial" });
    (r.claims as { reason: string | null }[])[1]!.reason = "time_budget";
    await store(draftId, r); // no coverage, as before KAN-251
    const view = await pilot.claimPilotView(draftId, { env: ON });
    expect(view!.latest).toMatchObject({ state: "partial", coverage: { recorded: false, selected: 2, checked: 1, unchecked: 1, limit: null, capReached: null } });
    const out = html(draftId, view);
    expect(out).toContain("Checked 1 of 2 selected claims.");
    expect(out).toContain("stored before coverage was recorded, so whether the extraction limit was reached is not known");
    // An old row with no claims at all reads as empty, not as a failure.
    await store(draftId, result(pilot.claimRevision(BODY), { claims: [], summary: {} }));
    expect((await pilot.claimPilotView(draftId, { env: ON }))!.latest).toMatchObject({ state: "empty", coverage: { recorded: false, selected: 0 } });
  });

  it("refuses coverage that disagrees with the claims it came with", async () => {
    const { draftId } = await optedIn();
    const bad = [cov({ selected: 3, checked: 3 }), cov({ checked: 1 }), cov({ over_cap: 2 }), cov({ checked: -1, unchecked: 3 })];
    for (const coverage of bad) expect((await store(draftId, result(pilot.claimRevision(BODY), { coverage }))).status).toBe(400);
    expect(rowsOf(await db.execute(sql`select 1 from seo_claim_verifications where draft_id = ${draftId}`))).toHaveLength(0);
  });

  it("recorded keys that no longer match the stored claims fall back to counting the claims", () => {
    const claims = [{ claim_id: "a", text: "t", verdict: "supported", reason: null, rationale: null, citations: [] }] as unknown as Parameters<typeof pilot.pilotCoverage>[1];
    expect(pilot.pilotCoverage({ coverage_selected: 5, coverage_cap_reached: true }, claims)).toMatchObject({ recorded: false, selected: 1, capReached: null });
    expect(pilot.pilotCoverage({ coverage_selected: 1, coverage_checked: 1, coverage_unchecked: 0, coverage_cap_reached: false, coverage_limit: 25 }, claims)).toMatchObject({ recorded: true, selected: 1, limit: 25 });
  });

  it("keeps the draft-only safeguards: a pilot draft still cannot be published, whatever its coverage", async () => {
    const eligibility = await import("@/lib/editorial/eligibility");
    const { draftId, calendarId } = await optedIn();
    await store(draftId, result(pilot.claimRevision(BODY), { coverage: cov() }));
    const held = await eligibility.publicationEligibility(calendarId, { mode: "publish_now", db });
    expect(held.eligible).toBe(false);
    expect(held.reasons.map((r) => r.code)).toContain("claim_pilot");
    // Storing a result never touches the draft or the post.
    const [d] = rowsOf<{ status: string }>(await db.execute(sql`select status from seo_drafts where id = ${draftId}`));
    expect(d!.status).toBe("superseded");
  });
});
