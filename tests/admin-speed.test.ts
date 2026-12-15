import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentLlmStatus } from "@/lib/seo-agent/client";

vi.mock("server-only", () => ({}));

/**
 * Admin pages answer quickly (2026-12-15): the budget banner's LiteLLM check is kept for a minute and streamed on its
 * own, the menu badges are counted at most every few seconds, the session is read once per request, and long lists
 * do not preload a page for every row.
 */

const read = (p: string) => readFileSync(path.resolve(import.meta.dirname, "..", p), "utf8");
const status = (spend: number): AgentLlmStatus => ({
  gateway: "litellm",
  configured: true,
  base_url: null,
  aliases: { default: null, fast: null },
  healthy: true,
  checked_at: "",
  keys: [],
  team: { alias: "site", spend_usd: spend, max_budget_usd: 10, budget_duration: null, budget_reset_at: null, models: [] },
  models: [],
  errors: [],
} as unknown as AgentLlmStatus);

describe("the budget banner's LiteLLM check", () => {
  afterEach(async () => (await import("@/lib/seo-agent/llm-status-cache")).clearLlmStatusCache());

  it("asks the agent once a minute, however many pages ask", async () => {
    const { cachedLlmStatus } = await import("@/lib/seo-agent/llm-status-cache");
    let t = 0;
    const load = vi.fn(async () => status(1));
    const [a, b] = await Promise.all([cachedLlmStatus({ load, now: () => t }), cachedLlmStatus({ load, now: () => t })]);
    expect(a?.team?.spend_usd).toBe(1);
    expect(b?.team?.spend_usd).toBe(1);
    t = 30_000;
    await cachedLlmStatus({ load, now: () => t });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("answers at once with the kept answer after a minute, and refreshes it in the background", async () => {
    const { cachedLlmStatus } = await import("@/lib/seo-agent/llm-status-cache");
    let t = 0;
    let spend = 1;
    const load = vi.fn(async () => status(spend));
    await cachedLlmStatus({ load, now: () => t });
    t = 61_000;
    spend = 2;
    expect((await cachedLlmStatus({ load, now: () => t }))?.team?.spend_usd).toBe(1);
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    await new Promise((r) => setTimeout(r, 0));
    expect((await cachedLlmStatus({ load, now: () => t }))?.team?.spend_usd).toBe(2);
  });

  it("does not hold a page while the agent is slow, and keeps a failure for the minute", async () => {
    const { cachedLlmStatus } = await import("@/lib/seo-agent/llm-status-cache");
    const slow = vi.fn(() => new Promise<AgentLlmStatus>(() => {}));
    expect(await cachedLlmStatus({ load: slow, waitMs: 5 })).toBeNull();
    (await import("@/lib/seo-agent/llm-status-cache")).clearLlmStatusCache();
    const failing = vi.fn(async () => {
      throw new Error("no answer");
    });
    expect(await cachedLlmStatus({ load: failing })).toBeNull();
    expect(await cachedLlmStatus({ load: failing })).toBeNull();
    expect(failing).toHaveBeenCalledTimes(1);
  });

  it("is streamed in its own Suspense boundary, so the page never waits for it", () => {
    const layout = read("src/app/admin/(growth)/layout.tsx");
    expect(layout).toMatch(/<Suspense fallback=\{null\}>\s*<LlmBudgetBanner \/>\s*<\/Suspense>/);
    expect(read("src/components/seo/LlmBudgetBanner.tsx")).not.toContain("getLlmStatus(");
  });
});

describe("the admin menu's badges", () => {
  afterEach(async () => (await import("@/lib/admin-badges")).clearAdminBadges());

  it("are counted once for every request in a few seconds", async () => {
    const { adminBadges } = await import("@/lib/admin-badges");
    let t = 0;
    const counter = vi.fn(async () => ({ comments: { pending: 2, reported: 1 }, unreadMessages: 3, review: 4 }));
    const all = await Promise.all([1, 2, 3].map(() => adminBadges({ counter, now: () => t })));
    expect(all.every((b) => b.review === 4)).toBe(true);
    t = 9_000;
    await adminBadges({ counter, now: () => t });
    expect(counter).toHaveBeenCalledTimes(1);
    t = 11_000;
    await adminBadges({ counter, now: () => t });
    expect(counter).toHaveBeenCalledTimes(2);
  });

  it("are what the admin layout draws, not queries of its own", () => {
    const layout = read("src/app/admin/layout.tsx");
    expect(layout).toContain("adminBadges()");
    expect(layout).not.toContain("moderationCounts(");
    expect(layout).not.toContain("reviewCount(");
  });
});

describe("one session lookup per request", () => {
  it("shares getSessionUser across the layouts and the page", () => {
    expect(read("src/lib/session.ts")).toMatch(/export const getSessionUser = cache\(/);
  });
});

describe("long admin lists do not preload a page per row", () => {
  it.each([
    ["src/app/admin/posts/BulkPosts.tsx", 1], // a row's Edit is in RowActions since D-332
    ["src/components/admin/RowActions.tsx", 1],
    ["src/app/admin/posts/page.tsx", 2], // the status tabs are menu entries since D-322
    ["src/app/admin/(growth)/calendar/page.tsx", 4],
    ["src/components/editorial/workspace/WeeklyPlanner.tsx", 4],
    ["src/components/editorial/DiscoveryActivity.tsx", 2],
  ])("%s", (file, n) => {
    expect(read(file).match(/<Link prefetch=\{false\}/g)?.length ?? 0).toBeGreaterThanOrEqual(n);
  });
});

describe("admin links preload nothing by default", () => {
  it("the admin link turns preloading off unless a caller asks for it", () => {
    const src = read("src/components/admin/AdminLink.tsx");
    expect(src).toMatch(/prefetch=\{prefetch \?\? false\}/);
  });

  it("no admin page or admin component imports next/link directly", async () => {
    const { readdirSync, statSync } = await import("node:fs");
    const root = path.resolve(import.meta.dirname, "..");
    const walk = (dir: string): string[] =>
      readdirSync(path.join(root, dir)).flatMap((f) => {
        const p = path.join(dir, f);
        return statSync(path.join(root, p)).isDirectory() ? walk(p) : /\.tsx?$/.test(f) ? [p] : [];
      });
    const dirs = ["src/app/admin", "src/components/admin", "src/components/editorial", "src/components/seo", "src/components/crewai", "src/components/news"];
    const direct = dirs.flatMap(walk).filter((f) => !f.endsWith("AdminLink.tsx") && /from "next\/link"/.test(read(f)));
    expect(direct).toEqual([]);
  });
});

describe("Discovery lists the newest runs first and the rest on request", () => {
  it("caps the activity list and the funnel's run table", () => {
    const activity = read("src/components/editorial/DiscoveryActivity.tsx");
    expect(activity).toMatch(/a\.executions\.slice\(0, ACTIVITY_LIST_LIMIT\)/);
    expect(activity).toContain("Show all {n(a.executions.length)} runs");
    const funnel = read("src/components/editorial/workspace/DiscoverySection.tsx");
    expect(funnel).toMatch(/all\.slice\(0, RUNS_TABLE_LIMIT\)/);
    expect(funnel).toContain("Show all {n(all.length)} runs");
  });
});

describe("server load (2026-12-15, round 3)", () => {
  it("keeps the whole public site in the page cache by default", () => {
    // 64 MB held 72 of ~280 pages on the live site (38% served from the cache); the warm-up evicted its own work.
    expect(read("cache-handler.mjs")).toContain("process.env.PAGE_CACHE_MAX_MB || 256)");
    expect(read("src/lib/cache-admin.ts")).toContain("process.env.PAGE_CACHE_MAX_MB || 256)");
  });

  it("names the pod, not the listen address", async () => {
    const { podName } = await import("@/lib/pod-name");
    const { hostname } = await import("node:os");
    vi.stubEnv("HOSTNAME", "0.0.0.0");
    expect(podName()).toBe(hostname() || "local");
    vi.stubEnv("HOSTNAME", "jithendar-com-abc");
    expect(podName()).toBe("jithendar-com-abc");
    vi.unstubAllEnvs();
  });

  it("does not wait for the agent or rewrite the catalogue on every visit to Flows", () => {
    const page = read("src/app/admin/crewai/flows/page.tsx");
    expect(page).toContain("syncAgentFlows(");
    expect(page).not.toContain("syncFromAgent(");
    const lib = read("src/lib/crewai/catalogue.ts");
    expect(lib).toContain("FRESH_MS = 60_000");
    // One copy for every page bundle of the process (D-323), and one statement per catalogue, not one per flow.
    expect(lib).toContain('Symbol.for("jithendar.agentCatalogue")');
    const catalog = read("src/lib/crewai/catalog.ts");
    expect(catalog.match(/jsonb_to_recordset/g)?.length).toBe(2);
  });

  it("starts the Dashboard's admin queries with its counts", () => {
    const lib = read("src/lib/dashboard.ts");
    expect(lib.indexOf("const adminOnlyP")).toBeLessThan(lib.indexOf("postCounts(),"));
  });

  it("knows which post rows reach public pages", async () => {
    const { readerRelevant } = await import("@/lib/posts");
    type Row = Parameters<typeof readerRelevant>[0];
    const row = (status: string) => ({ status }) as unknown as Row;
    expect(readerRelevant(row("draft"))).toBe(false);
    expect(readerRelevant(row("review"))).toBe(false);
    expect(readerRelevant(row("archived"))).toBe(false);
    expect(readerRelevant(row("published"))).toBe(true);
    expect(readerRelevant(row("scheduled"))).toBe(true);
    expect(readerRelevant(null)).toBe(false);
  });
});
