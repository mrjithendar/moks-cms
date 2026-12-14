import http from "node:http";
import type { AddressInfo } from "node:net";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { Actor } from "@/lib/posts";
import type { PageFetcher } from "@/lib/seo-intel/crawler";
import { freshDb } from "./db-helpers";
import { settingsInput } from "./seo-fixtures";
import { ARTICLE_BODY, seedArticle, seedRecommendation } from "./seo-v2-fixtures";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const drafts = await import("@/lib/seo-intel/drafts");
const pub = await import("@/lib/seo-intel/publish");
const orch = await import("@/lib/seo-agent/orchestrate");
const { clearAgentCache } = await import("@/lib/seo-agent/endpoint");
const { handleCallback, tokenOk } = await import("@/lib/seo-agent/internal-server");
const { saveSeoSettings } = await import("@/lib/seo-intel/settings");
const { docsFetcher } = await import("@/lib/seo-intel/crawler");
const { fetchDocs } = await import("@/lib/seo-agent/callbacks");

/**
 * SEO v3 on the web-app side, with the seo-agent mocked: the orchestrator switch, the callback API (auth, ownership,
 * the one write, validators reuse), the approval gate, and the end-to-end flow
 * approve in the admin API → review decision starts publish_flow (mock) → publish callback → verify → submit → submission records.
 * The agent's own graphs are tested in seo-agent/tests (fake LLM, fake web app).
 */
const admin: Actor = { id: "admin", role: "admin", label: "admin@example.com" };
const BODY = ARTICLE_BODY.replace("![](/media/diagram.png)\n\n", "");
const TITLE = "Ingress and TLS on Kubernetes: a worked example";
const CB_TOKEN = "c".repeat(40);
const AGENT_TOKEN = "a".repeat(40);
const env = { ...process.env };

let db: Db;
let articleId: string;
let live: http.Server;
let liveOrigin = "";
/**
 * A real HTTP endpoint that is not the agent (every path answers 404), recording what it is asked. Since #285 the
 * /healthz probe goes over node:http, not the global fetch, so the fetch stub below no longer sees it.
 */
let notAgent: http.Server;
let notAgentOrigin = "";
let liveTitle = "x";
let agentCalls: { path: string; body: Record<string, unknown> }[] = [];
const realFetch = globalThis.fetch;

/** The seo-agent, mocked: records flow kickoffs and review decisions (v4 API). */
function agentFetch(): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url));
    if (u.host !== "seo-agent.test:8080") return realFetch(url, init); // the local "live site" for verification
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    agentCalls.push({ path: u.pathname, body });
    if (/^\/flows\/[a-z_]+\/kickoff$/.test(u.pathname)) return Response.json({ run_id: "00000000-0000-4000-8000-0000000000aa", status: "queued", existing: false }, { status: 202 });
    if (/^\/review\/[^/]+\/decision$/.test(u.pathname)) return Response.json(body.decision === "reject" ? { status: "rejected" } : { run_id: "00000000-0000-4000-8000-0000000000bb", status: "queued", existing: false }, { status: body.decision === "reject" ? 200 : 202 });
    return Response.json({ error: "nope" }, { status: 404 });
  }) as typeof fetch;
}

const cb = (method: string, path: string, body?: unknown, token = CB_TOKEN) => handleCallback(method, `/internal/seo-agent${path}`, `Bearer ${token}`, body, { ...process.env, SEO_AGENT_CALLBACK_TOKEN: CB_TOKEN });

beforeAll(async () => {
  // The "live site" the verify step fetches (SEO_VERIFY_FETCH_ORIGIN, local only).
  live = http.createServer((req, res) => {
    const url = `https://jithendar.com${req.url}`;
    res.writeHead(200, { "content-type": "text/html" }).end(`<html><head><title>${liveTitle}</title><link rel="canonical" href="${url}"><script type="application/ld+json">[{"@type":"TechArticle"}]</script></head></html>`);
  });
  await new Promise<void>((r) => live.listen(0, "127.0.0.1", r));
  liveOrigin = `http://127.0.0.1:${(live.address() as AddressInfo).port}`;
  notAgent = http.createServer((req, res) => {
    agentCalls.push({ path: new URL(req.url ?? "/", "http://x").pathname, body: {} });
    res.writeHead(404, { "content-type": "application/json" }).end('{"error":"nope"}');
  });
  await new Promise<void>((r) => notAgent.listen(0, "127.0.0.1", r));
  notAgentOrigin = `http://127.0.0.1:${(notAgent.address() as AddressInfo).port}`;
});
afterAll(() => {
  live.close();
  notAgent.close();
});

beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values([{ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" }, { id: "author", name: "Author", email: "author@example.com", role: "author" }]);
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
  await saveSeoSettings(settingsInput(), "admin");
  articleId = (await seedArticle(db, { body: BODY })).id;
  agentCalls = [];
  Object.assign(process.env, { SEO_ORCHESTRATOR: "crewai", SEO_AGENT_TOKEN: AGENT_TOKEN, SEO_AGENT_CALLBACK_TOKEN: CB_TOKEN, SEO_AGENT_URL: "http://seo-agent.test:8080", SITE_URL: "https://jithendar.com", SEO_VERIFY_FETCH_ORIGIN: liveOrigin, SEO_SUBMISSION_ENABLED: "true", INDEXNOW_KEY: "0123456789abcdef0123456789abcdef" });
  vi.stubGlobal("fetch", agentFetch());
});
afterEach(() => {
  process.env = { ...env };
  vi.unstubAllGlobals();
});

const MODEL = (paragraphBlock = "b2") => ({
  summary: "Title, meta and one clarification.",
  changes: [
    { type: "title", block_id: "", before: TITLE, after: "Kubernetes ingress TLS with cert-manager", rationale: "Low CTR.", evidence_ref: [], source_urls: [] },
    { type: "paragraph_edit", block_id: paragraphBlock, before: "Install it with Helm.", after: "Install the controller with Helm.", rationale: "Clarity.", evidence_ref: [], source_urls: [] },
  ],
});

/** What optimize_article_flow does up to the draft, through the callback API: context → validate → save. */
async function agentDraft() {
  await seedRecommendation(db, articleId, "low_ctr");
  await seedRecommendation(db, articleId, "striking_distance");
  const r = await orch.requestDraft(articleId, { trigger: "manual" });
  expect(r).toMatchObject({ orchestrator: "crewai", queued: true });
  const draftId = (r as { draftId: string }).draftId;
  const ctx = await cb("POST", `/articles/${articleId}/context`, {});
  expect(ctx.status).toBe(200);
  const v = await cb("POST", `/articles/${articleId}/validate`, { draftId, output: MODEL() });
  expect((v.body as { errors: string[] }).errors).toEqual([]);
  const saved = await cb("POST", `/drafts/${draftId}/save`, { changes: (v.body as { changes: unknown[] }).changes, flags: [], summary: "s", threadId: draftId, categories: ["title_meta"] });
  expect(saved.status).toBe(200);
  return draftId;
}

describe("orchestrator switch", () => {
  it("no agent answering (auto): drafts go to the v2 job queue; the agent only gets the health check", async () => {
    delete process.env.SEO_ORCHESTRATOR;
    process.env.SEO_AGENT_URL = notAgentOrigin; // answers, but 404: not the agent
    clearAgentCache();
    await seedRecommendation(db, articleId, "low_ctr");
    const r = await orch.requestDraft(articleId, {});
    expect(r).toMatchObject({ orchestrator: "legacy", queued: true });
    expect(agentCalls.map((c) => c.path)).toEqual(["/healthz"]); // answered 404: not the agent, so it is disabled
    clearAgentCache();
    expect(rowsOf(await db.execute(sql`select 1 from job where kind = 'seo_draft'`)).length).toBe(1);
  });

  it("crewai: reserves one draft owned by the agent (thread id = draft id) and kicks off optimize_article_flow", async () => {
    const draftId = await agentDraft();
    expect(agentCalls[0]).toMatchObject({ path: "/flows/optimize_article_flow/kickoff", body: { inputs: { article_id: articleId, draft_id: draftId }, triggered_by: "manual" } });
    const d = await drafts.getDraft(draftId);
    expect(d).toMatchObject({ status: "ready_for_review", thread_id: draftId });
    expect(d!.changes.every((c) => c.decision === "pending")).toBe(true);
  });

  it("drafts made by the legacy path keep legacy approval even in crewai mode", async () => {
    delete process.env.SEO_ORCHESTRATOR;
    await seedRecommendation(db, articleId, "low_ctr");
    const base = await drafts.loadBase(db, articleId);
    const d = await drafts.reserveDraft(db, articleId, base, "manual");
    process.env.SEO_ORCHESTRATOR = "crewai";
    expect(await orch.approve(d.id, admin, null)).toBeNull(); // route falls back to v2 approveDraft
  });
});

describe("callback API", () => {
  it("needs the callback token (≥ 32 chars), compared in constant time", async () => {
    expect((await cb("GET", "/articles/published", undefined, "wrong".repeat(10))).status).toBe(401);
    expect((await handleCallback("GET", "/internal/seo-agent/articles/published", undefined, undefined, { SEO_AGENT_CALLBACK_TOKEN: CB_TOKEN })).status).toBe(401);
    expect(tokenOk("Bearer short", "short")).toBe(false);
    expect((await cb("GET", "/articles/published")).status).toBe(200);
    expect((await cb("GET", "/admin/anything")).status).toBe(404);
    expect((await cb("GET", "/drafts/x/publish")).status).toBe(405);
  });

  it("context is v2's own prompt (rules, style guide, data blocks) for the article", async () => {
    await seedRecommendation(db, articleId, "low_ctr");
    const r = (await cb("POST", `/articles/${articleId}/context`, {})).body as { prompt: { user: string; rules: string; styleGuide: string }; modelCategories: string[] };
    expect(r.prompt.rules).toBe(drafts.DRAFT_RULES);
    expect(r.prompt.user).toContain('<data name="article_blocks">');
    expect(r.modelCategories).toContain("title_meta");
  });

  it("validate reuses v2's validators (bad block id → error, feeding the flow's retry)", async () => {
    const r = (await cb("POST", `/articles/${articleId}/validate`, { draftId: "x", output: MODEL("b0") })).body as { errors: string[] };
    expect(r.errors.join(" ")).toMatch(/c2/);
    const bad = (await cb("POST", `/articles/${articleId}/validate`, { draftId: "x", output: { summary: 1 } })).body as { errors: string[] };
    expect(bad.errors[0]).toMatch(/^schema:/);
  });

  it("the agent can only write drafts its run owns, and only generation statuses", async () => {
    delete process.env.SEO_ORCHESTRATOR;
    const base = await drafts.loadBase(db, articleId);
    const legacy = await drafts.reserveDraft(db, articleId, base, "manual");
    process.env.SEO_ORCHESTRATOR = "crewai";
    expect((await cb("POST", `/drafts/${legacy.id}/save`, { changes: [], threadId: legacy.id })).status).toBe(403);
    await db.execute(sql`update seo_drafts set status = 'superseded' where id = ${legacy.id}`);
    const draftId = await agentDraft();
    expect((await cb("POST", `/drafts/${draftId}/status`, { status: "published" })).status).toBe(400);
    expect((await cb("POST", `/drafts/${draftId}/save`, { changes: [], threadId: "other" })).status).toBe(400);
    // decisions belong to the reviewer: a saved change set is always pending
    await cb("POST", `/drafts/${draftId}/save`, { changes: [{ id: "c1", type: "title", decision: "accepted" }], threadId: draftId });
    expect((await drafts.getDraft(draftId))!.changes[0]!.decision).toBe("pending");
    // nothing the agent can call writes `post`
    const before = (await db.select().from(schema.post))[0]!;
    expect(before.version).toBe(1);
  });

  it("the docs fetcher refuses anything off the allowlist before a request", async () => {
    const f = docsFetcher(["kubernetes.io"], { timeoutMs: 1000, maxBytes: 1000, maxRedirects: 1 });
    for (const u of ["https://evil.example/x", "http://kubernetes.io/docs", "https://kubernetes.io.evil.example/", "https://user:pw@kubernetes.io/", "https://kubernetes.io:8443/"]) {
      expect((await f(u)).error, u).toMatch(/allowlist/);
    }
    const r = await cb("POST", "/fetch-docs", { url: "https://169.254.169.254/latest/meta-data/" });
    expect((r.body as { error: string }).error).toMatch(/allowlist/);
  });

  it("fetch-docs sends the agent the page from its <main> element, so a long sidebar cannot push the content out", async () => {
    const sidebar = `<nav>${"<a href=/docs/x>Page</a>".repeat(30_000)}</nav>`; // ~750 KB before the content
    const url = "https://kubernetes.io/docs/concepts/workloads/controllers/deployment/";
    const fetched = async (inner: string) => {
      const html = `<html><head><title>Deployments | Kubernetes</title></head><body>${sidebar}${inner}</body></html>`;
      const r = await fetchDocs({ url }, async (u) => ({ url: u, finalUrl: u, status: 200, headers: { "content-type": "text/html; charset=utf-8" }, body: html, redirects: [], truncated: false }));
      return r as { status: number; title: string; body: string };
    };
    const main = await fetched("<main class=td-main><h2 id=max-surge>Max Surge</h2><p>maxSurge</p></main>");
    expect(main).toMatchObject({ status: 200, title: "Deployments | Kubernetes" });
    expect(main.body.startsWith("<main class=td-main>") && main.body.includes("maxSurge")).toBe(true);
    expect((await fetched("<article><p>maxSurge</p></article>")).body.startsWith("<article>")).toBe(true);
    const plain = (await fetched("<p>maxSurge</p>")).body; // no <main> or <article>: the first 300,000 characters, as before
    expect(plain.length === 300_000 && plain.startsWith("<html>")).toBe(true);
  });

  it("fetch-docs sends a PDF or Office file whole, base64, only when research asks for documents (KAN-109)", async () => {
    const pdf = Buffer.from("%PDF-1.7\nâãÏÓ binary", "latin1");
    const doc = (url: string, type: string, truncated = false): PageFetcher => async () => ({ url, finalUrl: url, status: 200, headers: { "content-type": type }, body: pdf.toString("utf8"), bytes: pdf, redirects: [], truncated });
    const url = "https://www.rfc-editor.org/rfc/rfc9457.pdf";
    expect(await fetchDocs({ url }, doc(url, "application/pdf"))).toMatchObject({ error: "Unsupported content type application/pdf." }); // the crew's fetch, as before
    const r = (await fetchDocs({ url, documents: true }, doc(url, "application/pdf"))) as { document: { base64: string; filename: string; contentType: string; bytes: number } };
    expect(Buffer.from(r.document.base64, "base64").equals(pdf)).toBe(true);
    expect(r.document).toMatchObject({ filename: "rfc9457.pdf", contentType: "application/pdf", bytes: pdf.length });
    const docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    expect(((await fetchDocs({ url: "https://kubernetes.io/files/spec", documents: true }, doc("https://kubernetes.io/files/spec", docx))) as { document: { filename: string } }).document.filename).toBe("spec.docx");
    expect(await fetchDocs({ url, documents: true }, doc(url, "application/pdf", true))).toMatchObject({ error: "The document is larger than 1,500,000 bytes." });
    const html = (await fetchDocs({ url, documents: true }, async (u) => ({ url: u, finalUrl: u, status: 200, headers: { "content-type": "text/html" }, body: "<main>x</main>", redirects: [], truncated: false }))) as { body: string; document?: unknown };
    expect(html.body).toBe("<main>x</main>");
    expect(html.document).toBeUndefined();
  });
});

describe("the approval gate", () => {
  it("approve in the admin API → decision starts publish_flow with the approval → publish → verify → submit (E2E, agent mocked)", async () => {
    const draftId = await agentDraft();
    await drafts.decideChange(draftId, "c1", "accepted", "Kubernetes ingress TLS, step by step");
    await drafts.decideChange(draftId, "c2", "rejected");
    const r = await orch.approve(draftId, admin, null);
    expect(r).toMatchObject({ status: "publishing" });
    const decision = agentCalls.find((c) => c.path === `/review/${draftId}/decision`)!;
    expect(decision.body).toMatchObject({ decision: "approve", accepted_change_ids: ["c1"], approval_id: r!.approvalId });
    expect((await db.select().from(schema.post))[0]!.version).toBe(1); // recording the approval publishes nothing

    // publish_flow's cms_publish step (with the reviewer's stored edit; a different edit is refused):
    expect((await cb("POST", `/drafts/${draftId}/publish`, { approvalId: r!.approvalId, acceptedChangeIds: ["c1"], edits: { c1: "something else" } })).status).toBe(409);
    const p = await cb("POST", `/drafts/${draftId}/publish`, { approvalId: r!.approvalId, acceptedChangeIds: ["c1"], edits: { c1: "Kubernetes ingress TLS, step by step" } });
    expect(p).toMatchObject({ status: 200, body: { status: "published" } });
    const post = (await db.select().from(schema.post))[0]!;
    expect(post.seoTitle).toBe("Kubernetes ingress TLS, step by step");
    expect(post.body).toContain("Install it with Helm."); // rejected change left out
    expect(rowsOf(await db.execute(sql`select 1 from job where kind = 'seo_verify'`)).length).toBe(0); // publish_flow owns verification
    // an approval works once
    expect((await cb("POST", `/drafts/${draftId}/publish`, { approvalId: r!.approvalId, acceptedChangeIds: ["c1"] })).status).toBe(403);

    // verify_live: first attempt fails (title not live yet), then passes
    liveTitle = "stale";
    expect((await cb("POST", `/drafts/${draftId}/verify`, { attempt: 1, final: false })).body).toMatchObject({ state: "retrying" });
    expect((await cb("POST", `/drafts/${draftId}/submit`)).status).toBe(409); // never submit unverified
    liveTitle = "Kubernetes ingress TLS, step by step";
    expect((await cb("POST", `/drafts/${draftId}/verify`, { attempt: 2, final: false })).body).toMatchObject({ state: "passed" });
    const s = await cb("POST", `/drafts/${draftId}/submit`);
    expect(s.status).toBe(200);
    const subs = rowsOf<{ engine: string }>(await db.execute(sql`select engine from seo_search_submissions where draft_id = ${draftId}`));
    expect(subs.map((x) => x.engine)).toContain("indexnow");
    const audit = rowsOf<{ action: string }>(await db.execute(sql`select action from audit_log where action like 'seo.draft.%' order by created_at`)).map((a) => a.action);
    expect(audit).toEqual(expect.arrayContaining(["seo.draft.approve", "seo.draft.publish", "seo.draft.verified"]));
  });

  it("a retried publish with Idempotency-Key = the approval gets the earlier success back; nothing is written twice", async () => {
    const draftId = await agentDraft();
    await drafts.decideChange(draftId, "c1", "accepted");
    const { approvalId } = await pub.recordApproval(draftId, admin);
    const send = (key?: string) => handleCallback("POST", `/internal/seo-agent/drafts/${draftId}/publish`, `Bearer ${CB_TOKEN}`, { approvalId, acceptedChangeIds: ["c1"] }, { ...process.env, SEO_AGENT_CALLBACK_TOKEN: CB_TOKEN }, key ? { "idempotency-key": key } : {});
    expect((await send("not-the-approval")).status).toBe(400);
    const first = await send(approvalId);
    expect(first).toMatchObject({ status: 200, body: { status: "published" } });
    const version = (await db.select().from(schema.post))[0]!.version;
    // the agent's request timed out after the commit and it retries: same result, flagged as a replay
    expect(await send(approvalId)).toMatchObject({ status: 200, body: { status: "published", version: (first.body as { version: number }).version, replayed: true } });
    expect((await db.select().from(schema.post))[0]!.version).toBe(version);
    expect((await send()).status).toBe(403); // without the key a used approval is still refused
    await expect(pub.publishWithApproval(draftId, approvalId, ["c1", "c2"], new Date(), { idempotent: true })).rejects.toMatchObject({ status: 403 }); // other changes: no replay
    // draftSummary tells publish_flow which approval published the draft
    expect((await cb("GET", `/drafts/${draftId}`)).body).toMatchObject({ status: "published", publishedApprovalId: approvalId });
  });

  it("a used approval is not replayed once a later approval published the draft", async () => {
    const draftId = await agentDraft();
    await drafts.decideChange(draftId, "c1", "accepted");
    const { approvalId } = await pub.recordApproval(draftId, admin);
    await db.execute(sql`update seo_draft_approvals set used_at = now() - interval '1 hour' where id = ${approvalId}`); // used, but publish never happened
    const later = await pub.recordApproval(draftId, admin);
    await pub.publishWithApproval(draftId, later.approvalId, ["c1"]);
    await expect(pub.publishWithApproval(draftId, approvalId, ["c1"], new Date(), { idempotent: true })).rejects.toMatchObject({ status: 403 });
  });

  it("refuses without an approval, with a forged or expired one, or when the accepted changes differ", async () => {
    const draftId = await agentDraft();
    await drafts.decideChange(draftId, "c1", "accepted");
    await expect(pub.publishWithApproval(draftId, "not-a-uuid", ["c1"])).rejects.toMatchObject({ status: 403 });
    await expect(pub.publishWithApproval(draftId, "00000000-0000-4000-8000-000000000000", ["c1"])).rejects.toMatchObject({ status: 403 });
    const { approvalId } = await pub.recordApproval(draftId, admin);
    await expect(pub.publishWithApproval(draftId, approvalId, ["c1", "c2"])).rejects.toMatchObject({ status: 409 });
    await expect(pub.publishWithApproval(draftId, approvalId, ["c1"], new Date(Date.now() + 8 * 86_400_000))).rejects.toMatchObject({ status: 403 }); // expired
    // the reviewer changed a decision after approving → approve again
    await drafts.decideChange(draftId, "c2", "accepted");
    await expect(pub.publishWithApproval(draftId, approvalId, ["c1"])).rejects.toMatchObject({ status: 409 });
    expect((await db.select().from(schema.post))[0]!.version).toBe(1);
  });

  it("refuses when the approving admin was demoted, and for a scheduled approval before its time", async () => {
    const draftId = await agentDraft();
    await drafts.decideChange(draftId, "c1", "accepted");
    const later = await pub.recordApproval(draftId, admin, { publishAt: new Date(Date.now() + 3_600_000).toISOString() });
    expect(later.publishAt).not.toBeNull();
    expect((await drafts.getDraft(draftId))!.status).toBe("scheduled");
    await expect(pub.publishWithApproval(draftId, later.approvalId, ["c1"])).rejects.toMatchObject({ status: 409 });
    await db.execute(sql`update "user" set role = 'author' where id = 'admin'`);
    await expect(pub.publishWithApproval(draftId, later.approvalId, ["c1"], new Date(Date.now() + 2 * 3_600_000))).rejects.toMatchObject({ status: 403 });
  });

  it("an author cannot record an approval", async () => {
    const draftId = await agentDraft();
    await drafts.decideChange(draftId, "c1", "accepted");
    await expect(orch.approve(draftId, { id: "author", role: "author", label: "author@example.com" }, null)).rejects.toMatchObject({ status: 403 });
    expect(agentCalls.some((c) => c.path.endsWith("/decision"))).toBe(false);
  });

  it("reject marks the draft rejected and tells the agent (which cancels any drafting run); the agent's reject callback is idempotent", async () => {
    const draftId = await agentDraft();
    await orch.reject(draftId, admin, "not now");
    expect((await drafts.getDraft(draftId))!.status).toBe("rejected");
    expect(agentCalls.at(-1)).toMatchObject({ path: `/review/${draftId}/decision`, body: { decision: "reject", feedback: "not now" } });
    expect(await cb("POST", `/drafts/${draftId}/reject`, { reason: "not now", actor: "admin" })).toMatchObject({ status: 200, body: { already: true } });
  });
});

describe("new articles (editorial crew)", () => {
  async function crewDraft(doc: Record<string, unknown>) {
    const { createPost } = await import("@/lib/posts");
    const p = await createPost(admin, { collection: "blog", slug: `draft-rotate-certs-${Math.random().toString(36).slice(2, 8)}`, title: "Rotating cert-manager certificates", description: "", body: "TODO", category: "kubernetes", tags: [], contentType: "tutorial", status: "draft" }, { incompleteDrafts: true });
    const base = await drafts.loadBase(db, p.id);
    const d = await drafts.reserveDraft(db, p.id, base, "calendar", { kind: "new_article", threadManaged: true });
    const v = (await cb("POST", `/articles/${p.id}/validate`, { draftId: d.id, kind: "new_article", document: doc })).body as { errors: string[]; flags: { code: string }[] };
    return { postId: p.id, draftId: d.id, v };
  }
  const DOC = { title: "Rotate cert-manager certificates safely", slug_suggestion: "rotate-cert-manager-certificates", meta_description: "How cert-manager renews certificates, how to force a rotation, and how to verify the new certificate is served by your ingress controller.", outline: ["Why"], body_mdx: "## Why rotate\n\nCertificates expire.\n\n```bash\nkubectl get certificate -A\n```", sources: [], fact_check_flags: [{ claim: "renews 30 days before expiry", reason: "no source", severity: "warning" }], internal_links: [] };

  it("validates the crew's document (H1, MDX, unknown internal links) and surfaces fact-check flags", async () => {
    const ok = await crewDraft(DOC);
    expect(ok.v.errors).toEqual([]);
    expect(ok.v.flags.map((f) => f.code)).toContain("needs_fact_check");
    await db.execute(sql`update seo_drafts set status = 'superseded'`);
    const bad = await crewDraft({ ...DOC, body_mdx: "# Title again\n\nSee [this](/blog/does-not-exist) and {broken jsx" });
    expect(bad.v.errors.join(" ")).toMatch(/H1/);
    expect(bad.v.errors.join(" ")).toMatch(/does-not-exist/);
  });

  it("publishes the CMS draft post only with an approval", async () => {
    const { postId, draftId } = await crewDraft(DOC);
    await cb("POST", `/drafts/${draftId}/save`, { kind: "new_article", document: DOC, changes: [], flags: [], threadId: draftId });
    const r = await orch.approve(draftId, admin, null);
    expect(r).toMatchObject({ status: "publishing" });
    expect((await db.select().from(schema.post).where(sql`id = ${postId}`))[0]!.status).toBe("draft");
    const p = await cb("POST", `/drafts/${draftId}/publish`, { approvalId: r!.approvalId, acceptedChangeIds: [] });
    expect(p).toMatchObject({ status: 200, body: { status: "published" } });
    const post = (await db.select().from(schema.post).where(sql`id = ${postId}`))[0]!;
    expect(post).toMatchObject({ status: "published", title: DOC.title, slug: "rotate-cert-manager-certificates" });
  });

  it("publishes the crew's SEO title with the approval when the post has none, and keeps one an editor set", async () => {
    const approveAndPublish = async (title: string, existing: string | null) => {
      const tag = Math.random().toString(36).slice(2, 8);
      const doc = { ...DOC, title, meta_description: `${DOC.meta_description.slice(0, 120)} (${tag})`, seo_title: "Rotate cert-manager certificates safely", slug_suggestion: `rotate-certs-${tag}` };
      const { postId, draftId } = await crewDraft(doc);
      if (existing) await db.execute(sql`update post set seo_title = ${existing} where id = ${postId}`); // no new version: the draft still applies
      await cb("POST", `/drafts/${draftId}/save`, { kind: "new_article", document: doc, changes: [], flags: [], threadId: draftId });
      const r = await orch.approve(draftId, admin, null);
      expect(await cb("POST", `/drafts/${draftId}/publish`, { approvalId: r!.approvalId, acceptedChangeIds: [] })).toMatchObject({ status: 200, body: { status: "published" } });
      return (await db.select().from(schema.post).where(sql`id = ${postId}`))[0]!;
    };
    expect(await approveAndPublish("Rotate cert-manager certificates safely without downtime on any ingress", null)).toMatchObject({ status: "published", title: "Rotate cert-manager certificates safely without downtime on any ingress", seoTitle: "Rotate cert-manager certificates safely" });
    await db.execute(sql`update seo_drafts set status = 'superseded' where status <> 'published'`);
    expect(await approveAndPublish("Rotating cert-manager certificates by hand when renewal is stuck in production", "Typed by an editor in the CMS")).toMatchObject({ status: "published", seoTitle: "Typed by an editor in the CMS" });
  });

  it("an incomplete crew draft cannot be approved", async () => {
    const { draftId } = await crewDraft({ ...DOC, incomplete: true, incomplete_reason: "token cap" });
    await cb("POST", `/drafts/${draftId}/save`, { kind: "new_article", document: { ...DOC, incomplete: true }, changes: [], flags: [], threadId: draftId });
    await expect(orch.approve(draftId, admin, null)).rejects.toMatchObject({ status: 400 });
  });
});

describe("Ask the Blog", () => {
  const ask = async (body: unknown, headers: Record<string, string> = {}) => {
    const { POST } = await import("@/app/api/ask/route");
    return POST(new Request("https://jithendar.com/api/ask", { method: "POST", headers: { "content-type": "application/json", origin: "https://jithendar.com", host: "jithendar.com", "x-forwarded-for": "203.0.113.9, 10.0.0.1", ...headers }, body: JSON.stringify(body) }));
  };

  /** The admin's switch (Admin → Automation & AI → Ask the Blog), open to everyone: the environment switch alone is not enough. */
  const switchOn = async () => {
    const { DEFAULT_ASK_SETTINGS, saveAskSettings } = await import("@/lib/seo-agent/ask-settings");
    await saveAskSettings({ ...DEFAULT_ASK_SETTINGS, enabled: true, audience: "everyone" }, "admin");
  };

  it("is off by default (404), needs both switches, and refuses cross-site requests", async () => {
    expect((await ask({ question: "How does cert-manager renew?" })).status).toBe(404);
    process.env.ASK_BLOG_ENABLED = "true";
    expect((await ask({ question: "How does cert-manager renew?" })).status).toBe(404); // the admin has not switched it on
    await switchOn();
    expect((await ask({ question: "x" }, { origin: "https://evil.example" })).status).toBe(403);
  });

  it("proxies the agent's stream with a hashed IP, and rate-limits per client", async () => {
    process.env.ASK_BLOG_ENABLED = "true";
    await switchOn();
    process.env.BETTER_AUTH_SECRET = "s".repeat(40);
    const seen: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", (async (_u: string, init?: RequestInit) => {
      seen.push(JSON.parse(String(init!.body)));
      return new Response('event: final\ndata: {"outcome":"answered","answer":"x [1]","citations":[]}\n\n', { headers: { "content-type": "text/event-stream" } });
    }) as typeof fetch);
    const r = await ask({ question: "How does cert-manager renew?" });
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("event: final");
    expect(seen[0]).toMatchObject({ question: "How does cert-manager renew?", stream: true });
    expect(String(seen[0]!.ip_hash)).toMatch(/^[0-9a-f]{32}$/);
    expect(JSON.stringify(seen[0])).not.toContain("10.0.0.1");
    let last = 200;
    for (let i = 0; i < 6; i++) last = (await ask({ question: "again?" })).status;
    expect(last).toBe(429);
    // the left-most X-Forwarded-For entry is client-controlled: spoofing it does not reset the limit
    expect((await ask({ question: "again?" }, { "x-forwarded-for": "198.51.100.1, 10.0.0.1" })).status).toBe(429);
  });

  it("unanswered questions become 'Asked on site' gaps that can go to the editorial calendar", async () => {
    const gaps = await import("@/lib/seo-agent/gaps");
    for (const [n, q] of [["how to schedule gpu workloads volcano", "How to schedule GPU workloads with Volcano?"], ["schedule gpu workloads with volcano", "Schedule GPU workloads with Volcano"], ["contact me at a@b.co", "contact me at a@b.co"]] as const) {
      await db.execute(sql`insert into seo_ask_gaps (normalized, sample_question, asked) values (${n}, ${q}, 2)`);
    }
    expect(await gaps.clusterAskGaps()).toBe(3);
    const list = await gaps.askGapClusters();
    expect(list.length).toBe(1); // the personal-data question is never shown
    expect(list[0]).toMatchObject({ asked: 4 });
    const { calendarId } = await gaps.sendGapToCalendar(list[0]!.questions[0]!.id);
    const [item] = rowsOf<{ title: string; brief: { notes: string } }>(await db.execute(sql`select title, brief from seo_editorial_calendar where id = ${calendarId}`));
    expect(item!.brief.notes).toMatch(/Asked on site/);
    expect((await gaps.askGapClusters())[0]!.status).toBe("sent");
  });
});

describe("migration 0015", () => {
  it("applies, rolls back and re-applies", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const { PGlite } = await import("@electric-sql/pglite");
    const { drizzle } = await import("drizzle-orm/pglite");
    const { migrateDb, migrationsDir } = await import("@/db/migrate");
    const pg = new PGlite();
    const clean = drizzle(pg, { schema }) as unknown as Db;
    await migrateDb(clean);
    const n = async () => rowsOf(await clean.execute(sql`select 1 from information_schema.tables where table_name in ('seo_agent_runs', 'seo_draft_approvals', 'seo_ask_log', 'seo_ask_gaps')`)).length;
    expect(await n()).toBe(4);
    for (const stmt of fs.readFileSync(path.resolve(migrationsDir(), "../rollback/0015_seo_agent.down.sql"), "utf8").split("--> statement-breakpoint").map((x) => x.trim()).filter(Boolean)) await clean.execute(sql.raw(stmt));
    expect(await n()).toBe(0);
    expect(await migrateDb(clean)).toEqual(["0015_seo_agent.sql"]);
    await pg.close();
  });
});
