import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));

const xapi = await import("@/lib/editorial/x-api");
const discoveryPolicy = await import("@/lib/editorial/discovery-policy");
const discovery = await import("@/lib/editorial/discovery");
const flows = await import("@/lib/editorial/topic-flows");
const { monthRequests } = await import("@/lib/seo-intel/x-topics");
const { saveSeoSettings, getSeoSettings } = await import("@/lib/seo-intel/settings");

const post = (over: Partial<import("@/lib/editorial/x-api").XPost> = {}): import("@/lib/editorial/x-api").XPost => ({
  id: String(Math.random()).slice(2, 10),
  text: "Kubernetes 1.36 finally makes in-place pod resize stable for production clusters",
  createdAt: "2027-06-15T03:00:00Z",
  authorId: "a1",
  likes: 10,
  reposts: 2,
  replies: 1,
  quotes: 0,
  impressions: 500,
  hashtags: ["kubernetes"],
  sensitive: false,
  ...over,
});

describe("X capability probe answers (pure)", () => {
  it("tells open, rate-limited, refused, user-context-only and credit problems apart", () => {
    expect(xapi.classifyProbe(200, {}).state).toBe("available");
    expect(xapi.classifyProbe(429, { title: "Too Many Requests" }).state).toBe("rate_limited");
    expect(xapi.classifyProbe(401, { title: "Unauthorized" }).state).toBe("unauthorized");
    expect(xapi.classifyProbe(402, { title: "Payment Required" }).state).toBe("no_credits");
    expect(xapi.classifyProbe(403, { title: "Client Forbidden", reason: "client-not-enrolled", detail: "This endpoint is not available at your access level." })).toMatchObject({ state: "not_permitted", detail: expect.stringContaining("access level") });
    expect(xapi.classifyProbe(403, { title: "Unsupported Authentication", detail: "Authenticating with OAuth 2.0 Application-Only is forbidden for this endpoint." }).state).toBe("needs_user_context");
    expect(xapi.classifyProbe(404, {}).state).toBe("not_permitted");
    expect(xapi.classifyProbe(503, {}).state).toBe("error");
  });
});

describe("spam and quality filters (pure)", () => {
  it("drops sensitive, promotional, empty, hashtag-stuffed and copied posts, and applies numeric rules only when set", () => {
    const authors = new Map([
      ["a1", { id: "a1", createdAt: "2020-01-01T00:00:00Z", followers: 5000 }],
      ["new", { id: "new", createdAt: "2027-06-14T00:00:00Z", followers: 3 }],
    ]);
    const posts = [
      post({ id: "ok" }),
      post({ id: "copy", text: "Kubernetes 1.36 finally makes in-place pod resize stable for production clusters!! https://t.co/x" }),
      post({ id: "sens", sensitive: true }),
      post({ id: "promo", text: "Giveaway! Use code K8S for 50% off the Kubernetes course" }),
      post({ id: "empty", text: "#k8s #kubernetes https://t.co/abc @someone" }),
      post({ id: "tags", hashtags: ["a", "b", "c", "d", "e", "f"], text: "Lots of tags on this one about kubernetes releases" }),
      post({ id: "fresh", authorId: "new", text: "Brand new account posting about the kubernetes release today" }),
    ];
    const off = xapi.filterPosts(posts, authors, { minFollowers: null, minAccountAgeDays: null, minEngagement: null }, new Date("2027-06-15T06:00:00Z"));
    expect(off.kept.map((p) => p.id)).toEqual(["ok", "fresh"]);
    expect(off.dropped).toEqual({ duplicate: 1, sensitive: 1, promotional: 1, low_content: 1, hashtag_spam: 1 });
    const strict = xapi.filterPosts(posts, authors, { minFollowers: 100, minAccountAgeDays: 30, minEngagement: 5 }, new Date("2027-06-15T06:00:00Z"));
    expect(strict.kept.map((p) => p.id)).toEqual(["ok"]);
    expect(strict.dropped.followers).toBe(1);
  });

  it("sums engagement, counts hashtags and keeps the most engaged posts as links only", () => {
    const s = xapi.summarizePosts([post({ id: "1", likes: 100 }), post({ id: "2", likes: 5, hashtags: ["kubernetes", "k8s"] })]);
    expect(s).toMatchObject({ posts: 2, likes: 105, reposts: 4, impressions: 1000, hashtags: [{ tag: "kubernetes", posts: 2 }, { tag: "k8s", posts: 1 }] });
    expect(s.top[0]).toEqual({ id: "1", url: "https://x.com/i/web/status/1", engagement: 103, at: "2027-06-15T03:00:00Z" });
    expect(JSON.stringify(s)).not.toContain("in-place pod resize"); // no post text
  });

  it("gives the same story the same fingerprint, whatever its tags and word order", () => {
    expect(xapi.topicFingerprint("#Kubernetes 1.36 released")).toBe(xapi.topicFingerprint("Released: Kubernetes 1.36"));
    expect(xapi.topicFingerprint("Kubernetes 1.36")).not.toBe(xapi.topicFingerprint("Kubernetes 1.35"));
    expect(xapi.usefulTrend("#Kubernetes")).toBe(true);
    expect(xapi.usefulTrend("#2027")).toBe(false);
    expect(xapi.usefulTrend("Airdrop now")).toBe(false);
  });
});

// --- database ------------------------------------------------------------------------------------------------------

let db: Db;
const env = { ...process.env };
const NOW = new Date("2027-06-15T06:00:00Z");

beforeEach(async () => {
  db = await freshDb();
  process.env.X_BEARER_TOKEN = "x-test-token-123";
});
afterEach(() => {
  setDbForTests(undefined);
  process.env = { ...env };
});

const xEnv = { X_BEARER_TOKEN: "x-test-token-123" };

async function probeAll(status: Partial<Record<string, number>> = {}) {
  const calls: string[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push(String(url));
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer x-test-token-123");
    const key = String(url).includes("counts") ? "counts" : String(url).includes("search") ? "search" : String(url).includes("personalized") ? "personal" : "trends";
    const code = status[key] ?? 200;
    return new Response(JSON.stringify(code === 200 ? { data: [] } : { title: code === 403 ? "Client Forbidden" : "x", reason: "client-not-enrolled" }), { status: code, headers: { "x-rate-limit-limit": "450", "x-rate-limit-remaining": "449", "x-rate-limit-reset": "1814000000" } });
  }) as typeof fetch;
  const caps = await xapi.probeXCapabilities("x-test-token-123", { fetchImpl, now: NOW });
  return { caps, calls };
}

describe("X capabilities and requests", () => {
  it("probes each endpoint once, keeps the answers, and counts the requests against the monthly cap", async () => {
    const { caps, calls } = await probeAll({ trends: 403, personal: 403 });
    expect(calls).toHaveLength(4);
    expect(caps.endpoints.search_recent).toMatchObject({ state: "available", httpStatus: 200, rateLimit: { limit: 450, remaining: 449 } });
    expect(caps.endpoints.trends_by_woeid?.state).toBe("not_permitted");
    expect(await xapi.getXCapabilities()).toEqual(caps);
    expect(await monthRequests(db)).toBe(4);
    const settingsRow = rowsOf<{ value: unknown }>(await db.execute(sql`select value from setting where key = 'x_api_capabilities'`))[0];
    expect(JSON.stringify(settingsRow)).not.toContain("x-test-token-123");
  });
});

it("refreshes changed DataForSEO seeds once and keeps a newer edit pending", async () => {
  const settings = await discovery.getDiscoverySettings();
  const saveSeeds = (seeds: string[]) => discovery.saveDiscoverySettings({
    ...settings, enabled: true, dataforseo: { ...settings.dataforseo, seeds }, intervals: { ...settings.intervals, dataforseo: 1440 },
  }, null);
  const finish = (seedRefreshId: string | null, status: "empty" | "skipped") => discovery.discoveryFinish({
    runId: "seed-refresh-test", seedRefreshId: seedRefreshId ?? undefined, status: "succeeded", sources: { dataforseo: { status } },
  }, NOW);

  await saveSeeds(["kubernetes", "argo cd"]);
  const first = (await discovery.getDiscoveryConfig()).seedRefreshId;
  expect(first).toBeTruthy();
  await saveSeeds(["Argo   CD", "Kubernetes", "kubernetes"]);
  expect((await discovery.getDiscoveryConfig()).seedRefreshId).toBe(first);
  await finish(first, "skipped");
  expect((await discovery.getDiscoveryConfig()).seedRefreshId).toBe(first);

  await saveSeeds(["terraform"]);
  const latest = (await discovery.getDiscoveryConfig()).seedRefreshId;
  expect(latest).not.toBe(first);
  await finish(first, "empty");
  expect((await discovery.getDiscoveryConfig()).seedRefreshId).toBe(latest);
  const state = (await discovery.sourceStates(db)).get("dataforseo");
  expect(discovery.sourceDue(state, NOW, 1440, latest).due).toBe(true);
  const seo = await getSeoSettings();
  await saveSeoSettings({ ...seo, dataforseo: { ...seo.dataforseo, enabled: true, monthlyBudgetUsd: 5 } } as never, "admin");
  const credentials = { DATAFORSEO_LOGIN: "test", DATAFORSEO_PASSWORD: "test" };
  expect((await discovery.discoveryPlan({ env: credentials, now: NOW })).sources.dataforseo.due).toBe(true);
  expect((await discovery.discoveryPlan({ env: {}, now: NOW })).sources.dataforseo.due).toBe(false);
  expect(discovery.sourceDue(state, NOW, null, latest).due).toBe(false);
  expect(discovery.sourceDue(state && { ...state, consecutive_failures: 1 }, NOW, 1440, latest).due).toBe(false);
  await finish(latest, "empty");
  expect((await discovery.getDiscoveryConfig()).seedRefreshId).toBeNull();
  expect(discovery.sourceDue((await discovery.sourceStates(db)).get("dataforseo"), NOW, 1440).due).toBe(false);
});

describe("discovery callbacks", () => {
  it("refuses X requests while discovery is off, for closed endpoints, and once the monthly cap is reached", async () => {
    const fetchImpl = (async () => Response.json({ data: [] })) as unknown as typeof fetch;
    await expect(discovery.discoveryX({ kind: "trends", runId: "r1", woeid: 1 }, { fetchImpl, env: xEnv })).rejects.toMatchObject({ code: "discovery_off" });
    await discovery.saveDiscoverySettings({ ...(await discovery.getDiscoverySettings()), enabled: true }, null);
    await expect(discovery.discoveryX({ kind: "trends", runId: "r1", woeid: 1 }, { fetchImpl, env: xEnv })).rejects.toMatchObject({ code: "x_not_permitted" });
    await probeAll({ trends: 403 });
    await expect(discovery.discoveryX({ kind: "trends", runId: "r1", woeid: 1 }, { fetchImpl, env: xEnv })).rejects.toMatchObject({ code: "x_not_permitted" });
    const seo = await getSeoSettings();
    await saveSeoSettings({ ...seo, x: { ...seo.x, monthlyRequestCap: 4 } } as never, "admin");
    await expect(discovery.discoveryX({ kind: "search", runId: "r1", label: "K8s", query: "kubernetes" }, { fetchImpl, env: xEnv })).rejects.toMatchObject({ code: "x_budget" });
  });

  it("runs a search, filters it, stores a snapshot without post text and counts the request", async () => {
    await discovery.saveDiscoverySettings({ ...(await discovery.getDiscoverySettings()), enabled: true }, null);
    await probeAll();
    const fetchImpl = (async (url: string) => {
      expect(String(url)).toContain("/tweets/search/recent");
      expect(String(url)).toContain("max_results=10");
      return Response.json({
        data: [
          { id: "11", text: "Kubernetes 1.36 makes in-place pod resize stable for everyone", author_id: "u1", public_metrics: { like_count: 40, retweet_count: 5, reply_count: 2, quote_count: 1, impression_count: 3000 }, entities: { hashtags: [{ tag: "kubernetes" }] } },
          { id: "12", text: "Giveaway! promo code K8S for the kubernetes course", author_id: "u1", public_metrics: { like_count: 1 } },
        ],
        includes: { users: [{ id: "u1", created_at: "2019-01-01T00:00:00Z", public_metrics: { followers_count: 900 } }] },
      });
    }) as unknown as typeof fetch;
    const r = await discovery.discoveryX({ kind: "search", runId: "run-9", label: "Kubernetes", query: "kubernetes" }, { fetchImpl, env: xEnv, now: NOW });
    expect(r).toMatchObject({ kind: "search", sampled: 2, posts: 1, likes: 40, dropped: { promotional: 1 } });
    const [snap] = rowsOf<{ kind: string; post_count: number; sampled: number; items: unknown }>(await db.execute(sql`select kind, post_count, sampled, items from seo_trend_snapshots where run_id = 'run-9'`));
    expect(snap).toMatchObject({ kind: "search", post_count: 1, sampled: 2 });
    expect(JSON.stringify(snap)).not.toContain("in-place pod resize");
    expect(await monthRequests(db)).toBe(5); // 4 probe + 1 search
  });

  it("plans with the searches, X topic spikes topics, capabilities and open topics", async () => {
    const seo = await getSeoSettings();
    await saveSeoSettings({ ...seo, x: { ...seo.x, topics: ["Terraform | terraform", "Kubernetes | kubernetes"] } } as never, "admin");
    await discovery.saveDiscoverySettings({ ...(await discovery.getDiscoverySettings()), enabled: true, x: { ...(await discovery.getDiscoverySettings()).x, queries: ["Kubernetes | kubernetes", "eBPF | ebpf OR cilium"], woeids: [1] } }, null);
    await probeAll({ trends: 403 });
    const p = await discovery.discoveryPlan({ env: xEnv, now: NOW });
    expect(p.x).toMatchObject({ configured: true, trends: false, search: true, counts: true, woeids: [1] });
    expect(p.x.queries.map((q: { query: string }) => q.query)).toEqual(["kubernetes", "ebpf OR cilium", "terraform"]);
    expect(JSON.stringify(p)).not.toContain("x-test-token-123");
  });

  it("stores topics, merges a topic seen again or merged by meaning, and keeps a decided topic as decided", async () => {
    const first = await discovery.saveCandidates({
      runId: "r1",
      candidates: [
        { title: "#Kubernetes 1.36 released", keywords: ["kubernetes"], timeSensitive: true, sources: [{ kind: "x_trend", ref: "woeid:1", title: "#Kubernetes 1.36 released" }], signals: { x_trend_posts: 52000 } },
        { title: "Terraform state locking", sources: [{ kind: "gsc_gap", ref: "terraform state locking" }], signals: { gsc_impressions: 4200 } },
      ],
    });
    expect(first).toMatchObject({ created: 2, updated: 0, repeated: 0, dropped: { published: 0, covered: 0, known: 0 } });
    expect(first.createdIds).toHaveLength(2);
    const again = await discovery.saveCandidates({ runId: "r2", candidates: [{ title: "Released: Kubernetes 1.36", keywords: ["k8s"], sources: [{ kind: "news", ref: "c1", url: "https://kubernetes.io/blog/x" }], signals: { news_source_count: 3 } }] });
    expect(again).toMatchObject({ created: 0, updated: 1 });
    const [k8s] = await discovery.listCandidates({}).then((l) => l.filter((c) => c.title.startsWith("#Kubernetes")));
    expect(k8s).toMatchObject({ seenCount: 2, timeSensitive: true, status: "new", validationStatus: "new" });
    expect(k8s!.sources.map((s) => s.kind)).toEqual(["x_trend", "news"]);
    expect(k8s!.signals).toMatchObject({ news_source_count: 3, runId: "r2", history: [{ runId: "r1", x_trend_posts: 52000 }] });
    const tf = (await discovery.listCandidates({})).find((c) => c.title === "Terraform state locking")!;
    await db.execute(sql`update seo_topic_candidates set status = 'rejected' where id = ${tf.id}`);
    await discovery.saveCandidates({ runId: "r3", candidates: [{ mergeInto: tf.id, title: "State locking in Terraform with DynamoDB", sources: [{ kind: "content_idea", ref: "i1" }], signals: { idea_score: 80 } }] });
    const tf2 = (await discovery.listCandidates({})).find((c) => c.id === tf.id)!;
    expect(tf2).toMatchObject({ status: "rejected", seenCount: 2 });
    const [kw] = rowsOf<{ keywords: string[] | string }>(await db.execute(sql`select keywords from seo_topic_candidates where id = ${k8s!.id}`));
    expect(String(kw!.keywords)).toMatch(/kubernetes.*k8s|k8s.*kubernetes/);
  });

  it("records a run that asked a source on finish, and none for a run with nothing due", async () => {
    await discovery.discoveryFinish({ runId: "r0", status: "skipped", topics: 0, sources: {} }, NOW);
    expect(rowsOf(await db.execute(sql`select 1 from seo_sync_jobs where job_type = 'editorial_discovery'`))).toHaveLength(0);
    const r = await discovery.discoveryFinish({ runId: "r1", status: "partial", topics: 3, created: 2, updated: 1, error: "X: no credits", counts: { x_requests: 2 }, sources: { x: { status: "failed", found: 0, error: "x_quota: no credits" }, news: { status: "succeeded", found: 3 } } }, NOW);
    expect(r).toMatchObject({ ok: true, pendingValidation: 0 });
    const [row] = rowsOf<{ status: string; error: string; detail: { topics: number; sources: Record<string, { status: string }> } }>(await db.execute(sql`select status, error, detail from seo_sync_jobs where job_type = 'editorial_discovery'`));
    expect(row).toMatchObject({ status: "partial", error: "X: no credits", detail: { topics: 3, sources: { x: { status: "failed" }, news: { status: "succeeded" } } } });
  });

  it("keeps the run's notes and names a scheduled run as scheduled, a manual one by its person (D-174)", async () => {
    const cron = "00000000-0000-4000-8000-0000000000c1";
    const manual = "00000000-0000-4000-8000-0000000000a1";
    await db.execute(sql`insert into seo_flow_runs (run_id, flow_name, target_id, status, triggered_by, actor) values (${cron}::uuid, 'find_content_topics_flow', 'site', 'succeeded', 'cron', 'schedule:find-content-topics')`);
    await db.execute(sql`insert into seo_flow_runs (run_id, flow_name, target_id, status, triggered_by, actor) values (${manual}::uuid, 'find_content_topics_flow', 'site', 'running', 'manual', 'owner@example.com')`);
    await discovery.discoveryFinish({ runId: cron, status: "succeeded", topics: 0, notes: { x: "No searches and no places are set in Topic discovery: there was nothing to ask X." }, sources: { gsc: { status: "empty", found: 0 } } }, NOW);
    await discovery.discoveryFinish({ runId: manual, status: "succeeded", topics: 1, sources: { ideas: { status: "succeeded", found: 1 } } }, NOW);
    const rows = rowsOf<{ correlation_id: string; trigger: string; actor: string; detail: { notes?: Record<string, string> } }>(await db.execute(sql`select correlation_id, trigger, actor, detail from seo_sync_jobs where job_type = 'editorial_discovery'`));
    expect(rows.find((r) => r.correlation_id === cron)).toMatchObject({ trigger: "schedule", actor: "seo-agent", detail: { notes: { x: expect.stringContaining("nothing to ask X") } } });
    expect(rows.find((r) => r.correlation_id === manual)).toMatchObject({ trigger: "manual", actor: "owner@example.com" });
    expect(rows.find((r) => r.correlation_id === manual)!.detail.notes).toBeUndefined();
    const { discoveryRuns } = await import("@/lib/editorial/overview");
    expect((await discoveryRuns()).find((r) => r.runId === cron)).toMatchObject({ trigger: "schedule", notes: { x: expect.any(String) } });
  });

  it("says why Search Console gaps and content ideas found nothing, and reports a failure instead of 0 (D-174)", async () => {
    await discovery.saveDiscoverySettings({ ...(await discovery.getDiscoverySettings()), enabled: true }, null);
    const none = await discovery.discoverySeoSignals();
    expect(none).toMatchObject({ gaps: [], ideas: [], errors: [], notes: { gaps: expect.stringContaining("No Search Console data yet"), ideas: expect.stringContaining("No content idea") } });

    // Two clusters: one with demand that already ranks in the top 15, one ranking below 15 without enough demand.
    const day = (n: number) => new Date(Date.UTC(2027, 5, 14 - n)).toISOString().slice(0, 10);
    for (let i = 0; i < 3; i++) {
      await db.execute(sql`insert into seo_gsc_query_daily (date, page, query, search_type, device, country, clicks, impressions, ctr, position) values
        (${day(i)}, '/blog/a', 'istio ambient mode', 'web', 'all', 'all', 2, 40, 0.05, 6),
        (${day(i)}, '/blog/b', 'kong gateway plugins', 'web', 'all', 'all', 0, 7, 0, 31)`);
    }
    await db.execute(sql`insert into seo_query_clusters (query, cluster_id, parent_topic) values ('istio ambient mode', 1, 'istio ambient'), ('kong gateway plugins', 2, 'kong gateway')`);
    const below = await discovery.discoverySeoSignals();
    expect(below.gaps).toEqual([]);
    expect(below.notes.gaps).toContain('"kong gateway", has 21');
    expect(below.notes.gaps).toContain("1 cluster reaches 50 impressions but already ranks in the top 15");
    expect(below.notes.gaps).toContain("Scoring & rules");

    const kw = await import("@/lib/seo-intel/keywords");
    const spy = vi.spyOn(kw, "contentGaps").mockRejectedValueOnce(new Error("relation missing"));
    const failed = await discovery.discoverySeoSignals();
    expect(failed.errors).toEqual(["Search Console gaps failed: relation missing"]);
    expect(failed.notes.gaps).toBeUndefined();
    spy.mockRestore();
  });

  it("excludes already-imported seo_content_ideas and explains clearly when all waiting ideas were imported", async () => {
    await discovery.saveDiscoverySettings({ ...(await discovery.getDiscoverySettings()), enabled: true }, null);
    const [ideaA] = rowsOf<{ id: string }>(await db.execute(sql`insert into seo_content_ideas (fingerprint, title, angle, target_query, score, source, status) values ('fp-a', 'Idea A', 'Angle A', 'query a', 90, 'gsc', 'new') returning id`));
    const [ideaB] = rowsOf<{ id: string }>(await db.execute(sql`insert into seo_content_ideas (fingerprint, title, angle, target_query, score, source, status) values ('fp-b', 'Idea B', 'Angle B', 'query b', 80, 'reddit', 'saved') returning id`));

    // A source item of another kind with the same item_key must not hide Idea A.
    await db.execute(sql`insert into seo_topic_source_items (source, item_key, title) values ('news', ${ideaA!.id}, 'Other source')`);
    const both = await discovery.discoverySeoSignals();
    expect(both.ideas.map((i) => i.id)).toEqual([ideaA!.id, ideaB!.id]);

    // Importing Idea A hides it on the next call while leaving Idea B.
    await discovery.saveCandidates({
      runId: "r-idea-1",
      candidates: [{ title: "Idea A", sources: [{ kind: "content_idea", ref: ideaA!.id, title: "Idea A" }], signals: {} }],
    });
    const oneLeft = await discovery.discoverySeoSignals();
    expect(oneLeft.ideas.map((i) => i.id)).toEqual([ideaB!.id]);
    expect(oneLeft.notes.ideas).toBeUndefined();

    // Importing Idea B too: nothing returned, and notes.ideas says all waiting ideas are already imported.
    await discovery.saveCandidates({
      runId: "r-idea-2",
      candidates: [{ title: "Idea B", sources: [{ kind: "content_idea", ref: ideaB!.id, title: "Idea B" }], signals: {} }],
    });
    const allImported = await discovery.discoverySeoSignals();
    expect(allImported.ideas).toEqual([]);
    expect(allImported.notes.ideas).toBe("All 2 waiting content ideas have already been imported into Topics.");

    // Single waiting idea already imported uses singular phrasing.
    await db.execute(sql`update seo_content_ideas set status = 'dismissed' where id = ${ideaB!.id}`);
    const singleImported = await discovery.discoverySeoSignals();
    expect(singleImported.ideas).toEqual([]);
    expect(singleImported.notes.ideas).toBe("1 waiting content idea has already been imported into Topics.");
  });

  it("plans with the spike-topic switch and the number of content sources switched on (D-174)", async () => {
    const seo = await getSeoSettings();
    await saveSeoSettings({ ...seo, x: { ...seo.x, topics: ["Terraform | terraform"] } } as never, "admin");
    const s = await discovery.getDiscoverySettings();
    await discovery.saveDiscoverySettings({ ...s, enabled: true, x: { ...s.x, useSpikeTopics: false } }, null);
    await db.execute(sql`insert into news_sources (name, type, url, enabled) values ('K8s blog', 'rss', 'https://kubernetes.io/feed.xml', true), ('Old', 'rss', 'https://example.com/feed.xml', false)`);
    const p = await discovery.discoveryPlan({ env: xEnv, now: NOW });
    expect(p.x).toMatchObject({ useSpikeTopics: false, spikeTopics: 1, queries: [] });
    expect(p.news.sources).toBe(1);
  });
});

// --- D-178: per-source rate limits, failure isolation, idempotent ingestion, DataForSEO ------------------------------

describe("per-source rate limits and back-off (pure)", () => {
  it("defaults non-paid sources to sensible non-null intervals and leaves DataForSEO null", () => {
    expect(discoveryPolicy.DEFAULT_DISCOVERY_SETTINGS.intervals).toEqual({ x: 360, dataforseo: null, news: 60, gsc: 1440, ideas: 60 });
  });

  it("merge() fills default intervals for legacy saved settings lacking intervals while preserving explicit nulls", () => {
    const legacy = discovery.merge({ enabled: true, news: { enabled: true, windowHours: 12 }, seo: { contentGaps: true, contentIdeas: true } });
    expect(legacy.enabled).toBe(true);
    expect(legacy.news.windowHours).toBe(12);
    expect(legacy.intervals).toEqual({ x: 360, dataforseo: null, news: 60, gsc: 1440, ideas: 60 });

    const partial = discovery.merge({ enabled: true, intervals: { news: 30, x: null } });
    expect(partial.intervals).toEqual({ x: null, dataforseo: null, news: 30, gsc: 1440, ideas: 60 });
  });

  it("backs off 1, 2, 4 … minutes after failures in a row, at most six hours", () => {
    expect([0, 1, 2, 3, 4, 9, 10, 30].map(discovery.backoffMinutes)).toEqual([0, 1, 2, 4, 8, 256, 360, 360]);
  });

  it("is due once its next time has come, treats null intervals as not due on scheduled runs, and enforces intervals on legacy next_due_at=NULL rows", () => {
    expect(discovery.sourceDue(undefined, NOW, 60)).toMatchObject({ due: true, failures: 0 });
    expect(discovery.sourceDue(undefined, NOW, null)).toMatchObject({ due: false, nextDueAt: null, reason: expect.stringContaining("No interval set") });
    const later = new Date(NOW.getTime() + 30 * 60_000).toISOString();
    expect(discovery.sourceDue({ next_due_at: later, consecutive_failures: 0, last_status: "succeeded", last_attempt_at: NOW.toISOString(), last_error: null }, NOW, 30)).toMatchObject({ due: false, reason: expect.stringContaining("its interval") });
    expect(discovery.sourceDue({ next_due_at: later, consecutive_failures: 3, last_status: "failed", last_attempt_at: NOW.toISOString(), last_error: "x_quota: no credits" }, NOW, 30)).toMatchObject({ due: false, failures: 3, reason: expect.stringContaining("after 3 failures in a row (last: x_quota: no credits)") });
    expect(discovery.sourceDue({ next_due_at: NOW.toISOString(), consecutive_failures: 1, last_status: "failed", last_attempt_at: null, last_error: "x" }, NOW, 60).due).toBe(true);
    // Explicit null interval is never due on scheduled runs even with a past next_due_at.
    expect(discovery.sourceDue({ next_due_at: new Date(NOW.getTime() - 60_000).toISOString(), consecutive_failures: 0, last_status: "succeeded", last_attempt_at: new Date(NOW.getTime() - 120_000).toISOString(), last_error: null }, NOW, null)).toMatchObject({ due: false, nextDueAt: null });
    // Legacy row with last_attempt_at set and next_due_at IS NULL respects the effective interval immediately.
    const tenMinAgo = new Date(NOW.getTime() - 10 * 60_000).toISOString();
    const legacyWait = discovery.sourceDue({ next_due_at: null, consecutive_failures: 0, last_status: "empty", last_attempt_at: tenMinAgo, last_error: null }, NOW, 60);
    expect(legacyWait).toMatchObject({ due: false, nextDueAt: new Date(NOW.getTime() + 50 * 60_000).toISOString(), reason: expect.stringContaining("its interval") });
    const seventyMinAgo = new Date(NOW.getTime() - 70 * 60_000).toISOString();
    expect(discovery.sourceDue({ next_due_at: null, consecutive_failures: 0, last_status: "empty", last_attempt_at: seventyMinAgo, last_error: null }, NOW, 60).due).toBe(true);
  });

  it("does not slip an hour: an hourly run is a few seconds late or early, so a source asked 59m57s ago is due (D-185)", () => {
    const state = (secondsAgo: number, failures = 0) => ({ next_due_at: null, consecutive_failures: failures, last_status: failures ? "failed" : "succeeded", last_attempt_at: new Date(NOW.getTime() - secondsAgo * 1000).toISOString(), last_error: null });
    // Asked at 13:00:03, the next run is 14:00:00: 59m57s old against a 60-minute interval.
    expect(discovery.sourceDue(state(59 * 60 + 57), NOW, 60).due).toBe(true);
    // Exactly the grace (5 minutes early) is due; one second short of it waits for the next run.
    expect(discovery.sourceDue(state(55 * 60), NOW, 60).due).toBe(true);
    expect(discovery.sourceDue(state(55 * 60 - 1), NOW, 60).due).toBe(false);
    // The grace never exceeds a tenth of the wait: a 10-minute interval is early by one minute at most, a 1-minute one by six seconds.
    expect(discovery.sourceDue(state(9 * 60), NOW, 10).due).toBe(true);
    expect(discovery.sourceDue(state(9 * 60 - 1), NOW, 10).due).toBe(false);
    expect(discovery.sourceDue(state(54), NOW, 1).due).toBe(true);
    expect(discovery.sourceDue(state(53), NOW, 1).due).toBe(false);
    // The daily Search Console source and the six-hourly X source get the same five minutes.
    expect(discovery.sourceDue(state(1440 * 60 - 5 * 60), NOW, 1440).due).toBe(true);
    expect(discovery.sourceDue(state(360 * 60 - 5 * 60 - 1), NOW, 360).due).toBe(false);
    // A back-off counts too: after 3 failures in a row the wait is the longer of the interval and 4 minutes.
    expect(discovery.sourceDue(state(59 * 60 + 57, 3), NOW, 60).due).toBe(true);
  });

  it("waits its interval after a success and the longer of interval and back-off after a failure", () => {
    const at = (m: number) => new Date(NOW.getTime() + m * 60_000).toISOString();
    expect(discovery.nextSourceState(undefined, { status: "succeeded", found: 2 }, 15, NOW)).toEqual({ failures: 0, nextDueAt: at(15) });
    expect(discovery.nextSourceState(undefined, { status: "empty", found: 0 }, null, NOW)).toEqual({ failures: 0, nextDueAt: null });
    expect(discovery.nextSourceState({ consecutive_failures: 2 }, { status: "failed", found: 0 }, null, NOW)).toEqual({ failures: 3, nextDueAt: at(4) });
    expect(discovery.nextSourceState({ consecutive_failures: 2 }, { status: "failed", found: 0 }, 60, NOW)).toEqual({ failures: 3, nextDueAt: at(60) });
    expect(discovery.nextSourceState({ consecutive_failures: 5 }, { status: "skipped", found: 0 }, null, NOW)).toEqual({ failures: 0, nextDueAt: null });
    expect(discovery.nextSourceState({ consecutive_failures: 5 }, { status: "skipped", found: 0 }, 360, NOW)).toEqual({ failures: 0, nextDueAt: at(360) });
  });

  it("normalizes item keys: tracking parameters, www and trailing slashes do not make a second item", () => {
    expect(discovery.normalizeUrl("https://www.Kubernetes.io/blog/x/?utm_source=rss&id=3#top")).toBe("https://kubernetes.io/blog/x?id=3");
    expect(discovery.itemKey({ kind: "news", ref: "c1", url: "https://a.example/x" })).toBe("c1");
    expect(discovery.itemKey({ kind: "x_trend", ref: "woeid:1", title: "#Kubernetes" })).toBe("woeid:1|kubernetes");
    expect(discovery.itemKey({ kind: "gsc_gap", ref: "Terraform  State" })).toBe("terraform state");
    expect(discovery.itemKey({ kind: "news", url: "https://www.a.example/x/?utm_medium=x" })).toBe("https://a.example/x");
  });
});

describe("source state through the plan and finish", () => {
  it("skips a source until its interval has passed, backs off a failing one, respects legacy next_due_at=NULL rows, and keeps news watermark on empty runs", async () => {
    // Legacy saved editorial_discovery row without intervals inherits sensible defaults.
    await db.execute(sql`insert into setting (key, value) values ('editorial_discovery', '{"enabled": true, "news": {"enabled": true, "windowHours": null}, "seo": {"contentGaps": true, "contentIdeas": true}}'::jsonb)`);
    const loaded = await discovery.getDiscoverySettings();
    expect(loaded.intervals).toEqual({ x: 360, dataforseo: null, news: 60, gsc: 1440, ideas: 60 });

    // Existing row with last_attempt_at set and next_due_at IS NULL does not fire immediately.
    await db.execute(sql`insert into seo_discovery_sources (source, last_attempt_at, last_status, next_due_at) values ('ideas', ${new Date(NOW.getTime() - 5 * 60_000).toISOString()}::timestamptz, 'empty', null)`);
    const pLegacy = await discovery.discoveryPlan({ env: xEnv, now: NOW });
    expect(pLegacy.sources.ideas).toMatchObject({ due: false, reason: expect.stringContaining("its interval") });
    expect(pLegacy.sources.dataforseo).toMatchObject({ due: false, reason: expect.stringContaining("No interval set") });

    await discovery.saveDiscoverySettings({ ...loaded, enabled: true, intervals: { ...loaded.intervals, news: 30, x: 1 } }, null);
    await discovery.discoveryFinish({ runId: "r1", status: "partial", sources: { news: { status: "succeeded", found: 4 }, x: { status: "failed", found: 0, error: "X answered 503" }, gsc: { status: "succeeded", found: 1 } } }, NOW);
    const p = await discovery.discoveryPlan({ env: xEnv, now: new Date(NOW.getTime() + 30_000) }); // inside X's 1-minute back-off
    expect(p.sources.news).toMatchObject({ due: false, reason: expect.stringContaining("its interval") });
    expect(p.sources.x).toMatchObject({ due: false, failures: 1, lastError: "X answered 503" });
    expect(p.sources.gsc).toMatchObject({ due: false, reason: expect.stringContaining("its interval") }); // default 1440m
    const p2 = await discovery.discoveryPlan({ env: xEnv, now: new Date(NOW.getTime() + 31 * 60_000) });
    expect(p2.sources.news.due).toBe(true);
    expect(p2.news.since).toBe(NOW.toISOString()); // stories since the content sources were last read successfully

    // An empty news run does not advance last_success_at past unconsumed clusters.
    const laterRun = new Date(NOW.getTime() + 31 * 60_000);
    await discovery.discoveryFinish({ runId: "r-empty", status: "succeeded", sources: { news: { status: "empty", found: 0 } } }, laterRun);
    const p3 = await discovery.discoveryPlan({ env: xEnv, now: new Date(laterRun.getTime() + 31 * 60_000) });
    expect(p3.news.since).toBe(NOW.toISOString());

    // D-340: the cursor is when the run read the stories, not when it finished (a story ingested in between is read
    // next time); a run that read earlier and finished later never moves it back.
    const read = new Date(laterRun.getTime() + 40 * 60_000);
    await discovery.discoveryFinish({ runId: "r-read", status: "succeeded", sources: { news: { status: "succeeded", found: 2, readAt: read.toISOString() } } }, new Date(read.getTime() + 5 * 60_000));
    expect((await discovery.discoveryPlan({ env: xEnv, now: new Date(read.getTime() + 60 * 60_000) })).news.since).toBe(read.toISOString());
    await discovery.discoveryFinish({ runId: "r-slow", status: "succeeded", sources: { news: { status: "succeeded", found: 1, readAt: new Date(read.getTime() - 10 * 60_000).toISOString() } } }, new Date(read.getTime() + 9 * 60_000));
    expect((await discovery.discoveryPlan({ env: xEnv, now: new Date(read.getTime() + 60 * 60_000) })).news.since).toBe(read.toISOString());

    await discovery.discoveryFinish({ runId: "r2", status: "failed", sources: { x: { status: "failed", found: 0, error: "again" } } }, NOW);
    const [x] = rowsOf<{ consecutive_failures: number }>(await db.execute(sql`select consecutive_failures from seo_discovery_sources where source = 'x'`));
    expect(x!.consecutive_failures).toBe(2);
  });

  it("asks DataForSEO only with seed keywords and an interval, and says why not", async () => {
    const s = await discovery.getDiscoverySettings();
    await discovery.saveDiscoverySettings({ ...s, enabled: true }, null);
    expect((await discovery.discoveryPlan({ env: xEnv, now: NOW })).dataforseo).toMatchObject({ enabled: false, why: expect.stringContaining("No seed keywords") });
    await discovery.saveDiscoverySettings({ ...s, enabled: true, dataforseo: { seeds: ["Kubernetes  Operator", "kubernetes operator"], maxIdeas: 50 } }, null);
    expect((await discovery.getDiscoverySettings()).dataforseo.seeds).toEqual(["kubernetes operator"]);
    expect((await discovery.discoveryPlan({ env: xEnv, now: NOW })).dataforseo.why).toContain("only when its interval is set");
    await discovery.saveDiscoverySettings({ ...(await discovery.getDiscoverySettings()), intervals: { ...s.intervals, dataforseo: 1440 } }, null);
    expect((await discovery.discoveryPlan({ env: xEnv, now: NOW })).dataforseo.why).toMatch(/switched off|credentials/);
  });

  it("buys keyword ideas within the budget, stores their metrics and counts the spend", async () => {
    const s = await discovery.getDiscoverySettings();
    await discovery.saveDiscoverySettings({ ...s, enabled: true, dataforseo: { seeds: ["kubernetes operator"], maxIdeas: 2 }, intervals: { ...s.intervals, dataforseo: 60 } }, null);
    const seo = await getSeoSettings();
    await saveSeoSettings({ ...seo, dataforseo: { ...seo.dataforseo, enabled: true } } as never, "admin");
    const env = { DATAFORSEO_LOGIN: "l", DATAFORSEO_PASSWORD: "p" };
    const bodies: unknown[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      expect(String(url)).toContain("dataforseo_labs/google/keyword_ideas/live");
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json({ status_code: 20000, cost: 0.0102, tasks: [{ status_code: 20000, status_message: "Ok.", result: [{ items: [{ keyword: "Kubernetes Operator Tutorial", keyword_info: { search_volume: 1900, cpc: 2.1 }, keyword_properties: { keyword_difficulty: 31 }, search_intent_info: { main_intent: "informational" } }] }] }] });
    }) as unknown as typeof fetch;
    const r = await discovery.discoveryDataForSeo({ runId: "run-d" }, { fetchImpl, env, now: NOW });
    expect(r.ideas).toEqual([{ keyword: "kubernetes operator tutorial", searchVolume: 1900, keywordDifficulty: 31, cpc: 2.1, competition: null, mainIntent: "informational" }]);
    expect(bodies[0]).toMatchObject([{ keywords: ["kubernetes operator"], limit: 2 }]);
    const [m] = rowsOf<{ search_volume: number }>(await db.execute(sql`select search_volume from seo_keyword_metrics where query = 'kubernetes operator tutorial'`));
    expect(m!.search_volume).toBe(1900);
    const { monthSpend } = await import("@/lib/seo-intel/dataforseo");
    expect(await monthSpend(db, NOW)).toBeCloseTo(0.0102, 6);
    await discovery.saveDiscoverySettings({ ...(await discovery.getDiscoverySettings()), dataforseo: { seeds: [], maxIdeas: null } }, null);
    await expect(discovery.discoveryDataForSeo({ runId: "run-e" }, { fetchImpl, env, now: NOW })).rejects.toMatchObject({ code: "dataforseo_off" });
  });
});

describe("idempotent ingestion and duplicate prevention", () => {
  const trend = { title: "Kubernetes 1.36 released today", timeSensitive: true, sources: [{ kind: "x_trend" as const, ref: "woeid:1", title: "Kubernetes 1.36 released today" }], signals: { x_trend_posts: 5 } };

  it("stores a new topic as new / new, and a retried request changes nothing more", async () => {
    const a = await discovery.saveCandidates({ runId: "run-1", candidates: [trend] });
    const b = await discovery.saveCandidates({ runId: "run-1", candidates: [trend] });
    expect(a).toMatchObject({ created: 1 });
    expect(b).toMatchObject({ created: 0, updated: 0, repeated: 1 });
    const [t] = rowsOf<{ status: string; validation_status: string; seen_count: number }>(await db.execute(sql`select status, validation_status, seen_count from seo_topic_candidates`));
    expect(t).toEqual({ status: "new", validation_status: "new", seen_count: 1 });
    const [item] = rowsOf<{ seen_count: number; candidate_id: string }>(await db.execute(sql`select seen_count, candidate_id from seo_topic_source_items`));
    expect(item!.seen_count).toBe(1);
  });

  it("leads a source item seen again, under a new title, to the topic it became", async () => {
    await discovery.saveCandidates({ runId: "run-1", candidates: [{ title: "Kubernetes 1.36 deprecates in-tree storage", sources: [{ kind: "news", ref: "cluster-7", url: "https://kubernetes.io/blog/a" }], signals: { news_source_count: 2 } }] });
    const r = await discovery.saveCandidates({ runId: "run-2", candidates: [{ title: "In-tree volume plugins removed in K8s 1.36: what to do", sources: [{ kind: "news", ref: "cluster-7", url: "https://kubernetes.io/blog/a?utm_source=x" }], signals: { news_source_count: 5 } }] });
    expect(r).toMatchObject({ created: 0, updated: 1 });
    const rows = rowsOf<{ title: string; seen_count: number; signals: { news_source_count: number } }>(await db.execute(sql`select title, seen_count, signals from seo_topic_candidates`));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ title: "Kubernetes 1.36 deprecates in-tree storage", seen_count: 2, signals: { news_source_count: 5 } });
  });

  it("drops a topic that repeats a published article or a calendar entry, or that the site already covers, and keeps it under Invalid (D-196)", async () => {
    await db.execute(sql`insert into seo_editorial_calendar (title, status, kind, brief, evidence) values ('Terraform state locking with DynamoDB explained', 'approved', 'editorial_idea', '{}'::jsonb, '[]'::jsonb)`);
    const r = await discovery.saveCandidates({
      runId: "run-1",
      candidates: [
        { title: "Terraform state locking with DynamoDB", sources: [{ kind: "gsc_gap", ref: "terraform state locking" }], signals: {} },
        { title: "Istio ambient mode basics", sources: [{ kind: "content_idea", ref: "00000000-0000-4000-8000-0000000000a9" }], signals: { site_covered: true }, siteMatch: { path: "/blog/istio-ambient", score: 0.91 } },
        { title: "Istio 1.30 security release", timeSensitive: true, sources: [{ kind: "news", ref: "c9" }], signals: { site_covered: true } },
      ],
    });
    expect(r).toMatchObject({ created: 1, dropped: { published: 1, covered: 1, known: 0 } });
    expect(r.drops.map((d: { reason: string }) => d.reason)).toEqual([expect.stringContaining("repeats “Terraform state locking with DynamoDB explained”"), expect.stringContaining("/blog/istio-ambient")]);
    // Both drops are kept as rejected / invalid with the reason, never sent to validation (D-196).
    expect(r.invalidIds).toHaveLength(2);
    const kept = rowsOf<{ title: string; status: string; validation_status: string; validation_explanation: string; validation: { checks: { key: string }[] } }>(
      await db.execute(sql`select title, status, validation_status, validation_explanation, validation from seo_topic_candidates where id = any(${`{${r.invalidIds.join(",")}}`}::uuid[]) order by title`),
    );
    expect(kept.map((k) => [k.title, k.status, k.validation_status, k.validation.checks[0]!.key])).toEqual([
      ["Istio ambient mode basics", "rejected", "invalid", "site_covered"],
      ["Terraform state locking with DynamoDB", "rejected", "invalid", "duplicate"],
    ]);
    expect(kept[1]!.validation_explanation).toContain("Not sent to validation: repeats");
    expect((await flows.validationClaimCallback({ runId: "v", limit: 10, candidateIds: [] }, new Date())).topics.map((t: { id: string }) => t.id)).not.toEqual(expect.arrayContaining(r.invalidIds));
    // The same dropped item again: the topic kept for it is seen again, nothing new, still invalid.
    const again = await discovery.saveCandidates({ runId: "run-2", candidates: [{ title: "Terraform state locking with DynamoDB", sources: [{ kind: "gsc_gap", ref: "terraform state locking" }], signals: {} }] });
    expect(again).toMatchObject({ created: 0, updated: 1, invalidIds: [] });
    expect(rowsOf(await db.execute(sql`select 1 from seo_topic_candidates`))).toHaveLength(3);
    expect(rowsOf<{ seen_count: number; status: string }>(await db.execute(sql`select seen_count, status from seo_topic_candidates where title = 'Terraform state locking with DynamoDB'`))[0]).toMatchObject({ seen_count: 2, status: "rejected" });
  });
});

describe("new technology versions are new topics (pure, Phase 04)", () => {
  it("reads versions in titles and keeps two releases apart while true duplicates still match", async () => {
    const { titleVersions, versionsDiffer, isNearDuplicateTitle } = await import("@/lib/seo-intel/editorial");
    expect(titleVersions("Kubernetes v1.35.0 released")).toEqual([[1, 35, 0]]);
    expect(titleVersions("Python 3.13 in 2026: 10 changes")).toEqual([[3, 13]]);
    expect(versionsDiffer("Kubernetes 1.35 release notes", "Kubernetes 1.34 release notes")).toBe(true);
    expect(versionsDiffer("Kubernetes v1.35", "Kubernetes 1.35.0 is out")).toBe(false);
    expect(versionsDiffer("Kubernetes 1.35 release", "Kubernetes networking explained")).toBe(false);
    const a = "Kubernetes 1.35 release highlights and upgrade notes";
    const b = "Kubernetes 1.34 release highlights and upgrade notes";
    expect(isNearDuplicateTitle(a, [b])).not.toBeNull(); // the default (and every other caller) is unchanged
    expect(isNearDuplicateTitle(a, [b], undefined, { distinctVersions: true })).toBeNull();
    expect(isNearDuplicateTitle(a, [a.toLowerCase()], undefined, { distinctVersions: true })).not.toBeNull();
  });
});
