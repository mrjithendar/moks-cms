import { createHash } from "node:crypto";
import type { CostConfig } from "./config";
import type { Unit } from "./units";

/**
 * Forecasts of cost and time per successful verification (KAN-219, D-424). Pure and deterministic.
 *
 * History, per configuration (recipe@version[/model]), is its finished units with a known cost, oldest first. Two
 * forecasters, both a ratio of totals so failed attempts are paid for by the successes:
 * - baseline (interpretable): the last `trailing` units' cost divided by their successful runs, equally weighted.
 * - candidate: every unit weighted by 0.5^(age / halfLife) units, so recent prices and failure rates count more.
 * The interval is a seeded bootstrap over the same units (quantiles from the config); when too many resamples hold no
 * success at all the upper bound is unbounded (null), never a made-up number.
 *
 * Evaluation is time-separated: each held-out unit (the newest `holdoutShare`) is forecast only from units that
 * finished before it started, and the error (MAE, MAPE) of both forecasters is reported side by side. The candidate is
 * used only after it beats the baseline on at least `minEvaluated` held-out units; otherwise the baseline stands.
 *
 * States: new_configuration (never run), insufficient_history (fewer than minHistory units with a known cost),
 * no_successful_history (runs, but none passed), forecast. Units with an unknown cost are left out and counted.
 */

export type Obs = { key: string; startedAt: string; finishedAt: string; cost: number; cloud: number | null; currency: string; priceDate: string | null; successes: number; durationSeconds: number | null };
export type Method = "baseline" | "candidate";

export type Estimate = { point: number; low: number | null; high: number | null };
export type ForecastState = "forecast" | "new_configuration" | "insufficient_history" | "no_successful_history";

export type Forecast = {
  configKey: string;
  state: ForecastState;
  method: Method;
  reason: string | null;
  currency: string | null;
  /** The newest price date in the history the forecast used. */
  priceDate: string | null;
  history: { units: number; known: number; unknown: number; successes: number; runs: number };
  /** Per successful verification. */
  costPerSuccess: Estimate | null;
  cloudPerSuccess: Estimate | null;
  durationPerSuccess: Estimate | null;
  evaluation: Evaluation;
};

export type ErrorStats = { mae: number | null; mape: number | null };
export type Evaluation = { holdout: number; evaluated: number; skippedNoSuccess: number; skippedShortHistory: number; baseline: ErrorStats; candidate: ErrorStats; better: Method | "tie" | null; points: { key: string; actual: number; baseline: number; candidate: number }[] };

const round6 = (v: number) => Math.round(v * 1e6) / 1e6;

/** Finished units with a known cost and one currency, as observations; the rest counted as unknown. */
export function observations(units: Unit[]): { obs: Obs[]; unknown: number } {
  const obs: Obs[] = [];
  let unknown = 0;
  for (const u of units) {
    if (!u.finishedAt || !u.startedAt) continue;
    if (u.cost.state !== "known") {
      unknown += 1;
      continue;
    }
    obs.push({ key: u.key, startedAt: u.startedAt, finishedAt: u.finishedAt, cost: u.cost.amount, cloud: u.cost.cloud, currency: u.cost.currency, priceDate: u.cost.priceDate, successes: u.successes, durationSeconds: u.durationSeconds });
  }
  obs.sort((a, b) => a.finishedAt.localeCompare(b.finishedAt) || a.key.localeCompare(b.key));
  return { obs, unknown };
}

const weightsFor = (n: number, method: Method, cfg: CostConfig) => Array.from({ length: n }, (_, i) => (method === "baseline" ? (i >= n - cfg.trailing ? 1 : 0) : 0.5 ** ((n - 1 - i) / cfg.halfLife)));

/** Σw·value ÷ Σw·successes over the observations, or null when no success is weighted. */
function ratio(obs: Obs[], w: number[], value: (o: Obs) => number | null): number | null {
  let num = 0;
  let den = 0;
  for (let i = 0; i < obs.length; i++) {
    if (!w[i]) continue;
    const v = value(obs[i]!);
    if (v === null) return null;
    num += w[i]! * v;
    den += w[i]! * obs[i]!.successes;
  }
  return den > 0 ? num / den : null;
}

/** A small deterministic PRNG (mulberry32), seeded from a string. */
function rng(seed: string) {
  let a = createHash("sha256").update(seed).digest().readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const quantile = (sorted: number[], q: number) => {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
};

/** Point and interval for one value per success, or null when it cannot be estimated. */
export function estimate(obs: Obs[], method: Method, value: (o: Obs) => number | null, cfg: CostConfig, seed: string): Estimate | null {
  const w = weightsFor(obs.length, method, cfg);
  const point = ratio(obs, w, value);
  if (point === null) return null;
  // Bootstrap the units the method actually uses, keeping each unit's weight.
  const used = obs.map((o, i) => ({ o, w: w[i]! })).filter((x) => x.w > 0);
  const next = rng(`${seed}:${method}`);
  const draws: number[] = [];
  let empty = 0;
  for (let b = 0; b < cfg.resamples; b++) {
    const pick = Array.from({ length: used.length }, () => used[Math.floor(next() * used.length)]!);
    const r = ratio(
      pick.map((p) => p.o),
      pick.map((p) => p.w),
      value,
    );
    if (r === null) empty += 1;
    else draws.push(r);
  }
  draws.sort((a, b) => a - b);
  const unbounded = empty > cfg.resamples * cfg.interval[0];
  return { point: round6(point), low: draws.length ? round6(Math.min(point, quantile(draws, cfg.interval[0]))) : null, high: unbounded || !draws.length ? null : round6(Math.max(point, quantile(draws, cfg.interval[1]))) };
}

const stats = (errs: { abs: number; pct: number | null }[]): ErrorStats => {
  if (!errs.length) return { mae: null, mape: null };
  const pcts = errs.map((e) => e.pct).filter((p): p is number => p !== null);
  return { mae: round6(errs.reduce((s, e) => s + e.abs, 0) / errs.length), mape: pcts.length ? round6(pcts.reduce((s, p) => s + p, 0) / pcts.length) : null };
};

/** Time-separated evaluation of both forecasters on the newest units of one configuration. */
export function evaluate(obs: Obs[], cfg: CostConfig, seed: string): Evaluation {
  const holdout = obs.length > cfg.minHistory ? Math.max(1, Math.round(obs.length * cfg.holdoutShare)) : 0;
  const test = obs.slice(obs.length - holdout);
  const errs: Record<Method, { abs: number; pct: number | null }[]> = { baseline: [], candidate: [] };
  const points: Evaluation["points"] = [];
  let skippedNoSuccess = 0;
  let skippedShortHistory = 0;
  for (const h of test) {
    if (h.successes <= 0) {
      skippedNoSuccess += 1;
      continue;
    }
    // Only what had finished before this unit started: no look-ahead.
    const train = obs.filter((o) => o.finishedAt < h.startedAt);
    if (train.length < cfg.minHistory) {
      skippedShortHistory += 1;
      continue;
    }
    const actual = h.cost / h.successes;
    const b = estimate(train, "baseline", (o) => o.cost, { ...cfg, resamples: 0 }, seed)?.point ?? null;
    const c = estimate(train, "candidate", (o) => o.cost, { ...cfg, resamples: 0 }, seed)?.point ?? null;
    if (b === null || c === null) {
      skippedNoSuccess += 1;
      continue;
    }
    points.push({ key: h.key, actual: round6(actual), baseline: b, candidate: c });
    for (const [m, f] of [["baseline", b], ["candidate", c]] as const) errs[m].push({ abs: Math.abs(f - actual), pct: actual > 0 ? Math.abs(f - actual) / actual : null });
  }
  const base = stats(errs.baseline);
  const cand = stats(errs.candidate);
  const better = base.mae === null || cand.mae === null ? null : cand.mae < base.mae ? "candidate" : cand.mae > base.mae ? "baseline" : "tie";
  return { holdout, evaluated: points.length, skippedNoSuccess, skippedShortHistory, baseline: base, candidate: cand, better, points };
}

/** The forecast for one configuration from its units. */
export function forecastConfig(configKey: string, units: Unit[], cfg: CostConfig): Forecast {
  const mine = units.filter((u) => u.configKey === configKey);
  const { obs: all, unknown } = observations(mine);
  // One currency per forecast: the most recent unit's; units in another currency are not converted.
  const currency = all.at(-1)?.currency ?? null;
  const obs = all.filter((o) => o.currency === currency);
  const otherCurrency = all.length - obs.length;
  const history = { units: mine.length, known: obs.length, unknown: unknown + otherCurrency, successes: obs.reduce((s, o) => s + o.successes, 0), runs: mine.reduce((s, u) => s + u.runs, 0) };
  const empty: Evaluation = { holdout: 0, evaluated: 0, skippedNoSuccess: 0, skippedShortHistory: 0, baseline: { mae: null, mape: null }, candidate: { mae: null, mape: null }, better: null, points: [] };
  const base = { configKey, method: "baseline" as Method, currency, priceDate: obs.map((o) => o.priceDate).filter(Boolean).sort().at(-1) ?? null, history, costPerSuccess: null, cloudPerSuccess: null, durationPerSuccess: null, evaluation: empty };
  if (!mine.length) return { ...base, state: "new_configuration", reason: "Never run with this configuration (a new model or recipe version): no history, so the cost is unknown." };
  if (obs.length < cfg.minHistory)
    return { ...base, state: "insufficient_history", reason: `${obs.length} finished unit(s) with a known cost; at least ${cfg.minHistory} are needed${history.unknown ? ` (${history.unknown} left out: cost unknown)` : ""}.` };
  if (history.successes === 0) return { ...base, state: "no_successful_history", reason: `No successful verification in ${history.runs} run(s): the cost per success is unknown.` };
  const evaluation = evaluate(obs, cfg, configKey);
  const method: Method = evaluation.better === "candidate" && evaluation.evaluated >= cfg.minEvaluated ? "candidate" : "baseline";
  const durations = obs.filter((o) => o.durationSeconds !== null);
  return {
    ...base,
    state: "forecast",
    method,
    reason: null,
    evaluation,
    costPerSuccess: estimate(obs, method, (o) => o.cost, cfg, configKey),
    cloudPerSuccess: estimate(obs, method, (o) => o.cloud, cfg, `${configKey}:cloud`),
    durationPerSuccess: durations.length >= cfg.minHistory ? estimate(durations, method, (o) => o.durationSeconds, cfg, `${configKey}:time`) : null,
  };
}

/** Errors pooled over every configuration's held-out units. */
export function pooledEvaluation(forecasts: Forecast[]): { evaluated: number; baseline: ErrorStats; candidate: ErrorStats; better: Method | "tie" | null } {
  const pts = forecasts.flatMap((f) => f.evaluation.points);
  const e = (m: Method) => stats(pts.map((p) => ({ abs: Math.abs(p[m] - p.actual), pct: p.actual > 0 ? Math.abs(p[m] - p.actual) / p.actual : null })));
  const baseline = e("baseline");
  const candidate = e("candidate");
  const better = baseline.mae === null || candidate.mae === null ? null : candidate.mae < baseline.mae ? "candidate" : candidate.mae > baseline.mae ? "baseline" : "tie";
  return { evaluated: pts.length, baseline, candidate, better };
}
