import { createHmac, timingSafeEqual } from "node:crypto";
import { isProductionEnv } from "@/config/site";

/**
 * Signed, expiring links for confirming an account erasure, and the keyed hash of an email address kept after one
 * (D-139). Both use a key derived from BETTER_AUTH_SECRET (required in production by lib/auth.ts), so nobody without
 * the server's secret can make a link or recompute a hash. The link is `<request id>.<expiry, unix seconds>.<HMAC>`;
 * the signature covers the request, the account and the expiry, and the request row decides whether it was used.
 */

/** How long an erasure confirmation link works (a security window, like a password-reset link's). */
export const ERASURE_LINK_HOURS = 24;

function key(purpose: string): Buffer {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret && isProductionEnv()) throw new Error("BETTER_AUTH_SECRET is required in production.");
  return createHmac("sha256", secret || "development-only-secret-not-for-production-use-000").update(`moks-privacy:${purpose}`).digest();
}

const signature = (requestId: string, userId: string, exp: number) => createHmac("sha256", key("erase-link")).update(`erase|${requestId}|${userId}|${exp}`).digest("base64url");

/** The token for one erasure request; `expiresAt` is stored on the request too. */
export function signErasureToken(requestId: string, userId: string, expiresAt: Date): string {
  const exp = Math.floor(expiresAt.getTime() / 1000);
  return `${requestId}.${exp}.${signature(requestId, userId, exp)}`;
}

export type ParsedToken = { requestId: string; exp: number; sig: string };

/** The parts of a token, or null when it is not shaped like one (checked before any database read). */
export function parseErasureToken(token: unknown): ParsedToken | null {
  if (typeof token !== "string" || token.length > 200) return null;
  const m = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(\d{9,12})\.([A-Za-z0-9_-]{43})$/.exec(token);
  return m ? { requestId: m[1]!, exp: Number(m[2]), sig: m[3]! } : null;
}

/** Whether the token was signed by this server for this request and account (constant-time comparison). */
export function erasureSignatureValid(t: ParsedToken, userId: string): boolean {
  const expected = Buffer.from(signature(t.requestId, userId, t.exp));
  const given = Buffer.from(t.sig);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export const normalEmail = (email: string) => email.trim().toLowerCase();

/** Keyed hash of an address: lets an admin confirm an address was erased without the address being stored. */
export function emailHash(email: string): string {
  return createHmac("sha256", key("email-hash")).update(normalEmail(email)).digest("hex");
}
