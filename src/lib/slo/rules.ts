import { stringify } from "yaml";
import { seconds, type RatioSli, type Sli, type SloSpec, type ThresholdSli } from "./spec";

/**
 * Prometheus recording rules and alerts generated from the SLO spec (KAN-207, D-412). `npm run slo:rules` writes
 * docs/slo/prometheus-rules.yml; scripts/build-alerts.py adds its groups to the miniKube handoff file; CI
 * (tests/slo-rules.test.ts) fails when the committed file differs from what this module generates, or when a rule
 * names a metric that neither the web app (src/lib/metrics.ts) nor the agent (seo-agent/app/metrics.py) exports.
 *
 * Shape, and why:
 * - Recording rules first (`slo:sli_error:ratio_rate<w>`, `slo:sli_value:<w>`, `slo:sli_samples:count<w>`), labelled
 *   `slo` and `sli_version` only, so the alerts and the dashboard read the same numbers and the version of the formula
 *   is visible on every series.
 * - Empty data is unknown, never 0 % or 100 %: the denominator is filtered with `> 0`, so a window with nothing to
 *   count has no series, no alert fires and the dashboard shows "unknown". The numerator falls back to `vector(0)` so a
 *   window where everything failed (no success series at all) still reads 0, not unknown.
 * - Deduplicated alerts: every expression is aggregated without instance labels (one series per SLO whatever the
 *   number of replicas); the slow burn-rate alert has `unless` the fast one, so one SLO raises one alert at a time; each
 *   alert waits its `for` before firing. Alertmanager groups by alertname and slo (RUNBOOK.md, "Routing").
 * - Recovery notices: Alertmanager sends `resolved` when the condition clears; the `recovery` annotation says what
 *   that means and the site's webhook prints it (lib/alerts/alertmanager.ts).
 */

export const RECORD_GROUP = "jithendar-com-agent-slo-records";
export const ALERT_GROUP = "jithendar-com-agent-slo";

export type RecordingRule = { record: string; expr: string; labels: Record<string, string> };
export type AlertRule = { alert: string; expr: string; for: string; labels: Record<string, string>; annotations: Record<string, string> };
export type RuleGroup = { name: string; rules: (RecordingRule | AlertRule)[] };

const at = (expr: string, window: string) => expr.replaceAll("$window", window);
export const num = (n: number) => String(Math.round(n * 1e6) / 1e6);
const sel = (s: Sli) => `{slo="${s.id}"}`;
const labels = (s: Sli) => ({ slo: s.id, sli_version: String(s.version) });

export const errorRecord = (w: string) => `slo:sli_error:ratio_rate${w}`;
export const valueRecord = (w: string) => `slo:sli_value:${w}`;
export const samplesRecord = (w: string) => `slo:sli_samples:count${w}`;

/** Windows a ratio SLI is recorded over: its burn-rate windows and the SLO window, shortest first. */
export function ratioWindows(s: RatioSli): string[] {
  return [...new Set([s.alert.fast.short, s.alert.fast.long, s.alert.slow.short, s.alert.slow.long, s.window])].sort((a, b) => seconds(a) - seconds(b));
}

function ratioRecords(s: RatioSli): RecordingRule[] {
  return ratioWindows(s).flatMap((w) => [
    { record: errorRecord(w), expr: `1 - ((${at(s.good, w)} or vector(0)) / (${at(s.valid, w)} > 0))`, labels: labels(s) },
    { record: samplesRecord(w), expr: `${at(s.valid, w)} or vector(0)`, labels: labels(s) },
  ]);
}

function thresholdRecords(s: ThresholdSli): RecordingRule[] {
  return [
    { record: valueRecord(s.window), expr: at(s.value, s.window), labels: labels(s) },
    { record: samplesRecord(s.window), expr: `${at(s.samples, s.window)} or vector(0)`, labels: labels(s) },
  ];
}

const percent = (n: number) => `${num(n * 100)}%`;
const shown = (s: Sli, v: number) => (s.objective.unit === "seconds" ? `${num(v)} s` : s.objective.unit === "usd" ? `$${num(v)}` : percent(v));

function annotations(spec: SloSpec, s: Sli, summary: string, recovery: string): Record<string, string> {
  return {
    summary,
    description: `${s.name} (SLI ${s.id} v${s.version}, owner: ${s.owner}). Proposed SLO ${s.objective.op} ${shown(s, s.objective.target)} over ${s.window}. Formula, window and exclusions: docs/slo/agent-slos.yml (spec ${spec.version}).`,
    recovery,
    runbook_url: `${spec.runbook}#${s.runbook_anchor}`,
  };
}

function burnCondition(s: RatioSli, which: "fast" | "slow"): string {
  const b = s.alert[which];
  const limit = num(b.factor * (1 - s.objective.target));
  return `${errorRecord(b.long)}${sel(s)} > ${limit}\nand ${errorRecord(b.short)}${sel(s)} > ${limit}\nand ${samplesRecord(b.long)}${sel(s)} >= ${s.alert.min_samples}`;
}

function ratioAlerts(spec: SloSpec, s: RatioSli): AlertRule[] {
  const budget = 1 - s.objective.target;
  const rule = (which: "fast" | "slow"): AlertRule => {
    const b = s.alert[which];
    const expr = which === "fast" ? burnCondition(s, "fast") : `(\n${burnCondition(s, "slow")}\n)\nunless\n(\n${burnCondition(s, "fast")}\n)`;
    return {
      alert: `${s.alert.name}${which === "fast" ? "FastBurn" : "SlowBurn"}`,
      expr: `${expr}\n`,
      for: b.for,
      labels: { severity: b.severity, slo: s.id },
      annotations: annotations(
        spec,
        s,
        `${s.name}: {{ $value | humanizePercentage }} of ended work failed over ${b.long}, ${num(b.factor)}x the error budget (${percent(budget)}) the SLO allows`,
        `Resolved: over ${b.short} the error ratio is back under ${percent(b.factor * budget)} (or fewer than ${s.alert.min_samples} ended in ${b.long}). Check the runbook's follow-up before closing.`,
      ),
    };
  };
  return [rule("fast"), rule("slow")];
}

function thresholdAlert(spec: SloSpec, s: ThresholdSli): AlertRule {
  const breach = s.objective.op === "<=" ? ">" : "<";
  const value = s.objective.unit === "seconds" ? "{{ $value | humanizeDuration }}" : s.objective.unit === "usd" ? "${{ $value | printf \"%.2f\" }}" : "{{ $value }}";
  return {
    alert: s.alert.name,
    expr: `${valueRecord(s.window)}${sel(s)} ${breach} ${num(s.objective.target)}\nand ${samplesRecord(s.window)}${sel(s)} >= ${s.min_samples}\n`,
    for: s.alert.for,
    labels: { severity: s.alert.severity, slo: s.id },
    annotations: annotations(
      spec,
      s,
      `${s.name} is ${value} over ${s.window}, past the proposed SLO of ${shown(s, s.objective.target)}`,
      `Resolved: ${s.name} is back within ${shown(s, s.objective.target)} (or there is no data in the window: unknown, not a pass).`,
    ),
  };
}

export function buildRuleGroups(spec: SloSpec): RuleGroup[] {
  return [
    { name: RECORD_GROUP, rules: spec.slis.flatMap((s) => (s.kind === "ratio" ? ratioRecords(s) : thresholdRecords(s))) },
    { name: ALERT_GROUP, rules: spec.slis.flatMap((s) => (s.kind === "ratio" ? ratioAlerts(spec, s) : [thresholdAlert(spec, s)])) },
  ];
}

export function renderRulesFile(spec: SloSpec): string {
  const header = [
    `# GENERATED by scripts/slo-rules.ts from docs/slo/agent-slos.yml (spec ${spec.version}, ${spec.ticket}, ${spec.decision}).`,
    "# Do not edit by hand: edit the spec, then run `npm run slo:rules` and `python3 scripts/build-alerts.py`.",
    "# scripts/build-alerts.py copies these groups into docs/seo/alerts-for-minikube-repo.yaml (the miniKube handoff file);",
    "# this repository never applies rules to a cluster.",
    "",
  ].join("\n");
  return header + stringify({ groups: buildRuleGroups(spec) }, { lineWidth: 0, blockQuote: "literal" });
}

/** Metric names a PromQL expression selects (`name{...}`), histogram suffixes kept. */
export function selectedMetrics(expr: string): string[] {
  return [...new Set([...expr.matchAll(/([a-zA-Z_:][a-zA-Z0-9_:]*)\{/g)].map((m) => m[1]!))].sort();
}

/** A selected series' exported metric: `x_bucket`, `x_count`, `x_sum` of a histogram are `x`. */
export const baseMetric = (name: string) => name.replace(/_(bucket|count|sum)$/, "");
