/**
 * KAN-238: the claim verification pilot (lib/editorial/claim-pilot.ts): the switch, the seo-agent's callbacks
 * (GET /editorial/claims/{draftId}, POST /editorial/claims/{draftId}/result), opting a draft in and out from the admin
 * route, the review page's panel (stale results, provider failures) and the publication hold.
 *
 * - REAL: PostgreSQL (PGlite, every migration incl. 0143), the callback router, the admin route, publicationEligibility.
 * - MOCKED: the admin session, and the SEO agent's kickoff (fetch to its address, or a function passed in).
 */
import fs from "node:fs";
import path from "node:path";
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
const eligibility = await import("@/lib/editorial/eligibility");
const { handleCallback } = await import("@/lib/seo-agent/internal-server");
const { ClaimPilotPanel } = await import("@/components/editorial/ClaimPilotPanel");
const { migrationsDir } = await import("@/db/migrate");

const ADMIN: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
const TOKEN = "t".repeat(40);
const CB_ENV = { SEO_AGENT_CALLBACK_TOKEN: TOKEN };
const ON = { CLAIM_VERIFICATION_PILOT: "on" };
const OFF = { CLAIM_VERIFICATION_PILOT: "off" };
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

describe("revision binding", () => {
  it("is sha256 of the body as UTF-8, prefixed, the same string the seo-agent computes", () => {
    expect(pilot.claimRevision("abc")).toBe("sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(pilot.claimRevision("")).toBe("sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    // Python: "sha256:" + hashlib.sha256("café ✓".encode()).hexdigest()
    expect(pilot.claimRevision("café ✓")).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(pilot.currentRevision({ body_mdx: "abc" })).toBe(pilot.claimRevision("abc"));
    expect(pilot.currentRevision(JSON.stringify({ body_mdx: "abc" }))).toBe(pilot.claimRevision("abc"));
    expect(pilot.currentRevision({ title: "no body" })).toBeNull();
    expect(pilot.currentRevision(null)).toBeNull();
  });

  it("the draft's body_mdx comes back from the database exactly as saved (jsonb keeps the string)", async () => {
    const { draftId } = await calendarDraft(BODY);
    const [r] = rowsOf<{ document: { body_mdx: string } }>(await db.execute(sql`select document from seo_drafts where id = ${draftId}`));
    expect(r!.document.body_mdx).toBe(BODY);
    const out = await pilot.claimsSourceCallback(draftId, { env: ON });
    expect(out.revision).toBe(pilot.claimRevision(BODY));
  });
});

describe("switched off (the default)", () => {
  it("gives no text, refuses results and opt-ins", async () => {
    const { draftId } = await calendarDraft();
    vi.stubEnv("CLAIM_VERIFICATION_PILOT", "");
    const src = await cb("GET", `/editorial/claims/${draftId}`);
    expect(src.status).toBe(200);
    expect(src.body).toMatchObject({ enabled: false, optedIn: false, draftId, text: null });
    expect(await cb("POST", `/editorial/claims/${draftId}/result`, result(pilot.claimRevision(BODY)))).toEqual({ status: 409, body: { error: "disabled", code: "disabled" } });
    const optIn = await route("POST", draftId);
    expect(optIn.status).toBe(409);
    expect(optIn.body.code).toBe("disabled");
    expect(kickoffs).toEqual([]);
    expect(rowsOf(await db.execute(sql`select 1 from seo_claim_pilot_drafts`))).toHaveLength(0);
    // Nothing to show on the review page.
    expect(pilot.showPilotPanel(await pilot.claimPilotView(draftId, { env: OFF }))).toBe(false);
  });

  it("answers 404 for a draft that does not exist", async () => {
    const missing = "00000000-0000-4000-8000-000000000000";
    expect((await cb("GET", `/editorial/claims/${missing}`)).status).toBe(404);
    expect((await cb("POST", `/editorial/claims/${missing}/result`, {})).status).toBe(404);
    expect((await cb("GET", "/editorial/claims/not-a-uuid")).status).toBe(404);
  });
});

describe("switched on", () => {
  beforeEach(() => vi.stubEnv("CLAIM_VERIFICATION_PILOT", "on"));

  it("refuses a result for a draft that is not opted in, then opts it in, starts the flow and stores the result", async () => {
    const { draftId } = await calendarDraft();
    const before = await cb("GET", `/editorial/claims/${draftId}`);
    expect(before.body).toMatchObject({ enabled: true, optedIn: false, text: null });
    expect(await cb("POST", `/editorial/claims/${draftId}/result`, result(pilot.claimRevision(BODY)))).toEqual({ status: 409, body: { error: "not_opted_in", code: "not_opted_in" } });

    const optIn = await route("POST", draftId);
    expect(optIn.status).toBe(200);
    expect(optIn.body).toMatchObject({ ok: true, optedIn: true, started: true, runId: "run-1", revision: pilot.claimRevision(BODY) });
    expect(kickoffs).toEqual([{ path: "/flows/claim_verification_flow/kickoff", body: { inputs: { draft_id: draftId }, triggered_by: "manual", actor: "admin@example.com" } }]);
    expect(rowsOf(await db.execute(sql`select opted_in_by from seo_claim_pilot_drafts where draft_id = ${draftId}`))).toEqual([{ opted_in_by: "admin@example.com" }]);

    const src = await cb("GET", `/editorial/claims/${draftId}`);
    expect(src).toEqual({ status: 200, body: { enabled: true, optedIn: true, draftId, revision: pilot.claimRevision(BODY), title: "Istio ports", text: BODY } });

    const stored = await cb("POST", `/editorial/claims/${draftId}/result`, result(pilot.claimRevision(BODY)));
    expect(stored.status).toBe(200);
    expect(stored.body).toMatchObject({ stale: false });
    const [row] = rowsOf<Record<string, unknown>>(await db.execute(sql`select * from seo_claim_verifications where draft_id = ${draftId}`));
    expect(row).toMatchObject({ status: "complete", revision: pilot.claimRevision(BODY), run_id: "run-1", request_id: "req-1", latency_ms: 1830, llm_calls: 2, tokens: 3120 });
    expect(Number(row!.cost_usd)).toBeCloseTo(0.0042);
    // Only an https source link is kept.
    const claims = row!.claims as { citations: { source_url: string | null }[] }[];
    expect(claims[0]!.citations.map((c) => c.source_url)).toEqual(["https://istio.io/latest/docs/gateways/", null]);

    const view = (await pilot.claimPilotView(draftId, { env: ON }))!;
    expect(pilot.showPilotPanel(view)).toBe(true);
    expect(view.latest).toMatchObject({ status: "complete", failure: false, stale: false, counts: { supported: 1, contradicted: 0, insufficient_evidence: 1 }, costUsd: 0.0042, latencyMs: 1830 });
    const html = renderToStaticMarkup(ClaimPilotPanel({ draftId, view }));
    expect(html).toContain("Claim verification (pilot)");
    expect(html).toContain("Supported");
    expect(html).toContain("Insufficient evidence");
    expect(html).toContain("nothing in the knowledge base bears on it");
    expect(html).toContain('href="https://istio.io/latest/docs/gateways/"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).not.toContain("http://mirror.example");
    expect(html).toContain("LiteLLM cost $0.0042");
    expect(html).not.toContain("Stale:");
    // The flow is audited.
    expect(rowsOf(await db.execute(sql`select 1 from audit_log where action = 'editorial.draft.claim_pilot.verify'`))).toHaveLength(1);
  });

  it("validates and caps what the agent reports", async () => {
    const { draftId } = await calendarDraft();
    await pilot.startClaimVerification({ label: "admin@example.com" }, draftId, { env: ON, kickoff: async () => ({ run_id: "r", existing: false }) });
    expect((await cb("POST", `/editorial/claims/${draftId}/result`, result("sha1:nope"))).status).toBe(400);
    expect((await cb("POST", `/editorial/claims/${draftId}/result`, result(pilot.claimRevision(BODY), { status: "great" }))).status).toBe(400);
    const many = Array.from({ length: 30 }, (_, i) => ({ claim_id: `c${i}`, text: `Claim ${i}`, verdict: "supported", citations: [] }));
    expect((await cb("POST", `/editorial/claims/${draftId}/result`, result(pilot.claimRevision(BODY), { claims: many }))).status).toBe(200);
    const [row] = rowsOf<{ n: number; summary: Record<string, unknown> }>(await db.execute(sql`select jsonb_array_length(claims) as n, summary from seo_claim_verifications where draft_id = ${draftId}`));
    expect(row!.n).toBe(pilot.MAX_CLAIMS);
    expect(row!.summary).toMatchObject({ claims_received: 30, claims_kept: 25 });
  });

  it("marks a result for an earlier revision stale, on the callback and on the review page", async () => {
    const { draftId } = await calendarDraft();
    await route("POST", draftId);
    const old = pilot.claimRevision("an earlier text");
    const stored = await cb("POST", `/editorial/claims/${draftId}/result`, result(old));
    expect(stored).toMatchObject({ status: 200, body: { stale: true } });
    expect(rowsOf(await db.execute(sql`select revision from seo_claim_verifications where draft_id = ${draftId}`))).toEqual([{ revision: old }]);
    const view = (await pilot.claimPilotView(draftId, { env: ON }))!;
    expect(view.latest).toMatchObject({ stale: true, revision: old });
    expect(view.currentRevision).toBe(pilot.claimRevision(BODY));
    expect(renderToStaticMarkup(ClaimPilotPanel({ draftId, view }))).toContain("Stale: these results are for an earlier revision");

    // A section rewrite changes the draft's body: the result for the old body is stale from then on.
    await db.execute(sql`update seo_drafts set document = jsonb_set(document, '{body_mdx}', to_jsonb(${`${BODY}More.\n`}::text)) where id = ${draftId}`);
    await cb("POST", `/editorial/claims/${draftId}/result`, result(pilot.claimRevision(BODY)));
    expect((await pilot.claimPilotView(draftId, { env: ON }))!.latest).toMatchObject({ stale: true, revision: pilot.claimRevision(BODY) });
  });

  it("shows a provider failure or timeout as such, never as an evidence gap", async () => {
    const { draftId } = await calendarDraft();
    await route("POST", draftId);
    for (const status of ["timeout", "unavailable"] as const) {
      const stored = await cb("POST", `/editorial/claims/${draftId}/result`, { revision: pilot.claimRevision(BODY), status, claims: [], error: status === "timeout" ? "verifier exceeded 30 s" : "503 from moks-rag" });
      expect(stored).toMatchObject({ status: 200, body: { stale: false } });
      const view = (await pilot.claimPilotView(draftId, { env: ON }))!;
      expect(view.latest).toMatchObject({ status, failure: true, claims: [] });
      expect(view.latest!.failureText).toMatch(/^Verification unavailable: /);
      const html = renderToStaticMarkup(ClaimPilotPanel({ draftId, view }));
      expect(html).toContain("Verification unavailable: ");
      expect(html).toContain(status === "timeout" ? "timed out" : "was unavailable");
      expect(html).not.toContain("Insufficient evidence");
      expect(html).not.toContain("nothing in the knowledge base");
    }
    expect(rowsOf(await db.execute(sql`select status from seo_claim_verifications where draft_id = ${draftId} order by created_at`)).map((r) => (r as { status: string }).status)).toEqual(["timeout", "unavailable"]);
  });

  it("takes only the newest unpublished Calendar article draft with text", async () => {
    const news = await calendarDraft(BODY, { news: true });
    expect((await route("POST", news.draftId)).body).toMatchObject({ code: "not_eligible" });
    const empty = await calendarDraft(null);
    expect((await route("POST", empty.draftId)).body).toMatchObject({ code: "not_eligible", error: "This draft has no article text to check yet." });
    const rejected = await calendarDraft(BODY, { status: "rejected" });
    expect((await route("POST", rejected.draftId)).status).toBe(409);
    expect(kickoffs).toEqual([]);
  });

  it("still opts the draft in when the SEO agent is down, and says so", async () => {
    const { draftId } = await calendarDraft();
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: "agent down" }), { status: 503, headers: { "Content-Type": "application/json" } }));
    const out = await route("POST", draftId);
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ optedIn: true, started: false });
    expect(String(out.body.message)).toMatch(/did not start/);
  });
});

describe("the publication hold", () => {
  it("holds an opted-in draft's Calendar item, and ending the pilot gives back the old rules (results kept)", async () => {
    const { draftId, calendarId } = await calendarDraft();
    const reasons = async () => (await eligibility.publicationEligibility(calendarId, { mode: "publish_now", db })).reasons;
    const before = await reasons();
    expect(before.some((r) => r.code === "claim_pilot")).toBe(false);

    await pilot.startClaimVerification({ label: "admin@example.com" }, draftId, { env: ON, kickoff: async () => ({ run_id: "r", existing: false }) });
    await pilot.claimsResultCallback(draftId, result(pilot.claimRevision(BODY)), { env: ON });
    const held = await eligibility.publicationEligibility(calendarId, { mode: "publish_now", db });
    expect(held.eligible).toBe(false);
    expect(held.reasons.filter((r) => r.code === "claim_pilot")).toEqual([
      { code: "claim_pilot", requirement: 3, kind: "wait", message: "In the claim-verification pilot: publishing is off for pilot drafts. End the pilot for this draft to publish it." },
    ]);
    // Every other reason is the same as before: no other rule changed.
    expect(held.reasons.filter((r) => r.code !== "claim_pilot")).toEqual(before);

    // End pilot works with the switch off too, so no draft stays held.
    vi.stubEnv("CLAIM_VERIFICATION_PILOT", "off");
    const end = await route("DELETE", draftId);
    expect(end).toEqual({ status: 200, body: { ok: true, optedIn: false, removed: true } });
    expect(await reasons()).toEqual(before);
    expect(rowsOf(await db.execute(sql`select 1 from seo_claim_verifications where draft_id = ${draftId}`))).toHaveLength(1);
    // With results but no opt-in, the panel still shows them (switch off).
    const view = await pilot.claimPilotView(draftId, { env: OFF });
    expect(pilot.showPilotPanel(view)).toBe(true);
    expect(view).toMatchObject({ optedIn: false, enabled: false, results: 1 });
  });

  it("refuses a direct approval of an opted-in crew draft still in review", async () => {
    const { draftId } = await calendarDraft(BODY, { status: "ready_for_review" });
    await pilot.startClaimVerification({ label: "admin@example.com" }, draftId, { env: ON, kickoff: async () => ({ run_id: "r", existing: false }) });
    const { recordApproval } = await import("@/lib/seo-intel/publish");
    await expect(recordApproval(draftId, { id: "admin", role: "admin", label: "admin@example.com" })).rejects.toMatchObject({ status: 409, message: pilot.CLAIM_PILOT_HOLD_MESSAGE });
    await pilot.endClaimPilot(draftId);
    // After End pilot the hold is gone: whatever the approval says now, it is not the pilot.
    const after = await recordApproval(draftId, { id: "admin", role: "admin", label: "admin@example.com" }).then(() => null, (e: Error) => e.message);
    expect(after).not.toBe(pilot.CLAIM_PILOT_HOLD_MESSAGE);
  });
});

describe("migration 0143", () => {
  const statements = (file: string) =>
    fs
      .readFileSync(file, "utf8")
      .split("--> statement-breakpoint")
      .map((x) => x.trim())
      .filter(Boolean);
  const UP = path.resolve(migrationsDir(), "0143_claim_verification_pilot.sql");
  const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0143_claim_verification_pilot.down.sql");
  const hasTable = async (name: string) => rowsOf(await db.execute(sql`select 1 from information_schema.tables where table_name = ${name}`)).length > 0;
  const run = async (file: string) => {
    for (const stmt of statements(file)) await db.execute(sql.raw(stmt));
  };

  it("adds the two tables, refuses an unknown status, cascades with the draft, applies again and rolls back cleanly", async () => {
    expect(await hasTable("seo_claim_pilot_drafts")).toBe(true);
    expect(await hasTable("seo_claim_verifications")).toBe(true);
    const { draftId } = await calendarDraft();
    await expect(db.execute(sql`insert into seo_claim_verifications (draft_id, revision, status) values (${draftId}, 'sha256:x', 'great')`)).rejects.toThrow();
    await db.execute(sql`insert into seo_claim_verifications (draft_id, revision, status) values (${draftId}, 'sha256:x', 'complete')`);
    await db.execute(sql`insert into seo_claim_pilot_drafts (draft_id) values (${draftId})`);
    await db.execute(sql`delete from seo_drafts where id = ${draftId}`);
    expect(rowsOf(await db.execute(sql`select 1 from seo_claim_verifications`))).toHaveLength(0);
    expect(rowsOf(await db.execute(sql`select 1 from seo_claim_pilot_drafts`))).toHaveLength(0);
    await run(UP); // idempotent
    await run(DOWN);
    expect(await hasTable("seo_claim_pilot_drafts")).toBe(false);
    expect(await hasTable("seo_claim_verifications")).toBe(false);
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name like '0143_%'`))).toHaveLength(0);
    expect(await hasTable("seo_drafts")).toBe(true);
    await run(UP);
    expect(await hasTable("seo_claim_verifications")).toBe(true);
  });
});

describe("the switch and the catalogue", () => {
  it("is an On/Off setting in AI & SEO, default off, and the flow is in the console's catalogue", async () => {
    const { GROUPS } = await import("@/lib/runtime-settings");
    const field = GROUPS.flatMap((g) => g.fields.map((f) => ({ ...f, group: g.id }))).find((f) => f.env === "CLAIM_VERIFICATION_PILOT")!;
    expect(field).toMatchObject({ group: "claim-verification-pilot", label: "Claim verification pilot", type: "select" });
    expect(field.options?.map((o) => o.value)).toEqual(["on", "off"]);
    const areas = await import("@/lib/settings-areas");
    expect(areas.settingsSection("claim-verification-pilot")?.category).toBe("ai-seo");
    expect(pilot.claimPilotEnabled({})).toBe(false);
    expect(pilot.claimPilotEnabled(OFF)).toBe(false);
    expect(pilot.claimPilotEnabled(ON)).toBe(true);
    const { flowInfo, rerunBlocked, SCHEDULABLE_FLOWS } = await import("@/lib/crewai/flows");
    expect(flowInfo("claim_verification_flow")).toMatchObject({ label: "Claim verification pilot", group: "Content", rerun: "no" });
    expect(rerunBlocked("claim_verification_flow")).not.toBeNull();
    expect(SCHEDULABLE_FLOWS).not.toContain("claim_verification_flow");
  });
});
