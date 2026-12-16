import { z } from "zod";

/**
 * KAN-166 / D-387: capacity-aware scheduling, with no server dependencies so the settings form and the Calendar can use
 * it. schedule_topic_flow used to schedule up to its static per-run cap whatever was already in flight; now each run's
 * effective cap is
 *
 *   min(the owner's cap, free capacity)
 *
 * where free capacity is the smallest room left by four signals, each read only (nothing here changes a budget, a
 * schedule or a job):
 *   drafts  open drafts (waiting to be written, being researched or written, drafted, waiting for review) against the
 *           owner's limit (Topic ranking → Scheduling → At most open drafts; empty: no limit)
 *   jobs    drafting flow runs queued or running against the owner's limit (empty: no limit)
 *   slots   free publication slots in the next CAPACITY_SLOT_WINDOW_DAYS days under the publishing settings (no limits
 *           set: not a signal)
 *   budget  the tightest LiteLLM budget's money left above a reserve (a share of its maximum), divided by the average
 *           AI cost of an article (KAN-159), less the articles already scheduled and not written yet. No reading, a
 *           stale reading or no maximum: not a signal. Left at or below the reserve: 0.
 * The owner's cap is never raised: "all valid topics" is bounded by these signals only.
 */

/** How far ahead free publication slots are counted. */
export const CAPACITY_SLOT_WINDOW_DAYS = 14;
/** At most this many free slots are counted (a larger number changes no decision: one commit takes at most five). */
export const CAPACITY_SLOT_COUNT_MAX = 100;
/** A budget reading older than this is not used (the D-345 check refreshes it every 15 minutes). */
export const BUDGET_READING_MAX_AGE_MINUTES = 120;
/** The average article cost needs at least this many articles in the window, else the budget signal uses the reserve only. */
export const MIN_ARTICLES_FOR_ESTIMATE = 3;
/** Days of finished work the average article cost is taken from. */
export const COST_ESTIMATE_DAYS = 30;

export const capacitySettingsSchema = z.object({
  /** At most this many open drafts (all stages before publication). null: no limit. */
  maxOpenDrafts: z.union([z.number().int().min(1).max(500), z.null()]),
  /** At most this many drafting flow runs queued or running. null: no limit. */
  maxRunningDrafts: z.union([z.number().int().min(1).max(100), z.null()]),
  /** Money kept back on the tightest LiteLLM budget, as a percentage of its maximum (0 to 90). */
  budgetReservePercent: z.number().int().min(0).max(90),
});
export type CapacitySettings = z.infer<typeof capacitySettingsSchema>;

/**
 * Defaults: no draft or job limit (the owner sets one; production keeps its behaviour), a 10 % budget reserve so
 * scheduling stops before LiteLLM refuses every call.
 */
export const DEFAULT_CAPACITY_SETTINGS: CapacitySettings = { maxOpenDrafts: null, maxRunningDrafts: null, budgetReservePercent: 10 };

/** The owner's capacity settings, or the defaults (older saved settings have none). */
export const capacitySettingsOf = (s: { capacity?: unknown } | null | undefined): CapacitySettings => {
  const p = capacitySettingsSchema.safeParse(s?.capacity);
  return p.success ? p.data : { ...DEFAULT_CAPACITY_SETTINGS };
};

export type CapacitySignal = "owner" | "drafts" | "jobs" | "slots" | "budget";

export type BudgetInput = {
  /** "team" or "key:<caller>", as the D-345 reading names it. */
  scope: string;
  name: string;
  spendUsd: number;
  maxUsd: number;
};

export type CapacityInputs = {
  /** The owner's per-run cap (at most five), or null for "all valid topics". */
  ownerCap: number | null;
  /** Topics this run already scheduled (earlier commit requests). */
  scheduledThisRun: number;
  drafts: { queued: number; research: number; drafting: number; review: number };
  maxOpenDrafts: number | null;
  runningDrafts: number;
  maxRunningDrafts: number | null;
  /** Free publication slots in the window; null: no publishing limit is set (not a signal) or not counted. */
  freeSlots: number | null;
  /** The tightest budget with a maximum; null: no usable reading. */
  budget: BudgetInput | null;
  /** When the budget was read (ISO), and whether it is too old to use. */
  budgetCheckedAt: string | null;
  budgetStale: boolean;
  budgetReservePercent: number;
  /** The average AI cost of one article; null: not enough history. */
  costPerArticleUsd: number | null;
};

export type Capacity = {
  /** Topics this run may still schedule; null: no bound at all ("all valid topics" with no signal). */
  cap: number | null;
  /** Free capacity (the signals without the owner's cap); null: none of them bounds it. */
  free: number | null;
  /** The signal that set `cap` (the owner's cap wins a tie); null with no bound. */
  limitedBy: CapacitySignal | null;
  /** Room per signal (null: not a signal this time). */
  room: Record<CapacitySignal, number | null>;
  /** One sentence for the run summary, the topics left waiting and the Calendar. */
  reason: string;
  inputs: CapacityInputs;
};

const usd = (n: number) => `$${n.toFixed(2)}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The money kept back on a budget. */
export const reserveUsd = (b: BudgetInput, percent: number) => (b.maxUsd * percent) / 100;

/** Room left by the budget: 0 at or below the reserve, else what the rest buys at the average article cost. */
function budgetRoom(i: CapacityInputs): number | null {
  if (!i.budget || i.budgetStale) return null;
  const spendable = i.budget.maxUsd - i.budget.spendUsd - reserveUsd(i.budget, i.budgetReservePercent);
  if (spendable <= 0) return 0;
  if (i.costPerArticleUsd === null || i.costPerArticleUsd <= 0) return null;
  return Math.max(0, Math.floor(spendable / i.costPerArticleUsd) - i.drafts.queued);
}

export const openDrafts = (d: CapacityInputs["drafts"]) => d.queued + d.research + d.drafting + d.review;

/** What a signal says when it sets the cap. */
function sentence(signal: CapacitySignal, i: CapacityInputs, room: number): string {
  switch (signal) {
    case "owner":
      return i.scheduledThisRun > 0 ? `your limit of ${plural(i.ownerCap ?? 0, "topic")} per run (${i.scheduledThisRun} already scheduled in this run)` : `your limit of ${plural(i.ownerCap ?? 0, "topic")} per run`;
    case "drafts": {
      const d = i.drafts;
      const parts = `${d.queued} waiting to be written, ${d.research} being researched or written, ${d.drafting} drafted with images or checks under way, ${d.review} waiting for review`;
      return room <= 0 ? `${plural(openDrafts(d), "draft is", "drafts are")} already open (${parts}), at or over your limit of ${i.maxOpenDrafts}` : `${plural(openDrafts(d), "open draft")} (${parts}) against your limit of ${i.maxOpenDrafts}`;
    }
    case "jobs":
      return room <= 0 ? `${plural(i.runningDrafts, "drafting run is", "drafting runs are")} queued or running, at or over your limit of ${i.maxRunningDrafts}` : `${plural(i.runningDrafts, "drafting run")} queued or running against your limit of ${i.maxRunningDrafts}`;
    case "slots":
      return room <= 0 ? `no publication slot is free in the next ${CAPACITY_SLOT_WINDOW_DAYS} days under your publishing settings` : `${plural(room, "publication slot")} free in the next ${CAPACITY_SLOT_WINDOW_DAYS} days`;
    case "budget": {
      const b = i.budget!;
      const left = b.maxUsd - b.spendUsd;
      const what = b.scope === "team" ? `the LiteLLM team budget "${b.name}"` : `the LiteLLM key budget "${b.name}"`;
      const reserve = reserveUsd(b, i.budgetReservePercent);
      if (left - reserve <= 0) return `${what} has ${usd(Math.max(0, left))} left of ${usd(b.maxUsd)}, at or below the reserve of ${usd(reserve)} (${i.budgetReservePercent}%)`;
      return `${what} has ${usd(left)} left; above the ${usd(reserve)} reserve that pays for about ${plural(room + i.drafts.queued, "article")} at ${usd(i.costPerArticleUsd ?? 0)} each${i.drafts.queued ? `, ${i.drafts.queued} of them already scheduled and not written yet` : ""}`;
    }
  }
}

/**
 * The run's capacity: pure, so every signal is tested in a table. `cap` = min(owner's cap left in this run, free
 * capacity), never below 0 and never above the owner's cap.
 */
export function capacity(i: CapacityInputs): Capacity {
  const room: Record<CapacitySignal, number | null> = {
    owner: i.ownerCap === null ? null : Math.max(0, i.ownerCap - i.scheduledThisRun),
    drafts: i.maxOpenDrafts === null ? null : Math.max(0, i.maxOpenDrafts - openDrafts(i.drafts)),
    jobs: i.maxRunningDrafts === null ? null : Math.max(0, i.maxRunningDrafts - i.runningDrafts),
    slots: i.freeSlots === null ? null : Math.max(0, i.freeSlots),
    budget: budgetRoom(i),
  };
  const order: CapacitySignal[] = ["owner", "drafts", "jobs", "slots", "budget"];
  let limitedBy: CapacitySignal | null = null;
  for (const s of order) {
    const r = room[s];
    if (r === null) continue;
    if (limitedBy === null || r < room[limitedBy]!) limitedBy = s;
  }
  const frees = order.filter((s) => s !== "owner").map((s) => room[s]).filter((r): r is number => r !== null);
  const free = frees.length ? Math.min(...frees) : null;
  const cap = limitedBy === null ? null : room[limitedBy]!;
  const notes: string[] = [];
  if (i.budgetStale) notes.push("the LiteLLM budget reading is too old to use");
  else if (!i.budget) notes.push("no LiteLLM budget with a maximum was read");
  else if (room.budget === null) notes.push("there is not enough recent work to estimate an article's AI cost, so only the budget reserve applies");
  // A note on the budget only matters while something can still be scheduled.
  const tail = notes.length && cap !== 0 ? ` (${notes.join("; ")})` : "";
  let reason: string;
  if (cap === null) reason = `Capacity: no limit applies to this run: all valid topics that fit a publication slot can be scheduled${tail}.`;
  else if (cap === 0) reason = `Capacity: nothing can be scheduled now: ${sentence(limitedBy!, i, 0)}${tail}.`;
  else reason = `Capacity: up to ${plural(cap, "topic")} in this run, limited by ${sentence(limitedBy!, i, cap)}${tail}.`;
  return { cap, free, limitedBy, room, reason, inputs: i };
}

/** The waiting sentence a topic gets when capacity, not the owner's cap, kept it out. */
export const capacityWaiting = (c: Capacity) => `Waiting: ${c.reason.replace(/^Capacity: /, "")} It is considered again in the next run.`;
