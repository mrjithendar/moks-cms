import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const { keywordMetricsSql, inMarketSql } = await import("@/lib/seo-intel/keyword-metrics-sql");
const { serpHistory } = await import("@/lib/seo-intel/dataforseo");
const { dataFreshness } = await import("@/lib/seo-intel/performance/freshness");
const { DEFAULT_SEO_SETTINGS } = await import("@/lib/seo-intel/settings");

/**
 * D-364: every reader of keyword metrics and live ranks reads one market only. The configured market (or the one given)
 * is the only one read; a keyword bought or ranked for another market is not shown in its place, so no report mixes
 * countries.
 */
const US = { locationCode: 2840, languageCode: "en" };
const IN = { locationCode: 2356, languageCode: "en" };
let db: Db;

const metric = (query: string, m: typeof US, volume: number, at = "2026-12-01T00:00:00Z") =>
  db.execute(sql`insert into seo_keyword_metrics (query, location_code, language_code, search_volume, fetched_at) values (${query}, ${m.locationCode}, ${m.languageCode}, ${volume}, ${at})`);
const rank = (query: string, m: typeof US, position: number, day = "2026-12-10") =>
  db.execute(sql`insert into seo_serp_ranks (query, checked_on, location_code, language_code, device, position) values (${query}, ${day}, ${m.locationCode}, ${m.languageCode}, 'desktop', ${position})`);
const configure = (m: typeof US) =>
  db.execute(sql`insert into setting (key, value) values ('seo', ${JSON.stringify({ dataforseo: m })}::jsonb) on conflict (key) do update set value = excluded.value`);
const volumes = async (market?: typeof US) =>
  Object.fromEntries(rowsOf<{ query: string; search_volume: number }>(await db.execute(sql`select query, search_volume from ${keywordMetricsSql(market)} km order by query`)).map((r) => [r.query, r.search_volume]));

beforeEach(async () => {
  db = await freshDb();
  setDbForTests(db);
});
afterEach(() => setDbForTests(undefined));

describe("keyword metrics stay in one market (D-364)", () => {
  it("reads the configured market only, with no fallback to another market's figures", async () => {
    await metric("kubernetes", US, 9000);
    await metric("kubernetes", IN, 5400, "2026-12-09T00:00:00Z"); // newer, but another market
    await metric("helm", IN, 800); // bought only for India
    expect(await volumes()).toEqual({ kubernetes: 9000 }); // default market: United States
    await configure(IN);
    expect(await volumes()).toEqual({ helm: 800, kubernetes: 5400 });
  });

  it("reads a given market over the configured one", async () => {
    await metric("kubernetes", US, 9000);
    await metric("kubernetes", IN, 5400);
    expect(await volumes(IN)).toEqual({ kubernetes: 5400 });
    expect(await volumes(US)).toEqual({ kubernetes: 9000 });
  });

  it("matches the market's language too", async () => {
    await metric("kubernetes", { locationCode: 2840, languageCode: "es" }, 700);
    expect(await volumes()).toEqual({});
  });

  it("refuses an alias that is not a plain identifier", () => {
    expect(() => inMarketSql("r; drop table x")).toThrow(/not a table alias/);
  });
});

describe("live ranks stay in one market (D-364)", () => {
  it("serpHistory reads the configured market by default and a given market on request", async () => {
    await rank("argo cd", US, 4);
    await rank("argo cd", IN, 12, "2026-12-11");
    await rank("helm charts", IN, 3);
    const today = new Date().toISOString().slice(0, 10);
    // The ranks above are dated in December 2026; read far enough back that they are inside the window.
    const days = Math.max(120, Math.ceil((Date.parse(today) - Date.parse("2026-12-01")) / 86_400_000) + 30);
    const us = await serpHistory(["argo cd", "helm charts"], days);
    expect(us.get("argo cd")?.latest?.position).toBe(4);
    expect(us.get("helm charts")).toBeUndefined();
    const india = await serpHistory(["argo cd", "helm charts"], days, { market: IN });
    expect(india.get("argo cd")?.latest?.position).toBe(12);
    expect(india.get("helm charts")?.latest?.position).toBe(3);
  });

  it("data freshness reports the configured market's latest keyword and rank data", async () => {
    await metric("kubernetes", IN, 5400, "2026-12-09T00:00:00Z");
    await rank("argo cd", IN, 12, "2026-12-11");
    const now = new Date("2026-12-12T00:00:00Z");
    const pick = (f: Awaited<ReturnType<typeof dataFreshness>>, s: string) => f.find((x) => x.source === s)!.latestDate;
    let f = await dataFreshness(db, DEFAULT_SEO_SETTINGS, { now, env: {} });
    expect(pick(f, "dataforseo_keywords")).toBeNull();
    expect(pick(f, "serp_ranks")).toBeNull();
    f = await dataFreshness(db, { ...DEFAULT_SEO_SETTINGS, dataforseo: { ...DEFAULT_SEO_SETTINGS.dataforseo, ...IN } }, { now, env: {} });
    expect(pick(f, "dataforseo_keywords")).toBe("2026-12-09");
    expect(pick(f, "serp_ranks")).toBe("2026-12-11");
  });
});
