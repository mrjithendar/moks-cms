import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { migrationsDir } from "@/db/migrate";
import { rowsOf } from "@/db/rows";
import type { FetchResult } from "@/lib/seo-intel/crawler";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";

/**
 * KAN-221 (D-426, migration 0135): indexing protection. Eligibility of public, draft, private, noindex, redirected,
 * deleted and duplicate URLs (private ones never reach a provider); an admin's approval before any external submission;
 * dedupe, quotas, backoff on throttling and outages; receipts kept apart from the indexing state only an inspection
 * sets; the pause switch; routing of today's automatic submissions; and the indexing audit's exact pages and fixes for
 * seeded broken links, canonical loops and malformed structured data. Providers are fakes; nothing is called.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }), usePathname: () => "/admin/settings", useSearchParams: () => new URLSearchParams() }));
let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", () => ({ getSessionUser: async () => currentUser, requireRole: async () => currentUser, requireUser: async () => currentUser }));

const { checkEligibility, loadSnapshot } = await import("@/lib/indexing/eligibility");
const q = await import("@/lib/indexing/queue");
const { saveProtectionSettings, getProtectionSettings } = await import("@/lib/indexing/settings");
const { backoffMs, indexingConfig } = await import("@/lib/indexing/config");
const { bingAdapter, retryAfterMs } = await import("@/lib/indexing/providers");
const { auditReport, authorisedFetcher, canonicalFindings, indexingAuditIssues, latestIndexingAudit } = await import("@/lib/indexing/audit");
const { crawl, checkPages, runTechnicalScan } = await import("@/lib/seo-intel/technical");
const sub = await import("@/lib/seo-intel/submission");
const { resetIndexNowKeyCache } = await import("@/lib/indexnow-key");
const subRoute = await import("@/app/api/admin/seo/indexing/submissions/route");
const settingsRoute = await import("@/app/api/admin/seo/indexing/route");
const { IndexingProtectionView } = await import("@/app/admin/settings/sections/indexing-protection");
const { renderToStaticMarkup } = await import("react-dom/server");

const ORIGIN = new URL("https://jithendar.com");
const ADMIN: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
const AUTHOR: SessionUser = { ...ADMIN, id: "author", email: "author@example.com", role: "author" };
const WHO = { id: "admin", role: "admin", label: "admin@example.com" };
const NOW = new Date("2026-12-17T10:00:00Z");
const ON = { SITE_URL: "https://jithendar.com", SEO_SUBMISSION_ENABLED: "true" };
const READY = { indexnow: { configured: true, why: null }, bing: { configured: true, why: null } };
const req = (url: string, method = "GET", body?: unknown) =>
  new Request(`https://jithendar.com${url}`, { method, headers: { origin: "https://jithendar.com", host: "jithendar.com", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

let db: Db;
const ids: Record<string, string> = {};

/** Posts covering every case of the ticket: public, draft, scheduled, noindex, deleted, canonical elsewhere, redirected. */
async function seedPosts() {
  const base = { title: "T", description: "D", category: "ai", contentType: "article", authorId: "admin" };
  const rows = [
    { slug: "public", status: "published", publishedAt: new Date("2026-12-01T00:00:00Z") },
    { slug: "public-two", status: "published", publishedAt: new Date("2026-12-01T00:00:00Z") },
    { slug: "draft", status: "draft", publishedAt: null },
    { slug: "scheduled", status: "published", publishedAt: new Date("2027-01-01T00:00:00Z") },
    { slug: "hidden", status: "published", publishedAt: new Date("2026-12-01T00:00:00Z"), noindex: true },
    { slug: "trashed", status: "published", publishedAt: new Date("2026-12-01T00:00:00Z"), deletedAt: new Date("2026-12-10T00:00:00Z") },
    { slug: "copy", status: "published", publishedAt: new Date("2026-12-01T00:00:00Z"), canonicalUrl: "https://jithendar.com/blog/public" },
    { slug: "moved", status: "published", publishedAt: new Date("2026-12-01T00:00:00Z"), deletedAt: new Date("2026-12-10T00:00:00Z") },
  ];
  for (const r of rows) {
    const [p] = await db.insert(schema.post).values({ ...base, collection: "blog", ...r }).returning({ id: schema.post.id });
    ids[r.slug] = p!.id;
  }
  await db.insert(schema.redirect).values([
    { fromPath: "/blog/moved", toPath: "/blog/public" },
    { fromPath: "/blog/old-name", toPath: "/blog/public" },
    { fromPath: "/blog/removed", toPath: "/", gone: true },
  ]);
}
const snapshot = () => loadSnapshot(db, { origin: ORIGIN, listedPaths: new Set(["/", "/blog"]), fileRule: (p) => (p === "/legacy" ? "redirect" : p === "/retired" ? "gone" : null) });

/** A fake provider that records every URL it was handed. */
function fakeProvider(provider: "indexnow" | "bing", answers: (Partial<{ status: number; retryAfterMs: number | null; detail: string }> | Error)[] = [{ status: 200 }]) {
  const received: string[][] = [];
  let i = 0;
  return {
    received,
    adapter: {
      provider,
      send: async (urls: string[]) => {
        received.push(urls);
        const a = answers[Math.min(i++, answers.length - 1)]!;
        if (a instanceof Error) throw a;
        return { status: a.status ?? 200, retryAfterMs: a.retryAfterMs ?? null, detail: a.detail ?? "" };
      },
    },
  };
}
const rows = async () => rowsOf<Record<string, unknown>>(await db.execute(sql`select * from seo_indexing_submission order by requested_at, url, provider`));
const receipts = async () => rowsOf<Record<string, unknown>>(await db.execute(sql`select * from seo_indexing_receipt order by received_at, url`));
const audits = async (prefix: string) => (await db.select().from(schema.auditLog)).filter((a) => a.action.startsWith(prefix));
const noJob = async () => true;

beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values([
    { id: "admin", name: "Admin", email: "admin@example.com", role: "admin" },
    { id: "author", name: "Author", email: "author@example.com", role: "author" },
  ]);
  await seedPosts();
  currentUser = ADMIN;
});
afterEach(() => {
  setDbForTests(undefined);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetIndexNowKeyCache();
});

describe("migration 0135 (KAN-221)", () => {
  const statements = (file: string) =>
    readFileSync(file, "utf8")
      .split("--> statement-breakpoint")
      .map((x) => x.trim())
      .filter(Boolean);
  const UP = path.resolve(migrationsDir(), "0135_seo_indexing_protection.sql");
  const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0135_seo_indexing_protection.down.sql");
  const run = async (file: string) => {
    for (const s of statements(file)) await db.execute(sql.raw(s));
  };
  const hasTable = async (n: string) => rowsOf(await db.execute(sql`select 1 from information_schema.tables where table_name = ${n}`)).length > 0;

  it("refuses a sendable row without an approver and an indexing state from a submission, rolls back keeping receipts, and applies again", async () => {
    const ins = (status: string, approved = false) =>
      db.execute(sql.raw(`insert into seo_indexing_submission (url, path, provider, revision, reason, requested_by, status${approved ? ", approved_by, approved_at" : ""}) values ('https://jithendar.com/blog/public', '/blog/public', 'indexnow', 'v-${status}', 'manual', 'a', '${status}'${approved ? ", 'admin', now()" : ""})`));
    for (const s of ["approved", "sending", "retry", "submitted", "failed"]) await expect(ins(s)).rejects.toThrow();
    await ins("approved", true);
    await expect(db.execute(sql`insert into seo_indexing_submission (url, path, provider, revision, reason, requested_by) values ('http://jithendar.com/x', '/x', 'indexnow', 'v1', 'm', 'a')`)).rejects.toThrow(); // not https
    await expect(db.execute(sql`insert into seo_indexing_submission (url, path, provider, revision, reason, requested_by) values ('https://jithendar.com/x', '/x', 'google', 'v1', 'm', 'a')`)).rejects.toThrow();
    await db.execute(sql`insert into seo_indexing_submission (url, path, provider, revision, reason, requested_by) values ('https://jithendar.com/x', '/x', 'bing', 'v1', 'm', 'a')`);
    await expect(db.execute(sql`insert into seo_indexing_submission (url, path, provider, revision, reason, requested_by) values ('https://jithendar.com/x', '/x', 'bing', 'v1', 'm', 'a')`)).rejects.toThrow(); // dedupe
    await expect(db.execute(sql`insert into seo_indexing_status (url, source, state, checked_at) values ('https://jithendar.com/x', 'indexnow', 'indexed', now())`)).rejects.toThrow();
    await db.execute(sql`insert into seo_indexing_receipt (submission_id, provider, url, http_status, outcome) values (gen_random_uuid(), 'indexnow', 'https://jithendar.com/x', 202, 'accepted')`);
    await run(UP);
    await run(DOWN);
    expect(await hasTable("seo_indexing_submission")).toBe(false);
    expect(await hasTable("seo_indexing_status")).toBe(false);
    expect(rowsOf(await db.execute(sql`select count(*)::int as n from seo_indexing_receipt`))).toEqual([{ n: 1 }]); // receipts preserved
    expect(await hasTable("seo_technical_scans")).toBe(true); // crawl history untouched
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name = '0135_seo_indexing_protection.sql'`))).toHaveLength(0);
    await run(UP);
    expect(await hasTable("seo_indexing_submission")).toBe(true);
    expect(rowsOf(await db.execute(sql`select count(*)::int as n from seo_indexing_receipt`))).toEqual([{ n: 1 }]);
  });
});

describe("eligibility (KAN-221)", () => {
  it("keeps only public, published, canonical URLs of this site and names every other case", async () => {
    const snap = await snapshot();
    const { eligible, excluded } = checkEligibility(
      [
        "https://jithendar.com/blog/public",
        "https://www.jithendar.com/blog/public/?utm_source=x", // duplicate of the first (same page)
        "/blog/public-two",
        "/blog/draft",
        "/blog/scheduled",
        "/admin/posts",
        "https://jithendar.com/api/admin/seo/indexing",
        "/preview/blog/draft?token=abc",
        "/blog/hidden",
        "/blog/old-name",
        "/blog/moved",
        "/blog/trashed",
        "/blog/removed",
        "/legacy",
        "/retired",
        "/blog/copy",
        "https://evil.example/blog/public",
        "/blog/nowhere",
        "javascript:alert(1)",
        "/",
      ],
      snap,
      NOW,
    );
    expect(eligible.map((e) => e.url)).toEqual(["https://jithendar.com/blog/public", "https://jithendar.com/blog/public-two", "https://jithendar.com/"]);
    expect(eligible[0]).toMatchObject({ revision: "v1", articleId: ids.public });
    expect(eligible[2]!.revision).toBe("page:2026-12-17");
    expect(Object.fromEntries(excluded.map((e) => [e.input, e.reason]))).toEqual({
      "https://www.jithendar.com/blog/public/?utm_source=x": "duplicate",
      "/blog/draft": "draft",
      "/blog/scheduled": "draft",
      "/admin/posts": "private",
      "https://jithendar.com/api/admin/seo/indexing": "private",
      "/preview/blog/draft?token=abc": "private",
      "/blog/hidden": "noindex",
      "/blog/old-name": "redirected",
      "/blog/moved": "redirected",
      "/blog/trashed": "deleted",
      "/blog/removed": "deleted",
      "/legacy": "redirected",
      "/retired": "deleted",
      "/blog/copy": "non_canonical",
      "https://evil.example/blog/public": "foreign_origin",
      "/blog/nowhere": "not_found",
      "javascript:alert(1)": "invalid",
    });
  });
});

describe("the approval-gated queue (KAN-221)", () => {
  const request = (urls: string[], providers?: ("indexnow" | "bing")[]) => snapshot().then((s) => q.requestSubmissions(db, WHO, { urls, providers }, { snapshot: s, env: ON, now: NOW, ready: READY }));

  it("queues eligible URLs for approval only, refuses the rest with reasons, and sends nothing before an admin approves", async () => {
    const out = await request(["/blog/public", "/blog/draft", "/admin/secret", "/account/settings", "/blog/hidden", "/blog/old-name", "/blog/trashed", "/blog/public"]);
    expect(out.queued.map((r) => `${r.provider} ${r.path} ${r.status}`)).toEqual(["indexnow /blog/public pending_approval", "bing /blog/public pending_approval"]);
    expect(out.excluded.map((e) => e.reason)).toEqual(["draft", "private", "private", "noindex", "redirected", "deleted", "duplicate"]);
    expect(JSON.stringify(out.excluded)).not.toContain("secret"); // a private URL is named by its reason only
    const ix = fakeProvider("indexnow");
    const bing = fakeProvider("bing");
    const before = await q.processIndexingQueue(db, { env: ON, now: NOW, snapshot: await snapshot(), adapters: { indexnow: ix.adapter, bing: bing.adapter }, enqueueJob: noJob });
    expect(before.providers.every((p) => p.sent === 0)).toBe(true);
    expect(ix.received).toEqual([]);
    const audit = (await audits("seo.indexing.requested"))[0]!;
    expect(audit.detail).toMatchObject({ queued: 2, excluded: { private: 2, draft: 1, noindex: 1, redirected: 1, deleted: 1, duplicate: 1 } });
    expect(JSON.stringify(audit.detail)).not.toContain("/admin/secret");
  });

  it("records the approving admin, sends within the batch, and a private URL never reaches a provider", async () => {
    await request(["/blog/public", "/blog/public-two", "/admin/users", "/api/internal", "/blog/draft"], ["indexnow"]);
    // A row forced in by hand for a private path is still never sent (defence in depth at send time). Its times are the
    // test's fixed NOW, not the database clock: with now() the row was not due once the real date passed NOW.
    await db.execute(sql`insert into seo_indexing_submission (url, path, provider, revision, reason, requested_by, status, approved_by, approved_at, next_attempt_at) values ('https://jithendar.com/admin/users', '/admin/users', 'indexnow', 'v1', 'manual', 'x', 'approved', 'someone', ${NOW.toISOString()}, ${NOW.toISOString()})`);
    await expect(q.approveSubmissions(db, { id: "author", role: "author", label: "author@example.com" }, (await rows()).map((r) => String(r.id)))).rejects.toThrow(/Only an admin/);
    const pending = (await rows()).filter((r) => r.status === "pending_approval").map((r) => String(r.id));
    const queuedJobs: string[] = [];
    expect(await q.approveSubmissions(db, WHO, pending, { now: NOW, enqueueJob: async (k, p) => (queuedJobs.push(`${k}:${String(p.kind)}`), true) })).toEqual({ approved: 2 });
    expect(queuedJobs).toEqual(["seo_submit:indexing"]);
    const ix = fakeProvider("indexnow", [{ status: 202 }]);
    const out = await q.processIndexingQueue(db, { env: ON, now: NOW, snapshot: await snapshot(), adapters: { indexnow: ix.adapter, bing: null }, enqueueJob: noJob });
    expect(ix.received).toEqual([["https://jithendar.com/blog/public", "https://jithendar.com/blog/public-two"]]);
    expect(ix.received.flat().some((u) => /\/(admin|api|account|preview)\//.test(u))).toBe(false);
    expect(out.providers[0]).toMatchObject({ provider: "indexnow", sent: 2, accepted: 2, cancelled: 1 });
    const all = await rows();
    expect(all.find((r) => r.path === "/admin/users")).toMatchObject({ status: "cancelled", cancelled_reason: "No longer eligible: private." });
    expect(all.filter((r) => r.status === "submitted").map((r) => r.approved_by)).toEqual(["admin@example.com", "admin@example.com"]);
    expect((await audits("seo.indexing.approved"))[0]).toMatchObject({ actor: "admin@example.com", severity: "notice" });
  });

  it("deduplicates the same URL and revision, and queues again for a new revision", async () => {
    await request(["/blog/public"], ["indexnow"]);
    const again = await request(["/blog/public", "https://jithendar.com/blog/public/"], ["indexnow"]);
    expect(again.queued).toHaveLength(0);
    expect(again.deduplicated).toMatchObject([{ url: "https://jithendar.com/blog/public", provider: "indexnow", status: "pending_approval" }]);
    expect(again.excluded.map((e) => e.reason)).toEqual(["duplicate"]);
    await db.execute(sql`update post set version = 2 where id = ${ids.public!}`);
    const next = await request(["/blog/public"], ["indexnow"]);
    expect(next.queued.map((r) => r.revision)).toEqual(["v2"]);
  });

  it("checks eligibility again before sending: a page made noindex after approval is not sent", async () => {
    await request(["/blog/public", "/blog/public-two"], ["indexnow"]);
    await q.approveSubmissions(db, WHO, (await rows()).map((r) => String(r.id)), { now: NOW, enqueueJob: noJob });
    await db.execute(sql`update post set noindex = true where id = ${ids["public-two"]!}`);
    const ix = fakeProvider("indexnow");
    await q.processIndexingQueue(db, { env: ON, now: NOW, snapshot: await snapshot(), adapters: { indexnow: ix.adapter, bing: null }, enqueueJob: noJob });
    expect(ix.received).toEqual([["https://jithendar.com/blog/public"]]);
    expect((await rows()).find((r) => r.path === "/blog/public-two")).toMatchObject({ status: "cancelled", cancelled_reason: "No longer eligible: noindex." });
  });

  it("backs off on a provider outage and on throttling (Retry-After respected), retries, and gives up after the attempt limit", async () => {
    await request(["/blog/public"], ["indexnow"]);
    await q.approveSubmissions(db, WHO, (await rows()).map((r) => String(r.id)), { now: NOW, enqueueJob: noJob });
    const ix = fakeProvider("indexnow", [new Error("connect ECONNREFUSED"), { status: 503 }, { status: 429, retryAfterMs: 3 * 3_600_000 }, { status: 202 }]);
    const deps = (now: Date) => ({ env: { ...ON, INDEXING_MAX_ATTEMPTS: "6" }, now, snapshot: undefined as never, adapters: { indexnow: ix.adapter, bing: null }, enqueueJob: noJob });
    const snap = await snapshot();
    let at = NOW;
    const step = async () => {
      const out = await q.processIndexingQueue(db, { ...deps(at), snapshot: snap });
      const r = (await rows())[0]!;
      return { out, r };
    };
    let s = await step();
    expect(s.r).toMatchObject({ status: "retry", attempts: 1 });
    expect(String(s.r.last_error)).toMatch(/ECONNREFUSED/);
    expect(new Date(String(s.r.next_attempt_at)).getTime() - at.getTime()).toBe(60_000);
    expect(s.out.nextRunAt).toBe(new Date(at.getTime() + 60_000).toISOString());
    // Not due yet: nothing is sent.
    await q.processIndexingQueue(db, { ...deps(new Date(at.getTime() + 30_000)), snapshot: snap });
    expect(ix.received).toHaveLength(1);
    at = new Date(at.getTime() + 60_000);
    s = await step();
    expect(s.r).toMatchObject({ status: "retry", attempts: 2, last_http_status: 503 });
    expect(new Date(String(s.r.next_attempt_at)).getTime() - at.getTime()).toBe(120_000);
    at = new Date(at.getTime() + 120_000);
    s = await step();
    expect(s.r).toMatchObject({ status: "retry", attempts: 3, last_http_status: 429 });
    expect(new Date(String(s.r.next_attempt_at)).getTime() - at.getTime()).toBe(3 * 3_600_000); // Retry-After beats 4 min
    at = new Date(at.getTime() + 3 * 3_600_000);
    s = await step();
    expect(s.r).toMatchObject({ status: "submitted", attempts: 4, last_http_status: 202 });
    expect((await receipts()).map((r) => `${r.outcome}:${r.http_status ?? "-"}`)).toEqual(["error:-", "error:503", "throttled:429", "accepted:202"]);
    // Attempt limit: a provider that keeps failing ends in failed, not in an endless loop.
    await db.execute(sql`update post set version = 3 where id = ${ids.public!}`);
    await request(["/blog/public"], ["indexnow"]);
    const fresh = (await rows()).filter((r) => r.status === "pending_approval").map((r) => String(r.id));
    await q.approveSubmissions(db, WHO, fresh, { now: at, enqueueJob: noJob });
    const down = fakeProvider("indexnow", [{ status: 500 }]);
    for (let i = 0; i < 2; i++) {
      await q.processIndexingQueue(db, { env: { ...ON, INDEXING_MAX_ATTEMPTS: "2" }, now: at, snapshot: await snapshot(), adapters: { indexnow: down.adapter, bing: null }, enqueueJob: noJob });
      at = new Date(at.getTime() + 10 * 60_000);
    }
    expect((await rows()).find((r) => r.id === fresh[0])).toMatchObject({ status: "failed", attempts: 2 });
    // A rejection (400/403/422) is final at once.
    expect(q.classify(422)).toBe("rejected");
    expect(q.classify(403)).toBe("rejected");
    expect(backoffMs(1, indexingConfig(ON))).toBe(60_000);
    expect(backoffMs(20, indexingConfig(ON))).toBe(6 * 3_600_000);
    expect(retryAfterMs("120")).toBe(120_000);
    expect(retryAfterMs(new Date(Date.now() + 60_000).toUTCString())).toBeGreaterThan(50_000);
  });

  it("respects each provider's daily quota: what does not fit waits for the window and is counted", async () => {
    await request(["/blog/public", "/blog/public-two", "/"], ["bing"]);
    await q.approveSubmissions(db, WHO, (await rows()).map((r) => String(r.id)), { now: NOW, enqueueJob: noJob });
    const bing = fakeProvider("bing", [{ status: 200 }]);
    const env = { ...ON, BING_WEBMASTER_API_KEY: "test-key", BING_WEBMASTER_DAILY_QUOTA: "2" };
    const out = await q.processIndexingQueue(db, { env, now: NOW, snapshot: await snapshot(), adapters: { indexnow: null, bing: bing.adapter }, enqueueJob: noJob });
    expect(bing.received.flat()).toHaveLength(2);
    expect(out.providers.find((p) => p.provider === "bing")).toMatchObject({ sent: 2, deferredForQuota: 1 });
    const waiting = (await rows()).find((r) => r.status === "approved")!;
    expect(String(waiting.last_error)).toMatch(/Daily quota of 2 reached/);
    expect(new Date(String(waiting.next_attempt_at)).getTime()).toBe(NOW.getTime() + 86_400_000);
    // Later the same day: still no room, nothing sent.
    await q.processIndexingQueue(db, { env, now: new Date(NOW.getTime() + 3_600_000), snapshot: await snapshot(), adapters: { indexnow: null, bing: bing.adapter }, enqueueJob: noJob });
    expect(bing.received).toHaveLength(1);
    // Once the window frees up, it goes.
    await q.processIndexingQueue(db, { env, now: new Date(NOW.getTime() + 86_400_000 + 1000), snapshot: await snapshot(), adapters: { indexnow: null, bing: bing.adapter }, enqueueJob: noJob });
    expect(bing.received).toHaveLength(2);
    const { renderMetrics } = await import("@/lib/metrics");
    const text = await renderMetrics();
    expect(text).toMatch(/moks_seo_indexing_quota_deferred_total\{provider="bing"\} \d+/);
    expect(text).toMatch(/moks_seo_indexing_receipts_total\{provider="bing",outcome="accepted"\} \d+/);
  });

  it("a successful submission never marks a page indexed: only Search Console or Bing URL inspection sets that", async () => {
    await request(["/blog/public"], ["indexnow"]);
    await q.approveSubmissions(db, WHO, (await rows()).map((r) => String(r.id)), { now: NOW, enqueueJob: noJob });
    await q.processIndexingQueue(db, { env: ON, now: NOW, snapshot: await snapshot(), adapters: { indexnow: fakeProvider("indexnow", [{ status: 200 }]).adapter, bing: null }, enqueueJob: noJob });
    expect((await rows())[0]).toMatchObject({ status: "submitted" });
    expect((await receipts())[0]).toMatchObject({ outcome: "accepted", http_status: 200 });
    expect(await q.indexingStateOf(db, "https://jithendar.com/blog/public")).toEqual({ state: "unknown", source: null, checkedAt: null });
    expect(rowsOf(await db.execute(sql`select count(*)::int as n from seo_indexing_status`))).toEqual([{ n: 0 }]);
    await expect(q.recordIndexingObservation(db, { url: "https://jithendar.com/blog/public", source: "indexnow" as never, state: "indexed" })).rejects.toThrow(/Only Search Console or Bing URL inspection/);
    await q.recordIndexingObservation(db, { url: "https://jithendar.com/blog/public", source: "search_console", state: q.stateFromInspection("PASS"), checkedAt: NOW });
    expect(await q.indexingStateOf(db, "https://jithendar.com/blog/public")).toMatchObject({ state: "indexed", source: "search_console" });
    expect(q.stateFromInspection("NEUTRAL")).toBe("not_indexed");
    expect(q.stateFromInspection(undefined)).toBe("unknown");
  });

  it("pauses every send (admin switch or INDEXING_SUBMISSIONS_PAUSED) without losing anything, and resumes", async () => {
    await request(["/blog/public"], ["indexnow"]);
    await q.approveSubmissions(db, WHO, (await rows()).map((r) => String(r.id)), { now: NOW, enqueueJob: noJob });
    await expect(saveProtectionSettings({ id: "author", role: "author", label: "author" }, { paused: true })).rejects.toThrow(/Only admins/);
    await saveProtectionSettings(WHO, { paused: true });
    const ix = fakeProvider("indexnow");
    const run = (env: Record<string, string> = ON) => q.processIndexingQueue(db, { env, now: NOW, snapshot: undefined, adapters: { indexnow: ix.adapter, bing: null }, enqueueJob: noJob });
    expect((await run()).paused).toBe(true);
    await saveProtectionSettings(WHO, { paused: false });
    expect((await run({ ...ON, INDEXING_SUBMISSIONS_PAUSED: "true" })).paused).toBe(true);
    expect((await run({ ...ON, SEO_SUBMISSION_ENABLED: "false" })).sendingEnabled).toBe(false);
    expect(ix.received).toEqual([]);
    expect((await rows())[0]).toMatchObject({ status: "approved" });
    vi.stubEnv("SITE_URL", "https://jithendar.com");
    await run();
    expect(ix.received).toEqual([["https://jithendar.com/blog/public"]]);
    expect((await audits("seo.indexing.settings")).map((a) => a.severity)).toEqual(["warning", "warning"]);
  });

  it("is reachable only by admins through the API, and the Bing adapter is off until configured", async () => {
    vi.stubEnv("SITE_URL", "https://jithendar.com");
    vi.stubEnv("INDEXNOW_KEY", "0123456789abcdef0123456789abcdef");
    resetIndexNowKeyCache();
    currentUser = AUTHOR;
    expect((await subRoute.POST(req("/api/admin/seo/indexing/submissions", "POST", { urls: ["/blog/public"] }))).status).toBe(403);
    expect((await settingsRoute.PUT(req("/api/admin/seo/indexing", "PUT", { paused: true }))).status).toBe(403);
    currentUser = ADMIN;
    const res = await subRoute.POST(req("/api/admin/seo/indexing/submissions", "POST", { urls: ["/blog/public", "/admin"] }));
    expect(res.status).toBe(201);
    const body = (await res.json()) as { result: { queued: { provider: string }[]; providersSkipped: { provider: string; why: string }[]; excluded: { reason: string }[] } };
    expect(body.result.queued.map((r) => r.provider)).toEqual(["indexnow"]); // Bing: no BING_WEBMASTER_API_KEY
    expect(body.result.excluded.map((e) => e.reason)).toEqual(["private"]);
    const explicit = await subRoute.POST(req("/api/admin/seo/indexing/submissions", "POST", { urls: ["/blog/public-two"], providers: ["bing"] }));
    expect(((await explicit.json()) as { result: { providersSkipped: { why: string }[] } }).result.providersSkipped[0]!.why).toMatch(/BING_WEBMASTER_API_KEY/);
    const id = String((await rows())[0]!.id);
    const ok = await subRoute.PATCH(req("/api/admin/seo/indexing/submissions", "PATCH", { ids: [id], action: "approve" }));
    expect(((await ok.json()) as { result: { approved: number } }).result.approved).toBe(1);
    expect(rowsOf(await db.execute(sql`select kind, payload from job where kind = 'seo_submit'`))).toMatchObject([{ kind: "seo_submit", payload: { kind: "indexing" } }]);
    expect((await settingsRoute.PUT(req("/api/admin/seo/indexing", "PUT", { routeAutoSubmissions: true }))).status).toBe(200);
    expect(await getProtectionSettings()).toEqual({ paused: false, routeAutoSubmissions: true });
    // The Bing adapter: the documented SubmitUrlBatch shape, and the key never comes back in a receipt detail.
    const seen: { url: string; body: string }[] = [];
    const adapter = bingAdapter({ apiKey: "s3cret-key", siteUrl: "https://jithendar.com", endpoint: "https://bing.test/SubmitUrlBatch", fetchImpl: (async (url: string, init: RequestInit) => (seen.push({ url, body: String(init.body) }), new Response("bad key s3cret-key", { status: 400 }))) as unknown as typeof fetch });
    const ans = await adapter.send(["https://jithendar.com/blog/public"]);
    expect(seen[0]!.url).toBe("https://bing.test/SubmitUrlBatch?apikey=s3cret-key");
    expect(JSON.parse(seen[0]!.body)).toEqual({ siteUrl: "https://jithendar.com", urlList: ["https://jithendar.com/blog/public"] });
    expect(ans).toEqual({ status: 400, retryAfterMs: null, detail: "bad key [redacted]" });
    expect(indexingConfig({}).bingConfigured).toBe(false);
  });
});

describe("today's automatic submissions (KAN-221)", () => {
  it("keep working as before by default, and wait for approval once the admin routes them through it", async () => {
    vi.stubEnv("SITE_URL", "https://jithendar.com");
    vi.stubEnv("INDEXNOW_KEY", "0123456789abcdef0123456789abcdef");
    resetIndexNowKeyCache();
    const target = (p: string) => ({ draftId: null, articleId: null, path: p, reason: "edit" as const });
    expect(await sub.queueIndexNowUrl(db, target("/blog/public"), { now: NOW })).toEqual(expect.any(String));
    expect(rowsOf(await db.execute(sql`select status from seo_search_submissions`))).toEqual([{ status: "queued" }]);
    expect(await rows()).toHaveLength(0);
    await saveProtectionSettings(WHO, { routeAutoSubmissions: true });
    expect(await sub.queueIndexNowUrl(db, target("/blog/public-two"), { now: NOW })).toBeNull();
    expect(await sub.queueIndexNowUrl(db, target("/admin/posts"), { now: NOW })).toBeNull();
    const log = rowsOf<{ url: string; status: string; error: string | null }>(await db.execute(sql`select url, status, error from seo_search_submissions order by requested_at, url`));
    expect(log.filter((l) => l.status === "skipped").map((l) => l.url).sort()).toEqual(["https://jithendar.com/admin/posts", "https://jithendar.com/blog/public-two"]);
    expect(log.find((l) => l.url.endsWith("/admin/posts"))!.error).toMatch(/private path/);
    expect((await rows()).map((r) => `${r.provider} ${r.path} ${r.status} ${r.requested_by}`)).toEqual(["indexnow /blog/public-two pending_approval seo-submit"]);
  });
});

// --- The indexing audit ------------------------------------------------------------------------------------------

const head = (o: { title: string; canonical?: string; ld?: string[] }) =>
  `<head><title>${o.title} — a title long enough</title><meta name="description" content="${"d".repeat(90)} ${o.title}"><meta name="viewport" content="width=device-width">${o.canonical ? `<link rel="canonical" href="${o.canonical}">` : ""}${(o.ld ?? []).map((l) => `<script type="application/ld+json">${l}</script>`).join("")}</head>`;
const page = (title: string, canonical: string, links: string[], ld: string[] = ['{"@context":"https://schema.org","@type":"WebPage"}']) =>
  `<html>${head({ title, canonical, ld })}<body><main><h1>${title}</h1>${links.map((l) => `<a href="${l}">x</a>`).join("")}</main></body></html>`;
const SITE: Record<string, { status?: number; html: string; type?: string; redirectTo?: string }> = {
  "/robots.txt": { type: "text/plain", html: "User-agent: *\nAllow: /\nDisallow: /admin\nSitemap: https://jithendar.com/sitemap.xml\n" },
  "/sitemap.xml": { type: "application/xml", html: `<urlset>${["/", "/blog/a", "/blog/b", "/blog/c", "/blog/d", "/blog/e", "/blog/bad-ld"].map((p) => `<url><loc>https://jithendar.com${p}</loc></url>`).join("")}<url><loc>https://other.example/x</loc></url></urlset>` },
  "/": { html: page("Home", "https://jithendar.com/", ["/blog/a", "/blog/b", "/blog/c", "/blog/d", "/blog/e", "/blog/bad-ld", "https://other.example/page", "/admin/posts"]) },
  "/blog/a": { html: page("A", "https://jithendar.com/blog/b", ["/", "/blog/missing"]) }, // A ⇄ B loop; broken link
  "/blog/b": { html: page("B", "https://jithendar.com/blog/a", ["/"]) },
  "/blog/c": { html: page("C", "https://jithendar.com/blog/d", ["/"]) }, // chain C → D → E
  "/blog/d": { html: page("D", "https://jithendar.com/blog/e", ["/"]) },
  "/blog/e": { html: page("E", "https://jithendar.com/blog/old", ["/", "/blog/old"]) }, // canonical at a redirect
  "/blog/old": { html: page("New", "https://jithendar.com/blog/new", ["/"]), redirectTo: "/blog/new" },
  "/blog/bad-ld": { html: page("Bad LD", "https://jithendar.com/blog/bad-ld", ["/"], ['{"@type":"Article", "headline": "x",}', '{"@type":"Article","headline":"no context"}', '{"@context":"https://schema.org","@graph":[{"@type":"Person"},{"name":"no type"}]}']) },
  "/blog/missing": { status: 404, html: "<html><head><title>Not found</title></head><body></body></html>" },
};
const requested: string[] = [];
const fakeFetch = async (url: string): Promise<FetchResult> => {
  requested.push(url);
  const u = new URL(url);
  const p = SITE[u.pathname];
  if (!p) return { url, finalUrl: url, status: 404, headers: { "content-type": "text/html" }, body: "", redirects: [], truncated: false };
  const finalUrl = p.redirectTo ? `https://jithendar.com${p.redirectTo}` : url;
  return { url, finalUrl, status: p.status ?? 200, headers: { "content-type": p.type ?? "text/html" }, body: p.html, redirects: p.redirectTo ? [{ from: url, to: finalUrl, status: 308 }] : [], truncated: false, elapsedMs: 10 };
};

describe("the indexing audit (KAN-221)", () => {
  it("reports seeded broken links, canonical loops, chains and redirects, and malformed structured data with the exact page and fix, on the authorised origin only at a bounded rate", async () => {
    requested.length = 0;
    const refused: string[] = [];
    const gaps: number[] = [];
    const r = await crawl(authorisedFetcher(fakeFetch, ORIGIN, refused), ORIGIN, { maxPages: 50, requestsPerSecond: 2, sleep: async (ms) => void gaps.push(ms) });
    expect(requested.every((u) => new URL(u).hostname === "jithendar.com")).toBe(true);
    expect(requested.some((u) => u.includes("/admin"))).toBe(false);
    expect(gaps.length).toBeGreaterThan(5);
    expect(gaps.every((g) => g === 500)).toBe(true); // 2 requests a second
    expect(refused).toEqual([]); // foreign URLs from the sitemap and links were never even asked for
    expect(await authorisedFetcher(fakeFetch, ORIGIN, refused)("https://other.example/x")).toMatchObject({ status: 0, error: expect.stringMatching(/authorised origin/) });
    expect(refused).toEqual(["https://other.example/x"]);

    const issues = [...r.issues, ...checkPages(r.pages, r.sitemapUrls, ORIGIN), ...indexingAuditIssues(r.pages, ORIGIN)];
    const report = auditReport(issues);
    const find = (check: string, page: string) => report.find((x) => x.check === check && x.page === page);
    expect(find("canonical_loop", "/blog/a")).toMatchObject({ severity: "error", problem: expect.stringContaining("/blog/a → /blog/b → /blog/a"), fix: expect.stringContaining("Canonical URL override") });
    expect(find("canonical_loop", "/blog/b")).toBeTruthy();
    expect(find("canonical_chain", "/blog/c")).toMatchObject({ problem: expect.stringContaining("/blog/c → /blog/d → /blog/e"), fix: expect.stringMatching(/Point the canonical of \/blog\/c straight at https:\/\/jithendar\.com\/blog\/new/) });
    expect(find("canonical_redirect", "/blog/e")).toMatchObject({ fix: expect.stringContaining("/blog/new") });
    expect(find("broken_link", "/blog/a")).toMatchObject({ problem: "Links to /blog/missing (HTTP 404).", fix: expect.stringContaining("replace or remove the link to /blog/missing"), fixHref: "/admin/redirects?from=%2Fblog%2Fmissing#add" });
    const ld = find("structured_data", "/blog/bad-ld")!;
    expect(ld.problem).toMatch(/block 1: not valid JSON/);
    expect(ld.problem).toContain('block 2: no "@context": "https://schema.org"');
    expect(ld.problem).toContain('block 3: 1 item(s) without "@type"');
    expect(ld.fix).toMatch(/block 1: make it valid JSON.*block 2: add "@context": "https:\/\/schema.org".*block 3: give every item a schema.org "@type"/);
    expect(report.some((x) => x.check === "sitemap_url" && x.url === "https://other.example/x")).toBe(true);
    // Healthy pages are not reported.
    expect(report.some((x) => x.page === "/" && x.check.startsWith("canonical"))).toBe(false);
    expect(canonicalFindings(new Map(), ORIGIN)).toEqual([]);
  });

  it("stores the findings with the weekly technical scan (crawl history) and reads them back as the report", async () => {
    const { saveSeoSettings, getSeoSettings } = await import("@/lib/seo-intel/settings");
    const { settingsInput } = await import("./seo-fixtures");
    await saveSeoSettings(settingsInput(), "admin");
    const ctx = { db, settings: await getSeoSettings(), stats: { apiRequests: 0, retries: 0 }, correlationId: "c", payload: { type: "technical_scan" as const, trigger: "manual" as const }, now: NOW, deps: { sleep: async () => {}, env: { SITE_URL: "https://jithendar.com" } }, heartbeat: async () => {} };
    expect((await runTechnicalScan(ctx, { fetcher: fakeFetch })).status).toBe("succeeded");
    const first = await latestIndexingAudit(db);
    expect(first!.rows.map((r) => `${r.check} ${r.page}`)).toEqual(expect.arrayContaining(["canonical_loop /blog/a", "canonical_loop /blog/b", "canonical_chain /blog/c", "structured_data /blog/bad-ld", "broken_link /blog/a"]));
    expect(first!.rows.find((r) => r.check === "broken_link")!.fixHref).toContain("/admin/redirects");
    await runTechnicalScan(ctx, { fetcher: fakeFetch });
    expect(rowsOf(await db.execute(sql`select count(*)::int as n from seo_technical_scans where status = 'succeeded'`))).toEqual([{ n: 2 }]);
  });
});

describe("Settings → IndexNow → Indexing protection (KAN-221)", () => {
  it("draws the queue, receipts apart from indexing, and the audit's pages and fixes, with no key", async () => {
    await snapshot().then((s) => q.requestSubmissions(db, WHO, { urls: ["/blog/public"], providers: ["indexnow"] }, { snapshot: s, env: ON, now: NOW, ready: READY }));
    const overview = await q.indexingOverview(db, ON, NOW);
    const html = renderToStaticMarkup(
      IndexingProtectionView({
        data: {
          settings: { paused: false, routeAutoSubmissions: false },
          pausedByEnv: false,
          sendingEnabled: true,
          providers: { indexnow: { configured: true, why: null, dailyQuota: 1000, usedLast24h: 0 }, bing: { configured: false, why: "Bing Webmaster is not configured (BING_WEBMASTER_API_KEY; requires manual configuration).", dailyQuota: 10, usedLast24h: 0 } },
          bingKeyName: "BING_WEBMASTER_API_KEY",
          overview,
          audit: { scanId: "s", finishedAt: NOW.toISOString(), pages: 9, rows: [{ page: "/blog/a", url: "https://jithendar.com/blog/a", check: "canonical_loop", severity: "error", problem: "Canonical loop: /blog/a → /blog/b → /blog/a.", fix: "Choose the one page to index.", fixHref: null }] },
          error: null,
        },
      }),
    );
    expect(html).toContain("Indexing protection: submissions (1 waiting for approval)");
    expect(html).toContain("/blog/public");
    expect(html).toContain("Approve");
    expect(html).toContain("not that the page is indexed");
    expect(html).toContain("BING_WEBMASTER_API_KEY; requires manual configuration");
    expect(html).toContain("Indexing audit: pages and fixes (1)");
    expect(html).toContain("Choose the one page to index.");
    expect(html).toContain("sent without approval, as before");
  });

  it("alerts on failing submissions and exhausted quotas, with runbooks in the decision", () => {
    const alerts = readFileSync(path.resolve("docs/seo/prometheus-alerts.yml"), "utf8");
    expect(alerts).toContain("alert: SeoIndexingSubmissionsFailing");
    expect(alerts).toContain("alert: SeoIndexingQuotaExhausted");
    const decision = readFileSync(path.resolve("docs/seo/decisions/D-426-indexing-protection.md"), "utf8");
    expect(decision).toMatch(/^### Runbook: submissions failing$/m);
    expect(decision).toMatch(/^### Runbook: quota exhausted$/m);
    expect(readFileSync(path.resolve("docs/seo/alerts-for-minikube-repo.yaml"), "utf8")).toContain("SeoIndexingQuotaExhausted");
  });
});
