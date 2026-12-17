/**
 * Switches for model and recipe optimisation recommendations (KAN-220, D-425). Read from the environment; none is a
 * secret, and every one defaults to the safe state.
 * - MODEL_OPT_TRIALS=on lets an admin start, apply and promote a rollout of an approved recommendation (a candidate
 *   trial). Default off, the ticket's rollback state: the pinned configuration stays in force, no trial can start or
 *   advance, and Reverse / Stop trials and restore pinned still work. Comparisons, rankings and reviews are read or
 *   recorded either way: they change no configuration.
 * - MODEL_OPT_MIN_PAIRS: paired cases (the same equivalent task for baseline and candidate) a comparison needs before
 *   it can recommend anything (10 to 1000, default 30); below it the state is "insufficient sample".
 * - MODEL_OPT_MIN_HELD_OUT: held-out paired cases among them (5 to 500, default 10). Each gate also needs at least
 *   this many measured pairs, or it is unknown.
 * Nothing here calls a model or starts an evaluation: comparisons read recorded measurements only.
 */
export type OptimisationConfig = {
  trials: boolean;
  minPairs: number;
  minHeldOut: number;
  /** A benefit counts from this relative saving of cost per success or of p95 latency (1 %). */
  minGain: number;
};

const int = (raw: string | undefined, def: number, min: number, max: number) => {
  const n = Number(raw ?? def);
  return Number.isFinite(n) && raw?.trim() !== "" ? Math.min(max, Math.max(min, Math.round(n))) : def;
};

export function optimisationConfig(env: Record<string, string | undefined> = process.env): OptimisationConfig {
  return {
    trials: (env.MODEL_OPT_TRIALS ?? "").trim().toLowerCase() === "on",
    minPairs: int(env.MODEL_OPT_MIN_PAIRS, 30, 10, 1000),
    minHeldOut: int(env.MODEL_OPT_MIN_HELD_OUT, 10, 5, 500),
    minGain: 0.01,
  };
}
