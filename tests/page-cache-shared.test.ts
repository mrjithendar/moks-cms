import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PageCacheHandler, { pageCacheState, pollSharedGeneration, SHARED_PREFIX, useSharedPageCache } from "../cache-handler.mjs";
import { clearPageCache, dropCachedPath, pageCacheStats } from "@/lib/page-cache";

/**
 * The shared page cache (D-329): pages one pod rendered are found by every other pod of the same build, an edit makes
 * every shared copy stale, and a shared cache that is down or slow only costs a render.
 */

/** In-memory stand-in for the site's page-cache Valkey (the commands cache-handler.mjs uses). */
class FakeValkey {
  data = new Map<string, Buffer | string>();
  down = false;
  hang = false;
  private async run<T>(fn: () => T): Promise<T> {
    if (this.hang) return new Promise<T>(() => {});
    if (this.down) throw new Error("connection is closed");
    return fn();
  }
  getBuffer(key: string) {
    return this.run(() => this.buf(key));
  }
  mgetBuffer(...keys: string[]) {
    return this.run(() => keys.map((k) => this.buf(k)));
  }
  set(key: string, value: Buffer) {
    return this.run(() => (this.data.set(key, value), "OK"));
  }
  incr(key: string) {
    return this.run(() => {
      const n = Number(this.data.get(key) ?? 0) + 1;
      this.data.set(key, String(n));
      return n;
    });
  }
  get(key: string) {
    return this.run(() => {
      const v = this.data.get(key);
      return v === undefined ? null : v.toString();
    });
  }
  scan(_cursor: string, _match: "MATCH", pattern: string) {
    const re = new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
    return this.run((): [string, string[]] => ["0", [...this.data.keys()].filter((k) => re.test(k))]);
  }
  del(...keys: string[]) {
    return this.run(() => keys.filter((k) => this.data.delete(k)).length);
  }
  pages() {
    return [...this.data.keys()].filter((k) => k !== `${SHARED_PREFIX}gen`);
  }
  private buf(key: string) {
    const v = this.data.get(key);
    return v === undefined ? null : Buffer.isBuffer(v) ? v : Buffer.from(v);
  }
}

const page = (html: string) => ({
  kind: "APP_PAGE",
  html,
  rscData: Buffer.from(`rsc:${html}`),
  segmentData: new Map([["/_tree", Buffer.from("tree")]]),
  headers: { "x-next-cache-tags": "_N_T_/layout" },
  status: 200,
});

const KEY = "/route-cache/APP_PAGE/abc123/$/blog/hello";
const tick = () => new Promise((r) => setTimeout(r, 2));

/** This pod's memory as a new pod would have it (the shared Valkey keeps its pages). */
function newPod() {
  const s = pageCacheState();
  s.entries.clear();
  s.pending.clear();
  s.bytes = 0;
  s.shared.pending.clear();
}

let valkey: FakeValkey;

beforeEach(async () => {
  newPod();
  const s = pageCacheState();
  s.clearedAt = 0;
  s.remoteClearAt = 0;
  s.pathPurgedAt.clear();
  valkey = new FakeValkey();
  useSharedPageCache(valkey as never, { buildId: "build-1", poll: false });
  await pollSharedGeneration();
});

afterEach(() => {
  useSharedPageCache(null);
  vi.restoreAllMocks();
});

async function render(key: string, html: string) {
  const h = new PageCacheHandler({});
  expect(await h.get(key)).toBeNull();
  await h.set(key, page(html), { cacheControl: { revalidate: 300 } });
  await pageCacheState().shared.lastWrite;
}

describe("shared page cache (cache-handler.mjs, D-329)", () => {
  it("a new pod serves what another pod of the same build rendered, without rendering it again", async () => {
    await render(KEY, "<p>hello</p>");
    expect(valkey.pages()).toHaveLength(1);
    const written = pageCacheState().entries.get(KEY)!.lastModified;

    newPod();
    const hit = await new PageCacheHandler({}).get(KEY);
    expect(hit?.value.html).toBe("<p>hello</p>");
    expect(Buffer.isBuffer(hit?.value.rscData)).toBe(true);
    expect(String(hit?.value.rscData)).toBe("rsc:<p>hello</p>");
    expect(String((hit?.value.segmentData as Map<string, Buffer>).get("/_tree"))).toBe("tree");
    expect(hit?.cacheControl).toEqual({ revalidate: 300 });
    expect(hit?.lastModified).toBe(written); // the page keeps its age: revalidation stays on time
    // Now in this pod's memory too.
    expect(pageCacheState().entries.has(KEY)).toBe(true);
    expect(pageCacheStats().shared).toMatchObject({ state: "connected", hits: 1, writes: 1 });
  });

  it("never serves another build's pages", async () => {
    await render(KEY, "<p>old build</p>");
    newPod();
    useSharedPageCache(valkey as never, { buildId: "build-2", poll: false });
    expect(await new PageCacheHandler({}).get(KEY)).toBeNull();
  });

  it("an edit here makes every shared copy stale; the next render is shared again", async () => {
    await render(KEY, "<p>v1</p>");
    clearPageCache();
    await tick();
    expect(valkey.data.get(`${SHARED_PREFIX}gen`)).toBe("1");
    newPod();
    await render(KEY, "<p>v2</p>");
    newPod();
    expect((await new PageCacheHandler({}).get(KEY))?.value.html).toBe("<p>v2</p>");
  });

  it("a render that started before an edit is not shared as current", async () => {
    const h = new PageCacheHandler({});
    expect(await h.get(KEY)).toBeNull(); // miss: a render starts with the old data
    await valkey.incr(`${SHARED_PREFIX}gen`); // an edit on another pod lands meanwhile
    await h.set(KEY, page("<p>stale</p>"));
    await pageCacheState().shared.lastWrite;
    newPod();
    expect(await new PageCacheHandler({}).get(KEY)).toBeNull();
  });

  it("an edit from another pod over the cache bus: copies written before it are not taken, and no second bump", async () => {
    await render(KEY, "<p>v1</p>");
    await tick();
    clearPageCache({ remote: true });
    await tick();
    expect(valkey.data.get(`${SHARED_PREFIX}gen`)).toBeUndefined(); // the pod where it happened bumps
    expect(await new PageCacheHandler({}).get(KEY)).toBeNull();
  });

  it("each pod clears its memory when the shared generation moves, even without the cache bus", async () => {
    await render(KEY, "<p>v1</p>");
    let cleared = 0;
    const g = globalThis as unknown as { __pageCacheListeners?: Set<() => void> };
    const listener = () => cleared++;
    g.__pageCacheListeners?.add(listener);
    await valkey.incr(`${SHARED_PREFIX}gen`); // an edit on another pod
    await pollSharedGeneration();
    expect(cleared).toBe(1);
    expect(await new PageCacheHandler({}).get(KEY)).toBeNull();
    // The same edit arriving over the bus first is not cleared twice.
    clearPageCache({ remote: true });
    await valkey.incr(`${SHARED_PREFIX}gen`);
    await pollSharedGeneration();
    expect(cleared).toBe(2); // the bus clear only
    g.__pageCacheListeners?.delete(listener);
  });

  it("Purge this page drops that path's shared copies where it was pressed, and only that path", async () => {
    await render(KEY, "<p>hello</p>");
    await render("/route-cache/APP_PAGE/abc123/$/about", "<p>about</p>");
    await render("/route-cache/APP_PAGE/abc123/$/index", "<p>home</p>");
    expect(dropCachedPath("/blog/hello", { remote: true })).toBe(1); // from the bus: this pod's memory only
    await tick();
    expect(valkey.pages()).toHaveLength(3);
    dropCachedPath("/blog/hello");
    await tick();
    expect(valkey.pages()).toHaveLength(2);
    dropCachedPath("/");
    await tick();
    expect(valkey.pages()).toHaveLength(1);
  });

  it("a shared cache that is down only costs a render", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    valkey.down = true;
    const h = new PageCacheHandler({});
    expect(await h.get(KEY)).toBeNull();
    await h.set(KEY, page("<p>local</p>"));
    await pageCacheState().shared.lastWrite;
    expect((await h.get(KEY))?.value.html).toBe("<p>local</p>"); // this pod's memory still serves
    clearPageCache(); // and clears
    await tick();
    expect(await h.get(KEY)).toBeNull();
    expect(pageCacheStats().shared.errors).toBeGreaterThan(0);
  });

  it("a shared cache that hangs is given up on quickly", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    valkey.hang = true;
    const started = performance.now();
    expect(await new PageCacheHandler({}).get(KEY)).toBeNull();
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
