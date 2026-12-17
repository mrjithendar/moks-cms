import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { DATASET_DIR, actualOutcome, matches, type RegressionCase, type RegressionFile } from "../editorial/quality/regression";
import { lastAttempts, percentile } from "./evaluate";

/**
 * Candidate against baseline evaluation (KAN-207, D-412): the same cases run for two versions (model, prompt and skill
 * identifiers), compared metric by metric against versioned thresholds (docs/slo/eval-thresholds.json), with the sample
 * count of every metric in the report.
 *
 * Cases: the labelled quality regression dataset (tests/fixtures/quality-regression, D-400, with the known factual
 * mismatches added by KAN-207) and the human-scored drafts (tests/fixtures/agent-evals/human-scored-drafts.json).
 *
 * In CI a version is a fixture (tests/fixtures/agent-evals/versions/*.json): the deterministic quality code gives each
 * case's outcome, and the fixture may seed faults on top (`factual_overrides`: what a candidate wrongly answered), its
 * scores for the human-scored drafts, and its operations (latency, cost, attempts, Lab evidence). No model is called and
 * nothing is spent. A real comparison records the same fields from runs the owner starts under a budget (D-412).
 */

export const AGENT_EVALS_DIR = "tests/fixtures/agent-evals";
export const EVAL_THRESHOLDS_FILE = "docs/slo/eval-thresholds.json";
export const EVAL_BASELINE_FILE = "docs/slo/eval-baseline.json";
/** Categories whose claim cases are factual (a sentence judged against its evidence). */
export const FACTUAL_CATEGORIES = ["contradiction", "numerical", "association", "version", "first_person"] as const;

const versionId = z.object({ model: z.string().min(1), prompt: z.string().min(1), skill: z.string().min(1) });
const attemptStatus = z.enum(["succeeded", "failed", "timed_out", "cancelled", "retrying"]);
const ops = z.object({ latency_ms: z.number().nonnegative(), cost_usd: z.number().nonnegative(), attempts: z.array(attemptStatus).min(1), evidence: z.enum(["signed", "rejected", "off"]).nullable() });

export const versionFixture = z.object({
  label: z.string().regex(/^[a-z0-9-]+$/),
  version: versionId,
  factual_overrides: z.record(z.string(), z.record(z.string(), z.unknown())).default({}),
  draft_scores: z.record(z.string(), z.number().int().min(1).max(5)),
  operations: z.object({ default: ops, latency_scale: z.number().positive().default(1), cases: z.record(z.string(), ops.partial()).default({}) }),
});
export type VersionFixture = z.infer<typeof versionFixture>;

export const humanScoredDrafts = z.object({
  scored_by: z.string().min(3),
  scale: z.literal("1-5"),
  bands: z.object({ publish: z.array(z.number()), revise: z.array(z.number()), reject: z.array(z.number()) }),
  drafts: z.array(z.object({ id: z.string().regex(/^hs-\d{2}$/), title: z.string().min(5), excerpt: z.string().min(20), human_score: z.number().int().min(1).max(5), label: z.enum(["publish", "revise", "reject"]), why: z.string().min(10) })).min(10),
});
export type HumanScoredDrafts = z.infer<typeof humanScoredDrafts>;

const metricRule = z.object({
  label: z.string(),
  direction: z.enum(["higher", "lower"]),
  unit: z.enum(["ratio", "count", "points", "ms", "usd"]),
  min_samples: z.number().int().positive(),
  max_drop: z.number().nonnegative().optional(),
  max_rise: z.number().nonnegative().optional(),
  max_ratio: z.number().positive().optional(),
  floor: z.number().optional(),
  no_new_failures: z.boolean().optional(),
});
export const evalThresholds = z.object({ version: z.string().regex(/^\d{4}-\d{2}-\d{2}\.\d+$/), ticket: z.string(), decision: z.string(), note: z.string(), metrics: z.record(z.string(), metricRule) });
export type EvalThresholds = z.infer<typeof evalThresholds>;
export const evalBaseline = z.object({ version: z.string(), ticket: z.string(), note: z.string(), baseline: versionId });

export type Measured = { value: number | null; n: number; failing?: string[] };
export type VersionResult = { label: string; version: z.infer<typeof versionId>; cases: number; metrics: Record<string, Measured> };

/** Deterministic spread of a case's latency around the fixture's default, so a p95 has something to rank. */
export const jitter = (id: string) => [...id].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 997, 7) / 997;

export const band = (score: number, bands: HumanScoredDrafts["bands"]) => (bands.publish.includes(score) ? "publish" : bands.revise.includes(score) ? "revise" : "reject");

const isFactual = (c: RegressionCase) => (FACTUAL_CATEGORIES as readonly string[]).includes(c.category) && c.input.kind === "claim";

/** Runs one version over the cases. Pure: everything comes from the arguments. */
export function runVersion(v: VersionFixture, cases: RegressionCase[], drafts: HumanScoredDrafts): VersionResult {
  // Known failures (open tickets) are left out of the correctness metrics: they fail for every version alike.
  const judged = cases.filter((c) => !c.knownFailure);
  const correct = (c: RegressionCase) => matches(c.expected, { ...actualOutcome(c.input), ...(v.factual_overrides[c.id] ?? {}) });
  const wrong = judged.filter((c) => !correct(c)).map((c) => c.id);
  const factual = judged.filter(isFactual);
  const factualWrong = factual.filter((c) => wrong.includes(c.id)).map((c) => c.id);
  const flagCases = judged.filter((c) => c.should === "flag");
  const missed = flagCases.filter((c) => wrong.includes(c.id)).map((c) => c.id);

  const scored = drafts.drafts.filter((d) => v.draft_scores[d.id] !== undefined);
  const agree = scored.filter((d) => band(v.draft_scores[d.id]!, drafts.bands) === d.label).length;
  const mae = scored.reduce((a, d) => a + Math.abs(v.draft_scores[d.id]! - d.human_score), 0);

  // Operations: one run per case and draft, with its attempts; the same attempt dedup as the SLI (evaluate.ts).
  const ids = [...cases.map((c) => c.id), ...drafts.drafts.map((d) => d.id)];
  const opsOf = (id: string) => ({ ...v.operations.default, ...(v.operations.cases[id] ?? {}) });
  const runs = lastAttempts(ids.flatMap((id) => opsOf(id).attempts.map((status, i) => ({ id, attempt: i + 1, labels: { status } }))));
  const ended = runs.filter((r) => ["succeeded", "failed", "timed_out"].includes(r.labels.status!));
  const latencies = ids.map((id) => {
    const o = opsOf(id);
    return Math.round(o.latency_ms * (0.75 + 0.5 * jitter(id)) * v.operations.latency_scale);
  });
  const evidence = ids.map((id) => opsOf(id).evidence).filter((e): e is "signed" | "rejected" => e === "signed" || e === "rejected");
  const ratio = (a: number, n: number): Measured => ({ value: n ? a / n : null, n });

  return {
    label: v.label,
    version: v.version,
    cases: ids.length,
    metrics: {
      regression_correct: { ...ratio(judged.length - wrong.length, judged.length), failing: wrong },
      factual_correct: { ...ratio(factual.length - factualWrong.length, factual.length), failing: factualWrong },
      critical_misses: { value: missed.length, n: flagCases.length, failing: missed },
      human_agreement: ratio(agree, scored.length),
      human_score_mae: { value: scored.length ? mae / scored.length : null, n: scored.length },
      flow_success: ratio(ended.filter((r) => r.labels.status === "succeeded").length, ended.length),
      latency_p95_ms: { value: latencies.length ? percentile(latencies, 0.95) : null, n: latencies.length },
      cost_per_case_usd: { value: ids.length ? ids.reduce((a, id) => a + opsOf(id).cost_usd, 0) / ids.length : null, n: ids.length },
      evidence_coverage: ratio(evidence.filter((e) => e === "signed").length, evidence.length),
    },
  };
}

export type Verdict = "pass" | "regression" | "unknown";
export type MetricRow = { metric: string; label: string; unit: string; baseline: number | null; candidate: number | null; delta: number | null; nBaseline: number; nCandidate: number; verdict: Verdict; why: string; newFailures: string[]; fixed: string[] };
export type Comparison = { thresholdsVersion: string; baseline: VersionResult; candidate: VersionResult; casesCompared: number; rows: MetricRow[]; verdict: "pass" | "fail" | "inconclusive"; regressions: string[] };

const round = (n: number) => Math.round(n * 1e6) / 1e6;

export function compareVersions(base: VersionResult, cand: VersionResult, t: EvalThresholds): Comparison {
  if (base.cases !== cand.cases) throw new Error(`the versions ran different cases (${base.cases} and ${cand.cases})`);
  const rows: MetricRow[] = Object.entries(t.metrics).map(([metric, rule]) => {
    const b = base.metrics[metric];
    const c = cand.metrics[metric];
    if (!b || !c) throw new Error(`no measurement for ${metric}`);
    const newFailures = (c.failing ?? []).filter((id) => !(b.failing ?? []).includes(id));
    const fixed = (b.failing ?? []).filter((id) => !(c.failing ?? []).includes(id));
    const row: MetricRow = { metric, label: rule.label, unit: rule.unit, baseline: b.value, candidate: c.value, delta: b.value !== null && c.value !== null ? round(c.value - b.value) : null, nBaseline: b.n, nCandidate: c.n, verdict: "pass", why: "within thresholds", newFailures, fixed };
    if (b.value === null || c.value === null || b.n < rule.min_samples || c.n < rule.min_samples) return { ...row, verdict: "unknown", why: `needs ${rule.min_samples} samples on both sides` };
    const problems: string[] = [];
    if (rule.no_new_failures && newFailures.length) problems.push(`new failures: ${newFailures.join(", ")}`);
    if (rule.direction === "higher" && rule.max_drop !== undefined && b.value - c.value > rule.max_drop + 1e-9) problems.push(`dropped by ${round(b.value - c.value)} (max ${rule.max_drop})`);
    if (rule.direction === "lower" && rule.max_rise !== undefined && c.value - b.value > rule.max_rise + 1e-9) problems.push(`rose by ${round(c.value - b.value)} (max ${rule.max_rise})`);
    if (rule.max_ratio !== undefined && b.value > 0 && c.value / b.value > rule.max_ratio + 1e-9) problems.push(`${round(c.value / b.value)}x the baseline (max ${rule.max_ratio}x)`);
    if (rule.floor !== undefined && c.value < rule.floor) problems.push(`below the floor ${rule.floor}`);
    return problems.length ? { ...row, verdict: "regression", why: problems.join("; ") } : row;
  });
  const regressions = rows.filter((r) => r.verdict === "regression").map((r) => r.metric);
  const verdict = regressions.length ? "fail" : rows.some((r) => r.verdict === "unknown") ? "inconclusive" : "pass";
  return { thresholdsVersion: t.version, baseline: base, candidate: cand, casesCompared: base.cases, rows, verdict, regressions };
}

const fmt = (v: number | null, unit: string) => (v === null ? "unknown" : unit === "ratio" ? `${(v * 100).toFixed(1)}%` : unit === "usd" ? `$${v.toFixed(4)}` : unit === "ms" ? `${Math.round(v)} ms` : unit === "points" ? v.toFixed(2) : String(v));
const fmtDelta = (r: MetricRow) => (r.delta === null ? "n/a" : r.unit === "ratio" ? `${r.delta >= 0 ? "+" : ""}${(r.delta * 100).toFixed(1)} pt` : `${r.delta >= 0 ? "+" : ""}${r.unit === "ms" ? Math.round(r.delta) : r.unit === "usd" ? r.delta.toFixed(4) : r.unit === "points" ? r.delta.toFixed(2) : r.delta}`);
const vid = (v: VersionResult["version"]) => `model \`${v.model}\`, prompt \`${v.prompt}\`, skill \`${v.skill}\``;

export function renderComparison(c: Comparison): string {
  return [
    `### ${c.baseline.label} against ${c.candidate.label}: ${c.verdict.toUpperCase()}`,
    "",
    `- Baseline: ${vid(c.baseline.version)}`,
    `- Candidate: ${vid(c.candidate.version)}`,
    `- Same ${c.casesCompared} cases for both; thresholds ${c.thresholdsVersion}.${c.regressions.length ? ` Regressions: ${c.regressions.join(", ")}.` : ""}`,
    "",
    "| Metric | Baseline | Candidate | Delta | Samples (baseline / candidate) | Verdict |",
    "| --- | --- | --- | --- | --- | --- |",
    ...c.rows.map((r) => `| ${r.label} | ${fmt(r.baseline, r.unit)} | ${fmt(r.candidate, r.unit)} | ${fmtDelta(r)} | ${r.nBaseline} / ${r.nCandidate} | ${r.verdict}${r.verdict === "pass" ? "" : `: ${r.why}`} |`),
    "",
    ...c.rows.filter((r) => r.newFailures.length || r.fixed.length).flatMap((r) => [`- ${r.label}: ${r.newFailures.length ? `newly failing ${r.newFailures.join(", ")}` : "no new failures"}${r.fixed.length ? `; fixed ${r.fixed.join(", ")}` : ""}.`]),
    "",
  ].join("\n");
}

// --- Loading (fixtures and the versioned files) ------------------------------------------------------------------------

const readJson = (root: string, rel: string) => JSON.parse(fs.readFileSync(path.join(root, rel), "utf8")) as unknown;

export function loadRegressionCases(root = process.cwd()): RegressionCase[] {
  const dir = path.join(root, DATASET_DIR);
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .flatMap((f) => (JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as RegressionFile).cases);
}

export function loadEvalInputs(root = process.cwd()) {
  return {
    cases: loadRegressionCases(root),
    drafts: humanScoredDrafts.parse(readJson(root, `${AGENT_EVALS_DIR}/human-scored-drafts.json`)),
    thresholds: evalThresholds.parse(readJson(root, EVAL_THRESHOLDS_FILE)),
    baseline: evalBaseline.parse(readJson(root, EVAL_BASELINE_FILE)),
    version: (label: string) => versionFixture.parse(readJson(root, `${AGENT_EVALS_DIR}/versions/${label}.json`)),
  };
}
