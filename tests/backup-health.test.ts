import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));

let db: Db;
beforeEach(async () => {
  db = await freshDb();
});
afterEach(() => setDbForTests(undefined));

const daily = async () => ({ schedule: "daily", enabled: true });
const off = async () => ({ schedule: "off", enabled: false });

async function run(values: { status: string; operation?: string; type?: string; finishedAt?: string; startedAt?: string; ref?: string; label?: string; error?: string; filename?: string }): Promise<string> {
  const [r] = rowsOf<{ id: string }>(
    await db.execute(sql`insert into backup_run (operation, backup_type, trigger, status, started_at, finished_at, requested_by_ref, triggered_by, error, filename)
      values (${values.operation ?? "backup"}, ${values.type ?? "full"}, 'flow', ${values.status}, ${values.startedAt ?? "2026-12-15T20:30:00Z"}::timestamptz,
        ${values.finishedAt ?? null}::timestamptz, ${values.ref ?? null}, ${values.label ?? "full site backup (CrewAI flow)"}, ${values.error ?? null}, ${values.filename ?? null})
      returning id::text as id`),
  );
  return r!.id;
}
async function job(runId: string, status: string, extra: { attempts?: number; max?: number; lockedUntil?: string } = {}) {
  await db.execute(sql`insert into job (kind, dedupe_key, payload, run_at, status, attempts, max_attempts, locked_until)
    values ('backup', ${status === "queued" || status === "running" ? `backup-operation-${runId}` : null}, ${JSON.stringify({ runId })}::jsonb, now(), ${status}, ${extra.attempts ?? 1}, ${extra.max ?? 3}, ${extra.lockedUntil ?? null}::timestamptz)`);
}
const statusOf = async (id: string) => rowsOf<{ status: string; error: string | null }>(await db.execute(sql`select status, error from backup_run where id = ${id}::uuid`))[0];

describe("lost backup runs (Phase 15, D-355)", () => {
  it("ends failed a backup whose worker was stopped on every attempt, as on 2026-12-15", async () => {
    // The production case: attempt 3 of 3 started 20:49, the pod went away in a rollout, the lock ran out.
    const id = await run({ status: "running", startedAt: "2026-12-15T20:49:01Z" });
    await job(id, "running", { attempts: 3, max: 3, lockedUntil: "2026-12-15T21:00:00Z" });
    const { runDueJobs } = await import("@/lib/jobs");
    // The queue ends the job failed (D-340) but, before this change, nothing touched the backup row.
    await runDueJobs({}, new Date("2026-12-15T21:10:00Z"), 1, { kinds: ["backup"] });
    expect((await statusOf(id))!.status).toBe("running");
    const { backupHealthTick } = await import("@/lib/backup/health");
    const r = await backupHealthTick(new Date("2026-12-15T21:10:05Z"), { db, config: daily, send: async () => true });
    expect(r!.swept).toBe(1);
    expect(await statusOf(id)).toMatchObject({ status: "failed", error: expect.stringMatching(/^Interrupted: the worker running it stopped on every attempt/) });
  });

  it("leaves operations whose job is queued or running, and a safety backup whose restore is still running", async () => {
    const queued = await run({ status: "pending" });
    await job(queued, "queued");
    const restore = await run({ status: "running", operation: "restore" });
    await job(restore, "running", { lockedUntil: "2099-01-01T00:00:00Z" });
    const safety = await run({ status: "running", type: "prerestore", ref: restore });
    const { sweepLostBackups } = await import("@/lib/backup/health");
    expect(await sweepLostBackups(db)).toEqual([]);
    expect((await statusOf(queued))!.status).toBe("pending");
    expect((await statusOf(safety))!.status).toBe("running");
  });

  it("says a lost restore changed nothing in the database", async () => {
    const id = await run({ status: "running", operation: "restore" });
    const { sweepLostBackups } = await import("@/lib/backup/health");
    expect(await sweepLostBackups(db)).toEqual([{ id, operation: "restore" }]);
    expect((await statusOf(id))!.error).toMatch(/nothing in the database changed/);
  });

  it("is idempotent: a second round ends nothing more", async () => {
    await run({ status: "running" });
    const { sweepLostBackups } = await import("@/lib/backup/health");
    expect(await sweepLostBackups(db)).toHaveLength(1);
    expect(await sweepLostBackups(db)).toHaveLength(0);
  });
});

describe("backup alerts", () => {
  it("emails one failed backup once, and the overdue state once until a new backup completes", async () => {
    await run({ status: "completed", finishedAt: "2026-12-14T20:45:40Z", filename: "a.zip" });
    await run({ status: "failed", finishedAt: "2026-12-15T21:10:00Z", error: "Interrupted: worker stopped" });
    const sent: string[] = [];
    const send = async (subject: string) => (sent.push(subject), true);
    const { backupHealthTick, BACKUP_HEALTH_KEY } = await import("@/lib/backup/health");
    // 2026-12-16 03:00: 30 h since the last backup, under 36 h: only the failure.
    let r = await backupHealthTick(new Date("2026-12-16T03:00:00Z"), { db, config: daily, send });
    expect(sent).toEqual(["Backup failed: full site backup (CrewAI flow)"]);
    expect(r!.state).toMatchObject({ overdue: false, scheduled: true, maxAgeHours: 36 });
    // 2026-12-16 09:00: 36 h passed: one overdue email, then none on the next rounds.
    const again = async (at: string) => {
      await db.execute(sql`update setting set updated_at = now() - interval '1 hour' where key = ${BACKUP_HEALTH_KEY}`);
      return backupHealthTick(new Date(at), { db, config: daily, send });
    };
    r = await again("2026-12-16T09:00:00Z");
    expect(sent.slice(1)).toEqual(["No backup completed for 36 hours"]);
    r = await again("2026-12-16T10:00:00Z");
    expect(sent).toHaveLength(2);
    expect(r!.state.overdue).toBe(true);
    // A new backup completes: no longer overdue, and the email is armed again.
    await run({ status: "completed", finishedAt: "2026-12-16T20:45:00Z", filename: "b.zip" });
    r = await again("2026-12-16T21:00:00Z");
    expect(r!.state).toMatchObject({ overdue: false, overdueSentFor: null, lastSuccessName: "b.zip" });
    expect(sent).toHaveLength(2);
  });

  it("tries a failed email again on the next round", async () => {
    await run({ status: "failed", finishedAt: "2026-12-16T01:00:00Z" });
    const { backupHealthTick, BACKUP_HEALTH_KEY } = await import("@/lib/backup/health");
    let r = await backupHealthTick(new Date("2026-12-16T02:00:00Z"), { db, config: daily, send: async () => false });
    expect(r!.sent).toEqual([]);
    await db.execute(sql`update setting set updated_at = now() - interval '1 hour' where key = ${BACKUP_HEALTH_KEY}`);
    r = await backupHealthTick(new Date("2026-12-16T02:01:00Z"), { db, config: daily, send: async () => true });
    expect(r!.sent.filter((s) => s.startsWith("failed:"))).toHaveLength(1);
  });

  it("sends nothing when backups are not scheduled, and one replica checks per round", async () => {
    await run({ status: "failed", finishedAt: "2026-12-16T01:00:00Z" });
    const sent: string[] = [];
    const { backupHealthTick } = await import("@/lib/backup/health");
    const r = await backupHealthTick(new Date("2026-12-16T02:00:00Z"), { db, config: off, send: async (s) => (sent.push(s), true) });
    expect(r!.state).toMatchObject({ scheduled: false, overdue: false });
    expect(sent).toEqual([]);
    expect(await backupHealthTick(new Date("2026-12-16T02:00:10Z"), { db, config: off })).toBeNull();
  });

  it("reads BACKUP_ALERT_MAX_AGE_HOURS, else 36 h daily and 180 h weekly", async () => {
    const { maxAgeHours } = await import("@/lib/backup/health");
    expect(maxAgeHours("daily", {})).toBe(36);
    expect(maxAgeHours("weekly", {})).toBe(180);
    expect(maxAgeHours("daily", { BACKUP_ALERT_MAX_AGE_HOURS: "50" })).toBe(50);
    expect(maxAgeHours("daily", { BACKUP_ALERT_MAX_AGE_HOURS: "x" })).toBe(36);
  });

  it("does not email failures older than 48 hours on its first round", async () => {
    await run({ status: "failed", finishedAt: "2026-12-01T01:00:00Z" });
    await run({ status: "completed", finishedAt: "2026-12-15T23:00:00Z" });
    const sent: string[] = [];
    const { backupHealthTick } = await import("@/lib/backup/health");
    await backupHealthTick(new Date("2026-12-16T02:00:00Z"), { db, config: daily, send: async (s) => (sent.push(s), true) });
    expect(sent).toEqual([]);
  });
});
