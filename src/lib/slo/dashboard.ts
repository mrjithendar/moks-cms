import { errorRecord, num, ratioWindows, samplesRecord, valueRecord } from "./rules";
import type { Sli, SloSpec } from "./spec";

/**
 * Grafana dashboard for the agent SLIs (KAN-207, D-412), generated from the spec like the rules. A versioned artefact:
 * dashboards are provisioned from the jithendar.com repository's grafana/ folder (D-020, docs/OBSERVABILITY.md), so a
 * person copies docs/slo/grafana/agent-slos.json there; this repository applies nothing. It reads only the recording
 * rules of docs/slo/prometheus-rules.yml (and the step histogram for the per-step view), so it shows what the alerts
 * judge. A panel with no data says "unknown (no data)", never 0 % or 100 %.
 */

type Panel = Record<string, unknown>;
const DS = { type: "prometheus", uid: "${DS_PROMETHEUS}" };
const NO_DATA = "unknown (no data)";

const unitOf = (s: Sli) => (s.objective.unit === "seconds" ? "s" : s.objective.unit === "usd" ? "currencyUSD" : "percentunit");
const sel = (s: Sli) => `{slo="${s.id}"}`;

function thresholds(s: Sli) {
  // Green on the right side of the target, red on the wrong side.
  return s.objective.op === ">="
    ? { mode: "absolute", steps: [{ color: "red", value: null }, { color: "green", value: s.objective.target }] }
    : { mode: "absolute", steps: [{ color: "green", value: null }, { color: "red", value: s.objective.target }] };
}

function stat(id: number, title: string, expr: string, s: Sli, unit: string, x: number, y: number, w = 6): Panel {
  return {
    id,
    type: "stat",
    title,
    datasource: DS,
    gridPos: { h: 5, w, x, y },
    targets: [{ refId: "A", datasource: DS, expr, instant: true }],
    fieldConfig: { defaults: { unit, noValue: NO_DATA, thresholds: thresholds(s) }, overrides: [] },
    options: { reduceOptions: { calcs: ["lastNotNull"], fields: "", values: false }, colorMode: "background", graphMode: "none" },
  };
}

function series(id: number, title: string, targets: { expr: string; legend: string }[], s: Sli, unit: string, x: number, y: number, w = 12): Panel {
  return {
    id,
    type: "timeseries",
    title,
    datasource: DS,
    gridPos: { h: 8, w, x, y },
    targets: targets.map((t, i) => ({ refId: String.fromCharCode(65 + i), datasource: DS, expr: t.expr, legendFormat: t.legend })),
    fieldConfig: { defaults: { unit, noValue: NO_DATA, thresholds: thresholds(s), custom: { thresholdsStyle: { mode: "line" } } }, overrides: [] },
    options: { legend: { displayMode: "list", placement: "bottom" } },
  };
}

export function buildDashboard(spec: SloSpec): Record<string, unknown> {
  const panels: Panel[] = [];
  let id = 1;
  let y = 0;
  panels.push({
    id: id++,
    type: "text",
    title: "About",
    gridPos: { h: 3, w: 24, x: 0, y },
    options: {
      mode: "markdown",
      content: `Agent SLOs from docs/slo/agent-slos.yml, spec **${spec.version}** (${spec.ticket}, ${spec.decision}). Targets are proposals until the owner confirms them. "${NO_DATA}" means the window had nothing to count: it is not a pass. Runbook: ${spec.runbook}`,
    },
  });
  y += 3;
  for (const s of spec.slis) {
    panels.push({ id: id++, type: "row", title: `${s.name} (${s.id} v${s.version})`, collapsed: false, gridPos: { h: 1, w: 24, x: 0, y }, panels: [] });
    y += 1;
    if (s.kind === "ratio") {
      const [shortest] = ratioWindows(s);
      panels.push(stat(id++, `SLI over ${s.window} (SLO ${s.objective.op} ${num(s.objective.target * 100)}%)`, `1 - ${errorRecord(s.window)}${sel(s)}`, s, "percentunit", 0, y));
      panels.push(stat(id++, `Error budget left (${s.window})`, `1 - (${errorRecord(s.window)}${sel(s)} / ${num(1 - s.objective.target)})`, { ...s, objective: { op: ">=", target: 0 } }, "percentunit", 6, y));
      panels.push(stat(id++, `Ended in ${s.window}`, `${samplesRecord(s.window)}${sel(s)}`, { ...s, objective: { op: ">=", target: s.min_samples } }, "none", 12, y));
      panels.push(stat(id++, `Ended in ${s.alert.fast.long}`, `${samplesRecord(s.alert.fast.long)}${sel(s)}`, { ...s, objective: { op: ">=", target: s.alert.min_samples } }, "none", 18, y));
      y += 5;
      const burn = ratioWindows(s).filter((w) => w !== s.window);
      panels.push(series(id++, "Error ratio by window", burn.map((w) => ({ expr: `${errorRecord(w)}${sel(s)}`, legend: w })), { ...s, objective: { op: "<=", target: Number(num(s.alert.fast.factor * (1 - s.objective.target))) } }, "percentunit", 0, y));
      panels.push(series(id++, `Burn rate (${shortest} and ${s.alert.fast.long})`, [s.alert.fast.short, s.alert.fast.long].map((w) => ({ expr: `${errorRecord(w)}${sel(s)} / ${num(1 - s.objective.target)}`, legend: w })), { ...s, objective: { op: "<=", target: s.alert.fast.factor } }, "none", 12, y));
      y += 8;
    } else {
      const unit = unitOf(s);
      panels.push(stat(id++, `Now (${s.window}, SLO ${s.objective.op} ${s.objective.target})`, `${valueRecord(s.window)}${sel(s)}`, s, unit, 0, y));
      const compliance = `avg_over_time((${valueRecord(s.window)}${sel(s)} ${s.objective.op === "<=" ? "<=" : ">="} bool ${s.objective.target})[7d:5m])`;
      panels.push(stat(id++, "Within SLO, last 7 days", compliance, { ...s, objective: { op: ">=", target: 0.99 } }, "percentunit", 6, y));
      panels.push(stat(id++, `Samples (${s.window})`, `${samplesRecord(s.window)}${sel(s)}`, { ...s, objective: { op: ">=", target: s.min_samples } }, "none", 12, y, 12));
      y += 5;
      const targets = [{ expr: `${valueRecord(s.window)}${sel(s)}`, legend: s.id }];
      // The stage latency also per flow step, from the same histogram (bounded labels: fixed flows and steps).
      if (s.value.includes("sum by (le)")) targets.push({ expr: s.value.replace("sum by (le)", "sum by (le, flow, step)").replaceAll("$window", s.window), legend: "{{flow}} / {{step}}" });
      panels.push(series(id++, s.name, targets, s, unit, 0, y, 24));
      y += 8;
    }
  }
  return {
    __inputs: [{ name: "DS_PROMETHEUS", label: "Prometheus", type: "datasource", pluginId: "prometheus", pluginName: "Prometheus" }],
    uid: "moks-agent-slos",
    title: "Agent SLOs and quality",
    description: `Generated from docs/slo/agent-slos.yml (spec ${spec.version}) by scripts/slo-rules.ts. Do not edit by hand.`,
    tags: ["moks-cms", "slo", spec.ticket.toLowerCase()],
    editable: false,
    schemaVersion: 39,
    version: 1,
    time: { from: "now-7d", to: "now" },
    refresh: "5m",
    timezone: "browser",
    templating: { list: [] },
    annotations: { list: [] },
    panels,
  };
}

export const renderDashboard = (spec: SloSpec) => `${JSON.stringify(buildDashboard(spec), null, 2)}\n`;
