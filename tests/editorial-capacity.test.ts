import { describe, expect, it } from "vitest";
import { capacity, capacitySettingsOf, capacityWaiting, DEFAULT_CAPACITY_SETTINGS, type CapacityInputs } from "@/lib/editorial/capacity-policy";
import { tightestBudget, writeByDate } from "@/lib/editorial/capacity";

/**
 * KAN-166 (D-387): the pure capacity decision. cap = min(the owner's cap left in this run, free capacity from open
 * drafts, drafting runs, free publication slots and the LiteLLM budget above its reserve); never above the owner's cap.
 */

const base: CapacityInputs = {
  ownerCap: 5,
  scheduledThisRun: 0,
  drafts: { queued: 0, research: 0, drafting: 0, review: 0 },
  maxOpenDrafts: null,
  runningDrafts: 0,
  maxRunningDrafts: null,
  freeSlots: null,
  budget: null,
  budgetCheckedAt: null,
  budgetStale: false,
  budgetReservePercent: 10,
  costPerArticleUsd: null,
};
const team = (spendUsd: number, maxUsd = 100) => ({ scope: "team", name: "jithendar.com", spendUsd, maxUsd });
const at = (over: Partial<CapacityInputs>): CapacityInputs => ({ ...base, ...over, drafts: { ...base.drafts, ...over.drafts } });

describe("capacity table", () => {
  const rows: [string, Partial<CapacityInputs>, number | null, string | null, RegExp][] = [
    ["owner only (defaults): the owner's cap", {}, 5, "owner", /up to 5 topics in this run, limited by your limit of 5 topics per run/],
    ["the owner's live cap of 1 is never raised", { ownerCap: 1, freeSlots: 30, maxOpenDrafts: 50 }, 1, "owner", /up to 1 topic/],
    ["what the run already scheduled counts", { ownerCap: 3, scheduledThisRun: 2 }, 1, "owner", /2 already scheduled in this run/],
    ["review queue full: nothing", { maxOpenDrafts: 10, drafts: { queued: 0, research: 0, drafting: 0, review: 10 } }, 0, "drafts", /nothing can be scheduled now: 10 drafts are already open .*10 waiting for review\), at or over your limit of 10/],
    ["open drafts below the limit lower the cap", { maxOpenDrafts: 10, drafts: { queued: 2, research: 3, drafting: 1, review: 2 } }, 2, "drafts", /limited by 8 open drafts/],
    ["drafting runs at the limit: nothing", { maxRunningDrafts: 4, runningDrafts: 4 }, 0, "jobs", /4 drafting runs are queued or running, at or over your limit of 4/],
    ["slot window full: nothing", { freeSlots: 0 }, 0, "slots", /no publication slot is free in the next 14 days/],
    ["few free slots lower the cap", { freeSlots: 2 }, 2, "slots", /2 publication slots free/],
    ["budget below the reserve: nothing", { budget: team(91), budgetCheckedAt: "x" }, 0, "budget", /has \$9\.00 left of \$100\.00, at or below the reserve of \$10\.00 \(10%\)/],
    ["budget pays for two more articles, one queued", { budget: team(80), budgetCheckedAt: "x", costPerArticleUsd: 3, drafts: { queued: 1, research: 0, drafting: 0, review: 0 } }, 2, "budget", /pays for about 3 articles at \$3\.00 each, 1 of them already scheduled/],
    ["budget above the reserve with no cost estimate does not bound", { budget: team(80), budgetCheckedAt: "x" }, 5, "owner", /not enough recent work to estimate an article's AI cost/],
    ["a stale budget reading is not used", { budget: team(99), budgetCheckedAt: "x", budgetStale: true }, 5, "owner", /budget reading is too old to use/],
    ["all valid topics with no signal: no bound", { ownerCap: null }, null, null, /no limit applies to this run/],
    ["all valid topics is bounded by capacity", { ownerCap: null, freeSlots: 7 }, 7, "slots", /up to 7 topics/],
    ["a tie goes to the owner", { ownerCap: 2, freeSlots: 2 }, 2, "owner", /your limit of 2 topics per run/],
  ];
  it.each(rows)("%s", (_name, over, cap, limitedBy, reason) => {
    const c = capacity(at(over));
    expect(c.cap).toBe(cap);
    expect(c.limitedBy).toBe(limitedBy);
    expect(c.reason).toMatch(reason);
    expect(c.reason.startsWith("Capacity: ")).toBe(true);
    if (cap !== null && over.ownerCap !== null) expect(cap).toBeLessThanOrEqual((over.ownerCap ?? 5) - (over.scheduledThisRun ?? 0));
    expect(c.inputs).toEqual(at(over)); // every input is recorded with the decision
  });

  it("gives a waiting sentence for a topic left out", () => {
    const c = capacity(at({ freeSlots: 0 }));
    expect(capacityWaiting(c)).toBe("Waiting: nothing can be scheduled now: no publication slot is free in the next 14 days under your publishing settings. It is considered again in the next run.");
  });

  it("free capacity leaves the owner out; no signal means null", () => {
    expect(capacity(at({ freeSlots: 3, maxOpenDrafts: 9 })).free).toBe(3);
    expect(capacity(at({})).free).toBeNull();
  });
});

describe("capacity settings and inputs", () => {
  it("defaults to no draft or run limit and a 10 % budget reserve, and drops a setting that does not parse", () => {
    expect(DEFAULT_CAPACITY_SETTINGS).toEqual({ maxOpenDrafts: null, maxRunningDrafts: null, budgetReservePercent: 10 });
    expect(capacitySettingsOf({})).toEqual(DEFAULT_CAPACITY_SETTINGS);
    expect(capacitySettingsOf({ capacity: { maxOpenDrafts: 0, maxRunningDrafts: null, budgetReservePercent: 10 } })).toEqual(DEFAULT_CAPACITY_SETTINGS);
    expect(capacitySettingsOf({ capacity: { maxOpenDrafts: 20, maxRunningDrafts: 3, budgetReservePercent: 25 } })).toEqual({ maxOpenDrafts: 20, maxRunningDrafts: 3, budgetReservePercent: 25 });
  });

  it("picks the budget with the least money above its reserve, ignoring budgets without a maximum", () => {
    const b = (name: string, spendUsd: number, maxUsd: number) => ({ scope: "team", name, spendUsd, maxUsd, ratio: spendUsd / maxUsd, duration: null, resetAt: null });
    expect(tightestBudget({ budgets: [b("a", 10, 100), b("b", 45, 50), b("c", 5, 0)] }, 10)?.name).toBe("b");
    expect(tightestBudget({ budgets: [b("c", 5, 0)] }, 10)).toBeNull();
    expect(tightestBudget(null, 10)).toBeNull();
  });

  it("counts every scheduled item as waiting to be written without a preparation lead, else up to the lead", () => {
    const now = new Date("2027-06-15T04:30:00Z");
    expect(writeByDate({ preparation: { leadHours: null } } as never, now, "UTC")).toBeNull();
    expect(writeByDate({ preparation: { leadHours: 48 } } as never, now, "UTC")).toBe("2027-06-17");
  });
});
