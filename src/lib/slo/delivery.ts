import { createHash } from "node:crypto";
import { formatNotification, notificationKey, type AlertmanagerPayload } from "../alerts/alertmanager";
import type { AlertEvent } from "./evaluate";
import { ALERT_GROUP } from "./rules";
import type { SloSpec } from "./spec";

/**
 * Delivery tests for the SLO alerts (KAN-207, D-412). Real alerts reach people through the cluster's Alertmanager and
 * the site's webhook (lib/alerts/alertmanager.ts, D-374). This module only exercises the message those alerts become,
 * and it can reach nobody but an approved test channel:
 *
 * - **Dry run by default.** Without `ALERT_TEST_CHANNEL`, or without a sender passed in by the caller, nothing is sent:
 *   each notification is rendered (the same subject and body as the webhook's email) and returned.
 * - **Test channel only.** With `ALERT_TEST_CHANNEL` set and a sender passed in, every message goes to that one
 *   channel; a caller cannot name another. No sender is wired by default, so CI and a plain run never send.
 * - **Deduplicated.** Notifications are keyed like the webhook's (`notificationKey`: group, status, each alert's
 *   fingerprint, start and end), so the same notification twice (Alertmanager retries, an HA pair) is delivered once.
 *   A firing and its later resolved notice have different keys: both are delivered.
 */

export type Sender = (channel: string, subject: string, text: string) => Promise<void>;
export type Delivery = { mode: "dry_run" | "test_channel"; channel: string | null; delivered: { key: string; subject: string; text: string }[]; duplicates: number };

const fingerprint = (alertname: string, slo: string) => createHash("sha256").update(`${alertname}|${slo}`).digest("hex").slice(0, 16);

/** The Alertmanager payload (version 4) one simulated alert transition becomes, grouped by alertname and slo. */
export function payloadFor(spec: SloSpec, e: AlertEvent, firedAt: string = e.at): AlertmanagerPayload {
  const s = spec.slis.find((x) => x.id === e.slo);
  if (!s) throw new Error(`unknown SLO ${e.slo}`);
  const labels = { alertname: e.alertname, severity: e.severity, slo: e.slo };
  const resolved = e.status === "resolved";
  return {
    version: "4",
    groupKey: `{}/{alertgroup="${ALERT_GROUP}"}:{alertname="${e.alertname}", slo="${e.slo}"}`,
    truncatedAlerts: 0,
    status: e.status,
    receiver: "slo-test",
    groupLabels: { alertname: e.alertname, slo: e.slo },
    commonLabels: labels,
    commonAnnotations: {},
    externalURL: "",
    alerts: [
      {
        status: e.status,
        labels,
        annotations: {
          summary: `${s.name}: ${e.value === null ? "unknown" : e.value} (SLI ${s.id} v${s.version}, test delivery)`,
          ...(resolved ? { recovery: `Back within the proposed SLO (${s.objective.op} ${s.objective.target}).` } : {}),
          runbook_url: `${spec.runbook}#${s.runbook_anchor}`,
        },
        startsAt: firedAt,
        endsAt: resolved ? e.at : "0001-01-01T00:00:00Z",
        generatorURL: "",
        fingerprint: fingerprint(e.alertname, e.slo),
      },
    ],
  };
}

/** The payloads of a simulated timeline: each resolved notice carries its firing's start, as Alertmanager's does. */
export function payloadsFor(spec: SloSpec, events: AlertEvent[]): AlertmanagerPayload[] {
  const started = new Map<string, string>();
  return events.map((e) => {
    if (e.status === "firing") started.set(e.alertname, e.at);
    return payloadFor(spec, e, started.get(e.alertname) ?? e.at);
  });
}

export async function deliverTestNotifications(payloads: AlertmanagerPayload[], opts: { env?: Record<string, string | undefined>; send?: Sender; seen?: Set<string> } = {}): Promise<Delivery> {
  const channel = (opts.env ?? process.env).ALERT_TEST_CHANNEL?.trim() || null;
  const mode = channel && opts.send ? "test_channel" : "dry_run";
  const seen = opts.seen ?? new Set<string>();
  const out: Delivery = { mode, channel: mode === "test_channel" ? channel : null, delivered: [], duplicates: 0 };
  for (const p of payloads) {
    const key = notificationKey(p);
    if (seen.has(key)) {
      out.duplicates++;
      continue;
    }
    seen.add(key);
    const { subject, text } = formatNotification(p);
    if (mode === "test_channel") await opts.send!(channel!, subject, text);
    out.delivered.push({ key, subject, text });
  }
  return out;
}
