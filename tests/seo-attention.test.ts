import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { migrationsDir } from "@/db/migrate";
import { rowsOf } from "@/db/rows";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";

/**
 * KAN-222 (D-427, migration 0136): ranking changes, content decay and overlapping search intent. Deterministic fixtures
 * (invented numbers, no provider called) for every acceptance criterion: a real decline, a seasonal change, a missing
 * sync, a URL migration and competing pages; one suggestion per issue across repeated scans with no rewrite or
 * publication; and the windows before and after an accepted refresh, recorded without a causal claim.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }), usePathname: () => "/admin/recommendations", useSearchParams: () => new URLSearchParams() }));
let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", () => ({ getSessionUser: async () => currentUser, requireRole: async () => currentUser, requireUser: async () => currentUser }));

const { detectAttention, suggestionsOf, windowsFor, canonicalPath, CORRELATION_NOTE, YEAR } = await import("@/lib/seo-intel/attention/detect");
type DetectInput = import("@/lib/seo-intel/attention/detect").DetectInput;
type SearchRow = import("@/lib/seo-intel/attention/detect").SearchRow;
const { DEFAULT_THRESHOLDS, DEFAULT_THRESHOLD_VERSION, getAttentionSettings, updateAttentionSettings } = await import("@/lib/seo-intel/attention/settings");
const { ALGORITHM_CHANGES, algorithmChangeSchema } = await import("@/lib/seo-intel/attention/algorithm-changes");
const { runAttentionScan, captureAttentionOutcomes, attentionOverview, OBSERVATION_NOTE } = await import("@/lib/seo-intel/attention/store");
const { fingerprint } = await import("@/lib/seo-intel/rules");
const { addDays } = await import("@/lib/seo-intel/sqlutil");
const { getSeoSettings } = await import("@/lib/seo-intel/settings");
const { generateRecommendations, updateRecommendation } = await import("@/lib/seo-intel/recommendations");
const attentionRoute = await import("@/app/api/admin/seo/attention/route");
const scanRoute = await import("@/app/api/admin/seo/attention/scan/route");
const { AttentionSection } = await import("@/components/seo/AttentionSection");
const { renderToStaticMarkup } = await import("react-dom/server");

const T = DEFAULT_THRESHOLDS;
const AS_OF = "2026-12-10";
const ORIGIN = "https://jithendar.com";
const WS = windowsFor(AS_OF, T); // baseline, later, latest
const url = (p: string) => `${ORIGIN}${p}`;

function days(start: string, end: string): string[] {
  const out: string[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) out.push(d);
  return out;
}
const SPAN = days(WS[0]!.start, AS_OF);
const YEAR_SPAN = days(addDays(WS[0]!.start, -YEAR), addDays(AS_OF, -YEAR));

/** Daily rows for one page: `perDay[i]` clicks a day in window i (baseline, later, latest), 20 impressions per click. */
function series(page: string, perDay: number[], opts: { yearEarlier?: number[]; country?: string; device?: string; position?: (d: string, i: number) => number; impressions?: number } = {}): SearchRow[] {
  const out: SearchRow[] = [];
  const push = (ws: { start: string; end: string }[], per: number[]) =>
    ws.forEach((w, i) =>
      days(w.start, w.end).forEach((d, k) => out.push({ date: d, page: url(page), country: opts.country ?? "ind", device: opts.device ?? "DESKTOP", clicks: per[i]!, impressions: opts.impressions ?? Math.max(per[i]! * 20, 40), position: opts.position ? opts.position(d, k) : 5 })),
    );
  push(WS, perDay);
  if (opts.yearEarlier) push(WS.map((w) => ({ start: addDays(w.start, -YEAR), end: addDays(w.end, -YEAR) })), opts.yearEarlier);
  return out;
}
/** Query rows for a page in two windows (baseline, latest): clicks a day. */
function queries(page: string, query: string, baselinePerDay: number, latestPerDay: number): SearchRow[] {
  return [
    ...days(WS[0]!.start, WS[0]!.end).map((d) => ({ date: d, page: url(page), query, country: "ind", device: "DESKTOP", clicks: baselinePerDay, impressions: baselinePerDay * 20, position: 4 })),
    ...days(WS[2]!.start, WS[2]!.end).map((d) => ({ date: d, page: url(page), query, country: "ind", device: "DESKTOP", clicks: latestPerDay, impressions: latestPerDay * 20, position: 9 })),
  ];
}

function input(over: Partial<DetectInput> = {}): DetectInput {
  return { asOf: AS_OF, origin: ORIGIN, pageRows: [], queryRows: [], syncedDays: new Set([...SPAN, ...YEAR_SPAN]), redirects: new Map(), articles: new Map(), algorithmChanges: [], thresholds: T, ...over };
}
const evalOf = (r: ReturnType<typeof detectAttention>, p: string) => r.evaluations.find((e) => e.path === p);

describe("attention detector (pure, deterministic fixtures)", () => {
  it("flags a real, sustained decline with its baseline, affected queries, segment and high confidence", () => {
    const r = detectAttention(
      input({
        pageRows: series("/blog/decline", [10, 5, 4], { yearEarlier: [10, 10, 10] }),
        queryRows: [...queries("/blog/decline", "ingress controller", 6, 2), ...queries("/blog/decline", "nginx ingress", 4, 2)],
        articles: new Map([["/blog/decline", { id: "11111111-1111-4111-8111-111111111111", title: "Decline" }]]),
      }),
    );
    const e = evalOf(r, "/blog/decline")!;
    expect(e.verdict).toBe("sustained_loss");
    expect(e.windows.map((w) => w.clicks)).toEqual([280, 140, 112]);
    expect(e.seasonalBaseline).toBe(true);
    expect(e.drop).toBeCloseTo(0.6, 5);
    expect(e.confidence).toBe("high");
    expect(e.affectedQueries.map((q) => q.query)).toEqual(["ingress controller", "nginx ingress"]);
    expect(e.affectedQueries[0]).toMatchObject({ baselineClicks: 168, latestClicks: 56, baselinePosition: 4, latestPosition: 9 });
    expect(e.segments[0]).toMatchObject({ country: "ind", device: "desktop", baselineClicks: 280, latestClicks: 112 });
    expect(e.reasons.join(" ")).toMatch(/lower in each of the 2 windows after the baseline window: 280 → 140 → 112/);
    const f = r.findings.find((x) => x.kind === "sustained_loss")!;
    expect(f.issueKey).toBe(fingerprint("content_decay", "11111111-1111-4111-8111-111111111111")); // the decay rule's key: one suggestion per page
    expect(f.score).toBeGreaterThan(0);
  });

  it("calls a decline the same windows a year earlier also had seasonal, and makes no finding", () => {
    const r = detectAttention(input({ pageRows: series("/blog/seasonal", [10, 5, 4], { yearEarlier: [10, 5, 4] }) }));
    const e = evalOf(r, "/blog/seasonal")!;
    expect(e.verdict).toBe("seasonal");
    expect(e.reasons[0]).toMatch(/seasonal change, not a loss/);
    expect(r.findings).toEqual([]);
  });

  it("says when there is no seasonal baseline and lowers confidence instead of guessing", () => {
    const r = detectAttention(input({ pageRows: series("/blog/decline", [10, 5, 4]), syncedDays: new Set(SPAN) }));
    const e = evalOf(r, "/blog/decline")!;
    expect(r.yearEarlierAvailable).toBe(false);
    expect(e.verdict).toBe("sustained_loss");
    expect(e.seasonalBaseline).toBe(false);
    expect(e.confidence).toBe("medium");
    expect(e.reasons.join(" ")).toMatch(/No seasonal baseline: Search Console has no complete history/);
  });

  it("judges nothing while Search Console is missing sync days inside the windows", () => {
    const synced = new Set([...SPAN, ...YEAR_SPAN]);
    for (const d of days(addDays(WS[1]!.start, 3), addDays(WS[1]!.start, 5))) synced.delete(d);
    const r = detectAttention(input({ pageRows: series("/blog/decline", [10, 5, 4], { yearEarlier: [10, 10, 10] }), queryRows: [...queries("/blog/a", "shared", 5, 5), ...queries("/blog/b", "shared", 5, 5)], syncedDays: synced }));
    expect(r.missingDays).toHaveLength(3);
    expect(r.evaluations.every((e) => e.verdict === "ingestion_gap")).toBe(true);
    expect(r.findings).toEqual([]); // no loss and no overlap is reported from incomplete data
    expect(r.note).toMatch(/missing 3 day\(s\)/);
  });

  it("merges a migrated URL's history through its redirect instead of reporting a loss or an overlap", () => {
    const rows = [...series("/blog/old-name", [10, 5, 0]), ...series("/blog/new-name", [0, 5, 10])];
    const overlap = [
      ...days(WS[2]!.start, WS[2]!.end).flatMap((d) => [
        { date: d, page: url("/blog/old-name"), query: "gateway api", country: "ind", device: "DESKTOP", clicks: 1, impressions: 8, position: 6 },
        { date: d, page: url("/blog/new-name"), query: "gateway api", country: "ind", device: "DESKTOP", clicks: 2, impressions: 12, position: 5 },
      ]),
    ];
    const without = detectAttention(input({ pageRows: rows, queryRows: overlap }));
    expect(evalOf(without, "/blog/old-name")!.verdict).toBe("sustained_loss");
    expect(without.findings.map((f) => f.kind).sort()).toEqual(["cannibalisation", "sustained_loss"]);

    const redirects = new Map([["/blog/old-name", "/blog/new-name"]]);
    expect(canonicalPath("/blog/old-name/", redirects)).toEqual({ path: "/blog/new-name", via: ["/blog/old-name"] });
    const merged = detectAttention(input({ pageRows: rows, queryRows: overlap, redirects }));
    expect(evalOf(merged, "/blog/old-name")).toBeUndefined();
    const e = evalOf(merged, "/blog/new-name")!;
    expect(e.windows.map((w) => w.clicks)).toEqual([280, 280, 280]);
    expect(e.verdict).toBe("no_loss");
    expect(e.mergedFrom).toEqual(["/blog/old-name"]);
    expect(e.reasons[0]).toMatch(/History of \/blog\/old-name is counted here/);
    expect(merged.findings).toEqual([]);
  });

  it("finds competing pages for one query, with the split, positions, leader changes and a non-destructive action", () => {
    const shared = days(WS[2]!.start, WS[2]!.end).flatMap((d, i) => [
      { date: d, page: url("/blog/terraform-state-a"), query: "terraform state", country: "ind", device: "DESKTOP", clicks: 3, impressions: i % 2 ? 20 : 30, position: 6 },
      { date: d, page: url("/blog/terraform-state-b"), query: "terraform state", country: "ind", device: "DESKTOP", clicks: 2, impressions: i % 2 ? 30 : 20, position: 7 },
    ]);
    const r = detectAttention(input({ queryRows: shared }));
    const f = r.findings.find((x) => x.kind === "cannibalisation")!;
    expect(f.query).toBe("terraform state");
    expect(f.issueKey).toBe(fingerprint("cannibalization", "attention", "terraform state"));
    expect(f.pages!.map((p) => [p.page, p.share])).toEqual([
      [url("/blog/terraform-state-a"), 0.5],
      [url("/blog/terraform-state-b"), 0.5],
    ]);
    expect(f.baseline).toMatchObject({ total: 1400, leaderSwitches: 27, action: "consolidate" });
    expect(f.confidence).toBe("high");
    expect(f.reasons.join(" ")).toMatch(/do not delete/);
    // One page with most of the impressions is not an overlap.
    const lopsided = shared.map((r) => (r.page.endsWith("-b") ? { ...r, impressions: 2 } : r));
    expect(detectAttention(input({ queryRows: lopsided })).findings).toEqual([]);
  });

  it("tells a single dip, a recovery and sparse data apart from a sustained loss", () => {
    const r = detectAttention(input({ pageRows: [...series("/blog/dip", [10, 10, 4], { yearEarlier: [10, 10, 10] }), ...series("/blog/recovered", [10, 4, 10]), ...series("/blog/sparse", [0.5, 0, 0])] }));
    expect(evalOf(r, "/blog/dip")!.verdict).toBe("single_dip");
    expect(evalOf(r, "/blog/recovered")!.verdict).toBe("no_loss");
    expect(evalOf(r, "/blog/sparse")!.verdict).toBe("insufficient_data");
    expect(r.findings).toEqual([]);
  });

  it("reports volatile positions without turning them into a suggestion", () => {
    const r = detectAttention(input({ pageRows: series("/blog/volatile", [10, 10, 10], { impressions: 50, position: (_d, k) => (k % 2 ? 14 : 2) }) }));
    const e = evalOf(r, "/blog/volatile")!;
    expect(e.volatility.volatile).toBe(true);
    expect(e.verdict).toBe("no_loss");
    expect(r.findings.map((f) => f.kind)).toEqual(["volatility"]);
    expect(suggestionsOf(r, T, "m")).toEqual([]);
  });

  it("shows a documented update only as a possible correlation, and ships an empty reviewed list", () => {
    expect(ALGORITHM_CHANGES.changes).toEqual([]);
    // A fixture entry for this test only (not a real update): its dates overlap the decline.
    const fixture = algorithmChangeSchema.parse({ id: "fixture-update", name: "Fixture update", engine: "google", start: addDays(WS[1]!.start, 2), end: addDays(WS[1]!.start, 9), source: "https://example.com/fixture", reviewedBy: "fixture", reviewedOn: AS_OF });
    const before = algorithmChangeSchema.parse({ ...fixture, id: "fixture-before", start: addDays(WS[0]!.start, 1), end: addDays(WS[0]!.start, 3) });
    const r = detectAttention(input({ pageRows: series("/blog/decline", [10, 5, 4], { yearEarlier: [10, 10, 10] }), algorithmChanges: [fixture, before] }));
    const e = evalOf(r, "/blog/decline")!;
    expect(e.annotations).toEqual([{ id: "fixture-update", name: "Fixture update", start: fixture.start, end: fixture.end, source: "https://example.com/fixture", note: CORRELATION_NOTE }]);
    expect(CORRELATION_NOTE).toMatch(/not evidence that the update caused/);
    expect(e.reasons.join(" ")).toMatch(/Possible correlation only/);
    expect(e.reasons.join(" ")).not.toMatch(/caused by|due to the update|because of the update/i);
    expect(() => algorithmChangeSchema.parse({ ...fixture, source: "http://example.com" })).toThrow();
  });

  it("filters markets and devices, ranks bigger losses first, caps suggestions and is deterministic", () => {
    const rows = [...series("/blog/big", [40, 20, 10], { yearEarlier: [40, 40, 40] }), ...series("/blog/small", [10, 5, 4], { yearEarlier: [10, 10, 10] }), ...series("/blog/us-only", [10, 5, 4], { country: "usa", device: "MOBILE" })];
    const r = detectAttention(input({ pageRows: rows }));
    expect(r.findings.filter((f) => f.kind === "sustained_loss").map((f) => f.page)).toEqual([url("/blog/big"), url("/blog/small"), url("/blog/us-only")]);
    expect(detectAttention(input({ pageRows: rows }))).toEqual(r);
    const ind = detectAttention(input({ pageRows: rows, thresholds: { ...T, markets: ["ind"] } }));
    expect(evalOf(ind, "/blog/us-only")).toBeUndefined();
    const mobile = detectAttention(input({ pageRows: rows, thresholds: { ...T, devices: ["mobile"] } }));
    expect(mobile.evaluations.map((e) => e.path)).toEqual(["/blog/us-only"]);
    const s = suggestionsOf(r, { ...T, maxSuggestions: 2 }, "attention-v1, thresholds x");
    expect(s.map((c) => c.url)).toEqual([url("/blog/big"), url("/blog/small")]);
    expect(s[0]).toMatchObject({ category: "content_decay", ruleKey: "content_decay.sustained" });
    expect(s[0]!.evidence.find((x) => x.metric === "clicks")).toMatchObject({ period: `${WS[0]!.start}..${WS[0]!.end}`, value: 1120, source: "gsc", basis: "actual", detail: { window: "baseline" } });
    expect(s[0]!.proposedAction).toMatch(/Nothing is changed until a person edits the article/);
    expect(s[0]!.expectedImpact).toMatch(/^Not a forecast/);
  });
});

// --- Database: scans, suggestions, Calendar, decisions, observations ----------------------------------------------------------

const ADMIN: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
const AUTHOR: SessionUser = { ...ADMIN, id: "author", email: "author@example.com", role: "author" };
const req = (u: string, method = "GET", body?: unknown) =>
  new Request(`https://jithendar.com${u}`, { method, headers: { origin: "https://jithendar.com", host: "jithendar.com", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const NOW = new Date(`${AS_OF}T12:00:00Z`);

let db: Db;
const post = (slug: string) => ({
  collection: "blog",
  slug,
  title: `Fixture article ${slug.replace(/-/g, " ")}`,
  description: "A fixture description that is comfortably longer than seventy characters for tests.",
  body: "## Section\n\nSome text.\n",
  category: "kubernetes",
  tags: ["kubernetes"],
  contentType: "tutorial",
  status: "published",
  publishedAt: new Date("2026-01-10T00:00:00Z"),
  authorId: "admin",
});

async function insertRows(rows: SearchRow[]) {
  const pages = rows.filter((r) => !r.query);
  const qs = rows.filter((r) => r.query);
  for (let i = 0; i < pages.length; i += 500)
    await db.execute(
      sql`insert into seo_gsc_page_daily (date, page, search_type, device, country, clicks, impressions, ctr, position) values ${sql.join(
        pages.slice(i, i + 500).map((r) => sql`(${r.date}, ${r.page}, 'web', ${r.device}, ${r.country}, ${r.clicks}, ${r.impressions}, ${r.impressions ? r.clicks / r.impressions : 0}, ${r.position})`),
        sql`, `,
      )} on conflict do nothing`,
    );
  for (let i = 0; i < qs.length; i += 500)
    await db.execute(
      sql`insert into seo_gsc_query_daily (date, page, query, search_type, device, country, clicks, impressions, ctr, position) values ${sql.join(
        qs.slice(i, i + 500).map((r) => sql`(${r.date}, ${r.page}, ${r.query}, 'web', ${r.device}, ${r.country}, ${r.clicks}, ${r.impressions}, ${r.impressions ? r.clicks / r.impressions : 0}, ${r.position})`),
        sql`, `,
      )} on conflict do nothing`,
    );
}
async function synced(list: string[]) {
  await db.execute(sql`insert into seo_gsc_daily_totals (date, search_type, clicks, impressions, ctr, position) values ${sql.join(list.map((d) => sql`(${d}, 'web', 1, 10, 0.1, 5)`), sql`, `)} on conflict do nothing`);
}
const sharedQuery = () =>
  days(WS[2]!.start, WS[2]!.end).flatMap((d, i) => [
    { date: d, page: url("/blog/ts-a"), query: "terraform state", country: "ind", device: "DESKTOP", clicks: 3, impressions: i % 2 ? 20 : 30, position: 6 },
    { date: d, page: url("/blog/ts-b"), query: "terraform state", country: "ind", device: "DESKTOP", clicks: 2, impressions: i % 2 ? 30 : 20, position: 7 },
  ]);

describe("attention scan in the database (KAN-222)", () => {
  let ids: Record<string, string>;
  let calendarId: string;
  beforeEach(async () => {
    db = await freshDb();
    currentUser = ADMIN;
    await db.insert(schema.user).values([
      { id: "admin", name: "Admin", email: "admin@example.com", role: "admin" },
      { id: "author", name: "Author", email: "author@example.com", role: "author" },
    ]);
    const inserted = await db.insert(schema.post).values([post("decline"), post("ts-a"), post("ts-b")]).returning({ id: schema.post.id, slug: schema.post.slug });
    ids = Object.fromEntries(inserted.map((p) => [p.slug, p.id]));
    [{ id: calendarId }] = rowsOf<{ id: string }>(await db.execute(sql`insert into seo_editorial_calendar (title, status, kind, post_id) values ('Decline', 'published', 'measured', ${ids.decline}) returning id::text as id`)) as [{ id: string }];
    await insertRows([...series("/blog/decline", [10, 5, 4]), ...queries("/blog/decline", "ingress controller", 6, 2), ...sharedQuery()]);
    await synced(SPAN);
  });
  afterEach(() => {
    setDbForTests(undefined);
    vi.unstubAllEnvs();
  });

  const recs = async () => rowsOf<{ id: string; fingerprint: string; category: string; review_status: string; updated_at: string }>(await db.execute(sql`select id::text, fingerprint, category, review_status, updated_at::text from seo_recommendations order by category`));
  const issue = async (key: string) => rowsOf<Record<string, unknown>>(await db.execute(sql`select * from seo_attention_issue where issue_key = ${key}`))[0]!;
  const snapshot = async () => ({
    posts: rowsOf(await db.execute(sql`select id, title, body, status, seo_title, seo_description, updated_at::text, published_at::text from post order by slug`)),
    calendar: rowsOf(await db.execute(sql`select * from seo_editorial_calendar order by id`)),
    drafts: rowsOf(await db.execute(sql`select count(*)::int as n from seo_drafts`)),
  });

  it("makes one suggestion per issue across repeated scans, reuses the Calendar item and rewrites or publishes nothing", async () => {
    const seo = await getSeoSettings();
    const before = await snapshot();
    const s1 = await runAttentionScan(db, seo, { now: NOW });
    expect(s1).toMatchObject({ paused: false, created: 2, refreshed: 0, reviewed: 0, issues: 2 });
    const s2 = await runAttentionScan(db, seo, { now: new Date(NOW.getTime() + 3_600_000) });
    expect(s2).toMatchObject({ created: 0, refreshed: 2, issues: 2 });
    const list = await recs();
    expect(list.map((r) => [r.category, r.review_status])).toEqual([
      ["cannibalization", "pending"],
      ["content_decay", "pending"],
    ]);
    const lossKey = fingerprint("content_decay", ids.decline!);
    const loss = await issue(lossKey);
    expect(loss).toMatchObject({ kind: "sustained_loss", state: "open", seen_count: 2, calendar_id: calendarId, recommendation_id: list.find((r) => r.category === "content_decay")!.id });
    expect((loss.affected_queries as { query: string }[]).map((q) => q.query)).toEqual(["ingress controller"]);
    expect(rowsOf(await db.execute(sql`select count(*)::int as n from seo_attention_scan`))).toEqual([{ n: 2 }]);
    expect(await snapshot()).toEqual(before); // no post, Calendar item or draft changed
    const evidence = rowsOf<{ metric: string; value_text: string | null }>(await db.execute(sql`select metric, value_text from seo_recommendation_evidence where recommendation_id = ${String(loss.recommendation_id)}`));
    expect(evidence.some((e) => e.metric === "attention_method" && e.value_text === `attention-v1, thresholds ${DEFAULT_THRESHOLD_VERSION}`)).toBe(true);
    expect(evidence.some((e) => e.metric === "seasonal_baseline" && e.value_text === "none")).toBe(true);
  });

  it("preserves a manual decision: a dismissed issue is not raised again", async () => {
    const seo = await getSeoSettings();
    await runAttentionScan(db, seo, { now: NOW });
    const overlap = (await recs()).find((r) => r.category === "cannibalization")!;
    await updateRecommendation(overlap.id, { reviewStatus: "rejected", note: "different intents" }, "admin@example.com");
    const again = await runAttentionScan(db, seo, { now: NOW });
    expect(again.reviewed).toBe(1);
    const after = await recs();
    expect(after).toHaveLength(2);
    expect(after.find((r) => r.id === overlap.id)!.review_status).toBe("rejected");
    const [note] = rowsOf<{ review_note: string }>(await db.execute(sql`select review_note from seo_recommendations where id = ${overlap.id}`));
    expect(note!.review_note).toBe("different intents");
  });

  it("records the windows before and after an accepted refresh as an observation, never as its effect", async () => {
    await runAttentionScan(db, await getSeoSettings(), { now: NOW });
    const rec = (await recs()).find((r) => r.category === "content_decay")!;
    await updateRecommendation(rec.id, { reviewStatus: "approved" }, "admin@example.com", NOW);
    const key = fingerprint("content_decay", ids.decline!);
    const accepted = await issue(key);
    expect(accepted.accepted_by).toBe("admin@example.com");
    const bw = accepted.before_window as { windows: { start: string; clicks: number }[]; note: string };
    expect(bw.windows.map((w) => [w.start, w.clicks])).toEqual(WS.map((w, i) => [w.start, [280, 140, 112][i]]));
    expect(bw.note).toBe(OBSERVATION_NOTE);
    // Approving again records nothing new.
    await updateRecommendation(rec.id, { reviewStatus: "approved" }, "someone-else", NOW);
    expect((await issue(key)).accepted_by).toBe("admin@example.com");

    await updateRecommendation(rec.id, { implementationStatus: "implemented" }, "admin@example.com", NOW);
    expect(await captureAttentionOutcomes(db, NOW)).toBe(0); // no data after the refresh yet
    const after = { start: addDays(AS_OF, 1), end: addDays(AS_OF, 28) };
    await insertRows(days(after.start, after.end).map((d) => ({ date: d, page: url("/blog/decline"), country: "ind", device: "DESKTOP", clicks: 6, impressions: 120, position: 5 })));
    await synced(days(after.start, after.end));
    expect(await captureAttentionOutcomes(db, new Date(`${after.end}T12:00:00Z`))).toBe(1);
    const aw = (await issue(key)).after_window as Record<string, unknown>;
    expect(aw).toMatchObject({ start: after.start, end: after.end, clicks: 168, impressions: 3360, missingDays: [], note: OBSERVATION_NOTE });
    expect(OBSERVATION_NOTE).toMatch(/not a measure of the refresh's effect/);
    expect(OBSERVATION_NOTE).toMatch(/no cause is claimed/);
    const view = await attentionOverview(db);
    expect(view.issues.find((i) => i.issueKey === key)).toMatchObject({ reviewStatus: "approved", implementationStatus: "implemented", calendarId, calendarTitle: "Decline" });
    const html = renderToStaticMarkup(AttentionSection({ data: view }));
    expect(html).toContain("Pages that need attention");
    expect(html).toContain("an observation, not its effect");
    expect(html).toContain("Scan now");
  });

  it("pauses new suggestions (setting or environment), keeps decisions, and resets thresholds to the reviewed defaults", async () => {
    const seo = await getSeoSettings();
    await runAttentionScan(db, seo, { now: NOW });
    const first = await recs();
    await updateAttentionSettings(db, "admin@example.com", { paused: true });
    const paused = await runAttentionScan(db, seo, { now: new Date(NOW.getTime() + 60_000) });
    expect(paused).toMatchObject({ paused: true, created: 0, refreshed: 0, reviewed: 0 });
    expect(await recs()).toEqual(first); // untouched, not even refreshed
    expect(rowsOf(await db.execute(sql`select paused from seo_attention_scan order by started_at desc limit 1`))).toEqual([{ paused: true }]);
    await updateAttentionSettings(db, "admin@example.com", { paused: false });
    vi.stubEnv("SEO_ATTENTION_PAUSED", "on");
    expect(await getAttentionSettings(db)).toMatchObject({ paused: true, pausedBy: "environment" });
    vi.unstubAllEnvs();

    await updateAttentionSettings(db, "admin@example.com", { thresholds: { dropRatio: 0.5 } }, NOW);
    const custom = await getAttentionSettings(db);
    expect(custom.thresholds.dropRatio).toBe(0.5);
    expect(custom.thresholdVersion).toMatch(/^custom-/);
    await updateAttentionSettings(db, "admin@example.com", { resetThresholds: true });
    expect(await getAttentionSettings(db)).toMatchObject({ thresholds: DEFAULT_THRESHOLDS, thresholdVersion: DEFAULT_THRESHOLD_VERSION, paused: false });
  });

  it("replaces the 28-day decay rule for a migrated URL and a sync gap, and restores it when paused", async () => {
    await db.execute(sql`delete from seo_gsc_page_daily`);
    await db.execute(sql`delete from seo_gsc_query_daily`);
    await insertRows([...series("/blog/old-name", [10, 5, 0]), ...series("/blog/new-name", [0, 5, 10])]);
    await db.insert(schema.redirect).values({ fromPath: "/blog/old-name", toPath: "/blog/new-name" });
    const decayFor = async (p: string) => rowsOf<{ rule_key: string }>(await db.execute(sql`select rule_key from seo_recommendations where category = 'content_decay' and url = ${url(p)}`));

    await updateAttentionSettings(db, "admin@example.com", { paused: true });
    const old = await generateRecommendations({ llm: false, now: NOW });
    expect(old.attention).toEqual({ paused: true });
    expect(await decayFor("/blog/old-name")).toEqual([{ rule_key: "content_decay.28d_only" }]); // as before Phase 43

    await db.execute(sql`delete from seo_recommendations`);
    await updateAttentionSettings(db, "admin@example.com", { paused: false });
    const now = await generateRecommendations({ llm: false, now: NOW });
    expect(now.attention).toMatchObject({ created: 0 });
    expect(await decayFor("/blog/old-name")).toEqual([]);

    // A missing sync day: the rule would flag the drop; the scan judges nothing and the rule's suggestion is left out.
    await db.execute(sql`delete from seo_recommendations`);
    await db.execute(sql`delete from redirect`);
    await db.execute(sql`delete from seo_gsc_daily_totals where date = ${addDays(WS[2]!.start, 4)}`);
    await generateRecommendations({ llm: false, now: new Date(NOW.getTime() + 120_000) });
    expect(await decayFor("/blog/old-name")).toEqual([]);
    const [scan] = rowsOf<{ summary: { verdicts: Record<string, number>; note: string } }>(await db.execute(sql`select summary from seo_attention_scan order by started_at desc limit 1`));
    expect(scan!.summary.verdicts).toEqual({ ingestion_gap: 2 });
  });

  it("is for admins only and audit-logs settings changes and scans", async () => {
    currentUser = AUTHOR;
    expect((await attentionRoute.GET(req("/api/admin/seo/attention"))).status).toBe(403);
    expect((await scanRoute.POST(req("/api/admin/seo/attention/scan", "POST", {}))).status).toBe(403);
    currentUser = ADMIN;
    const bad = await attentionRoute.PATCH(req("/api/admin/seo/attention", "PATCH", { thresholds: { windowDays: 10 } }));
    expect(bad.status).toBe(400);
    const ok = await attentionRoute.PATCH(req("/api/admin/seo/attention", "PATCH", { paused: true }));
    expect(ok.status).toBe(200);
    const scan = await scanRoute.POST(req("/api/admin/seo/attention/scan", "POST", {}));
    expect(await scan.json()).toMatchObject({ paused: true, created: 0, message: expect.stringMatching(/paused, so none was made/) });
    const got = (await (await attentionRoute.GET(req("/api/admin/seo/attention"))).json()) as { settings: { paused: boolean }; issues: unknown[] };
    expect(got.settings.paused).toBe(true);
    expect(got.issues.length).toBe(2);
    const audits = (await db.select().from(schema.auditLog)).filter((a) => a.action.startsWith("seo.attention")).map((a) => a.action);
    expect(audits.sort()).toEqual(["seo.attention.scan", "seo.attention.settings"]);
  });
});

describe("migration 0136 (KAN-222)", () => {
  beforeEach(async () => {
    db = await freshDb();
  });
  afterEach(() => setDbForTests(undefined));
  const statements = (file: string) =>
    readFileSync(file, "utf8")
      .split("--> statement-breakpoint")
      .map((x) => x.trim())
      .filter(Boolean);
  const UP = path.resolve(migrationsDir(), "0136_seo_attention.sql");
  const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0136_seo_attention.down.sql");
  const run = async (file: string) => {
    for (const s of statements(file)) await db.execute(sql.raw(s));
  };
  const hasTable = async (n: string) => rowsOf(await db.execute(sql`select 1 from information_schema.tables where table_name = ${n}`)).length > 0;

  it("checks its values, applies twice, rolls back without touching suggestions, and applies again", async () => {
    await expect(db.execute(sql`insert into seo_attention_issue (issue_key, kind, page) values ('k', 'rewrite', '/x')`)).rejects.toThrow();
    await expect(db.execute(sql`insert into seo_attention_issue (issue_key, kind, page, state) values ('k', 'volatility', '/x', 'published')`)).rejects.toThrow();
    await db.execute(sql`insert into seo_recommendations (fingerprint, category, rule_key, problem, proposed_action, analysis_date, priority_score, priority_band, confidence, expected_impact) values ('fp', 'content_decay', 'content_decay.sustained', 'p', 'a', '2026-12-10', 0.5, 'medium', 'medium', 'e')`);
    await db.execute(sql`insert into seo_attention_issue (issue_key, kind, page, recommendation_id) select 'fp', 'sustained_loss', '/x', id from seo_recommendations`);
    await run(UP);
    expect(rowsOf(await db.execute(sql`select count(*)::int as n from seo_attention_issue`))).toEqual([{ n: 1 }]);
    await run(DOWN);
    for (const t of ["seo_attention_issue", "seo_attention_scan"]) expect(await hasTable(t)).toBe(false);
    expect(rowsOf(await db.execute(sql`select count(*)::int as n from seo_recommendations`))).toEqual([{ n: 1 }]);
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name = '0136_seo_attention.sql'`))).toHaveLength(0);
    await run(UP);
    expect(await hasTable("seo_attention_issue")).toBe(true);
  });
});
