import { z } from "zod";
import { actualOutcome, matches, type RegressionCase } from "@/lib/editorial/quality/regression";
import { canonicalJson, sha256Hex } from "@/lib/lab/signed-evidence";
import type { OutcomeRecord } from "@/lib/lab-learning/outcomes";
import { band, FACTUAL_CATEGORIES, jitter, versionFixture, type HumanScoredDrafts, type VersionFixture } from "@/lib/slo/compare";
import { lastAttempts } from "@/lib/slo/evaluate";
import { armConfigSchema, type ArmConfig, type MeasurementSet, type Observation, type Pair } from "./compare";

/**
 * Where paired measurements come from (KAN-220, D-425). Pure. Nothing here runs a case: each adapter turns what was
 * already recorded into pairs, so a comparison is free.
 *
 * - `pairsFromEvalVersions` reuses Phase 28 (D-412): the labelled quality regression cases and human-scored drafts,
 *   judged by the same deterministic quality code and version fixtures `runVersion` uses, case by case instead of
 *   aggregated. A trial fixture adds what Phase 28 does not record: the configuration (region, resources), and which
 *   cases showed a privacy violation or did not reproduce on a repeat.
 * - `pairsFromLabOutcomes` reuses Phase 39 (D-423): Lab recipe runs of two recipe versions paired by recipe and input
 *   digest (the same equivalent task), the last attempt of each run, reproducibility from repeated runs of one input.
 *   The runner records no privacy check, so Lab pairs have privacy unknown and cannot be recommended until it does.
 *
 * Held-out cases: a deterministic split by case (about 30 %, sha256 of "held-out:" and the case id or input digest),
 * the same on every run, so no candidate can be tuned on the cases that judge it.
 */

export const heldOutCase = (id: string) => parseInt(sha256Hex(`held-out:${id}`).slice(0, 2), 16) < 77;
const digest = (v: unknown) => `sha256:${sha256Hex(canonicalJson(v))}`;

export const trialFixture = z
  .object({
    label: z.string().regex(/^[a-z0-9][a-z0-9-]{1,63}$/),
    about: z.string().min(10),
    config: armConfigSchema,
    /** A Phase 28 version fixture (tests/fixtures/agent-evals/versions schema). */
    version: versionFixture,
    privacy_measured: z.boolean().default(true),
    privacy_violations: z.array(z.string()).default([]),
    reproducibility_measured: z.boolean().default(true),
    unreproducible: z.array(z.string()).default([]),
  })
  .strict();
export type TrialFixture = z.infer<typeof trialFixture>;

const isFactual = (c: RegressionCase) => (FACTUAL_CATEGORIES as readonly string[]).includes(c.category) && c.input.kind === "claim";

function evalObservation(t: TrialFixture, id: string, taskDigest: string, correct: boolean, criticalFact: boolean | null): Observation {
  const v: VersionFixture = t.version;
  const ops = { ...v.operations.default, ...(v.operations.cases[id] ?? {}) };
  const last = lastAttempts(ops.attempts.map((status, i) => ({ id, attempt: i + 1, labels: { status } })))[0]!.labels.status!;
  return {
    taskDigest,
    correct,
    criticalFact,
    evidence: ops.evidence === "signed" ? true : ops.evidence === "rejected" ? false : null,
    privacy: t.privacy_measured ? (t.privacy_violations.includes(id) ? "violation" : "ok") : null,
    reproducible: t.reproducibility_measured ? !t.unreproducible.includes(id) : null,
    succeeded: last === "succeeded" ? true : last === "failed" || last === "timed_out" ? false : null,
    // The same deterministic latency Phase 28's runVersion uses for this case.
    latencyMs: Math.round(ops.latency_ms * (0.75 + 0.5 * jitter(id)) * v.operations.latency_scale),
    costUsd: ops.cost_usd,
    region: t.config.region,
  };
}

/** Paired measurements of two Phase 28 versions on the regression cases and human-scored drafts. */
export function pairsFromEvalVersions(family: string, base: TrialFixture, cand: TrialFixture, cases: RegressionCase[], drafts: HumanScoredDrafts, source = "Phase 28 fixtures (D-412)"): MeasurementSet {
  const pairs: Pair[] = [];
  for (const c of cases) {
    // Known failures fail for every version alike (as in runVersion): they say nothing about a candidate.
    if (c.knownFailure) continue;
    const task = digest({ id: c.id, input: c.input });
    const side = (t: TrialFixture) => {
      const correct = matches(c.expected, { ...actualOutcome(c.input), ...(t.version.factual_overrides[c.id] ?? {}) });
      return evalObservation(t, c.id, task, correct, isFactual(c) ? correct : null);
    };
    pairs.push({ caseId: c.id, heldOut: heldOutCase(c.id), baseline: side(base), candidate: side(cand) });
  }
  for (const d of drafts.drafts) {
    const sb = base.version.draft_scores[d.id];
    const sc = cand.version.draft_scores[d.id];
    if (sb === undefined || sc === undefined) continue; // not measured on both sides: not a pair
    const task = digest({ id: d.id, excerpt: d.excerpt });
    pairs.push({ caseId: d.id, heldOut: heldOutCase(d.id), baseline: evalObservation(base, d.id, task, band(sb, drafts.bands) === d.label, null), candidate: evalObservation(cand, d.id, task, band(sc, drafts.bands) === d.label, null) });
  }
  return { family, label: cand.label, source, baseline: base.config, candidate: cand.config, pairs };
}

const DECISIVE = new Set(["passed", "failed"]);
const INFRA = new Set(["error", "timeout", "environment_unavailable"]);

type LabArm = { recipeId: string; recipeVersion: number; config: ArmConfig };
export type LabOptions = {
  /** Recorded cost of a run in USD (Phase 40), or null when unknown. Default: unknown. */
  runCost?: (runId: string) => number | null;
  /** The region an environment runs in, or null when unknown. Default: unknown. */
  regionOf?: (environment: string) => string | null;
};

/** Paired measurements of two recipe versions from recorded Lab outcomes, by recipe and input digest. */
export function pairsFromLabOutcomes(family: string, label: string, outcomes: OutcomeRecord[], base: LabArm, cand: LabArm, opts: LabOptions = {}): MeasurementSet {
  const runCost = opts.runCost ?? (() => null);
  const regionOf = opts.regionOf ?? (() => null);
  const byInput = (arm: LabArm) => {
    const last = new Map<string, OutcomeRecord>();
    for (const o of outcomes) {
      if (o.recipeId !== arm.recipeId || o.recipeVersion !== arm.recipeVersion) continue;
      const had = last.get(o.runId);
      if (!had || o.attempt >= had.attempt) last.set(o.runId, o);
    }
    const groups = new Map<string, OutcomeRecord[]>();
    for (const o of last.values()) groups.set(o.inputDigest, [...(groups.get(o.inputDigest) ?? []), o]);
    return groups;
  };
  const obs = (runs: OutcomeRecord[], task: string): Observation => {
    const sorted = [...runs].sort((a, b) => (a.finishedAt ?? "").localeCompare(b.finishedAt ?? "") || a.runId.localeCompare(b.runId));
    const latest = sorted.at(-1)!;
    const decisive = sorted.filter((r) => DECISIVE.has(r.outcome)).map((r) => r.outcome);
    const ms = latest.startedAt && latest.finishedAt ? Math.max(0, Date.parse(latest.finishedAt) - Date.parse(latest.startedAt)) : null;
    const costs = sorted.map((r) => runCost(r.runId));
    return {
      taskDigest: task,
      correct: latest.outcome === "passed",
      criticalFact: DECISIVE.has(latest.outcome) ? latest.outcome === "passed" : null,
      evidence: latest.evidenceId !== null && latest.session === "clean",
      privacy: null,
      reproducible: decisive.length >= 2 ? new Set(decisive).size === 1 : null,
      succeeded: DECISIVE.has(latest.outcome) ? true : INFRA.has(latest.outcome) ? false : null,
      latencyMs: ms,
      costUsd: costs.some((c) => c === null) ? null : costs.reduce<number>((a, c) => a + c!, 0),
      region: regionOf(latest.environment),
    };
  };
  const b = byInput(base);
  const c = byInput(cand);
  const pairs: Pair[] = [];
  for (const [input, runs] of [...b.entries()].sort(([x], [y]) => x.localeCompare(y))) {
    const other = c.get(input);
    if (!other) continue;
    const task = digest({ recipe: base.recipeId, input });
    pairs.push({ caseId: `input-${input.slice(7)}`, heldOut: heldOutCase(input), baseline: obs(runs, task), candidate: obs(other, base.recipeId === cand.recipeId ? task : digest({ recipe: cand.recipeId, input })) });
  }
  return { family, label, source: "Lab execution outcomes (D-423)", baseline: base.config, candidate: cand.config, pairs };
}
