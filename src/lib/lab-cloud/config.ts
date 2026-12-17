import { readFile } from "node:fs/promises";
import type { Jwks } from "./oidc";
import { MAX_SESSION_SECONDS, MIN_SESSION_SECONDS } from "./model";

/**
 * Broker configuration from the environment (KAN-208, D-413). Everything is off by default:
 * - LAB_CLOUD_CREDENTIALS=on lets the broker issue sessions at all (default off: every request is refused, nothing is
 *   called). Only the owner turns it on, after the account is approved and enabled.
 * - LAB_CLOUD_OIDC_ISSUER, LAB_CLOUD_OIDC_AUDIENCE (default sts.amazonaws.com), LAB_CLOUD_OIDC_SUBJECT (the broker's
 *   own service account, system:serviceaccount:<namespace>:<name>), LAB_CLOUD_OIDC_JWKS_FILE (the issuer's public keys,
 *   mounted read-only) and LAB_CLOUD_TOKEN_FILE (the projected service-account token) say which workload identity the
 *   broker presents. Without them the broker reports "trust missing" and calls nothing.
 * - LAB_CLOUD_SESSION_SECONDS: session length, 900 to 3600 (default 900).
 * None of these is a secret; the token file is read per request and never logged.
 */
export type BrokerConfig = {
  enabled: boolean;
  issuer: string | null;
  audience: string;
  subject: string | null;
  jwksFile: string | null;
  tokenFile: string | null;
  sessionSeconds: number;
};

export function brokerConfig(env: Record<string, string | undefined> = process.env): BrokerConfig {
  const n = Number(env.LAB_CLOUD_SESSION_SECONDS ?? MIN_SESSION_SECONDS);
  return {
    enabled: env.LAB_CLOUD_CREDENTIALS === "on",
    issuer: env.LAB_CLOUD_OIDC_ISSUER?.trim() || null,
    audience: env.LAB_CLOUD_OIDC_AUDIENCE?.trim() || "sts.amazonaws.com",
    subject: env.LAB_CLOUD_OIDC_SUBJECT?.trim() || null,
    jwksFile: env.LAB_CLOUD_OIDC_JWKS_FILE?.trim() || null,
    tokenFile: env.LAB_CLOUD_TOKEN_FILE?.trim() || null,
    sessionSeconds: Number.isFinite(n) ? Math.min(MAX_SESSION_SECONDS, Math.max(MIN_SESSION_SECONDS, Math.round(n))) : MIN_SESSION_SECONDS,
  };
}

/** What the broker needs to present a workload identity, or what is missing (shown as "trust missing"). */
export function federationGaps(c: BrokerConfig): string[] {
  const out: string[] = [];
  if (!c.issuer) out.push("LAB_CLOUD_OIDC_ISSUER");
  if (!c.subject) out.push("LAB_CLOUD_OIDC_SUBJECT");
  if (!c.jwksFile) out.push("LAB_CLOUD_OIDC_JWKS_FILE");
  if (!c.tokenFile) out.push("LAB_CLOUD_TOKEN_FILE");
  return out;
}

export async function readJwks(file: string): Promise<Jwks> {
  const v = JSON.parse(await readFile(file, "utf8")) as Jwks;
  if (!v || !Array.isArray(v.keys)) throw new Error("The JWKS file has no keys.");
  return v;
}

export async function readToken(file: string): Promise<string> {
  return (await readFile(file, "utf8")).trim();
}
