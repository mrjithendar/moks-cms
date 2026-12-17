import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { band, compareVersions, evalThresholds, loadEvalInputs, runVersion } from "@/lib/slo/compare";
import { COMPARISON_REPORT, COMPARISON_RESULTS, evaluationReport } from "@/lib/slo/report";

// KAN-207 (D-412): candidate against baseline on the same cases, with versioned thresholds and sample counts. Fixtures
// and the deterministic quality code only: no model, no network.
const inputs = loadEvalInputs();
const base = runVersion(inputs.version("baseline"), inputs.cases, inputs.drafts);
const run = (label: string) => compareVersions(base, runVersion(inputs.version(label), inputs.cases, inputs.drafts), inputs.thresholds);

describe("evaluation fixtures", () => {
  it("extend the labelled set with known factual mismatches and their controls (KAN-207)", () => {
    const added = inputs.cases.filter((c) => c.ticket === "KAN-207");
    expect(added.filter((c) => c.should === "flag").length).toBeGreaterThanOrEqual(7);
    expect(added.filter((c) => c.should === "clean").length).toBeGreaterThanOrEqual(2);
    for (const c of added) expect(c.input.kind, c.id).toBe("claim");
  });

  it("hold human-scored drafts whose labels follow their scores", () => {
    const ids = inputs.drafts.drafts.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const d of inputs.drafts.drafts) expect(band(d.human_score, inputs.drafts.bands), d.id).toBe(d.label);
    expect(new Set(inputs.drafts.drafts.map((d) => d.label))).toEqual(new Set(["publish", "revise", "reject"]));
  });

  it("use the baseline named in docs/slo/eval-baseline.json, and versioned thresholds", () => {
    expect(inputs.version("baseline").version).toEqual(inputs.baseline.baseline);
    expect(inputs.thresholds.version).toMatch(/^\d{4}-\d{2}-\d{2}\.\d+$/);
  });
});

describe("candidate against baseline", () => {
  it("detects a seeded factual regression and names the case", () => {
    const c = run("candidate-regressed");
    expect(c.verdict).toBe("fail");
    expect(c.regressions).toEqual(["regression_correct", "factual_correct", "critical_misses", "human_agreement"]);
    const factual = c.rows.find((r) => r.metric === "factual_correct")!;
    expect(factual.newFailures).toEqual(["numerical-38"]);
    expect(factual.nBaseline).toBe(factual.nCandidate);
    expect(factual.nBaseline).toBeGreaterThanOrEqual(inputs.thresholds.metrics.factual_correct!.min_samples);
  });

  it("passes once the factual case is fixed (recovery)", () => {
    const c = run("candidate-fixed");
    expect(c.verdict).toBe("pass");
    expect(c.rows.every((r) => r.verdict === "pass")).toBe(true);
    const regressed = runVersion(inputs.version("candidate-regressed"), inputs.cases, inputs.drafts);
    const fixed = compareVersions(regressed, runVersion(inputs.version("candidate-fixed"), inputs.cases, inputs.drafts), inputs.thresholds);
    expect(fixed.rows.find((r) => r.metric === "factual_correct")!.fixed).toEqual(["numerical-38"]);
  });

  it("detects a latency regression with correct answers", () => {
    const c = run("candidate-slow");
    expect(c.regressions).toEqual(["latency_p95_ms"]);
    const row = c.rows.find((r) => r.metric === "latency_p95_ms")!;
    expect(row.candidate! / row.baseline!).toBeGreaterThan(1.25);
  });

  it("counts a run once however many attempts it took", () => {
    const fx = inputs.version("baseline");
    const runs = inputs.cases.length + inputs.drafts.drafts.length;
    const attempts = runs + Object.values(fx.operations.cases).reduce((a, o) => a + (o.attempts ? o.attempts.length - 1 : 0), 0);
    expect(attempts).toBeGreaterThan(runs);
    // One cancelled run is not an end that counts; one failed for good.
    expect(base.metrics.flow_success).toEqual({ value: (runs - 2) / (runs - 1), n: runs - 1 });
  });

  it("is inconclusive, never a pass, when a metric has too few samples", () => {
    const t = evalThresholds.parse({ ...inputs.thresholds, metrics: { ...inputs.thresholds.metrics, human_agreement: { ...inputs.thresholds.metrics.human_agreement!, min_samples: 500 } } });
    const c = compareVersions(base, runVersion(inputs.version("candidate-fixed"), inputs.cases, inputs.drafts), t);
    expect(c.verdict).toBe("inconclusive");
    expect(c.rows.find((r) => r.metric === "human_agreement")!.verdict).toBe("unknown");
  });

  it("refuses to compare versions that ran different cases", () => {
    const fewer = runVersion(inputs.version("candidate-fixed"), inputs.cases.slice(1), inputs.drafts);
    expect(() => compareVersions(base, fewer, inputs.thresholds)).toThrow(/different cases/);
  });

  it("the committed report is what the fixtures give, with sample counts", () => {
    const { markdown, results } = evaluationReport();
    expect(fs.readFileSync(COMPARISON_REPORT, "utf8")).toBe(markdown);
    expect(fs.readFileSync(COMPARISON_RESULTS, "utf8")).toBe(results);
    expect(markdown).toContain("| Samples (baseline / candidate) |");
    const parsed = JSON.parse(results) as { comparisons: { verdict: string; metrics: { n_baseline: number; n_candidate: number }[] }[] };
    expect(parsed.comparisons.map((c) => c.verdict)).toEqual(["fail", "pass", "fail"]);
    for (const c of parsed.comparisons) for (const m of c.metrics) expect(m.n_baseline).toBeGreaterThan(0);
  });
});
