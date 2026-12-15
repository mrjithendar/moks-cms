/** Types for cache-handler.mjs (the ISR page cache; Next loads the .mjs itself). */
export type CachedValue = { kind?: string; html?: string } & Record<string, unknown>;
export type PageCacheEntry = { value: CachedValue; lastModified: number; generation: number; cacheControl: unknown; bytes: number };
/** The commands the shared layer uses (an ioredis client; tests pass a fake). */
export interface SharedClient {
  getBuffer(key: string): Promise<Buffer | null>;
  mgetBuffer(...keys: string[]): Promise<(Buffer | null)[]>;
  set(key: string, value: Buffer, mode: "EX", seconds: number): Promise<unknown>;
  incr(key: string): Promise<number>;
  get(key: string): Promise<string | null>;
  scan(cursor: string, match: "MATCH", pattern: string, count: "COUNT", n: number): Promise<[string, string[]]>;
  del(...keys: string[]): Promise<number>;
}
export type SharedStats = { hits: number; misses: number; writes: number; errors: number; skipped: number };
export type SharedState = {
  client: SharedClient | null;
  buildId: string;
  generation: number;
  seen: number | null;
  pending: Map<string, number>;
  state: string;
  stats: SharedStats;
  lastWrite: Promise<void>;
  ops: { bump(): Promise<void>; dropPath(path: string): Promise<number> };
};
export type PageCacheState = {
  generation: number;
  entries: Map<string, PageCacheEntry>;
  pending: Map<string, number>;
  bytes: number;
  hits: number;
  misses: number;
  clearedAt: number;
  pathPurgedAt: Map<string, number>;
  remoteClearAt: number;
  shared: SharedState;
};
export const SHARED_PREFIX: string;
export function pageCacheState(): PageCacheState;
export function pathOfKey(key: string): string;
export function sharedKey(buildId: string, key: string): string;
export function sharedPathPattern(path: string): string;
export function pollSharedGeneration(s?: PageCacheState): Promise<void>;
export function useSharedPageCache(client: SharedClient | null, opts?: { buildId?: string; poll?: boolean }): void;
export function bumpSharedGeneration(): Promise<void>;
export function dropSharedPath(path: string): Promise<number>;
export default class PageCacheHandler {
  constructor(ctx?: unknown);
  get(key: string): Promise<{ lastModified: number; value: CachedValue; cacheControl: unknown } | null>;
  set(key: string, data: CachedValue | null, ctx?: { cacheControl?: unknown }): Promise<void>;
  revalidateTag(tags?: string | string[]): Promise<void>;
  resetRequestCache(): void;
}
