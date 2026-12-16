import fs from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
// KAN-120: improve_calendar_item goes through the Calendar button's improveCalendarDraft; the agent is not running here.
const improveCalls: { id: string; actor: { id: string | null; label: string }; instructions: string | null }[] = [];
vi.mock("@/lib/seo-agent/orchestrate", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  improveCalendarDraft: async (id: string, actor: { id: string | null; label: string }, instructions: string | null) => {
    improveCalls.push({ id, actor, instructions });
    return { orchestrator: "crewai", draftId: "22222222-2222-4222-8222-222222222222", runId: "run-1", flow: "content_research_agent_flow", unscheduled: false };
  },
}));

const { handleCallback } = await import("@/lib/seo-agent/internal-server");
const mcp = await import("@/lib/seo-agent/callbacks-mcp");
const cal = await import("@/lib/seo-intel/calendar");

/**
 * The admin MCP server's content, CMS and user areas as the web app serves them (D-210, KAN-37;
 * src/lib/seo-agent/callbacks-mcp.ts; the tools are in seo-agent/app/mcp/site_tools.py, tested in test_mcp.py).
 * What matters: the web app checks the grant itself (scope, admin, revoked), live posts and stale versions are refused,
 * secrets never leave, users come back without email addresses, and the file cannot reach publishing or deleting.
 */
const CB = "c".repeat(40);
const env = { ...process.env };
let db: Db;
let grant: string;
const ALL = ["seo:read", "content:read", "content:write", "cms:read", "cms:write", "users:read"];
const cb = (method: string, p: string, body?: unknown, g: string | null = grant) =>
  handleCallback(method, `/internal/seo-agent${p}`, `Bearer ${CB}`, body, { ...process.env, SEO_AGENT_CALLBACK_TOKEN: CB }, g ? { "x-mcp-grant": g } : {});

async function newGrant(scopes: string[], userId = "admin") {
  await db.execute(sql`insert into seo_mcp_clients (client_id, client_name, redirect_uris) values (${`c-${scopes.length}-${userId}`}, 'Claude', ${"{https://claude.ai/cb}"}::text[]) on conflict do nothing`);
  const [g] = rowsOf<{ id: string }>(
    await db.execute(sql`insert into seo_mcp_grants (client_id, user_id, scopes, resource) values (${`c-${scopes.length}-${userId}`}, ${userId}, ${`{${scopes.join(",")}}`}::text[], 'https://jithendar.com/mcp/admin') returning id`),
  );
  return g!.id;
}

async function post(status: string, slug: string, publishedAt: Date | null = null) {
  const [p] = await db
    .insert(schema.post)
    .values({ collection: "blog", slug, title: `Post ${slug}`, description: "An excerpt that is long enough to describe this post to readers in a listing.", body: "## Hello\n\nBody text.", category: "kubernetes", tags: ["kubernetes"], contentType: "tutorial", status, publishedAt, authorId: "admin" })
    .returning();
  return p!;
}

beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values([
    { id: "admin", name: "Admin Person", email: "admin@example.com", role: "admin" },
    { id: "author", name: "writer@private-mail.net", email: "writer@private-mail.net", role: "author" },
  ]);
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
  Object.assign(process.env, { SEO_AGENT_CALLBACK_TOKEN: CB, SITE_URL: "https://jithendar.com" });
  grant = await newGrant(ALL);
});
afterEach(() => {
  process.env = { ...env };
});

describe("the grant is checked by the web app, not taken from the agent", () => {
  it("needs the callback token, a grant, the scope, an admin and a grant not revoked", async () => {
    expect((await handleCallback("GET", "/internal/seo-agent/mcp-users", undefined, undefined, { SEO_AGENT_CALLBACK_TOKEN: CB }, { "x-mcp-grant": grant })).status).toBe(401);
    expect((await cb("GET", "/mcp-users", undefined, null)).status).toBe(403);
    expect((await cb("GET", "/mcp-users", undefined, "11111111-1111-4111-8111-111111111111")).status).toBe(403);
    const readOnly = await newGrant(["seo:read", "content:read"]);
    const r = await cb("GET", "/mcp-users", undefined, readOnly);
    expect(r).toMatchObject({ status: 403, body: { code: "insufficient_scope" } });
    const p = await post("draft", "a-draft");
    expect((await cb("POST", `/mcp-content/posts/${p.id}/metadata`, { version: 1, title: "A new title here" }, readOnly)).status).toBe(403);
    expect((await cb("GET", "/mcp-content/posts", undefined, readOnly)).status).toBe(200);
    await db.execute(sql`update seo_mcp_grants set revoked_at = now() where id = ${grant}`);
    expect((await cb("GET", "/mcp-content/posts")).status).toBe(403);
    const authorGrant = await newGrant(ALL, "author");
    expect((await cb("GET", "/mcp-content/posts", undefined, authorGrant)).status).toBe(403);
  });
});

describe("content", () => {
  it("lists and reads posts with flags (resolved ones too) and admin_url", async () => {
    const d = await post("draft", "a-draft");
    await post("published", "a-live-post", new Date("2026-01-01T00:00:00Z"));
    const list = (await cb("GET", "/mcp-content/posts?type=blog&limit=10")).body as { posts: { id: string; editable_over_mcp: boolean; status: string }[] };
    expect(list.posts.map((p) => [p.status, p.editable_over_mcp]).sort()).toEqual([["draft", true], ["published", false]]);
    expect((await cb("GET", "/mcp-content/posts?status=gone")).status).toBe(400);
    const item = (await cal.createItemWithMeta({ title: "A calendar item for the draft" }, { source: "manual", brief: {} }))!;
    await db.execute(sql`insert into seo_drafts (article_id, collection, status, base_version, base_snapshot, kind, calendar_id, flags)
      values (${d.id}, 'blog', 'superseded', 1, '{}'::jsonb, 'new_article', ${item}, ${JSON.stringify([{ severity: "error", message: "Unsourced claim about pods" }, { severity: "error", message: "Old one", resolved: { by: "admin", label: "Admin", at: "2026-12-01T00:00:00Z" } }])}::jsonb)`);
    const got = (await cb("GET", "/mcp-content/post?path=/blog/a-draft")).body as { id: string; version: number; body: string; admin_url: string; draft: { flags: { message: string; resolved?: unknown }[] }; not_editable_because: string | null };
    expect(got).toMatchObject({ id: d.id, version: 1, body: "## Hello\n\nBody text.", admin_url: `https://jithendar.com/admin/posts/${d.id}`, not_editable_because: null });
    expect(got.draft.flags).toHaveLength(2);
    expect(got.draft.flags[1]!.resolved).toEqual({ label: "Admin", at: "2026-12-01T00:00:00Z" });
    expect((await cb("GET", "/mcp-content/post?path=/blog/nope")).status).toBe(404);
  });

  it("changes a draft's metadata at the version read, with a revision and an audit entry in the admin's name", async () => {
    const d = await post("draft", "a-draft");
    const r = await cb("POST", `/mcp-content/posts/${d.id}/metadata`, { version: 1, title: "A better title for the post", seoDescription: "Search text.", tags: ["kubernetes", "ingress"] });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ updated: true, changed: ["seoDescription", "tags", "title"], version: 2, admin_url: `https://jithendar.com/admin/posts/${d.id}` });
    const [row] = await db.select().from(schema.post).where(sql`id = ${d.id}`);
    expect(row).toMatchObject({ title: "A better title for the post", seoDescription: "Search text.", tags: ["kubernetes", "ingress"], status: "draft", version: 2 });
    const stale = await cb("POST", `/mcp-content/posts/${d.id}/metadata`, { version: 1, title: "Another title for it" });
    expect(stale).toMatchObject({ status: 409, body: { code: "version_conflict" } });
    for (const body of [{ version: 2 }, { version: 2, status: "published" }, { version: 2, body: "x" }, { version: 2, publishedAt: "2027-01-01T00:00:00Z" }, { title: "No version given" }]) {
      expect((await cb("POST", `/mcp-content/posts/${d.id}/metadata`, body)).status, JSON.stringify(body)).toBe(400);
    }
    const audit = (await db.select().from(schema.auditLog)).filter((a) => a.action === "post.update");
    expect(audit).toHaveLength(1);
    expect(audit[0]!.actor).toContain("via MCP");
    expect(audit[0]!.actorId).toBe("admin");
  });

  it("refuses live posts: published, archived, trashed and scheduled-and-due; a post scheduled for later is fine", async () => {
    const live = await post("published", "live", new Date("2026-01-01T00:00:00Z"));
    const archived = await post("archived", "old", new Date("2026-01-01T00:00:00Z"));
    const due = await post("scheduled", "due", new Date(Date.now() - 60_000));
    const later = await post("scheduled", "later", new Date(Date.now() + 7 * 86_400_000));
    for (const p of [live, archived, due]) {
      const r = await cb("POST", `/mcp-content/posts/${p.id}/metadata`, { version: 1, title: "Changed over MCP here" });
      expect(r, p.slug).toMatchObject({ status: 409, body: { code: "live" } });
      expect((await cb("POST", `/mcp-content/posts/${p.id}/draft-flags`, { version: 1, incomplete: true })).status).toBe(409);
    }
    const [unchanged] = await db.select().from(schema.post).where(sql`id = ${live.id}`);
    expect(unchanged).toMatchObject({ title: "Post live", version: 1 });
    expect((await cb("POST", `/mcp-content/posts/${later.id}/metadata`, { version: 1, focusKeyphrase: "kubernetes ingress" })).status).toBe(200);
    const trashed = await post("draft", "trashed");
    await db.execute(sql`update post set deleted_at = now() where id = ${trashed.id}`);
    expect((await cb("POST", `/mcp-content/posts/${trashed.id}/metadata`, { version: 1, title: "Back from the trash" })).status).toBe(409);
    expect(mcp.notEditable({ status: "review", publishedAt: null, deletedAt: null })).toBeNull();
  });

  it("marks a draft flag fixed in the admin's name, at the version read", async () => {
    const d = await post("draft", "a-draft");
    const item = (await cal.createItemWithMeta({ title: "A calendar item for the draft" }, { source: "manual", brief: {} }))!;
    await db.execute(sql`insert into seo_drafts (article_id, collection, status, base_version, base_snapshot, kind, calendar_id, flags)
      values (${d.id}, 'blog', 'superseded', 1, '{}'::jsonb, 'new_article', ${item}, ${JSON.stringify([{ severity: "error", message: "Unsourced claim about pods" }])}::jsonb)`);
    expect((await cb("POST", `/mcp-content/posts/${d.id}/draft-flags`, { version: 9, message: "Unsourced claim about pods" })).status).toBe(409);
    const r = await cb("POST", `/mcp-content/posts/${d.id}/draft-flags`, { version: 1, message: "Unsourced claim about pods" });
    expect(r).toMatchObject({ status: 200, body: { ok: true, resolved: 1, remaining: 0 } });
    const [f] = rowsOf<{ flags: { resolved?: { label: string } }[] }>(await db.execute(sql`select flags from seo_drafts where article_id = ${d.id}`));
    expect(f!.flags[0]!.resolved?.label).toContain("via MCP");
    expect((await cb("POST", `/mcp-content/posts/${d.id}/draft-flags`, { version: 1, message: "Unsourced claim about pods" })).status).toBe(409); // already fixed
    expect((await db.select().from(schema.auditLog)).some((a) => a.action === "editorial.draft_flag.resolve" && (a.detail as { via?: string }).via === "mcp")).toBe(true);
  });
});

describe("CMS", () => {
  it("reads settings with every secret redacted, and refuses unknown groups", async () => {
    await db.execute(sql`insert into setting (key, value) values ('backups', ${JSON.stringify({ encrypt: true, passphrase: { v: 1, iv: "aa", tag: "bb", data: "cc" }, schedule: "daily", hourUtc: 3, retention: 7 })}::jsonb)`);
    const groups = (await cb("GET", "/mcp-cms/settings")).body as { groups: { id: string }[] };
    expect(groups.groups.map((g) => g.id)).toEqual(expect.arrayContaining(["editorial", "ranking", "quality", "discovery", "news", "seo", "backups"]));
    for (const g of groups.groups) {
      const r = await cb("GET", `/mcp-cms/settings/${g.id}`);
      expect(r.status, g.id).toBe(200);
    }
    const b = await cb("GET", "/mcp-cms/settings/backups");
    expect(JSON.stringify(b.body)).not.toMatch(/"iv"|"cc"/);
    expect((await cb("GET", "/mcp-cms/settings/nope")).status).toBe(404);
    expect((await cb("GET", "/mcp-cms/settings/constructor")).status).toBe(404);
    expect(mcp.redactSettings({ apiKey: "sk-live-abcdefghijklmnopqrstuvwxyz", nested: { clientSecret: "x", password: "p", token: "t", maxOutputTokens: 900, sealed: { v: 1, iv: "a", tag: "b", data: "c" } }, notify: "owner@private-mail.net", empty: { apiKey: "" } })).toEqual({
      apiKey: "[redacted]",
      nested: { clientSecret: "[redacted]", password: "[redacted]", token: "[redacted]", maxOutputTokens: 900, sealed: "[redacted]" },
      notify: "[email]",
      empty: { apiKey: "" },
    });
  });

  it("backup status and media jobs read only, without secrets", async () => {
    await db.execute(sql`insert into setting (key, value) values ('backups', ${JSON.stringify({ passphrase: { v: 1, iv: "aa", tag: "bb", data: "cc" }, schedule: "weekly" })}::jsonb)`);
    const r = await cb("GET", "/mcp-cms/backup");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ settings: { schedule: "weekly", legacyPassphrase: true }, latest: null, running: null });
    expect(JSON.stringify(r.body)).not.toContain('"cc"');
    const jobs = await cb("GET", "/mcp-cms/media-jobs?status=active&limit=5");
    expect(jobs).toMatchObject({ status: 200, body: { jobs: [] } });
  });

  it("purges only public paths given, at most 20, through the admin's cache action", async () => {
    const r = await cb("POST", "/mcp-cms/cache/purge", { paths: ["/blog/a", "/blog/a", "/admin/posts", "/"] });
    expect(r.status).toBe(200);
    const out = r.body as { results: { path: string; ok: boolean }[]; purged: number };
    expect(out.results.map((x) => [x.path, x.ok])).toEqual([["/blog/a", true], ["/admin/posts", false], ["/", true]]);
    expect((await cb("POST", "/mcp-cms/cache/purge", { paths: Array.from({ length: 21 }, (_, i) => `/p${i}`) })).status).toBe(400);
    expect((await cb("POST", "/mcp-cms/cache/purge", { paths: ["/"], everything: true })).status).toBe(400);
    const purges = (await db.select().from(schema.auditLog)).filter((a) => a.action === "cache.purge.page");
    expect(purges.map((a) => a.target).sort()).toEqual(["/", "/blog/a"]);
  });
});

describe("users", () => {
  it("lists accounts without email addresses, passwords or sessions", async () => {
    await db.insert(schema.auditLog).values({ actorId: "admin", actor: "admin@example.com", action: "auth.login", target: "admin", createdAt: new Date("2026-12-10T08:00:00Z") });
    const r = await cb("GET", "/mcp-users");
    expect(r.status).toBe(200);
    const users = (r.body as { users: Record<string, unknown>[] }).users;
    expect(users).toHaveLength(2);
    for (const u of users) expect(Object.keys(u).sort()).toEqual(["banned", "created_at", "id", "last_sign_in_at", "name", "role"]);
    const text = JSON.stringify(r.body);
    expect(text).not.toContain("@example.com");
    expect(text).not.toContain("private-mail.net"); // a name that is an email address is masked too
    expect(users.find((u) => u.id === "admin")).toMatchObject({ role: "admin", banned: false, last_sign_in_at: "2026-12-10T08:00:00.000Z" });
    expect(((await cb("GET", "/mcp-users?role=author")).body as { users: unknown[] }).users).toHaveLength(1);
    expect((await cb("GET", "/mcp-users?role=root")).status).toBe(400);
  });
});

describe("improve a calendar item (KAN-120)", () => {
  beforeEach(() => {
    improveCalls.length = 0;
  });

  it("goes through improveCalendarDraft as the admin via MCP, audit-logs seo.calendar.improve and answers with review_url", async () => {
    const id = (await cal.createItemWithMeta({ title: "A calendar item to improve" }, { source: "manual", brief: {} }))!;
    const r = await cb("POST", `/mcp-content/calendar/${id}/improve`, { comments: "Verify every command in the lab." });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ started: true, calendar_id: id, draft_id: "22222222-2222-4222-8222-222222222222", review_url: "https://jithendar.com/admin/review/22222222-2222-4222-8222-222222222222" });
    expect(improveCalls).toEqual([{ id, actor: expect.objectContaining({ id: "admin", label: "Admin Person via MCP (Claude)" }), instructions: "Verify every command in the lab." }]);
    const [a] = rowsOf<{ action: string; target: string; detail: Record<string, unknown> }>(await db.execute(sql`select action, target, detail from audit_log where action = 'seo.calendar.improve'`));
    expect(a).toMatchObject({ target: id, detail: { via: "mcp", instructions: "Verify every command in the lab.", draftId: "22222222-2222-4222-8222-222222222222" } });
  });

  it("needs content:write, refuses published, trashed and unknown items, and other fields", async () => {
    const id = (await cal.createItemWithMeta({ title: "A calendar item to improve" }, { source: "manual", brief: {} }))!;
    const readOnly = await newGrant(["seo:read", "content:read"]);
    expect(await cb("POST", `/mcp-content/calendar/${id}/improve`, {}, readOnly)).toMatchObject({ status: 403, body: { code: "insufficient_scope" } });
    expect((await cb("POST", `/mcp-content/calendar/${id}/improve`, { comments: "x", status: "published" })).status).toBe(400);
    expect((await cb("POST", "/mcp-content/calendar/not-a-uuid/improve", {})).status).toBe(404);
    expect((await cb("POST", "/mcp-content/calendar/11111111-1111-4111-8111-111111111111/improve", {})).status).toBe(404);
    await db.execute(sql`update seo_editorial_calendar set trashed_at = now() where id = ${id}`);
    expect(await cb("POST", `/mcp-content/calendar/${id}/improve`, {})).toMatchObject({ status: 409, body: { code: "trashed" } });
    await db.execute(sql`update seo_editorial_calendar set trashed_at = null, status = 'published' where id = ${id}`);
    expect(await cb("POST", `/mcp-content/calendar/${id}/improve`, {})).toMatchObject({ status: 409, body: { code: "published" } });
    expect(improveCalls).toEqual([]);
  });

  it("shares the button's limit: 10 per 10 minutes per admin", async () => {
    const id = (await cal.createItemWithMeta({ title: "A calendar item to improve" }, { source: "manual", brief: {} }))!;
    for (let i = 0; i < mcp.IMPROVE_RATE.max; i++) expect((await cb("POST", `/mcp-content/calendar/${id}/improve`, {})).status).toBe(200);
    expect(await cb("POST", `/mcp-content/calendar/${id}/improve`, {})).toMatchObject({ status: 429 });
    expect(improveCalls).toHaveLength(mcp.IMPROVE_RATE.max);
  });
});

describe("the boundary, statically", () => {
  const src = fs.readFileSync(path.join(process.cwd(), "src/lib/seo-agent/callbacks-mcp.ts"), "utf8");
  const server = fs.readFileSync(path.join(process.cwd(), "src/lib/seo-agent/internal-server.ts"), "utf8");

  it("the MCP area file never reaches publishing, deleting, users' management, a setting's save, or a backup's restore, cancel or delete", () => {
    // D-375: a backup can be started, through Back up now's own startManualBackup (tests/mcp-backups-callbacks.test.ts),
    // never by queueing one directly.
    const code = src.replace(/\/\*\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    for (const forbidden of [
      "publishPost", "createPublishedPost", "publishScheduledPost", "publishDuePosts", "trashPost", "deletePostPermanently", "restorePost", "duplicatePost", "createPost",
      "setRole", "setBanned", "deleteUser", "createUser", "inviteDemoUser", "endSessions",
      "saveEditorialSettings", "saveRankingSettings", "saveQualitySettings", "saveDiscoverySettings", "saveNewsSettings", "saveSeoSettings", "saveGeneral", "saveDestination",
      "requestBackup", "requestRestore", "deleteBackup", "cancelOperation", "submit", "indexnow", "approve", "rollback", "revokeGrant",
      "\"purge-all\"", "\"cf-everything\"", "\"cf-custom\"", "\"clear-pages\"", "\"clear-data\"", "email",
    ]) {
      expect(code.includes(forbidden), forbidden).toBe(false);
    }
  });

  it("pins the MCP area routes: these and no others", () => {
    const routes = [...server.matchAll(/\["(GET|POST)", \/\^\\\/(mcp-(?:content|cms|users)[^,]*)\$\//g)].map((m) => `${m[1]} /${m[2]!.replace(/\\\//g, "/")}`);
    expect(routes).toEqual([
      "GET /mcp-content/posts",
      "GET /mcp-content/post",
      "POST /mcp-content/posts/([^/]+)/metadata",
      "POST /mcp-content/posts/([^/]+)/draft-flags",
      "POST /mcp-content/calendar/([^/]+)/improve",
      "GET /mcp-cms/backup",
      "GET /mcp-cms/backups",
      "POST /mcp-cms/backups",
      "GET /mcp-cms/backups/([0-9a-fA-F-]{36})",
      "GET /mcp-cms/settings",
      "GET /mcp-cms/settings/([a-z_]+)",
      "GET /mcp-cms/media-jobs",
      "POST /mcp-cms/cache/purge",
      "GET /mcp-users",
    ]);
  });
});
