import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDbForTests, type Db } from "@/db";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));

const { discoveryActivity, latestDiscoveryRuns, resolveDiscoveryScope } = await import("@/lib/editorial/discovery-activity");
const { discoveryDashboard } = await import("@/lib/editorial/discovery-funnel");
const { parseDiscoveryPeriod } = await import("@/lib/editorial/discovery-activity-policy");
const { discoveryAddress } = await import("@/lib/editorial/legacy-calendar-addresses");
const { calendarSectionHref, openPanelsOf } = await import("@/lib/editorial/calendar-address-keys");

const NOW = new Date("2027-06-15T12:30:00Z");
const TZ = "UTC";

describe("Discovery activity's one period: older addresses (Phase 03, D-342: a panel of the Calendar)", () => {
  it("moves the funnel's days and Discovery activity's period to the nearest choice, keeping a run, with the panel open", () => {
    const D = "panels=planner%2Cdiscovery";
    expect(discoveryAddress({ days: "30", run: "run-f" })).toBe(`/admin/calendar?dperiod=this_month&drun=run-f&${D}#run`);
    expect(discoveryAddress({ ddays: "7", drun: "run-f" })).toBe(`/admin/calendar?dperiod=this_week&drun=run-f&${D}#run`);
    expect(discoveryAddress({ ddays: "1" })).toBe(`/admin/calendar?dperiod=today&${D}#discovery-activity`);
    expect(discoveryAddress({ activity: "24h", ddays: "30" })).toBe(`/admin/calendar?dperiod=today&${D}#discovery-activity`);
    expect(discoveryAddress({ activity: "custom", activityFrom: "2027-06-01", activityTo: "2027-06-03", activityAll: "1" })).toBe(`/admin/calendar?dperiod=custom&dfrom=2027-06-01&dto=2027-06-03&dall=1&${D}#discovery-activity`);
    // nothing to map: Latest 10, the default
    expect(discoveryAddress({ ddays: "999" })).toBe(`/admin/calendar?${D}#discovery-activity`);
    // keys already in the new form win over older ones
    expect(discoveryAddress({ dperiod: "last_week", ddays: "30" })).toBe(`/admin/calendar?dperiod=last_week&${D}#discovery-activity`);
  });

  it("opens the Discovery panel for a Calendar address with Discovery's own keys, and links to it there", () => {
    expect(openPanelsOf({ status: "all", dperiod: "today" })).toEqual(["planner", "discovery"]);
    expect(openPanelsOf({ drun: "run-f" })).toEqual(["planner", "discovery"]);
    expect(openPanelsOf({ status: "all" })).toEqual(["planner"]);
    expect(calendarSectionHref("discovery-activity", { status: "all" }, { dperiod: "last_week" })).toBe("/admin/calendar?status=all&dperiod=last_week&panels=planner%2Cdiscovery#discovery-activity");
  });
});

describe("the Discovery page's one period: records", () => {
  let db: Db;
  beforeEach(async () => {
    db = await freshDb();
  });
  afterEach(() => setDbForTests(undefined));

  /** One discovery run `hoursAgo` hours before NOW; with a sync record (a funnel) when `asked`. */
  const run = async (hoursAgo: number, asked: boolean) => {
    const id = randomUUID();
    const at = new Date(NOW.getTime() - hoursAgo * 3_600_000 - 60_000).toISOString(); // a minute before the hour
    await db.execute(sql`insert into seo_flow_runs (run_id, flow_name, target_id, status, inputs, outputs, error, started_at, finished_at, triggered_by)
      values (${id}::uuid, 'find_content_topics_flow', 'site', 'succeeded', '{}'::jsonb, ${JSON.stringify({ outcome: asked ? "topics_found" : "nothing_due", result: {} })}::jsonb, null, ${at}::timestamptz, ${at}::timestamptz, 'cron')`);
    if (asked) {
      const jobAt = new Date(Date.parse(at) + 5_000).toISOString();
      await db.execute(sql`insert into seo_sync_jobs (job_type, trigger, status, started_at, finished_at, rows_written, api_requests, correlation_id, detail)
        values ('editorial_discovery', 'schedule', 'succeeded', ${jobAt}::timestamptz, ${jobAt}::timestamptz, 0, 0, ${id}, ${JSON.stringify({ funnel: { raw: 2, seenBefore: 2 } })}::jsonb)`);
    }
    return id;
  };

  it("Latest 10 is the ten newest runs whatever their date, and the funnel reads exactly those runs", async () => {
    const ids: string[] = [];
    // 13 runs, one a day; every other one asked a source
    for (let d = 0; d < 13; d++) ids.push(await run(d * 24, d % 2 === 0));

    const newest = await latestDiscoveryRuns(10, db);
    expect(newest.map((r) => r.id)).toEqual(ids.slice(0, 10));

    const period = parseDiscoveryPeriod({}, NOW, TZ);
    const scope = await resolveDiscoveryScope(period, NOW, db);
    expect(scope).toMatchObject({ latest: 10, runIds: ids.slice(0, 10), from: new Date(NOW.getTime() - 9 * 86_400_000 - 60_000) });

    const a = await discoveryActivity({ from: scope.from, to: scope.to, now: NOW, limit: scope.latest }, db);
    expect(a.executions.map((e) => e.runId)).toEqual(ids.slice(0, 10));
    expect(a.totals.executions).toBe(10);

    const f = await discoveryDashboard({ from: scope.from, to: scope.to, runIds: scope.runIds, now: NOW }, db);
    // runs 0, 2, 4, 6, 8 of the ten asked a source
    expect(f.runs.map((r) => r.runId)).toEqual([0, 2, 4, 6, 8].map((i) => ids[i]));
    expect(f.total.raw).toBe(10);
    expect(f.truncated).toBe(false);

    // no run on record: an empty scope, and an empty funnel without a query
    const empty = await discoveryDashboard({ runIds: [], now: NOW }, db);
    expect(empty.runs).toEqual([]);
  });

  it("a date period covers the same runs in Discovery activity and the funnel", async () => {
    const ids: string[] = [];
    for (let h = 0; h < 40; h += 4) ids.push(await run(h, true)); // 12:29 back to 00:29 the day before
    const period = parseDiscoveryPeriod({ period: "today" }, NOW, TZ);
    const scope = await resolveDiscoveryScope(period, NOW, db);
    expect(scope).toMatchObject({ latest: null, runIds: null, from: new Date("2027-06-15T00:00:00Z"), to: NOW });
    const a = await discoveryActivity({ from: scope.from, to: scope.to, now: NOW, limit: scope.latest }, db);
    const f = await discoveryDashboard({ from: scope.from, to: scope.to, runIds: scope.runIds, now: NOW }, db);
    expect(a.executions.map((e) => e.runId)).toEqual(ids.slice(0, 4)); // 12:29, 08:29, 04:29, 00:29
    expect(f.runs.map((r) => r.runId)).toEqual(ids.slice(0, 4));

    const yesterday = parseDiscoveryPeriod({ period: "custom", from: "2027-06-14", to: "2027-06-14" }, NOW, TZ);
    const ys = await resolveDiscoveryScope(yesterday, NOW, db);
    const yf = await discoveryDashboard({ from: ys.from, to: ys.to, runIds: ys.runIds, now: NOW }, db);
    expect(yf.runs.map((r) => r.runId)).toEqual(ids.slice(4, 10));
  });
});

describe("the Discovery page's one period: what it shows", () => {
  let db: Db;
  beforeEach(async () => {
    db = await freshDb();
  });
  afterEach(() => setDbForTests(undefined));

  it("has one filter with the seven choices, and Latest 10 lists its runs with no Show all link", async () => {
    const { DiscoveryPeriodFilter, DiscoveryActivityView, loadDiscoveryActivity } = await import("@/components/editorial/DiscoveryActivity");
    const { DiscoverySection, loadDiscoverySection } = await import("@/components/editorial/workspace/DiscoverySection");
    for (let d = 0; d < 30; d++) {
      const id = randomUUID();
      const at = new Date(NOW.getTime() - d * 3_600_000 - 60_000).toISOString();
      await db.execute(sql`insert into seo_flow_runs (run_id, flow_name, target_id, status, inputs, outputs, error, started_at, finished_at, triggered_by)
        values (${id}::uuid, 'find_content_topics_flow', 'site', 'succeeded', '{}'::jsonb, '{"outcome":"nothing_due","result":{}}'::jsonb, null, ${at}::timestamptz, ${at}::timestamptz, 'cron')`);
    }
    const query = { status: "all" };
    const period = parseDiscoveryPeriod({}, NOW, TZ);
    const filter = renderToStaticMarkup(DiscoveryPeriodFilter({ period, query, basePath: "/admin/calendar" }));
    for (const label of ["Latest 10", "Today", "This week", "Last week", "This month", "Last month", "Custom range"]) expect(filter).toContain(`>${label}<`);
    expect(filter).toContain('href="/admin/calendar?status=all&amp;dperiod=last_week#discovery-period"');
    expect(filter).toMatch(/aria-current="page"[^>]*>Latest 10</);
    expect(filter).toContain('name="dperiod" value="custom"');

    const data = await loadDiscoveryActivity(query, { now: NOW, timeZone: TZ });
    const html = renderToStaticMarkup(DiscoveryActivityView({ data, query, basePath: "/admin/calendar", timeZone: TZ }));
    expect(html).toContain("Latest 10 runs");
    expect(html.match(/<li class="py-3">/g)).toHaveLength(10);
    expect(html).not.toContain("Show all");
    // no per-section period pills any more
    expect(html).not.toContain("Last 24 hours");

    const raw = { status: "all" };
    const funnel = renderToStaticMarkup(DiscoverySection({ data: await loadDiscoverySection(raw, { now: NOW, timeZone: TZ }), raw, timeZone: TZ }));
    expect(funnel).toContain("Latest 10 runs: 0 runs that asked a source");
    expect(funnel).not.toContain("Last 7 days");

    // a date period keeps a cap with "Show all"
    const dq = { dperiod: "today" };
    const day = await loadDiscoveryActivity(dq, { now: NOW, timeZone: TZ });
    const dayHtml = renderToStaticMarkup(DiscoveryActivityView({ data: day, query: dq, basePath: "/admin/calendar", timeZone: TZ }));
    expect(day.activity.executions).toHaveLength(13); // 00:29 to 12:29
    expect(dayHtml.match(/<li class="py-3">/g)).toHaveLength(13);
    expect(dayHtml).toContain("Today, 15 Jun 2027");
  });
});
