import "server-only";
import { count, eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { log } from "../log";
import { seal, unseal, type Sealed } from "../secrets";
import { b64u, encryptPayload, generateVapidKeys, validVapidKeys, vapidAuthorization, type PushTarget, type VapidKeys } from "./crypto";

/**
 * Browser notifications for new posts (D-187): the readers' subscriptions, the site's VAPID keys and delivery.
 *
 * Keys: the pair saved in Settings → Email & notifications → Browser notifications (or VAPID_PUBLIC_KEY and
 * VAPID_PRIVATE_KEY in the deployment) when both are set and belong together; otherwise a pair the site generates once
 * and keeps in the database (setting `web-push-vapid`, the private key sealed with SETTINGS_ENCRYPTION_KEY). Changing
 * keys ends every existing subscription: readers have to allow notifications again.
 */

const VAPID_SETTING = "web-push-vapid";

/**
 * Push services a subscription may point at. The site POSTs to the endpoint a browser hands it, so an endpoint is
 * accepted only on the browsers' own push services (Chrome/Edge via FCM, Firefox, Safari, Windows), never an internal
 * or arbitrary address.
 */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^(?:[a-z0-9-]+\.)*push\.services\.mozilla\.com$/, /^(?:[a-z0-9-]+\.)*push\.apple\.com$/, /^(?:[a-z0-9-]+\.)*notify\.windows\.com$/];

export function allowedEndpoint(endpoint: string): boolean {
  if (endpoint.length > 1000) return false;
  try {
    const u = new URL(endpoint);
    return u.protocol === "https:" && !u.port && !u.username && !u.password && PUSH_HOSTS.some((h) => h.test(u.hostname));
  } catch {
    return false;
  }
}

/** Shape check of what the browser's PushSubscription.toJSON() gives. */
export function parseSubscription(raw: unknown): PushTarget | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  const endpoint = typeof r.endpoint === "string" ? r.endpoint : "";
  const p256dh = typeof r.keys?.p256dh === "string" ? r.keys.p256dh : "";
  const auth = typeof r.keys?.auth === "string" ? r.keys.auth : "";
  if (!allowedEndpoint(endpoint)) return null;
  if (!/^[A-Za-z0-9_-]{80,100}$/.test(p256dh) || !/^[A-Za-z0-9_-]{16,32}$/.test(auth)) return null;
  const key = b64u.decode(p256dh);
  if (key.length !== 65 || key[0] !== 0x04 || b64u.decode(auth).length !== 16) return null;
  return { endpoint, p256dh, auth };
}

/** The keys to sign with: the configured pair, else the stored one, else a new one stored now (once across replicas). */
export async function vapidKeys(configured: { publicKey: string; privateKey: string }): Promise<VapidKeys> {
  if (configured.publicKey && configured.privateKey) {
    if (validVapidKeys(configured)) return configured;
    log.warn("configured VAPID keys are not a valid pair; using the site's own", { operation: "web_push" });
  }
  const db = await getDb();
  const read = async () => {
    const [row] = await db.select().from(schema.setting).where(eq(schema.setting.key, VAPID_SETTING));
    const v = row?.value as { publicKey?: string; privateKey?: Sealed } | undefined;
    if (!v?.publicKey || !v.privateKey) return null;
    const keys = { publicKey: v.publicKey, privateKey: unseal(v.privateKey) };
    return validVapidKeys(keys) ? keys : null;
  };
  const stored = await read();
  if (stored) return stored;
  const fresh = generateVapidKeys();
  await db
    .insert(schema.setting)
    .values({ key: VAPID_SETTING, value: { publicKey: fresh.publicKey, privateKey: seal(fresh.privateKey) }, updatedBy: "web-push" })
    .onConflictDoNothing();
  const now = await read();
  if (!now) throw new Error("could not store the VAPID keys");
  return now;
}

export async function saveSubscription(target: PushTarget): Promise<void> {
  const db = await getDb();
  await db
    .insert(schema.pushSubscription)
    .values(target)
    .onConflictDoUpdate({ target: schema.pushSubscription.endpoint, set: { p256dh: target.p256dh, auth: target.auth, failures: 0 } });
}

export async function removeSubscription(endpoint: string): Promise<void> {
  const db = await getDb();
  await db.delete(schema.pushSubscription).where(eq(schema.pushSubscription.endpoint, endpoint));
}

export async function subscriberCount(): Promise<number> {
  const db = await getDb();
  const [r] = await db.select({ n: count() }).from(schema.pushSubscription);
  return Number(r?.n ?? 0);
}

export type PushMessage = { title: string; body: string; url: string; icon?: string; tag?: string };
export type PushResult = { sent: number; removed: number; failed: number };

type Fetch = typeof fetch;

/** One delivery. "gone" = the push service no longer knows the subscription (404/410): remove it. */
export async function deliver(target: PushTarget, payload: Buffer, keys: VapidKeys, subject: string, fetchImpl: Fetch = fetch): Promise<"ok" | "gone" | "failed"> {
  try {
    const res = await fetchImpl(target.endpoint, {
      method: "POST",
      headers: {
        Authorization: vapidAuthorization(target.endpoint, keys, subject),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: String(24 * 3600),
        Urgency: "normal",
      },
      body: new Uint8Array(encryptPayload(target, payload)),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 404 || res.status === 410) return "gone";
    return res.ok ? "ok" : "failed";
  } catch {
    return "failed";
  }
}

const MAX_FAILURES = 10;

/**
 * Send one notification to every subscribed browser, 10 at a time. Subscriptions the push service reports gone are
 * removed; one that keeps failing is removed after 10 failures in a row. Logs counts only, never endpoints.
 */
export async function sendToAll(message: PushMessage, opts: { keys: VapidKeys; subject: string; fetchImpl?: Fetch; concurrency?: number }): Promise<PushResult> {
  const db = await getDb();
  const payload = Buffer.from(JSON.stringify(message));
  const result: PushResult = { sent: 0, removed: 0, failed: 0 };
  const pageSize = 500;
  let lastId: string | null = null;
  for (;;) {
    const rows: (typeof schema.pushSubscription.$inferSelect)[] = await db
      .select()
      .from(schema.pushSubscription)
      .where(lastId ? sql`${schema.pushSubscription.id} > ${lastId}` : sql`true`)
      .orderBy(schema.pushSubscription.id)
      .limit(pageSize);
    if (!rows.length) break;
    lastId = rows[rows.length - 1]!.id;
    const queue = [...rows];
    const worker = async () => {
      for (let row = queue.shift(); row; row = queue.shift()) {
        const outcome = await deliver(row, payload, opts.keys, opts.subject, opts.fetchImpl);
        if (outcome === "ok") {
          result.sent++;
          await db.update(schema.pushSubscription).set({ lastSuccessAt: new Date(), failures: 0 }).where(eq(schema.pushSubscription.id, row.id));
        } else if (outcome === "gone" || row.failures + 1 >= MAX_FAILURES) {
          result.removed++;
          await db.delete(schema.pushSubscription).where(eq(schema.pushSubscription.id, row.id));
        } else {
          result.failed++;
          await db.update(schema.pushSubscription).set({ failures: row.failures + 1 }).where(eq(schema.pushSubscription.id, row.id));
        }
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, opts.concurrency ?? 10) }, worker));
    if (rows.length < pageSize) break;
  }
  log.info("browser notifications sent", { operation: "web_push", ...result });
  return result;
}
