import { z } from "zod";
import { canonicalJson, sha256Hex } from "@/lib/lab/signed-evidence";
import type { Charge } from "@/lib/lab-cost/ledger";
import { costOf, perSuccess, type PerSuccess } from "@/lib/lab-cost/units";
import type { Comparison, EvalThresholds } from "@/lib/slo/compare";
import { percentile } from "@/lib/slo/evaluate";
import type { OptimisationConfig } from "./config";
import { CONFIG_REF, FAMILY_ID, type Family } from "./families";

/**
 * Candidate against pinned baseline on paired measurements (KAN-220, D-425). Pure: no database, no network, no model.
 *
 * A measurement set holds, for each case, what the pinned baseline and one candidate did on the same equivalent task
 * (same case id and task digest on both sides), and whether the case is held out. Only recorded measurements are
 * compared; nothing here runs a case, so a comparison never spends anything.
 *
 * Order of judgement:
 * 1. A set measured against another baseline than the pinned one is stale: no recommendation.
 * 2. Hard gates. Any observed regression rejects the candidate, however cheap and whatever the sample size (harm seen
 *    on few cases is still harm): factual accuracy (a case the baseline got right and the candidate got wrong),
 *    critical facts, evidence coverage, reproducibility (newly failing pairs), privacy (any candidate violation) and
 *    residency (a region outside the family's allowed regions, or the pinned region when none are listed). Phase 28's
 *    comparison (D-412), when given, is a gate too: its "fail" rejects. Reliability, latency and cost beyond the
 *    Phase 28 tolerances (eval-thresholds.json) reject too.
 * 3. Too few paired or held-out cases: "insufficient sample", with the numbers needed. No recommendation.
 * 4. A gate that could not be measured on enough pairs: "needs evidence". No recommendation.
 * 5. No saving in cost per success or p95 latency of at least `minGain`: "no benefit".
 * 6. Otherwise "qualified": ranked by saving, with its tradeoffs and sample size, for a person to review.
 *
 * Unknown is never 0: a cost without a recorded price leaves the arm's cost unknown (Phase 40's costOf), and a
 * latency or rate with too few measurements is unknown.
 */

const ref = z.string().regex(CONFIG_REF);
export const armConfigSchema = z.object({ model: ref, prompt: ref, toolchain: ref, region: ref.nullable(), resources: ref }).strict();
export type ArmConfig = z.infer<typeof armConfigSchema>;

export const observationSchema = z
  .object({
    /** The case's equivalent task: what was asked, digested (sha256:…). Pairs whose digests differ are not compared. */
    taskDigest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
    /** The case's expected outcome was reached. */
    correct: z.boolean(),
    /** null: the case has no critical fact. */
    criticalFact: z.boolean().nullable(),
    /** null: no evidence expected (signing off, nothing to sign). */
    evidence: z.boolean().nullable(),
    /** null: not measured. */
    privacy: z.enum(["ok", "violation"]).nullable(),
    /** A repeat of the same case gave the same result digest; null: not measured. */
    reproducible: z.boolean().nullable(),
    /** The run ended in success (attempt-deduplicated); null: it did not end (cancelled). */
    succeeded: z.boolean().nullable(),
    latencyMs: z.number().nonnegative().nullable(),
    /** USD; null when no price was recorded (unknown, never 0). */
    costUsd: z.number().nonnegative().nullable(),
    region: ref.nullable(),
  })
  .strict();
export type Observation = z.infer<typeof observationSchema>;

export const pairSchema = z.object({ caseId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/), heldOut: z.boolean(), baseline: observationSchema, candidate: observationSchema }).strict();
export type Pair = z.infer<typeof pairSchema>;

export const measurementSetSchema = z
  .object({
    family: z.string().regex(FAMILY_ID),
    label: z.string().regex(/^[a-z0-9][a-z0-9-]{1,63}$/),
    /** Where the measurements come from (a fixture, a recorded export, Lab outcomes); never a live run started here. */
    source: z.string().min(3).max(120),
    baseline: armConfigSchema,
    candidate: armConfigSchema,
    pairs: z.array(pairSchema).max(5000),
  })
  .strict();
export type MeasurementSet = z.infer<typeof measurementSetSchema>;

export const configDigest = (c: ArmConfig) => `sha256:${sha256Hex(canonicalJson(c))}`;
export const contentDigest = (s: MeasurementSet) => `sha256:${sha256Hex(canonicalJson(s))}`;

/** Tolerances taken from Phase 28's versioned thresholds (docs/slo/eval-thresholds.json), so both phases agree. */
export type Tolerances = { version: string; reliabilityMaxDrop: number; latencyMaxRatio: number; costMaxRatio: number };
export function tolerancesFrom(t: EvalThresholds): Tolerances {
  return {
    version: t.version,
    reliabilityMaxDrop: t.metrics.flow_success?.max_drop ?? 0,
    latencyMaxRatio: t.metrics.latency_p95_ms?.max_ratio ?? 1,
    costMaxRatio: t.metrics.cost_per_case_usd?.max_ratio ?? 1,
  };
}

export const GATES = ["accuracy", "critical_facts", "evidence_coverage", "privacy", "reproducibility", "residency", "phase28"] as const;
export type GateId = (typeof GATES)[number];
export type Gate = { gate: GateId; verdict: "pass" | "regression" | "unknown"; measured: number; detail: string; cases: string[] };

export type Rate = { baseline: number | null; candidate: number | null; n: number };
export type ArmCost = { perSuccess: PerSuccess; total: number | null };
export type Metrics = {
  accuracy: Rate & { newlyWrong: number; fixed: number };
  criticalFacts: Rate;
  evidenceCoverage: Rate;
  reliability: Rate;
  latencyP50: Rate;
  latencyP95: Rate;
  cost: { baseline: ArmCost; candidate: ArmCost; saving: number | null };
  latencyGain: number | null;
};

export type ResultState = "qualified" | "rejected" | "insufficient_sample" | "needs_evidence" | "no_benefit" | "stale_baseline";
export type Sample = { pairs: number; heldOut: number; excluded: { notEquivalent: string[]; duplicate: string[] }; needed: { pairs: number; heldOut: number } };
export type CandidateResult = {
  family: string;
  label: string;
  source: string;
  baselineVersion: number;
  baseline: ArmConfig;
  candidate: ArmConfig;
  candidateDigest: string;
  state: ResultState;
  reasons: string[];
  gates: Gate[];
  metrics: Metrics;
  sample: Sample;
  tradeoffs: string[];
  tolerancesVersion: string;
  rank: number | null;
};

const round = (v: number, d = 6) => Math.round(v * 10 ** d) / 10 ** d;
const rate = (xs: boolean[]): number | null => (xs.length ? xs.filter(Boolean).length / xs.length : null);
const pct = (v: number) => `${v >= 0 ? "+" : ""}${(v * 100).toFixed(1)} %`;

function charges(arm: "baseline" | "candidate", pairs: Pair[]): Charge[] {
  return pairs.map((p) => {
    const amount = p[arm].costUsd;
    return { key: `${arm}:${p.caseId}`, source: "llm", status: amount === null ? "unknown" : "accrued", kind: "accrued_estimate", amount, currency: amount === null ? null : "USD", priceDate: null, accrued: amount, settledSoFar: 0, invoiceLines: [], note: amount === null ? "no recorded cost" : null, runId: p.caseId, experimentId: null, articleId: null };
  });
}

/** Phase 40's cost per success for one arm: the whole cost (failed runs included) over the runs that succeeded. */
function armCost(arm: "baseline" | "candidate", pairs: Pair[]): ArmCost {
  const cost = costOf(charges(arm, pairs));
  return { perSuccess: perSuccess(cost, pairs.filter((p) => p[arm].succeeded === true).length), total: cost.state === "known" ? cost.amount : null };
}

/** Pairs that measure the same equivalent task on both sides, once per case. */
export function validPairs(pairs: Pair[]): { pairs: Pair[]; notEquivalent: string[]; duplicate: string[] } {
  const seen = new Set<string>();
  const out: Pair[] = [];
  const notEquivalent: string[] = [];
  const duplicate: string[] = [];
  for (const p of pairs) {
    if (seen.has(p.caseId)) {
      duplicate.push(p.caseId);
      continue;
    }
    seen.add(p.caseId);
    if (p.baseline.taskDigest !== p.candidate.taskDigest) notEquivalent.push(p.caseId);
    else out.push(p);
  }
  // A case listed twice is ambiguous: neither copy counts.
  return { pairs: out.filter((p) => !duplicate.includes(p.caseId)), notEquivalent, duplicate: [...new Set(duplicate)] };
}

/** Pairs where a boolean measure is known on both sides, and the cases the candidate newly fails. */
function paired(pairs: Pair[], get: (o: Pair["baseline"]) => boolean | null) {
  const both = pairs.filter((p) => get(p.baseline) !== null && get(p.candidate) !== null);
  const newly = both.filter((p) => get(p.baseline) === true && get(p.candidate) === false).map((p) => p.caseId);
  const fixed = both.filter((p) => get(p.baseline) === false && get(p.candidate) === true).map((p) => p.caseId);
  return { both, newly, fixed, rate: { baseline: rate(both.map((p) => get(p.baseline)!)), candidate: rate(both.map((p) => get(p.candidate)!)), n: both.length } };
}

function latency(pairs: Pair[], q: number, min: number): Rate {
  const both = pairs.filter((p) => p.baseline.latencyMs !== null && p.candidate.latencyMs !== null);
  if (both.length < min) return { baseline: null, candidate: null, n: both.length };
  return { baseline: percentile(both.map((p) => p.baseline.latencyMs!), q), candidate: percentile(both.map((p) => p.candidate.latencyMs!), q), n: both.length };
}

export type CompareInput = {
  family: Family;
  pinned: { version: number; config: ArmConfig };
  set: MeasurementSet;
  cfg: OptimisationConfig;
  tolerances: Tolerances;
  /** Phase 28's comparison of the same two versions on the regression dataset (D-412), when there is one. */
  phase28?: Comparison | null;
};

export function compareCandidate({ family, pinned, set, cfg, tolerances, phase28 }: CompareInput): CandidateResult {
  const v = validPairs(set.pairs);
  const pairs = v.pairs;
  const heldOut = pairs.filter((p) => p.heldOut).length;
  const sample: Sample = { pairs: pairs.length, heldOut, excluded: { notEquivalent: v.notEquivalent, duplicate: v.duplicate }, needed: { pairs: cfg.minPairs, heldOut: cfg.minHeldOut } };
  const min = cfg.minHeldOut;

  const acc = paired(pairs, (o) => o.correct);
  const crit = paired(pairs, (o) => o.criticalFact);
  const ev = paired(pairs, (o) => o.evidence);
  const rep = paired(pairs, (o) => o.reproducible);
  const rel = paired(pairs, (o) => o.succeeded);
  const privacyMeasured = pairs.filter((p) => p.candidate.privacy !== null);
  const privacyViolations = privacyMeasured.filter((p) => p.candidate.privacy === "violation").map((p) => p.caseId);

  const gate = (id: GateId, measured: number, newly: string[], what: string, rateOf?: Rate): Gate => {
    if (newly.length) return { gate: id, verdict: "regression", measured, detail: `${newly.length} ${what} newly failing`, cases: newly };
    if (rateOf && rateOf.baseline !== null && rateOf.candidate !== null && rateOf.candidate < rateOf.baseline - 1e-9) return { gate: id, verdict: "regression", measured, detail: `${what} rate fell from ${pct(rateOf.baseline)} to ${pct(rateOf.candidate)}`, cases: [] };
    if (measured < min) return { gate: id, verdict: "unknown", measured, detail: `${measured} measured pairs, ${min} needed`, cases: [] };
    return { gate: id, verdict: "pass", measured, detail: "no regression", cases: [] };
  };

  // Residency: every candidate measurement must name its region, inside the allowed set.
  const allowed = family.allowedRegions.length ? family.allowedRegions : pinned.config.region ? [pinned.config.region] : [];
  const regions = [set.candidate.region, ...pairs.map((p) => p.candidate.region)];
  const outside = [...new Set(regions.filter((r): r is string => r !== null && !allowed.includes(r)))];
  const residency: Gate = outside.length
    ? { gate: "residency", verdict: "regression", measured: pairs.length, detail: `runs in ${outside.join(", ")}, outside ${allowed.join(", ") || "the allowed regions"}`, cases: pairs.filter((p) => p.candidate.region && outside.includes(p.candidate.region)).map((p) => p.caseId) }
    : !allowed.length || regions.some((r) => r === null)
      ? { gate: "residency", verdict: "unknown", measured: pairs.filter((p) => p.candidate.region !== null).length, detail: allowed.length ? "a candidate measurement names no region" : "no region is pinned or allowed for this family", cases: [] }
      : { gate: "residency", verdict: "pass", measured: pairs.length, detail: `within ${allowed.join(", ")}`, cases: [] };

  const p28: Gate = !phase28
    ? { gate: "phase28", verdict: "pass", measured: 0, detail: "no Phase 28 comparison for this family", cases: [] }
    : phase28.verdict === "fail"
      ? { gate: "phase28", verdict: "regression", measured: phase28.casesCompared, detail: `Phase 28 comparison fails: ${phase28.regressions.join(", ")}`, cases: phase28.rows.flatMap((r) => r.newFailures) }
      : phase28.verdict === "inconclusive"
        ? { gate: "phase28", verdict: "unknown", measured: phase28.casesCompared, detail: "Phase 28 comparison is inconclusive", cases: [] }
        : { gate: "phase28", verdict: "pass", measured: phase28.casesCompared, detail: `Phase 28 comparison passes (thresholds ${phase28.thresholdsVersion})`, cases: [] };

  const gates: Gate[] = [
    gate("accuracy", acc.both.length, acc.newly, "case(s)", acc.rate),
    gate("critical_facts", crit.both.length, crit.newly, "critical fact(s)", crit.rate),
    gate("evidence_coverage", ev.both.length, ev.newly, "evidence", ev.rate),
    privacyViolations.length
      ? { gate: "privacy", verdict: "regression", measured: privacyMeasured.length, detail: `${privacyViolations.length} privacy violation(s)`, cases: privacyViolations }
      : privacyMeasured.length < Math.max(min, pairs.length)
        ? { gate: "privacy", verdict: "unknown", measured: privacyMeasured.length, detail: `privacy measured on ${privacyMeasured.length} of ${pairs.length} pairs; every pair needs it`, cases: [] }
        : { gate: "privacy", verdict: "pass", measured: privacyMeasured.length, detail: "no violation", cases: [] },
    gate("reproducibility", rep.both.length, rep.newly, "reproducible case(s)", rep.rate),
    residency,
    p28,
  ];

  const lat50 = latency(pairs, 0.5, min);
  const lat95 = latency(pairs, 0.95, min);
  const base = armCost("baseline", pairs);
  const cand = armCost("candidate", pairs);
  const saving = base.perSuccess.state === "value" && cand.perSuccess.state === "value" && base.perSuccess.amount > 0 ? round((base.perSuccess.amount - cand.perSuccess.amount) / base.perSuccess.amount) : null;
  const latencyGain = lat95.baseline && lat95.candidate !== null ? round((lat95.baseline - lat95.candidate) / lat95.baseline) : null;
  const metrics: Metrics = {
    accuracy: { ...acc.rate, newlyWrong: acc.newly.length, fixed: acc.fixed.length },
    criticalFacts: crit.rate,
    evidenceCoverage: ev.rate,
    reliability: rel.rate,
    latencyP50: lat50,
    latencyP95: lat95,
    cost: { baseline: base, candidate: cand, saving },
    latencyGain,
  };

  // Tolerances shared with Phase 28: reliability, latency and cost must not worsen beyond them.
  const tolerance: string[] = [];
  if (rel.rate.baseline !== null && rel.rate.candidate !== null && rel.rate.baseline - rel.rate.candidate > tolerances.reliabilityMaxDrop + 1e-9) tolerance.push(`reliability fell from ${pct(rel.rate.baseline)} to ${pct(rel.rate.candidate)} (max drop ${tolerances.reliabilityMaxDrop})`);
  if (lat95.baseline && lat95.candidate !== null && lat95.candidate / lat95.baseline > tolerances.latencyMaxRatio + 1e-9) tolerance.push(`p95 latency ${round(lat95.candidate / lat95.baseline, 3)}x the baseline (max ${tolerances.latencyMaxRatio}x)`);
  if (base.perSuccess.state === "value" && cand.perSuccess.state === "value" && base.perSuccess.amount > 0 && cand.perSuccess.amount / base.perSuccess.amount > tolerances.costMaxRatio + 1e-9) tolerance.push(`cost per success ${round(cand.perSuccess.amount / base.perSuccess.amount, 3)}x the baseline (max ${tolerances.costMaxRatio}x)`);

  const reasons: string[] = [];
  let state: ResultState;
  const regressed = gates.filter((g) => g.verdict === "regression");
  const unknown = gates.filter((g) => g.verdict === "unknown");
  if (set.family !== family.id) throw new Error(`the measurements are for ${set.family}, not ${family.id}`);
  if (configDigest(set.baseline) !== configDigest(pinned.config)) {
    state = "stale_baseline";
    reasons.push(`Measured against another baseline than pinned version ${pinned.version}: record new paired measurements against the pinned configuration.`);
  } else if (regressed.length || tolerance.length) {
    state = "rejected";
    for (const g of regressed) reasons.push(`${g.gate.replace(/_/g, " ")}: ${g.detail}${g.cases.length ? ` (${g.cases.slice(0, 5).join(", ")}${g.cases.length > 5 ? ", …" : ""})` : ""}.`);
    reasons.push(...tolerance.map((t) => `${t}.`));
    if (saving !== null && saving > 0) reasons.push(`Rejected although ${pct(saving)} cheaper per success: a saving never outweighs a regression.`);
  } else if (pairs.length < cfg.minPairs || heldOut < cfg.minHeldOut) {
    state = "insufficient_sample";
    reasons.push(`No recommendation: ${pairs.length} paired cases (${heldOut} held out); at least ${cfg.minPairs} paired and ${cfg.minHeldOut} held out are needed (${Math.max(0, cfg.minPairs - pairs.length)} and ${Math.max(0, cfg.minHeldOut - heldOut)} more).`);
  } else if (unknown.length) {
    state = "needs_evidence";
    for (const g of unknown) reasons.push(`No recommendation: ${g.gate.replace(/_/g, " ")} unknown (${g.detail}).`);
  } else if (!((saving ?? 0) >= cfg.minGain || (latencyGain ?? 0) >= cfg.minGain)) {
    state = "no_benefit";
    reasons.push(`No recommendation: no saving of at least ${(cfg.minGain * 100).toFixed(0)} % in cost per success (${saving === null ? "unknown" : pct(-saving)}) or p95 latency (${latencyGain === null ? "unknown" : pct(-latencyGain)}).`);
  } else {
    state = "qualified";
  }

  const fmtCost = (c: ArmCost) => (c.perSuccess.state === "value" ? `${c.perSuccess.amount.toFixed(4)} USD` : c.perSuccess.state === "no_successful_run" ? "no successful run" : "unknown");
  const tradeoffs = [
    `Cost per success: ${fmtCost(base)} → ${fmtCost(cand)}${saving === null ? "" : ` (${pct(-saving)})`}.`,
    `p95 latency: ${lat95.baseline === null ? "unknown" : `${Math.round(lat95.baseline)} ms`} → ${lat95.candidate === null ? "unknown" : `${Math.round(lat95.candidate)} ms`}${latencyGain === null ? "" : ` (${pct(-latencyGain)})`}.`,
    `Accuracy: ${acc.newly.length} newly wrong, ${acc.fixed.length} fixed, of ${acc.both.length} paired cases.`,
    `Reliability: ${rel.rate.baseline === null ? "unknown" : pct(rel.rate.baseline).slice(1)} → ${rel.rate.candidate === null ? "unknown" : pct(rel.rate.candidate).slice(1)} succeeded.`,
    `Evidence coverage: ${ev.rate.baseline === null ? "unknown" : pct(ev.rate.baseline).slice(1)} → ${ev.rate.candidate === null ? "unknown" : pct(ev.rate.candidate).slice(1)}.`,
    `Region: ${pinned.config.region ?? "unknown"} → ${set.candidate.region ?? "unknown"}; resources: ${pinned.config.resources} → ${set.candidate.resources}.`,
    `Sample: ${pairs.length} paired cases, ${heldOut} held out${v.notEquivalent.length + v.duplicate.length ? `; ${v.notEquivalent.length} not equivalent and ${v.duplicate.length} duplicated left out` : ""}.`,
  ];

  return { family: family.id, label: set.label, source: set.source, baselineVersion: pinned.version, baseline: pinned.config, candidate: set.candidate, candidateDigest: configDigest(set.candidate), state, reasons, gates, metrics, sample, tradeoffs, tolerancesVersion: tolerances.version, rank: null };
}

/**
 * Ranked recommendation: qualified candidates first, by saving in cost per success (a known saving before an unknown
 * one), then by p95 latency gain, then by fewer newly wrong cases; the rest follow with why they are not recommended.
 */
export function rankCandidates(results: CandidateResult[]): CandidateResult[] {
  const qualified = results
    .filter((r) => r.state === "qualified")
    .sort((a, b) => (b.metrics.cost.saving ?? -Infinity) - (a.metrics.cost.saving ?? -Infinity) || (b.metrics.latencyGain ?? -Infinity) - (a.metrics.latencyGain ?? -Infinity) || a.metrics.accuracy.newlyWrong - b.metrics.accuracy.newlyWrong || a.label.localeCompare(b.label))
    .map((r, i) => ({ ...r, rank: i + 1 }));
  const order: ResultState[] = ["no_benefit", "needs_evidence", "insufficient_sample", "rejected", "stale_baseline"];
  const rest = results.filter((r) => r.state !== "qualified").sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state) || a.label.localeCompare(b.label)).map((r) => ({ ...r, rank: null }));
  return [...qualified, ...rest];
}

/** A Markdown summary of a ranked comparison, for the review record. */
export function renderRanking(family: Family, ranked: CandidateResult[]): string {
  return [
    `### ${family.title} (${family.id})`,
    "",
    ...ranked.flatMap((r) => [
      `- ${r.rank ? `#${r.rank} recommended` : "not recommended"}: \`${r.label}\` (model \`${r.candidate.model}\`, prompt \`${r.candidate.prompt}\`, toolchain \`${r.candidate.toolchain}\`, region \`${r.candidate.region ?? "unknown"}\`, resources \`${r.candidate.resources}\`) against pinned version ${r.baselineVersion}: ${r.state.replace(/_/g, " ")}.`,
      ...r.reasons.map((x) => `  - ${x}`),
      ...r.tradeoffs.map((x) => `  - ${x}`),
    ]),
    "",
  ].join("\n");
}
