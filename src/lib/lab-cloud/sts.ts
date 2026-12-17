import type { Provider } from "./model";

/**
 * Cloud identity adapters for the credential broker (KAN-208, D-413). One interface for every provider: exchange the
 * broker's workload identity token for temporary credentials on one role, and report whose identity they are. Only AWS
 * is implemented (STS AssumeRoleWithWebIdentity, which needs no request signing: the token is the proof). Azure and GCP
 * adapters refuse with "unsupported" and call nothing.
 *
 * NOT WIRED by default: the broker uses the AWS adapter only with LAB_CLOUD_CREDENTIALS=on, a configured issuer, JWKS
 * and token file, and an enabled, approved account in the sandbox registry. Tests use a fake adapter or a fake fetch.
 */

export type TemporaryCredentials = { accessKeyId: string; secretAccessKey: string; sessionToken: string; expiration: Date };
export type CloudIdentity = { account: string; arn: string };
export type AssumeRequest = { roleArn: string; webIdentityToken: string; sessionName: string; durationSeconds: number; region: string; sessionPolicy?: string };
export type AssumeError = "trust_missing" | "invalid_token" | "unsupported" | "throttled" | "error";
export type AssumeResult = { ok: true; credentials: TemporaryCredentials; identity: CloudIdentity } | { ok: false; error: AssumeError; code: string; message: string };

export interface CloudIdentityAdapter {
  readonly provider: Provider;
  readonly supported: boolean;
  assume(req: AssumeRequest): Promise<AssumeResult>;
}

export function unsupportedAdapter(provider: Provider): CloudIdentityAdapter {
  return {
    provider,
    supported: false,
    assume: async () => ({ ok: false, error: "unsupported", code: "Unsupported", message: `${provider} workload identity federation is not implemented (D-413).` }),
  };
}

const tag = (xml: string, name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1]?.trim() ?? null;
const unescape = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/** AWS error codes that mean the account's identity provider or the role's trust policy does not accept the token. */
const TRUST_CODES = new Set(["AccessDenied", "IDPRejectedClaim", "InvalidIdentityToken", "IDPCommunicationError"]);

/** `arn:aws:sts::<account>:assumed-role/<role>/<session>` → the account. */
export function accountOfArn(arn: string): string | null {
  return /^arn:aws:(sts|iam)::(\d{12}):/.exec(arn)?.[2] ?? null;
}

/** Parse an STS AssumeRoleWithWebIdentity response body (XML, the Query API). Exported for tests. */
export function parseAssumeResponse(status: number, body: string): AssumeResult {
  if (status >= 200 && status < 300) {
    const accessKeyId = tag(body, "AccessKeyId");
    const secretAccessKey = tag(body, "SecretAccessKey");
    const sessionToken = tag(body, "SessionToken");
    const expiration = tag(body, "Expiration");
    const arn = tag(body, "Arn");
    const account = arn ? accountOfArn(unescape(arn)) : null;
    if (!accessKeyId || !secretAccessKey || !sessionToken || !expiration || !arn || !account) return { ok: false, error: "error", code: "MalformedResponse", message: "STS answered without credentials or an assumed-role ARN." };
    const exp = new Date(expiration);
    if (Number.isNaN(exp.getTime())) return { ok: false, error: "error", code: "MalformedResponse", message: "STS answered an unreadable expiration." };
    return { ok: true, credentials: { accessKeyId, secretAccessKey: unescape(secretAccessKey), sessionToken: unescape(sessionToken), expiration: exp }, identity: { account, arn: unescape(arn) } };
  }
  const code = tag(body, "Code") ?? `HTTP${status}`;
  const message = unescape(tag(body, "Message") ?? "").slice(0, 300);
  const error: AssumeError = TRUST_CODES.has(code) ? "trust_missing" : code === "ExpiredTokenException" ? "invalid_token" : code === "Throttling" || status === 429 ? "throttled" : "error";
  return { ok: false, error, code, message };
}

/**
 * The AWS adapter: one POST to the regional STS endpoint. No SDK and no signing (AssumeRoleWithWebIdentity is
 * authenticated by the token). The session policy narrows the role to one experiment and region.
 */
export function awsStsAdapter(opts: { fetchImpl?: typeof fetch; endpoint?: (region: string) => string; timeoutMs?: number } = {}): CloudIdentityAdapter {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const endpoint = opts.endpoint ?? ((region: string) => `https://sts.${region}.amazonaws.com/`);
  return {
    provider: "aws",
    supported: true,
    async assume(req) {
      const form = new URLSearchParams({
        Action: "AssumeRoleWithWebIdentity",
        Version: "2011-06-15",
        RoleArn: req.roleArn,
        RoleSessionName: req.sessionName,
        WebIdentityToken: req.webIdentityToken,
        DurationSeconds: String(req.durationSeconds),
        ...(req.sessionPolicy ? { Policy: req.sessionPolicy } : {}),
      });
      try {
        const res = await fetchImpl(endpoint(req.region), {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8", accept: "application/xml" },
          body: form.toString(),
          signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
        });
        return parseAssumeResponse(res.status, await res.text());
      } catch (e) {
        return { ok: false, error: "error", code: "Unreachable", message: (e as Error).name === "TimeoutError" ? "STS did not answer in time." : "STS could not be reached." };
      }
    },
  };
}

export function adapterFor(provider: Provider, aws: () => CloudIdentityAdapter = () => awsStsAdapter()): CloudIdentityAdapter {
  return provider === "aws" ? aws() : unsupportedAdapter(provider);
}
