import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDbForTests, type Db } from "@/db";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));

const policy = await import("@/lib/editorial/discovery-activity-policy");
const funnelPolicy = await import("@/lib/editorial/discovery-funnel-policy");
const discovery = await import("@/lib/editorial/discovery");
const { discoveryActivity } = await import("@/lib/editorial/discovery-activity");

type Execution = import("@/lib/editorial/discovery-activity-policy").Execution;
const NOW = new Date("2027-06-15T04:30:00Z");
const outcomes = (over: Partial<Record<import("@/lib/editorial/discovery-funnel-policy").OutcomeBucket, number>> = {}) => ({ ...funnelPolicy.outcomeCounts([]), ...over });
const exec = (over: Partial<Execution> = {}): Execution => ({
  runId: "r",
  at: NOW.toISOString(),
  finishedAt: null,
  runStatus: "succeeded",
  outcome: "topics_found",
  syncStatus: "succeeded",
  trigger: "cron",
  actor: null,
  error: null,
  sources: {},
  notes: {},
  funnel: null,
  outcomes: outcomes(),
  pendingValidation: 0,
  validWaiting: 0,
  ...over,
});
const funnel = (over: Record<string, number> = {}) => funnelPolicy.discoveryFunnelSchema.parse(over);

describe("discovery activity (pure, Phase 5)", () => {
  it("reads the page's one period: Latest 10 by default, days, weeks and months in the editorial time zone, and a custom range", () => {
    const TZ = "Asia/Kolkata"; // NOW is 10:00 on Tuesday 15 June 2027 there
    const at = (s: string) => new Date(s);
    expect(policy.parseDiscoveryPeriod({}, NOW, TZ)).toMatchObject({ key: "latest", latest: 10, from: null, to: null, label: "Latest 10 runs" });
    expect(policy.parseDiscoveryPeriod({ period: "nonsense" }, NOW, TZ).key).toBe("latest");
    expect(policy.parseDiscoveryPeriod({ period: "today" }, NOW, TZ)).toMatchObject({ key: "today", from: at("2027-06-14T18:30:00Z"), to: NOW, latest: null, label: "Today, 15 Jun 2027" });
    expect(policy.parseDiscoveryPeriod({ period: "this_week" }, NOW, TZ)).toMatchObject({ from: at("2027-06-13T18:30:00Z"), to: NOW, label: "This week, 14 Jun 2027 to now" });
    expect(policy.parseDiscoveryPeriod({ period: "last_week" }, NOW, TZ)).toMatchObject({ from: at("2027-06-06T18:30:00Z"), to: at("2027-06-13T18:30:00Z"), label: "Last week, 7 Jun 2027 to 13 Jun 2027" });
    expect(policy.parseDiscoveryPeriod({ period: "this_month" }, NOW, TZ)).toMatchObject({ from: at("2027-05-31T18:30:00Z"), to: NOW });
    expect(policy.parseDiscoveryPeriod({ period: "last_month" }, NOW, TZ)).toMatchObject({ from: at("2027-04-30T18:30:00Z"), to: at("2027-05-31T18:30:00Z"), label: "Last month, 1 May 2027 to 31 May 2027" });
    // January's last month is December of the year before; a Monday is the first day of its own week
    expect(policy.parseDiscoveryPeriod({ period: "last_month" }, at("2027-01-10T00:00:00Z"), "UTC")).toMatchObject({ from: at("2026-12-01T00:00:00Z"), to: at("2027-01-01T00:00:00Z") });
    expect(policy.parseDiscoveryPeriod({ period: "this_week" }, at("2027-06-14T08:00:00Z"), "UTC").from).toEqual(at("2027-06-14T00:00:00Z"));
    // custom: whole days in the time zone, both included; swapped days; an open end; a bad day; longer than the limit
    expect(policy.parseDiscoveryPeriod({ period: "custom", from: "2027-06-01", to: "2027-06-03" }, NOW, TZ)).toMatchObject({ key: "custom", from: at("2027-05-31T18:30:00Z"), to: at("2027-06-03T18:30:00Z"), fromDay: "2027-06-01", toDay: "2027-06-03", label: "1 Jun 2027 to 3 Jun 2027" });
    expect(policy.parseDiscoveryPeriod({ period: "custom", from: "2027-06-03", to: "2027-06-01" }, NOW, TZ).fromDay).toBe("2027-06-01");
    expect(policy.parseDiscoveryPeriod({ period: "custom", from: "2027-06-15" }, NOW, TZ)).toMatchObject({ from: at("2027-06-14T18:30:00Z"), to: NOW, label: "15 Jun 2027" });
    expect(policy.parseDiscoveryPeriod({ period: "custom", from: "2027-13-45" }, NOW, TZ).key).toBe("latest");
    expect(policy.parseDiscoveryPeriod({ period: "custom", from: "2027-02-30" }, NOW, TZ).key).toBe("latest");
    const long = policy.parseDiscoveryPeriod({ period: "custom", from: "2026-01-01", to: "2027-06-01" }, NOW, TZ);
    expect(long.to!.getTime() - long.from!.getTime()).toBe(policy.MAX_CUSTOM_DAYS * 86_400_000);
    expect(long.toDay).toBe("2027-06-01");
  });

  it("maps an older address's period to the nearest choice", () => {
    expect(policy.legacyDiscoveryPeriod({ activity: "24h" })).toEqual({ period: "today" });
    expect(policy.legacyDiscoveryPeriod({ activity: "7d", days: "30" })).toEqual({ period: "this_week" });
    expect(policy.legacyDiscoveryPeriod({ activity: "30d" })).toEqual({ period: "this_month" });
    expect(policy.legacyDiscoveryPeriod({ activity: "custom", activityFrom: "2027-06-01", activityTo: "2027-06-03" })).toEqual({ period: "custom", from: "2027-06-01", to: "2027-06-03" });
    expect(policy.legacyDiscoveryPeriod({ days: "1" })).toEqual({ period: "today" });
    expect(policy.legacyDiscoveryPeriod({ days: "7" })).toEqual({ period: "this_week" });
    expect(policy.legacyDiscoveryPeriod({ days: "999" })).toBeNull();
    expect(policy.legacyDiscoveryPeriod({})).toBeNull();
  });

  it("counts a run as failed, skipped, running or successful from its own record", () => {
    expect(policy.kindOf(exec())).toBe("succeeded");
    expect(policy.kindOf(exec({ syncStatus: "partial" }))).toBe("succeeded");
    expect(policy.kindOf(exec({ runStatus: "failed" }))).toBe("failed");
    expect(policy.kindOf(exec({ syncStatus: "failed" }))).toBe("failed");
    expect(policy.kindOf(exec({ outcome: "nothing_due", syncStatus: null }))).toBe("skipped");
    expect(policy.kindOf(exec({ outcome: "disabled", syncStatus: null }))).toBe("skipped");
    expect(policy.kindOf(exec({ runStatus: "running", outcome: null, syncStatus: null }))).toBe("running");
    expect(policy.kindOf(exec({ runStatus: "cancelled" }))).toBe("cancelled");
  });

  it("explains every run that added nothing, and what became of the topics of one that added some", () => {
    expect(policy.explainRun(exec({ outcome: "disabled", syncStatus: null }))).toMatch(/switched off/);
    expect(policy.explainRun(exec({ outcome: "nothing_due", syncStatus: null, notes: { x: "Not due until 2027-06-15 06:00 UTC (its interval in Topic discovery).", dataforseo: "No interval set." } }))).toBe(
      "No source was due, so none was asked. X: Not due until 2027-06-15 06:00 UTC (its interval in Topic discovery). DataForSEO: No interval set.",
    );
    expect(policy.explainRun(exec({ funnel: funnel(), sources: { x: { status: "empty", found: 0, note: "No searches are set." }, dataforseo: { status: "failed", found: 0, error: "no credits" } } }))).toBe(
      "The sources asked returned no candidates: X returned nothing (No searches are set.); DataForSEO failed (no credits).",
    );
    expect(policy.explainRun(exec({ funnel: funnel({ raw: 7, seenBefore: 5, exactDuplicates: 2 }) }))).toBe("No new topic: all 7 candidates were dropped (5 seen before, 2 exact duplicates).");
    expect(policy.explainRun(exec({ funnel: funnel({ raw: 10, created: 3, seenBefore: 7 }), outcomes: outcomes({ scheduled: 1, valid_backlog: 1, irrelevant: 1 }) }))).toBe("Added 3 new topics of 10 candidates. Now: 1 on the calendar, 1 valid and waiting for a date, 1 turned down.");
    expect(policy.explainRun(exec({ runStatus: "failed", syncStatus: "failed", error: "PoolTimeout" }))).toBe("Failed: PoolTimeout");
    expect(policy.explainRun(exec({ funnel: null, sources: { news: { status: "succeeded", found: 4 } } }))).toMatch(/before the funnel was recorded/);
  });

  it("gives per-run counts and the period's totals from recorded numbers only", () => {
    const e = exec({ funnel: funnel({ raw: 10, unusable: 1, exactDuplicates: 1, semanticDuplicates: 1, seenBefore: 2, alreadyCovered: 2, created: 3 }), outcomes: outcomes({ scheduled: 1, irrelevant: 1, failed_validation: 1 }) });
    expect(policy.runCounts(e)).toEqual({ received: 10, accepted: 3, merged: 4, rejected: 5, scheduled: 1 });
    expect(policy.runCounts(exec())).toMatchObject({ received: null, accepted: null, merged: null });
    const s = policy.summarize([e, exec({ outcome: "nothing_due", syncStatus: null }), exec({ runStatus: "failed" }), exec({ syncStatus: "partial" })], 4, 9);
    expect(s).toMatchObject({ executions: 4, succeeded: 2, partial: 1, failed: 1, skipped: 1, raw: 10, created: 3, exactDuplicates: 1, semanticDuplicates: 1, alreadyCovered: 2, irrelevant: 1, invalid: 1, valid: 1, onCalendar: 1, scheduledInPeriod: 4, backlogNow: 9 });
  });

  it("says when a source is next due: now, the earliest time, or never when discovery is off", () => {
    const st = (source: string, due: boolean, nextDueAt: string | null) => ({ source, due, nextDueAt, reason: null });
    expect(policy.nextEligible(true, [st("x", false, "2027-06-15T06:00:00.000Z"), st("news", true, null)])).toEqual({ at: null, dueNow: true, sources: ["news"] });
    expect(policy.nextEligible(true, [st("x", false, "2027-06-15T06:00:00.000Z"), st("news", false, "2027-06-15T05:00:00.000Z"), st("dataforseo", false, null)])).toEqual({ at: "2027-06-15T05:00:00.000Z", dueNow: false, sources: ["news"] });
    expect(policy.nextEligible(true, [st("dataforseo", false, null)])).toEqual({ at: null, dueNow: false, sources: [] });
    expect(policy.nextEligible(false, [st("news", true, null)]).dueNow).toBe(false);
  });
});

describe("discovery activity (records)", () => {
  let db: Db;
  beforeEach(async () => {
    db = await freshDb();
  });
  afterEach(() => setDbForTests(undefined));

  const flowRun = async (at: string, status: string, outcome: string | null, result: Record<string, unknown>, error: string | null = null, flow = "find_content_topics_flow") => {
    const id = randomUUID();
    await db.execute(sql`insert into seo_flow_runs (run_id, flow_name, target_id, status, inputs, outputs, error, started_at, finished_at, triggered_by)
      values (${id}::uuid, ${flow}, 'site', ${status}, '{}'::jsonb, ${JSON.stringify({ outcome, result })}::jsonb, ${error}, ${at}::timestamptz, ${at}::timestamptz, 'cron')`);
    return id;
  };

  it("lists every run of the period with its reason, including runs with nothing due that leave no sync record", async () => {
    const idle = await flowRun("2027-06-15T03:00:00Z", "succeeded", "nothing_due", { topics: 0, sources: {}, notes: { x: "Not due until 2027-06-15 06:00 UTC (its interval in Topic discovery)." }, valid_waiting: 2 });
    const found = await flowRun("2027-06-15T02:00:00Z", "succeeded", "topics_found", { topics: 3, created: 2, pending_validation: 2 });
    const broke = await flowRun("2027-06-15T01:00:00Z", "failed", null, {}, "PoolTimeout: couldn't get a connection after 30.00 sec");
    await flowRun("2027-06-01T01:00:00Z", "succeeded", "nothing_due", {}); // outside the period
    await flowRun("2027-06-15T03:05:00Z", "succeeded", "scheduled", { scheduled: 2 }, null, "schedule_topic_flow");
    await discovery.discoveryFinish(
      { runId: found, status: "succeeded", topics: 3, created: 2, updated: 1, sources: { news: { status: "succeeded", found: 3 } }, funnel: { raw: 3, seenBefore: 1, created: 2 } },
      new Date("2027-06-15T02:00:10Z"),
    );
    const saved = await discovery.saveCandidates({ runId: found, candidates: [{ title: "Kubernetes 1.36 deprecates in-tree volume plugins", sources: [{ kind: "news", ref: "c1" }], signals: {} }, { title: "Terraform state locking with DynamoDB", sources: [{ kind: "news", ref: "c2" }], signals: {} }] });
    await db.execute(sql`update seo_topic_candidates set validation_status = 'valid' where id = ${saved.createdIds[0]!}`);

    const a = await discoveryActivity({ from: new Date("2027-06-14T04:30:00Z"), to: NOW, now: NOW }, db);
    expect(a.executions.map((e) => e.runId)).toEqual([idle, found, broke]);
    const [i, f, b] = a.executions;
    expect(i).toMatchObject({ kind: "skipped", validWaiting: 2, nextRunAt: null, notes: { x: expect.stringMatching(/Not due/) } });
    expect(i!.explanation).toMatch(/^No source was due/);
    expect(f).toMatchObject({ kind: "succeeded", pendingValidation: 2, nextRunAt: i!.at, counts: { received: 3, accepted: 2, merged: 1, scheduled: 0 }, sources: { news: { status: "succeeded", found: 3 } } });
    expect(f!.explanation).toBe("Added 2 new topics of 3 candidates. Now: 1 valid and waiting for a date, 1 not validated yet.");
    expect(b).toMatchObject({ kind: "failed", error: expect.stringMatching(/PoolTimeout/) });
    expect(a.totals).toMatchObject({ executions: 3, succeeded: 1, failed: 1, skipped: 1, raw: 3, created: 2, valid: 1, scheduledInPeriod: 2, backlogNow: 1 });
    expect(a.next).toMatchObject({ enabled: false, at: null, dueNow: false }); // discovery is off by default
  });

  it("lists a sync record whose run is not in the flow runs table from the record alone", async () => {
    await db.execute(sql`insert into seo_sync_jobs (job_type, trigger, status, started_at, finished_at, rows_written, api_requests, correlation_id, detail)
      values ('editorial_discovery', 'schedule', 'partial', '2027-06-15T02:00:00Z', '2027-06-15T02:00:00Z', 0, 0, 'legacy-1', ${JSON.stringify({ sources: { x: { status: "failed", found: 0, error: "x_quota" } } })}::jsonb)`);
    const a = await discoveryActivity({ from: new Date("2027-06-14T04:30:00Z"), to: NOW, now: NOW }, db);
    expect(a.executions).toHaveLength(1);
    expect(a.executions[0]).toMatchObject({ runId: "legacy-1", kind: "succeeded", syncStatus: "partial", sources: { x: { status: "failed", error: "x_quota" } } });
  });
});

describe("discovery run ledger (pure, Phase 04)", () => {
  const ledger = makeLedger();
  function makeLedger(): import("@/lib/editorial/discovery-ledger").DiscoveryLedger {
    return {
      forced: false,
      sourcesEnabled: ["dataforseo", "news"],
      sourcesDue: ["dataforseo", "news"],
      sourcesAsked: ["dataforseo", "news"],
      sourcesSkipped: { x: "No X bearer token." },
      costUsd: 0.0102,
      costs: { dataforseo: 0.0102 },
      failures: {},
      errors: [],
      unaccounted: 2,
      news: { fetched: 40, new: 3, notModified: 5, skippedInterval: 0, sourceErrors: 11, robotsBlocked: 11 },
    };
  }

  it("reads the first readable ledger, ignores broken ones, and explains it in one sentence each", async () => {
    const { ledgerOf, ledgerSentence } = await import("@/lib/editorial/discovery-ledger");
    expect(ledgerOf(null, { ledger: { forced: "yes" } }, { ledger })).toEqual(ledger);
    expect(ledgerOf(undefined, {})).toBeNull();
    expect(ledgerSentence(ledger)).toBe("Content sources: 40 items read, 3 new, 5 feeds unchanged, 11 feeds refused by robots.txt. Provider cost $0.01. 2 candidates with no recorded outcome (unaccounted).");
    expect(ledgerSentence({ ...ledger, news: undefined, costUsd: null, unaccounted: 0 })).toBe("");
  });

  it("adds the ledger to the run's explanation, and leaves a running run's explanation alone", () => {
    const e = exec({ funnel: funnel({ raw: 7, seenBefore: 5, exactDuplicates: 2 }), ledger });
    expect(policy.explainRun(e)).toBe(
      "No new topic: all 7 candidates were dropped (5 seen before, 2 exact duplicates). Content sources: 40 items read, 3 new, 5 feeds unchanged, 11 feeds refused by robots.txt. Provider cost $0.01. 2 candidates with no recorded outcome (unaccounted).",
    );
    expect(policy.explainRun(exec({ funnel: funnel({ raw: 7, seenBefore: 7 }) }))).toBe("No new topic: all 7 candidates were dropped (7 seen before).");
  });
});

describe("Run now and provider restrictions (pure, Phase 04)", () => {
  const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
  const state = (failures: number, lastError: string | null, attemptMinAgo: number) => ({ next_due_at: null, consecutive_failures: failures, last_status: failures ? "failed" : "succeeded", last_attempt_at: ago(attemptMinAgo), last_error: lastError });

  it("holds a source whose provider asked to wait until its back-off ends, and nothing else", () => {
    expect(discovery.providerRestriction(state(3, "x_rate_limited: 429 Too Many Requests", 1), NOW)).toMatch(/^Its provider asked to wait \(last: x_rate_limited: 429 Too Many Requests\); not asked until 2027-06-15 04:33 UTC, also on Run now\.$/);
    expect(discovery.providerRestriction(state(3, "DataForSEO 40200: monthly budget reached", 2), NOW)).toMatch(/budget/);
    expect(discovery.providerRestriction(state(3, "x_rate_limited", 5), NOW)).toBeNull(); // the 4-minute back-off is over
    expect(discovery.providerRestriction(state(3, "connection reset", 1), NOW)).toBeNull(); // an ordinary failure is retried on Run now
    expect(discovery.providerRestriction(state(0, null, 1), NOW)).toBeNull();
    expect(discovery.providerRestriction(undefined, NOW)).toBeNull();
  });
});
