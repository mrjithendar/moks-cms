import { meets, seconds, type RatioSli, type Sli, type SloSpec, type ThresholdSli } from "./spec";

/**
 * Offline SLI evaluator (KAN-207, D-412): the spec's formulas applied to recorded data (fixtures in CI, an export of run
 * rows when the owner wants a one-off check), so the semantics the Prometheus rules rely on are tested without a
 * Prometheus. Pure and deterministic.
 *
 * - **Unknown is not a number.** A window with nothing to count gives `value: null, status: "unknown"`; one with fewer
 *   samples than the SLI's `min_samples` gives its value but `status: "unknown"`. Unknown never passes and never breaches.
 * - **Retries do not inflate success.** Ratio records are deduplicated by their id: a run is judged once, by its last
 *   attempt (the highest `attempt`; the last record on a tie, e.g. the same end recorded twice by two replicas). An
 *   attempt that ended in a retry is not an end. The same rule as seo_flow_runs_total, which counts a run when it ends.
 * - **Same filters as the PromQL.** A ratio SLI's good and valid records are chosen with the label matchers of the
 *   spec's own `good` and `valid` expressions (job aside), so the evaluator and the rules cannot disagree on what counts.
 */

export type RatioRecord = { id: string; attempt?: number; labels: Record<string, string> };
/** One evaluation window's data, by SLI id. */
export type WindowData = {
  /** Ratio SLIs: one record per attempt or event (flow_success: flow runs; evidence_coverage: Lab runs). */
  ratio?: Record<string, RatioRecord[]>;
  /** Threshold SLIs measured from samples: queue_age (gauge samples, max), stage_latency_p95 (step durations, p95). */
  samples?: Record<string, number[]>;
  /** Threshold SLIs that are a quotient: cost_per_published_draft (LLM cost / published posts). */
  totals?: Record<string, { numerator: number; denominator: number }>;
};

export type SliStatus = "ok" | "breach" | "unknown";
export type SliResult = { id: string; version: number; value: number | null; samples: number; status: SliStatus; reason: string };

/** How each threshold SLI aggregates its data. A spec SLI without an entry here is an error (tests check it). */
export const THRESHOLD_AGGREGATION: Record<string, "max" | "p95" | "quotient"> = {
  queue_age: "max",
  stage_latency_p95: "p95",
  cost_per_published_draft: "quotient",
};

type Matcher = { label: string; op: "=" | "!=" | "=~" | "!~"; value: string };

/** The label matchers of the first selector in a PromQL expression (`metric{a="x", b=~"y|z"}`). */
export function matchersOf(expr: string): Matcher[] {
  const m = /\{([^}]*)\}/.exec(expr);
  if (!m) return [];
  return [...m[1]!.matchAll(/([a-zA-Z_][a-zA-Z0-9_]*)\s*(=~|!~|!=|=)\s*"([^"]*)"/g)].map((x) => ({ label: x[1]!, op: x[2] as Matcher["op"], value: x[3]! }));
}

function matches(labels: Record<string, string>, ms: Matcher[]): boolean {
  return ms
    .filter((m) => m.label !== "job")
    .every((m) => {
      const v = labels[m.label] ?? "";
      const re = new RegExp(`^(?:${m.value})$`);
      return m.op === "=" ? v === m.value : m.op === "!=" ? v !== m.value : m.op === "=~" ? re.test(v) : !re.test(v);
    });
}

/** One record per id: the last attempt (highest `attempt`, the later record on a tie). */
export function lastAttempts(records: RatioRecord[]): RatioRecord[] {
  const by = new Map<string, RatioRecord>();
  for (const r of records) {
    const had = by.get(r.id);
    if (!had || (r.attempt ?? 1) >= (had.attempt ?? 1)) by.set(r.id, r);
  }
  return [...by.values()];
}

/** Nearest-rank percentile (q in 0..1) of a non-empty list. */
export function percentile(values: number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)]!;
}

function judge(s: Sli, value: number | null, samples: number, what: string): SliResult {
  const base = { id: s.id, version: s.version, value, samples };
  if (value === null || samples === 0) return { ...base, value: null, status: "unknown", reason: `no ${what} in the window` };
  if (samples < s.min_samples) return { ...base, status: "unknown", reason: `${samples} ${what}, fewer than the ${s.min_samples} needed` };
  return { ...base, status: meets(s.objective, value) ? "ok" : "breach", reason: `${value} ${s.objective.op === ">=" ? "needs >=" : "needs <="} ${s.objective.target}` };
}

export function evaluateRatio(s: RatioSli, records: RatioRecord[] | undefined): SliResult {
  const ended = lastAttempts(records ?? []);
  const good = matchersOf(s.good);
  const valid = matchersOf(s.valid);
  const counted = ended.filter((r) => matches(r.labels, valid));
  const n = counted.length;
  const ok = counted.filter((r) => matches(r.labels, good)).length;
  return judge(s, n ? ok / n : null, n, "ended records");
}

export function evaluateThreshold(s: ThresholdSli, data: WindowData): SliResult {
  const how = THRESHOLD_AGGREGATION[s.id];
  if (!how) throw new Error(`no aggregation for threshold SLI ${s.id}`);
  if (how === "quotient") {
    const t = data.totals?.[s.id];
    if (!t || t.denominator <= 0) return judge(s, null, 0, "denominator");
    return judge(s, t.numerator / t.denominator, t.denominator, "denominator units");
  }
  const xs = (data.samples?.[s.id] ?? []).filter((x) => Number.isFinite(x));
  if (!xs.length) return judge(s, null, 0, "samples");
  return judge(s, how === "max" ? Math.max(...xs) : percentile(xs, 0.95), xs.length, "samples");
}

export function evaluateSli(s: Sli, data: WindowData): SliResult {
  return s.kind === "ratio" ? evaluateRatio(s, data.ratio?.[s.id]) : evaluateThreshold(s, data);
}

export function evaluateWindow(spec: SloSpec, data: WindowData): SliResult[] {
  return spec.slis.map((s) => evaluateSli(s, data));
}

// --- Alert simulation -------------------------------------------------------------------------------------------------

export type AlertEvent = { at: string; alertname: string; slo: string; severity: string; status: "firing" | "resolved"; value: number | null };

/**
 * Replays the alert conditions over a timeline of windows, as Prometheus would evaluate them: a ratio SLI's fast burn
 * (error ratio over factor × budget with at least `alert.min_samples` ended) or a threshold SLI's breach must hold for
 * the alert's `for` before it fires; it resolves at the first evaluation where the condition no longer holds, unknown
 * included (an empty window clears a firing alert, as an absent series does). One event per transition: an alert that
 * stays firing is not repeated (deduplication), and every firing has a resolved notice once it clears.
 */
export function simulateAlerts(spec: SloSpec, timeline: { at: string; data: WindowData }[]): AlertEvent[] {
  const events: AlertEvent[] = [];
  const pending = new Map<string, number>();
  const firing = new Set<string>();
  for (const step of timeline) {
    const t = Date.parse(step.at);
    for (const s of spec.slis) {
      const r = evaluateSli(s, step.data);
      const { name, holdFor, severity, breached } =
        s.kind === "ratio"
          ? {
              name: `${s.alert.name}FastBurn`,
              holdFor: s.alert.fast.for,
              severity: s.alert.fast.severity,
              breached: r.value !== null && r.samples >= s.alert.min_samples && 1 - r.value > s.alert.fast.factor * (1 - s.objective.target),
            }
          : { name: s.alert.name, holdFor: s.alert.for, severity: s.alert.severity, breached: r.status === "breach" };
      if (breached) {
        if (!pending.has(name)) pending.set(name, t);
        if (!firing.has(name) && t - pending.get(name)! >= seconds(holdFor) * 1000) {
          firing.add(name);
          events.push({ at: step.at, alertname: name, slo: s.id, severity, status: "firing", value: r.value });
        }
      } else {
        pending.delete(name);
        if (firing.delete(name)) events.push({ at: step.at, alertname: name, slo: s.id, severity, status: "resolved", value: r.value });
      }
    }
  }
  return events;
}
