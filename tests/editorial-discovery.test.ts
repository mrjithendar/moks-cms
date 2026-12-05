import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));

const xapi = await import("@/lib/editorial/x-api");
const discovery = await import("@/lib/editorial/discovery");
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
    expect(first).toEqual({ created: 2, updated: 0 });
    const again = await discovery.saveCandidates({ runId: "r2", candidates: [{ title: "Released: Kubernetes 1.36", keywords: ["k8s"], sources: [{ kind: "news", ref: "c1", url: "https://kubernetes.io/blog/x" }], signals: { news_source_count: 3 } }] });
    expect(again).toEqual({ created: 0, updated: 1 });
    const [k8s] = await discovery.listCandidates({}).then((l) => l.filter((c) => c.title.startsWith("#Kubernetes")));
    expect(k8s).toMatchObject({ seenCount: 2, timeSensitive: true });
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

  it("records the run on finish", async () => {
    await discovery.discoveryFinish({ runId: "r1", status: "partial", topics: 3, created: 2, updated: 1, error: "X: no credits", counts: { x_requests: 2 } }, NOW);
    const [row] = rowsOf<{ status: string; error: string; detail: { topics: number } }>(await db.execute(sql`select status, error, detail from seo_sync_jobs where job_type = 'editorial_discovery'`));
    expect(row).toMatchObject({ status: "partial", error: "X: no credits", detail: { topics: 3 } });
  });

  it("keeps the run's notes and names a scheduled run as scheduled, a manual one by its person (D-174)", async () => {
    const cron = "00000000-0000-4000-8000-0000000000c1";
    const manual = "00000000-0000-4000-8000-0000000000a1";
    await db.execute(sql`insert into seo_flow_runs (run_id, flow_name, target_id, status, triggered_by, actor) values (${cron}::uuid, 'editorial_discovery_flow', 'site', 'succeeded', 'cron', 'schedule:editorial-discovery')`);
    await db.execute(sql`insert into seo_flow_runs (run_id, flow_name, target_id, status, triggered_by, actor) values (${manual}::uuid, 'editorial_discovery_flow', 'site', 'running', 'manual', 'owner@example.com')`);
    await discovery.discoveryFinish({ runId: cron, status: "succeeded", topics: 0, notes: { x: "No searches and no places are set in Topic discovery: there was nothing to ask X." } }, NOW);
    await discovery.discoveryFinish({ runId: manual, status: "succeeded", topics: 1 }, NOW);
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

