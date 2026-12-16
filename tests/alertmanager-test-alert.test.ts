import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import type { Actor } from "@/lib/posts";
import { freshDb } from "./db-helpers";

/**
 * D-396 (KAN-165): Settings → Email & notifications → "Send test alert" sends one synthetic Alertmanager notification
 * through the webhook's own handling (token, validation, dedupe, email), rate-limited, admin only, every attempt audited.
 */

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
const admin: Actor = { id: "u-admin", role: "admin", label: "Admin" };
let db: Db;

beforeEach(async () => {
  db = await freshDb();
  mail.sent = [];
  mail.ok = true;
  mail.configured = true;
  vi.stubEnv("ALERTMANAGER_WEBHOOK_TOKEN", TOKEN);
  vi.stubEnv("REDIS_URL", "");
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
const auditRows = async () => (await db.select().from(schema.auditLog)).filter((a) => a.action === "alerts.test");
const send = async (actor: Actor = admin, deps = {}) => (await import("@/lib/alerts/test-alert")).sendTestAlert(actor, deps);

describe("sendTestAlert", () => {
  it("emails the alert recipients through the webhook path and records the delivery", async () => {
    const r = await send();
    expect(r).toMatchObject({ ok: true, outcome: "sent", status: 200 });
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]!.to).toBe("ops@example.com");
    expect(mail.sent[0]!.subject).toBe("[FIRING:1] MoksCmsTestAlert (test)");
    expect(mail.sent[0]!.text).toContain("Test alert sent by an admin");
    expect(mail.sent[0]!.text).not.toContain(TOKEN);
    const rows = await auditRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.detail).toEqual({ outcome: "sent", status: 200 });
    expect(JSON.stringify(rows)).not.toContain(TOKEN);
    expect(JSON.stringify(rows)).not.toContain("ops@example.com");
  });

  it("sends a second test right after the first (each has its own fingerprint, so the dedupe does not drop it)", async () => {
    expect((await send()).outcome).toBe("sent");
    expect((await send()).outcome).toBe("sent");
    expect(mail.sent).toHaveLength(2);
  });

  it("says the webhook is off when ALERTMANAGER_WEBHOOK_TOKEN is not set, and sends nothing", async () => {
    vi.stubEnv("ALERTMANAGER_WEBHOOK_TOKEN", "");
    const r = await send();
    expect(r).toMatchObject({ ok: false, outcome: "disabled", status: 404 });
    expect(r.message).toContain("ALERTMANAGER_WEBHOOK_TOKEN");
    expect(mail.sent).toEqual([]);
    expect((await auditRows())[0]!.detail).toEqual({ outcome: "disabled", status: 404 });
  });

  it("reports a token mismatch (401) when the webhook holds another token", async () => {
    const { handleWebhookRequest } = await import("@/lib/alerts/alertmanager");
    const r = await send(admin, { deliver: (req: Request) => handleWebhookRequest(req, { token: "a-different-token-in-the-site" }) });
    expect(r).toMatchObject({ ok: false, outcome: "unauthorized", status: 401 });
    expect(r.message).toContain("401");
    expect(mail.sent).toEqual([]);
  });

  it("reports a failing mail provider (SMTP refusing) as failed, with what to check", async () => {
    mail.ok = false;
    const r = await send();
    expect(r).toMatchObject({ ok: false, outcome: "failed", status: 503 });
    expect(r.message).toContain("Send test email");
  });

  it("reports no mail provider and no recipients separately", async () => {
    mail.configured = false;
    const noProvider = await send();
    expect(noProvider).toMatchObject({ ok: false, outcome: "no_recipients", status: 200 });
    expect(noProvider.message).toContain("no email provider");
    mail.configured = true;
    await recipients([]);
    const noOne = await send();
    expect(noOne.message).toContain("no alert recipients");
    expect(mail.sent).toEqual([]);
    expect((await auditRows()).map((a) => a.detail)).toEqual([
      { outcome: "no_recipients", status: 200, reason: "mail_not_configured" },
      { outcome: "no_recipients", status: 200, reason: "no_recipients" },
    ]);
  });

  it("allows 3 tests per 10 minutes for the whole site, and audits the refused one", async () => {
    for (let i = 0; i < 3; i++) expect((await send()).outcome).toBe("sent");
    const r = await send({ id: "u-other", role: "admin", label: "Other admin" });
    expect(r).toMatchObject({ ok: false, outcome: "rate_limited", status: null });
    expect(mail.sent).toHaveLength(3);
    expect((await auditRows()).map((a) => (a.detail as { outcome: string }).outcome)).toEqual(["sent", "sent", "sent", "rate_limited"]);
  });

  it("is for admins only", async () => {
    await expect(send({ id: "u-au", role: "author", label: "Author" })).rejects.toMatchObject({ status: 403 });
    expect(mail.sent).toEqual([]);
    expect(await auditRows()).toEqual([]);
  });

  it("builds a valid version 4 payload with nothing taken from user input", async () => {
    const { testAlertPayload } = await import("@/lib/alerts/test-alert");
    const { alertmanagerPayload } = await import("@/lib/alerts/alertmanager");
    const p = alertmanagerPayload.parse(testAlertPayload(new Date("2026-12-16T08:00:00Z"), "abc"));
    expect(p.alerts[0]!.fingerprint).toBe("test-abc");
    expect(p.alerts[0]!.startsAt).toBe("2026-12-16T08:00:00.000Z");
  });
});
