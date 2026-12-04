import { asc, count, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { gonePaths, isGone } from "@/config/gone";
import { redirectFor, redirects as fileRedirects } from "@/config/redirects";
import { siteUrl } from "@/config/site";
import { getDb, schema, type Db } from "@/db";
import { audit } from "./audit";
import { queueCdnPurge } from "./cdn-purge";
import { liveReason } from "./live-paths";
import { PostError, type Actor } from "./posts";
import { invalidateRedirects, normalizeRequestPath } from "./redirects";

/**
 * The redirect manager (Admin → Editorial calendar → SEO tools → Redirects, D-122): validation, saving and listing of the `redirect` table,
 * and the site folder's read-only rules. The admin page's server actions call this; a later REST API can too (every
 * rule is checked here, not in the action).
 *
 * What a save guarantees:
 * - the source is a path on this site that shows nothing now (no redirect from a live URL: a published post or page, a
 *   category, a tag with posts, an author, a route of the app, a file in public/), and no rule in the site folder
 *   (config/redirects.json, config/gone.json) covers it already: those always win;
 * - the target is a path on this site, or a full http(s) address only when "External target" is ticked;
 * - no loops, and no chains: a target that already redirects is followed to its end, and rows that pointed at the
 *   source are re-pointed to the new target (as recordRedirect does after a slug change);
 * - a 410 Gone row has no target, and nothing redirects to it;
 * - every change is in the audit log, in the same transaction.
 */

export const REDIRECTS_PATH = "/admin/redirects";

export type RedirectRow = typeof schema.redirect.$inferSelect;
export type RedirectInput = { from: string; to: string; gone: boolean; external: boolean };
export type FileRule = { from: string; to: string | null; gone: boolean; file: "config/redirects.json" | "config/gone.json" };
export type RedirectPlan = { from: string; to: string; gone: boolean; repoint: { from: string; to: string }[]; notes: string[] };
type Rules = Map<string, { to: string; gone: boolean }>;

/** Technical bounds, not owner settings: the longest path or URL accepted, and how far a chain is followed. */
export const MAX_URL_LENGTH = 2048;
const MAX_HOPS = 20;
const BASE = "https://redirect.invalid";

const flag = (v: unknown) => v === true || v === "on" || v === "true" || v === "1";
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const list = (paths: string[]) => (paths.length > 5 ? `${paths.slice(0, 5).join(", ")} and ${paths.length - 5} more` : paths.join(", "));

/** A form or JSON body: { from, to, gone, external } (checkbox values "on"/"true"/"1" count as ticked). */
export function redirectInput(raw: unknown): RedirectInput {
  const r = (raw ?? {}) as Record<string, unknown>;
  return { from: text(r.from), to: text(r.to), gone: flag(r.gone), external: flag(r.external) };
}

export const isExternalTarget = (to: string) => /^https?:\/\//i.test(to);

/** The path a target lands on (no query or fragment, no trailing slash). */
export function pathOf(to: string): string {
  const u = new URL(to, BASE);
  return normalizeRequestPath(u.pathname);
}

/** An absolute URL of this site (with or without www) as path + query + fragment; null for anything else. */
function ownPath(v: string): string | null {
  let u: URL;
  try {
    u = new URL(v.startsWith("//") ? `https:${v}` : v);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const host = (h: string) => h.toLowerCase().replace(/^www\./, "");
  return host(u.hostname) === host(new URL(siteUrl()).hostname) ? u.pathname + u.search + u.hash : null;
}

const absolute = (v: string) => /^[a-z][a-z0-9+.-]*:/i.test(v) || v.startsWith("//");

function bounded(v: string, what: string) {
  if (v.length > MAX_URL_LENGTH) throw new PostError(`The ${what} is longer than ${MAX_URL_LENGTH} characters.`, 400);
  if (/[\u0000-\u001f\u007f]/.test(v)) throw new PostError(`The ${what} contains control characters.`, 400);
}

/** The old path as the proxy matches it: leading slash, percent-encoded, no trailing slash, no query. */
export function normalizeSource(raw: string): string {
  let v = raw.trim();
  if (!v) throw new PostError("Enter the old path (it starts with /).", 400);
  bounded(v, "old path");
  if (absolute(v)) {
    const own = ownPath(v);
    if (own === null) throw new PostError("The old address must be on this site: enter its path, like /old-post.", 400);
    v = own;
  }
  if (!v.startsWith("/")) throw new PostError("The old path must start with /.", 400);
  if (v.includes("?") || v.includes("#")) {
    throw new PostError("The old path cannot have a query string (?…) or a #fragment: a redirect matches the path, and the visitor's query string is passed on.", 400);
  }
  return normalizeRequestPath(new URL(v, BASE).pathname);
}

/** The target: a path on this site (+ query, fragment), or with `external` a full http(s) address of another site. */
export function normalizeTarget(raw: string, external: boolean): string {
  let v = raw.trim();
  if (!v) throw new PostError("Enter where the old path should go: a path on this site (/new-post), or a full https:// address with “External target” ticked.", 400);
  bounded(v, "target");
  if (absolute(v)) {
    const own = ownPath(v);
    if (own !== null) v = own; // an address of this site is stored as its path
    else {
      if (!external) throw new PostError("That target is on another site. Tick “External target” to redirect there, or enter a path on this site.", 400);
      let u: URL;
      try {
        u = new URL(v.startsWith("//") ? `https:${v}` : v);
      } catch {
        throw new PostError("The external target is not a valid address.", 400);
      }
      if (u.protocol !== "https:" && u.protocol !== "http:") throw new PostError("An external target must start with https:// or http://.", 400);
      if (u.username || u.password) throw new PostError("An external target cannot contain a user name or password.", 400);
      return u.toString();
    }
  } else if (external) {
    throw new PostError("“External target” is ticked, but the target is not a full address. Enter https://… or untick it for a path on this site.", 400);
  }
  if (!v.startsWith("/")) throw new PostError("The target must start with / (a path on this site), or be a full https:// address with “External target” ticked.", 400);
  const u = new URL(v, BASE);
  return normalizeRequestPath(u.pathname) + u.search + u.hash;
}

/** `next`, keeping the query and fragment of `previous` when `next` has none (a chain followed to its end). */
function carryQuery(next: string, previous: string): string {
  if (isExternalTarget(next) || isExternalTarget(previous)) return next;
  const n = new URL(next, BASE);
  const p = new URL(previous, BASE);
  if (!n.search && p.search) n.search = p.search;
  if (!n.hash && p.hash) n.hash = p.hash;
  return n.pathname + n.search + n.hash;
}

// --- The site folder's rules (read-only here) ----------------------------------------------------------------------

/** config/gone.json and config/redirects.json, as the proxy applies them (before any database row). */
export function fileRules(): FileRule[] {
  return [
    ...[...gonePaths].map((from): FileRule => ({ from, to: null, gone: true, file: "config/gone.json" })),
    ...fileRedirects.map((r): FileRule => ({ from: normalizeRequestPath(r.source), to: r.destination, gone: false, file: "config/redirects.json" })),
  ];
}

/** The site folder's rule for a path, if any. */
export function fileRuleFor(path: string): FileRule | null {
  const p = normalizeRequestPath(path);
  if (isGone(p)) return { from: p, to: null, gone: true, file: "config/gone.json" };
  const to = redirectFor(p);
  return to ? { from: p, to, gone: false, file: "config/redirects.json" } : null;
}

// --- Checking a redirect ----------------------------------------------------------------------------------------------

async function readRules(db: Db): Promise<Rules> {
  const rows = await db.select({ from: schema.redirect.fromPath, to: schema.redirect.toPath, gone: schema.redirect.gone }).from(schema.redirect);
  return new Map(rows.map((r) => [r.from, { to: r.to, gone: r.gone }]));
}

/**
 * Check a redirect against the site and the other rules, and work out what saving it changes. `original` is the source
 * of the row being edited (null for a new one). Throws PostError with a sentence for the admin.
 */
export async function planRedirect(input: RedirectInput, rules: Rules, original: string | null): Promise<RedirectPlan> {
  const from = normalizeSource(input.from);
  const file = fileRuleFor(from);
  if (file) {
    throw new PostError(`${file.file} in the site folder already ${file.gone ? "answers 410 Gone for" : `redirects`} ${from}, and the site folder's rules come first. Change it there.`, 409);
  }
  const live = await liveReason(from);
  if (live) {
    throw new PostError(`${from} is live: ${live}. A redirect from a live address is not allowed; unpublish, delete or rename what is there first (a renamed slug records its own redirect).`, 409);
  }
  if (original !== from && rules.has(from)) throw new PostError(`A redirect from ${from} already exists. Edit that one instead.`, 409);

  const others: Rules = new Map(rules);
  if (original) others.delete(original);
  others.delete(from);
  const incoming = [...others].filter(([, r]) => !r.gone && r.to && !isExternalTarget(r.to) && pathOf(r.to) === from).map(([f]) => f);
  const fileIncoming = fileRedirects.filter((r) => !isExternalTarget(r.destination) && pathOf(r.destination) === from).map((r) => r.source);
  const notes: string[] = [];
  if (original && original !== from) {
    const stranded = [...others].filter(([, r]) => !r.gone && r.to && !isExternalTarget(r.to) && pathOf(r.to) === original).map(([f]) => f);
    if (stranded.length) notes.push(`Still pointing at the old source ${original}: ${list(stranded)}. Edit them if they should follow.`);
  }

  if (input.gone) {
    if (incoming.length) {
      throw new PostError(`Other redirects send visitors to ${from}: ${list(incoming)}. Point them elsewhere or mark them 410 Gone first, so that no redirect ends at a 410.`, 409);
    }
    if (fileIncoming.length) notes.push(`config/redirects.json still sends ${list(fileIncoming)} here: change it in the site folder.`);
    return { from, to: "", gone: true, repoint: [], notes };
  }

  let to = normalizeTarget(input.to, input.external);
  if (!isExternalTarget(to)) {
    // Follow the target through the other rules (database and site folder) to where a visitor really ends up.
    const seen: string[] = [];
    let current = to;
    for (;;) {
      const p = pathOf(current);
      if (p === from) throw new PostError(`This would make a loop: ${[from, ...seen, from].join(" → ")}.`, 409);
      if (seen.includes(p) || seen.length > MAX_HOPS) throw new PostError(`The redirects after ${to} already go round in a loop (${seen.join(" → ")}): fix those first.`, 409);
      if (isGone(p)) throw new PostError(`${p} answers 410 Gone (config/gone.json): a redirect cannot end there.`, 409);
      const row = others.get(p);
      if (row?.gone) throw new PostError(`${p} is marked 410 Gone: a redirect cannot end there.`, 409);
      const next = row ? row.to : (redirectFor(p) ?? null);
      if (!next) break;
      seen.push(p);
      current = carryQuery(next, current);
      if (isExternalTarget(current)) break;
    }
    if (seen.length) notes.push(`${seen[0]} already redirects on, so ${from} points straight to ${current} (no chain).`);
    to = current;
    const landing = pathOf(to);
    const there = await liveReason(landing).catch(() => "unknown");
    if (!there) notes.push(`Note: nothing is published at ${landing} yet; visitors get a 404 there until something is.`);
  }
  const repoint = incoming.map((f) => ({ from: f, to: carryQuery(to, others.get(f)!.to) }));
  if (repoint.length) notes.push(`Re-pointed to ${to} so there is no chain: ${list(repoint.map((r) => r.from))}.`);
  if (fileIncoming.length) notes.push(`config/redirects.json sends ${list(fileIncoming)} to ${from}: change it in the site folder to point straight to ${to}.`);
  return { from, to, gone: false, repoint, notes };
}

function adminOnly(actor: Actor) {
  if (actor.role !== "admin") throw new PostError("Only admins can change redirects.", 403);
}

const answerOf = (r: { to: string; gone: boolean }) => (r.gone ? "410 Gone" : r.to);

/**
 * Add a redirect (`original` null) or change the one whose source is `original`. Returns the saved row and a message
 * for the admin (what it does now, and any re-pointing or warnings).
 */
export async function saveRedirect(actor: Actor, original: string | null, raw: unknown, opts: { db?: Db } = {}): Promise<{ row: RedirectRow; plan: RedirectPlan; message: string }> {
  adminOnly(actor);
  const db = opts.db ?? (await getDb());
  const rules = await readRules(db);
  if (original && !rules.has(original)) throw new PostError(`There is no redirect from ${original} any more.`, 404);
  // Checked before the transaction: the live checks run their own queries, which must not wait for this transaction.
  const plan = await planRedirect(redirectInput(raw), rules, original);
  const before = original ? rules.get(original) : undefined;
  const row = await db.transaction(async (tx) => {
    const t = tx as unknown as Db;
    const now = new Date();
    for (const r of plan.repoint) await t.update(schema.redirect).set({ toPath: r.to, updatedAt: now }).where(eq(schema.redirect.fromPath, r.from));
    let saved: RedirectRow | undefined;
    if (original === plan.from) {
      [saved] = await t.update(schema.redirect).set({ toPath: plan.to, gone: plan.gone, updatedAt: now }).where(eq(schema.redirect.fromPath, original)).returning();
    } else {
      // A new source is a new row: its hit count starts again.
      if (original) await t.delete(schema.redirect).where(eq(schema.redirect.fromPath, original));
      [saved] = await t.insert(schema.redirect).values({ fromPath: plan.from, toPath: plan.to, gone: plan.gone, createdBy: actor.label, updatedAt: original ? now : null }).returning();
    }
    if (!saved) throw new PostError(`The redirect from ${plan.from} could not be saved.`, 409);
    await audit(
      actor,
      original ? "redirect.update" : "redirect.create",
      plan.from,
      {
        ...(original && original !== plan.from ? { previousFrom: original } : {}),
        ...(before ? { before: answerOf(before) } : {}),
        after: answerOf(plan),
        ...(plan.repoint.length ? { repointed: plan.repoint.map((r) => r.from) } : {}),
      },
      { db: t },
    );
    return saved;
  });
  invalidateRedirects();
  // Cloudflare may hold the old answer (a 404, or the old redirect) for these addresses.
  queueCdnPurge({ paths: [plan.from, ...(original && original !== plan.from ? [original] : []), ...plan.repoint.map((r) => r.from)] });
  const what = plan.gone ? `${plan.from} now answers 410 Gone.` : `${plan.from} now redirects to ${plan.to}.`;
  return { row, plan, message: [what, ...plan.notes].join(" ") };
}

/** Delete one redirect (its old address answers 404 again, unless something is published there). */
export async function deleteRedirect(actor: Actor, from: string, opts: { db?: Db } = {}): Promise<RedirectRow> {
  adminOnly(actor);
  const db = opts.db ?? (await getDb());
  const row = await db.transaction(async (tx) => {
    const t = tx as unknown as Db;
    const [deleted] = await t.delete(schema.redirect).where(eq(schema.redirect.fromPath, from)).returning();
    if (!deleted) throw new PostError(`There is no redirect from ${from} any more.`, 404);
    await audit(actor, "redirect.delete", from, { before: answerOf({ to: deleted.toPath, gone: deleted.gone }), hits: deleted.hits, recordedBy: deleted.createdBy ?? "slug change" }, { db: t });
    return deleted;
  });
  invalidateRedirects();
  queueCdnPurge({ paths: [from] });
  return row;
}

// --- Reading ---------------------------------------------------------------------------------------------------------

export const REDIRECT_SORTS = { newest: "Newest", hits: "Most hits", "last-hit": "Last hit", from: "Old path A–Z" } as const;
export type RedirectSort = keyof typeof REDIRECT_SORTS;
/** Rows per page of the list (a display constant). */
export const REDIRECT_PAGE_SIZE = 50;

export async function listRedirects(opts: { q?: string; sort?: string; page?: number; db?: Db } = {}): Promise<{ rows: RedirectRow[]; total: number; page: number; pages: number }> {
  const db = opts.db ?? (await getDb());
  const q = opts.q?.trim().slice(0, 200);
  const like = q ? `%${q.replace(/[%_\\]/g, "\\$&")}%` : undefined;
  const where = like ? or(ilike(schema.redirect.fromPath, like), ilike(schema.redirect.toPath, like)) : undefined;
  const r = schema.redirect;
  const sort = (opts.sort ?? "newest") as RedirectSort;
  // Postgres puts nulls first in descending order: never-hit rows go last under "Last hit".
  const order =
    sort === "hits" ? [desc(r.hits), asc(r.fromPath)] : sort === "last-hit" ? [sql`${r.lastHitAt} desc nulls last`, asc(r.fromPath)] : sort === "from" ? [asc(r.fromPath)] : [desc(r.createdAt), asc(r.fromPath)];
  const [{ n }] = (await db.select({ n: count() }).from(r).where(where)) as [{ n: number }];
  const pages = Math.max(1, Math.ceil(Number(n) / REDIRECT_PAGE_SIZE));
  const page = Math.min(pages, Math.max(1, Math.floor(opts.page ?? 1) || 1));
  const rows = await db.select().from(r).where(where).orderBy(...order).limit(REDIRECT_PAGE_SIZE).offset((page - 1) * REDIRECT_PAGE_SIZE);
  return { rows, total: Number(n), page, pages };
}

/** One row by its source path, or null. */
export async function getRedirect(from: string, opts: { db?: Db } = {}): Promise<RedirectRow | null> {
  const db = opts.db ?? (await getDb());
  const [row] = await db.select().from(schema.redirect).where(eq(schema.redirect.fromPath, from));
  return row ?? null;
}

/** Counts for the page's summary: rows that redirect, rows that answer 410, and the hits of all of them. */
export async function redirectTotals(opts: { db?: Db } = {}): Promise<{ redirects: number; gone: number; hits: number }> {
  const db = opts.db ?? (await getDb());
  const r = schema.redirect;
  const [t] = await db
    .select({ redirects: sql<number>`count(*) filter (where not ${r.gone})::int`, gone: sql<number>`count(*) filter (where ${r.gone})::int`, hits: sql<number>`coalesce(sum(${r.hits}), 0)::bigint` })
    .from(r);
  return { redirects: Number(t?.redirects ?? 0), gone: Number(t?.gone ?? 0), hits: Number(t?.hits ?? 0) };
}

/** Why a saved row does not answer now (the site folder or live content wins), or null when it does. */
export async function redirectShadow(from: string): Promise<string | null> {
  const file = fileRuleFor(from);
  if (file) return `${file.file} wins for this path`;
  const live = await liveReason(from).catch(() => null);
  return live ? `not used while ${live}` : null;
}

/** The site folder's rules whose path or target contains `q` (all when empty). */
export function searchFileRules(q?: string): FileRule[] {
  const needle = q?.trim().toLowerCase();
  const all = fileRules();
  return needle ? all.filter((r) => r.from.toLowerCase().includes(needle) || (r.to ?? "").toLowerCase().includes(needle)) : all;
}

// --- For other features (the 404 log: drop paths that a rule now answers) ------------------------------------------------

export type RedirectCoverage = { source: "database" | "config/redirects.json" | "config/gone.json"; gone: boolean; to: string | null };

/** Whether a rule (site folder or database) answers this path, and which. A query string is ignored. */
export async function redirectCovering(path: string, opts: { db?: Db } = {}): Promise<RedirectCoverage | null> {
  const p = normalizeRequestPath(path.split(/[?#]/, 1)[0] || "/");
  const file = fileRuleFor(p);
  if (file) return { source: file.file, gone: file.gone, to: file.to };
  const db = opts.db ?? (await getDb());
  const [row] = await db.select().from(schema.redirect).where(eq(schema.redirect.fromPath, p));
  return row ? { source: "database", gone: row.gone, to: row.gone ? null : row.toPath } : null;
}

/** The given paths (as given) that a rule answers: one query for the database rows. */
export async function pathsCoveredByRedirects(paths: string[], opts: { db?: Db } = {}): Promise<Set<string>> {
  const out = new Set<string>();
  const norm = new Map(paths.map((p) => [p, normalizeRequestPath(p.split(/[?#]/, 1)[0] || "/")]));
  const rest = [...norm].filter(([raw, p]) => (fileRuleFor(p) ? (out.add(raw), false) : true));
  if (rest.length) {
    const db = opts.db ?? (await getDb());
    const found = new Set((await db.select({ from: schema.redirect.fromPath }).from(schema.redirect).where(inArray(schema.redirect.fromPath, [...new Set(rest.map(([, p]) => p))]))).map((r) => r.from));
    for (const [raw, p] of rest) if (found.has(p)) out.add(raw);
  }
  return out;
}

/** The redirect manager with its add form filled in (the 404 log's "Create redirect"). */
export function redirectManagerHref(prefill: { from?: string; to?: string } = {}): string {
  const q = new URLSearchParams(Object.entries(prefill).filter((e): e is [string, string] => !!e[1]));
  return q.size ? `${REDIRECTS_PATH}?${q}#add` : REDIRECTS_PATH;
}
