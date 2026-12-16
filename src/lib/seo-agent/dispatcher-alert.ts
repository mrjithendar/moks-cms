import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { siteUrl } from "@/config/site";
import { log } from "../log";
import { nextFire } from "../news/cron";
import { claimRound } from "../tick-claim";

/**
 * Schedule dispatcher alert (Phase 15, G-OBS-1, D-357). Every scheduled flow (backups, topic discovery, re-verification,
 * reports...) starts only when the dispatcher CronJob (`seo-flow-dispatcher`, every minute) calls the agent's
 * POST /schedules/dispatch, which writes last_fired_at on each schedule it starts. Nothing noticed when it stopped
 * (a suspended CronJob, a broken image, the agent refusing the call): scheduled work silently did not happen.
 *
 * Every round (one replica, claimed on its `setting` row) this reads the enabled schedules (read only) and, for each,
 * the last time it was due between LOOKBACK_HOURS ago (or its armed_at, whichever is later) and GRACE_MINUTES ago.
 * A schedule whose due time has no last_fired_at at or after it was missed. A schedule that was fired but could not
 * start its flow (last_status `failed`) within the lookback is reported too.
 * - When schedules have been missed on two rounds in a row, one email goes to the editorial alert recipients
 *   (seo-intel/notify.ts sendSeoAlert), and one more when nothing is missed again.
 * - Each failed start (schedule and slot) is emailed once.
 * - A failed email is tried again next round. The state is exported by the metrics scrape (moks_schedule_*).
 * - Without an agent in use (never found, or SEO_ORCHESTRATOR=legacy) nothing dispatches schedules, so nothing is checked.
 */

export const DISPATCHER_ALERT_KEY = "schedule_dispatch_health";
export const DISPATCHER_ROUND_SECONDS = 300;
/** A due time younger than this is not yet missed (the dispatcher's catch-up covers 60 minutes; one tick is 1 minute). */
export const GRACE_MINUTES = 15;
const LOOKBACK_HOURS = 6;

export type ScheduleRow = { name: string; flow_name: string; cron: string; timezone: string; armed_at: string; last_slot: string | null; last_fired_at: string | null; last_status: string | null; last_error: string | null };
export type Missed = { name: string; flow: string; dueAt: string; lastFiredAt: string | null };
export type FailedStart = { name: string; flow: string; slot: string; error: string };
export type DispatchState = { checkedAt?: string; missed?: Missed[]; failed?: FailedStart[]; missedRounds?: number; downSent?: boolean; failedSent?: string[]; skipped?: string };

/** The last due time of a schedule in (from, until], or null (an unreadable cron counts as never due; the console shows its error). */
export function lastDue(cron: string, tz: string, from: Date, until: Date): Date | null {
  let last: Date | null = null;
  let t = from;
  for (let i = 0; i < 500; i++) {
    let next: Date | null;
    try {
      next = nextFire(cron, tz, t, Math.max(1, Math.ceil((until.getTime() - t.getTime()) / 86_400_000) + 1));
    } catch {
      return null;
    }
    if (!next || next.getTime() > until.getTime()) break;
    last = next;
    t = next;
  }
  return last;
}

/** Which enabled schedules were missed, and which could not start (pure). */
export function checkSchedules(rows: ScheduleRow[], now: Date): { missed: Missed[]; failed: FailedStart[] } {
  const until = new Date(now.getTime() - GRACE_MINUTES * 60_000);
  const lookback = now.getTime() - LOOKBACK_HOURS * 3_600_000;
  const missed: Missed[] = [];
  const failed: FailedStart[] = [];
  for (const r of rows) {
    const from = new Date(Math.max(lookback, Date.parse(r.armed_at)));
    const due = lastDue(r.cron, r.timezone || "Etc/UTC", from, until);
    const fired = r.last_fired_at ? Date.parse(r.last_fired_at) : 0;
    // The dispatcher fires a time at or a little after it is due (one tick per minute), never before.
    if (due && fired < due.getTime()) missed.push({ name: r.name, flow: r.flow_name, dueAt: due.toISOString(), lastFiredAt: r.last_fired_at });
    if (r.last_status === "failed" && fired >= lookback && r.last_slot) failed.push({ name: r.name, flow: r.flow_name, slot: r.last_slot, error: (r.last_error ?? "no reason recorded").slice(0, 300) });
  }
  return { missed, failed };
}

const list = (m: Missed[]) => m.map((x) => `- ${x.name} (${x.flow}): due ${x.dueAt}, last started ${x.lastFiredAt ?? "never"}`).join("\n");

export function missedMessage(missed: Missed[], base = ""): { subject: string; text: string } {
  return {
    subject: `Scheduled flows are not starting: ${missed.length} schedule${missed.length === 1 ? "" : "s"} missed`,
    text: [
      `These enabled schedules were due more than ${GRACE_MINUTES} minutes ago and the dispatcher has not started them:`,
      list(missed),
      "",
      "The dispatcher is the CronJob seo-flow-dispatcher (every minute), which calls the SEO agent. Check that it is not",
      "suspended and that its last Jobs succeeded, and that the SEO agent is up.",
      `Schedules: ${base}/admin/crewai/schedules`,
      "One email per outage, and one when schedules start again.",
    ].join("\n"),
  };
}

export function recoveredMessage(base = ""): { subject: string; text: string } {
  return { subject: "Scheduled flows are starting again", text: [`Every enabled schedule that was due has been started.`, `Schedules: ${base}/admin/crewai/schedules`].join("\n") };
}

export function failedStartMessage(f: FailedStart, base = ""): { subject: string; text: string } {
  return {
    subject: `Schedule ${f.name} could not start ${f.flow}`,
    text: [`The dispatcher fired ${f.name} for ${f.slot}, but the flow did not start.`, `Reason: ${f.error}`, "", `Schedules: ${base}/admin/crewai/schedules`, "One email per schedule and time."].join("\n"),
  };
}

type Deps = { db?: Db; send?: (subject: string, text: string) => Promise<boolean>; agent?: () => Promise<{ seenUp?: boolean; mode?: string } | null> };

export async function dispatcherAlertTick(now = new Date(), deps: Deps = {}): Promise<{ state: DispatchState; sent: string[] } | null> {
  const db = deps.db ?? (await getDb());
  const claimed = await claimRound(db, DISPATCHER_ALERT_KEY, DISPATCHER_ROUND_SECONDS);
  if (claimed === null) return null;
  const prev = claimed as DispatchState;
  // No agent (never found, or SEO_ORCHESTRATOR=legacy): nothing dispatches schedules by design, so nothing is missed.
  const agent = await (deps.agent ?? (async () => (await import("./agent-down-alert")).lastAgentHealth(db)))();
  if (!agent?.seenUp || agent.mode === "forced off") {
    const state: DispatchState = { checkedAt: now.toISOString(), missed: [], failed: [], missedRounds: 0, downSent: prev.downSent ?? false, failedSent: prev.failedSent ?? [], skipped: "no SEO agent in use" };
    await db.execute(sql`update setting set value = ${JSON.stringify(state)}::jsonb, updated_at = now() where key = ${DISPATCHER_ALERT_KEY}`);
    return { state, sent: [] };
  }
  let rows: ScheduleRow[];
  try {
    rows = rowsOf<ScheduleRow>(
      await db.execute(sql`select name, flow_name, cron, timezone, armed_at::text as armed_at, last_slot, last_fired_at::text as last_fired_at, last_status, last_error
        from seo_flow_schedules where enabled order by name`),
    );
  } catch (err) {
    log.warn("schedule dispatch not checked: schedules unreadable", { operation: "dispatcher_alert", err });
    return { state: prev, sent: [] };
  }
  const { missed, failed } = checkSchedules(rows, now);
  const send = deps.send ?? (async (subject: string, text: string) => (await import("../seo-intel/notify")).sendSeoAlert(subject, text));
  const trySend = (m: { subject: string; text: string }) =>
    send(m.subject, m.text).catch((err) => {
      log.warn("dispatcher alert not sent", { operation: "dispatcher_alert", err });
      return false;
    });
  const base = siteUrl();
  const sent: string[] = [];
  const missedRounds = missed.length ? (prev.missedRounds ?? 0) + 1 : 0;
  let downSent = prev.downSent ?? false;
  if (missed.length && missedRounds >= 2 && !downSent && (await trySend(missedMessage(missed, base)))) {
    downSent = true;
    sent.push("missed");
  } else if (!missed.length && downSent && (await trySend(recoveredMessage(base)))) {
    downSent = false;
    sent.push("recovered");
  }
  const failedSent = [...(prev.failedSent ?? [])];
  for (const f of failed) {
    const key = `${f.name}@${f.slot}`;
    if (failedSent.includes(key)) continue;
    if (await trySend(failedStartMessage(f, base))) {
      failedSent.push(key);
      sent.push(`failed:${key}`);
    }
  }
  if (missed.length || failed.length || sent.length) log.info("schedule dispatch checked", { operation: "dispatcher_alert", missed: missed.length, failed: failed.length, sent: sent.join(",") });
  const state: DispatchState = { checkedAt: now.toISOString(), missed, failed, missedRounds, downSent, failedSent: failedSent.slice(-50) };
  await db.execute(sql`update setting set value = ${JSON.stringify(state)}::jsonb, updated_at = now() where key = ${DISPATCHER_ALERT_KEY}`);
  return { state, sent };
}

export async function lastDispatchHealth(db: Db): Promise<DispatchState | null> {
  const rows = rowsOf<{ value: DispatchState }>(await db.execute(sql`select value from setting where key = ${DISPATCHER_ALERT_KEY}`));
  return rows[0]?.value ?? null;
}
