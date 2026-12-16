import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { siteUrl } from "@/config/site";
import { log } from "../log";
import { claimRound } from "../tick-claim";

/**
 * Backup health (Phase 15, G-OBS-1, D-357).
 *
 * 1. Lost runs. A backup operation runs as a job of the web worker's backup loop (service.ts). When the worker is
 *    stopped mid-backup on every attempt (a rollout replaces the pods; a full backup takes about 15 minutes), the job
 *    queue ends the job `failed` once its lock runs out (jobs.ts, D-340), but nothing tells the `backup_run` row: it
 *    stayed `running` for ever (production, 2026-12-15 20:49 UTC: the daily backup showed "running" five hours after
 *    its last attempt). Each round, a `pending` or `running` row whose job (or, for a pre-restore safety backup, whose
 *    restore's job) is no longer queued or running ends `failed`, saying why. A row and its job are created in one
 *    transaction and a handler finishes its row before its job, so a live operation is never touched.
 * 2. Alerts. When backups are scheduled (the built-in schedule or an enabled backup_flow schedule), the editorial alert
 *    recipients (seo-intel/notify.ts sendSeoAlert) get one email per failed backup and one when the last completed
 *    backup is older than BACKUP_ALERT_MAX_AGE_HOURS (36 h for a daily schedule, 180 h for a weekly one). A failed
 *    email is tried again next round. The state is kept in the `setting` row, which the metrics scrape exports
 *    (moks_backup_*), so the Prometheus rule BackupOverdue can fire where Alertmanager is set up.
 * One replica runs each round (claimRound).
 */

export const BACKUP_HEALTH_KEY = "backup_health";
export const BACKUP_HEALTH_ROUND_SECONDS = 60;
/** Failures older than this when first seen are not emailed (the first round after this change is deployed). */
const FAILURE_LOOKBACK_HOURS = 48;

export type BackupHealthState = {
  checkedAt?: string;
  scheduled?: boolean;
  maxAgeHours?: number;
  lastSuccessAt?: string | null;
  lastSuccessName?: string | null;
  lastFailureAt?: string | null;
  overdue?: boolean;
  /** The completed backup (id, or "none") the overdue email was sent for; a newer backup arms it again. */
  overdueSentFor?: string | null;
  /** Failed runs already emailed (newest 20). */
  failuresSent?: string[];
};

type Deps = {
  db?: Db;
  send?: (subject: string, text: string) => Promise<boolean>;
  env?: Record<string, string | undefined>;
  config?: () => Promise<{ schedule: string; enabled: boolean }>;
};

/** End `failed` every pending or running backup operation whose job is gone. Returns the rows it ended. */
export async function sweepLostBackups(db: Db, now = new Date()): Promise<{ id: string; operation: string }[]> {
  const rows = rowsOf<{ id: string; operation: string }>(
    await db.execute(sql`
      update backup_run b set status = 'failed', finished_at = ${now.toISOString()}::timestamptz,
        error = case when b.operation = 'restore'
          then 'Interrupted: the worker running the restore stopped and its job ended. The database transaction rolled back, so nothing in the database changed; files already put back stay. Start the restore again if needed.'
          else 'Interrupted: the worker running it stopped on every attempt (for example during a deployment), so its job ended without finishing. No archive was kept from this run; start a backup again.' end
      where b.status in ('pending', 'running')
        and not exists (
          select 1 from job j where j.kind = 'backup' and j.status in ('queued', 'running')
            and (j.payload->>'runId' = b.id::text or (b.requested_by_ref is not null and j.payload->>'runId' = b.requested_by_ref)))
      returning b.id::text as id, b.operation`),
  );
  for (const r of rows) log.warn("backup operation ended: its job is gone", { operation: `backup_${r.operation}`, runId: r.id, outcome: "lost" });
  return rows;
}

/** BACKUP_ALERT_MAX_AGE_HOURS, or 36 h (daily) / 180 h (weekly). */
export function maxAgeHours(schedule: string, env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.BACKUP_ALERT_MAX_AGE_HOURS);
  if (Number.isFinite(n) && n >= 1 && n <= 24 * 60) return n;
  return schedule === "weekly" ? 180 : 36;
}

type Failure = { id: string; label: string | null; operation: string; trigger: string; error: string | null; finished_at: string };

export function failureMessage(f: Failure, base = ""): { subject: string; text: string } {
  const what = f.operation === "backup" ? "Backup" : f.operation === "verify" ? "Backup verification" : "Restore";
  return {
    subject: `${what} failed: ${f.label ?? f.trigger}`,
    text: [
      `${what} (${f.label ?? f.trigger}, trigger ${f.trigger}) ended failed at ${f.finished_at}.`,
      `Reason: ${f.error ?? "none recorded"}`,
      "",
      `Backups: ${base}/admin/backups`,
      "One email per failed operation.",
    ].join("\n"),
  };
}

export function overdueMessage(last: { at: string | null; name: string | null }, hours: number, now: Date, base = ""): { subject: string; text: string } {
  const age = last.at ? Math.floor((now.getTime() - Date.parse(last.at)) / 3_600_000) : null;
  return {
    subject: last.at ? `No backup completed for ${age} hours` : "No backup has ever completed",
    text: [
      last.at ? `The last completed backup is ${last.name ?? "unnamed"}, finished ${last.at} (${age} hours ago).` : "Backups are scheduled, but no backup has completed yet.",
      `Backups are expected at least every ${hours} hours (BACKUP_ALERT_MAX_AGE_HOURS).`,
      "",
      "Check the latest run's error on the Backups page, then start a backup by hand there if needed.",
      `Backups: ${base}/admin/backups`,
      "One email until a new backup completes.",
    ].join("\n"),
  };
}

/** One round: sweep lost runs, then the alerts. Null when another replica had the round. */
export async function backupHealthTick(now = new Date(), deps: Deps = {}): Promise<{ swept: number; sent: string[]; state: BackupHealthState } | null> {
  const db = deps.db ?? (await getDb());
  const claimed = await claimRound(db, BACKUP_HEALTH_KEY, BACKUP_HEALTH_ROUND_SECONDS);
  if (claimed === null) return null;
  const prev = claimed as BackupHealthState;
  const swept = await sweepLostBackups(db, now);

  const config =
    deps.config ??
    (async () => {
      const { readBackupConfig } = await import("../backups");
      const { flowSchedules } = await import("./service");
      const c = await readBackupConfig();
      const flows = await flowSchedules();
      const flowOn = flows.some((f) => f.enabled);
      return { schedule: flowOn ? "daily" : c.schedule, enabled: Boolean(c.r2?.enabled) && (flowOn || c.schedule !== "off") };
    });
  const c = await config();
  const hours = maxAgeHours(c.schedule, deps.env);
  const [last] = rowsOf<{ id: string; at: string; name: string | null }>(
    await db.execute(sql`select id::text as id, finished_at::text as at, filename as name from backup_run
      where operation = 'backup' and status = 'completed' and coalesce(backup_type, 'full') <> 'prerestore' and finished_at is not null
      order by finished_at desc limit 1`),
  );
  const failures = rowsOf<Failure>(
    await db.execute(sql`select id::text as id, triggered_by as label, operation, trigger, error, finished_at::text as finished_at from backup_run
      where status = 'failed' and finished_at > ${new Date(now.getTime() - FAILURE_LOOKBACK_HOURS * 3_600_000).toISOString()}::timestamptz
        and coalesce(backup_type, 'full') <> 'prerestore'
      order by finished_at desc limit 20`),
  );
  const lastFailureAt = failures[0]?.finished_at ?? prev.lastFailureAt ?? null;
  const overdue = c.enabled && (!last || now.getTime() - Date.parse(last.at) > hours * 3_600_000);

  const send = deps.send ?? (async (subject: string, text: string) => (await import("../seo-intel/notify")).sendSeoAlert(subject, text));
  const trySend = async (m: { subject: string; text: string }) =>
    send(m.subject, m.text).catch((err) => {
      log.warn("backup alert not sent", { operation: "backup_health", err });
      return false;
    });
  const base = siteUrl();
  const sent: string[] = [];
  const failuresSent = [...(prev.failuresSent ?? [])];
  if (c.enabled) {
    for (const f of [...failures].reverse()) {
      if (failuresSent.includes(f.id)) continue;
      if (await trySend(failureMessage(f, base))) {
        failuresSent.push(f.id);
        sent.push(`failed:${f.id}`);
      }
    }
  }
  let overdueSentFor = prev.overdueSentFor ?? null;
  const lastKey = last?.id ?? "none";
  if (!overdue) overdueSentFor = null;
  else if (overdueSentFor !== lastKey && (await trySend(overdueMessage({ at: last?.at ?? null, name: last?.name ?? null }, hours, now, base)))) {
    overdueSentFor = lastKey;
    sent.push("overdue");
  }
  if (sent.length) log.info("backup alerts sent", { operation: "backup_health", outcome: "sent", alerts: sent.join(",") });

  const state: BackupHealthState = {
    checkedAt: now.toISOString(),
    scheduled: c.enabled,
    maxAgeHours: hours,
    lastSuccessAt: last?.at ?? null,
    lastSuccessName: last?.name ?? null,
    lastFailureAt,
    overdue,
    overdueSentFor,
    failuresSent: failuresSent.slice(-20),
  };
  await db.execute(sql`update setting set value = ${JSON.stringify(state)}::jsonb, updated_at = now() where key = ${BACKUP_HEALTH_KEY}`);
  return { swept: swept.length, sent, state };
}

/** The last round's state, for the metrics scrape (null: never checked). */
export async function lastBackupHealth(db: Db): Promise<BackupHealthState | null> {
  const rows = rowsOf<{ value: BackupHealthState }>(await db.execute(sql`select value from setting where key = ${BACKUP_HEALTH_KEY}`));
  return rows[0]?.value ?? null;
}
