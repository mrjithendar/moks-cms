import { createDecipheriv, createECDH, createHmac, createPublicKey, verify } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { b64u, encryptPayload, generateVapidKeys, validVapidKeys, vapidAuthorization } from "@/lib/web-push/crypto";
import { allowedEndpoint, parseSubscription, removeSubscription, saveSubscription, sendToAll, subscriberCount, vapidKeys } from "@/lib/web-push/service";
import { freshDb } from "./db-helpers";

/** Browser notifications without a third-party service (D-187): lib/web-push. */

vi.mock("server-only", () => ({}));

const hmac = (key: Buffer, data: Buffer) => createHmac("sha256", key).update(data).digest();

/** The browser's side of RFC 8291, written apart from the code under test. */
function decrypt(body: Buffer, uaPrivate: Buffer, auth: Buffer): string {
  const salt = body.subarray(0, 16);
  const rs = body.readUInt32BE(16);
  const idlen = body[20]!;
  const asPublic = body.subarray(21, 21 + idlen);
  const cipher = body.subarray(21 + idlen);
  expect(rs).toBe(4096);
  const ua = createECDH("prime256v1");
  ua.setPrivateKey(uaPrivate);
  const secret = ua.computeSecret(asPublic);
  const prkKey = hmac(auth, secret);
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from("WebPush: info\0"), ua.getPublicKey(), asPublic, Buffer.from([1])])).subarray(0, 32);
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01", "latin1")).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01", "latin1")).subarray(0, 12);
  const d = createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(cipher.subarray(cipher.length - 16));
  const plain = Buffer.concat([d.update(cipher.subarray(0, cipher.length - 16)), d.final()]);
  expect(plain[plain.length - 1]).toBe(2); // the last-record delimiter
  return plain.subarray(0, plain.length - 1).toString();
}

function browser() {
  const ua = createECDH("prime256v1");
  ua.generateKeys();
  const auth = Buffer.from("0123456789abcdef");
  return { ua, auth, p256dh: b64u.encode(ua.getPublicKey()), authB64: b64u.encode(auth) };
}

describe("message encryption (RFC 8291)", () => {
  // RFC 8291 Appendix A.
  const vector = {
    plaintext: "When I grow up, I want to be a watermelon",
    asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
    uaPrivate: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
    uaPublic: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
    salt: "DGv6ra1nlYgDCS1FRnbzlw",
    auth: "BTBZMqHH6r4Tts7J_aSIgg",
    body: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
  };

  it("matches the RFC's worked example byte for byte", () => {
    expect(decrypt(b64u.decode(vector.body), b64u.decode(vector.uaPrivate), b64u.decode(vector.auth))).toBe(vector.plaintext);
    const body = encryptPayload({ p256dh: vector.uaPublic, auth: vector.auth }, Buffer.from(vector.plaintext), { ephemeralPrivate: b64u.decode(vector.asPrivate), salt: b64u.decode(vector.salt) });
    expect(b64u.encode(body)).toBe(vector.body);
  });

  it("a browser can read what it is sent, with a new key and salt each time", () => {
    const b = browser();
    const msg = JSON.stringify({ title: "A new post", url: "https://jithendar.com/blog/x" });
    const one = encryptPayload({ p256dh: b.p256dh, auth: b.authB64 }, Buffer.from(msg));
    const two = encryptPayload({ p256dh: b.p256dh, auth: b.authB64 }, Buffer.from(msg));
    expect(one.equals(two)).toBe(false);
    expect(decrypt(one, b.ua.getPrivateKey(), b.auth)).toBe(msg);
  });
});

describe("VAPID (RFC 8292)", () => {
  it("makes key pairs that check out, and rejects a mismatched pair", () => {
    const a = generateVapidKeys();
    const b = generateVapidKeys();
    expect(validVapidKeys(a)).toBe(true);
    expect(b64u.decode(a.publicKey)).toHaveLength(65);
    expect(validVapidKeys({ publicKey: a.publicKey, privateKey: b.privateKey })).toBe(false);
    expect(validVapidKeys({ publicKey: "nope", privateKey: "nope" })).toBe(false);
  });

  it("signs a token for the push service's origin that verifies with the public key", () => {
    const keys = generateVapidKeys();
    const now = Date.UTC(2026, 11, 11);
    const header = vapidAuthorization("https://fcm.googleapis.com/fcm/send/abc", keys, "mailto:me@example.com", now);
    const m = /^vapid t=([^,]+), k=(.+)$/.exec(header)!;
    expect(m[2]).toBe(keys.publicKey);
    const [h, p, s] = m[1]!.split(".");
    expect(JSON.parse(b64u.decode(h!).toString())).toEqual({ typ: "JWT", alg: "ES256" });
    const claims = JSON.parse(b64u.decode(p!).toString());
    expect(claims).toEqual({ aud: "https://fcm.googleapis.com", exp: now / 1000 + 12 * 3600, sub: "mailto:me@example.com" });
    const pub = b64u.decode(keys.publicKey);
    const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: b64u.encode(pub.subarray(1, 33)), y: b64u.encode(pub.subarray(33)) }, format: "jwk" });
    expect(verify("sha256", Buffer.from(`${h}.${p}`), { key, dsaEncoding: "ieee-p1363" }, b64u.decode(s!))).toBe(true);
  });
});

describe("subscriptions", () => {
  it("accepts only the browsers' push services", () => {
    expect(allowedEndpoint("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(allowedEndpoint("https://updates.push.services.mozilla.com/wpush/v2/abc")).toBe(true);
    expect(allowedEndpoint("https://web.push.apple.com/abc")).toBe(true);
    expect(allowedEndpoint("http://fcm.googleapis.com/fcm/send/abc")).toBe(false);
    expect(allowedEndpoint("https://fcm.googleapis.com:8443/x")).toBe(false);
    expect(allowedEndpoint("https://evil.example/fcm.googleapis.com")).toBe(false);
    expect(allowedEndpoint("https://fcm.googleapis.com.evil.example/x")).toBe(false);
    expect(allowedEndpoint("https://169.254.169.254/latest")).toBe(false);
  });

  it("checks the keys a browser sends", () => {
    const b = browser();
    const good = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: b.p256dh, auth: b.authB64 } };
    expect(parseSubscription(good)).toEqual({ endpoint: good.endpoint, p256dh: b.p256dh, auth: b.authB64 });
    expect(parseSubscription({ ...good, keys: { p256dh: b.p256dh.slice(0, 40), auth: b.authB64 } })).toBeNull();
    expect(parseSubscription({ ...good, keys: { p256dh: b.p256dh, auth: "short" } })).toBeNull();
    expect(parseSubscription({ ...good, endpoint: "https://example.com/push" })).toBeNull();
    expect(parseSubscription(null)).toBeNull();
  });
});

describe("sending (database)", () => {
  let db: Db;
  beforeEach(async () => {
    db = await freshDb();
  });
  afterEach(() => setDbForTests(undefined));

  it("keeps one stored key pair when none is configured, and prefers a configured one", async () => {
    const first = await vapidKeys({ publicKey: "", privateKey: "" });
    const again = await vapidKeys({ publicKey: "", privateKey: "" });
    expect(again).toEqual(first);
    expect(validVapidKeys(first)).toBe(true);
    const [row] = await db.select().from(schema.setting);
    expect(JSON.stringify(row!.value)).not.toContain(first.privateKey);
    const configured = generateVapidKeys();
    expect(await vapidKeys(configured)).toEqual(configured);
  });

  it("delivers to each browser, removes gone ones and counts failures", async () => {
    const browsers = [browser(), browser(), browser()];
    const endpoints = ["https://fcm.googleapis.com/fcm/send/ok", "https://fcm.googleapis.com/fcm/send/gone", "https://fcm.googleapis.com/fcm/send/down"];
    for (const [i, b] of browsers.entries()) await saveSubscription({ endpoint: endpoints[i]!, p256dh: b.p256dh, auth: b.authB64 });
    await saveSubscription({ endpoint: endpoints[0]!, p256dh: browsers[0]!.p256dh, auth: browsers[0]!.authB64 }); // the same browser again
    expect(await subscriberCount()).toBe(3);

    const seen: { url: string; headers: Record<string, string>; body: Buffer }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen.push({ url, headers: init.headers as Record<string, string>, body: Buffer.from(init.body as Uint8Array) });
      return new Response(null, { status: url.endsWith("/ok") ? 201 : url.endsWith("/gone") ? 410 : 503 });
    }) as unknown as typeof fetch;
    const keys = generateVapidKeys();
    const r = await sendToAll({ title: "New post", body: "About things", url: "https://jithendar.com/blog/x" }, { keys, subject: "mailto:me@example.com", fetchImpl });
    expect(r).toEqual({ sent: 1, removed: 1, failed: 1 });
    expect(await subscriberCount()).toBe(2);
    const ok = seen.find((s) => s.url.endsWith("/ok"))!;
    expect(ok.headers["Content-Encoding"]).toBe("aes128gcm");
    expect(ok.headers.TTL).toBe("86400");
    expect(JSON.parse(decrypt(ok.body, browsers[0]!.ua.getPrivateKey(), browsers[0]!.auth))).toMatchObject({ title: "New post", url: "https://jithendar.com/blog/x" });
    const [down] = await db.select().from(schema.pushSubscription).where((await import("drizzle-orm")).eq(schema.pushSubscription.endpoint, endpoints[2]!));
    expect(down!.failures).toBe(1);

    await removeSubscription(endpoints[0]!);
    expect(await subscriberCount()).toBe(1);
  });
});
