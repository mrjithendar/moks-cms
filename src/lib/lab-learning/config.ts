/**
 * Switches for learning from the Lab's execution history (KAN-218, D-423). Read from the environment; every one
 * defaults to the safe state, and the ticket's rollback is to turn the first two off (the history is kept):
 * - LAB_LEARNING_SUGGESTIONS=on lets an admin draft a recipe improvement proposal from a ranked problem (default off:
 *   the analysis is still shown, read-only, and nothing is drafted).
 * - LAB_EVIDENCE_REUSE=on lets an earlier run's signed evidence stand in for a new run when every compatibility,
 *   freshness and provenance check passes (default off: nothing is reused, every run runs).
 * - LAB_EVIDENCE_REUSE_MAX_AGE_HOURS: how old reused evidence may be (1 to 168, default 24).
 * - LAB_LEARNING_MIN_SAMPLE: decisive runs a context needs before a problem gets a confidence (3 to 100, default 5);
 *   below it the problem is shown as "insufficient data" and is never actionable.
 * - LAB_LEARNING_WINDOW_DAYS: how far back the analysis reads (1 to 180, default 30).
 * None of these is a secret.
 */
export type LearningConfig = {
  suggestions: boolean;
  reuse: boolean;
  reuseMaxAgeMs: number;
  minSample: number;
  windowDays: number;
  /** The lowest confidence (Wilson lower bound of the failure rate) that makes a problem actionable, per kind. */
  minConfidence: { deterministic: number; transient: number };
};

const int = (raw: string | undefined, def: number, min: number, max: number) => {
  const n = Number(raw ?? def);
  return Number.isFinite(n) && raw?.trim() !== "" ? Math.min(max, Math.max(min, Math.round(n))) : def;
};

export function learningConfig(env: Record<string, string | undefined> = process.env): LearningConfig {
  return {
    suggestions: (env.LAB_LEARNING_SUGGESTIONS ?? "").trim().toLowerCase() === "on",
    reuse: (env.LAB_EVIDENCE_REUSE ?? "").trim().toLowerCase() === "on",
    reuseMaxAgeMs: int(env.LAB_EVIDENCE_REUSE_MAX_AGE_HOURS, 24, 1, 168) * 3600_000,
    minSample: int(env.LAB_LEARNING_MIN_SAMPLE, 5, 3, 100),
    windowDays: int(env.LAB_LEARNING_WINDOW_DAYS, 30, 1, 180),
    minConfidence: { deterministic: 0.6, transient: 0.1 },
  };
}
