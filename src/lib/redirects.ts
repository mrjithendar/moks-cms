import { eq, sql } from "drizzle-orm";
import { getDb, schema, type Db } from "@/db";
import { broadcastInvalidate, onInvalidate } from "./cache-bus";
import { log } from "./log";

/**
 * Record old → new after a slug change. Existing redirects that pointed at the old path are
 * re-pointed (no chains), and a redirect *from* the new path is removed (the URL is live again).
 */
export async function recordRedirect(fromPath: string, toPath: string, db?: Db) {
  if (fromPath === toPath) return;
  const d = db ?? (await getDb());
  await d.update(schema.redirect).set({ toPath }).where(eq(schema.redirect.toPath, fromPath));
  await d.delete(schema.redirect).where(eq(schema.redirect.fromPath, toPath));
  await d
    .insert(schema.redirect)
    .values({ fromPath, toPath })
    .onConflictDoUpdate({ target: schema.redirect.fromPath, set: { toPath, gone: false, updatedAt: new Date() } });
  // No invalidation here (this runs inside the caller's transaction): every caller clears the content caches after
  // committing, and that clears the proxy's copy of this table too (below).
}

/** Where an unknown path moved to, if anywhere (the pages' fallback when the proxy has not answered; 410 rows: no). */
export async function findRedirect(path: string): Promise<string | undefined> {
  if (process.env.CONTENT_DIR) return undefined;
  try {
    const db = await getDb();
    const [row] = await db.select({ toPath: schema.redirect.toPath, gone: schema.redirect.gone }).from(schema.redirect).where(eq(schema.redirect.fromPath, path));
    return row && !row.gone && row.toPath ? row.toPath : undefined;
  } catch {
    return undefined;
  }
}

// --- The proxy's copy of the table (D-122) ------------------------------------------------------------------------

/** One database rule: a 308 to `to`, or 410 Gone. */
export type RedirectRule = { from: string; to: string; gone: boolean };

type Snapshot = { rules: Map<string, { to: string; gone: boolean }>; at: number; live: Map<string, boolean> };
type State = {
  snap?: Snapshot;
  refreshing: Promise<void> | null;
  generation: number;
  hits: Map<string, { n: number; last: Date }>;
  timer?: ReturnType<typeof setTimeout>;
};

/** Technical constants: how long the copy is served before a background re-read, as the content cache (30 s). */
const TTL_MS = 30_000;
/** The only time a request waits for the table: the first one after a start or a change, at most this long. */
const FIRST_READ_WAIT_MS = 1_000;
/** A read that has not answered by now counts as failed (the last copy stays). */
const READ_TIMEOUT_MS = 5_000;
/** Hits are added up in memory and written this often: one UPDATE per redirect per interval, never per request. */
const HIT_FLUSH_MS = 10_000;

// On globalThis: the proxy and the app's routes are separate bundles in one process; both must see one copy, one
// hit buffer and the invalidations the cache bus delivers.
const g = globalThis as unknown as { __redirectRules?: State };
const state = (): State => (g.__redirectRules ??= { refreshing: null, generation: 0, hits: new Map() });

/** Paths are matched without a trailing slash (as the file rules are). */
export function normalizeRequestPath(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, "") || "/" : pathname;
}

async function loadRules(): Promise<Snapshot> {
  const db = await getDb();
  const rows = await db.select({ from: schema.redirect.fromPath, to: schema.redirect.toPath, gone: schema.redirect.gone }).from(schema.redirect);
  return { rules: new Map(rows.map((r) => [r.from, { to: r.to, gone: r.gone }])), at: Date.now(), live: new Map() };
}

function refresh(): Promise<void> {
  const s = state();
  if (s.refreshing) return s.refreshing;
  const mine = s.generation;
  const run: Promise<void> = new Promise<Snapshot>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("redirect rules read timed out")), READ_TIMEOUT_MS);
    (timer as { unref?: () => void }).unref?.();
    loadRules().then(resolve, reject).finally(() => clearTimeout(timer));
  })
    .then(
      (snap) => {
        if (mine === s.generation) s.snap = snap;
      },
      (err) => {
        log.warn("redirect rules could not be read", { event: "redirect_rules_read_failed", err });
        // Keep the last copy (none yet: no rules), and try again after the TTL rather than on every request.
        if (mine === s.generation) s.snap = s.snap ? { ...s.snap, at: Date.now() } : { rules: new Map(), at: Date.now(), live: new Map() };
      },
    )
    .finally(() => {
      if (s.refreshing === run) s.refreshing = null;
    });
  s.refreshing = run;
  return run;
}

/** The current copy: served from memory, re-read in the background after the TTL; null while none was read yet. */
async function snapshot(): Promise<Snapshot | null> {
  const s = state();
  if (s.snap && Date.now() - s.snap.at < TTL_MS) return s.snap;
  if (s.snap) {
    void refresh();
    return s.snap;
  }
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, FIRST_READ_WAIT_MS);
    void refresh().then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
  return state().snap ?? null;
}

/** Drop this process's copy (the next request reads the table again). */
export function resetRedirectRules() {
  const s = state();
  s.generation++;
  s.snap = undefined;
  s.refreshing = null;
}

// A change to redirects (this replica or another, via the cache bus) and any content change (a post published at a
// redirected path, a renamed slug) drop the copy and what it knows about live paths.
onInvalidate("redirects", resetRedirectRules);
onInvalidate("content", resetRedirectRules);

/** Tell every replica the table changed. */
export function invalidateRedirects() {
  broadcastInvalidate("redirects");
}

/**
 * The database rule the proxy should answer for this path, or null. Precedence (D-122): the proxy has already applied
 * config/gone.json and config/redirects.json; a database rule applies only while nothing is live at its path (live
 * content wins, exactly as when the pages alone looked redirects up). Never throws: a failure means "no rule", and the
 * pages' own lookup (findRedirect) still runs.
 */
export async function databaseRedirect(pathname: string): Promise<RedirectRule | null> {
  if (process.env.CONTENT_DIR) return null;
  try {
    const snap = await snapshot();
    if (!snap) return null;
    const from = normalizeRequestPath(pathname);
    const rule = snap.rules.get(from);
    if (!rule || (!rule.gone && !rule.to)) return null;
    let live = snap.live.get(from);
    if (live === undefined) {
      const { liveReason } = await import("./live-paths");
      // Unknown (content store unreadable): leave it to the pages, as before.
      live = await liveReason(from).then((r) => r !== null, () => true);
      snap.live.set(from, live);
    }
    return live ? null : { from, ...rule };
  } catch {
    return null;
  }
}

/** Count one request answered by a rule. Synchronous and never throws; written by flushRedirectHits. */
export function recordRedirectHit(from: string, at = new Date()) {
  const s = state();
  const h = s.hits.get(from);
  if (h) {
    h.n++;
    if (at > h.last) h.last = at;
  } else s.hits.set(from, { n: 1, last: at });
  if (s.timer || process.env.VITEST) return;
  s.timer = setTimeout(() => {
    s.timer = undefined;
    void flushRedirectHits();
  }, HIT_FLUSH_MS);
  (s.timer as { unref?: () => void }).unref?.();
}

/** Write the counted hits: one `hits = hits + n` per redirect. Errors are logged and the counts dropped. */
export async function flushRedirectHits(db?: Db): Promise<number> {
  const s = state();
  if (s.hits.size === 0) return 0;
  const batch = [...s.hits];
  s.hits = new Map();
  try {
    const d = db ?? (await getDb());
    for (const [from, { n, last }] of batch) {
      await d
        .update(schema.redirect)
        .set({ hits: sql`${schema.redirect.hits} + ${n}`, lastHitAt: sql`greatest(${schema.redirect.lastHitAt}, ${last.toISOString()}::timestamptz)` })
        .where(eq(schema.redirect.fromPath, from));
    }
  } catch (err) {
    log.warn("redirect hits not saved", { event: "redirect_hits_write_failed", err });
  }
  return batch.length;
}
