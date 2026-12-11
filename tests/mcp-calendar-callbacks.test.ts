import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";
import { settingsInput } from "./seo-fixtures";
import { seedArticle } from "./seo-v2-fixtures";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const { handleCallback } = await import("@/lib/seo-agent/internal-server");
const { saveSeoSettings } = await import("@/lib/seo-intel/settings");
const { normalTitle, mcpFingerprint } = await import("@/lib/seo-agent/callbacks-calendar");

/**
 * The content calendar as the admin MCP server reaches it (src/lib/seo-agent/callbacks-calendar.ts; the tools are in
 * seo-agent/app/mcp/calendar_tools.py and tested in seo-agent/tests/test_mcp.py). What matters here: a topic is added
 * without a date and nothing is drafted, a duplicate is refused, a date cannot be sent, and every write is audit-logged
 * with the MCP client as the actor.
 */
const CB_TOKEN = "c".repeat(40);
const env = { ...process.env };
let db: Db;
const cb = (method: string, path: string, body?: unknown) => handleCallback(method, `/internal/seo-agent${path}`, `Bearer ${CB_TOKEN}`, body, { ...process.env, SEO_AGENT_CALLBACK_TOKEN: CB_TOKEN });
type Item = { id: string; title: string; status: string; phase: string; planned_date: string | null; primary_keyword: string | null; notes: string; category: string | null };

beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values([{ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" }]);
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
  await saveSeoSettings(settingsInput(), "admin");
  Object.assign(process.env, { SEO_AGENT_CALLBACK_TOKEN: CB_TOKEN, SITE_URL: "https://jithendar.com" });
});
afterEach(() => {
  process.env = { ...env };
});

describe("MCP calendar callbacks", () => {
  it("needs the callback token", async () => {
    expect((await handleCallback("GET", "/internal/seo-agent/mcp-calendar/items", undefined, undefined, { SEO_AGENT_CALLBACK_TOKEN: CB_TOKEN })).status).toBe(401);
    expect((await handleCallback("POST", "/internal/seo-agent/mcp-calendar/add", "Bearer wrong", { title: "A topic here", actor: "mcp:x" }, { SEO_AGENT_CALLBACK_TOKEN: CB_TOKEN })).status).toBe(401);
  });

  it("adds a topic without a date, drafts nothing, and lists it under unscheduled", async () => {
    const res = await cb("POST", "/mcp-calendar/add", { title: "Kong Gateway on Minikube", primaryKeyword: "kong gateway minikube", notes: "Compare with Traefik.", actor: "mcp:claude" });
    expect(res.status).toBe(200);
    const added = res.body as { created: boolean; item: Item };
    expect(added.created).toBe(true);
    expect(added.item).toMatchObject({ title: "Kong Gateway on Minikube", phase: "unscheduled", planned_date: null, primary_keyword: "kong gateway minikube", notes: "Compare with Traefik." });
    const [row] = rowsOf<{ target_date: string | null; post_id: string | null; fingerprint: string }>(await db.execute(sql`select target_date, post_id, fingerprint from seo_editorial_calendar where id = ${added.item.id}`));
    expect(row).toMatchObject({ target_date: null, post_id: null, fingerprint: mcpFingerprint("Kong Gateway on Minikube") });
    expect(rowsOf(await db.execute(sql`select id from seo_drafts`))).toHaveLength(0); // no draft, no LLM work
    const list = (await cb("GET", "/mcp-calendar/items?from=2026-12-01&to=2026-12-31")).body as { total: number; unscheduled: number; items: Item[] };
    expect(list.items.map((i) => i.id)).toContain(added.item.id);
    expect(list.unscheduled).toBeGreaterThanOrEqual(1);
    const audit = (await db.select().from(schema.auditLog)).filter((l) => l.action === "seo.calendar.create");
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0])).toContain("mcp");
  });

  it("refuses a date, unknown fields, a short title and a missing actor", async () => {
    for (const body of [
      { title: "A dated topic here", targetDate: "2027-01-10", actor: "mcp:x" },
      { title: "A dated topic here", targetTime: "09:00", actor: "mcp:x" },
      { title: "A topic with extras", postId: "11111111-1111-4111-8111-111111111111", actor: "mcp:x" },
      { title: "abc", actor: "mcp:x" },
      { title: "A topic without an actor" },
    ]) {
      expect((await cb("POST", "/mcp-calendar/add", body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(rowsOf(await db.execute(sql`select id from seo_editorial_calendar`))).toHaveLength(0);
  });

  it("refuses a topic that is already on the calendar or already a post, whatever the punctuation or case", async () => {
    expect(normalTitle("  Kong-Gateway: on  MINIKUBE! ")).toBe("kong gateway on minikube");
    expect((await cb("POST", "/mcp-calendar/add", { title: "Kong Gateway on Minikube", actor: "mcp:x" })).status).toBe(200);
    const again = await cb("POST", "/mcp-calendar/add", { title: "kong gateway: on minikube", actor: "mcp:x" });
    expect(again.status).toBe(409);
    expect(JSON.stringify(again.body)).toContain("already on the calendar");
    const post = await seedArticle(db, {});
    const [p] = rowsOf<{ title: string }>(await db.execute(sql`select title from post where id = ${post.id}`));
    const same = await cb("POST", "/mcp-calendar/add", { title: p!.title.toUpperCase(), actor: "mcp:x" });
    expect(same.status).toBe(409);
    expect(JSON.stringify(same.body)).toContain("post with this title");
    expect(rowsOf(await db.execute(sql`select id from seo_editorial_calendar`))).toHaveLength(1);
  });

  it("edits a topic's text only, and never its date, post or status", async () => {
    const added = ((await cb("POST", "/mcp-calendar/add", { title: "Velero backups to R2", actor: "mcp:x" })).body as { item: Item }).item;
    const ok = await cb("POST", `/mcp-calendar/items/${added.id}`, { title: "Velero backups to Cloudflare R2", primaryKeyword: "velero r2", notes: "Restore test too.", category: "kubernetes", actor: "mcp:claude" });
    expect(ok.status).toBe(200);
    expect((ok.body as { changed: string[]; item: Item }).changed).toEqual(["category", "notes", "primaryKeyword", "title"]);
    expect((ok.body as { item: Item }).item).toMatchObject({ title: "Velero backups to Cloudflare R2", primary_keyword: "velero r2", notes: "Restore test too.", category: "kubernetes", planned_date: null });
    for (const body of [{ targetDate: "2027-01-10", actor: "mcp:x" }, { postId: null, actor: "mcp:x" }, { status: "published", actor: "mcp:x" }, { actor: "mcp:x" }]) {
      expect((await cb("POST", `/mcp-calendar/items/${added.id}`, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await cb("POST", "/mcp-calendar/items/11111111-1111-4111-8111-111111111111", { notes: "x", actor: "mcp:x" })).status).toBe(404);
    expect((await cb("POST", "/mcp-calendar/items/not-an-id", { notes: "x", actor: "mcp:x" })).status).toBe(404);
    await db.execute(sql`update seo_editorial_calendar set status = 'published' where id = ${added.id}`);
    expect((await cb("POST", `/mcp-calendar/items/${added.id}`, { notes: "late", actor: "mcp:x" })).status).toBe(409);
    expect((await db.select().from(schema.auditLog)).filter((l) => l.action === "seo.calendar.update")).toHaveLength(1);
  });

  it("validates the list's filters", async () => {
    expect((await cb("GET", "/mcp-calendar/items?from=tomorrow")).status).toBe(400);
    expect((await cb("GET", "/mcp-calendar/items?status=live")).status).toBe(400);
    expect((await cb("GET", "/mcp-calendar/items?status=approved&limit=1")).status).toBe(200);
  });
});
