import { readFileSync } from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { migrateDb, migrationsDir } from "@/db/migrate";
import { rowsOf } from "@/db/rows";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";

/**
 * Lab execution targets (KAN-192, KAN-203, D-406, D-440, migrations 0119 and 0141): linux-lab is the only target that can be enabled;
 * admins edit, probe, disable and put it in maintenance, audit-logged; credential references never leave the database;
 * 0119 reconciles 0118's lab_runner without changing it. The SEO agent is a fake fetch.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }), usePathname: () => "/admin/settings", useSearchParams: () => new URLSearchParams() }));
let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", () => ({ getSessionUser: async () => currentUser, requireRole: async () => currentUser, requireUser: async () => currentUser }));

const { clearAgentCache } = await import("@/lib/seo-agent/endpoint");
const listRoute = await import("@/app/api/admin/lab/targets/route");
const oneRoute = await import("@/app/api/admin/lab/targets/[id]/route");
const probeRoute = await import("@/app/api/admin/lab/targets/[id]/probe/route");
const { LAB_NODE_NAME, LAB_NODE_SELECTOR, targetProblems } = await import("@/lib/lab-targets/model");
const { listTargets, discover } = await import("@/lib/lab-targets/store");
const { default: LabSection, LabTargets } = await import("@/app/admin/settings/sections/lab");
const { renderToStaticMarkup } = await import("react-dom/server");

const ADMIN: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
const AUTHOR: SessionUser = { ...ADMIN, id: "author", email: "author@example.com", role: "author" };
const SECRET_REF = "secret:lab-windows-winrm";

const req = (url: string, method = "GET", body?: unknown) =>
  new Request(`https://jithendar.com${url}`, { method, headers: { origin: "https://jithendar.com", host: "jithendar.com", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const params = (id: string) => ({ params: Promise.resolve({ id }) });

const NODE = { name: "worker-4", ready: true, cordoned: false, labels_ok: true, identity_ok: true, blocking_taints: [], schedulable: true, reason: null, other_taints: [], pressure: [], os: "linux", arch: "amd64", kubelet: "v1.33.1+k3s1", allocatable: { cpu: "4" } };
const WORKER = { available: true, known: true, reason: null, nodes: [NODE] };
const PROBE = {
  target: "linux-lab", health: "ready", worker: WORKER, checked_at: "2026-12-16T10:00:00+00:00",
  capabilities: [
    { id: "k8s.node", ok: true, detail: "worker-4 is Ready, labelled, untainted and not cordoned" },
    { id: "k8s.placement", ok: true, detail: "the probe pod ran on worker-4" },
    { id: "linux.cli", ok: true, detail: "Linux x86_64" },
    { id: "gui", ok: true, detail: "node label moks.io/gui=true" },
    { id: "windows", ok: false, detail: "unsupported: Windows is a future external target (D-405)" },
  ],
  probe: { exit_code: 0, not_started: false, timed_out: false, queued: null, node: "worker-4" },
  dispatch: { target: "linux-lab", enabled: true, maintenance: false, concurrency: 2, timeout_s: 1800, known: true },
};

let db: Db;
let agentCalls: string[];
let agentReply: (p: string) => { status: number; json: unknown };

beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values([
    { id: "admin", name: "Admin", email: "admin@example.com", role: "admin" },
    { id: "author", name: "Author", email: "author@example.com", role: "author" },
  ]);
  currentUser = ADMIN;
  agentCalls = [];
  agentReply = (p) =>
    p === "/internal/lab/targets/linux-lab/probe"
      ? { status: 200, json: PROBE }
      : p === "/internal/lab/targets"
        ? { status: 200, json: { configured: true, target: "linux-lab", policy: {}, health: "ready", worker: WORKER, dispatch: PROBE.dispatch, queue: { active: 0, waiting: 0, wait_s: 300, paused: false } } }
        : { status: 404, json: { error: "no" } };
  vi.stubEnv("SEO_ORCHESTRATOR", "crewai");
  vi.stubEnv("SEO_AGENT_TOKEN", "a".repeat(40));
  vi.stubEnv("SEO_AGENT_URL", "http://seo-agent.test:8080");
  clearAgentCache();
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    agentCalls.push(`${init?.method ?? "GET"} ${u.pathname}`);
    const r = agentReply(u.pathname);
    return new Response(JSON.stringify(r.json), { status: r.status, headers: { "content-type": "application/json" } });
  });
});
afterEach(() => {
  setDbForTests(undefined);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  clearAgentCache();
});

const audits = async (action: string) => db.select().from(schema.auditLog).where(eq(schema.auditLog.action, action));
const target = async (id = "linux-lab") => (await db.select().from(schema.labTarget).where(eq(schema.labTarget.id, id)))[0];

describe("migration 0119 (KAN-192, KAN-203)", () => {
  const statements = (file: string) =>
    readFileSync(file, "utf8")
      .split("--> statement-breakpoint")
      .map((x) => x.trim())
      .filter(Boolean);
  const UP = path.resolve(migrationsDir(), "0119_lab_target.sql");
  const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0119_lab_target.down.sql");
  const run = async (file: string) => {
    for (const s of statements(file)) await db.execute(sql.raw(s));
  };
  const runners = async () => rowsOf(await db.execute(sql`select id, name, status, credential_hash, credential_prefix, capabilities from lab_runner order by name`));

  it("seeds linux-lab enabled with the policy selector on an install without registry state", async () => {
    expect(await runners()).toEqual([]);
    const row = await target();
    expect(row).toMatchObject({ id: "linux-lab", os: "linux", connection: "kubernetes-node", enabled: true, maintenance: false, concurrency: 2, timeoutSeconds: 1800, health: "unknown", legacyRunnerId: null, credentialRef: null });
    expect(row!.selector).toEqual(LAB_NODE_SELECTOR);
    expect(await db.select().from(schema.labTarget)).toHaveLength(1);
  });

  it("links a runner registered under 0118, changes nothing in lab_runner, and applies twice", async () => {
    await run(DOWN);
    await db.execute(sql`insert into lab_runner (name, status, credential_hash, credential_prefix, version, capabilities)
      values ('linux-lab', 'active', ${"h".repeat(64)}, 'lr_abcd', '0.1.0', ${JSON.stringify([{ id: "linux.cli", ok: true }])}::jsonb)`);
    const before = await runners();
    expect(await migrateDb(db)).toContain("0119_lab_target.sql");
    const row = await target();
    expect(row!.legacyRunnerId).toBe((before[0] as { id: string }).id);
    expect(row!.capabilities).toEqual([]); // a runner's self-report is not a verified capability
    expect(await runners()).toEqual(before); // no record lost or changed, the credential hash stays where it was
    // A re-run keeps the row (and an admin's edits) and adds no second scheduler record.
    await db.update(schema.labTarget).set({ enabled: false }).where(eq(schema.labTarget.id, "linux-lab"));
    await run(UP);
    expect(await db.select().from(schema.labTarget)).toHaveLength(1);
    expect((await target())!.enabled).toBe(false);
  });

  it("refuses to enable anything but linux-lab in the database itself", async () => {
    await expect(db.execute(sql`insert into lab_target (id, name, os, connection, hostname, enabled) values ('windows-lab', 'w', 'windows', 'external', 'win.example.com', true)`)).rejects.toThrow();
    await expect(db.execute(sql`insert into lab_target (id, name, os, connection, enabled) values ('lab-2', 'l', 'linux', 'kubernetes-node', true)`)).rejects.toThrow();
    await expect(db.execute(sql`update lab_target set os = 'windows' where id = 'linux-lab'`)).rejects.toThrow();
  });

  it("rolls back to no table, leaves lab_runner alone, and applies again", async () => {
    await run(DOWN);
    expect(rowsOf(await db.execute(sql`select to_regclass('lab_target') as t`))[0]).toEqual({ t: null });
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name = '0119_lab_target.sql'`))).toHaveLength(0);
    expect(rowsOf(await db.execute(sql`select to_regclass('lab_runner') as t`))[0]).toEqual({ t: "lab_runner" });
    await run(UP);
    expect((await target())!.enabled).toBe(true);
  });
});

describe("Lab targets in the CMS (KAN-192)", () => {
  it("lists the targets with the fixed policy and what the agent discovers, never a credential", async () => {
    const res = await listRoute.GET(req("/api/admin/lab/targets"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { targets: { id: string; hasCredentialRef: boolean }[]; policy: unknown; discovery: { health: string }; discoveryError: string | null };
    expect(body.targets.map((t) => t.id)).toEqual(["linux-lab"]);
    expect(body.policy).toEqual({ node: LAB_NODE_NAME, nodeSelector: LAB_NODE_SELECTOR, toleration: null, fallback: false });
    expect(body.discovery.health).toBe("ready");
    expect(agentCalls).toContain("GET /internal/lab/targets");
  });

  it("says when discovery does not answer, and still lists the targets", async () => {
    agentReply = () => ({ status: 503, json: { error: "ephemeral lab verification is not configured" } });
    const body = (await (await listRoute.GET(req("/api/admin/lab/targets"))).json()) as { targets: unknown[]; discovery: unknown; discoveryError: string };
    expect(body.targets).toHaveLength(1);
    expect(body.discovery).toBeNull();
    expect(body.discoveryError).toBeTruthy();
  });

  it("is for admins only", async () => {
    currentUser = AUTHOR;
    expect((await listRoute.GET(req("/api/admin/lab/targets"))).status).toBe(403);
    expect((await oneRoute.PATCH(req("/api/admin/lab/targets/linux-lab", "PATCH", { enabled: false }), params("linux-lab"))).status).toBe(403);
    expect((await probeRoute.POST(req("/api/admin/lab/targets/linux-lab/probe", "POST"), params("linux-lab"))).status).toBe(403);
    currentUser = null;
    expect((await listRoute.GET(req("/api/admin/lab/targets"))).status).toBe(401);
    expect((await target())!.enabled).toBe(true);
    expect(agentCalls.filter((c) => c.startsWith("POST"))).toEqual([]);
  });

  it("disables, puts in maintenance and edits linux-lab, each audited", async () => {
    let res = await oneRoute.PATCH(req("/api/admin/lab/targets/linux-lab", "PATCH", { enabled: false }), params("linux-lab"));
    expect(res.status).toBe(200);
    expect((await target())!.enabled).toBe(false);
    expect(await audits("lab.target.disable")).toHaveLength(1);
    res = await oneRoute.PATCH(req("/api/admin/lab/targets/linux-lab", "PATCH", { maintenance: true }), params("linux-lab"));
    expect(((await res.json()) as { target: { maintenance: boolean } }).target.maintenance).toBe(true);
    expect(await audits("lab.target.maintenance_on")).toHaveLength(1);
    await oneRoute.PATCH(req("/api/admin/lab/targets/linux-lab", "PATCH", { maintenance: false, enabled: true }), params("linux-lab"));
    expect((await target())).toMatchObject({ enabled: true, maintenance: false, updatedBy: "admin" });
    res = await oneRoute.PATCH(req("/api/admin/lab/targets/linux-lab", "PATCH", { concurrency: 1, timeoutSeconds: 600 }), params("linux-lab"));
    expect(res.status).toBe(200);
    expect(await target()).toMatchObject({ concurrency: 1, timeoutSeconds: 600 });
    const updates = await audits("lab.target.update");
    expect(updates.map((u) => u.detail)).toContainEqual({ concurrency: { from: 2, to: 1 }, timeoutSeconds: { from: 1800, to: 600 } });
    // The same values again change nothing and audit nothing.
    await oneRoute.PATCH(req("/api/admin/lab/targets/linux-lab", "PATCH", { concurrency: 1 }), params("linux-lab"));
    expect(await audits("lab.target.update")).toHaveLength(updates.length);
  });

  it.each([
    ["a wider selector", { selector: { "moks.io/gui": "true" } }, "Invalid selector"],
    ["the old dedicated-worker selector", { selector: { "moks.io/workload": "lab", "moks.io/gui": "true", "moks.io/platform": "linux" } }, "Invalid selector"],
    ["another selector", { selector: { ...LAB_NODE_SELECTOR, "moks.io/gui": "false" } }, "Invalid selector"],
    ["another worker", { selector: { ...LAB_NODE_SELECTOR, "kubernetes.io/hostname": "worker-1" } }, "Invalid selector"],
    ["an extra selector label", { selector: { ...LAB_NODE_SELECTOR, "kubernetes.io/arch": "amd64" } }, "Invalid selector"],
    ["a hostname", { hostname: "lab.example.com" }, "no hostname"],
    ["a credential", { credentialRef: "secret:lab" }, "needs no credential"],
  ])("refuses %s on linux-lab", async (_n, patch, words) => {
    const res = await oneRoute.PATCH(req("/api/admin/lab/targets/linux-lab", "PATCH", patch), params("linux-lab"));
    expect(res.status).toBe(422);
    expect(JSON.stringify(await res.json())).toContain(words);
    expect((await target())!.selector).toEqual(LAB_NODE_SELECTOR);
  });

  it("refuses fields the policy does not take (no fallback, no tolerations, no node name)", async () => {
    for (const body of [{ fallback: true }, { tolerations: [{ operator: "Exists" }] }, { nodeName: "worker-1" }]) {
      expect((await oneRoute.PATCH(req("/api/admin/lab/targets/linux-lab", "PATCH", body), params("linux-lab"))).status).toBe(400);
    }
  });

  it("records a Windows target as unsupported, disabled, with its credential reference hidden", async () => {
    const res = await listRoute.POST(req("/api/admin/lab/targets", "POST", { id: "windows-lab", name: "Windows lab", os: "windows", connection: "external", hostname: "windows-lab.example.com", credentialRef: SECRET_REF }));
    expect(res.status).toBe(201);
    const text = await res.text();
    expect(text).not.toContain(SECRET_REF);
    const created = JSON.parse(text) as { target: { enabled: boolean; supported: boolean; health: string; hasCredentialRef: boolean; capabilities: { id: string; ok: boolean; detail: string }[] } };
    expect(created.target).toMatchObject({ enabled: false, supported: false, health: "unsupported", hasCredentialRef: true });
    expect(created.target.capabilities.find((c) => c.id === "windows")).toMatchObject({ ok: false });
    expect(created.target.capabilities.find((c) => c.id === "windows")!.detail).toContain("unsupported");
    expect((await target("windows-lab"))!.credentialRef).toBe(SECRET_REF);
    const [a] = await audits("lab.target.create");
    expect(JSON.stringify(a!.detail)).not.toContain(SECRET_REF);
    expect(a!.detail).toMatchObject({ credentialRef: "set" });
    // Listing and reading it never show the reference either.
    expect(await (await listRoute.GET(req("/api/admin/lab/targets"))).text()).not.toContain(SECRET_REF);
    expect(await (await oneRoute.GET(req("/api/admin/lab/targets/windows-lab"), params("windows-lab"))).text()).not.toContain(SECRET_REF);
    // It cannot be enabled, and a probe reports unsupported without calling the agent.
    const en = await oneRoute.PATCH(req("/api/admin/lab/targets/windows-lab", "PATCH", { enabled: true }), params("windows-lab"));
    expect(en.status).toBe(422);
    expect(JSON.stringify(await en.json())).toContain("Unsupported target");
    const probe = await probeRoute.POST(req("/api/admin/lab/targets/windows-lab/probe", "POST"), params("windows-lab"));
    expect(((await probe.json()) as { target: { health: string } }).target.health).toBe("unsupported");
    expect(agentCalls.filter((c) => c.startsWith("POST"))).toEqual([]);
    // Changing the reference audits only that it changed.
    await oneRoute.PATCH(req("/api/admin/lab/targets/windows-lab", "PATCH", { credentialRef: "vault:lab/windows" }), params("windows-lab"));
    const [u] = await audits("lab.target.update");
    expect(u!.detail).toEqual({ credentialRef: "changed" });
  });

  it.each([
    ["a second node target", { id: "lab-2", name: "Lab 2", os: "linux", connection: "kubernetes-node", selector: LAB_NODE_SELECTOR }, "Only linux-lab"],
    ["a duplicate of linux-lab", { id: "linux-lab", name: "again", os: "linux", connection: "external", hostname: "lab.example.com" }, "exists already"],
    ["an external target without a hostname", { id: "ext-1", name: "e", os: "linux", connection: "external" }, "needs a hostname"],
    ["an external target with a selector", { id: "ext-1", name: "e", os: "linux", connection: "external", hostname: "e.example.com", selector: { a: "b" } }, "no node selector"],
    ["a hostname with a scheme", { id: "ext-1", name: "e", os: "linux", connection: "external", hostname: "https://e.example.com" }, "needs a hostname"],
    ["a pasted secret", { id: "ext-1", name: "e", os: "linux", connection: "external", hostname: "e.example.com", credentialRef: "hunter2-password-value" }, "never paste a secret"],
  ])("refuses %s", async (_n, body, words) => {
    const res = await listRoute.POST(req("/api/admin/lab/targets", "POST", body));
    expect([409, 422]).toContain(res.status);
    const text = await res.text();
    expect(text).toContain(words);
    expect(text).not.toContain("hunter2");
    expect(await db.select().from(schema.labTarget)).toHaveLength(1);
  });

  it("probes linux-lab through the Lab Manager and stores health and verified capabilities", async () => {
    await oneRoute.PATCH(req("/api/admin/lab/targets/linux-lab", "PATCH", { maintenance: true }), params("linux-lab"));
    const res = await probeRoute.POST(req("/api/admin/lab/targets/linux-lab/probe", "POST"), params("linux-lab"));
    expect(res.status).toBe(200);
    expect(agentCalls).toContain("POST /internal/lab/targets/linux-lab/probe");
    const row = await target();
    expect(row).toMatchObject({ health: "ready", maintenance: true });
    expect(row!.healthCheckedAt).toBeInstanceOf(Date);
    expect(row!.capabilities.map((c) => [c.id, c.ok])).toEqual([["k8s.node", true], ["k8s.placement", true], ["linux.cli", true], ["gui", true], ["windows", false]]);
    expect(row!.healthDetail).toMatchObject({ available: true, probe: { node: "worker-4", exitCode: 0 } });
    expect(await audits("lab.target.probe")).toHaveLength(1);
  });

  it("records an absent worker from the probe, and a probe the agent could not run is a 502", async () => {
    agentReply = () => ({ status: 200, json: { ...PROBE, health: "absent", worker: { available: false, known: true, reason: "linux-lab is absent", nodes: [] }, capabilities: PROBE.capabilities.map((c) => ({ ...c, ok: false })), probe: { exit_code: 124, not_started: true, queued: "worker_unavailable", node: null } } });
    await probeRoute.POST(req("/api/admin/lab/targets/linux-lab/probe", "POST"), params("linux-lab"));
    expect(await target()).toMatchObject({ health: "absent" });
    agentReply = () => ({ status: 503, json: { error: "ephemeral lab verification is not configured" } });
    expect((await probeRoute.POST(req("/api/admin/lab/targets/linux-lab/probe", "POST"), params("linux-lab"))).status).toBe(502);
    expect(await target()).toMatchObject({ health: "absent" });
  });

  it("keeps the policy constants the same as the Lab Manager's", () => {
    const py = readFileSync(path.resolve(import.meta.dirname, "../seo-agent/app/execution/lab_placement.py"), "utf8");
    expect(py).toContain('LAB_NODE_SELECTOR: dict[str, str] = {HOSTNAME_LABEL: LAB_NODE_NAME, GUI_LABEL: "true"}');
    expect(py).toContain('LAB_NODE_NAME = "worker-4"');
    expect(py).toContain('HOSTNAME_LABEL = "kubernetes.io/hostname"');
    expect(py).not.toContain("LAB_TOLERATION");
    expect(LAB_NODE_NAME).toBe("worker-4");
    expect(LAB_NODE_SELECTOR).toEqual({ "kubernetes.io/hostname": "worker-4", "moks.io/gui": "true" });
    expect(targetProblems({ id: "linux-lab", os: "linux", connection: "kubernetes-node", selector: { ...LAB_NODE_SELECTOR }, enabled: true })).toEqual([]);
  });

  it("draws the targets on the Lab settings page without the credential reference", async () => {
    await listRoute.POST(req("/api/admin/lab/targets", "POST", { id: "windows-lab", name: "Windows lab", os: "windows", connection: "external", hostname: "windows-lab.example.com", credentialRef: SECRET_REF }));
    const found = await discover();
    const html = renderToStaticMarkup(LabTargets({ targets: await listTargets(), discovery: found.discovery, discoveryError: found.error }));
    expect(html).toContain("worker-4 (K3s worker, Linux GUI Lab)");
    expect(html).toContain("kubernetes.io/hostname=worker-4, moks.io/gui=true");
    expect(html).toContain("never run on worker-1, worker-2 or worker-3");
    expect(html).toContain("credential reference set");
    expect(html).toContain("Unsupported");
    expect(html).toContain("worker-4 (Ready)");
    expect(html).not.toContain(SECRET_REF);
    agentReply = () => ({ status: 503, json: { error: "down" } });
    clearAgentCache();
    const page = renderToStaticMarkup(await LabSection());
    expect(page).toContain("Execution targets (2)");
    expect(page).toContain("Discovery did not answer");
    expect(page).not.toContain(SECRET_REF);
  });
});
