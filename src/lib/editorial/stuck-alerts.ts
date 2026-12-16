import { eq, sql } from "drizzle-orm";
import { getDb, schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { log } from "../log";
import { claimRound } from "../tick-claim";
import { FAILED_STATES, STATE_LABELS, type PipelineState } from "./pipeline";
import { DEFAULT_STUCK_SETTINGS, stuckSettingsSchema, type StuckSettings } from "./stuck-policy";

/**
 * Stuck items (D-192): calendar items that have sat in a failed or a waiting step longer than the owner's threshold
 * (stuck-policy.ts). Read from the calendar rows and their pipeline time; nothing is estimated. Off until the owner sets
 * a threshold.
 */
export const STUCK_SETTINGS_KEY = "editorial_stuck_alerts";
const SENT_KEY = "editorial_stuck_alerts_sent";
/** Seconds between two stuck-item checks across replicas (the worker loop runs every 30 s). */
const STUCK_ROUND_SECONDS = 25;

export { DEFAULT_STUCK_SETTINGS, STUCK_AFTER_HOURS_MAX, STUCK_AFTER_HOURS_MIN, stuckSettingsSchema, type StuckSettings } from "./stuck-policy";

/** The steps an item waits in for something else (a run, an image, a check, a person, the policy). */
export const WAITING_STATES: readonly PipelineState[] = ["article_research", "article_drafted", "images_generated", "ready_for_review", "content_validated"];

export async function getStuckSettings(db?: Db): Promise<StuckSettings> {
  db ??= await getDb();
  const [row] = await db.select().from(schema.setting).where(eq(schema.setting.key, STUCK_SETTINGS_KEY));
  const parsed = stuckSettingsSchema.safeParse({ ...DEFAULT_STUCK_SETTINGS, ...((row?.value as object | undefined) ?? {}) });
  return parsed.success ? parsed.data : DEFAULT_STUCK_SETTINGS;
}

export class StuckSettingsError extends Error {
  readonly status = 400;
  constructor(
    message: string,
    readonly issues: string[] = [],
  ) {
    super(message);
  }
}

export async function saveStuckSettings(raw: unknown, actorId: string | null) {
  const before = await getStuckSettings();
  const parsed = stuckSettingsSchema.safeParse({ ...before, ...((raw as object | null) ?? {}) });
  if (!parsed.success) throw new StuckSettingsError("The settings are not valid.", parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`));
  const db = await getDb();
  await db
    .insert(schema.setting)
    .values({ key: STUCK_SETTINGS_KEY, value: parsed.data, updatedBy: actorId })
    .onConflictDoUpdate({ target: schema.setting.key, set: { value: parsed.data, updatedBy: actorId, updatedAt: new Date() } });
  return { before, after: parsed.data };
}

export type StuckItem = {
  id: string;
  title: string;
  kind: "failed" | "waiting";
  /** The step in words: the pipeline state, "Publish requested" or "Due, not published". */
  step: string;
  since: string;
  hours: number;
  reason: string | null;
  href: string;
};

/**
 * Items stuck longer than `afterHours` (oldest first): in a failed step, in a waiting step, with a publish request still
 * pending, or scheduled and past their time without being published. Empty when the threshold is not set.
 */
export async function stuckItems(settings: StuckSettings, now = new Date(), db?: Db, limit = 50): Promise<StuckItem[]> {
  if (settings.afterHours === null) return [];
  db ??= await getDb();
  const cutoff = new Date(now.getTime() - settings.afterHours * 3_600_000).toISOString();
  const failed = [...FAILED_STATES];
  const rows = rowsOf<{ id: string; title: string; state: PipelineState; note: string | null; since: string; kind: "failed" | "waiting"; step: string | null }>(
    await db.execute(sql`
      select id, title, state, note, since, kind, step from (
        select c.id, coalesce(p.title, c.title) as title, c.pipeline_state as state, coalesce(c.pipeline_note, c.last_publish_error) as note,
          case
            when c.publish_request_at is not null then c.publish_request_at
            when c.pipeline_state = 'scheduled' then p.published_at
            else c.pipeline_at end as since,
          case when c.pipeline_state = any(${`{${failed.join(",")}}`}::text[]) then 'failed' else 'waiting' end as kind,
          case when c.publish_request_at is not null then 'request' when c.pipeline_state = 'scheduled' then 'due' else null end as step
        from seo_editorial_calendar c left join post p on p.id = c.post_id and p.deleted_at is null
        where c.status not in ('dropped', 'published') and (
          c.pipeline_state = any(${`{${[...failed, ...WAITING_STATES].join(",")}}`}::text[])
          or c.publish_request_at is not null
          or (c.pipeline_state = 'scheduled' and p.status = 'scheduled'))
      ) s where since < ${cutoff}::timestamptz
      order by since asc limit ${limit}`),
  );
  return rows.map((r) => {
    const since = new Date(r.since);
    return {
      id: r.id,
      title: r.title,
      kind: r.kind,
      step: r.step === "request" ? "Publish requested" : r.step === "due" ? "Due, not published" : (STATE_LABELS[r.state] ?? r.state),
      since: since.toISOString(),
      hours: Math.floor((now.getTime() - since.getTime()) / 3_600_000),
      reason: r.note,
      href: `/admin/calendar?open=c:${r.id}`,
    };
  });
}

/** The key an alert is sent once for: the item in this step since this time. */
const alertKey = (i: StuckItem) => `${i.id}:${i.step}:${i.since}`;

/**
 * Opt-in email (D-192): once for each item that becomes stuck, one message listing the new ones, to the editorial alert
 * recipients. Nothing is sent when the threshold or the email switch is off, or nothing new is stuck.
 */
export async function stuckAlertTick(now = new Date(), deps: { db?: Db; send?: (subject: string, text: string) => Promise<boolean> } = {}): Promise<{ sent: number }> {
  const db = deps.db ?? (await getDb());
  const settings = await getStuckSettings(db);
  if (settings.afterHours === null || !settings.email) return { sent: 0 };
  // Phase 02 (G-RUN-6): one replica per round, so two worker pods never send the same alert twice. The round is
  // claimed on the row that keeps the alerted keys, which the claim returns.
  const claimed = await claimRound(db, SENT_KEY, STUCK_ROUND_SECONDS);
  if (claimed === null) return { sent: 0 };
  const items = await stuckItems(settings, now, db, 200);
  const stored = (claimed as { keys?: unknown }).keys;
  const sent = new Set<string>(Array.isArray(stored) ? (stored as string[]) : []);
  const fresh = items.filter((i) => !sent.has(alertKey(i)));
  if (!fresh.length) return { sent: 0 };
  const { siteUrl } = await import("@/config/site");
  const base = siteUrl();
  const text = [
    `${fresh.length} editorial calendar item${fresh.length === 1 ? " has" : "s have"} been stuck for more than ${settings.afterHours} hour${settings.afterHours === 1 ? "" : "s"}:`,
    "",
    ...fresh.slice(0, 30).map((i) => `• ${i.title}\n  ${i.step} for ${i.hours} h${i.reason ? `: ${i.reason.slice(0, 300)}` : ""}\n  ${base}${i.href}`),
    ...(fresh.length > 30 ? [`…and ${fresh.length - 30} more.`] : []),
    "",
    `Calendar: ${base}/admin/calendar?status=failed`,
    "Turn these emails off in Editorial → Editorial Settings → Publishing → Editorial Notifications → Stuck items.",
  ].join("\n");
  const send = deps.send ?? (async (subject: string, body: string) => (await import("../seo-intel/notify")).sendSeoAlert(subject, body));
  const ok = await send(`Editorial calendar: ${fresh.length} stuck item${fresh.length === 1 ? "" : "s"}`, text).catch((err) => {
    log.warn("stuck item alert not sent", { operation: "editorial_stuck", err });
    return false;
  });
  if (!ok) return { sent: 0 };
  // Only the keys of items still stuck are kept: one that moves on and gets stuck again is alerted again.
  const keys = items.map(alertKey);
  await db
    .insert(schema.setting)
    .values({ key: SENT_KEY, value: { keys }, updatedBy: null })
    .onConflictDoUpdate({ target: schema.setting.key, set: { value: { keys }, updatedAt: new Date() } });
  log.info("stuck item alert sent", { operation: "editorial_stuck", count: fresh.length });
  return { sent: fresh.length };
}

const FAILED_SENT_KEY = "editorial_failed_alerts_sent";
/**
 * How far back each round looks, past the last round's time: a move into a failed step commits a little after its
 * `pipeline_at`, so a short overlap (deduplicated by key) keeps a slow commit from being missed.
 */
const FAILED_LOOKBACK_MS = 10 * 60_000;

type FailedAlertState = { since?: string; keys?: unknown };

/**
 * Final-failure notice (Phase 02, G-OBS-3): one email, as soon as items enter a failed step, listing each with its
 * reason and a link, to the editorial alert recipients. On unless the owner turns `failedEmail` off; independent of the
 * stuck threshold. One replica per round (claimRound on its own row). The first round after deployment only records
 * the time, so failures from before it are not emailed. A failed email is tried again next round. Read only apart from
 * its own `setting` row; it retries nothing (automatic retries are held, backlog row 5).
 */
export async function failedAlertTick(now = new Date(), deps: { db?: Db; send?: (subject: string, text: string) => Promise<boolean> } = {}): Promise<{ sent: number }> {
  const db = deps.db ?? (await getDb());
  const settings = await getStuckSettings(db);
  if (!settings.failedEmail) return { sent: 0 };
  const claimed = await claimRound(db, FAILED_SENT_KEY, STUCK_ROUND_SECONDS);
  if (claimed === null) return { sent: 0 };
  const state = claimed as FailedAlertState;
  const save = (value: { since: string; keys: string[] }) =>
    db.insert(schema.setting).values({ key: FAILED_SENT_KEY, value, updatedBy: null }).onConflictDoUpdate({ target: schema.setting.key, set: { value, updatedAt: new Date() } });
  if (!state.since) {
    await save({ since: now.toISOString(), keys: [] });
    return { sent: 0 };
  }
  const from = new Date(Date.parse(state.since) - FAILED_LOOKBACK_MS).toISOString();
  const rows = rowsOf<{ id: string; title: string; state: PipelineState; note: string | null; at: string }>(
    await db.execute(sql`
      select c.id, coalesce(p.title, c.title) as title, c.pipeline_state as state, coalesce(c.pipeline_note, c.last_publish_error) as note,
        c.pipeline_at as at
      from seo_editorial_calendar c left join post p on p.id = c.post_id and p.deleted_at is null
      where c.status not in ('dropped', 'published') and c.pipeline_state = any(${`{${[...FAILED_STATES].join(",")}}`}::text[])
        and c.pipeline_at > ${from}::timestamptz
      order by c.pipeline_at asc limit 200`),
  );
  const key = (r: { id: string; state: string; at: string }) => `${r.id}:${r.state}:${new Date(r.at).toISOString()}`;
  const stored = Array.isArray(state.keys) ? (state.keys as string[]) : [];
  const sent = new Set(stored);
  const fresh = rows.filter((r) => !sent.has(key(r)));
  // Keys stay only while they are inside the window, so the row does not grow.
  const windowKeys = rows.map(key).filter((k) => sent.has(k));
  if (!fresh.length) {
    await save({ since: now.toISOString(), keys: windowKeys });
    return { sent: 0 };
  }
  const { siteUrl } = await import("@/config/site");
  const base = siteUrl();
  const text = [
    `${fresh.length} editorial calendar item${fresh.length === 1 ? " has" : "s have"} failed and wait${fresh.length === 1 ? "s" : ""} for a person:`,
    "",
    ...fresh.slice(0, 30).map((r) => `• ${r.title}\n  ${STATE_LABELS[r.state] ?? r.state}${r.note ? `: ${r.note.slice(0, 300)}` : ""}\n  ${base}/admin/calendar?open=c:${r.id}`),
    ...(fresh.length > 30 ? [`…and ${fresh.length - 30} more.`] : []),
    "",
    `Calendar: ${base}/admin/calendar?status=failed`,
    "Turn these emails off in Editorial → Editorial Settings → Publishing → Editorial Notifications → Stuck items.",
  ].join("\n");
  const send = deps.send ?? (async (subject: string, body: string) => (await import("../seo-intel/notify")).sendSeoAlert(subject, body));
  const ok = await send(`Editorial calendar: ${fresh.length} failed item${fresh.length === 1 ? "" : "s"}`, text).catch((err) => {
    log.warn("failed item notice not sent", { operation: "editorial_failed", err });
    return false;
  });
  // A failed email keeps the old time, so the next round sends the same items again.
  if (!ok) return { sent: 0 };
  await save({ since: now.toISOString(), keys: [...windowKeys, ...fresh.map(key)] });
  log.info("failed item notice sent", { operation: "editorial_failed", count: fresh.length });
  return { sent: fresh.length };
}
