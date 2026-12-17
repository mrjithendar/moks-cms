import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import type { Jwks } from "@/lib/lab-cloud/oidc";
import type { SandboxRegistry } from "@/lib/lab-cloud/model";
import type { AssumeRequest, AssumeResult, CloudIdentityAdapter } from "@/lib/lab-cloud/sts";

/**
 * Fixtures for the Lab cloud tests (KAN-208..210): a local OIDC issuer (a P-256 key pair, a JWKS and signed projected
 * tokens), a sandbox registry with obviously fake account ids, and a fake STS adapter that records what it was asked.
 * Nothing here reaches a cloud.
 */
export const SANDBOX = "000000000000";
export const OTHER_SANDBOX = "222222222222";
export const PRODUCTION = "111111111111";
export const ISSUER = "https://oidc.lab.example.test";
export const AUDIENCE = "sts.amazonaws.com";
export const SUBJECT = "system:serviceaccount:moks:lab-cloud-broker";
export const ROLE = `arn:aws:iam::${SANDBOX}:role/moks-lab-broker`;
/** Look like real credential material, so a leak would be caught by the redaction tests. */
export const FAKE_CREDS = { accessKeyId: "ASIAFAKEFAKEFAKEFAKE", secretAccessKey: "fakeSecretAccessKey/0123456789abcdefghijklmn", sessionToken: "FakeSessionTokenValue0123456789ABCDEFGHIJ" };

export const REGISTRY: SandboxRegistry = {
  version: 7,
  sandbox: [
    { provider: "aws", accountRef: SANDBOX, tenant: "team-a" },
    { provider: "aws", accountRef: OTHER_SANDBOX, tenant: "team-b" },
  ],
  production: [{ provider: "aws", accountRef: PRODUCTION }],
};

export function issuer() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = { ...(publicKey.export({ format: "jwk" }) as object), kid: "k1", alg: "ES256", use: "sig" };
  const jwks: Jwks = { keys: [jwk] };
  const token = (claims: Record<string, unknown> = {}, key: KeyObject = privateKey) => {
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: "ES256", kid: "k1", typ: "JWT" })).toString("base64url");
    const payload = Buffer.from(JSON.stringify({ iss: ISSUER, aud: [AUDIENCE], sub: SUBJECT, iat: now, exp: now + 600, ...claims })).toString("base64url");
    const sig = sign("sha256", Buffer.from(`${header}.${payload}`), { key, dsaEncoding: "ieee-p1363" }).toString("base64url");
    return `${header}.${payload}.${sig}`;
  };
  return { jwks, token, privateKey };
}

export function fakeSts(answer: (req: AssumeRequest) => AssumeResult = (req) => okAnswer(SANDBOX, req)) {
  const calls: AssumeRequest[] = [];
  const adapter: CloudIdentityAdapter = {
    provider: "aws",
    supported: true,
    assume: async (req) => {
      calls.push(req);
      return answer(req);
    },
  };
  return { adapter, calls };
}

export function okAnswer(account: string, req: AssumeRequest, seconds = req.durationSeconds): AssumeResult {
  return {
    ok: true,
    credentials: { ...FAKE_CREDS, expiration: new Date(Date.now() + seconds * 1000) },
    identity: { account, arn: `arn:aws:sts::${account}:assumed-role/moks-lab-broker/${req.sessionName}` },
  };
}

export const brokerOn = { enabled: true, issuer: ISSUER, audience: AUDIENCE, subject: SUBJECT, jwksFile: "/var/run/fake/jwks.json", tokenFile: "/var/run/fake/token", sessionSeconds: 900 };
