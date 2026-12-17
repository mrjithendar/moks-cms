/**
 * Statistics of the Python vs Go benchmark (KAN-214, D-419). Pure and deterministic: the same samples always give the
 * same numbers, so a summary can be recomputed from its immutable raw records.
 *
 * - Percentiles: linear interpolation between order statistics (Hyndman and Fan type 7, as R's default and numpy's
 *   "linear"): h = (n - 1) p, value = x[floor h] + (h - floor h) (x[floor h + 1] - x[floor h]).
 * - A percentile is reported only with enough samples to see it at all: p95 needs 20, p99 needs 100.
 * - Uncertainty of the mean: 95 % Student t interval (sample standard deviation, n - 1 degrees of freedom), n >= 2.
 * - Uncertainty of a percentile: 95 % distribution-free interval from order statistics (binomial), only when one
 *   exists for that sample size; otherwise null and the reason is flagged.
 * - Outliers: outside Tukey's far fences (Q1 - 3 IQR, Q3 + 3 IQR). Flagged and counted, never removed.
 */

export const MIN_SAMPLES = { p95: 20, p99: 100 } as const;

const round = (x: number, d = 3) => Math.round(x * 10 ** d) / 10 ** d;

export function sorted(xs: readonly number[]): number[] {
  return [...xs].sort((a, b) => a - b);
}

export function mean(xs: readonly number[]): number | null {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

export function sampleSd(xs: readonly number[]): number | null {
  if (xs.length < 2) return null;
  const m = mean(xs)!;
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1));
}

/** Type 7 quantile of already sorted values. */
export function quantileSorted(s: readonly number[], p: number): number | null {
  if (!s.length) return null;
  const h = (s.length - 1) * p;
  const lo = Math.floor(h);
  const hi = Math.min(lo + 1, s.length - 1);
  return s[lo]! + (h - lo) * (s[hi]! - s[lo]!);
}

// Two-sided 95 % critical values of Student's t by degrees of freedom. Between tabulated values the next lower df is
// used (a slightly wider, conservative interval); above 120, 1.98.
const T95: Record<number, number> = {
  1: 12.706, 2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571, 6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262, 10: 2.228,
  11: 2.201, 12: 2.179, 13: 2.16, 14: 2.145, 15: 2.131, 16: 2.12, 17: 2.11, 18: 2.101, 19: 2.093, 20: 2.086,
  21: 2.08, 22: 2.074, 23: 2.069, 24: 2.064, 25: 2.06, 26: 2.056, 27: 2.052, 28: 2.048, 29: 2.045, 30: 2.042,
  40: 2.021, 50: 2.009, 60: 2.0, 80: 1.99, 100: 1.984, 120: 1.98,
};
export function t95(df: number): number {
  if (df < 1) return Number.NaN;
  if (T95[df] !== undefined) return T95[df]!;
  const keys = Object.keys(T95).map(Number).sort((a, b) => b - a);
  for (const k of keys) if (k <= df) return T95[k]!;
  return T95[1]!;
}

export function meanInterval(xs: readonly number[]): [number, number] | null {
  const m = mean(xs);
  const sd = sampleSd(xs);
  if (m === null || sd === null) return null;
  const half = t95(xs.length - 1) * (sd / Math.sqrt(xs.length));
  return [m - half, m + half];
}

/** Cumulative Binomial(n, p) probabilities P(B <= k) for k = 0..n, computed once in log space. */
export function binomCdfTable(n: number, p: number): number[] {
  const out: number[] = [];
  let logPmf = n * Math.log(1 - p); // k = 0
  let acc = 0;
  for (let k = 0; k <= n; k++) {
    if (k > 0) logPmf += Math.log(n - k + 1) - Math.log(k) + Math.log(p) - Math.log(1 - p);
    acc += Math.exp(logPmf);
    out.push(Math.min(1, acc));
  }
  return out;
}

/**
 * 95 % distribution-free interval for the p-quantile: order statistics x(l), x(u) (1-based) with
 * P(l <= B < u) >= 0.95, B ~ Bin(n, p), the narrowest such pair, then the one closest to n p. Null when none exists.
 */
export function quantileInterval(s: readonly number[], p: number, level = 0.95): [number, number] | null {
  const n = s.length;
  if (n < 2) return null;
  const cdf = binomCdfTable(n, p);
  const at = (k: number) => (k < 0 ? 0 : k >= n ? 1 : cdf[k]!);
  const centre = n * p;
  for (let width = 1; width < n; width++) {
    let best: [number, number] | null = null;
    for (let l = 1; l + width <= n; l++) {
      const u = l + width;
      if (at(u - 1) - at(l - 1) >= level && (!best || Math.abs((l + u) / 2 - centre) < Math.abs((best[0] + best[1]) / 2 - centre))) best = [l, u];
    }
    if (best) return [s[best[0] - 1]!, s[best[1] - 1]!];
  }
  return null;
}

export type Distribution = {
  n: number;
  mean: number | null;
  meanCi95: [number, number] | null;
  sd: number | null;
  min: number | null;
  max: number | null;
  p50: number | null;
  p50Ci95: [number, number] | null;
  p95: number | null;
  p95Ci95: [number, number] | null;
  p99: number | null;
  p99Ci95: [number, number] | null;
  outliers: number;
  notes: string[];
};

export function describe(xs: readonly number[]): Distribution {
  const s = sorted(xs);
  const n = s.length;
  const notes: string[] = [];
  const q = (p: number) => quantileSorted(s, p);
  const r = (x: number | null) => (x === null ? null : round(x));
  const ri = (x: [number, number] | null) => (x ? ([round(x[0]), round(x[1])] as [number, number]) : null);
  const p95ok = n >= MIN_SAMPLES.p95;
  const p99ok = n >= MIN_SAMPLES.p99;
  if (n && !p95ok) notes.push(`p95 not reported: ${n} samples, at least ${MIN_SAMPLES.p95} needed.`);
  if (n && !p99ok) notes.push(`p99 not reported: ${n} samples, at least ${MIN_SAMPLES.p99} needed.`);
  if (n === 1) notes.push("One sample: no uncertainty can be given.");
  let outliers = 0;
  if (n >= 4) {
    const q1 = q(0.25)!;
    const q3 = q(0.75)!;
    const iqr = q3 - q1;
    outliers = s.filter((x) => x < q1 - 3 * iqr || x > q3 + 3 * iqr).length;
  }
  const p95ci = p95ok ? quantileInterval(s, 0.95) : null;
  const p99ci = p99ok ? quantileInterval(s, 0.99) : null;
  if (p95ok && !p95ci) notes.push("No distribution-free 95 % interval for p95 at this sample size.");
  if (p99ok && !p99ci) notes.push("No distribution-free 95 % interval for p99 at this sample size.");
  return {
    n,
    mean: r(mean(s)),
    meanCi95: ri(meanInterval(s)),
    sd: r(sampleSd(s)),
    min: n ? s[0]! : null,
    max: n ? s[n - 1]! : null,
    p50: r(q(0.5)),
    p50Ci95: ri(quantileInterval(s, 0.5)),
    p95: p95ok ? r(q(0.95)) : null,
    p95Ci95: ri(p95ci),
    p99: p99ok ? r(q(0.99)) : null,
    p99Ci95: ri(p99ci),
    outliers,
    notes,
  };
}

/** Welch 95 % interval for mean(a) - mean(b), with Welch–Satterthwaite degrees of freedom. */
export function differenceInterval(a: readonly number[], b: readonly number[]): { diff: number; ci95: [number, number] } | null {
  const ma = mean(a);
  const mb = mean(b);
  const sa = sampleSd(a);
  const sb = sampleSd(b);
  if (ma === null || mb === null || sa === null || sb === null) return null;
  const va = (sa * sa) / a.length;
  const vb = (sb * sb) / b.length;
  const se = Math.sqrt(va + vb);
  if (se === 0) return { diff: round(ma - mb), ci95: [round(ma - mb), round(ma - mb)] };
  const df = Math.max(1, Math.floor((va + vb) ** 2 / (va ** 2 / (a.length - 1) + vb ** 2 / (b.length - 1))));
  const half = t95(df) * se;
  return { diff: round(ma - mb), ci95: [round(ma - mb - half), round(ma - mb + half)] };
}
