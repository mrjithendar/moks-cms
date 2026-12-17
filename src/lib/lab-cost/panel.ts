import { z } from "zod";
import type { CostConfig } from "./config";
import equivalentsFile from "./equivalents.json";
import { forecastConfig, type Estimate, type Forecast } from "./forecast";
import type { Unit } from "./units";

/**
 * What an editor sees before approving a Lab experiment (KAN-219, D-424). Pure.
 *
 * With forecasting on: the forecast per successful verification and for the experiment's planned verifications, with
 * its interval and the method chosen by the time-separated evaluation; the Phase 31 budget still remaining for the
 * experiment's tenant; and cheaper configurations from a reviewed equivalence group. With it off (the default and the
 * ticket's rollback): the approved static estimate only, and manual review whenever that is missing.
 *
 * Nothing here reserves, approves, changes a specification or touches a limit. A suggestion is advice: switching to it
 * means a new specification, a new approval and a new Phase 31 reservation, which refuses anything over budget or over
 * the hard limits as it always does. A configuration is suggested only from a group whose controls digest is the
 * experiment's own, and only when every run of it recorded that digest, so a suggestion never changes the benchmark's
 * controls. Unknown is never shown as 0: an unknown forecast, interval bound or budget asks for manual review.
 */

const HEX64 = /^[0-9a-f]{64}$/;
const CONFIG = /^[a-z0-9][a-z0-9@._:/-]{1,119}$/;

export const equivalenceFile = z
  .object({
    schema: z.literal("moks.lab.cost-equivalents/1"),
    about: z.string(),
    groups: z.array(z.object({ id: z.string().regex(/^[a-z0-9][a-z0-9-]{2,47}$/), controlsDigest: z.string().regex(HEX64), members: z.array(z.string().regex(CONFIG)).min(2).max(10), reviewedIn: z.string().min(3).max(200) }).strict()).max(50),
  })
  .strict();
export type EquivalenceGroup = z.infer<typeof equivalenceFile>["groups"][number];

/** The reviewed equivalence groups in Git (empty by default). */
export const EQUIVALENCE_GROUPS: EquivalenceGroup[] = equivalenceFile.parse(equivalentsFile).groups;

export type StaticEstimate = { state: "approved"; amount: number; currency: "USD"; source: string } | { state: "none"; reason: string };

export type BudgetView =
  | { state: "ok"; tenant: string; currency: "USD"; perExperiment: number; remainingToday: number; remainingMonth: number; remaining: number }
  | { state: "no_account" | "no_budget"; reason: string };

export type PanelExperiment = { experimentId: string; status: string; recipeId: string; recipeVersion: number; controlsDigest: string; verifications: number };

export type Totals = { currency: string | null; priceDate: string | null; cost: Estimate | null; cloud: Estimate | null; durationSeconds: Estimate | null };

export type Suggestion = {
  configKey: string;
  group: string;
  reviewedIn: string;
  perSuccess: Estimate;
  total: Estimate;
  cloudTotal: Estimate | null;
  /** Saving per successful verification against the experiment's own forecast (point estimates). */
  savingPerSuccess: number;
  withinBudget: boolean | null;
  recommended: boolean;
  note: string;
};

export type Panel = {
  experimentId: string;
  configKey: string;
  verifications: number;
  forecasting: boolean;
  staticEstimate: StaticEstimate;
  forecast: Forecast | null;
  totals: Totals | null;
  budget: BudgetView & { fits: boolean | null };
  suggestions: Suggestion[];
  excluded: { configKey: string; reason: string }[];
  manualReview: boolean;
  reasons: string[];
  /**
   * What a Phase 31 reservation could be given: the interval's upper bound for the cloud part, or the approved static
   * estimate when forecasting is off; null (the reservation then waits for an admin's review) when unknown.
   */
  reservationEstimateUsd: number | null;
};

const round6 = (v: number) => Math.round(v * 1e6) / 1e6;
const times = (e: Estimate | null, n: number): Estimate | null => (e ? { point: round6(e.point * n), low: e.low === null ? null : round6(e.low * n), high: e.high === null ? null : round6(e.high * n) } : null);

export type PanelInput = {
  experiment: PanelExperiment;
  configKey: string;
  units: Unit[];
  cfg: CostConfig;
  groups?: EquivalenceGroup[];
  budget: BudgetView;
  staticEstimate: StaticEstimate;
};

export function buildPanel(input: PanelInput): Panel {
  const { experiment: x, configKey, units, cfg, budget, staticEstimate } = input;
  const groups = input.groups ?? EQUIVALENCE_GROUPS;
  const n = x.verifications;
  const reasons: string[] = [];
  const fitsWith = (cloudHigh: number | null, currency: string | null) => (budget.state !== "ok" || cloudHigh === null || currency !== "USD" ? null : cloudHigh <= budget.remaining + 1e-9);

  if (!cfg.forecasting) {
    if (staticEstimate.state !== "approved") reasons.push(`No approved static estimate: ${staticEstimate.reason} An admin reviews the cost by hand.`);
    if (budget.state !== "ok") reasons.push(budget.reason);
    const amount = staticEstimate.state === "approved" ? staticEstimate.amount : null;
    return {
      experimentId: x.experimentId,
      configKey,
      verifications: n,
      forecasting: false,
      staticEstimate,
      forecast: null,
      totals: null,
      budget: { ...budget, fits: fitsWith(amount, "USD") },
      suggestions: [],
      excluded: [],
      manualReview: reasons.length > 0,
      reasons,
      reservationEstimateUsd: amount,
    };
  }

  const forecast = forecastConfig(configKey, units, cfg);
  const totals: Totals | null =
    forecast.state === "forecast"
      ? { currency: forecast.currency, priceDate: forecast.priceDate, cost: times(forecast.costPerSuccess, n), cloud: times(forecast.cloudPerSuccess, n), durationSeconds: times(forecast.durationPerSuccess, n) }
      : null;
  if (forecast.state !== "forecast") reasons.push(forecast.reason!);
  else {
    if (totals!.cost?.high === null) reasons.push("The forecast's upper bound is unbounded (too few successes in the history).");
    if (!totals!.cloud) reasons.push("The cloud part is unknown (no billing line yet for some of the history), so the budget cannot be checked.");
    else if (totals!.cloud.high === null) reasons.push("The cloud part's upper bound is unbounded.");
    if (!totals!.durationSeconds) reasons.push("The duration is unknown (missing run times or cleanup in the history).");
    if (forecast.history.unknown) reasons.push(`${forecast.history.unknown} unit(s) of history had an unknown cost and were left out.`);
  }
  if (budget.state !== "ok") reasons.push(budget.reason);
  const cloudHigh = totals?.cloud?.high ?? null;
  const fits = fitsWith(cloudHigh, totals?.currency ?? null);
  if (fits === false) reasons.push("The forecast's upper bound for the cloud part is over the budget remaining.");

  const suggestions: Suggestion[] = [];
  const excluded: Panel["excluded"] = [];
  for (const g of groups.filter((g) => g.members.includes(configKey))) {
    for (const m of g.members.filter((m) => m !== configKey)) {
      if (g.controlsDigest !== x.controlsDigest) {
        excluded.push({ configKey: m, reason: `Group ${g.id} was reviewed for other benchmark controls than this experiment's: suggesting it would change the controls.` });
        continue;
      }
      const theirs = units.filter((u) => u.configKey === m);
      const drift = theirs.filter((u) => u.controlsDigests.length !== 1 || u.controlsDigests[0] !== g.controlsDigest);
      if (drift.length) {
        excluded.push({ configKey: m, reason: `${drift.length} of its run group(s) did not record the group's controls digest: not comparable.` });
        continue;
      }
      const f = forecastConfig(m, units, cfg);
      if (f.state !== "forecast" || !f.costPerSuccess) {
        excluded.push({ configKey: m, reason: f.reason ?? "No forecast." });
        continue;
      }
      if (forecast.state !== "forecast" || !forecast.costPerSuccess) {
        excluded.push({ configKey: m, reason: "This experiment's own configuration has no forecast to compare with." });
        continue;
      }
      if (f.currency !== forecast.currency) {
        excluded.push({ configKey: m, reason: `Its history is in ${f.currency}, this one's in ${forecast.currency}: no conversion is made.` });
        continue;
      }
      const saving = round6(forecast.costPerSuccess.point - f.costPerSuccess.point);
      if (saving <= 0) continue;
      const cloudTotal = times(f.cloudPerSuccess, n);
      const withinBudget = fitsWith(cloudTotal?.high ?? null, f.currency);
      suggestions.push({
        configKey: m,
        group: g.id,
        reviewedIn: g.reviewedIn,
        perSuccess: f.costPerSuccess,
        total: times(f.costPerSuccess, n)!,
        cloudTotal,
        savingPerSuccess: saving,
        withinBudget,
        recommended: withinBudget === true && f.costPerSuccess.high !== null,
        note: "Advice only: using it needs a new specification, approval and Phase 31 reservation; budgets and hard limits apply unchanged.",
      });
    }
  }
  suggestions.sort((a, b) => b.savingPerSuccess - a.savingPerSuccess || a.configKey.localeCompare(b.configKey));

  return {
    experimentId: x.experimentId,
    configKey,
    verifications: n,
    forecasting: true,
    staticEstimate,
    forecast,
    totals,
    budget: { ...budget, fits },
    suggestions,
    excluded,
    manualReview: reasons.length > 0,
    reasons,
    reservationEstimateUsd: totals?.currency === "USD" && cloudHigh !== null ? cloudHigh : null,
  };
}
