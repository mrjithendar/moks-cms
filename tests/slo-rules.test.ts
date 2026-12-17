import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { renderDashboard } from "@/lib/slo/dashboard";
import { ALERT_GROUP, RECORD_GROUP, baseMetric, buildRuleGroups, renderRulesFile, selectedMetrics, type AlertRule, type RecordingRule } from "@/lib/slo/rules";
import { SLO_DASHBOARD_FILE, SLO_RULES_FILE, loadSloSpec, parseSloSpec } from "@/lib/slo/spec";

// KAN-207 (D-412): the SLO spec, the rules and dashboard generated from it, and the check of the generated rules against
// what is deployed: the committed rules file, the miniKube handoff file, and the metrics the web app and agent export.
const spec = loadSloSpec();
const groups = buildRuleGroups(spec);
const records = groups.find((g) => g.name === RECORD_GROUP)!.rules as RecordingRule[];
const alerts = groups.find((g) => g.name === ALERT_GROUP)!.rules as AlertRule[];
const webMetrics = fs.readFileSync("src/lib/metrics.ts", "utf8");
const agentMetrics = fs.readFileSync("seo-agent/app/metrics.py", "utf8");

describe("SLO spec", () => {
  it("documents every SLI: formula, window, exclusions, proposed SLO, owner and version", () => {
    expect(spec.slis.map((s) => s.id).sort()).toEqual(["cost_per_published_draft", "evidence_coverage", "flow_success", "queue_age", "stage_latency_p95"]);
    for (const s of spec.slis) {
      expect(s.owner, s.id).toBe("site owner");
      expect(s.exclusions.length, s.id).toBeGreaterThan(0);
      expect(s.version, s.id).toBeGreaterThanOrEqual(1);
      expect(s.window, s.id).toMatch(/^\d+(m|h|d)$/);
      expect(s.kind === "ratio" ? s.good + s.valid : s.value + s.samples, s.id).toContain("[$window]");
    }
    expect(spec.version).toMatch(/^\d{4}-\d{2}-\d{2}\.\d+$/);
  });

  it("refuses a spec with a duplicate SLI or a burn factor that could never fire", () => {
    const text = fs.readFileSync("docs/slo/agent-slos.yml", "utf8");
    expect(() => parseSloSpec(text.replace("id: queue_age", "id: flow_success"))).toThrow(/duplicate SLI id flow_success/);
    expect(() => parseSloSpec(text.replace("factor: 6,", "factor: 25,"))).toThrow(/factor × error budget/);
    expect(() => parseSloSpec(text.replace("window: 30d", "window: soon"))).toThrow(/duration/);
  });
});

describe("generated rules and dashboard", () => {
  it("are exactly the committed files (run npm run slo:rules after changing the spec)", () => {
    expect(fs.readFileSync(SLO_RULES_FILE, "utf8")).toBe(renderRulesFile(spec));
    expect(fs.readFileSync(SLO_DASHBOARD_FILE, "utf8")).toBe(renderDashboard(spec));
  });

  it("are in the miniKube handoff file unchanged (python3 scripts/build-alerts.py)", () => {
    const handoff = parse(fs.readFileSync("docs/seo/alerts-for-minikube-repo.yaml", "utf8")) as { groups: { name: string }[] };
    const committed = parse(fs.readFileSync(SLO_RULES_FILE, "utf8")) as { groups: { name: string }[] };
    for (const g of committed.groups) expect(handoff.groups.find((h) => h.name === g.name), g.name).toEqual(g);
  });

  it("select only metrics the web app or the agent exports", () => {
    const missing: string[] = [];
    for (const r of [...records, ...alerts]) {
      for (const m of selectedMetrics(r.expr)) {
        if (m.includes(":")) {
          if (!records.some((x) => x.record === m)) missing.push(`${m} (no recording rule)`);
          continue;
        }
        const name = baseMetric(m);
        if (!webMetrics.includes(`"${name}"`) && !agentMetrics.includes(`"${name}"`)) missing.push(name);
      }
    }
    expect(missing).toEqual([]);
  });

  it("filter on flows and states the code labels", () => {
    const flows = new Set([...agentMetrics.matchAll(/^\s+"([a-z_]+_flow)",$/gm)].map((m) => m[1]));
    const exprs = spec.slis.flatMap((s) => (s.kind === "ratio" ? [s.good, s.valid] : [s.value, s.samples]));
    const named = (label: string) => exprs.flatMap((e) => [...e.matchAll(new RegExp(`${label}=~"([^"]+)"`, "g"))].flatMap((m) => m[1]!.split("|")));
    expect(named("flow").length).toBeGreaterThan(8);
    for (const f of named("flow")) expect(flows.has(f), f).toBe(true);
    expect(named("state").length).toBeGreaterThan(2);
    for (const s of named("state")) expect(webMetrics, s).toContain(`"${s}"`);
  });

  it("read unknown, not 0 % or 100 %, when a window has nothing to count", () => {
    for (const r of records.filter((x) => x.record.startsWith("slo:sli_error:"))) {
      expect(r.expr, r.record).toMatch(/ or vector\(0\)\) \/ \(sum\(.*\) > 0\)\)$/);
    }
    const cost = records.find((r) => r.labels.slo === "cost_per_published_draft" && r.record.startsWith("slo:sli_value"))!;
    expect(cost.expr).toMatch(/> 0\)$/);
  });

  it("raise deduplicated, actionable alerts with a runbook and a recovery notice", () => {
    const runbook = fs.readFileSync("docs/slo/RUNBOOK.md", "utf8");
    const anchors = new Set([...runbook.matchAll(/^## (.+)$/gm)].map((m) => m[1]!.toLowerCase().replace(/[^a-z0-9 -]/g, "").replace(/ /g, "-")));
    for (const a of alerts) {
      expect(Object.keys(a.labels).sort(), a.alert).toEqual(["severity", "slo"]);
      expect(a.for, a.alert).toMatch(/^\d+(m|h)$/);
      expect(a.annotations.recovery, a.alert).toMatch(/^Resolved: /);
      expect(anchors.has(a.annotations.runbook_url!.split("#")[1]!), a.annotations.runbook_url).toBe(true);
      // Only the recording rules (one series per SLO, no instance labels): replicas cannot duplicate an alert.
      expect(selectedMetrics(a.expr).every((m) => m.startsWith("slo:")), a.alert).toBe(true);
    }
    const slow = alerts.find((a) => a.alert === "AgentSloFlowSuccessSlowBurn")!;
    const fast = alerts.find((a) => a.alert === "AgentSloFlowSuccessFastBurn")!;
    expect(slow.expr).toContain(`unless\n(\n${fast.expr.trim()}\n)`);
    expect(new Set(alerts.map((a) => a.alert)).size).toBe(alerts.length);
  });

  it("label every recorded series with its SLO and the formula's version only", () => {
    for (const r of records) expect(Object.keys(r.labels).sort()).toEqual(["sli_version", "slo"]);
    const keys = records.map((r) => `${r.record}|${r.labels.slo}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("the dashboard shows unknown for no data and reads only the recording rules and the step histogram", () => {
    const d = JSON.parse(fs.readFileSync(SLO_DASHBOARD_FILE, "utf8")) as { panels: { type: string; targets?: { expr: string }[]; fieldConfig?: { defaults: { noValue: string } } }[] };
    const panels = d.panels.filter((p) => p.targets);
    expect(panels.length).toBeGreaterThan(10);
    for (const p of panels) {
      expect(p.fieldConfig!.defaults.noValue).toBe("unknown (no data)");
      for (const t of p.targets!) for (const m of selectedMetrics(t.expr)) expect(m.startsWith("slo:") || m === "seo_flow_step_duration_seconds_bucket", m).toBe(true);
    }
  });
});
