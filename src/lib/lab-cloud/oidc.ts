import { createPublicKey, verify, type JsonWebKey } from "node:crypto";

/**
 * Workload identity token checks for the credential broker (KAN-208, D-413). The token is the Kubernetes projected
 * service-account token of the broker's own service account (never a Lab pod's), issued by the cluster's OIDC issuer
 * for the audience the cloud trust policy expects (sts.amazonaws.com for AWS). The broker checks it before asking the
 * cloud, so a wrong issuer, audience or subject, an expired token or a bad signature is refused with a reason instead
 * of a cloud error. The cloud checks it again against the account's identity provider. No dependency: node:crypto.
 */

export type Jwk = JsonWebKey & { kid?: string; alg?: string; use?: string };
export type Jwks = { keys: Jwk[] };
export type TokenExpectations = { issuer: string; audience: string; subject?: string | null; jwks: Jwks; now?: Date; skewSeconds?: number };
export type TokenClaims = { iss: string; sub: string; aud: string | string[]; exp: number; iat?: number; nbf?: number };
export type TokenRefusal = "malformed" | "unsupported_alg" | "unknown_key" | "bad_signature" | "wrong_issuer" | "wrong_audience" | "wrong_subject" | "expired" | "not_yet_valid";
export type TokenCheck = { ok: true; claims: TokenClaims } | { ok: false; reason: TokenRefusal };

const b64 = (s: string) => Buffer.from(s, "base64url");
const parse = (s: string): Record<string, unknown> | null => {
  try {
    const v = JSON.parse(b64(s).toString("utf8")) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

const ALGS: Record<string, { hash: string; ec: boolean }> = { RS256: { hash: "sha256", ec: false }, ES256: { hash: "sha256", ec: true } };

export function verifyWorkloadToken(token: string, x: TokenExpectations): TokenCheck {
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((p) => !/^[A-Za-z0-9_-]*$/.test(p))) return { ok: false, reason: "malformed" };
  const header = parse(parts[0]!);
  const payload = parse(parts[1]!);
  if (!header || !payload) return { ok: false, reason: "malformed" };
  const alg = ALGS[String(header.alg)];
  if (!alg) return { ok: false, reason: "unsupported_alg" };
  const key = x.jwks.keys.find((k) => (header.kid === undefined || k.kid === header.kid) && (!k.alg || k.alg === header.alg));
  if (!key) return { ok: false, reason: "unknown_key" };
  let good = false;
  try {
    const pub = createPublicKey({ key, format: "jwk" });
    good = verify(alg.hash, Buffer.from(`${parts[0]}.${parts[1]}`), alg.ec ? { key: pub, dsaEncoding: "ieee-p1363" } : pub, b64(parts[2]!));
  } catch {
    good = false;
  }
  if (!good) return { ok: false, reason: "bad_signature" };
  const claims = payload as unknown as TokenClaims;
  if (claims.iss !== x.issuer) return { ok: false, reason: "wrong_issuer" };
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(x.audience)) return { ok: false, reason: "wrong_audience" };
  if (x.subject && claims.sub !== x.subject) return { ok: false, reason: "wrong_subject" };
  const now = Math.floor((x.now ?? new Date()).getTime() / 1000);
  const skew = x.skewSeconds ?? 30;
  if (typeof claims.exp !== "number" || claims.exp + skew <= now) return { ok: false, reason: "expired" };
  if (typeof claims.nbf === "number" && claims.nbf - skew > now) return { ok: false, reason: "not_yet_valid" };
  return { ok: true, claims };
}
