import { sha256Hex } from "@/lib/lab/signed-evidence";
import type { LearningConfig } from "./config";
import { natureOf, type OutcomeRecord } from "./outcomes";

/**
 * Recurring problems in the Lab's execution history (KAN-218, D-423). Pure: no database, no network.
 *
 * Runs are grouped into contexts by everything that makes two runs the same work in the same place: the site, the
 * recipe (id, version and digest), the environment (target/mode/kind), the toolchain digest and the input digest. Within
 * a context each failure class is one problem. A problem is:
 * - deterministic: no run of the context passed, the class is one that does not change on a retry (an exit code, an
 *   output mismatch, a missing artifact) and no other such class appears in the context (a stray timeout does not
 *   change that);
 * - transient: the same context also passed (intermittent: a flaky recipe), its failures vary, or the class is one a
 *   retry can change (a timeout, the Lab unavailable, a setup error);
 * - inconclusive: nothing was observed that judges the recipe (refused or paused before running, no step result).
 * Decisive runs are passes plus deterministic and transient failures. Confidence is the Wilson lower bound (95 %) of
 * the problem's failure rate over the context's decisive runs (inconclusive: over all its runs). Below the minimum
 * sample the state is "insufficient data": no confidence, never actionable. Problems are ranked by
 * frequency x confidence x impact, where impact is the kind's weight times the spread over subjects (capped).
 */

export const KINDS = ["deterministic", "transient", "inconclusive"] as const;
export type Kind = (typeof KINDS)[number];
export const KIND_WEIGHT: Record<Kind, number> = { deterministic: 1, transient: 0.6, inconclusive: 0.1 };
const Z = 1.96;

/** Wilson score interval of k successes in n trials (95 %). [0, 1] when n is 0. */
export function wilson(k: number, n: number): { lower: number; upper: number } {
  if (n <= 0) return { lower: 0, upper: 1 };
  const p = k / n;
  const z2 = Z * Z;
  const centre = p + z2 / (2 * n);
  const margin = Z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  const den = 1 + z2 / n;
  return { lower: Math.max(0, (centre - margin) / den), upper: Math.min(1, (centre + margin) / den) };
}

export type ContextKey = { site: string; recipeId: string; recipeVersion: number; recipeDigest: string; environment: string; toolchainDigest: string; inputDigest: string };
export const contextKeyOf = (o: ContextKey) => [o.site, `${o.recipeId}@${o.recipeVersion}`, o.recipeDigest, o.environment, o.toolchainDigest, o.inputDigest].join("|");
/** A short, stable id for a problem: the context and the failure class. */
export const problemKeyOf = (ctx: string, failureClass: string) => `p-${sha256Hex(`${ctx}#${failureClass}`).slice(0, 16)}`;

export type Problem = {
  key: string;
  context: ContextKey;
  failureClass: string;
  kind: Kind;
  intermittent: boolean;
  state: "ok" | "insufficient_data";
  /** Runs with this class. */
  frequency: number;
  /** The context's runs: all, decisive, passed, inconclusive. */
  runs: { total: number; decisive: number; passed: number; inconclusive: number };
  rate: { value: number; lower: number; upper: number } | null;
  confidence: number | null;
  impact: number;
  score: number;
  actionable: boolean;
  /** Why it is or is not actionable, in plain words. */
  note: string;
  /** The failing runs (ids), newest first: the reproducible failures a proposal links to. */
  outcomeIds: string[];
  subjects: number;
  quarantined: number;
  lastSeen: string | null;
  example: string;
};

export type Analysis = { runs: number; contexts: number; problems: Problem[]; flakyRecipes: { recipeId: string; recipeVersion: number; contexts: number }[] };

const at = (o: OutcomeRecord) => o.finishedAt ?? o.startedAt ?? "";

export function analyse(outcomes: OutcomeRecord[], cfg: Pick<LearningConfig, "minSample" | "minConfidence">): Analysis {
  const contexts = new Map<string, OutcomeRecord[]>();
  for (const o of outcomes) {
    const k = contextKeyOf(o);
    const list = contexts.get(k);
    if (list) list.push(o);
    else contexts.set(k, [o]);
  }
  const problems: Problem[] = [];
  for (const [ctxKey, runs] of contexts) {
    runs.sort((a, b) => (at(b) < at(a) ? -1 : at(b) > at(a) ? 1 : 0));
    const passed = runs.filter((r) => r.failureClass === null).length;
    const inconclusive = runs.filter((r) => natureOf(r.failureClass) === "inconclusive").length;
    const decisive = runs.length - inconclusive;
    const deterministicClasses = new Set(runs.filter((r) => natureOf(r.failureClass) === "deterministic").map((r) => r.failureClass!));
    const byClass = new Map<string, OutcomeRecord[]>();
    for (const r of runs) if (r.failureClass !== null) (byClass.get(r.failureClass) ?? byClass.set(r.failureClass, []).get(r.failureClass)!).push(r);
    const first = runs[0]!;
    for (const [failureClass, hits] of byClass) {
      const nature = natureOf(failureClass);
      const intermittent = nature !== "inconclusive" && passed > 0;
      const kind: Kind = nature === "inconclusive" ? "inconclusive" : !intermittent && nature === "deterministic" && deterministicClasses.size === 1 ? "deterministic" : "transient";
      const base = kind === "inconclusive" ? runs.length : decisive;
      const enough = base >= cfg.minSample;
      const w = wilson(hits.length, base);
      const confidence = enough ? w.lower : null;
      const subjects = new Set(hits.map((h) => h.subject ?? h.runId)).size;
      const quarantined = hits.filter((h) => h.session === "quarantined").length;
      const impact = KIND_WEIGHT[kind] * Math.min(3, 1 + 0.5 * (subjects - 1)) * (quarantined ? 1.5 : 1);
      const threshold = kind === "inconclusive" ? null : cfg.minConfidence[kind];
      const actionable = enough && threshold !== null && confidence !== null && confidence >= threshold;
      const note = !enough
        ? `insufficient data: ${base} ${kind === "inconclusive" ? "runs" : "decisive runs"}, ${cfg.minSample} needed`
        : kind === "inconclusive"
          ? "nothing ran that judges the recipe: fix the worker or approve what it asks for, not the recipe"
          : actionable
            ? kind === "deterministic"
              ? "fails the same way on every run with these inputs and this toolchain"
              : intermittent
                ? "passes and fails with the same inputs and toolchain: a flaky recipe"
                : "fails in ways a retry can change"
            : `confidence ${((confidence ?? 0) * 100).toFixed(1)} % is below ${threshold! * 100} %`;
      problems.push({
        key: problemKeyOf(ctxKey, failureClass),
        context: { site: first.site, recipeId: first.recipeId, recipeVersion: first.recipeVersion, recipeDigest: first.recipeDigest, environment: first.environment, toolchainDigest: first.toolchainDigest, inputDigest: first.inputDigest },
        failureClass,
        kind,
        intermittent,
        state: enough ? "ok" : "insufficient_data",
        frequency: hits.length,
        runs: { total: runs.length, decisive, passed, inconclusive },
        rate: base ? { value: hits.length / base, lower: w.lower, upper: w.upper } : null,
        confidence,
        impact: Math.round(impact * 100) / 100,
        score: enough && confidence !== null ? Math.round(hits.length * confidence * impact * 1000) / 1000 : 0,
        actionable,
        note,
        outcomeIds: hits.map((h) => h.id),
        subjects,
        quarantined,
        lastSeen: at(hits[0]!) || null,
        example: hits.find((h) => h.detail)?.detail ?? "",
      });
    }
  }
  problems.sort((a, b) => b.score - a.score || b.frequency - a.frequency || a.key.localeCompare(b.key));
  const flaky = new Map<string, { recipeId: string; recipeVersion: number; contexts: number }>();
  for (const p of problems) {
    if (!p.intermittent || p.state !== "ok") continue;
    const k = `${p.context.recipeId}@${p.context.recipeVersion}`;
    const f = flaky.get(k) ?? { recipeId: p.context.recipeId, recipeVersion: p.context.recipeVersion, contexts: 0 };
    f.contexts += 1;
    flaky.set(k, f);
  }
  return { runs: outcomes.length, contexts: contexts.size, problems, flakyRecipes: [...flaky.values()] };
}
