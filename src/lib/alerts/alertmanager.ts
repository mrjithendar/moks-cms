import { runtimeEnv } from "@/lib/runtime-env";
import { createHash, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Db } from "@/db";
import { log } from "../log";
import { readBodyTextOrNull } from "../read-body";
import { recordAlertmanagerNotification, type AlertmanagerOutcome } from "../metrics";
import { sendSeoAlertResult, type SeoAlertResult } from "../seo-intel/notify";
import { claimRound } from "../tick-claim";

/**
 * Alertmanager webhook receiver (D-374, G-OBS-1): `POST /api/alerts/alertmanager`.
 *
 * Prometheus rules fire in the cluster; Alertmanager (configured in the cluster repository) groups them and POSTs one
 * notification (webhook payload version "4") here. Each notification becomes one email through the site's existing
 * alert path (seo-intel/notify.ts sendSeoAlert: the editorial alert recipients, the admin-configured mail provider).
 *
 * - Off unless ALERTMANAGER_WEBHOOK_TOKEN is set (404). Alertmanager sends it as `Authorization: Bearer <token>`;
 *   a missing or wrong token is 401. The token is compared in constant time and never logged.
 * - The body is capped (MAX_BODY_CHARS) and validated; the email lists at most MAX_ALERTS_IN_EMAIL alerts.
 * - Duplicates: Alertmanager retries on any non-2xx answer, and with several web replicas or an HA Alertmanager pair
 *   the same notification can arrive twice. A notification's key (group, status, and each alert's fingerprint with its
 *   start and end) is claimed on a `setting` row (claimRound, one conditional insert, safe across replicas): a second
 *   copy within DEDUPE_WINDOW_SECONDS is answered 200 without an email. Alertmanager's repeat_interval reminders come
 *   hours later and are sent again. A failed send gives the claim back so the retry can send.
 * - Answers: 200 when sent or a duplicate; 200 with a warning when there is no recipient or no mail provider
 *   (a retry cannot help); 503 when every send failed, so Alertmanager retries (its retries are bounded).
 */

export const MAX_BODY_CHARS = 256 * 1024;
export const MAX_ALERTS_IN_EMAIL = 20;
/** Copies of the same notification within this window send one email. Shorter than any sensible repeat_interval. */
export const DEDUPE_WINDOW_SECONDS = 10 * 60;
const KEY_PREFIX = "alertmanager_notification:";
/** Claim rows older than this are deleted (they can no longer suppress anything). */
const PRUNE_AFTER_SECONDS = 24 * 60 * 60;
/** Upper bound on alerts accepted in one payload (the body cap already bounds it; this keeps the key hash cheap). */
const MAX_ALERTS = 1000;

const labels = z.record(z.string(), z.string()).default({});
const alert = z.object({
  status: z.enum(["firing", "resolved"]),
  labels,
  annotations: labels,
  startsAt: z.string().max(64).default(""),
  endsAt: z.string().max(64).default(""),
  generatorURL: z.string().max(2048).default(""),
  fingerprint: z.string().max(128).default(""),
});
export const alertmanagerPayload = z.object({
  version: z.literal("4"),
  groupKey: z.string().max(4096),
  truncatedAlerts: z.number().int().min(0).default(0),
  status: z.enum(["firing", "resolved"]),
  receiver: z.string().max(512).default(""),
  groupLabels: labels,
  commonLabels: labels,
  commonAnnotations: labels,
  externalURL: z.string().max(2048).default(""),
  alerts: z.array(alert).min(1).max(MAX_ALERTS),
});
export type AlertmanagerPayload = z.infer<typeof alertmanagerPayload>;
type Alert = AlertmanagerPayload["alerts"][number];

/** The configured token, or null when the receiver is off. */
export function webhookToken(env: Record<string, string | undefined> = process.env): string | null {
  return env.ALERTMANAGER_WEBHOOK_TOKEN?.trim() || null;
}

/** `Authorization: Bearer <token>` against the configured token, in constant time (both sides hashed to equal length). */
export function authorized(header: string | null, token: string): boolean {
  const m = /^Bearer\s+(.+)$/i.exec(header?.trim() ?? "");
  const given = createHash("sha256").update(m?.[1]?.trim() ?? "").digest();
  const expected = createHash("sha256").update(token).digest();
  return timingSafeEqual(given, expected) && !!m;
}

/** The same notification (group, status, and each alert's fingerprint, start and end) always gives the same key. */
export function notificationKey(p: AlertmanagerPayload): string {
  const alerts = p.alerts.map((a) => `${a.fingerprint || stableLabels(a.labels)}|${a.status}|${a.startsAt}|${a.endsAt}`).sort();
  return createHash("sha256").update(JSON.stringify([p.groupKey, p.status, alerts])).digest("hex").slice(0, 40);
}

const stableLabels = (l: Record<string, string>) => JSON.stringify(Object.entries(l).sort(([a], [b]) => a.localeCompare(b)));

/** One line, no control characters, at most `max` characters: label and annotation values come from rule authors. */
const line = (s: string, max = 300) => {
  const t = s.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};
/** A multi-line annotation (description), kept readable but bounded. */
const block = (s: string, max = 1000) => {
  const t = s.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, " ").trim();
  return (t.length > max ? `${t.slice(0, max - 1)}…` : t).replace(/\n/g, "\n    ");
};
/** Alertmanager sends 0001-01-01T00:00:00Z for "not set". */
const isSet = (ts: string) => !!ts && !ts.startsWith("0001-");

function alertName(p: AlertmanagerPayload): string {
  const named = p.groupLabels.alertname || p.commonLabels.alertname;
  if (named) return line(named, 120);
  const names = [...new Set(p.alerts.map((a) => a.labels.alertname).filter((n): n is string => !!n))];
  if (!names.length) return "alert";
  return line(names.slice(0, 3).join(", ") + (names.length > 3 ? ` and ${names.length - 3} more` : ""), 120);
}

const SHOWN_LABELS_SKIPPED = new Set(["alertname", "severity"]);

function alertText(a: Alert): string {
  const name = a.labels.alertname ? line(a.labels.alertname, 120) : "alert";
  const severity = a.labels.severity ? ` (${line(a.labels.severity, 40)})` : "";
  const out = [`${a.status.toUpperCase()} ${name}${severity}`];
  if (a.annotations.summary) out.push(`  Summary: ${line(a.annotations.summary)}`);
  if (a.annotations.description) out.push(`  Description: ${block(a.annotations.description)}`);
  const other = Object.entries(a.labels)
    .filter(([k]) => !SHOWN_LABELS_SKIPPED.has(k))
    .sort(([x], [y]) => x.localeCompare(y))
    .slice(0, 8)
    .map(([k, v]) => `${line(k, 60)}=${line(v, 120)}`);
  if (other.length) out.push(`  Labels: ${other.join(", ")}`);
  if (isSet(a.startsAt)) out.push(`  Started: ${line(a.startsAt, 64)}`);
  if (a.status === "resolved" && isSet(a.endsAt)) out.push(`  Ended: ${line(a.endsAt, 64)}`);
  // KAN-207 (D-412): the SLO alerts say what their recovery means; shown on the resolved notice only.
  if (a.status === "resolved" && a.annotations.recovery) out.push(`  Recovery: ${line(a.annotations.recovery)}`);
  if (a.annotations.runbook_url) out.push(`  Runbook: ${line(a.annotations.runbook_url, 2048)}`);
  if (a.generatorURL) out.push(`  Source: ${line(a.generatorURL, 2048)}`);
  return out.join("\n");
}

/** Subject and plain-text body of the one email a notification becomes. */
export function formatNotification(p: AlertmanagerPayload): { subject: string; text: string } {
  const firing = p.alerts.filter((a) => a.status === "firing").length + (p.status === "firing" ? p.truncatedAlerts : 0);
  const severity = p.commonLabels.severity ? ` (${line(p.commonLabels.severity, 40)})` : "";
  const subject = line(`${p.status === "firing" ? `[FIRING:${firing}]` : "[RESOLVED]"} ${alertName(p)}${severity}`, 200);
  const shown = p.alerts.slice(0, MAX_ALERTS_IN_EMAIL);
  const hidden = p.alerts.length - shown.length + p.truncatedAlerts;
  const resolved = p.alerts.length - p.alerts.filter((a) => a.status === "firing").length;
  const counts = [firing ? `${firing} firing` : "", resolved ? `${resolved} resolved` : ""].filter(Boolean).join(", ");
  const text = [
    `Alertmanager notification: ${counts || p.status}.`,
    "",
    ...shown.map(alertText).flatMap((t) => [t, ""]),
    ...(hidden > 0 ? [`…and ${hidden} more alert${hidden === 1 ? "" : "s"} not listed here.`, ""] : []),
    ...(p.externalURL ? [`Alertmanager: ${line(p.externalURL, 2048)}`] : []),
    "One email per Alertmanager notification; reminders follow its repeat_interval.",
  ].join("\n");
  return { subject, text };
}

/** `reason` says why a 200 sent nothing (`no_recipients` or `mail_not_configured`); the admin test alert shows it. */
export type WebhookResult = { status: number; body: string; outcome: AlertmanagerOutcome | "disabled"; reason?: string };

type Deps = {
  db?: Db;
  send?: (subject: string, text: string) => Promise<SeoAlertResult>;
  windowSeconds?: number;
};

/**
 * Handle one validated notification body (the route has already checked the token and the size).
 * Returns the HTTP answer; records the outcome metric and one log line.
 */
export async function deliverNotification(raw: string, deps: Deps = {}): Promise<WebhookResult> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return finish({ status: 400, body: "Invalid JSON.", outcome: "invalid" });
  }
  const r = alertmanagerPayload.safeParse(parsed);
  if (!r.success) return finish({ status: 400, body: "Not an Alertmanager webhook payload (version 4).", outcome: "invalid" });
  const p = r.data;
  const fields = { receiver: line(p.receiver, 100), alertStatus: p.status, alerts: p.alerts.length, truncatedAlerts: p.truncatedAlerts, alertname: alertName(p) };

  const db = deps.db ?? (await getDb());
  const key = `${KEY_PREFIX}${notificationKey(p)}`;
  if ((await claimRound(db, key, deps.windowSeconds ?? DEDUPE_WINDOW_SECONDS)) === null) {
    return finish({ status: 200, body: "Duplicate; already handled.", outcome: "duplicate" }, fields);
  }
  // Old claims can no longer suppress anything; keep the table small.
  await db.execute(sql`delete from setting where key like ${`${KEY_PREFIX}%`} and updated_at < now() - make_interval(secs => ${PRUNE_AFTER_SECONDS})`).catch(() => undefined);

  const { subject, text } = formatNotification(p);
  let result: SeoAlertResult;
  try {
    result = await (deps.send ?? ((s: string, t: string) => sendSeoAlertResult(s, t)))(subject, text);
  } catch (error) {
    log.warn("alertmanager notification: sending threw", { operation: "alertmanager_webhook", errorType: error instanceof Error ? error.name : "unknown" });
    result = "failed";
  }
  if (result === "failed") {
    // Give the claim back so Alertmanager's retry can send.
    await db.execute(sql`delete from setting where key = ${key}`).catch(() => undefined);
    return finish({ status: 503, body: "Sending failed; retry.", outcome: "failed" }, fields);
  }
  if (result !== "sent") return finish({ status: 200, body: `Not sent: ${result}.`, outcome: "no_recipients", reason: result }, { ...fields, reason: result });
  return finish({ status: 200, body: "Sent.", outcome: "sent" }, fields);
}

/**
 * One webhook request, as the route answers it: off (404) without a token, 401 on a missing or wrong token, 413 over
 * the size cap, then deliverNotification. The route and the admin test alert (lib/alerts/test-alert.ts, D-396) both
 * go through here, so the test exercises the same token check, validation, dedupe and email path.
 * `token` overrides the environment (tests); undefined reads ALERTMANAGER_WEBHOOK_TOKEN.
 */
export async function handleWebhookRequest(req: Request, deps: Deps & { token?: string | null } = {}): Promise<WebhookResult> {
  const token = deps.token === undefined ? webhookToken(await runtimeEnv()) : deps.token;
  if (!token) return { status: 404, body: "Not found.", outcome: "disabled" };
  if (!authorized(req.headers.get("authorization"), token)) return finish({ status: 401, body: "Unauthorized.", outcome: "unauthorized" });
  // Authorised, but still stop reading at the limit, with or without a Content-Length.
  const raw = await readBodyTextOrNull(req, MAX_BODY_CHARS);
  if (raw === null) return finish({ status: 413, body: "Too large.", outcome: "invalid" });
  return deliverNotification(raw, deps);
}

/** Records the metric and the log line for any answer (no token, no recipient addresses). */
export function finish(r: WebhookResult, fields: Record<string, unknown> = {}): WebhookResult {
  if (r.outcome !== "disabled") recordAlertmanagerNotification(r.outcome);
  const level = r.outcome === "sent" || r.outcome === "duplicate" ? "info" : "warn";
  log[level]("alertmanager notification", { operation: "alertmanager_webhook", outcome: r.outcome, status: r.status, ...fields });
  return r;
}
