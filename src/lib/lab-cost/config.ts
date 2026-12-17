/**
 * Switches for Lab cost forecasting (KAN-219, D-424). Read from the environment; none is a secret.
 * - LAB_COST_FORECAST=on shows forecasts, their error against the baseline and cheaper equivalent configurations
 *   before an experiment is approved. Default off, the ticket's rollback state: the approved static estimate (the
 *   Phase 31 reservation estimate an admin reviewed) is shown instead, and an unknown cost asks for manual review.
 *   The cost ledger (accrued and settled amounts, invoice reconciliation) is accounting, not forecasting: it is shown
 *   either way.
 * - LAB_COST_MIN_HISTORY: units (experiments, or single runs without one) with a known cost a configuration needs
 *   before it gets a forecast (3 to 100, default 5); below it the state is "insufficient history".
 * - LAB_COST_WINDOW_DAYS: how far back the ledger reads Lab runs (7 to 730, default 180).
 */
export type CostConfig = {
  forecasting: boolean;
  minHistory: number;
  windowDays: number;
  /** The baseline uses the last `trailing` units, equally weighted (an interpretable trailing ratio). */
  trailing: number;
  /** The candidate weights every unit by 0.5^(age in units / halfLife), newest weighs 1. */
  halfLife: number;
  /** Share of the newest units held out for the time-separated evaluation. */
  holdoutShare: number;
  /** The candidate replaces the baseline only after beating it on at least this many held-out units. */
  minEvaluated: number;
  /** Bootstrap resamples for the interval (deterministic, seeded by the configuration key). */
  resamples: number;
  /** The interval's quantiles. */
  interval: [number, number];
};

const int = (raw: string | undefined, def: number, min: number, max: number) => {
  const n = Number(raw ?? def);
  return Number.isFinite(n) && raw?.trim() !== "" ? Math.min(max, Math.max(min, Math.round(n))) : def;
};

export function costConfig(env: Record<string, string | undefined> = process.env): CostConfig {
  return {
    forecasting: (env.LAB_COST_FORECAST ?? "").trim().toLowerCase() === "on",
    minHistory: int(env.LAB_COST_MIN_HISTORY, 5, 3, 100),
    windowDays: int(env.LAB_COST_WINDOW_DAYS, 180, 7, 730),
    trailing: 10,
    halfLife: 3,
    holdoutShare: 0.3,
    minEvaluated: 3,
    resamples: 400,
    interval: [0.1, 0.9],
  };
}
