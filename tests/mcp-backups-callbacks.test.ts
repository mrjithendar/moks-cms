import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { Actor } from "@/lib/posts";
import { freshDb } from "./db-helpers";
import { fakeBuckets } from "./fake-backup-store";

/**
 * Backups over the admin MCP server (D-375; src/lib/seo-agent/callbacks-mcp.ts, the tools start_backup, list_backups
 * and get_backup in seo-agent/app/mcp/site_tools.py). Starting one is Admin → Backups → Back up now's own
 * startManualBackup in the admin's name: cms:write, one operation at a time (a repeat returns the running one and uses
 * no rate limit), 3 new ones per hour per admin, audit-logged. Reading needs cms:read.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
const fake = fakeBuckets();
vi.mock("@/lib/backup/store", async (orig) => ({
  ...(await orig<typeof import("@/lib/backup/store")>()),
  backupStore: async (b: string) => fake.store(b || "media"),
  mediaStore: async () => fake.store("media"),
}));
vi.mock("@/lib/storage", async (orig) => ({ ...(await orig<typeof import("@/lib/storage")>()), storageReady: async () => true }));
const agent = vi.hoisted(() => ({ installed: true, kickoff: vi.fn() }));
vi.mock("@/lib/modules", async (orig) => ({ ...(await orig<typeof import("@/lib/modules")>()), moduleState: async () => ({ installed: agent.installed }) }));
vi.mock("@/lib/seo-agent/client", async (orig) => ({ ...(await orig<typeof import("@/lib/seo-agent/client")>()), kickoff: agent.kickoff }));

const { handleCallback } = await import("@/lib/seo-agent/internal-server");
const mcp = await import("@/lib/seo-agent/callbacks-mcp");

const CB = "c".repeat(40);
const RUN = "6f1c2d3e-4b5a-4c6d-8e7f-9a0b1c2d3e4f";
const ALL = ["seo:read", "content:read", "content:write", "cms:read", "cms:write", "users:read"];
const admin: Actor = { id: "admin", role: "admin", label: "admin@example.com" };
const env = { ...process.env };
let db: Db;
let grant: string;

const cb = (method: string, p: string, body?: unknown, g: string | null = grant) =>
  handleCallback(method, `/internal/seo-agent${p}`, `Bearer ${CB}`, body, { ...process.env, SEO_AGENT_CALLBACK_TOKEN: CB }, g ? { "x-mcp-grant": g } : {});

async function newGrant(scopes: string[], userId = "admin") {
  await db.execute(sql`insert into seo_mcp_clients (client_id, client_name, redirect_uris) values (${`c-${scopes.length}-${userId}`}, 'Claude', ${"{https://claude.ai/cb}"}::text[]) on conflict do nothing`);
  const [g] = rowsOf<{ id: string }>(
    await db.execute(sql`insert into seo_mcp_grants (client_id, user_id, scopes, resource) values (${`c-${scopes.length}-${userId}`}, ${userId}, ${`{${scopes.join(",")}}`}::text[], 'https://jithendar.com/mcp/admin') returning id`),
  );
  return g!.id;
}

async function configure() {
  const { saveDestination, saveGeneral } = await import("@/lib/backups");
  await saveGeneral(admin, { schedule: "off", hourUtc: "21", retention: "5", encrypt: "on" });
  await saveDestination(admin, { enabled: true, bucket: "" });
}

const runs = () => db.select().from(schema.backupRun);
const audited = async () => rowsOf<{ action: string; actor: string; target: string }>(await db.execute(sql`select action, actor, target from audit_log where action = 'backup.request' order by created_at`));

beforeEach(async () => {
  fake.buckets.clear();
  db = await freshDb();
  await db.insert(schema.user).values([
    { id: "admin", name: "Admin Person", email: admin.label, role: "admin" },
    { id: "author", name: "Writer", email: "writer@example.com", role: "author" },
  ]);
  Object.assign(process.env, { SEO_AGENT_CALLBACK_TOKEN: CB, SITE_URL: "https://jithendar.com" });
  grant = await newGrant(ALL);
  agent.installed = true;
  agent.kickoff.mockReset().mockResolvedValue({ run_id: RUN, status: "queued", existing: false });
});
afterEach(() => {
  process.env = { ...env };
  setDbForTests(undefined);
});

describe("start_backup", () => {
  it("starts backup_flow in the admin's name via MCP, audit-logged, and answers with the flow run", async () => {
    await configure();
    const r = await cb("POST", "/mcp-cms/backups", {});
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ started: true, via: "crewai", type: "full", flow_run_id: RUN, backups_url: "https://jithendar.com/admin/backups" });
    expect(agent.kickoff).toHaveBeenCalledExactlyOnceWith("backup_flow", { type: "full" }, { actor: "Admin Person via MCP (Claude)" });
    expect(await audited()).toEqual([{ action: "backup.request", actor: "Admin Person via MCP (Claude)", target: RUN }]);
  });

  it("queues the backup directly when the agent does not start the flow, and returns it", async () => {
    await configure();
    agent.installed = false;
    const r = await cb("POST", "/mcp-cms/backups", { type: "database" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ started: true, via: "direct", type: "database", backup: { status: "pending", type: "database", operation: "backup", trigger: "manual" } });
    expect(await runs()).toMatchObject([{ status: "pending", backupType: "database", triggeredBy: "Admin Person via MCP (Claude)" }]);
  });

  it("is idempotent while a backup operation waits or runs: nothing new starts, that one is returned, no limit is used", async () => {
    await configure();
    agent.installed = false;
    const first = (await cb("POST", "/mcp-cms/backups", {})).body as { backup: { id: string } };
    for (let i = 0; i < mcp.BACKUP_START_RATE.max + 2; i++) {
      const again = await cb("POST", "/mcp-cms/backups", {});
      expect(again).toMatchObject({ status: 200, body: { started: false, reason: "busy", running: { id: first.backup.id, status: "pending" } } });
    }
    expect(await runs()).toHaveLength(1);
    expect(await audited()).toHaveLength(1);
  });

  it("answers busy when the backup flow is still running from an earlier start", async () => {
    await configure();
    agent.kickoff.mockResolvedValue({ run_id: RUN, status: "running", existing: true });
    expect(await cb("POST", "/mcp-cms/backups", {})).toMatchObject({ status: 200, body: { started: false, reason: "busy", running: null } });
    expect(await runs()).toHaveLength(0);
  });

  it("allows 3 new backups per hour per admin", async () => {
    await configure();
    for (let i = 0; i < mcp.BACKUP_START_RATE.max; i++) {
      expect((await cb("POST", "/mcp-cms/backups", {})).status).toBe(200);
      await db.execute(sql`delete from backup_run`); // the flow's backup finished
    }
    expect(await cb("POST", "/mcp-cms/backups", {})).toMatchObject({ status: 429, body: { code: "rate_limited" } });
    expect(agent.kickoff).toHaveBeenCalledTimes(mcp.BACKUP_START_RATE.max);
  });

  it("needs cms:write and an admin, takes only full or database, and refuses while no destination is on", async () => {
    const readOnly = await newGrant(["seo:read", "cms:read"]);
    expect(await cb("POST", "/mcp-cms/backups", {}, readOnly)).toMatchObject({ status: 403, body: { code: "insufficient_scope" } });
    expect((await cb("POST", "/mcp-cms/backups", {}, await newGrant(ALL, "author"))).status).toBe(403);
    expect((await cb("POST", "/mcp-cms/backups", { type: "media" })).status).toBe(400);
    expect((await cb("POST", "/mcp-cms/backups", { type: "full", passphrase: "x" })).status).toBe(400);
    const r = await cb("POST", "/mcp-cms/backups", {});
    expect(r).toMatchObject({ status: 409, body: { code: "backup_not_configured" } });
    expect(agent.kickoff).not.toHaveBeenCalled();
    expect(await runs()).toHaveLength(0);
  });
});

describe("list_backups and get_backup", () => {
  it("list the newest operations and the stored archives, read with cms:read", async () => {
    await configure();
    agent.installed = false;
    await cb("POST", "/mcp-cms/backups", {});
    const readOnly = await newGrant(["seo:read", "cms:read"]);
    const r = await cb("GET", "/mcp-cms/backups?limit=5", undefined, readOnly);
    expect(r.status).toBe(200);
    const body = r.body as { operations: { status: string; operation: string; trigger: string }[]; stored: unknown[]; stored_error: string | null };
    expect(body.operations).toMatchObject([{ status: "pending", operation: "backup", trigger: "manual" }]);
    expect(body.stored).toEqual([]);
    expect(body.stored_error).toBeNull();
    expect((await cb("GET", "/mcp-cms/backups", undefined, await newGrant(["seo:read"]))).status).toBe(403);
  });

  it("get one by its id or by the flow run that asked for it, and 404 otherwise", async () => {
    await configure();
    agent.installed = false;
    const started = (await cb("POST", "/mcp-cms/backups", {})).body as { backup: { id: string } };
    const byId = await cb("GET", `/mcp-cms/backups/${started.backup.id.toUpperCase()}`);
    expect(byId).toMatchObject({ status: 200, body: { id: started.backup.id, status: "pending", operation: "backup" } });
    await db.execute(sql`update backup_run set requested_by_ref = ${RUN} where id = ${started.backup.id}`);
    expect(await cb("GET", `/mcp-cms/backups/${RUN}`)).toMatchObject({ status: 200, body: { id: started.backup.id } });
    expect(await cb("GET", "/mcp-cms/backups/11111111-1111-4111-8111-111111111111")).toMatchObject({ status: 404, body: { code: "not_found" } });
    expect((await cb("GET", "/mcp-cms/backups/not-a-uuid")).status).toBe(404);
  });

  it("never return a secret or an archive's contents", async () => {
    await configure();
    agent.installed = false;
    const started = (await cb("POST", "/mcp-cms/backups", {})).body as { backup: { id: string } };
    await db.execute(sql`update backup_run set status = 'failed', error = ${"upload failed: secret_access_key=AKIAABCDEFGHIJKLMNOP"} where id = ${started.backup.id}`);
    const text = JSON.stringify((await cb("GET", "/mcp-cms/backups")).body) + JSON.stringify((await cb("GET", `/mcp-cms/backups/${started.backup.id}`)).body);
    expect(text).not.toContain("AKIAABCDEFGHIJKLMNOP");
    const settings = rowsOf<{ value: unknown }>(await db.execute(sql`select value from setting where key = 'backups'`))[0]?.value;
    for (const v of Object.values((settings ?? {}) as Record<string, unknown>)) if (typeof v === "string" && v.length > 20) expect(text).not.toContain(v);
  });
});
