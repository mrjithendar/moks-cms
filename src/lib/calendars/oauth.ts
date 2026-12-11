import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { absoluteUrl } from "@/config/site";
import { derivedSecret } from "../secrets";
import { CalendarProviderError } from "./types";

/**
 * OAuth 2.0 (authorization code, with a refresh token) for the two calendar providers that need it (D-186). The
 * admin presses Connect, signs in at Google or Microsoft and allows calendar access; the refresh token is sealed with
 * SETTINGS_ENCRYPTION_KEY in calendar_connection.credentials and never leaves the server.
 *
 * The OAuth apps are the site owner's to create ("Requires manual configuration", docs/CALENDARS.md):
 * - Google: GOOGLE_CALENDAR_CLIENT_ID / GOOGLE_CALENDAR_CLIENT_SECRET (a Web application client with the Google
 *   Calendar API enabled). Without them the sign-in client (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET) is used, if its
 *   redirect URIs include this callback.
 * - Microsoft: MICROSOFT_CALENDAR_CLIENT_ID / MICROSOFT_CALENDAR_CLIENT_SECRET and MICROSOFT_CALENDAR_TENANT (a
 *   Microsoft Entra app registration; "common" by default: work, school and personal accounts).
 * Redirect URI for both: <SITE_URL>/api/admin/calendars/oauth/callback.
 */
export type OAuthProvider = "google" | "microsoft";

export const CALLBACK_PATH = "/api/admin/calendars/oauth/callback";
export const callbackUrl = () => absoluteUrl(CALLBACK_PATH);

export const OAUTH_SCOPES: Record<OAuthProvider, string> = {
  // List the account's calendars (to pick one) and read and write events; nothing else of the account.
  google: "https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events",
  // offline_access: a refresh token. User.Read: the account's address, shown next to the connection.
  microsoft: "offline_access User.Read Calendars.ReadWrite",
};

type Client = { clientId: string; clientSecret: string; authorizeUrl: string; tokenUrl: string };

export function oauthClient(provider: OAuthProvider, env: Record<string, string | undefined> = process.env): Client | null {
  if (provider === "google") {
    const clientId = env.GOOGLE_CALENDAR_CLIENT_ID?.trim() || env.GOOGLE_CLIENT_ID?.trim();
    const clientSecret = env.GOOGLE_CALENDAR_CLIENT_ID?.trim() ? env.GOOGLE_CALENDAR_CLIENT_SECRET?.trim() : env.GOOGLE_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) return null;
    return { clientId, clientSecret, authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth", tokenUrl: "https://oauth2.googleapis.com/token" };
  }
  const clientId = env.MICROSOFT_CALENDAR_CLIENT_ID?.trim();
  const clientSecret = env.MICROSOFT_CALENDAR_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  const tenant = /^[A-Za-z0-9.-]{1,100}$/.test(env.MICROSOFT_CALENDAR_TENANT?.trim() ?? "") ? env.MICROSOFT_CALENDAR_TENANT!.trim() : "common";
  return {
    clientId,
    clientSecret,
    authorizeUrl: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`,
    tokenUrl: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
  };
}

/** Which OAuth providers this deployment can offer (their client ID and secret are set). */
export const oauthConfigured = (env: Record<string, string | undefined> = process.env) => ({
  google: oauthClient("google", env) !== null,
  microsoft: oauthClient("microsoft", env) !== null,
});

// --- state: signed, bound to the admin who started it, valid for 10 minutes ------------------------------------------

const STATE_TTL_MS = 10 * 60_000;
const b64 = (v: string | Buffer) => Buffer.from(v).toString("base64url");
const sign = (payload: string) => createHmac("sha256", derivedSecret("calendar-oauth-state")).update(payload).digest("base64url");

export type OAuthState = { provider: OAuthProvider; userId: string; nonce: string; exp: number };

export function createState(provider: OAuthProvider, userId: string, now = Date.now()): string {
  const payload = b64(JSON.stringify({ provider, userId, nonce: randomBytes(12).toString("base64url"), exp: now + STATE_TTL_MS } satisfies OAuthState));
  return `${payload}.${sign(payload)}`;
}

/** The state if it is ours, unexpired and started by `userId`; otherwise null. */
export function readState(state: string | null, userId: string, now = Date.now()): OAuthState | null {
  if (!state) return null;
  const [payload, sig] = state.split(".");
  if (!payload || !sig) return null;
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const s = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as OAuthState;
    if ((s.provider !== "google" && s.provider !== "microsoft") || s.userId !== userId || typeof s.exp !== "number" || s.exp < now) return null;
    return s;
  } catch {
    return null;
  }
}

export function authorizeUrl(provider: OAuthProvider, state: string): string {
  const c = oauthClient(provider);
  if (!c) throw new CalendarProviderError(`${provider === "google" ? "Google" : "Microsoft"} calendar sign-in is not configured on this site.`, "invalid");
  const q = new URLSearchParams({ client_id: c.clientId, redirect_uri: callbackUrl(), response_type: "code", scope: OAUTH_SCOPES[provider], state });
  if (provider === "google") {
    // A refresh token every time (offline + consent), and the scopes granted before are kept.
    q.set("access_type", "offline");
    q.set("prompt", "consent");
    q.set("include_granted_scopes", "true");
  } else {
    q.set("response_mode", "query");
    q.set("prompt", "select_account");
  }
  return `${c.authorizeUrl}?${q.toString()}`;
}

export type Tokens = { accessToken: string; expiresAt: number; refreshToken: string | null };

async function tokenRequest(provider: OAuthProvider, body: Record<string, string>, fetchImpl: typeof fetch, now: number): Promise<Tokens> {
  const c = oauthClient(provider);
  if (!c) throw new CalendarProviderError("Calendar sign-in is not configured on this site.", "auth");
  let res: Response;
  try {
    res = await fetchImpl(c.tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret, ...body }).toString(),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new CalendarProviderError("The sign-in service is unreachable. Try again shortly.", "unavailable");
  }
  // Never echo the body: it can hold the code or a token.
  if (!res.ok) throw new CalendarProviderError(`The calendar provider refused the sign-in (HTTP ${res.status}). Connect the calendar again.`, res.status >= 500 ? "unavailable" : "auth");
  const t = (await res.json()) as { access_token?: string; expires_in?: number; refresh_token?: string };
  if (!t.access_token) throw new CalendarProviderError("The sign-in answer had no access token.", "unavailable");
  return { accessToken: t.access_token, expiresAt: now + (t.expires_in ?? 3600) * 1000, refreshToken: t.refresh_token ?? null };
}

export function exchangeCode(provider: OAuthProvider, code: string, fetchImpl: typeof fetch = fetch, now = Date.now()): Promise<Tokens> {
  return tokenRequest(provider, { grant_type: "authorization_code", code, redirect_uri: callbackUrl() }, fetchImpl, now);
}

export function refreshAccess(provider: OAuthProvider, refreshToken: string, fetchImpl: typeof fetch = fetch, now = Date.now()): Promise<Tokens> {
  return tokenRequest(provider, { grant_type: "refresh_token", refresh_token: refreshToken, ...(provider === "microsoft" ? { scope: OAUTH_SCOPES.microsoft } : {}) }, fetchImpl, now);
}
