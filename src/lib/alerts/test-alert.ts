import { runtimeEnv } from "@/lib/runtime-env";
import { randomUUID } from "node:crypto";
import { audit } from "../audit";
import { log } from "../log";
import { PostError, type Actor } from "../posts";
import { hit } from "../rate-limit";
import { handleWebhookRequest, webhookToken, type WebhookResult } from "./alertmanager";

/**
 * Admin test alert (D-396, KAN-165): Settings → Email & notifications → Test message → "Send test alert".
 *
 * Builds one synthetic Alertmanager notification (payload version 4) and sends it through the webhook's own handling,
 * handleWebhookRequest, with the configured ALERTMANAGER_WEBHOOK_TOKEN: the same token check, validation, dedupe claim,
 * email formatting, recipients and mail provider that a real Alertmanager notification uses. So a test that arrives
 * proves the site half of the alert path. It does not prove that Alertmanager in the cluster holds the same token and
 * can reach the site: that half is checked with amtool (docs/OBSERVABILITY.md, "Testing alert delivery").
 *
 * - Admins only (PostError 403 otherwise).
 * - At most TEST_ALERT_MAX per TEST_ALERT_WINDOW_SECONDS for the whole site (rate_limit table / Redis, shared by
 *   replicas): each test is a real email to every alert recipient.
 * - Every attempt, refused or not, is one audit row `alerts.test` with the outcome and the HTTP status the webhook
 *   answered (never the token, never a recipient address), plus the webhook's own log line and its counter
 *   `moks_alertmanager_notifications_total{outcome}` (test sends are counted there too).
 * - Each test has its own fingerprint, so two tests a minute apart both send (the 10-minute dedupe is for copies).
 */

export const TEST_ALERT_NAME = "MoksCmsTestAlert";
export const TEST_ALERT_MAX = 3;
export const TEST_ALERT_WINDOW_SECONDS = 10 * 60;
const RATE_KEY = "alertmanager-test-alert";

export type TestAlertOutcome = WebhookResult["outcome"] | "rate_limited";
export type TestAlertResult = { ok: boolean; outcome: TestAlertOutcome; status: number | null; message: string };

/** The synthetic notification: one firing alert, unique fingerprint, no labels or annotations from user input. */
export function testAlertPayload(now: Date, id: string) {
  const startsAt = now.toISOString();
  return {
    version: "4" as const,
    groupKey: `{}:{alertname="${TEST_ALERT_NAME}",test_id="${id}"}`,
    truncatedAlerts: 0,
    status: "firing" as const,
    receiver: "admin-test",
    groupLabels: { alertname: TEST_ALERT_NAME },
    commonLabels: { alertname: TEST_ALERT_NAME, severity: "test" },
    commonAnnotations: {},
    externalURL: "",
    alerts: [
      {
        status: "firing" as const,
        labels: { alertname: TEST_ALERT_NAME, severity: "test", source: "admin-settings" },
        annotations: {
          summary: "Test alert sent by an admin from Settings → Email & notifications. No action is needed.",
          description:
            "This synthetic Alertmanager notification went through the site's alert webhook handling, recipients and email provider. " +
            "If it reached you, that part of the alert path works. Whether Alertmanager in the cluster can reach the site is checked separately (docs/OBSERVABILITY.md, Testing alert delivery).",
        },
        startsAt,
        endsAt: "0001-01-01T00:00:00Z",
        generatorURL: "",
        fingerprint: `test-${id}`,
      },
    ],
  };
}

/** What the admin reads for each answer of the webhook. Actionable, no token, no addresses. */
export function describeResult(r: WebhookResult): TestAlertResult {
  const base = { outcome: r.outcome, status: r.status };
  switch (r.outcome) {
    case "sent":
      return { ...base, ok: true, message: "Test alert sent to the editorial alert recipients. Check that it arrived (and not in spam)." };
    case "disabled":
      return {
        ...base,
        ok: false,
        message:
          "The Alertmanager webhook is off: ALERTMANAGER_WEBHOOK_TOKEN is not set in the site's deployment, so Alertmanager's notifications are refused (404) and nothing was sent. Set the same token in the site's secret and in Alertmanager's, then restart the site.",
      };
    case "unauthorized":
      return { ...base, ok: false, message: "The webhook refused the token (401). The site's token and the one this test used differ; restart the site after changing ALERTMANAGER_WEBHOOK_TOKEN." };
    case "no_recipients":
      return r.reason === "mail_not_configured"
        ? { ...base, ok: false, message: "Nothing was sent: no email provider is set up. Save and test a provider in Settings → Integrations → Email delivery." }
        : { ...base, ok: false, message: "Nothing was sent: there are no alert recipients. Add report or draft digest recipients in Settings → Email & notifications → Sender & notifications." };
    case "failed":
      return { ...base, ok: false, message: "Sending failed: the email provider refused the message or could not be reached. Use “Send test email” above to see the provider's error. Alertmanager would retry this." };
    case "duplicate":
      return { ...base, ok: false, message: "This test was treated as a copy of one already sent and nothing went out. Try again." };
    case "invalid":
      return { ...base, ok: false, message: "The webhook refused the test notification as invalid. This is a bug; the error has been logged." };
  }
}

type Deps = {
  token?: string | null;
  now?: () => Date;
  id?: () => string;
  allow?: (key: string, max: number, windowSeconds: number) => Promise<boolean>;
  deliver?: (req: Request, token: string | null) => Promise<WebhookResult>;
  record?: (actor: Actor, detail: Record<string, unknown>) => Promise<void>;
};

/** Send one test alert through the webhook path (see the top of this file). */
export async function sendTestAlert(actor: Actor, deps: Deps = {}): Promise<TestAlertResult> {
  if (actor.role !== "admin") throw new PostError("Only admins can send a test alert.", 403);
  const record = deps.record ?? ((a: Actor, detail: Record<string, unknown>) => audit(a, "alerts.test", "alertmanager", detail));

  if (!(await (deps.allow ?? hit)(RATE_KEY, TEST_ALERT_MAX, TEST_ALERT_WINDOW_SECONDS))) {
    const result: TestAlertResult = {
      ok: false,
      outcome: "rate_limited",
      status: null,
      message: `At most ${TEST_ALERT_MAX} test alerts every ${TEST_ALERT_WINDOW_SECONDS / 60} minutes (each one emails every alert recipient). Try again later.`,
    };
    await record(actor, { outcome: result.outcome });
    log.warn("alertmanager test alert", { operation: "alertmanager_test", outcome: result.outcome });
    return result;
  }

  const token = deps.token === undefined ? webhookToken(await runtimeEnv()) : deps.token;
  const body = JSON.stringify(testAlertPayload((deps.now ?? (() => new Date()))(), (deps.id ?? randomUUID)()));
  const req = new Request("http://localhost/api/alerts/alertmanager", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token ?? ""}` },
    body,
  });
  let r: WebhookResult;
  try {
    r = await (deps.deliver ?? ((q: Request, t: string | null) => handleWebhookRequest(q, { token: t })))(req, token);
  } catch (error) {
    log.warn("alertmanager test alert: delivery threw", { operation: "alertmanager_test", errorType: error instanceof Error ? error.name : "unknown" });
    r = { status: 503, body: "Sending failed; retry.", outcome: "failed" };
  }
  const result = describeResult(r);
  await record(actor, { outcome: result.outcome, status: result.status, ...(r.reason ? { reason: r.reason } : {}) });
  log[result.ok ? "info" : "warn"]("alertmanager test alert", { operation: "alertmanager_test", outcome: result.outcome, status: result.status, ...(r.reason ? { reason: r.reason } : {}) });
  return result;
}
