import { createECDH, createHmac, createCipheriv, createPrivateKey, generateKeyPairSync, randomBytes, sign } from "node:crypto";

/**
 * Web Push without a third-party service or library (D-187): the message encryption of RFC 8291 (aes128gcm, RFC 8188)
 * and the VAPID sender identification of RFC 8292, with node:crypto only. The browser's push service (Google's for
 * Chrome, Mozilla's for Firefox, Apple's for Safari) carries the encrypted message; it cannot read it.
 *
 * Keys are base64url: the public key is the uncompressed P-256 point (65 bytes, what the browser's
 * `applicationServerKey` takes), the private key its 32-byte scalar.
 */

export type VapidKeys = { publicKey: string; privateKey: string };
export type PushTarget = { endpoint: string; p256dh: string; auth: string };

export const b64u = {
  encode: (b: Buffer | Uint8Array) => Buffer.from(b).toString("base64url"),
  decode: (s: string) => Buffer.from(s, "base64url"),
};

/** A new VAPID key pair (P-256). */
export function generateVapidKeys(): VapidKeys {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = privateKey.export({ format: "jwk" });
  const pub = Buffer.concat([Buffer.from([0x04]), b64u.decode(jwk.x!), b64u.decode(jwk.y!)]);
  return { publicKey: b64u.encode(pub), privateKey: jwk.d! };
}

/** Whether a pair is well formed: a 65-byte uncompressed point and a 32-byte scalar that belong together. */
export function validVapidKeys(keys: VapidKeys): boolean {
  try {
    const pub = b64u.decode(keys.publicKey);
    const priv = b64u.decode(keys.privateKey);
    if (pub.length !== 65 || pub[0] !== 0x04 || priv.length !== 32) return false;
    const ecdh = createECDH("prime256v1");
    ecdh.setPrivateKey(priv);
    return ecdh.getPublicKey().equals(pub);
  } catch {
    return false;
  }
}

function privateKeyObject(keys: VapidKeys) {
  const pub = b64u.decode(keys.publicKey);
  return createPrivateKey({
    format: "jwk",
    key: { kty: "EC", crv: "P-256", d: keys.privateKey, x: b64u.encode(pub.subarray(1, 33)), y: b64u.encode(pub.subarray(33, 65)) },
  });
}

/**
 * The Authorization header of RFC 8292: a JWT signed with ES256 for the push service's origin, valid 12 hours (the
 * limit is 24), and the public key. `subject` is a mailto: or https: contact the push service can use.
 */
export function vapidAuthorization(endpoint: string, keys: VapidKeys, subject: string, now = Date.now()): string {
  const aud = new URL(endpoint).origin;
  const header = b64u.encode(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64u.encode(Buffer.from(JSON.stringify({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })));
  const unsigned = `${header}.${claims}`;
  const signature = sign("sha256", Buffer.from(unsigned), { key: privateKeyObject(keys), dsaEncoding: "ieee-p1363" });
  return `vapid t=${unsigned}.${b64u.encode(signature)}, k=${keys.publicKey}`;
}

const hmac = (key: Buffer, data: Buffer) => createHmac("sha256", key).update(data).digest();
/** HKDF-Expand with one block (every output here is at most 32 bytes). */
const expand = (prk: Buffer, info: Buffer, length: number) => hmac(prk, Buffer.concat([info, Buffer.from([0x01])])).subarray(0, length);

/** Largest plaintext in one record: 4096-byte records, minus the 16-byte tag and the delimiter. */
export const MAX_PLAINTEXT = 4096 - 16 - 1 - 86;

/**
 * RFC 8291: encrypt `plaintext` to one browser subscription. Returns the body to POST (aes128gcm: salt, record size,
 * the sender's ephemeral public key, then one record). `ephemeral` and `salt` are for tests only.
 */
export function encryptPayload(target: Pick<PushTarget, "p256dh" | "auth">, plaintext: Buffer, opts: { ephemeralPrivate?: Buffer; salt?: Buffer } = {}): Buffer {
  if (plaintext.length > MAX_PLAINTEXT) throw new Error(`push payload too large (${plaintext.length} bytes)`);
  const uaPublic = b64u.decode(target.p256dh);
  const authSecret = b64u.decode(target.auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) throw new Error("invalid subscription key");
  if (authSecret.length !== 16) throw new Error("invalid subscription auth secret");

  const ecdh = createECDH("prime256v1");
  if (opts.ephemeralPrivate) ecdh.setPrivateKey(opts.ephemeralPrivate);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const ecdhSecret = ecdh.computeSecret(uaPublic);

  const prkKey = hmac(authSecret, ecdhSecret);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0", "latin1"), uaPublic, asPublic]);
  const ikm = expand(prkKey, keyInfo, 32);

  const salt = opts.salt ?? randomBytes(16);
  const prk = hmac(salt, ikm);
  const cek = expand(prk, Buffer.from("Content-Encoding: aes128gcm\0", "latin1"), 16);
  const nonce = expand(prk, Buffer.from("Content-Encoding: nonce\0", "latin1"), 12);

  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  // One record, the last: the plaintext and the 0x02 delimiter, no padding.
  const ciphertext = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([0x02])])), cipher.final(), cipher.getAuthTag()]);

  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, ciphertext]);
}
