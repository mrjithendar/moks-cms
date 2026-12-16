import { sql } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";

/**
 * Personal-data export and erasure (lib/privacy, D-139): the export holds everything the inventory says it does, an
 * erasure does to every table what the inventory says (comments anonymised, invoices and payments kept), the emailed
 * link is signed and expires, a recent sign-in is required, the audit log records requests without their data, and
 * the last admin can never be erased.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": "203.0.113.9", "user-agent": "vitest" }),
  cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {}, delete: () => {}, has: () => false }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw Object.assign(new Error(`REDIRECT ${url}`), { digest: `NEXT_REDIRECT;${url}` });
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  usePathname: () => "/",
}));

let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", async (orig) => {
  const signedIn = () => {
    if (!currentUser) throw new Error("REDIRECT /login");
    return currentUser;
  };
  return { ...(await orig<typeof import("@/lib/session")>()), getSessionUser: async () => currentUser, requireUser: async () => signedIn(), requireRole: async () => signedIn() };
});
vi.mock("@/lib/settings", () => ({
  getSettings: async () => ({ siteName: "Test Site", features: { comments: true, registration: true, contactForm: true, publicGuide: false }, discussion: { requireApproval: false, editWindowMinutes: 1440 } }),
}));

// Email is "configured" and every message is captured (no provider in tests).
const sent: { to: string; subject: string; text: string }[] = [];
let mailOn = true;
let mailWorks = true;
vi.mock("@/lib/mail", async (orig) => ({
  ...(await orig<typeof import("@/lib/mail")>()),
  mailConfigured: async () => mailOn,
  sendMail: async (to: string, subject: string, text: string) => {
    if (!mailWorks) return false;
    sent.push({ to, subject, text });
    return true;
  },
}));
// Ending sessions in Better Auth's secondary storage is covered by the users tests; here, only that it is asked for.
const ended: string[] = [];
vi.mock("@/lib/users", async (orig) => ({
  ...(await orig<typeof import("@/lib/users")>()),
  endSessions: async (id: string) => {
    ended.push(id);
  },
}));

const EVE = { id: "eve", email: "eve@example.com" };
const HOUR = 3_600_000;
const user = (id: string, email: string, role: SessionUser["role"], signedInAgoMs = 60_000): SessionUser => ({
  id,
  email,
  name: id,
  role,
  emailVerified: true,
  image: null,
  sessionCreatedAt: new Date(Date.now() - signedInAgoMs),
});
const ADMIN = () => user("admin", "admin@example.com", "admin");

let db: Db;
let postId: string;
let adminComment: string;
const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => rowsOf<T>(await db.execute(q));
const lib = () => import("@/lib/privacy/service");

/** A row tied to Eve in every table of the inventory (and a post of hers only with `withPost`). */
async function seedEve(opts: { withPost?: boolean } = {}) {
  const { id, email } = EVE;
  const x = (q: ReturnType<typeof sql>) => db.execute(q);
  await x(sql`insert into "user" (id, name, email, email_verified, role, bio) values (${id}, 'Eve Example', ${email}, true, 'user', 'Eve writes about Kubernetes')`);
  await x(sql`insert into account (id, account_id, provider_id, user_id, password) values ('acc-eve', ${id}, 'credential', ${id}, 'scrypt-password-hash')`);
  await x(sql`insert into session (id, expires_at, token, user_id, ip_address, user_agent) values ('sess-eve', now() + interval '1 day', 'session-token-secret', ${id}, '198.51.100.7', 'Firefox')`);
  await x(sql`insert into verification (id, identifier, value, expires_at) values ('ver-eve', 'reset-password:abc', ${id}, now() + interval '1 hour')`);
  await x(sql`insert into audit_log (actor_id, actor, action, target, ip) values (${id}, ${email}, 'auth.login', ${id}, '198.51.100.7')`);
  await x(sql`insert into audit_log (actor_id, actor, action, target, detail) values (null, ${email}, 'auth.login_failed', ${email}, ${JSON.stringify({ email, code: "INVALID" })}::jsonb)`);
  await x(sql`insert into audit_log (actor_id, actor, action, target, detail) values ('admin', 'admin@example.com', 'user.create', ${id}, ${JSON.stringify({ email, role: "user" })}::jsonb)`);
  await x(sql`insert into privacy_request (kind, status, user_id, email, email_hash, requested_by) values ('export', 'completed', ${id}, ${email}, 'h', 'self')`);
  await x(sql`insert into api_key (name, prefix, hash, scopes, user_id) values ('CI', 'mk_ab', 'api-key-sha256-secret', '{posts:read}', ${id})`);
  await x(sql`insert into seo_mcp_clients (client_id, client_name, redirect_uris) values ('client-1', 'Claude', '{}')`);
  await x(sql`insert into seo_mcp_grants (client_id, user_id, scopes, resource) values ('client-1', ${id}, '{site:read}', 'https://jithendar.com/mcp')`);
  await x(sql`insert into author_profile (user_id, slug, display_name) values (${id}, 'eve', 'Eve')`);
  await x(sql`insert into author_experience (author_id, statement, approved_by, approved_at, created_by) values (${id}, 'Ran Postgres on bare metal for Eve Co.', ${id}, now(), ${id})`);
  if (opts.withPost) {
    await x(sql`insert into post (collection, slug, title, description, category, content_type, author_id) values ('blog', 'eve-post', 'Eve''s post', 'd', 'kubernetes', 'tutorial', ${id})`);
  }
  await x(sql`insert into revision (entity, entity_id, version, reason, payload, author_id) values ('post', ${postId}, 1, 'save', '{}', ${id})`);
  await x(sql`insert into autosave (entity, entity_id, user_id, base_version, payload) values ('post', ${postId}, ${id}, 1, '{}')`);
  await x(sql`insert into preview (token, kind, payload, user_id, expires_at) values ('preview-token', 'post', '{}', ${id}, now() + interval '1 hour')`);
  const [mediaRow] = await rows<{ id: string }>(sql`insert into media (filename, content_type, storage_key, size_bytes, uploaded_by) values ('a.png', 'image/png', 'media-key-1', 1, ${id}) returning id`);
  await x(sql`insert into site_image (path, served_path, storage_key, content_type, size_bytes, source_bytes, source_sha256, width, height, uploaded_by) values ('/images/a.png', '/images/a.png', 'site-key-1', 'image/png', 1, 1, 'x', 1, 1, ${id})`);
  await x(sql`insert into image_generation (user_id, model, aspect_ratio, image_size, prompt_sha256, prompt_chars, status) values (${id}, 'm', '1:1', '1K', 'x', 1, 'succeeded')`);
  await x(sql`insert into media_generation_job (kind, user_id, prompt) values ('image', ${id}, 'a lighthouse')`);
  const [altRun] = await rows<{ id: string }>(sql`insert into media_alt_run (status, started_by) values ('done', ${id}) returning id`);
  await x(sql`insert into media_alt_suggestion (media_id, suggestion, status, source, run_id, model, created_by, decided_by) values (${mediaRow!.id}, 'A lighthouse at dusk', 'accepted', 'bulk', ${altRun!.id}, 'vision', ${id}, ${id})`);
  await x(sql`insert into seo_editorial_calendar (title, kind, owner_id, scheduled_by) values ('Plan', 'new', ${id}, ${id})`);
  // D-354: the append-only publishing record. Erasure may only replace who acted; its trigger refuses anything else.
  await x(sql`insert into seo_publication_audit (calendar_id, event, actor, actor_id, detail) values (gen_random_uuid(), 'approved', ${email}, ${id}, ${JSON.stringify({ source: "approve", note: `Approved by ${email}` })}::jsonb)`);
  await x(sql`insert into content_export (status, requested_by_id, requested_by) values ('completed', ${id}, ${email})`);
  const [draft] = await rows<{ id: string }>(sql`insert into seo_drafts (article_id, collection, base_version, base_snapshot, decided_by, decided_by_id) values (${postId}, 'blog', 1, '{}', ${email}, ${id}) returning id`);
  await x(sql`insert into seo_draft_approvals (draft_id, approved_by, approved_by_id, accepted_change_ids, expires_at) values (${draft!.id}, ${email}, ${id}, '{}', now() + interval '1 day')`);
  const [report] = await rows<{ id: string }>(sql`insert into seo_reports (period_type, period_start, period_end, payload, trigger, created_by, created_by_id) values ('weekly', '2026-11-01', '2026-11-07', '{}', 'manual', ${email}, ${id}) returning id`);
  await x(sql`insert into seo_report_deliveries (report_id, recipient) values (${report!.id}, ${email})`);
  await x(sql`insert into comment (post_id, user_id, body, status, client_key) values (${postId}, ${id}, 'Hello from Eve', 'approved', 'eve-key')`);
  await x(sql`insert into comment_like (comment_id, user_id) values (${adminComment}, ${id})`);
  await x(sql`insert into comment_report (comment_id, user_id, reason) values (${adminComment}, ${id}, 'spam')`);
  await x(sql`insert into contact_message (name, email, subject, message) values ('Eve', ${email}, 'Hi', 'A private message')`);
  await x(sql`insert into cal_booking (uid, status, title, attendee_name, attendee_email, attendee_time_zone, notes, location) values ('cal-1', 'booked', 'Call with Eve', 'Eve', ${email}, 'Europe/Berlin', 'about my startup', '+49 30 1234')`);
  await x(sql`insert into hire_payment (order_id, minutes, amount, currency, name, email, status) values ('order_1', 30, 500000, 'INR', 'Eve', ${email}, 'paid')`);
  await x(sql`insert into invoice (token, client_name, client_email, currency, number, status, total) values ('inv-token', 'Eve', ${email}, 'INR', 'INV-2026-0001', 'sent', 118000)`);
  const [problem] = await rows<{ id: string }>(sql`insert into practice_problem (slug, title, difficulty) values ('two-sum', 'Two sum', 'easy') returning id`);
  const pid = problem!.id;
  await x(sql`insert into practice_profile (user_id) values (${id})`);
  await x(sql`insert into practice_progress (user_id, problem_id, draft_code) values (${id}, ${pid}, 'def f(): pass')`);
  await x(sql`insert into practice_skill (user_id, topic) values (${id}, 'arrays')`);
  await x(sql`insert into practice_session (user_id, mode, config) values (${id}, 'guided', '{}')`);
  await x(sql`insert into practice_submission (user_id, problem_id, problem_version, kind, idempotency_key, code, code_sha256, runtime) values (${id}, ${pid}, 1, 'run', 'k1', 'print(1)', 'x', 'python')`);
  await x(sql`insert into practice_bookmark (user_id, problem_id) values (${id}, ${pid})`);
  await x(sql`insert into practice_note (user_id, problem_id, body) values (${id}, ${pid}, 'my note')`);
  await x(sql`insert into practice_achievement (user_id, badge) values (${id}, 'first-solve')`);
  await x(sql`insert into practice_activity_event (user_id, type) values (${id}, 'run')`);
  await x(sql`insert into practice_ai_usage (user_id, feature, provider, model, prompt_version, status, request_id) values (${id}, 'hint', 'litellm', 'm', 'v1', 'ok', 'r1')`);
}

beforeEach(async () => {
  db = await freshDb();
  currentUser = null;
  sent.length = 0;
  ended.length = 0;
  mailOn = true;
  mailWorks = true;
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", emailVerified: true, role: "admin" });
  const [p] = await db
    .insert(schema.post)
    .values({ collection: "blog", slug: "post-a", title: "Post A", description: "A description long enough.", category: "kubernetes", contentType: "tutorial", authorId: "admin", status: "published", publishedAt: new Date("2026-10-20T03:30:00Z") })
    .returning({ id: schema.post.id });
  postId = p!.id;
  const [c] = await db.insert(schema.comment).values({ postId, userId: "admin", body: "First!", status: "approved" }).returning({ id: schema.comment.id });
  adminComment = c!.id;
});
afterEach(() => setDbForTests(undefined));

describe("export", () => {
  it("holds every exported part of the inventory, and no secrets", async () => {
    await seedEve({ withPost: true });
    const { INVENTORY } = await import("@/lib/privacy/inventory");
    const { collectPersonalData, exportedAt } = await lib();
    const data = await collectPersonalData({ userId: EVE.id, email: EVE.email });
    const empty = INVENTORY.filter((e) => e.exported).filter((e) => {
      const v = exportedAt(data, e.exported!);
      return Array.isArray(v) ? v.length === 0 : !v;
    });
    expect(empty.map((e) => `${e.table} → ${e.exported}`), "inventory parts the export left empty").toEqual([]);
    const json = JSON.stringify(data);
    expect(json).toContain("Hello from Eve");
    expect(json).toContain("INV-2026-0001");
    expect(json).toContain("my note");
    for (const secret of ["scrypt-password-hash", "session-token-secret", "api-key-sha256-secret", "inv-token", "preview-token"]) expect(json, secret).not.toContain(secret);
    expect(data.about.join(" ")).toContain("Ask the Blog");
  });

  it("finds records by email address for someone without an account", async () => {
    await db.execute(sql`insert into contact_message (name, email, subject, message) values ('Guest', 'Guest@Example.com', 'Hi', 'Hello')`);
    const { collectPersonalData, subjectFor } = await lib();
    const { subject, user: u } = await subjectFor(" guest@example.COM ");
    expect(u).toBeNull();
    const data = await collectPersonalData(subject);
    expect(data.account).toBeNull();
    expect(data.messages).toHaveLength(1);
    expect(data.practice).toBeNull();
  });

  it("is downloaded, not stored: the request row and the audit entry hold counts only", async () => {
    await seedEve();
    currentUser = user(EVE.id, EVE.email, "user");
    const { POST } = await import("@/app/api/account/export/route");
    const req = (origin?: string) => new Request("https://jithendar.com/api/account/export", { method: "POST", headers: { host: "jithendar.com", ...(origin ? { origin } : {}) } });
    expect((await POST(req())).status).toBe(403);
    expect((await POST(req("https://evil.example"))).status).toBe(403);
    const res = await POST(req("https://jithendar.com"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="personal-data-\d{4}-\d{2}-\d{2}\.json"$/);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const body = (await res.json()) as { comments: { body: string }[] };
    expect(body.comments[0]!.body).toBe("Hello from Eve");

    const [request] = await rows<{ kind: string; status: string; result: Record<string, unknown> }>(sql`select kind, status, result from privacy_request where requested_by = 'self' and kind = 'export' and email_hash <> 'h'`);
    expect(request).toMatchObject({ kind: "export", status: "completed" });
    const [entry] = await rows<{ actor_id: string; detail: Record<string, unknown> }>(sql`select actor_id, detail from audit_log where action = 'privacy.export'`);
    expect(entry!.actor_id).toBe(EVE.id);
    for (const stored of [JSON.stringify(request!.result), JSON.stringify(entry!.detail)]) {
      expect(stored).not.toContain("Hello from Eve");
      expect(stored).not.toContain("A private message");
      expect(stored).not.toContain(EVE.email);
    }
    expect((entry!.detail.counts as Record<string, number>).comments).toBe(1);
  });

  it("lets an admin export by email address, never a demo account or a reader", async () => {
    await seedEve();
    const { POST } = await import("@/app/api/admin/privacy/export/route");
    const req = () => new Request("https://jithendar.com/api/admin/privacy/export", { method: "POST", headers: { host: "jithendar.com", origin: "https://jithendar.com", "content-type": "application/json" }, body: JSON.stringify({ email: "EVE@example.com" }) });
    currentUser = { ...user("demo", "demo@example.com", "demo"), demo: true };
    expect((await POST(req())).status).toBe(403);
    currentUser = user("reader", "reader@example.com", "user");
    expect((await POST(req())).status).toBe(403);
    currentUser = ADMIN();
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(((await res.json()) as { subject: { accountId: string } }).subject.accountId).toBe(EVE.id);
    const [entry] = await rows<{ actor: string; target: string }>(sql`select actor, target from audit_log where action = 'privacy.export'`);
    expect(entry!.actor).toBe("admin@example.com");
    expect(entry!.target).toMatch(/^privacy_request:/);
    const nothing = new Request("https://jithendar.com/api/admin/privacy/export", { method: "POST", headers: { host: "jithendar.com", origin: "https://jithendar.com" }, body: JSON.stringify({ email: "nobody@example.com" }) });
    expect((await POST(nothing)).status).toBe(404);
  });
});

describe("erasure", () => {
  /** Every row that mentions Eve's address, anywhere in the database (text, json and array columns). */
  async function tablesMentioning(value: string): Promise<string[]> {
    const { readCatalog } = await import("@/lib/backup/catalog");
    const found: string[] = [];
    for (const t of await readCatalog(db)) {
      for (const c of t.columns) {
        if (!/^(text|jsonb|json|text\[\])$/.test(c.type)) continue;
        const [{ n } = { n: 0 }] = await rows<{ n: number }>(sql`select count(*)::int as n from ${sql.identifier(t.name)} where ${sql.identifier(c.name)}::text ilike ${`%${value}%`}`);
        if (n > 0) found.push(`${t.name}.${c.name}`);
      }
    }
    return found;
  }

  it("does to every table what the inventory says: erased, anonymised or kept", async () => {
    await seedEve();
    const { INVENTORY } = await import("@/lib/privacy/inventory");
    const count = async (table: string) => (await rows<{ n: number }>(sql`select count(*)::int as n from ${sql.identifier(table)}`))[0]!.n;
    const before = Object.fromEntries(await Promise.all(INVENTORY.map(async (e) => [e.table, await count(e.table)] as const)));

    const { adminErase } = await lib();
    const outcome = await adminErase(ADMIN(), EVE.email, "Eve@Example.com");
    expect(outcome.account).toBe(true);
    expect(ended).toEqual([EVE.id]);

    const wrong: string[] = [];
    for (const e of INVENTORY) {
      const linked = async () => {
        let n = 0;
        for (const c of e.columns) n += (await rows<{ n: number }>(sql`select count(*)::int as n from ${sql.identifier(e.table)} where ${sql.identifier(c)}::text = ${EVE.id} or lower(${sql.identifier(c)}::text) = ${EVE.email}`))[0]!.n;
        return n;
      };
      const after = await count(e.table);
      if (e.erasure === "erased" && (await linked()) > 0) wrong.push(`${e.table}: still has Eve's rows`);
      if (e.erasure === "anonymised") {
        if (after < before[e.table]!) wrong.push(`${e.table}: rows were deleted (${before[e.table]} → ${after})`);
        if ((await linked()) > 0) wrong.push(`${e.table}: rows still point at Eve`);
      }
      if (e.erasure === "kept" && after < before[e.table]!) wrong.push(`${e.table}: rows were deleted`);
    }
    expect(wrong).toEqual([]);

    // Her address remains only in the tax records kept on purpose.
    expect((await tablesMentioning(EVE.email)).sort()).toEqual(["hire_payment.email", "invoice.client_email"]);
    expect(await tablesMentioning("Eve Example")).toEqual([]);
    expect(outcome.kept.map((k) => k.kind).sort()).toEqual(["invoice", "payment"]);
    expect(outcome.kept.find((k) => k.kind === "invoice")!.label).toContain("INV-2026-0001");
  });

  it("anonymises comments (threads stay readable) and keeps invoices and payments", async () => {
    await seedEve();
    const { adminErase } = await lib();
    await adminErase(ADMIN(), EVE.email, EVE.email);
    const [c] = await rows<{ user_id: string | null; body: string; client_key: string | null }>(sql`select user_id, body, client_key from comment where body = 'Hello from Eve'`);
    expect(c).toEqual({ user_id: null, body: "Hello from Eve", client_key: null });
    const { listComments, moderationQueue } = await import("@/lib/comments");
    const page = await listComments(postId, null);
    const eve = page.threads.find((t) => t.html.includes("Hello from Eve"))!;
    expect(eve.author).toEqual({ name: "Former member", image: null, badge: null });
    expect(eve.mine).toBe(false);
    const queue = await moderationQueue({ id: "admin", role: "admin", label: "admin@example.com" }, "all");
    expect(queue.find((q) => q.body === "Hello from Eve")).toMatchObject({ author: "Former member", email: null });
    // Likes on others' comments are gone; the admin's comment is untouched.
    expect(page.threads.find((t) => t.id === adminComment)!.likes).toBe(0);
    expect((await rows(sql`select 1 from invoice where client_email = ${EVE.email} and number = 'INV-2026-0001'`)).length).toBe(1);
    expect((await rows(sql`select 1 from hire_payment where email = ${EVE.email}`)).length).toBe(1);
    const [booking] = await rows<Record<string, unknown>>(sql`select attendee_name, attendee_email, notes, location, start_time from cal_booking where uid = 'cal-1'`);
    expect(booking).toMatchObject({ attendee_name: null, attendee_email: null, notes: null, location: null });
    // The person is told what was kept.
    const done = sent.find((m) => m.to === EVE.email)!;
    expect(done.subject).toContain("deleted");
    expect(done.text).toContain("INV-2026-0001");
  });

  it("records the request and its completion in the audit log, without the person's data", async () => {
    await seedEve();
    const { adminErase } = await lib();
    const outcome = await adminErase(ADMIN(), EVE.email, EVE.email);
    const entries = await rows<{ action: string; actor: string; target: string; detail: unknown }>(sql`select action, actor, target, detail from audit_log where action like 'privacy.%' order by created_at`);
    expect(entries.map((e) => e.action).sort()).toEqual(["privacy.erase_completed", "privacy.erase_requested"]);
    for (const e of entries) {
      expect(e.target).toBe(`privacy_request:${outcome.requestId}`);
      expect(JSON.stringify(e.detail)).not.toMatch(/eve@example\.com|Hello from Eve|INV-2026|Eve Example/i);
    }
    const [req] = await rows<{ status: string; email: string | null; email_hash: string; user_id: string }>(sql`select status, email, email_hash, user_id from privacy_request where id = ${outcome.requestId}`);
    expect(req).toMatchObject({ status: "completed", email: null, user_id: EVE.id });
    const { emailHash } = await import("@/lib/privacy/tokens");
    expect(req!.email_hash).toBe(emailHash(EVE.email));
    // The admin's list shows it without the address, and a later lookup knows the address was erased.
    const { listPrivacyRequests, erasurePlan } = await lib();
    const list = await listPrivacyRequests();
    expect(list[0]).toMatchObject({ kind: "erase", status: "completed", person: "Erased (address removed)", backAfterRestore: false });
    expect((await erasurePlan({ userId: null, email: EVE.email }, { self: false })).previousErasures).toHaveLength(1);
  });

  it("flags an erased account that a restored backup brought back", async () => {
    await seedEve();
    const { adminErase, listPrivacyRequests } = await lib();
    await adminErase(ADMIN(), EVE.email, EVE.email);
    // What a restore of an older backup does: the account is added again under its id.
    await db.insert(schema.user).values({ id: EVE.id, name: "Eve Example", email: EVE.email, emailVerified: true, role: "user" });
    expect((await listPrivacyRequests())[0]).toMatchObject({ kind: "erase", backAfterRestore: true, person: EVE.email });
  });

  it("refuses an account that still owns posts, and the admin's own account", async () => {
    await seedEve({ withPost: true });
    const { adminErase } = await lib();
    await expect(adminErase(ADMIN(), EVE.email, EVE.email)).rejects.toThrow(/wrote 1 post/);
    await expect(adminErase(ADMIN(), "admin@example.com", "admin@example.com")).rejects.toThrow(/your own account/);
    expect((await rows(sql`select 1 from "user" where id = ${EVE.id}`)).length).toBe(1);
    const [failed] = await rows<{ status: string }>(sql`select status from privacy_request where kind = 'erase' order by created_at limit 1`);
    expect(failed).toBeUndefined(); // refused before a request was recorded
  });

  it("asks an admin for a recent sign-in and the address typed again", async () => {
    await seedEve();
    const { adminErase, ADMIN_SIGN_IN_AGAIN } = await lib();
    const stale = user("admin", "admin@example.com", "admin", 2 * HOUR);
    await expect(adminErase(stale, EVE.email, EVE.email)).rejects.toThrow(ADMIN_SIGN_IN_AGAIN);
    await expect(adminErase(ADMIN(), EVE.email, "someone@example.com")).rejects.toThrow(/Type the email address/);
    await expect(adminErase({ ...ADMIN(), demo: true }, EVE.email, EVE.email)).rejects.toThrow(/Only admins/);
    expect((await rows(sql`select 1 from "user" where id = ${EVE.id}`)).length).toBe(1);
  });
});

describe("erasure by the person, confirmed by email", () => {
  const linkIn = (text: string) => new URL(/https?:\/\/\S+\/account\/delete\?token=\S+/.exec(text)![0]).searchParams.get("token")!;

  it("needs a sign-in from the last hour", async () => {
    await seedEve();
    const { requestErasure, SIGN_IN_AGAIN } = await lib();
    await expect(requestErasure(user(EVE.id, EVE.email, "user", 2 * HOUR))).rejects.toThrow(SIGN_IN_AGAIN);
    expect(sent).toEqual([]);
    expect(await rows(sql`select 1 from privacy_request where kind = 'erase'`)).toEqual([]);
    currentUser = user(EVE.id, EVE.email, "user", 2 * HOUR);
    const { requestAccountDeletionAction } = await import("@/app/account/actions");
    expect(await requestAccountDeletionAction()).toMatchObject({ ok: false, code: "SESSION_NOT_FRESH" });
  });

  it("says so when email cannot be sent, and does not pretend", async () => {
    await seedEve();
    const { requestErasure, MAIL_OFF } = await lib();
    mailOn = false;
    await expect(requestErasure(user(EVE.id, EVE.email, "user"))).rejects.toThrow(MAIL_OFF);
    expect(await rows(sql`select 1 from privacy_request where kind = 'erase'`)).toEqual([]);
    mailOn = true;
    mailWorks = false;
    await expect(requestErasure(user(EVE.id, EVE.email, "user"))).rejects.toThrow(/could not be sent, so nothing was deleted/);
    const [r] = await rows<{ status: string }>(sql`select status from privacy_request where kind = 'erase'`);
    expect(r!.status).toBe("failed");
    const [a] = await rows<{ detail: { emailSent: boolean }; severity: string }>(sql`select detail, severity from audit_log where action = 'privacy.erase_requested'`);
    expect(a).toMatchObject({ detail: { emailSent: false }, severity: "warning" });
    expect((await rows(sql`select 1 from "user" where id = ${EVE.id}`)).length).toBe(1);
  });

  it("deletes only after the signed link is opened and confirmed, once", async () => {
    await seedEve();
    const { requestErasure, checkErasureLink } = await lib();
    const { expiresAt } = await requestErasure(user(EVE.id, EVE.email, "user"));
    expect(expiresAt.getTime() - Date.now()).toBeGreaterThan(23 * HOUR);
    const mail = sent.find((m) => m.to === EVE.email)!;
    expect(mail.subject).toBe("Confirm deleting your Test Site account");
    expect(mail.text).toContain("Kept for tax and legal reasons");
    const token = linkIn(mail.text);
    // Opening the page changes nothing.
    const check = await checkErasureLink(token);
    expect(check).toMatchObject({ ok: true, plan: { email: EVE.email, blockers: [] } });
    expect((await rows(sql`select 1 from "user" where id = ${EVE.id}`)).length).toBe(1);

    currentUser = user(EVE.id, EVE.email, "user");
    const { confirmAccountDeletionAction } = await import("@/app/account/actions");
    await expect(confirmAccountDeletionAction(token)).rejects.toThrow(/REDIRECT \/account\/delete\?done=[0-9a-f-]{36}/);
    expect((await rows(sql`select 1 from "user" where id = ${EVE.id}`)).length).toBe(0);
    const [done] = await rows<{ actor: string; actor_id: string | null }>(sql`select actor, actor_id from audit_log where action = 'privacy.erase_completed'`);
    expect(done).toEqual({ actor: "erased user", actor_id: null });
    // The link works once.
    expect(await checkErasureLink(token)).toEqual({ ok: false, reason: "used" });
    expect(await confirmAccountDeletionAction(token)).toMatchObject({ ok: false, error: "This account has already been deleted." });
  });

  it("refuses an expired, altered or replaced link", async () => {
    await seedEve();
    const { requestErasure, checkErasureLink, confirmErasureLink } = await lib();
    await requestErasure(user(EVE.id, EVE.email, "user"));
    const first = linkIn(sent.at(-1)!.text);
    expect(await checkErasureLink(first, new Date(Date.now() + 25 * HOUR))).toEqual({ ok: false, reason: "expired" });
    await expect(confirmErasureLink(first, new Date(Date.now() + 25 * HOUR))).rejects.toThrow(/expired/);
    const [id, exp, sig] = first.split(".") as [string, string, string];
    expect(await checkErasureLink(`${id}.${Number(exp) + 3600}.${sig}`)).toEqual({ ok: false, reason: "invalid" });
    expect(await checkErasureLink(`${id}.${exp}.${sig.slice(0, -1)}${sig.endsWith("A") ? "B" : "A"}`)).toEqual({ ok: false, reason: "invalid" });
    expect(await checkErasureLink("not-a-token")).toEqual({ ok: false, reason: "invalid" });
    // A new request replaces the old link.
    await requestErasure(user(EVE.id, EVE.email, "user"));
    expect(await checkErasureLink(first)).toEqual({ ok: false, reason: "replaced" });
    expect((await checkErasureLink(linkIn(sent.at(-1)!.text))).ok).toBe(true);
    expect((await rows(sql`select 1 from "user" where id = ${EVE.id}`)).length).toBe(1);
  });
});

describe("the last admin", () => {
  it("can never be erased: not by its own request, not by a link confirmed after the other admin left", async () => {
    const { requestErasure, confirmErasureLink } = await lib();
    // The only admin cannot even ask.
    await expect(requestErasure(ADMIN())).rejects.toThrow(/only admin account/);
    expect(sent).toEqual([]);
    // With two admins the request goes out; the other admin is demoted before the link is confirmed.
    await db.insert(schema.user).values({ id: "admin2", name: "Second", email: "second@example.com", emailVerified: true, role: "admin" });
    await requestErasure(user("admin2", "second@example.com", "admin"));
    const token = new URL(/https?:\/\/\S+\/account\/delete\?token=\S+/.exec(sent.at(-1)!.text)![0]).searchParams.get("token")!;
    await db.execute(sql`update "user" set role = 'user' where id = 'admin'`);
    await expect(confirmErasureLink(token)).rejects.toThrow(/only admin account/);
    expect((await rows(sql`select 1 from "user" where id = 'admin2'`)).length).toBe(1);
  });
});

describe("pages", () => {
  const settingsPage = async () => {
    const { default: Page } = await import("@/app/account/settings/page");
    return renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
  };

  it("Account settings offers the download, and the deletion only with a recent sign-in and working email", async () => {
    await seedEve();
    currentUser = user(EVE.id, EVE.email, "user");
    let html = await settingsPage();
    expect(html).toContain("Download my data (JSON)");
    expect(html).toContain("Email me a link to delete my account");
    expect(html).toContain("Kept for tax and legal reasons: Invoice INV-2026-0001");
    mailOn = false;
    html = await settingsPage();
    expect(html).not.toContain("Email me a link to delete my account");
    expect(html).toContain("cannot send email at the moment");
    mailOn = true;
    currentUser = user(EVE.id, EVE.email, "user", 2 * HOUR);
    html = await settingsPage();
    expect(html).not.toContain("Email me a link to delete my account");
    expect(html).toContain("/login?reauth=1&amp;next=%2Faccount%2Fsettings");
  });

  it("the link's page shows what happens and deletes nothing; a bad link says why", async () => {
    await seedEve();
    const { requestErasure } = await lib();
    await requestErasure(user(EVE.id, EVE.email, "user"));
    const token = new URL(/https?:\/\/\S+\/account\/delete\?token=\S+/.exec(sent.at(-1)!.text)![0]).searchParams.get("token")!;
    const { default: Page } = await import("@/app/account/delete/page");
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ token }) }));
    expect(html).toContain("Delete my account");
    expect(html).toContain("INV-2026-0001");
    expect(html).toContain("Former member");
    expect((await rows(sql`select 1 from "user" where id = ${EVE.id}`)).length).toBe(1);
    const bad = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ token: "nope" }) }));
    expect(bad).toContain("This link is not valid");
    expect(bad).not.toContain("Delete my account</button>");
  });

  it("Privacy requests lists requests and offers both tools", async () => {
    await seedEve();
    const { adminErase } = await lib();
    await adminErase(ADMIN(), EVE.email, EVE.email);
    currentUser = ADMIN();
    const { default: Page } = await import("@/app/admin/privacy/page");
    const html = renderToStaticMarkup(await Page());
    expect(html).toContain("Export a person&#x27;s data");
    expect(html).toContain("Erase a person&#x27;s data");
    expect(html).toContain("Erased (address removed)");
    expect(html).toContain("account deleted");
    expect(html).not.toContain(EVE.email);
  });
});
