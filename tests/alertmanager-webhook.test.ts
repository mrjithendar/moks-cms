import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";

/** D-373: Alertmanager's webhook (POST /api/alerts/alertmanager) becomes one email through sendSeoAlert. */

vi.mock("server-only", () => ({}));
const mail = vi.hoisted(() => ({ sent: [] as { to: string; subject: string; text: string }[], ok: true, configured: true }));
vi.mock("@/lib/mail", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mail")>()),
  mailConfigured: async () => mail.configured,
  sendMail: async (to: string, subject: string, text: string) => {
    mail.sent.push({ to, subject, text });
    return mail.ok;
  },
}));

const TOKEN = "test-alertmanager-token-0123456789";
let db: Db;

beforeEach(async () => {
  db = await freshDb();
  mail.sent = [];
  mail.ok = true;
  mail.configured = true;
  vi.stubEnv("ALERTMANAGER_WEBHOOK_TOKEN", TOKEN);
  await recipients(["ops@example.com"]);
});
afterEach(() => {
  setDbForTests(undefined);
  vi.unstubAllEnvs();
});

async function recipients(list: string[]) {
  await db.execute(sql`insert into setting (key, value) values ('seo', ${JSON.stringify({ reports: { recipients: list } })}::jsonb)
    on conflict (key) do update set value = excluded.value`);
}

function payload(status: "firing" | "resolved" = "firing", over: Record<string, unknown> = {}) {
  const alert = (n: number) => ({
    status,
    labels: { alertname: "SiteDown", severity: "critical", instance: `web-${n}:9464`, job: "web" },
    annotations: { summary: `Pod web-${n} not scraped`, description: "No pod scraped for 5 minutes.", runbook_url: "https://example.test/runbooks#site-down" },
    startsAt: "2026-12-16T10:00:00Z",
    endsAt: status === "resolved" ? "2026-12-16T10:20:00Z" : "0001-01-01T00:00:00Z",
    generatorURL: "http://prometheus.example.test/graph?g0.expr=up",
    fingerprint: `fp${n}`,
  });
  return {
    version: "4",
    groupKey: '{}:{alertname="SiteDown"}',
    truncatedAlerts: 0,
    status,
    receiver: "web-email",
    groupLabels: { alertname: "SiteDown" },
    commonLabels: { alertname: "SiteDown", severity: "critical", job: "web" },
    commonAnnotations: {},
    externalURL: "http://alertmanager.example.test",
    alerts: [alert(1), alert(2)],
    ...over,
  };
}

async function post(body: unknown, auth: string | null = `Bearer ${TOKEN}`) {
  const { POST } = await import("@/app/api/alerts/alertmanager/route");
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (auth !== null) headers.authorization = auth;
  return POST(new Request("https://example.test/api/alerts/alertmanager", { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) }));
}

describe("POST /api/alerts/alertmanager", () => {
  it("is off (404) when ALERTMANAGER_WEBHOOK_TOKEN is not set", async () => {
    vi.stubEnv("ALERTMANAGER_WEBHOOK_TOKEN", "");
    expect((await post(payload())).status).toBe(404);
    expect(mail.sent).toEqual([]);
  });

  it("refuses a missing or wrong token (401)", async () => {
    expect((await post(payload(), null)).status).toBe(401);
    expect((await post(payload(), "Bearer wrong")).status).toBe(401);
    expect((await post(payload(), TOKEN)).status).toBe(401);
    expect(mail.sent).toEqual([]);
  });

  it("refuses a body that is not a version 4 payload (400) and one over the size cap (413)", async () => {
    expect((await post("not json")).status).toBe(400);
    expect((await post({ ...payload(), version: "3" })).status).toBe(400);
    expect((await post({ ...payload(), alerts: [] })).status).toBe(400);
    expect((await post({ ...payload(), alerts: [{ status: "burning" }] })).status).toBe(400);
    expect((await post("x".repeat(256 * 1024 + 1))).status).toBe(413);
    expect(mail.sent).toEqual([]);
  });

  it("sends one email for a firing notification, with what to act on", async () => {
    const res = await post(payload());
    expect(res.status).toBe(200);
    expect(mail.sent).toHaveLength(1);
    const [m] = mail.sent;
    expect(m!.to).toBe("ops@example.com");
    expect(m!.subject).toBe("[FIRING:2] SiteDown (critical)");
    expect(m!.text).toContain("FIRING SiteDown (critical)");
    expect(m!.text).toContain("Summary: Pod web-1 not scraped");
    expect(m!.text).toContain("Description: No pod scraped for 5 minutes.");
    expect(m!.text).toContain("Started: 2026-12-16T10:00:00Z");
    expect(m!.text).not.toContain("Ended:");
    expect(m!.text).toContain("Runbook: https://example.test/runbooks#site-down");
    expect(m!.text).toContain("Source: http://prometheus.example.test/graph?g0.expr=up");
    expect(m!.text).toContain("Alertmanager: http://alertmanager.example.test");
    expect(m!.text).not.toContain(TOKEN);
  });

  it("sends the same notification once within the window, and again once the window has passed (a repeat_interval reminder)", async () => {
    expect((await post(payload())).status).toBe(200);
    expect((await post(payload())).status).toBe(200);
    expect(mail.sent).toHaveLength(1);
    // Hours later Alertmanager sends the same group again as a reminder: that one goes out.
    await db.execute(sql`update setting set updated_at = now() - interval '3 hours' where key like 'alertmanager_notification:%'`);
    expect((await post(payload())).status).toBe(200);
    expect(mail.sent).toHaveLength(2);
  });

  it("sends the resolved notification of the same group", async () => {
    await post(payload("firing"));
    const res = await post(payload("resolved"));
    expect(res.status).toBe(200);
    expect(mail.sent).toHaveLength(2);
    expect(mail.sent[1]!.subject).toBe("[RESOLVED] SiteDown (critical)");
    expect(mail.sent[1]!.text).toContain("RESOLVED SiteDown (critical)");
    expect(mail.sent[1]!.text).toContain("Ended: 2026-12-16T10:20:00Z");
  });

  it("answers 503 when sending fails, and the retry sends", async () => {
    mail.ok = false;
    expect((await post(payload())).status).toBe(503);
    mail.ok = true;
    expect((await post(payload())).status).toBe(200);
    expect(mail.sent.filter((m) => m.subject.startsWith("[FIRING"))).toHaveLength(2);
  });

  it("answers 200 without sending when there is no recipient or no mail provider (retrying cannot help)", async () => {
    await recipients([]);
    expect((await post(payload())).status).toBe(200);
    mail.configured = false;
    await recipients(["ops@example.com"]);
    expect((await post({ ...payload(), groupKey: "other" })).status).toBe(200);
    expect(mail.sent).toEqual([]);
  });

  it("counts each outcome in moks_alertmanager_notifications_total", async () => {
    const { renderMetrics } = await import("@/lib/metrics");
    const count = async (outcome: string) => Number(new RegExp(`moks_alertmanager_notifications_total\\{outcome="${outcome}"\\} (\\d+)`).exec(await renderMetrics())?.[1] ?? 0);
    const before = { sent: await count("sent"), duplicate: await count("duplicate"), unauthorized: await count("unauthorized") };
    await post(payload());
    await post(payload());
    await post(payload(), "Bearer nope");
    expect(await count("sent")).toBe(before.sent + 1);
    expect(await count("duplicate")).toBe(before.duplicate + 1);
    expect(await count("unauthorized")).toBe(before.unauthorized + 1);
  });
});

describe("notification formatting and keys", () => {
  it("lists at most 20 alerts and says how many more there are", async () => {
    const { formatNotification, alertmanagerPayload } = await import("@/lib/alerts/alertmanager");
    const base = payload();
    const alerts = Array.from({ length: 25 }, (_, i) => ({ ...base.alerts[0]!, fingerprint: `f${i}` }));
    const { subject, text } = formatNotification(alertmanagerPayload.parse({ ...base, alerts, truncatedAlerts: 3 }));
    expect(subject).toBe("[FIRING:28] SiteDown (critical)");
    expect(text.match(/^FIRING SiteDown/gm)).toHaveLength(20);
    expect(text).toContain("…and 8 more alerts not listed here.");
  });

  it("keeps the subject on one line whatever the labels say", async () => {
    const { formatNotification, alertmanagerPayload } = await import("@/lib/alerts/alertmanager");
    const p = alertmanagerPayload.parse({ ...payload(), groupLabels: { alertname: "Bad\r\nBcc: x@example.com" } });
    expect(formatNotification(p).subject).not.toMatch(/[\r\n]/);
  });

  it("gives the same key whatever the order of the alerts, and a different one when an alert starts again", async () => {
    const { notificationKey, alertmanagerPayload } = await import("@/lib/alerts/alertmanager");
    const p = payload();
    const a = notificationKey(alertmanagerPayload.parse(p));
    expect(notificationKey(alertmanagerPayload.parse({ ...p, alerts: [...p.alerts].reverse() }))).toBe(a);
    expect(notificationKey(alertmanagerPayload.parse({ ...p, alerts: [{ ...p.alerts[0]!, startsAt: "2026-12-16T12:00:00Z" }, p.alerts[1]] }))).not.toBe(a);
    expect(notificationKey(alertmanagerPayload.parse(payload("resolved")))).not.toBe(a);
  });

  it("keeps no more than one claim row per notification, and prunes old ones", async () => {
    await post(payload());
    await db.execute(sql`update setting set updated_at = now() - interval '2 days' where key like 'alertmanager_notification:%'`);
    await post({ ...payload(), groupKey: "another" });
    const rows = rowsOf<{ key: string }>(await db.execute(sql`select key from setting where key like 'alertmanager_notification:%'`));
    expect(rows).toHaveLength(1);
  });
});
