import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [] }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const costs = await import("@/lib/editorial/costs");

let db: Db;
beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
});
afterEach(() => setDbForTests(undefined));

const one = async <T>(q: ReturnType<typeof sql>) => rowsOf<T>(await db.execute(q))[0]!;

/** A Calendar item with a published post, one topic candidate and one draft (the lineage an article has). */
async function article(slug: string) {
  const [p] = await db
    .insert(schema.post)
    .values({ collection: "blog", slug, title: slug, description: "d".repeat(60), category: "kubernetes", tags: ["kubernetes"], contentType: "tutorial", authorId: "admin", body: "body", status: "published", publishedAt: new Date("2026-12-01T00:00:00Z") })
    .returning();
  const c = await one<{ id: string }>(sql`insert into seo_editorial_calendar (fingerprint, title, status, kind, post_id) values (${`t:${slug}`}, ${`Item ${slug}`}, 'published', 'editorial_idea', ${p!.id}) returning id`);
  const t = await one<{ id: string }>(sql`insert into seo_topic_candidates (fingerprint, title, calendar_id) values (${`f:${slug}`}, ${`Topic ${slug}`}, ${c.id}) returning id`);
  const d = await one<{ id: string }>(sql`insert into seo_drafts (article_id, collection, kind, status, base_version, base_snapshot, calendar_id) values (${p!.id}, 'blog', 'new_article', 'published', 1, '{}'::jsonb, ${c.id}) returning id`);
  return { calendarId: c.id, postId: p!.id, topicId: t.id, draftId: d.id };
}

type RunOpts = { flow?: string; status?: string; cost?: number; attempts?: unknown[]; calendarIds?: string[]; topicIds?: string[]; articleIds?: string[]; draftId?: string | null; parent?: string | null; at?: string };
async function run(o: RunOpts): Promise<string> {
  const arr = (xs?: string[]) => `{${(xs ?? []).join(",")}}`;
  const r = await one<{ run_id: string }>(sql`
    insert into seo_flow_runs (run_id, flow_name, target_id, status, cost_usd, attempts, calendar_ids, topic_ids, article_ids, draft_id, parent_run_id, started_at, triggered_by)
    values (gen_random_uuid(), ${o.flow ?? "draft_article_flow"}, gen_random_uuid()::text, ${o.status ?? "succeeded"}, ${o.cost ?? 0}, ${JSON.stringify(o.attempts ?? [])}::jsonb,
      ${arr(o.calendarIds)}::text[], ${arr(o.topicIds)}::text[], ${arr(o.articleIds)}::text[], ${o.draftId ?? null}::uuid, ${o.parent ?? null}::uuid, ${o.at ?? "2026-12-10T00:00:00Z"}::timestamptz, 'manual')
    returning run_id::text as run_id`);
  return r.run_id;
}
async function call(o: { runId?: string | null; draftId?: string | null; model?: string; agent?: string | null; purpose?: string; cost: number; at?: string }) {
  await db.execute(sql`insert into seo_llm_usage (provider, model, purpose, prompt_version, cost_usd, outcome, run_id, agent, draft_id, at)
    values ('litellm', ${o.model ?? "cms-claude-sonnet"}, ${o.purpose ?? "crew"}, 'v1', ${o.cost}, 'ok', ${o.runId ?? null}, ${o.agent ?? null}, ${o.draftId ?? null}::uuid, ${o.at ?? "2026-12-10T00:00:00Z"}::timestamptz)`);
}

describe("article cost over its whole lineage (KAN-159, D-394)", () => {
  it("adds every run's calls, failed runs, retried attempts, topic, draft and child runs, and Lab research", async () => {
    const a = await article("a");
    const other = await article("b");
    // Drafting: retried once (the failed first attempt cost 0.30), the ledger booked both attempts' calls.
    const draft = await run({ calendarIds: [a.calendarId], cost: 0.5, attempts: [{ attempt: 1, status: "failed", cost_usd: 0.3 }] });
    await call({ runId: draft, model: "cms-claude-sonnet", agent: "writer", cost: 0.6 });
    await call({ runId: draft, model: "cms-claude-haiku", agent: "editor", cost: 0.2 });
    // A validation run on the topic that failed: its calls are waste.
    const failed = await run({ flow: "validate_topic_flow", status: "failed", topicIds: [a.topicId], cost: 0.05 });
    await call({ runId: failed, model: "cms-claude-haiku", agent: "validator", cost: 0.07 });
    // Research started by the drafting run (no ids of its own), with Lab research booked by the agent.
    const child = await run({ flow: "content_research_flow", parent: draft, cost: 0.4 });
    await call({ runId: child, model: "lab-research", agent: "lab_research", purpose: "lab_research", cost: 0.4 });
    // A refresh linked only by the draft, recorded with no ledger rows (older run): its recorded cost still counts.
    await run({ flow: "refresh_article_flow", draftId: a.draftId, cost: 0.11 });
    // A call booked to the draft outside any run.
    await call({ draftId: a.draftId, cost: 0.02 });
    // Not in the lineage: another item's run, and a site-wide run.
    await run({ calendarIds: [other.calendarId], cost: 9 });
    await run({ flow: "site_audit_flow", cost: 5 });

    const c = await costs.itemCost(a.calendarId, db);
    // draft max(0.5+0.3, 0.8)=0.8; failed max(0.05, 0.07)=0.07; child 0.4; refresh 0.11; direct 0.02.
    expect(c.runs).toBe(4);
    expect(c.runsUsd).toBeCloseTo(1.38, 6);
    expect(c.directUsd).toBeCloseTo(0.02, 6);
    expect(c.totalUsd).toBeCloseTo(1.4, 6);
    // Waste: the failed run's 0.07 and the drafting run's failed first attempt 0.30.
    expect(c.failedUsd).toBeCloseTo(0.37, 6);
    expect(c.failedRuns).toBe(1);
    expect(c.unledgeredUsd).toBeCloseTo(0.11, 6);
    expect(c.byFlow[0]).toEqual({ key: "draft_article_flow", usd: 0.8, count: 1 });
    expect(c.byModel.map((m) => m.key)).toEqual(["cms-claude-sonnet", "lab-research", "cms-claude-haiku"]);
    expect(c.byAgent.find((g) => g.key === "lab_research")).toEqual({ key: "lab_research", usd: 0.4, count: 1 });
    expect(c.recent.find((r) => r.runId === child)).toMatchObject({ child: true, costUsd: 0.4 });

  });

  it("equals the sum of its runs' booked calls, failed ones included, when every run booked its calls", async () => {
    const a = await article("e");
    const ok = await run({ calendarIds: [a.calendarId], cost: 0.3 });
    const bad = await run({ status: "failed", topicIds: [a.topicId], cost: 0.1 });
    const kid = await run({ parent: bad, cost: 0.05 });
    for (const [id, usd] of [[ok, 0.2], [ok, 0.1], [bad, 0.1], [kid, 0.05]] as const) await call({ runId: id, cost: usd });
    const ledger = await one<{ usd: number }>(sql`select sum(cost_usd)::float8 as usd from seo_llm_usage where run_id in (${ok}, ${bad}, ${kid})`);
    const c = await costs.itemCost(a.calendarId, db);
    expect(c.totalUsd).toBeCloseTo(ledger.usd, 6);
    expect(c.unledgeredUsd).toBe(0);
    expect(c.failedUsd).toBeCloseTo(0.1, 6);
  });

  it("shows in the Calendar item's AI cost section: total, failed work, each run, nothing to press", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { ItemCostDetails } = await import("@/components/editorial/workspace/CostParts");
    const a = await article("f");
    await run({ calendarIds: [a.calendarId], cost: 0.5, attempts: [{ cost_usd: 0.25 }] });
    await run({ status: "failed", topicIds: [a.topicId], cost: 0.004 });
    const html = renderToStaticMarkup(ItemCostDetails({ cost: await costs.itemCost(a.calendarId, db), tz: "UTC" }));
    expect(html).toContain("$0.75");
    expect(html).toContain("over 2 runs");
    expect(html).toContain("1 failed run and retried attempts");
    expect(html).toContain("$0.0040"); // a fraction of a cent never reads as free
    expect(html).toContain("(incl. $0.25 on earlier attempts)");
    expect(html).not.toMatch(/<button|<form/);
  });

  it("is zero, not an error, for an item with no runs", async () => {
    const a = await article("c");
    expect(await costs.itemCost(a.calendarId, db)).toMatchObject({ totalUsd: 0, runs: 0, byFlow: [], byModel: [] });
  });
});

describe("cost overview for the Results page", () => {
  it("splits the period by flow, model and agent, counts runs with no Calendar id as unattributed and calls outside runs separately", async () => {
    const a = await article("d");
    const linked = await run({ calendarIds: [a.calendarId], cost: 1, attempts: [{ cost_usd: 0.25 }] });
    await call({ runId: linked, model: "m1", agent: "writer", cost: 1.25 });
    const lonely = await run({ flow: "find_content_topics_flow", status: "timed_out", cost: 0.5 }); // no calendar id
    await call({ runId: lonely, model: "m2", cost: 0.5 });
    await run({ flow: "content_research_flow", parent: linked, cost: 0.2 }); // child of a linked run: attributed
    await call({ runId: "news-run-1", model: "m2", purpose: "news", cost: 0.3 }); // a news run, not a flow run
    await run({ flow: "old_flow", cost: 7, at: "2026-01-01T00:00:00Z" }); // outside the period

    const o = await costs.costOverview({ days: 30, now: new Date("2026-12-16T00:00:00Z") }, db);
    expect(o.runs).toBe(3);
    expect(o.totalUsd).toBeCloseTo(1.95, 6);
    expect(o.failedUsd).toBeCloseTo(0.75, 6); // the timed-out run plus the retried attempt
    expect(o.failedRuns).toBe(1);
    expect(o.unattributedRuns).toBe(1);
    expect(o.unattributedUsd).toBeCloseTo(0.5, 6);
    expect(o.outsideRunsUsd).toBeCloseTo(0.3, 6);
    expect(o.outsideRunsCalls).toBe(1);
    expect(o.byFlow.map((f) => f.key)).toEqual(["draft_article_flow", "find_content_topics_flow", "content_research_flow"]);
    expect(o.byModel).toEqual([{ key: "m1", usd: 1.25, count: 1 }, { key: "m2", usd: 0.8, count: 2 }]);
    expect(o.topItems).toEqual([{ calendarId: a.calendarId, title: "Item d", usd: 1.25, runs: 1 }]);
    expect(o.drift).toBeNull();

    const all = await costs.costOverview({ days: null, now: new Date("2026-12-16T00:00:00Z") }, db);
    expect(all.runs).toBe(4);
    expect(all.unattributedUsd).toBeCloseTo(7.5, 6);
  });
});

describe("daily drift against LiteLLM (read-only)", () => {
  const snap = (at: string, spendUsd: number, resetAt: string | null = "2027-01-01T00:00:00Z", scope = "team") => ({ at, scope, spendUsd, resetAt });

  it("takes the team budget, else the keys added up", () => {
    expect(costs.spendSnapshot(null)).toBeNull();
    expect(costs.spendSnapshot({ checkedAt: "t", budgets: [{ scope: "key:agent", spendUsd: 2, resetAt: null }, { scope: "team", spendUsd: 5, resetAt: null }] })).toMatchObject({ scope: "team", spendUsd: 5 });
    expect(costs.spendSnapshot({ checkedAt: "t", budgets: [{ scope: "key:ask", spendUsd: 1, resetAt: null }, { scope: "key:agent", spendUsd: 2, resetAt: null }] })).toMatchObject({ scope: "key:agent+key:ask", spendUsd: 3 });
  });

  it("reports drift between two readings, and refuses to compare across a reset", () => {
    expect(costs.driftPoint(snap("d1", 10), snap("d2", 14), 3.5)).toMatchObject({ litellmUsd: 4, ledgerUsd: 3.5, driftUsd: 0.5, ratio: 0.875, comparable: true });
    expect(costs.driftPoint(snap("d1", 10), snap("d2", 10), 0)).toMatchObject({ litellmUsd: 0, driftUsd: 0, ratio: null, comparable: true });
    expect(costs.driftPoint(snap("d1", 10), snap("d2", 1, "2027-02-01T00:00:00Z"), 2)).toMatchObject({ comparable: false, reason: "reset" });
    expect(costs.driftPoint(snap("d1", 10, null), snap("d2", 9, null), 2)).toMatchObject({ comparable: false, reason: "spend_decreased" });
    expect(costs.driftPoint(snap("d1", 10), snap("d2", 12, "2027-01-01T00:00:00Z", "key:agent"), 2)).toMatchObject({ comparable: false, reason: "scope_changed" });
  });

  it("stores a baseline on the first round, a point a day later, and never touches the spend check's row", async () => {
    const reading = (at: string, spend: number) =>
      db.execute(sql`insert into setting (key, value, updated_at) values ('llm_spend_alert', ${JSON.stringify({ checkedAt: at, budgets: [{ scope: "team", name: "t", spendUsd: spend, maxUsd: 100, ratio: spend / 100, duration: "30d", resetAt: "2027-01-01T00:00:00Z" }], sent: {} })}::jsonb, now())
        on conflict (key) do update set value = excluded.value`);
    await reading("2026-12-14T00:00:00Z", 10);
    expect(await costs.costDriftTick(new Date("2026-12-14T00:05:00Z"), { db })).toBeUndefined();
    expect(await costs.costDriftTick(new Date("2026-12-14T00:10:00Z"), { db })).toBeNull(); // another replica, same day
    await call({ cost: 1.5, at: "2026-12-14T12:00:00Z" });
    await call({ cost: 9, at: "2026-12-16T00:00:00Z" }); // after the second reading: next window
    await reading("2026-12-15T00:00:00Z", 12);
    await db.execute(sql`update setting set updated_at = now() - interval '25 hours' where key = ${costs.COST_DRIFT_KEY}`);
    const p = await costs.costDriftTick(new Date("2026-12-15T00:05:00Z"), { db });
    expect(p).toMatchObject({ from: "2026-12-14T00:00:00Z", to: "2026-12-15T00:00:00Z", litellmUsd: 2, ledgerUsd: 1.5, driftUsd: 0.5, comparable: true });
    expect((await costs.lastCostDrift(db))!.points).toHaveLength(1);
    const spend = await one<{ value: { budgets: { spendUsd: number }[] } }>(sql`select value from setting where key = 'llm_spend_alert'`);
    expect(spend.value.budgets[0]!.spendUsd).toBe(12);
    const o = await costs.costOverview({ days: 30, now: new Date("2026-12-16T00:00:00Z") }, db);
    expect(o.drift).toMatchObject({ driftUsd: 0.5 });
    // Observability: the daily drift is a metric.
    setDbForTests(db);
    const text = await (await import("@/lib/metrics")).renderMetrics();
    expect(text).toContain('moks_llm_cost_drift_usd{scope="team"} 0.5');
    expect(text).toContain('moks_llm_cost_drift_comparable{scope="team"} 1');
  });
});

describe("migration 0117 (KAN-159)", () => {
  it("adds the two lineage indexes, and its rollback drops them", async () => {
    const names = async () =>
      rowsOf<{ indexname: string }>(await db.execute(sql`select indexname from pg_indexes where indexname in ('seo_flow_runs_parent_run', 'seo_drafts_calendar_idx') order by 1`)).map((r) => r.indexname);
    expect(await names()).toEqual(["seo_drafts_calendar_idx", "seo_flow_runs_parent_run"]);
    const down = readFileSync(path.resolve(import.meta.dirname, "../src/db/rollback/0117_cost_attribution_indexes.down.sql"), "utf8").split("--> statement-breakpoint").map((x) => x.trim()).filter(Boolean);
    for (const stmt of down) await db.execute(sql.raw(stmt));
    expect(await names()).toEqual([]);
  });
});
