import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { THRESHOLD_AGGREGATION, evaluateWindow, lastAttempts, matchersOf, percentile, simulateAlerts, type WindowData } from "@/lib/slo/evaluate";
import { loadSloSpec } from "@/lib/slo/spec";

// KAN-207 (D-412): the SLI semantics the rules rely on, checked on fixtures (tests/fixtures/agent-evals/windows).
const spec = loadSloSpec();
const DIR = "tests/fixtures/agent-evals/windows";
const win = (name: string) => JSON.parse(fs.readFileSync(`${DIR}/${name}.json`, "utf8")) as WindowData & { note: string };
const byId = (data: WindowData) => Object.fromEntries(evaluateWindow(spec, data).map((r) => [r.id, r]));
const timeline = JSON.parse(fs.readFileSync(`${DIR}/timeline.json`, "utf8")) as { steps: [string, string][] };

describe("SLI evaluator", () => {
  it("has an aggregation for every threshold SLI of the spec", () => {
    for (const s of spec.slis.filter((x) => x.kind === "threshold")) expect(THRESHOLD_AGGREGATION[s.id], s.id).toBeDefined();
  });

  it("judges a normal window ok on every SLI", () => {
    const r = byId(win("normal"));
    expect(Object.values(r).map((x) => [x.id, x.status])).toEqual(spec.slis.map((s) => [s.id, "ok"]));
    expect(r.flow_success!.samples).toBe(41);
    expect(r.evidence_coverage!.samples).toBe(20); // the three runs with signing off are excluded
  });

  it("reads an empty window as unknown, never 0 % or 100 %", () => {
    for (const r of evaluateWindow(spec, win("empty"))) {
      expect(r.status, r.id).toBe("unknown");
      expect(r.value, r.id).toBeNull();
    }
    for (const r of evaluateWindow(spec, {})) expect([r.id, r.status, r.value]).toEqual([r.id, "unknown", null]);
  });

  it("reads too few samples as unknown, with the value kept for the record", () => {
    const one = byId({ ratio: { flow_success: [{ id: "a", labels: { flow: "draft_topic_flow", status: "failed" } }] } }).flow_success!;
    expect(one).toMatchObject({ status: "unknown", value: 0, samples: 1 });
  });

  it("does not let retries or a duplicated end inflate success", () => {
    const data = win("retries");
    const attempts = data.ratio!.flow_success!.length;
    const r = byId(data).flow_success!;
    expect(attempts).toBe(37);
    // 10 runs succeeded after two retried attempts (one end recorded twice), 2 failed; cancelled and other flows are out.
    expect(r).toMatchObject({ samples: 12, value: 10 / 12, status: "breach" });
    // Counting records instead would count 11 successes (the end recorded twice) among 37 records: neither is a run.
    expect(data.ratio!.flow_success!.filter((x) => x.labels.status === "succeeded" && x.labels.flow === "draft_topic_flow").length).toBe(11);
    expect(lastAttempts(data.ratio!.flow_success!).length).toBe(14);
  });

  it("chooses records with the spec's own PromQL matchers", () => {
    const fs_ = spec.slis.find((s) => s.id === "flow_success")!;
    expect(fs_.kind === "ratio" && matchersOf(fs_.valid).map((m) => `${m.label}${m.op}`)).toEqual(["job=", "flow=~", "status=~"]);
    expect(percentile([5, 1, 4, 2, 3], 0.95)).toBe(5);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20], 0.95)).toBe(19);
  });

  it("detects the seeded latency spike and failing runs, then their recovery, each alert once", () => {
    const events = simulateAlerts(
      spec,
      timeline.steps.map(([at, name]) => ({ at, data: win(name) })),
    );
    expect(events.map((e) => [e.at.slice(11, 16), e.alertname, e.status])).toEqual([
      ["00:45", "AgentSloStageLatencyP95High", "firing"],
      ["01:15", "AgentSloStageLatencyP95High", "resolved"],
      ["02:15", "AgentSloFlowSuccessFastBurn", "firing"],
      ["02:45", "AgentSloFlowSuccessFastBurn", "resolved"],
    ]);
    expect(events[0]!.value).toBe(2400);
    expect(byId(win("latency-spike")).stage_latency_p95!.status).toBe("breach");
    expect(byId(win("normal")).stage_latency_p95!.status).toBe("ok");
  });

  it("does not fire a breach shorter than the alert's for", () => {
    const events = simulateAlerts(spec, [
      { at: "2026-12-17T00:00:00Z", data: win("latency-spike") },
      { at: "2026-12-17T00:15:00Z", data: win("normal") },
    ]);
    expect(events).toEqual([]);
  });
});
