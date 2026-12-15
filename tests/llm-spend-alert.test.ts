import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { rowsOf } from "@/db/rows";
import type { AgentLlmStatus } from "@/lib/seo-agent/client";
import {
  alertMessage,
  budgetReadings,
  crossedThreshold,
  DEFAULT_LLM_SPEND_THRESHOLDS,
  lastLlmSpendReading,
  LLM_SPEND_ALERT_KEY,
  llmSpendAlertTick,
  spendThresholds,
} from "@/lib/seo-agent/llm-spend-alert";
import { freshDb } from "./db-helpers";

type Db = Awaited<ReturnType<typeof freshDb>>;

const team = (spend: number, max: number | null = 100) =>
  ({ team: { alias: "jithendar", spend_usd: spend, max_budget_usd: max, budget_duration: null, budget_reset_at: null, models: [] }, keys: [] }) as unknown as AgentLlmStatus;

/** Move the last check back past the 15-minute interval, as if the next round had come. */
const nextRound = async (db: Db) => db.execute(sql`update setting set updated_at = now() - interval '16 minutes' where key = ${LLM_SPEND_ALERT_KEY}`);

function recorder(ok = true) {
  const sent: { subject: string; text: string }[] = [];
  return { sent, send: async (subject: string, text: string) => (sent.push({ subject, text }), ok) };
}

describe("thresholds", () => {
  it("defaults to 80, 90, 95 and 100 percent, and reads LLM_SPEND_ALERT_THRESHOLDS", () => {
    expect(spendThresholds({})).toEqual([...DEFAULT_LLM_SPEND_THRESHOLDS]);
    expect(spendThresholds({ LLM_SPEND_ALERT_THRESHOLDS: "1, 0.5,0.75" })).toEqual([0.5, 0.75, 1]);
    expect(spendThresholds({ LLM_SPEND_ALERT_THRESHOLDS: "0.5,abc" })).toEqual([...DEFAULT_LLM_SPEND_THRESHOLDS]);
    expect(spendThresholds({ LLM_SPEND_ALERT_THRESHOLDS: "0,1" })).toEqual([...DEFAULT_LLM_SPEND_THRESHOLDS]);
  });

  it("picks the highest threshold crossed", () => {
    const t = [...DEFAULT_LLM_SPEND_THRESHOLDS];
    expect(crossedThreshold(0.79, t)).toBe(0);
    expect(crossedThreshold(0.845, t)).toBe(0.8);
    expect(crossedThreshold(0.96, t)).toBe(0.95);
    expect(crossedThreshold(1.2, t)).toBe(1);
  });
});

describe("budgetReadings", () => {
  it("keeps the team and the keys that have a maximum and a spend reading", () => {
    const status = {
      team: { alias: "t", spend_usd: 84.51, max_budget_usd: 100, budget_duration: null, budget_reset_at: null, models: [] },
      keys: [
        { caller: "agent", alias: "jithendar-agent", spend_usd: 70.98, max_budget_usd: null, budget_duration: null, budget_reset_at: null },
        { caller: "ask", alias: "ask", spend_usd: 4, max_budget_usd: 5, budget_duration: "30d", budget_reset_at: "2027-01-01T00:00:00Z" },
        { caller: "ask", alias: "broken", spend_usd: null, max_budget_usd: 5, budget_duration: null, budget_reset_at: null },
      ],
    } as unknown as AgentLlmStatus;
    const r = budgetReadings(status);
    expect(r.map((b) => b.scope)).toEqual(["team", "key:ask"]);
    expect(r[0]?.ratio).toBeCloseTo(0.8451);
    expect(r[1]).toMatchObject({ maxUsd: 5, duration: "30d" });
  });

  it("has nothing to check when LiteLLM reports no maximum", () => {
    expect(budgetReadings(team(50, null))).toEqual([]);
    expect(budgetReadings({ team: null, keys: [] } as unknown as AgentLlmStatus)).toEqual([]);
  });
});

describe("alertMessage", () => {
  it("says what was spent, what happens at the maximum, and that the budget is changed in LiteLLM", () => {
    const b = budgetReadings(team(84.51))[0]!;
    const m = alertMessage(b, 0.8, { base: "https://cms.example", thresholds: [0.8, 1] });
    expect(m.subject).toBe('LLM spend: LiteLLM team "jithendar" passed 80% of its $100.00 budget');
    expect(m.text).toContain("$84.51 of its $100.00 maximum (84.5%); $15.49 is left.");
    expect(m.text).toContain("no reset period");
    expect(m.text).toContain("this site only reads it");
    expect(m.text).toMatch(/Budgets and spend: https:\/\/cms\.example\/admin\//);
  });

  it("says the budget is spent at 100%", () => {
    const b = budgetReadings(team(101))[0]!;
    expect(alertMessage(b, 1).subject).toMatch(/^LLM budget spent: /);
    expect(alertMessage(b, 1).text).toContain("LiteLLM now refuses model calls");
  });
});

describe("llmSpendAlertTick", () => {
  it("emails on the first check when spend is already past 80%, then not again for the same threshold", async () => {
    const db = await freshDb();
    const r = recorder();
    const out = await llmSpendAlertTick(new Date(), { db, load: async () => team(84.51), send: r.send, env: {} });
    expect(out?.sent).toEqual(["team"]);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.subject).toContain("passed 80%");

    await nextRound(db);
    expect((await llmSpendAlertTick(new Date(), { db, load: async () => team(86), send: r.send, env: {} }))?.sent).toEqual([]);
    expect(r.sent).toHaveLength(1);

    await nextRound(db);
    expect((await llmSpendAlertTick(new Date(), { db, load: async () => team(91), send: r.send, env: {} }))?.sent).toEqual(["team"]);
    expect(r.sent[1]?.subject).toContain("passed 90%");
  });

  it("checks once per interval across replicas", async () => {
    const db = await freshDb();
    const r = recorder();
    let loads = 0;
    const load = async () => (loads++, team(10));
    expect(await llmSpendAlertTick(new Date(), { db, load, send: r.send, env: {} })).not.toBeNull();
    expect(await llmSpendAlertTick(new Date(), { db, load, send: r.send, env: {} })).toBeNull();
    expect(loads).toBe(1);
  });

  it("jumps straight to the highest threshold crossed, with one email", async () => {
    const db = await freshDb();
    const r = recorder();
    await llmSpendAlertTick(new Date(), { db, load: async () => team(100.2), send: r.send, env: {} });
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]?.subject).toMatch(/^LLM budget spent/);
  });

  it("tries a failed email again on the next round", async () => {
    const db = await freshDb();
    const failing = recorder(false);
    expect((await llmSpendAlertTick(new Date(), { db, load: async () => team(85), send: failing.send, env: {} }))?.sent).toEqual([]);
    const throwing = async () => {
      throw new Error("mail down");
    };
    await nextRound(db);
    expect((await llmSpendAlertTick(new Date(), { db, load: async () => team(85), send: throwing, env: {} }))?.sent).toEqual([]);
    const ok = recorder();
    await nextRound(db);
    expect((await llmSpendAlertTick(new Date(), { db, load: async () => team(85), send: ok.send, env: {} }))?.sent).toEqual(["team"]);
  });

  it("arms the thresholds again when spend falls (a reset or a higher maximum)", async () => {
    const db = await freshDb();
    const r = recorder();
    await llmSpendAlertTick(new Date(), { db, load: async () => team(92), send: r.send, env: {} });
    await nextRound(db);
    await llmSpendAlertTick(new Date(), { db, load: async () => team(5), send: r.send, env: {} });
    await nextRound(db);
    await llmSpendAlertTick(new Date(), { db, load: async () => team(81), send: r.send, env: {} });
    expect(r.sent.map((m) => m.subject)).toEqual([expect.stringContaining("passed 90%"), expect.stringContaining("passed 80%")]);
  });

  it("sends nothing and keeps the last reading when the agent cannot report the budgets", async () => {
    const db = await freshDb();
    const r = recorder();
    await llmSpendAlertTick(new Date("2026-12-15T20:00:00Z"), { db, load: async () => team(50), send: r.send, env: {} });
    await nextRound(db);
    const out = await llmSpendAlertTick(new Date(), {
      db,
      load: async () => {
        throw new Error("agent down");
      },
      send: r.send,
      env: {},
    });
    expect(out?.sent).toEqual([]);
    expect(r.sent).toHaveLength(0);
    const last = await lastLlmSpendReading(db);
    expect(last?.checkedAt).toBe("2026-12-15T20:00:00.000Z");
    expect(last?.budgets?.[0]).toMatchObject({ scope: "team", spendUsd: 50, maxUsd: 100 });
  });

  it("stores only budget figures in its setting row", async () => {
    const db = await freshDb();
    await llmSpendAlertTick(new Date(), { db, load: async () => team(84.51), send: recorder().send, env: {} });
    const [row] = rowsOf<{ value: Record<string, unknown> }>(await db.execute(sql`select value from setting where key = ${LLM_SPEND_ALERT_KEY}`));
    expect(Object.keys(row?.value ?? {}).sort()).toEqual(["budgets", "checkedAt", "sent"]);
    expect(row?.value.sent).toEqual({ team: 0.8 });
  });
});
