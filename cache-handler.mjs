// @ts-check
/**
 * ISR page cache (next.config.ts `cacheHandler`): rendered pages and route handlers, in two layers.
 *
 * 1. In memory, per pod (PAGE_CACHE_MAX_MB): the fast path, as before.
 * 2. Shared, outside the pods (PAGE_CACHE_REDIS_URL, optional; D-329): a small Valkey of the site's own that every web
 *    pod reads and writes. A pod that restarts, is added by the autoscaler or replaces another in a release finds the
 *    pages another pod of the same build already rendered, so it starts warm in seconds instead of rendering the site
 *    again. Without the variable, or while that Valkey is down, the pod uses its own memory only, as before D-329:
 *    no request waits on it longer than SHARED_TIMEOUT_MS.
 *
 * Why a custom handler instead of Next's default: the default in-memory cache can only be cleared from inside a
 * request (revalidatePath/revalidateTag throw elsewhere), but a publish on one replica reaches the others as a
 * cache-bus message (src/lib/cache-bus.ts), outside any request. So every entry carries the cache "generation" it was
 * rendered in, and clearing the cache is one counter bump on globalThis (src/lib/page-cache.ts), which the bus
 * listener can do on any replica. Time-based revalidation (each route's `revalidate`) still applies on top.
 *
 * The shared layer keeps the same rules:
 * - Keys carry the build id: a release never serves another build's pages (their HTML names that build's scripts).
 * - A shared counter (`<prefix>gen`) is the shared generation. The pod where an edit happens bumps it once
 *   (page-cache.ts, `bumpShared`); an entry rendered before the bump is never served again. Every pod reads the counter
 *   every POLL_MS and clears its own memory when it moved, so an edit reaches every pod even without the cache bus.
 * - A pod that was just cleared (by the bus or a purge) ignores shared entries written before that moment, in case the
 *   bump has not reached the shared Valkey yet.
 *
 * Next creates one handler instance per request, so the store lives on globalThis, shared by every instance and by
 * the app bundle that bumps the generation. Nothing is written to disk (read-only root filesystem).
 *
 * Optimized images do not come here (that needs `images.customCacheHandler: true`, not set): they keep next/image's
 * own disk cache. `'use cache'` is not used by the site and would need `cacheHandlers` (plural).
 */
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { promisify } from "node:util";
import v8 from "node:v8";
import zlib from "node:zlib";

const KEY = Symbol.for("jithendar.pageCache");
const MAX_BYTES = Math.max(1, Number(process.env.PAGE_CACHE_MAX_MB || 256)) * 1024 * 1024;

/** Shared layer. Prefix of every key in the shared Valkey (its own instance: nothing else uses it). */
export const SHARED_PREFIX = "jc:page:";
// page-cache.ts SHARED_GEN_KEY (the worker's bump) names the same key.
const GEN_KEY = `${SHARED_PREFIX}gen`;
/** A shared lookup that takes longer is a miss: rendering is the fallback, never a slow page. */
const SHARED_TIMEOUT_MS = Math.max(20, Number(process.env.PAGE_CACHE_SHARED_TIMEOUT_MS || 150));
/** How often each pod reads the shared generation. */
const POLL_MS = 2000;
/** Shared entries expire after a day (next.config.ts expireTime); Valkey also evicts the least used when full. */
const SHARED_TTL_SECONDS = 86_400;
/** Compressed entries above this are not shared (one huge response must not crowd out the rest). */
const SHARED_MAX_BYTES = 8 * 1024 * 1024;
/** A shared-generation change this soon after a clear by the cache bus is that same clear: not cleared twice. */
const ECHO_MS = 5000;

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

/**
 * @typedef {{ value: any, lastModified: number, generation: number, cacheControl: any, bytes: number }} Entry
 * @typedef {{
 *   getBuffer(key: string): Promise<Buffer | null>,
 *   mgetBuffer(...keys: string[]): Promise<(Buffer | null)[]>,
 *   set(key: string, value: Buffer, mode: "EX", seconds: number): Promise<unknown>,
 *   incr(key: string): Promise<number>,
 *   get(key: string): Promise<string | null>,
 *   scan(cursor: string, match: "MATCH", pattern: string, count: "COUNT", n: number): Promise<[string, string[]]>,
 *   del(...keys: string[]): Promise<number>,
 * }} SharedClient
 * @typedef {{ hits: number, misses: number, writes: number, errors: number, skipped: number }} SharedStats
 * @typedef {{
 *   generation: number, entries: Map<string, Entry>, pending: Map<string, number>, bytes: number, hits: number, misses: number,
 *   clearedAt: number, pathPurgedAt: Map<string, number>, remoteClearAt: number,
 *   shared: { client: SharedClient | null, connecting: Promise<SharedClient | null> | null, buildId: string, generation: number,
 *             seen: number | null, pending: Map<string, number>, poller: ReturnType<typeof setInterval> | null, state: string,
 *             lastWarn: number, stats: SharedStats, lastWrite: Promise<void>,
             ops: { bump: () => Promise<void>, dropPath: (p: string) => Promise<number> } },
 * }} State
 */

/** @returns {State} */
export function pageCacheState() {
  const g = /** @type {Record<symbol, any>} */ (/** @type {unknown} */ (globalThis));
  const s = (g[KEY] ??= { generation: 0, entries: new Map(), pending: new Map(), bytes: 0, hits: 0, misses: 0 });
  // Fields added by D-329, also on a state another bundle created first (page-cache.ts creates the same shape).
  s.clearedAt ??= 0;
  s.pathPurgedAt ??= new Map();
  s.remoteClearAt ??= 0;
  s.shared ??= {
    client: null,
    connecting: null,
    buildId: "",
    generation: 0,
    seen: null,
    pending: new Map(),
    poller: null,
    state: process.env.PAGE_CACHE_REDIS_URL?.trim() ? "connecting" : "not configured",
    lastWarn: 0,
    stats: { hits: 0, misses: 0, writes: 0, errors: 0, skipped: 0 },
    lastWrite: Promise.resolve(),
  };
  // What page-cache.ts (another bundle) calls on the pod where an edit or a purge happened.
  s.shared.ops ??= { bump: bumpSharedGeneration, dropPath: dropSharedPath };
  return s;
}

/** Rough size of a cached value: HTML, RSC payload and segment data dominate. */
function sizeOf(value) {
  if (!value || typeof value !== "object") return 64;
  let n = 256;
  for (const part of [value.html, value.rscData, value.body, value.postponed]) {
    if (typeof part === "string") n += part.length * 2;
    else if (part && typeof part.byteLength === "number") n += part.byteLength;
  }
  if (value.segmentData instanceof Map) for (const v of value.segmentData.values()) n += v?.byteLength ?? 0;
  return n;
}

/** @param {State} s @param {string} key */
function drop(s, key) {
  const e = s.entries.get(key);
  if (!e) return;
  s.bytes -= e.bytes;
  s.entries.delete(key);
}

/** @param {State} s @param {string} key @param {any} value @param {number} lastModified @param {any} cacheControl */
function storeLocal(s, key, value, lastModified, cacheControl) {
  const bytes = sizeOf(value);
  if (bytes > MAX_BYTES / 4) return; // one huge response must not flush everything else
  s.entries.set(key, { value, lastModified, generation: s.generation, cacheControl, bytes });
  s.bytes += bytes;
  for (const old of s.entries.keys()) {
    if (s.bytes <= MAX_BYTES) break;
    drop(s, old);
  }
}

/**
 * The public path a cache key is for: Next names a page `/route-cache/<kind>/<route hash>/$<path>`, "/" as "/index"
 * (page-cache.ts keyMatcher reads it the same way). Plain paths (tests, older format) are their own path.
 * @param {string} key
 */
export function pathOfKey(key) {
  const i = key.lastIndexOf("/$");
  return i >= 0 ? key.slice(i + 2) : key;
}

/** @param {string} text */
const hash = (text) => createHash("sha1").update(text).digest("hex").slice(0, 20);

/**
 * Shared key of one cache entry: build id, then the path's hash (so "Purge this page" can find every entry of a path
 * with one SCAN pattern), then the whole key's hash.
 * @param {string} buildId @param {string} key
 */
export function sharedKey(buildId, key) {
  return `${SHARED_PREFIX}${buildId}:${hash(pathOfKey(key))}:${hash(key)}`;
}

/** @param {string} p a public path as page-cache.ts names it ("/" stays "/") */
export function sharedPathPattern(p) {
  return `${SHARED_PREFIX}*:${hash(p === "/" ? "/index" : p)}:*`;
}

/** @template T @param {Promise<T>} p @returns {Promise<T>} */
function timed(p) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("shared page cache timeout")), SHARED_TIMEOUT_MS);
    timer.unref?.();
  });
  return /** @type {Promise<T>} */ (Promise.race([p, timeout]).finally(() => clearTimeout(timer)));
}

/** @param {State} s @param {unknown} err */
function failed(s, err) {
  s.shared.stats.errors++;
  const now = Date.now();
  if (now - s.shared.lastWarn < 60_000) return; // at most one line a minute
  s.shared.lastWarn = now;
  console.warn(JSON.stringify({ level: "warn", msg: "shared page cache unavailable, using this pod's memory", event: "page_cache_shared_error", err: String(/** @type {Error} */ (err)?.message ?? err).slice(0, 200) }));
}

/** @param {any} ctx Next's handler context (serverDistDir is `<app>/.next/server`). */
function buildIdOf(ctx) {
  const candidates = [ctx?.serverDistDir ? path.join(ctx.serverDistDir, "..", "BUILD_ID") : null, path.join(process.cwd(), ".next", "BUILD_ID")];
  for (const file of candidates) {
    if (!file) continue;
    try {
      const id = readFileSync(file, "utf8").trim();
      if (id) return id;
    } catch {
      // next candidate
    }
  }
  return process.env.GIT_SHA?.trim() || "dev";
}

/**
 * Clear this pod's memory because the shared generation moved (an edit on another pod). The warm-up and the other
 * listeners page-cache.ts keeps on globalThis run as for any other clear.
 * @param {State} s
 */
function clearFromShared(s) {
  s.generation++;
  s.clearedAt = Date.now();
  const listeners = /** @type {{ __pageCacheListeners?: Set<() => void> }} */ (/** @type {unknown} */ (globalThis)).__pageCacheListeners;
  for (const l of listeners ?? []) {
    try {
      l();
    } catch {
      // a listener's failure is its own
    }
  }
}

/** One read of the shared generation. Exported for tests. @param {State} [s] */
export async function pollSharedGeneration(s = pageCacheState()) {
  const c = s.shared.client;
  if (!c) return;
  try {
    const gen = Number((await timed(c.get(GEN_KEY))) ?? 0);
    s.shared.generation = gen;
    if (s.shared.seen === null) s.shared.seen = gen; // first read: nothing to catch up on
    else if (gen !== s.shared.seen) {
      s.shared.seen = gen;
      if (Date.now() - s.remoteClearAt > ECHO_MS) clearFromShared(s);
    }
  } catch (err) {
    failed(s, err);
  }
}

/**
 * Use this client for the shared layer (server start, below; tests pass an in-memory fake). Null turns it off.
 * @param {SharedClient | null} client @param {{ buildId?: string, poll?: boolean }} [opts]
 */
export function useSharedPageCache(client, opts = {}) {
  const s = pageCacheState();
  if (s.shared.poller) clearInterval(s.shared.poller);
  s.shared.poller = null;
  s.shared.client = client;
  s.shared.seen = null;
  s.shared.pending.clear();
  s.shared.stats = { hits: 0, misses: 0, writes: 0, errors: 0, skipped: 0 };
  if (opts.buildId) s.shared.buildId = opts.buildId;
  s.shared.state = client ? "connected" : "not configured";
  if (client && opts.poll !== false) {
    void pollSharedGeneration(s);
    s.shared.poller = setInterval(() => void pollSharedGeneration(s), POLL_MS);
    s.shared.poller.unref?.();
  }
}

/** Connects once per process, in the background; requests never wait for it. @param {State} s */
function connectShared(s) {
  const url = process.env.PAGE_CACHE_REDIS_URL?.trim();
  if (!url || s.shared.client || s.shared.connecting) return;
  s.shared.connecting = (async () => {
    try {
      const { Redis } = await import("ioredis");
      const client = new Redis(url, {
        connectionName: `jithendar-com:pagecache:${process.env.HOSTNAME ?? "local"}`,
        // A command while disconnected fails at once (this pod's memory serves); reconnects keep trying.
        enableOfflineQueue: false,
        maxRetriesPerRequest: 0,
        connectTimeout: 2000,
        commandTimeout: SHARED_TIMEOUT_MS * 4,
        retryStrategy: (times) => Math.min(times * 500, 5000),
      });
      client.on("error", (err) => failed(s, err));
      client.on("ready", () => (s.shared.state = "connected"));
      client.on("close", () => (s.shared.state = "disconnected"));
      useSharedPageCache(/** @type {SharedClient} */ (/** @type {unknown} */ (client)));
      s.shared.state = client.status === "ready" ? "connected" : "connecting";
      return /** @type {SharedClient} */ (/** @type {unknown} */ (client));
    } catch (err) {
      s.shared.state = "unavailable";
      failed(s, err);
      return null;
    }
  })();
}

/** @param {State} s @param {string} key @param {number} startedGeneration */
async function sharedGet(s, key, startedGeneration) {
  const c = s.shared.client;
  if (!c || !s.shared.buildId) return null;
  try {
    const [genBuf, buf] = await timed(c.mgetBuffer(GEN_KEY, sharedKey(s.shared.buildId, key)));
    const gen = genBuf ? Number(genBuf.toString()) : 0;
    s.shared.generation = gen;
    // The render that follows a miss writes under the generation it started in.
    s.shared.pending.set(key, gen);
    if (!buf) return null;
    const entry = v8.deserialize(await gunzip(buf));
    if (entry.g !== gen) return null; // rendered before an edit
    // Cleared here (bus, purge) after it was written: the edit's bump may not have reached the shared Valkey yet.
    if (entry.lm <= s.clearedAt || entry.lm <= (s.pathPurgedAt.get(pathOfKey(key)) ?? 0)) return null;
    if (s.generation !== startedGeneration) return null; // cleared while we waited
    return entry;
  } catch (err) {
    failed(s, err);
    return null;
  }
}

/** @param {State} s @param {string} key @param {any} value @param {number} lastModified @param {any} cacheControl */
async function sharedSet(s, key, value, lastModified, cacheControl) {
  const c = s.shared.client;
  const gen = s.shared.pending.get(key) ?? s.shared.generation;
  s.shared.pending.delete(key);
  if (!c || !s.shared.buildId) return;
  try {
    const buf = await gzip(v8.serialize({ v: value, lm: lastModified, cc: cacheControl, g: gen }), { level: 1 });
    if (buf.byteLength > SHARED_MAX_BYTES) {
      s.shared.stats.skipped++;
      return;
    }
    await timed(c.set(sharedKey(s.shared.buildId, key), buf, "EX", SHARED_TTL_SECONDS));
    s.shared.stats.writes++;
  } catch (err) {
    // A value v8 cannot copy (a function, a stream) stays in this pod's memory only.
    failed(s, err);
  }
}

/**
 * Called by page-cache.ts on the pod where an edit happened: every shared entry becomes stale. Never throws.
 * @returns {Promise<void>}
 */
export async function bumpSharedGeneration() {
  const s = pageCacheState();
  const c = s.shared.client;
  if (!c) return;
  try {
    const gen = await timed(c.incr(GEN_KEY));
    s.shared.generation = gen;
    s.shared.seen = gen; // our own bump: no second clear here when the poll sees it
  } catch (err) {
    failed(s, err);
  }
}

/**
 * Called by page-cache.ts on the pod where "Purge this page" was pressed: drops that path's shared entries (every
 * build). Never throws. @param {string} p @returns {Promise<number>}
 */
export async function dropSharedPath(p) {
  const s = pageCacheState();
  const c = s.shared.client;
  if (!c) return 0;
  let dropped = 0;
  try {
    let cursor = "0";
    do {
      const [next, keys] = await c.scan(cursor, "MATCH", sharedPathPattern(p), "COUNT", 500);
      cursor = next;
      if (keys.length) dropped += await c.del(...keys);
    } while (cursor !== "0");
  } catch (err) {
    failed(s, err);
  }
  return dropped;
}

export default class PageCacheHandler {
  /** @param {any} [ctx] Next's context (fs, serverDistDir, …); only serverDistDir is read, for the build id. */
  constructor(ctx) {
    const s = pageCacheState();
    if (!s.shared.buildId) s.shared.buildId = buildIdOf(ctx);
    connectShared(s);
  }

  /** @param {string} key */
  async get(key) {
    const s = pageCacheState();
    const e = s.entries.get(key);
    if (e && e.generation === s.generation) {
      // LRU: most recently used last.
      s.entries.delete(key);
      s.entries.set(key, e);
      s.hits++;
      return { lastModified: e.lastModified, value: e.value, cacheControl: e.cacheControl };
    }
    if (e) drop(s, key);
    // The render that follows this miss started in this generation: if the cache is cleared while it runs, its
    // result (rendered from older data) must not be stored as current.
    const started = s.generation;
    s.pending.set(key, started);
    const shared = await sharedGet(s, key, started);
    if (shared && s.pending.get(key) === started) {
      s.pending.delete(key);
      s.shared.pending.delete(key);
      storeLocal(s, key, shared.v, shared.lm, shared.cc);
      s.shared.stats.hits++;
      s.hits++;
      return { lastModified: shared.lm, value: shared.v, cacheControl: shared.cc };
    }
    if (s.shared.client) s.shared.stats.misses++;
    s.misses++;
    return null;
  }

  /** @param {string} key @param {any} data @param {{ cacheControl?: unknown }} [ctx] */
  async set(key, data, ctx) {
    const s = pageCacheState();
    const started = s.pending.get(key) ?? s.generation;
    s.pending.delete(key);
    drop(s, key);
    if (data === null || started !== s.generation) {
      s.shared.pending.delete(key);
      return;
    }
    const lastModified = Date.now();
    storeLocal(s, key, data, lastModified, ctx?.cacheControl);
    // In the background: the response never waits for the shared copy.
    if (sizeOf(data) <= MAX_BYTES / 4) s.shared.lastWrite = sharedSet(s, key, data, lastModified, ctx?.cacheControl);
    else s.shared.pending.delete(key);
  }

  /** revalidatePath/revalidateTag (this process): the site is small, so any tag clears every page, here and shared. */
  async revalidateTag() {
    const s = pageCacheState();
    s.generation++;
    s.clearedAt = Date.now();
    await bumpSharedGeneration();
  }

  resetRequestCache() {}
}
