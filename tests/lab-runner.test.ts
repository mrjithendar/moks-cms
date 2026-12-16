import { readFileSync } from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { createApiKey } from "@/lib/api-keys";
import type { Actor } from "@/lib/posts";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));

const admin: Actor = { id: "admin", role: "admin", label: "admin@example.com" };
const author: Actor = { id: "author", role: "author", label: "a@example.com" };

const register = await import("@/app/api/v1/lab/runners/register/route");
const heartbeatRoute = await import("@/app/api/v1/lab/runner/heartbeat/route");
const selfRoute = await import("@/app/api/v1/lab/runner/self/route");
const unregisterRoute = await import("@/app/api/v1/lab/runner/unregister/route");

const caps = [
  { id: "linux.cli", ok: true, detail: "the runner itself" },
  { id: "container.podman.rootless", ok: false, detail: "podman not installed" },
];
const host = { os: "Ubuntu 24.04.3 LTS", kernel: "6.8.0", arch: "x86_64", cpus: 6, memoryBytes: 12_000_000_000, diskFreeBytes: 90_000_000_000 };

const req = (url: string, token: string, init: { method?: string; body?: unknown; raw?: string } = {}) =>
  new Request(`https://jithendar.com${url}`, {
    method: init.method ?? "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: init.raw ?? (init.body === undefined ? undefined : JSON.stringify(init.body)),
  });

let db: Db;
let enrollKey: string;
beforeEach(async () => {
  // D-405 retired the API; the preserved code is still tested with the switch on.
  vi.stubEnv("LAB_RUNNER_API_ENABLED", "1");
  db = await freshDb();
  await db.insert(schema.user).values([
    { id: "admin", name: "Admin", email: "admin@example.com", role: "admin" },
    { id: "author", name: "A", email: "a@example.com", role: "author" },
  ]);
  enrollKey = (await createApiKey(admin, { name: "lab runner enrolment", scopes: ["lab:runner-enroll"] })).key;
});
afterEach(() => {
  setDbForTests(undefined);
  vi.unstubAllEnvs();
});

describe("Lab runner API retirement (KAN-190 Phase 17.1, D-405)", () => {
  it("answers 410 on every runner route unless the test switch is on", async () => {
    vi.stubEnv("LAB_RUNNER_API_ENABLED", "");
    const answers = [
      await register.POST(req("/api/v1/lab/runners/register", enrollKey, { body: {} })),
      await heartbeatRoute.POST(req("/api/v1/lab/runner/heartbeat", "lr_x", { body: {} })),
      await selfRoute.GET(req("/api/v1/lab/runner/self", "lr_x", { method: "GET" })),
      await unregisterRoute.POST(req("/api/v1/lab/runner/unregister", "lr_x", { body: {} })),
    ];
    for (const res of answers) {
      expect(res.status).toBe(410);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("retired");
    }
    const rows = rowsOf(await db.execute(sql`SELECT count(*)::int AS n FROM lab_runner`)) as { n: number }[];
    expect(rows[0]?.n).toBe(0);
  });
});

async function registerRunner(name = "linux-lab", key = enrollKey) {
  const res = await register.POST(req("/api/v1/lab/runners/register", key, { body: { name, version: "0.1.0", capabilities: caps, host } }));
  return { res, body: (await res.json()) as { data?: { runnerId: string; name: string; credential: string; heartbeatSeconds: number }; error?: { message: string } } };
}

describe("Lab runner enrolment scope (KAN-190)", () => {
  it("only an admin can create a lab:runner-enroll key", async () => {
    await expect(createApiKey(author, { name: "enrol", scopes: ["lab:runner-enroll"] })).rejects.toMatchObject({ status: 403 });
  });

  it("refuses a key without the scope", async () => {
    const other = (await createApiKey(admin, { name: "posts", scopes: ["posts:read"] })).key;
    const { res } = await registerRunner("linux-lab", other);
    expect(res.status).toBe(403);
    expect(await db.select().from(schema.labRunner)).toEqual([]);
  });
});

describe("Lab runner registration and heartbeat (KAN-190, D-404)", () => {
  it("registers once, keeps only the credential's hash, and audits it", async () => {
    const { res, body } = await registerRunner();
    expect(res.status).toBe(201);
    expect(body.data!.credential).toMatch(/^lr_[A-Za-z0-9_-]{43}$/);
    expect(body.data!.heartbeatSeconds).toBe(30);
    const [row] = await db.select().from(schema.labRunner);
    expect(row).toMatchObject({ name: "linux-lab", status: "active", version: "0.1.0", registeredBy: "admin", capabilities: caps, host });
    expect(JSON.stringify(row)).not.toContain(body.data!.credential.slice(10));
    const audits = await db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "labrunner.register"));
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits[0]!.detail)).not.toContain(body.data!.credential);
  });

  it("re-registering the same name replaces the credential; another name is refused while one is registered", async () => {
    const first = (await registerRunner()).body.data!.credential;
    const second = (await registerRunner()).body.data!.credential;
    expect(second).not.toBe(first);
    expect((await selfRoute.GET(req("/api/v1/lab/runner/self", first, { method: "GET" }))).status).toBe(401);
    expect((await selfRoute.GET(req("/api/v1/lab/runner/self", second, { method: "GET" }))).status).toBe(200);
    const { res } = await registerRunner("another-lab");
    expect(res.status).toBe(409);
    expect(await db.select().from(schema.labRunner)).toHaveLength(1);
  });

  it.each([
    ["a bad name", { name: "Linux Lab", version: "1" }],
    ["no version", { name: "linux-lab" }],
    ["an unknown field", { name: "linux-lab", version: "1", ip: "203.0.113.1" }],
    ["an unknown host field", { name: "linux-lab", version: "1", host: { hostname: "vmi" } }],
    ["a bad capability id", { name: "linux-lab", version: "1", capabilities: [{ id: "Bad Id", ok: true }] }],
    ["too many capabilities", { name: "linux-lab", version: "1", capabilities: Array.from({ length: 65 }, (_, i) => ({ id: `cap.${i}`, ok: true })) }],
  ])("rejects a registration with %s", async (_n, body) => {
    const res = await register.POST(req("/api/v1/lab/runners/register", enrollKey, { body }));
    expect(res.status).toBe(400);
  });

  it("rejects a body over 64 KiB and one that is not JSON", async () => {
    const big = await register.POST(req("/api/v1/lab/runners/register", enrollKey, { raw: JSON.stringify({ name: "linux-lab", version: "1", pad: "x".repeat(70_000) }) }));
    expect(big.status).toBe(413);
    const bad = await register.POST(req("/api/v1/lab/runners/register", enrollKey, { raw: "{not json" }));
    expect(bad.status).toBe(400);
  });

  it("heartbeats record state, version and capabilities; pause and resume are audited", async () => {
    const cred = (await registerRunner()).body.data!.credential;
    const beat = await heartbeatRoute.POST(req("/api/v1/lab/runner/heartbeat", cred, { body: { version: "0.1.1", state: "paused" } }));
    expect(beat.status).toBe(200);
    const data = ((await beat.json()) as { data: { status: string; heartbeatSeconds: number; serverTime: string } }).data;
    expect(data.status).toBe("paused");
    let [row] = await db.select().from(schema.labRunner);
    expect(row).toMatchObject({ status: "paused", version: "0.1.1", capabilities: caps });
    expect(row!.lastHeartbeatAt).toBeInstanceOf(Date);
    await heartbeatRoute.POST(req("/api/v1/lab/runner/heartbeat", cred, { body: { version: "0.1.1", state: "active", capabilities: [caps[0]] } }));
    [row] = await db.select().from(schema.labRunner);
    expect(row).toMatchObject({ status: "active", capabilities: [caps[0]] });
    const actions = (await db.select().from(schema.auditLog)).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["labrunner.pause", "labrunner.resume"]));
  });

  it("rejects an invalid heartbeat state", async () => {
    const cred = (await registerRunner()).body.data!.credential;
    const res = await heartbeatRoute.POST(req("/api/v1/lab/runner/heartbeat", cred, { body: { version: "1", state: "running" } }));
    expect(res.status).toBe(400);
  });

  it("self answers the runner's record without any credential material", async () => {
    const cred = (await registerRunner()).body.data!.credential;
    const res = await selfRoute.GET(req("/api/v1/lab/runner/self", cred, { method: "GET" }));
    const text = await res.text();
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(JSON.parse(text).data).toMatchObject({ name: "linux-lab", status: "active", lastHeartbeatAt: null });
    expect(text).not.toContain("lr_");
    expect(text).not.toContain("credential");
  });

  it("refuses malformed, unknown and enrolment credentials on runner routes", async () => {
    await registerRunner();
    for (const token of ["", "lr_short", `lr_${"x".repeat(43)}`, enrollKey]) {
      const res = await selfRoute.GET(req("/api/v1/lab/runner/self", token, { method: "GET" }));
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toBe("Bearer");
    }
  });

  it("unregister revokes the credential at once and frees the slot for another runner", async () => {
    const cred = (await registerRunner()).body.data!.credential;
    expect((await unregisterRoute.POST(req("/api/v1/lab/runner/unregister", cred))).status).toBe(204);
    expect((await heartbeatRoute.POST(req("/api/v1/lab/runner/heartbeat", cred, { body: { version: "1", state: "active" } }))).status).toBe(401);
    const [row] = await db.select().from(schema.labRunner);
    expect(row).toMatchObject({ status: "unregistered" });
    expect(row!.unregisteredAt).toBeInstanceOf(Date);
    expect((await registerRunner("another-lab")).res.status).toBe(201);
  });

  it("limits each runner to 30 requests a minute", async () => {
    const cred = (await registerRunner()).body.data!.credential;
    let last = 0;
    for (let i = 0; i < 31; i += 1) last = (await selfRoute.GET(req("/api/v1/lab/runner/self", cred, { method: "GET" }))).status;
    expect(last).toBe(429);
  });
});

describe("migration 0118 (KAN-190)", () => {
  it("allows one registered runner at a time, and its rollback drops the table", async () => {
    await db.insert(schema.labRunner).values({ name: "one", credentialHash: "h1", credentialPrefix: "lr_1" });
    await expect(db.insert(schema.labRunner).values({ name: "two", credentialHash: "h2", credentialPrefix: "lr_2" })).rejects.toThrow();
    await expect(db.insert(schema.labRunner).values({ name: "three", status: "running", credentialHash: "h3", credentialPrefix: "lr_3" })).rejects.toThrow();
    await db.update(schema.labRunner).set({ status: "unregistered" });
    await db.insert(schema.labRunner).values({ name: "two", credentialHash: "h2", credentialPrefix: "lr_2" });
    const down = readFileSync(path.resolve(import.meta.dirname, "../src/db/rollback/0118_lab_runner.down.sql"), "utf8")
      .split("--> statement-breakpoint")
      .map((x) => x.trim())
      .filter(Boolean);
    for (const stmt of down) await db.execute(sql.raw(stmt));
    const left = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from information_schema.tables where table_name = 'lab_runner'`));
    expect(left[0]!.n).toBe(0);
  });
});
