import https from "node:https";
import { guardedLookup, isBlockedLiteral } from "../../seo-intel/crawler";
import { CalendarProviderError } from "../types";

/** Gives a current access token; `force` asks for a fresh one (after the API answered 401). */
export type TokenSource = (force?: boolean) => Promise<string>;

const TIMEOUT_MS = 20_000;

function codeFor(status: number): CalendarProviderError["code"] {
  if (status === 401) return "auth";
  if (status === 404 || status === 410) return "not_found";
  if (status === 429 || status >= 500) return "unavailable";
  return "invalid";
}

/**
 * JSON call to Google Calendar or Microsoft Graph with a bearer token. Retries once with a fresh token on 401. Error
 * messages carry the status and the API's own short error text, never the token or the request body.
 */
export async function apiRequest<T>(fetchImpl: typeof fetch, token: TokenSource, label: string, method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<T | null> {
  for (let attempt = 0; ; attempt++) {
    const access = await token(attempt > 0);
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method,
        headers: { Authorization: `Bearer ${access}`, Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      throw new CalendarProviderError(`${label} could not be reached: ${(e as Error).message}`.slice(0, 200), "unavailable");
    }
    if (res.status === 401 && attempt === 0) continue;
    if (res.status === 204) return null;
    const text = await res.text();
    if (!res.ok) {
      let detail = "";
      try {
        const j = JSON.parse(text) as { error?: { message?: string } | string; error_description?: string };
        detail = typeof j.error === "string" ? j.error : (j.error?.message ?? j.error_description ?? "");
      } catch {
        // not JSON
      }
      throw new CalendarProviderError(`${label} answered ${res.status}${detail ? `: ${detail}` : ""}`.slice(0, 240), codeFor(res.status));
    }
    if (!text) return null;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new CalendarProviderError(`${label} sent a reply that is not JSON.`, "unavailable");
    }
  }
}

export type RawResponse = { status: number; headers: Record<string, string>; body: string };
export type RawRequest = (url: string, init: { method: string; headers?: Record<string, string>; body?: string }) => Promise<RawResponse>;

/**
 * Checks a calendar address an admin typed (CalDAV server, .ics feed): https only, no user name or password inside the
 * address, and not a literal private address. Returns the parsed URL or an error message.
 */
export function checkRemoteUrl(raw: string): URL | string {
  let u: URL;
  try {
    u = new URL(raw.trim().replace(/^webcals?:\/\//i, "https://"));
  } catch {
    return "That is not a web address.";
  }
  if (u.protocol !== "https:") return "Use an https:// address.";
  if (u.username || u.password) return "Leave the user name and password out of the address; they have their own fields.";
  if (isBlockedLiteral(u.hostname) || u.hostname === "localhost" || u.hostname.endsWith(".localhost") || u.hostname.endsWith(".internal") || u.hostname.endsWith(".local")) {
    return "That address points at a private network, which the CMS never connects to.";
  }
  return u;
}

/**
 * The real request for CalDAV and .ics feeds: https only, DNS resolved inside the socket and private addresses refused
 * (the same guard as the crawler), up to 3 redirects re-checked hop by hop, with the Authorization header dropped when a
 * redirect leaves the original host. Bodies are capped at 5 MB.
 */
export const guardedRequest: RawRequest = async (start, init) => {
  const origin = new URL(start).host;
  let url = start;
  for (let hop = 0; ; hop++) {
    const checked = checkRemoteUrl(url);
    if (typeof checked === "string") throw new CalendarProviderError(checked, "invalid");
    const headers = { "User-Agent": "moks-cms calendar sync", ...(init.headers ?? {}) };
    if (checked.host !== origin) delete (headers as Record<string, string>).Authorization;
    const res = await once(checked, init.method, headers, init.body);
    const loc = res.headers.location;
    if (res.status >= 300 && res.status < 400 && loc && hop < 3) {
      url = new URL(loc, checked).href;
      continue;
    }
    return res;
  }
};

function once(url: URL, method: string, headers: Record<string, string>, body?: string): Promise<RawResponse> {
  const max = 5 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method, lookup: guardedLookup as never, headers: body === undefined ? headers : { ...headers, "Content-Length": String(Buffer.byteLength(body)) }, timeout: TIMEOUT_MS }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (c: Buffer) => {
        size += c.length;
        if (size > max) {
          res.destroy(new Error("The calendar sent more than 5 MB."));
          return;
        }
        chunks.push(c);
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v.join(", ") : String(v ?? "")])), body: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", (e) => reject(new CalendarProviderError(`The calendar could not be read: ${e.message}`.slice(0, 200), "unavailable")));
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (e) => reject(new CalendarProviderError((e as { code?: string }).code === "EBLOCKED" ? e.message : `The calendar could not be reached: ${e.message}`.slice(0, 200), (e as { code?: string }).code === "EBLOCKED" ? "invalid" : "unavailable")));
    if (body !== undefined) req.write(body);
    req.end();
  });
}
