import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { seal, unseal, type Sealed } from "../secrets";
import { refreshAccess, type OAuthProvider, type Tokens } from "./oauth";
import { caldavProvider } from "./providers/caldav";
import { googleProvider } from "./providers/google";
import { checkRemoteUrl, type RawRequest, type TokenSource } from "./providers/http";
import { icsFeedProvider } from "./providers/ics-feed";
import { microsoftProvider } from "./providers/microsoft";
import { CalendarProviderError, PROVIDER_LABELS, type CalendarProvider, type ProviderKind } from "./types";

/**
 * Connected calendars (D-186). Credentials are sealed with SETTINGS_ENCRYPTION_KEY (lib/secrets.ts) and never leave
 * this module: the admin pages and API see a connection without them. At most one connection is active: the calendar
 * the editorial dates live in. Others stay connected so they can be the source or destination of an import.
 */
export class ConnectionError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

type Row = {
  id: string;
  provider: ProviderKind;
  label: string;
  account: string | null;
  calendar_id: string | null;
  calendar_name: string | null;
  calendar_url: string | null;
  credentials: Sealed | string | null;
  active: boolean;
  create_items: boolean;
  created_by: string | null;
  created_at: string | Date;
  last_sync_at: string | Date | null;
  last_sync_error: string | null;
  last_sync_summary: Record<string, unknown> | null;
};

type OAuthSecret = { refreshToken: string | null; accessToken: string; expiresAt: number };
type DavSecret = { username: string; password: string };

/** jsonb comes back parsed from postgres.js and PGlite; tolerate a string as well. */
const sealedOf = (v: Sealed | string | null): Sealed | null => (typeof v === "string" ? (JSON.parse(v) as Sealed) : v);
const iso = (v: string | Date | null) => (v ? new Date(v).toISOString() : null);

const shape = (r: Row) => ({
  id: r.id,
  provider: r.provider,
  providerLabel: PROVIDER_LABELS[r.provider],
  label: r.label,
  account: r.account,
  calendarId: r.calendar_id,
  calendarName: r.calendar_name,
  /** Shown for CalDAV and .ics feeds only (the server or feed address); never holds a password. */
  calendarUrl: r.calendar_url,
  active: r.active,
  createItems: r.create_items,
  /** True when moks-cms can write events here (an .ics feed is read only). */
  writable: r.provider !== "ics",
  createdBy: r.created_by,
  createdAt: iso(r.created_at),
  lastSyncAt: iso(r.last_sync_at),
  lastSyncError: r.last_sync_error,
  lastSyncSummary: r.last_sync_summary,
});
export type Connection = ReturnType<typeof shape>;

async function rows(db: Db, where = sql`true`): Promise<Row[]> {
  return rowsOf<Row>(await db.execute(sql`select * from calendar_connection where ${where} order by active desc, created_at`));
}

export async function listConnections(db?: Db): Promise<Connection[]> {
  return (await rows(db ?? (await getDb()))).map(shape);
}

export async function getConnection(id: string, db?: Db): Promise<Connection | null> {
  const [r] = await rows(db ?? (await getDb()), sql`id = ${id}`);
  return r ? shape(r) : null;
}

/** The calendar the editorial dates live in, or null when none is connected and chosen. */
export async function activeConnection(db?: Db): Promise<Connection | null> {
  const [r] = await rows(db ?? (await getDb()), sql`active and calendar_id is not null`);
  return r ? shape(r) : null;
}

async function insert(db: Db, v: { provider: ProviderKind; label: string; account?: string | null; calendarId?: string | null; calendarName?: string | null; calendarUrl?: string | null; secret?: unknown; createdBy?: string | null }) {
  const sealed = v.secret === undefined ? null : JSON.stringify(seal(JSON.stringify(v.secret)));
  const [r] = rowsOf<{ id: string }>(
    await db.execute(sql`
      insert into calendar_connection (provider, label, account, calendar_id, calendar_name, calendar_url, credentials, created_by)
      values (${v.provider}, ${v.label.slice(0, 120)}, ${v.account ?? null}, ${v.calendarId ?? null}, ${v.calendarName ?? null}, ${v.calendarUrl ?? null}, ${sealed}::jsonb, ${v.createdBy ?? null})
      returning id`),
  );
  return r!.id;
}

/** After the OAuth consent screen: one connection per account, so connecting the same account again refreshes its tokens. */
export async function saveOAuthConnection(provider: OAuthProvider, tokens: Tokens, account: string | null, createdBy: string | null, db?: Db): Promise<string> {
  const d = db ?? (await getDb());
  const secret: OAuthSecret = { refreshToken: tokens.refreshToken, accessToken: tokens.accessToken, expiresAt: tokens.expiresAt };
  if (account) {
    const [existing] = await rows(d, sql`provider = ${provider} and account = ${account}`);
    if (existing) {
      const sealed = sealedOf(existing.credentials);
      const old = sealed ? (JSON.parse(unseal(sealed)) as OAuthSecret) : null;
      // Google sends a refresh token only on the first consent; keep the one we have when none came back.
      const merged: OAuthSecret = { ...secret, refreshToken: secret.refreshToken ?? old?.refreshToken ?? null };
      await d.execute(sql`update calendar_connection set credentials = ${JSON.stringify(seal(JSON.stringify(merged)))}::jsonb, last_sync_error = null, updated_at = now() where id = ${existing.id}`);
      return existing.id;
    }
  }
  return insert(d, { provider, label: account ? `${PROVIDER_LABELS[provider]} · ${account}` : PROVIDER_LABELS[provider], account, secret, createdBy });
}

export async function addCalDavConnection(input: { url: string; username: string; password: string; label?: string }, createdBy: string | null, db?: Db): Promise<string> {
  const checked = checkRemoteUrl(input.url);
  if (typeof checked === "string") throw new ConnectionError(checked);
  if (!input.username.trim() || !input.password) throw new ConnectionError("Enter the user name and the app password.");
  const secret: DavSecret = { username: input.username.trim(), password: input.password };
  return insert(db ?? (await getDb()), { provider: "caldav", label: input.label?.trim() || `iCal (CalDAV) · ${checked.host}`, account: secret.username, calendarUrl: checked.href, secret, createdBy });
}

export async function addFeedConnection(input: { url: string; label?: string }, createdBy: string | null, db?: Db): Promise<string> {
  const checked = checkRemoteUrl(input.url);
  if (typeof checked === "string") throw new ConnectionError(checked);
  return insert(db ?? (await getDb()), { provider: "ics", label: input.label?.trim() || `iCal feed · ${checked.host}`, calendarId: checked.href, calendarName: input.label?.trim() || checked.host, calendarUrl: checked.href, createdBy });
}

export async function updateConnection(id: string, patch: { label?: string; calendarId?: string; calendarName?: string; createItems?: boolean }, db?: Db) {
  const d = db ?? (await getDb());
  const [cur] = await rows(d, sql`id = ${id}`);
  if (!cur) throw new ConnectionError("That calendar is not connected.", 404);
  if (patch.calendarId !== undefined && cur.provider === "ics") throw new ConnectionError("An .ics feed has only its own calendar.");
  const calendarChanged = patch.calendarId !== undefined && patch.calendarId !== cur.calendar_id;
  await d.execute(sql`
    update calendar_connection set
      label = coalesce(${patch.label?.slice(0, 120) ?? null}, label),
      calendar_id = case when ${patch.calendarId !== undefined} then ${patch.calendarId ?? null} else calendar_id end,
      calendar_name = case when ${patch.calendarName !== undefined} then ${patch.calendarName ?? null} else calendar_name end,
      create_items = coalesce(${patch.createItems ?? null}, create_items),
      updated_at = now()
    where id = ${id}`);
  // Links point at events of the old calendar; the next sync writes the items to the new one.
  if (calendarChanged) await d.execute(sql`delete from calendar_event_link where connection_id = ${id}`);
  return getConnection(id, d);
}

/** Make this the calendar the editorial dates live in (one at a time). `null` disconnects the editorial calendar from all. */
export async function setActive(id: string | null, db?: Db) {
  const d = db ?? (await getDb());
  if (id) {
    const [cur] = await rows(d, sql`id = ${id}`);
    if (!cur) throw new ConnectionError("That calendar is not connected.", 404);
    if (cur.provider === "ics") throw new ConnectionError("An .ics feed is read only, so it cannot hold the editorial calendar. Use it as an import source, or connect the calendar itself.");
    if (!cur.calendar_id) throw new ConnectionError("Pick which calendar to use first.");
  }
  await d.transaction(async (tx) => {
    await tx.execute(sql`update calendar_connection set active = false, updated_at = now() where active and id is distinct from ${id}`);
    if (id) await tx.execute(sql`update calendar_connection set active = true, last_sync_at = null, updated_at = now() where id = ${id}`);
  });
}

/** Disconnect: forgets the credentials and links. Events already written stay in that calendar. */
export async function deleteConnection(id: string, db?: Db) {
  const d = db ?? (await getDb());
  const r = rowsOf<{ id: string }>(await d.execute(sql`delete from calendar_connection where id = ${id} returning id`));
  if (!r.length) throw new ConnectionError("That calendar is not connected.", 404);
}

export async function recordSync(id: string, result: { error?: string | null; summary?: Record<string, unknown> }, db?: Db) {
  const d = db ?? (await getDb());
  await d.execute(sql`update calendar_connection set last_sync_at = now(), last_sync_error = ${result.error?.slice(0, 500) ?? null}, last_sync_summary = ${result.summary ? JSON.stringify(result.summary) : null}::jsonb where id = ${id}`);
}

export type ProviderDeps = {
  fetch?: typeof fetch;
  /** Request used for CalDAV and .ics feeds (tests pass a fake; the default is the guarded https request). */
  icsRequest?: RawRequest;
  providerFor?: (row: Connection) => CalendarProvider;
};

/**
 * The provider for a connection, with its credentials unsealed here only. OAuth access tokens are refreshed when they
 * are about to expire or the API answered 401, and the new tokens (Microsoft rotates its refresh token) are saved.
 */
export async function providerOf(id: string, deps: ProviderDeps = {}, db?: Db): Promise<{ connection: Connection; provider: CalendarProvider }> {
  const d = db ?? (await getDb());
  const [r] = await rows(d, sql`id = ${id}`);
  if (!r) throw new ConnectionError("That calendar is not connected.", 404);
  const connection = shape(r);
  if (deps.providerFor) return { connection, provider: deps.providerFor(connection) };
  const f = deps.fetch ?? fetch;
  if (r.provider === "ics") return { connection, provider: icsFeedProvider(r.calendar_url ?? "", r.calendar_name ?? r.label, deps.icsRequest) };
  const sealed = sealedOf(r.credentials);
  if (!sealed) throw new CalendarProviderError("This calendar has no saved sign-in. Connect it again.", "auth");
  const secret = JSON.parse(unseal(sealed)) as OAuthSecret & DavSecret;
  if (r.provider === "caldav") return { connection, provider: caldavProvider({ url: r.calendar_url ?? "", username: secret.username, password: secret.password }, deps.icsRequest) };

  let current: OAuthSecret = secret;
  const token: TokenSource = async (force) => {
    if (!force && current.accessToken && current.expiresAt > Date.now() + 60_000) return current.accessToken;
    if (!current.refreshToken) throw new CalendarProviderError("The calendar sign-in has expired. Connect it again.", "auth");
    let next: Tokens;
    try {
      next = await refreshAccess(r.provider as OAuthProvider, current.refreshToken, f);
    } catch (e) {
      throw new CalendarProviderError(`The calendar sign-in could not be renewed (${(e as Error).message.slice(0, 120)}). Connect it again.`, "auth");
    }
    current = { accessToken: next.accessToken, expiresAt: next.expiresAt, refreshToken: next.refreshToken ?? current.refreshToken };
    await d.execute(sql`update calendar_connection set credentials = ${JSON.stringify(seal(JSON.stringify(current)))}::jsonb where id = ${id}`);
    return current.accessToken;
  };
  return { connection, provider: r.provider === "google" ? googleProvider(token, f) : microsoftProvider(token, f) };
}

/** The account an OAuth token belongs to (shown on the connection), or null when the provider does not say. */
export async function accountOf(provider: OAuthProvider, accessToken: string, f: typeof fetch = fetch): Promise<string | null> {
  try {
    const url = provider === "google" ? "https://www.googleapis.com/calendar/v3/users/me/calendarList/primary" : "https://graph.microsoft.com/v1.0/me?$select=userPrincipalName,mail";
    const res = await f(url, { headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return null;
    const j = (await res.json()) as { id?: string; userPrincipalName?: string; mail?: string };
    return (provider === "google" ? j.id : (j.mail ?? j.userPrincipalName)) ?? null;
  } catch {
    return null;
  }
}
