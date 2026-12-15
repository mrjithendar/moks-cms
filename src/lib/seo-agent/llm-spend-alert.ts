import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { siteUrl } from "@/config/site";
import { log } from "../log";
import { settingsHref } from "../settings-areas";
import type { AgentLlmStatus } from "./client";

/**
 * LiteLLM spend alert (D-345). LiteLLM holds and enforces every model budget (D-110): when its team or a key reaches its
 * maximum, every model call fails (research, writing, validation, images). Nothing told anyone before that happened:
 * the admin's banner shows only to someone on an admin page, and no Prometheus rule was applied (Phase 01 G-AI-1,
 * G-OBS-2). This check reads the budgets the agent reports (GET /llm-status, read only: it never changes a budget,
 * its maximum or its reset) and emails the editorial alert recipients (seo-intel/notify.ts sendSeoAlert) when spend
 * crosses a threshold.
 *
 * - One replica checks per round: the round is claimed by a conditional update of its `setting` row.
 * - Each budget (the team, and each key that has a maximum) is alerted once per threshold, at the highest threshold it
 *   has crossed. When its spend falls back below a threshold (a reset, or a raised maximum) that threshold is armed
 *   again.
 * - A failed email leaves the threshold unsent, so the next round tries again.
 * - The last reading is kept in the row, so the metrics scrape exports it from the database (moks_llm_budget_*).
 */

export const LLM_SPEND_ALERT_KEY = "llm_spend_alert";
/** Minutes between two checks (each asks the agent, which asks LiteLLM). */
export const LLM_SPEND_CHECK_MINUTES = 15;
/**
 * Default thresholds, as fractions of a maximum. 0.8 first, so a budget already past it (as in production on
 * 2026-12-15, at 84.5%) is reported on the first check; then 0.9 and 0.95 leave time to act, and 1 says it is spent.
 */
export const DEFAULT_LLM_SPEND_THRESHOLDS = [0.8, 0.9, 0.95, 1] as const;

export type LlmBudgetReading = { scope: string; name: string; spendUsd: number; maxUsd: number; ratio: number; duration: string | null; resetAt: string | null };
export type LlmSpendState = { checkedAt?: string; budgets?: LlmBudgetReading[]; sent?: Record<string, number> };

/** LLM_SPEND_ALERT_THRESHOLDS: comma-separated fractions in (0, 1.5], e.g. "0.8,0.9,0.95,1". Anything unreadable: the defaults. */
export function spendThresholds(env: Record<string, string | undefined> = process.env): number[] {
  const raw = env.LLM_SPEND_ALERT_THRESHOLDS?.trim();
  if (!raw) return [...DEFAULT_LLM_SPEND_THRESHOLDS];
  const parsed = raw.split(",").map((s) => Number(s.trim()));
  if (!parsed.length || parsed.some((n) => !Number.isFinite(n) || n <= 0 || n > 1.5)) return [...DEFAULT_LLM_SPEND_THRESHOLDS];
  return [...new Set(parsed)].sort((a, b) => a - b);
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** The budgets with a maximum that LiteLLM reported: the team first, then each key. Budgets without a spend reading are left out. */
export function budgetReadings(status: AgentLlmStatus): LlmBudgetReading[] {
  const out: LlmBudgetReading[] = [];
  const add = (scope: string, name: string, spend: unknown, max: unknown, duration: string | null, resetAt: string | null) => {
    const s = num(spend);
    const m = num(max);
    if (s === null || m === null || m <= 0) return;
    out.push({ scope, name, spendUsd: s, maxUsd: m, ratio: s / m, duration, resetAt });
  };
  const t = status.team;
  if (t) add("team", t.alias ?? "team", t.spend_usd, t.max_budget_usd, t.budget_duration, t.budget_reset_at);
  for (const k of status.keys ?? []) add(`key:${k.caller}`, k.alias ?? k.caller, k.spend_usd, k.max_budget_usd, k.budget_duration, k.budget_reset_at);
  return out;
}

/** The highest threshold at or below this ratio (0: none crossed). */
export function crossedThreshold(ratio: number, thresholds: number[]): number {
  let crossed = 0;
  for (const t of thresholds) if (ratio >= t) crossed = t;
  return crossed;
}

const usd = (n: number) => `$${n.toFixed(2)}`;
const pct = (r: number) => `${Math.round(r * 1000) / 10}%`;

export function alertMessage(b: LlmBudgetReading, threshold: number, opts: { base?: string; thresholds?: number[] } = {}): { subject: string; text: string } {
  const what = b.scope === "team" ? `LiteLLM team "${b.name}"` : `LiteLLM key "${b.name}"`;
  const spent = b.ratio >= 1;
  const subject = spent ? `LLM budget spent: ${what} at ${pct(b.ratio)} of ${usd(b.maxUsd)}` : `LLM spend: ${what} passed ${pct(threshold)} of its ${usd(b.maxUsd)} budget`;
  const left = Math.max(0, b.maxUsd - b.spendUsd);
  const period = b.duration ? `It resets every ${b.duration}${b.resetAt ? ` (next: ${b.resetAt})` : ""}.` : "It has no reset period, so it does not refill by itself.";
  const text = [
    `${what} has spent ${usd(b.spendUsd)} of its ${usd(b.maxUsd)} maximum (${pct(b.ratio)}); ${usd(left)} is left.`,
    period,
    "",
    spent
      ? "LiteLLM now refuses model calls for this budget: research, writing, validation and image runs fail until the budget is raised or reset."
      : "When it reaches the maximum, LiteLLM refuses every model call for this budget: research, writing, validation and image runs fail.",
    "",
    "The budget is changed in LiteLLM's own admin; this site only reads it.",
    `Budgets and spend: ${opts.base ?? ""}${settingsHref("llm")}`,
    `One email per threshold (${(opts.thresholds ?? spendThresholds()).map(pct).join(", ")}); a threshold is armed again when spend falls below it.`,
  ].join("\n");
  return { subject, text };
}

type Deps = {
  db?: Db;
  load?: () => Promise<AgentLlmStatus>;
  send?: (subject: string, text: string) => Promise<boolean>;
  env?: Record<string, string | undefined>;
};

/** Claim this round: the row is created on the first check, and later only a replica past the interval gets it. */
async function claimRound(db: Db, everyMinutes: number): Promise<LlmSpendState | null> {
  const rows = rowsOf<{ value: LlmSpendState }>(
    await db.execute(sql`
      insert into setting (key, value, updated_at) values (${LLM_SPEND_ALERT_KEY}, '{}'::jsonb, now())
      on conflict (key) do update set updated_at = now()
      where setting.updated_at < now() - make_interval(mins => ${everyMinutes})
      returning value`),
  );
  return rows[0] ? (rows[0].value ?? {}) : null;
}

/**
 * One round of the spend check (from the worker's editorial tick). Returns null when another replica checked within
 * the interval; otherwise what it read and sent.
 */
export async function llmSpendAlertTick(now = new Date(), deps: Deps = {}): Promise<{ budgets: LlmBudgetReading[]; sent: string[] } | null> {
  const db = deps.db ?? (await getDb());
  const state = await claimRound(db, LLM_SPEND_CHECK_MINUTES);
  if (!state) return null;
  let status: AgentLlmStatus;
  try {
    status = await (deps.load ?? (async () => (await import("./client")).getLlmStatus()))();
  } catch (err) {
    log.warn("LLM spend not checked: the agent did not report LiteLLM's budgets", { operation: "llm_spend_alert", err });
    return { budgets: state.budgets ?? [], sent: [] };
  }
  const thresholds = spendThresholds(deps.env);
  const budgets = budgetReadings(status);
  const prev = state.sent ?? {};
  const next: Record<string, number> = {};
  const sentNow: string[] = [];
  const send = deps.send ?? (async (subject: string, text: string) => (await import("../seo-intel/notify")).sendSeoAlert(subject, text));
  for (const b of budgets) {
    const crossed = crossedThreshold(b.ratio, thresholds);
    const before = prev[b.scope] ?? 0;
    next[b.scope] = crossed;
    if (crossed <= before) continue; // already sent (or spend went down: the lower thresholds are armed again)
    const msg = alertMessage(b, crossed, { base: siteUrl(), thresholds });
    const ok = await send(msg.subject, msg.text).catch((err) => {
      log.warn("LLM spend alert not sent", { operation: "llm_spend_alert", err });
      return false;
    });
    if (ok) sentNow.push(b.scope);
    else next[b.scope] = before; // try again next round
    log.info("LLM spend threshold crossed", { operation: "llm_spend_alert", outcome: ok ? "sent" : "not_sent", scope: b.scope, ratio: Math.round(b.ratio * 1000) / 1000, threshold: crossed });
  }
  const value: LlmSpendState = { checkedAt: now.toISOString(), budgets, sent: next };
  await db.execute(sql`update setting set value = ${JSON.stringify(value)}::jsonb, updated_at = now() where key = ${LLM_SPEND_ALERT_KEY}`);
  return { budgets, sent: sentNow };
}

/** The last reading, for the metrics scrape (null: never checked). */
export async function lastLlmSpendReading(db: Db): Promise<LlmSpendState | null> {
  const rows = rowsOf<{ value: LlmSpendState }>(await db.execute(sql`select value from setting where key = ${LLM_SPEND_ALERT_KEY}`));
  return rows[0]?.value ?? null;
}
