import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { Actor } from "@/lib/posts";
import { freshDb } from "./db-helpers";
import { fakeBuckets } from "./fake-backup-store";

/**
 * Admin → Backups → Back up now (D-115, lib/backup/manual.ts): with the SEO agent the click starts the CrewAI flow
 * backup_flow; without it, or when it does not start the flow, the backup is queued directly.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }) }));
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
vi.mock("@/lib/session", async (orig) => ({ ...(await orig<typeof import("@/lib/session")>()), requireRole: async () => ({ id: "admin", role: "admin", email: "admin@example.com" }) }));

const admin: Actor = { id: "admin", role: "admin", label: "admin@example.com" };
const RUN = "6f1c2d3e-4b5a-4c6d-8e7f-9a0b1c2d3e4f";
let db: Db;

beforeEach(async () => {
  fake.buckets.clear();
  db = await freshDb();
  await db.insert(schema.user).values({ id: admin.id, name: "Admin", email: admin.label, role: "admin" });
  agent.installed = true;
  agent.kickoff.mockReset().mockResolvedValue({ run_id: RUN, status: "queued", existing: false });
});
afterEach(() => setDbForTests(undefined));

async function configure() {
  const { saveDestination, saveGeneral } = await import("@/lib/backups");
  await saveGeneral(admin, { schedule: "off", hourUtc: "21", retention: "5", encrypt: "on" });
  await saveDestination(admin, { enabled: true, bucket: "" });
}

const start = async (type: "full" | "database" = "full") => (await import("@/lib/backup/manual")).startManualBackup(type, admin);
const runs = () => db.select().from(schema.backupRun);
const audited = async () => rowsOf<{ action: string; target: string }>(await db.execute(sql`select action, target from audit_log where action = 'backup.request'`));

describe("Back up now with the SEO agent", () => {
  it("starts backup_flow under the admin's name and queues nothing itself: the flow asks for the backup", async () => {
    await configure();
    expect(await start("database")).toEqual({ via: "crewai", runId: RUN });
    expect(agent.kickoff).toHaveBeenCalledExactlyOnceWith("backup_flow", { type: "database" }, { actor: admin.label });
    expect(await runs()).toHaveLength(0);
    expect(await audited()).toEqual([{ action: "backup.request", target: RUN }]);
  });

  it("queues the backup directly, and says why, when the agent does not start the flow", async () => {
    await configure();
    const { AgentError } = await import("@/lib/seo-agent/client");
    agent.kickoff.mockRejectedValue(new AgentError("The SEO agent is unreachable.", 503));
    const r = await start();
    expect(r).toMatchObject({ via: "direct", flowProblem: "The SEO agent is unreachable." });
    expect(await runs()).toMatchObject([{ status: "pending", trigger: "manual", backupType: "full", triggeredBy: admin.label }]);
  });

  it("does not show an earlier run that is still going as the answer to a new click", async () => {
    await configure();
    agent.kickoff.mockResolvedValue({ run_id: RUN, status: "running", existing: true });
    await expect(start()).rejects.toThrow("still running, so no new backup was started");
    expect(await runs()).toHaveLength(0);
  });

  it("refuses before starting a flow while no destination is on, or another operation holds the queue", async () => {
    await expect(start()).rejects.toThrow("Turn on the backup destination first");
    await configure();
    const { requestBackup } = await import("@/lib/backup/service");
    await requestBackup("database", "manual", { actor: admin, label: admin.label });
    await expect(start()).rejects.toThrow("Another backup operation is waiting to start");
    expect(agent.kickoff).not.toHaveBeenCalled();
  });

  it("opens the flow run's page from the button", async () => {
    await configure();
    const { createBackupAction } = await import("@/app/admin/backups/actions");
    const form = new FormData();
    form.set("type", "full");
    await expect(createBackupAction(form)).rejects.toMatchObject({ digest: expect.stringContaining(`;/admin/crewai/runs/${RUN};`) });
  });
});

describe("Back up now without the SEO agent", () => {
  it("queues the backup directly and never calls the agent", async () => {
    await configure();
    agent.installed = false;
    expect(await start()).toMatchObject({ via: "direct", flowProblem: null });
    expect(agent.kickoff).not.toHaveBeenCalled();
    expect(await runs()).toMatchObject([{ status: "pending", trigger: "manual" }]);
  });
});

describe("the history of a backup the flow asked for", () => {
  it.each([
    ["a person's run is their manual backup", "manual", admin.label, "manual", `${admin.label} · CrewAI flow backup_flow`],
    ["a scheduled run stays the flow's", "cron", "schedule:website-full-backup", "flow", "CrewAI flow backup_flow"],
  ])("%s", async (_name, triggeredBy, actor, trigger, label) => {
    await configure();
    await db.execute(sql`insert into seo_flow_runs (run_id, flow_name, target_id, status, triggered_by, actor) values (${RUN}::uuid, 'backup_flow', 'site', 'running', ${triggeredBy}, ${actor})`);
    const { backupStartCallback } = await import("@/lib/backup/callbacks");
    const r = await backupStartCallback({ type: "full", flowRunId: RUN });
    expect(r.started).toBe(true);
    const [row] = await db.select().from(schema.backupRun).where(eq(schema.backupRun.requestedByRef, RUN));
    expect(row).toMatchObject({ trigger, triggeredBy: label });
  });
});
