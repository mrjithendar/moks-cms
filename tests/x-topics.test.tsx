import { sql } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";
import { settingsInput } from "./seo-fixtures";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }) }));

await import("@/lib/seo-intel/handlers");
const { runSeoJob, dueSlots } = await import("@/lib/seo-intel/jobs");
const { DEFAULT_SEO_SETTINGS, publicSettings, saveSeoSettings } = await import("@/lib/seo-intel/settings");
const { parseTopic, spikeOf, isSpike, fetchDailyCounts, latestXCounts, monthRequests, XApiError } = await import("@/lib/seo-intel/x-topics");

const ENV = { SITE_URL: "https://jithendar.com", X_BEARER_TOKEN: "test-x-bearer-token-12345678901234567890" };
const NOW = new Date("2026-12-03T10:00:00Z");

function dailyBuckets(counts: number[], endUtcDay = "2026-12-03"): { start: string; end: string; tweet_count: number }[] {
  const endMs = Date.parse(`${endUtcDay}T00:00:00Z`);
  const dayMs = 86_400_000;
  return [
    // Leading partial bucket (excluded by spikeOf)
    { start: new Date(endMs - counts.length * dayMs - 12 * 3_600_000).toISOString(), end: new Date(endMs - counts.length * dayMs).toISOString(), tweet_count: 999 },
    ...counts.map((tweet_count, i) => ({
      start: new Date(endMs - (counts.length - i) * dayMs).toISOString(),
      end: new Date(endMs - (counts.length - i - 1) * dayMs).toISOString(),
      tweet_count,
    })),
    // Trailing partial bucket for the current UTC day (excluded by spikeOf)
    { start: new Date(endMs).toISOString(), end: new Date(endMs + 10 * 3_600_000).toISOString(), tweet_count: 5 },
  ];
}

function fakeX(answer: (query: string) => Response | { start: string; end: string; tweet_count: number }[]) {
  const calls: { query: string; granularity: string | null; auth: string | null }[] = [];
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const u = new URL(String(input));
    const query = u.searchParams.get("query") ?? "";
    calls.push({ query, granularity: u.searchParams.get("granularity"), auth: new Headers(init?.headers).get("authorization") });
    const out = answer(query);
    return out instanceof Response ? out : Response.json({ data: out });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

const xOn = (over: Partial<typeof DEFAULT_SEO_SETTINGS.x> = {}) =>
  settingsInput({ x: { ...DEFAULT_SEO_SETTINGS.x, enabled: true, topics: ["Kubernetes | kubernetes OR k8s -is:retweet"], spikeRatio: 2, minPosts: 20, ...over } });

describe("X topic spikes helpers", () => {
  it("parses labelled and bare topic lines", () => {
    expect(parseTopic("Kubernetes | kubernetes OR k8s -is:retweet")).toEqual({ label: "Kubernetes", query: "kubernetes OR k8s -is:retweet" });
    expect(parseTopic("  envoy gateway  ")).toEqual({ label: "envoy gateway", query: "envoy gateway" });
    expect(parseTopic(" | bare query")).toEqual({ label: "bare query", query: "bare query" });
  });

  it("computes latest complete UTC day vs median baseline and ignores partial buckets", () => {
    const buckets = dailyBuckets([10, 12, 8, 10, 45]).map((b) => ({ start: b.start, end: b.end, posts: b.tweet_count }));
    const s = spikeOf(buckets, NOW);
    expect(s).toEqual({ day: "2026-12-02", posts: 45, baseline: 10, ratio: 4.5 });

    // Quiet baseline of 0 counts as 1 post/day.
    const quiet = dailyBuckets([0, 0, 0, 40]).map((b) => ({ start: b.start, end: b.end, posts: b.tweet_count }));
    expect(spikeOf(quiet, NOW)).toEqual({ day: "2026-12-02", posts: 40, baseline: 0, ratio: 40 });

    // Only one complete day: baseline and ratio are null.
    const one = dailyBuckets([25]).map((b) => ({ start: b.start, end: b.end, posts: b.tweet_count }));
    expect(spikeOf(one, NOW)).toEqual({ day: "2026-12-02", posts: 25, baseline: null, ratio: null });
    expect(spikeOf([], NOW)).toBeNull();
  });

  it("evaluates spike thresholds only once spikeRatio is set", () => {
    const s = { day: "2026-12-02", posts: 30, baseline: 10, ratio: 3 };
    expect(isSpike(s, { ...DEFAULT_SEO_SETTINGS.x, spikeRatio: null, minPosts: null })).toBe(false);
    expect(isSpike(s, { ...DEFAULT_SEO_SETTINGS.x, spikeRatio: 3, minPosts: null })).toBe(true);
    expect(isSpike(s, { ...DEFAULT_SEO_SETTINGS.x, spikeRatio: 3, minPosts: 31 })).toBe(false);
    expect(isSpike(s, { ...DEFAULT_SEO_SETTINGS.x, spikeRatio: 3, minPosts: 30 })).toBe(true);
  });

  it("maps X HTTP errors and counts every request that reached X", async () => {
    let sent = 0;
    const ok = fakeX(() => dailyBuckets([10, 20]));
    const rows = await fetchDailyCounts("tok", "k8s", ok.fetchImpl, () => void sent++);
    expect(sent).toBe(1);
    expect(ok.calls[0]).toEqual({ query: "k8s", granularity: "day", auth: "Bearer tok" });
    expect(rows.length).toBe(4);

    for (const [status, code] of [
      [401, "auth"],
      [403, "auth"],
      [402, "quota"],
      [429, "rate_limited"],
      [400, "bad_query"],
      [500, "api"],
    ] as const) {
      let called = 0;
      const errFetch = (async () => Response.json({ detail: `status ${status}` }, { status })) as unknown as typeof fetch;
      await expect(fetchDailyCounts("tok", "k8s", errFetch, () => void called++)).rejects.toMatchObject({ code });
      expect(called).toBe(1);
    }

    const netErr = (async () => {
      throw new Error("ECONNRESET");
    }) as unknown as typeof fetch;
    await expect(fetchDailyCounts("tok", "k8s", netErr)).rejects.toBeInstanceOf(XApiError);
  });

  it("schedules nothing while disabled or without hourUtc, and schedules once hourUtc is reached", () => {
    expect(dueSlots(DEFAULT_SEO_SETTINGS, NOW).map((d) => d.type)).not.toContain("x_topic_counts");
    const noHour = { ...DEFAULT_SEO_SETTINGS, x: { ...DEFAULT_SEO_SETTINGS.x, enabled: true, topics: ["k8s"], hourUtc: null } };
    expect(dueSlots(noHour, NOW).map((d) => d.type)).not.toContain("x_topic_counts");
    const later = { ...DEFAULT_SEO_SETTINGS, x: { ...DEFAULT_SEO_SETTINGS.x, enabled: true, topics: ["k8s"], hourUtc: 14 } };
    expect(dueSlots(later, NOW).map((d) => d.type)).not.toContain("x_topic_counts");
    const due = { ...DEFAULT_SEO_SETTINGS, x: { ...DEFAULT_SEO_SETTINGS.x, enabled: true, topics: ["k8s"], hourUtc: 10 } };
    expect(dueSlots(due, NOW).map((d) => d.type)).toContain("x_topic_counts");
  });
});

describe("X topic spikes job and UI", () => {
  let db: Db;
  beforeEach(async () => {
    db = await freshDb();
    await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  });
  afterEach(() => setDbForTests(undefined));

  it("skips when disabled, when no topics are set, or when the token is missing", async () => {
    await saveSeoSettings(settingsInput(), "admin");
    expect((await runSeoJob({ type: "x_topic_counts", trigger: "manual" }, { env: ENV, now: () => NOW })).errorCode).toBe("disabled");

    await saveSeoSettings(xOn({ topics: [] }), "admin");
    expect((await runSeoJob({ type: "x_topic_counts", trigger: "manual" }, { env: ENV, now: () => NOW })).errorCode).toBe("no_topics");

    await saveSeoSettings(xOn(), "admin");
    expect((await runSeoJob({ type: "x_topic_counts", trigger: "manual" }, { env: { SITE_URL: ENV.SITE_URL }, now: () => NOW })).errorCode).toBe("not_configured");
  });

  it("stores daily counts, creates one calendar idea per topic per week on spike, and enforces monthlyRequestCap", async () => {
    await saveSeoSettings(
      xOn({
        topics: ["Kubernetes | kubernetes OR k8s -is:retweet", "Rust | rustlang -is:retweet", "eBPF | ebpf -is:retweet"],
        monthlyRequestCap: 2,
      }),
      "admin",
    );
    const { fetchImpl, calls } = fakeX((q) => (q.includes("k8s") ? dailyBuckets([10, 12, 10, 50]) : dailyBuckets([20, 22, 20, 21])));

    // Cap of 2: checks first 2 topics, leaves 3rd unchecked → partial
    const first = await runSeoJob({ type: "x_topic_counts", trigger: "manual" }, { env: ENV, fetchImpl, now: () => NOW });
    expect(first.status).toBe("partial");
    expect(first.errorCode).toBe("budget");
    expect(calls).toHaveLength(2);
    expect(await monthRequests(db, NOW)).toBe(2);

    const stored = await latestXCounts(db, NOW);
    expect(stored).toHaveLength(2);
    expect(stored[0]).toMatchObject({ topic: "Kubernetes", day: "2026-12-02", posts: 50, baseline: 10, ratio: 5, spike: true });
    expect(stored[1]).toMatchObject({ topic: "Rust", spike: false });

    const ideas = rowsOf<{ title: string; brief: { source: string } }>(await db.execute(sql`select title, brief from seo_editorial_calendar where brief ->> 'source' = 'x'`));
    expect(ideas).toHaveLength(1);
    expect(ideas[0]!.title).toContain("Kubernetes");

    // Monthly cap already reached → skipped with budget
    const capped = await runSeoJob({ type: "x_topic_counts", trigger: "manual" }, { env: ENV, fetchImpl, now: () => NOW });
    expect(capped.status).toBe("skipped");
    expect(capped.errorCode).toBe("budget");
    expect(calls).toHaveLength(2);

    // Raising the cap and re-running in the same week does not duplicate the Kubernetes calendar idea
    await saveSeoSettings(xOn({ topics: ["Kubernetes | kubernetes OR k8s -is:retweet"], monthlyRequestCap: 10 }), "admin");
    const second = await runSeoJob({ type: "x_topic_counts", trigger: "manual" }, { env: ENV, fetchImpl, now: () => NOW });
    expect(second.status).toBe("succeeded");
    const afterIdeas = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from seo_editorial_calendar where brief ->> 'source' = 'x'`));
    expect(afterIdeas[0]!.n).toBe(1);
  });

  it("continues after a bad_query error but stops immediately on auth failure", async () => {
    await saveSeoSettings(xOn({ topics: ["Bad | bad query", "Good | good query"] }), "admin");
    const badOne = fakeX((q) => (q === "bad query" ? Response.json({ detail: "Invalid operator" }, { status: 400 }) : dailyBuckets([5, 5, 5, 6])));
    const res = await runSeoJob({ type: "x_topic_counts", trigger: "manual" }, { env: ENV, fetchImpl: badOne.fetchImpl, now: () => NOW });
    expect(res.status).toBe("partial");
    expect(res.errorCode).toBe("bad_query");
    expect(badOne.calls).toHaveLength(2);
    expect(await latestXCounts(db, NOW)).toHaveLength(1);

    const denied = fakeX(() => Response.json({ detail: "Unauthorized" }, { status: 401 }));
    const fail = await runSeoJob({ type: "x_topic_counts", trigger: "manual" }, { env: ENV, fetchImpl: denied.fetchImpl, now: () => NOW });
    expect(fail.status).toBe("failed");
    expect(fail.errorCode).toBe("auth");
    expect(denied.calls).toHaveLength(1);
  });

  it("renders X topic spikes with a multiline topics textarea and optional numeric fields in SettingsForm", async () => {
    const { SettingsForm } = await import("@/components/seo/SettingsForm");
    const html = renderToStaticMarkup(<SettingsForm initial={publicSettings(DEFAULT_SEO_SETTINGS)} only="x-topic-spikes" />);
    expect(html).toContain("X topic spikes");
    expect(html).toContain("<textarea");
    expect(html).toContain('id="seo-x-topics"');
    expect(html).toContain('id="seo-x-hourUtc"');
    expect(html).toContain('id="seo-x-spikeRatio"');
    expect(html).toContain('id="seo-x-minPosts"');
    expect(html).toContain('id="seo-x-monthlyRequestCap"');
  });

  it("reads a newly saved X_BEARER_TOKEN fresh from the database, strips a leading Bearer prefix, and serves CrewAI flow callbacks", async () => {
    const rt = await import("@/lib/runtime-settings");
    const { xTopicsPlanCallback, xTopicsCheckCallback, xTopicsFinishCallback } = await import("@/lib/seo-intel/x-topics-callbacks");
    const { SCHEDULABLE_FLOWS, flowInfo } = await import("@/lib/crewai/flows");

    expect(SCHEDULABLE_FLOWS).toContain("x_topic_spikes_flow");
    expect(flowInfo("x_topic_spikes_flow").label).toBe("X topic spikes");

    // Warm the runtime-settings cache BEFORE saving the token (simulates a worker pod before an admin saves X API).
    expect((await rt.effectiveEnv()).X_BEARER_TOKEN).toBeUndefined();

    // Save the token with an accidental "Bearer " prefix, then verify effectiveEnv({ fresh: true }) and callbacks see it.
    await rt.saveRuntimeGroup({ id: "admin", role: "admin", label: "admin@example.com" }, "x-api", {
      X_BEARER_TOKEN: "Bearer AAAAAAAAAAAAAAAAAAAA-test-token-1234567890",
    });
    const fresh = await rt.effectiveEnv({ fresh: true });
    expect(fresh.X_BEARER_TOKEN).toBe("AAAAAAAAAAAAAAAAAAAA-test-token-1234567890");

    await saveSeoSettings(xOn({ topics: ["Kubernetes | kubernetes OR k8s -is:retweet"], monthlyRequestCap: 100 }), "admin");
    const plan = await xTopicsPlanCallback({ now: NOW });
    expect(plan).toMatchObject({ enabled: true, configured: true, tokenSource: "admin", monthlyRequestCap: 100, usedThisMonth: 0, remainingThisMonth: 100 });
    expect(plan.topics).toEqual([{ label: "Kubernetes", query: "kubernetes OR k8s -is:retweet" }]);

    const { fetchImpl, calls } = fakeX(() => dailyBuckets([10, 12, 10, 55]));
    const checked = await xTopicsCheckCallback({ label: "Kubernetes", query: "kubernetes OR k8s -is:retweet" }, { fetchImpl, now: NOW });
    expect(calls[0]!.auth).toBe("Bearer AAAAAAAAAAAAAAAAAAAA-test-token-1234567890");
    expect(checked).toMatchObject({ topic: "Kubernetes", day: "2026-12-02", posts: 55, baseline: 10, ratio: 5.5, spike: true });

    const fin = await xTopicsFinishCallback(
      {
        spikes: [{ topic: checked.topic, query: checked.query, day: checked.day!, posts: checked.posts!, baseline: checked.baseline, ratio: checked.ratio }],
        requestsSent: 1,
        checked: 1,
        refused: [],
        notChecked: 0,
        status: "succeeded",
        flowRunId: "run-x-1",
        slot: "2026-12-03",
        trigger: "schedule",
      },
      NOW,
    );
    expect(fin).toEqual({ ideas: 1, usedThisMonth: 1 });
    const [job] = rowsOf<{ status: string; api_requests: number; detail: { via?: string; flowRunId?: string; slot?: string } }>(
      await db.execute(sql`select status, api_requests, detail from seo_sync_jobs where job_type = 'x_topic_counts' order by started_at desc limit 1`),
    );
    expect(job).toMatchObject({ status: "succeeded", api_requests: 1, detail: { via: "x_topic_spikes_flow", flowRunId: "run-x-1", slot: "2026-12-03" } });

    const errFetch = (async () => Response.json({ detail: "Bad query" }, { status: 400 })) as unknown as typeof fetch;
    await expect(xTopicsCheckCallback({ label: "Bad", query: "bad" }, { fetchImpl: errFetch, now: NOW })).rejects.toMatchObject({ status: 422, code: "x_bad_query" });
  });
});
