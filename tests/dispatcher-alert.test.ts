import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDbForTests, type Db } from "@/db";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));

const row = (over: Record<string, unknown> = {}) => ({
  name: "website-full-backup",
  flow_name: "backup_flow",
  cron: "0 2 * * *",
  timezone: "Asia/Kolkata",
  armed_at: "2026-12-01T00:00:00Z",
  last_slot: "2026-12-15T20:30Z",
  last_fired_at: "2026-12-15T20:30:05Z",
  last_status: "started",
  last_error: null,
  ...over,
});

describe("checkSchedules (Phase 15, D-357)", () => {
  it("finds nothing when every due time was started", async () => {
    const { checkSchedules } = await import("@/lib/seo-agent/dispatcher-alert");
    expect(checkSchedules([row()], new Date("2026-12-16T02:00:00Z"))).toEqual({ missed: [], failed: [] });
  });

  it("reports a schedule whose due time passed 15 minutes ago without a start", async () => {
    const { checkSchedules } = await import("@/lib/seo-agent/dispatcher-alert");
    const r = checkSchedules([row({ cron: "*/5 * * * *", timezone: "Etc/UTC", last_fired_at: "2026-12-16T01:00:02Z" })], new Date("2026-12-16T02:00:00Z"));
    expect(r.missed).toEqual([{ name: "website-full-backup", flow: "backup_flow", dueAt: "2026-12-16T01:45:00.000Z", lastFiredAt: "2026-12-16T01:00:02Z" }]);
  });

  it("gives a due time 15 minutes to be started, and ignores times before armed_at", async () => {
    const { checkSchedules } = await import("@/lib/seo-agent/dispatcher-alert");
    const now = new Date("2026-12-16T02:00:00Z");
    // Due 01:50, not fired yet: still inside the grace period.
    expect(checkSchedules([row({ cron: "50 1 * * *", timezone: "Etc/UTC", last_fired_at: null })], now).missed).toEqual([]);
    // Due 01:00, but the schedule was edited (armed) at 01:30: the 01:00 time is never fired, by design.
    expect(checkSchedules([row({ cron: "0 1 * * *", timezone: "Etc/UTC", last_fired_at: null, armed_at: "2026-12-16T01:30:00Z" })], now).missed).toEqual([]);
  });

  it("reports a fired schedule whose flow could not start, and skips an unreadable cron", async () => {
    const { checkSchedules } = await import("@/lib/seo-agent/dispatcher-alert");
    const r = checkSchedules([row({ last_status: "failed", last_error: "agent refused" }), row({ name: "bad", cron: "nonsense" })], new Date("2026-12-16T02:00:00Z"));
    expect(r.missed).toEqual([]);
    expect(r.failed).toEqual([{ name: "website-full-backup", flow: "backup_flow", slot: "2026-12-15T20:30Z", error: "agent refused" }]);
  });
});

describe("dispatcherAlertTick", () => {
  let db: Db;
  beforeEach(async () => {
    db = await freshDb();
    await db.execute(sql`delete from seo_flow_schedules`);
    await db.execute(sql`insert into seo_flow_schedules (name, flow_name, cron, timezone, enabled, armed_at, last_fired_at, last_slot, last_status)
      values ('every-five', 'reverify_published_flow', '*/5 * * * *', 'Etc/UTC', true, '2026-12-01T00:00:00Z', '2026-12-16T01:00:02Z', '2026-12-16T01:00Z', 'started')`);
  });
  afterEach(() => setDbForTests(undefined));

  const up = async () => ({ seenUp: true, mode: "auto" });
  const next = async () => db.execute(sql`update setting set updated_at = now() - interval '1 hour' where key = 'schedule_dispatch_health'`);

  it("emails after two rounds with missed schedules, once, and once when they start again", async () => {
    const sent: string[] = [];
    const send = async (s: string) => (sent.push(s), true);
    const { dispatcherAlertTick } = await import("@/lib/seo-agent/dispatcher-alert");
    let r = await dispatcherAlertTick(new Date("2026-12-16T02:00:00Z"), { db, send, agent: up });
    expect(r!.state.missed).toHaveLength(1);
    expect(sent).toEqual([]); // one round may be a rollout of the agent
    await next();
    await dispatcherAlertTick(new Date("2026-12-16T02:05:00Z"), { db, send, agent: up });
    await next();
    await dispatcherAlertTick(new Date("2026-12-16T02:10:00Z"), { db, send, agent: up });
    expect(sent).toEqual(["Scheduled flows are not starting: 1 schedule missed"]);
    await db.execute(sql`update seo_flow_schedules set last_fired_at = '2026-12-16T02:10:01Z'`);
    await next();
    r = await dispatcherAlertTick(new Date("2026-12-16T02:11:00Z"), { db, send, agent: up });
    expect(sent).toEqual(["Scheduled flows are not starting: 1 schedule missed", "Scheduled flows are starting again"]);
    expect(r!.state).toMatchObject({ missed: [], downSent: false, missedRounds: 0 });
  });

  it("checks nothing when no SEO agent is in use, and one replica checks per round", async () => {
    const { dispatcherAlertTick } = await import("@/lib/seo-agent/dispatcher-alert");
    const r = await dispatcherAlertTick(new Date("2026-12-16T02:00:00Z"), { db, send: async () => true, agent: async () => ({ seenUp: true, mode: "forced off" }) });
    expect(r!.state).toMatchObject({ missed: [], skipped: "no SEO agent in use" });
    expect(await dispatcherAlertTick(new Date("2026-12-16T02:00:30Z"), { db, agent: up })).toBeNull();
  });

  it("emails a failed start once per schedule and time", async () => {
    await db.execute(sql`update seo_flow_schedules set last_status = 'failed', last_error = 'reverify_published_flow cannot be scheduled', last_fired_at = '2026-12-16T01:55:01Z', last_slot = '2026-12-16T01:55Z'`);
    const sent: string[] = [];
    const { dispatcherAlertTick } = await import("@/lib/seo-agent/dispatcher-alert");
    await dispatcherAlertTick(new Date("2026-12-16T02:00:00Z"), { db, send: async (s) => (sent.push(s), true), agent: up });
    await next();
    await dispatcherAlertTick(new Date("2026-12-16T02:01:00Z"), { db, send: async (s) => (sent.push(s), true), agent: up });
    expect(sent).toEqual(["Schedule every-five could not start reverify_published_flow"]);
  });
});
