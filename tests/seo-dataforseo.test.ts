import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";
import { settingsInput } from "./seo-fixtures";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

await import("@/lib/seo-intel/handlers");
const { runSeoJob, dueSlots } = await import("@/lib/seo-intel/jobs");
const { DEFAULT_SEO_SETTINGS, saveSeoSettings } = await import("@/lib/seo-intel/settings");
const { readSerp, monthSpend, backlinkOverview, DfsClient, DfsBudgetLedger, DataForSeoError } = await import("@/lib/seo-intel/dataforseo");
const { keywordTable, parseKwParams } = await import("@/lib/seo-intel/keywords");

const ENV = { SITE_URL: "https://jithendar.com", DATAFORSEO_LOGIN: "login", DATAFORSEO_PASSWORD: "pw" };
const NOW = new Date("2026-11-11T10:00:00Z");
type Call = { path: string; task: Record<string, unknown>; auth: string | null };

/** Fake DataForSEO: answers by endpoint path; every response costs `cost`. */
function fakeDfs(answer: (path: string, task: Record<string, unknown>) => unknown, cost = 0.01) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const path = url.replace("https://api.dataforseo.com/v3/", "");
    const task = (JSON.parse(String(init.body)) as Record<string, unknown>[])[0]!;
    calls.push({ path, task, auth: new Headers(init.headers).get("authorization") });
    const result = answer(path, task);
    if (result instanceof Response) return result;
    return Response.json({ status_code: 20000, status_message: "Ok.", cost, tasks: [{ status_code: 20000, status_message: "Ok.", cost, result: [result] }] });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

const on = (over: Partial<typeof DEFAULT_SEO_SETTINGS.dataforseo> = {}) => settingsInput({ dataforseo: { ...DEFAULT_SEO_SETTINGS.dataforseo, enabled: true, ...over } });

describe("readSerp", () => {
  it("finds this site's organic position (www and subdomains count), the top results and an AI Overview", () => {
    const r = readSerp(
      {
        item_types: ["ai_overview", "organic", "people_also_ask"],
        items: [
          { type: "ai_overview" },
          { type: "organic", rank_group: 1, domain: "argo-cd.readthedocs.io", url: "https://argo-cd.readthedocs.io/x", title: "Docs" },
          { type: "featured_snippet", rank_group: 1, domain: "jithendar.com", url: "https://jithendar.com/snippet" },
          { type: "organic", rank_group: 2, domain: "www.jithendar.com", url: "https://www.jithendar.com/blog/argo", title: "Mine" },
        ],
      },
      "jithendar.com",
    );
    expect(r).toMatchObject({ position: 2, url: "https://www.jithendar.com/blog/argo", aiOverview: true });
    expect(r.top.map((t) => t.domain)).toEqual(["argo-cd.readthedocs.io", "jithendar.com"]);
    expect(readSerp(null, "jithendar.com")).toMatchObject({ position: null, aiOverview: false, top: [] });
    // D-358: the featured snippet links to the site; people also ask does not.
    expect(r.ownedFeatures).toEqual(["featured_snippet"]);
  });
});

describe("SERP features (D-358)", () => {
  it("names the known features, finds the ones that link here (nested too) and ignores organic and paid", async () => {
    const { serpFeatures, ownedFeatures } = await import("@/lib/seo-intel/serp-features");
    expect(serpFeatures(["organic", "people_also_ask", "ai_overview", "featured_snippet", "something_new"])).toEqual(["featured_snippet", "people_also_ask"]);
    expect(serpFeatures(null)).toEqual([]);
    const items = [
      { type: "organic", domain: "jithendar.com" },
      { type: "paid", domain: "jithendar.com" },
      { type: "people_also_ask", items: [{ domain: "example.com" }, { expanded_element: [{ domain: "blog.jithendar.com" }] }] },
      { type: "video", items: [{ domain: "youtube.com" }] },
    ];
    expect(ownedFeatures(items, "www.jithendar.com")).toEqual(["people_also_ask"]);
  });

  it("ties each feature another site holds to an editorial action", async () => {
    const { serpFeatureActions } = await import("@/lib/seo-intel/serp-features");
    const all = ["featured_snippet", "people_also_ask", "video", "discussions_and_forums", "images"];
    const a = serpFeatureActions({ position: 4, features: all, owned: [] });
    expect(a.map((x) => [x.feature, x.action])).toEqual([["featured_snippet", "improve_article"], ["people_also_ask", "improve_article"], ["video", "review_intent"], ["discussions_and_forums", "review_intent"]]);
    expect(a[0]!.reason).toContain("ranks 4");
    // Off page one: rank first, no snippet advice. A feature the site holds: nothing to do.
    expect(serpFeatureActions({ position: 14, features: ["featured_snippet"], owned: [] })).toEqual([]);
    expect(serpFeatureActions({ position: null, features: ["featured_snippet"], owned: [] })).toEqual([]);
    expect(serpFeatureActions({ position: 2, features: ["featured_snippet", "people_also_ask"], owned: ["featured_snippet", "people_also_ask"] })).toEqual([]);
  });
});

describe("DfsClient", () => {
  it("refuses a request that would cross the budget and maps DataForSEO errors", async () => {
    const { fetchImpl, calls } = fakeDfs(() => ({}));
    const c = new DfsClient({ login: "l", password: "p" }, 0.015, fetchImpl);
    await c.post("x", {}, 0.01);
    expect(c.spent).toBeCloseTo(0.01);
    await expect(c.post("x", {}, 0.01)).rejects.toMatchObject({ code: "budget" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.auth).toBe(`Basic ${Buffer.from("l:p").toString("base64")}`);
    const denied = new DfsClient({ login: "l", password: "p" }, 1, (async () => new Response("", { status: 401 })) as unknown as typeof fetch);
    await expect(denied.post("x", {}, 0)).rejects.toBeInstanceOf(DataForSeoError);
    await expect(denied.post("x", {}, 0)).rejects.toMatchObject({ code: "auth", message: "DataForSEO refused the credentials (DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD)." });
    // An account DataForSEO has not verified: HTTP 403 with its own reason, which is what the job row must show.
    const unverified = new DfsClient({ login: "l", password: "p" }, 1, (async () =>
      Response.json({ status_code: 40104, status_message: "Please verify your account before using the API." }, { status: 403 })) as unknown as typeof fetch);
    await expect(unverified.post("x", {}, 0)).rejects.toMatchObject({ code: "auth", message: "DataForSEO 40104: Please verify your account before using the API." });
    const noFunds = new DfsClient({ login: "l", password: "p" }, 1, (async () => new Response("not json", { status: 402 })) as unknown as typeof fetch);
    await expect(noFunds.post("x", {}, 0)).rejects.toMatchObject({ code: "quota", message: "DataForSEO account has no funds left." });
    const funds = new DfsClient({ login: "l", password: "p" }, 1, (async () => Response.json({ status_code: 20000, tasks: [{ status_code: 40210, status_message: "Insufficient funds." }] })) as unknown as typeof fetch);
    await expect(funds.post("x", {}, 0)).rejects.toMatchObject({ code: "quota" });
  });
});

describe("DataForSEO jobs", () => {
  let db: Db;
  beforeEach(async () => {
    db = await freshDb();
    await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
    const rows = [
      ["argo cd sync waves", 900],
      ["terraform state lock", 400],
      ["jithendar", 50],
    ].map(([q, i]) => sql`('2026-11-01', 'https://jithendar.com/blog/a', ${q}, 'web', 'desktop', 'ind', 3, ${i}, 0.01, 8)`);
    await db.execute(sql`insert into seo_gsc_query_daily (date, page, query, search_type, device, country, clicks, impressions, ctr, position) values ${sql.join(rows, sql`, `)}`);
    await db.execute(sql`insert into seo_tracked_keywords (query) values ('gitops tutorial'), ('argo cd sync waves')`);
  });
  afterEach(() => setDbForTests(undefined));

  it("concurrent runs cannot both spend the same remaining budget, and a dead run's hold stops counting (D-340)", async () => {
    const creds = { login: "l", password: "p" };
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const calls: string[] = [];
    // Each request costs 0.01 but may cost up to 0.02 (the estimate); the month's budget is 0.035.
    const slow = (async (url: string) => {
      calls.push(url);
      await gate;
      return Response.json({ status_code: 20000, cost: 0.01, tasks: [{ status_code: 20000, cost: 0.01, result: [{}] }] });
    }) as unknown as typeof fetch;
    const la = new DfsBudgetLedger(db, 0.035, "a", NOW);
    const lb = new DfsBudgetLedger(db, 0.035, "b", NOW);
    const a = new DfsClient(creds, await la.left(), slow, la);
    const b = new DfsClient(creds, await lb.left(), slow, lb);
    expect(a.remaining).toBeCloseTo(0.035);
    expect(b.remaining).toBeCloseTo(0.035);
    const first = a.post("x", {}, 0.02);
    const second = b.post("x", {}, 0.02);
    await expect(second).rejects.toMatchObject({ code: "budget" });
    open();
    await first;
    expect(calls).toHaveLength(1);
    // A's hold now covers only what it really spent, so B fits again; a third run does not.
    await b.post("x", {}, 0.02);
    const lc = new DfsBudgetLedger(db, 0.035, "c", NOW);
    expect(await lc.left()).toBeCloseTo(0.015);
    await expect(new DfsClient(creds, await lc.left(), slow, lc).post("x", {}, 0.02)).rejects.toMatchObject({ code: "budget" });
    // The spend lands on job rows; released holds stop counting, so nothing is counted twice.
    await db.execute(sql`insert into seo_sync_jobs (job_type, trigger, status, started_at, correlation_id, detail) values ('serp_ranks', 'manual', 'succeeded', ${NOW.toISOString()}::timestamptz, 'run-ab', '{"costUsd": 0.02}'::jsonb)`);
    await la.release(a.spent);
    await lb.release(b.spent);
    expect(await lc.left()).toBeCloseTo(0.015);
    // A process that died mid-request leaves a hold; once it expires it no longer blocks the budget.
    const dead = new DfsBudgetLedger(db, 0.035, "dead", NOW);
    expect(await dead.reserve(0, 0.01)).toBeCloseTo(0.015);
    expect(await lc.left()).toBeCloseTo(0.005);
    await db.execute(sql`update dataforseo_budget_holds set expires_at = now() - interval '1 minute' where id = ${dead.id}`);
    expect(await lc.left()).toBeCloseTo(0.015);
  });

  it("skips without credentials or while switched off, and schedules nothing while off", async () => {
    await saveSeoSettings(settingsInput(), "admin");
    expect((await runSeoJob({ type: "dataforseo_keywords", trigger: "manual" }, { env: ENV, now: () => NOW })).errorCode).toBe("disabled");
    await saveSeoSettings(on(), "admin");
    expect((await runSeoJob({ type: "dataforseo_keywords", trigger: "manual" }, { env: { SITE_URL: ENV.SITE_URL }, now: () => NOW })).errorCode).toBe("not_configured");
    const at = new Date("2026-11-11T12:00:00Z"); // a Wednesday
    expect(dueSlots(DEFAULT_SEO_SETTINGS, at).filter((d) => ["dataforseo_keywords", "serp_ranks", "backlinks"].includes(d.type))).toEqual([]);
    const enabled = { ...DEFAULT_SEO_SETTINGS, dataforseo: { ...DEFAULT_SEO_SETTINGS.dataforseo, enabled: true } };
    expect(dueSlots(enabled, at).map((d) => d.type)).toEqual(expect.arrayContaining(["dataforseo_keywords", "serp_ranks"]));
    expect(dueSlots(enabled, at).map((d) => d.type)).not.toContain("backlinks");
  });

  it("buys metrics for tracked keywords and top queries once, records the cost and shows them in the keyword table", async () => {
    await saveSeoSettings(on(), "admin");
    const { fetchImpl, calls } = fakeDfs((_p, task) => ({
      items: (task.keywords as string[]).filter((k) => k !== "jithendar").map((k) => ({ keyword: k, keyword_info: { search_volume: k.length * 10, cpc: 1.5, competition: 0.2, monthly_searches: [{ year: 2026, month: 10, search_volume: 100 }] }, keyword_properties: { keyword_difficulty: 42 }, search_intent_info: { main_intent: "informational" } })),
    }), 0.0115);
    const out = await runSeoJob({ type: "dataforseo_keywords", trigger: "manual" }, { env: ENV, fetchImpl, now: () => NOW });
    expect(out.status).toBe("succeeded");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.path).toBe("dataforseo_labs/google/keyword_overview/live");
    expect((calls[0]!.task.keywords as string[])[0]).toBe("argo cd sync waves"); // tracked first, then impressions
    expect(calls[0]!.task).toMatchObject({ location_code: 2840, language_code: "en" });
    const m = rowsOf<{ query: string; search_volume: number | null; keyword_difficulty: number | null }>(await db.execute(sql`select query, search_volume, keyword_difficulty from seo_keyword_metrics order by query`));
    expect(m.map((r) => r.query)).toEqual(["argo cd sync waves", "gitops tutorial", "jithendar", "terraform state lock"]);
    expect(m.find((r) => r.query === "jithendar")!.search_volume).toBeNull(); // no data: stored, not re-bought
    expect(await monthSpend(db, NOW)).toBeCloseTo(0.0115);

    const again = await runSeoJob({ type: "dataforseo_keywords", trigger: "manual" }, { env: ENV, fetchImpl, now: () => NOW });
    expect(again.detail).toMatchObject({ upToDate: true });
    // Nothing bought is a success that says why (D-173), not a silent "0 rows".
    expect(again).toMatchObject({ status: "succeeded", rows: 0, errorCode: "up_to_date" });
    expect(again.error).toBe("Nothing to buy: all 4 stored keyword metrics are less than 30 days old; the oldest are due again on 2026-12-11. New queries are bought on the day they appear.");
    expect(calls).toHaveLength(1);

    const t = await keywordTable({ ...parseKwParams({ days: "90" }), sort: "volume:desc" });
    expect(t.rows[0]).toMatchObject({ query: "terraform state lock", volume: 200, difficulty: 42 });
  });

  it("stops at the monthly cap and keeps what it already bought", async () => {
    await saveSeoSettings(on({ monthlyBudgetUsd: 0.01, rankTracking: { ...DEFAULT_SEO_SETTINGS.dataforseo.rankTracking, depth: 10 } }), "admin");
    const { fetchImpl, calls } = fakeDfs(() => ({ items: [] }), 0.009);
    const out = await runSeoJob({ type: "serp_ranks", trigger: "manual" }, { env: ENV, fetchImpl, now: () => NOW });
    expect(out).toMatchObject({ status: "partial", errorCode: "budget" });
    expect(calls).toHaveLength(1);
    const next = await runSeoJob({ type: "serp_ranks", trigger: "manual" }, { env: ENV, fetchImpl, now: () => NOW });
    expect(next).toMatchObject({ status: "skipped", errorCode: "budget" });
  });

  it("skips Live Google ranks without tracked keywords and says where to add them", async () => {
    await saveSeoSettings(on(), "admin");
    await db.execute(sql`delete from seo_tracked_keywords`);
    const { fetchImpl, calls } = fakeDfs(() => ({ items: [] }));
    const out = await runSeoJob({ type: "serp_ranks", trigger: "manual" }, { env: ENV, fetchImpl, now: () => NOW });
    expect(out).toMatchObject({ status: "skipped", rows: 0, errorCode: "no_tracked_keywords" });
    expect(out.error).toContain("Keywords → Tracked keywords");
    expect(calls).toHaveLength(0);
  });

  it("records live positions of tracked keywords", async () => {
    await saveSeoSettings(on(), "admin");
    const { fetchImpl, calls } = fakeDfs((_p, task) => ({
      item_types: task.keyword === "gitops tutorial" ? ["organic", "featured_snippet"] : ["ai_overview", "organic", "featured_snippet"],
      items: task.keyword === "gitops tutorial"
        ? [{ type: "featured_snippet", domain: "example.com", url: "https://example.com/" }, { type: "organic", rank_group: 1, domain: "example.com", url: "https://example.com/" }]
        : [{ type: "featured_snippet", domain: "jithendar.com", url: "https://jithendar.com/blog/a" }, { type: "organic", rank_group: 3, domain: "jithendar.com", url: "https://jithendar.com/blog/a" }],
    }), 0.006);
    expect((await runSeoJob({ type: "serp_ranks", trigger: "manual" }, { env: ENV, fetchImpl, now: () => NOW })).status).toBe("succeeded");
    expect(calls.map((c) => c.task.depth)).toEqual([30, 30]);
    const r = rowsOf<{ query: string; position: number | null; ai_overview: boolean; owned_features: string[] }>(await db.execute(sql`select query, position, ai_overview, owned_features from seo_serp_ranks order by query`));
    expect(r).toEqual([{ query: "argo cd sync waves", position: 3, ai_overview: true, owned_features: ["featured_snippet"] }, { query: "gitops tutorial", position: null, ai_overview: false, owned_features: [] }]);
    // D-358: the tracked-keywords reader gets the features and which link here, from the same stored check.
    const { serpHistory } = await import("@/lib/seo-intel/dataforseo");
    const h = await serpHistory(["argo cd sync waves", "gitops tutorial"]);
    expect(h.get("argo cd sync waves")?.latest).toMatchObject({ features: ["featured_snippet"], owned: ["featured_snippet"] });
    expect(h.get("gitops tutorial")?.latest).toMatchObject({ features: ["featured_snippet"], owned: [] });
  });

  it("keeps keyword metrics per market: a second market adds rows, never overwrites the first (D-351)", async () => {
    await saveSeoSettings(on(), "admin");
    const vol = (task: Record<string, unknown>) => (task.location_code === 2356 ? 7 : 1000);
    const { fetchImpl, calls } = fakeDfs((_p, task) => ({ items: (task.keywords as string[]).map((k) => ({ keyword: k, keyword_info: { search_volume: vol(task) }, keyword_properties: { keyword_difficulty: 10 } })) }));
    await runSeoJob({ type: "dataforseo_keywords", trigger: "manual" }, { env: ENV, fetchImpl, now: () => NOW });
    await saveSeoSettings(on({ locationCode: 2356, languageCode: "en" }), "admin");
    // The new market has no metrics yet, so they are bought for it even though the US ones are fresh.
    const out = await runSeoJob({ type: "dataforseo_keywords", trigger: "manual" }, { env: ENV, fetchImpl, now: () => NOW });
    expect(out.status).toBe("succeeded");
    expect(calls.map((c) => c.task.location_code)).toEqual([2840, 2356]);
    const m = rowsOf<{ location_code: number; n: number }>(await db.execute(sql`select location_code, count(*)::int as n from seo_keyword_metrics group by location_code order by location_code`));
    expect(m).toEqual([{ location_code: 2356, n: 4 }, { location_code: 2840, n: 4 }]);
    // Readers show the configured market's numbers.
    const t = await keywordTable({ ...parseKwParams({ days: "90", q: "terraform" }) });
    expect(t.rows[0]).toMatchObject({ query: "terraform state lock", volume: 7 });
    // Back to the US: its stored rows are still there and fresh, so nothing is bought again.
    await saveSeoSettings(on(), "admin");
    expect(await runSeoJob({ type: "dataforseo_keywords", trigger: "manual" }, { env: ENV, fetchImpl, now: () => NOW })).toMatchObject({ errorCode: "up_to_date" });
    expect(calls).toHaveLength(2);
    expect((await keywordTable({ ...parseKwParams({ days: "90", q: "terraform" }) })).rows[0]).toMatchObject({ volume: 1000 });
  });

  it("checks mobile ranks only when switched on, one row per device a day (D-351)", async () => {
    await saveSeoSettings(on(), "admin");
    const { fetchImpl, calls } = fakeDfs((_p, task) => ({ item_types: ["organic"], items: [{ type: "organic", rank_group: task.device === "mobile" ? 5 : 3, domain: "jithendar.com", url: "https://jithendar.com/blog/a" }] }));
    await runSeoJob({ type: "serp_ranks", trigger: "manual" }, { env: ENV, fetchImpl, now: () => NOW });
    expect(calls.map((c) => c.task.device)).toEqual(["desktop", "desktop"]);
    await saveSeoSettings(on({ rankTracking: { ...DEFAULT_SEO_SETTINGS.dataforseo.rankTracking, mobile: true } }), "admin");
    const out = await runSeoJob({ type: "serp_ranks", trigger: "manual" }, { env: ENV, fetchImpl, now: () => NOW });
    expect(out).toMatchObject({ status: "succeeded", rows: 4, detail: { devices: ["desktop", "mobile"] } });
    // Each keyword's desktop check comes first, so a budget stop mid-run leaves desktop ranks complete.
    const pairs = calls.slice(2).map((c) => `${c.task.keyword}:${c.task.device}`);
    expect([...pairs].sort()).toEqual(["argo cd sync waves:desktop", "argo cd sync waves:mobile", "gitops tutorial:desktop", "gitops tutorial:mobile"]);
    expect(pairs.filter((_, i) => i % 2 === 0).every((p) => p.endsWith(":desktop"))).toBe(true);
    // The same day again replaces each device's row rather than adding one.
    const r = rowsOf<{ device: string; position: number }>(await db.execute(sql`select device, position from seo_serp_ranks where query = 'argo cd sync waves' order by device`));
    expect(r).toEqual([{ device: "desktop", position: 3 }, { device: "mobile", position: 5 }]);
    const { serpHistory } = await import("@/lib/seo-intel/dataforseo");
    expect((await serpHistory(["argo cd sync waves"], 120, { device: "mobile" })).get("argo cd sync waves")?.latest).toMatchObject({ position: 5 });
    expect((await serpHistory(["argo cd sync waves"])).get("argo cd sync waves")?.latest).toMatchObject({ position: 3 });
  });

  it("diffs referring domains between snapshots", async () => {
    await saveSeoSettings(on({ backlinks: { enabled: true, weekday: 0, hourUtc: 5 } }), "admin");
    let domains = [{ domain: "a.example", rank: 300, backlinks: 2 }, { domain: "b.example", rank: 100, backlinks: 1 }];
    const { fetchImpl } = fakeDfs((path) => (path.startsWith("backlinks/summary") ? { backlinks: 3, referring_domains: domains.length, rank: 50 } : { items: domains }));
    await runSeoJob({ type: "backlinks", trigger: "manual" }, { env: ENV, fetchImpl, now: () => new Date("2026-11-01T05:00:00Z") });
    domains = [{ domain: "a.example", rank: 310, backlinks: 2 }, { domain: "c.example", rank: 200, backlinks: 4 }];
    await runSeoJob({ type: "backlinks", trigger: "manual" }, { env: ENV, fetchImpl, now: () => new Date("2026-11-08T05:00:00Z") });
    const o = await backlinkOverview();
    expect(o!.gained.map((d) => d.domain)).toEqual(["c.example"]);
    expect(o!.lost.map((d) => d.domain)).toEqual(["b.example"]);
    expect(o!.top.map((d) => d.domain)).toEqual(["a.example", "c.example"]);
  });

  it("keeps one backlink snapshot per UTC day: a second run that day replaces the first", async () => {
    await saveSeoSettings(on({ backlinks: { enabled: true, weekday: 0, hourUtc: 5 } }), "admin");
    let domains = [{ domain: "a.example", rank: 300, backlinks: 2 }, { domain: "b.example", rank: 100, backlinks: 1 }];
    const { fetchImpl } = fakeDfs((path) => (path.startsWith("backlinks/summary") ? { backlinks: 3, referring_domains: domains.length, rank: 50 } : { items: domains }));
    await runSeoJob({ type: "backlinks", trigger: "schedule", slot: "2026-11-01" }, { env: ENV, fetchImpl, now: () => new Date("2026-11-01T05:00:00Z") });
    domains = [{ domain: "a.example", rank: 300, backlinks: 2 }];
    await runSeoJob({ type: "backlinks", trigger: "manual" }, { env: ENV, fetchImpl, now: () => new Date("2026-11-08T05:00:00Z") });
    domains = [{ domain: "a.example", rank: 300, backlinks: 2 }, { domain: "c.example", rank: 200, backlinks: 4 }];
    const second = await runSeoJob({ type: "backlinks", trigger: "manual" }, { env: ENV, fetchImpl, now: () => new Date("2026-11-08T23:30:00Z") });
    expect(second).toMatchObject({ status: "succeeded", rows: 2, detail: { replaced: 1 } });
    const snaps = rowsOf<{ taken_at: string }>(await db.execute(sql`select taken_at::text from seo_backlink_snapshots order by taken_at`));
    expect(snaps).toHaveLength(2); // Nov 1 and the later Nov 8 one
    // Gained and lost still compare with Nov 1, not with the replaced Nov 8 snapshot.
    const o = await backlinkOverview();
    expect(o!.previousAt!.slice(0, 10)).toBe("2026-11-01");
    expect(o!.gained.map((d) => d.domain)).toEqual(["c.example"]);
    expect(o!.lost.map((d) => d.domain)).toEqual(["b.example"]);
  });
});
