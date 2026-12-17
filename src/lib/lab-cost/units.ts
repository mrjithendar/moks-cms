import type { Charge, Source } from "./ledger";

/**
 * Lab cost per run, experiment and article (KAN-219, D-424). Pure.
 *
 * A unit is one experiment (all its runs), or one run that belongs to no experiment. Its cost is every reconciled
 * charge attributed to one of its runs or to the experiment itself: failed attempts, retries and cleanup included, so
 * the cost per successful verification is the whole spend divided by the runs that passed. Its duration adds every
 * attempt's runtime and the cleanup seconds. A unit with no charge at all, an unknown charge, or charges in two
 * currencies has an unknown cost, never 0; a unit with no successful run has no cost per success ("no successful run
 * yet"), never 0 and never infinity.
 */

export type Attempt = { runId: string; attempt: number; outcome: string; startedAt: string | null; finishedAt: string | null };
export type RunLink = { runId: string; experimentId: string | null; articleId: string | null; configKey: string; model: string | null; controlsDigest: string | null; flowRunIds: string[]; cleanupSeconds: number | null };

export type Money = { amount: number; currency: string };
export type Unknown = { reason: string };

export type UnitCost =
  | { state: "known"; amount: number; currency: string; bySource: Partial<Record<Source, number>>; cloud: number | null; priceDate: string | null }
  | { state: "unknown"; reason: string; knownPart: Money | null };

export type Unit = {
  key: string;
  experimentId: string | null;
  articleIds: string[];
  configKey: string;
  controlsDigests: string[];
  runs: number;
  attempts: number;
  /** Attempts after a run's first. */
  retries: number;
  failedAttempts: number;
  successes: number;
  startedAt: string | null;
  finishedAt: string | null;
  /** Attempt runtimes plus cleanup; null when any of them is missing. */
  durationSeconds: number | null;
  cleanupSeconds: number | null;
  charges: number;
  cost: UnitCost;
};

export type PerSuccess = { state: "value"; amount: number; currency: string } | { state: "no_successful_run" } | { state: "unknown"; reason: string };

const round6 = (v: number) => Math.round(v * 1e6) / 1e6;
const seconds = (a: Attempt) => (a.startedAt && a.finishedAt ? Math.max(0, (Date.parse(a.finishedAt) - Date.parse(a.startedAt)) / 1000) : null);

/** The cost of a set of charges: known (one currency, every amount known) or unknown with why. */
export function costOf(charges: Charge[]): UnitCost {
  if (!charges.length) return { state: "unknown", reason: "No cost recorded for it: unknown, not zero.", knownPart: null };
  const currencies = new Set(charges.map((c) => c.currency).filter(Boolean) as string[]);
  const known = charges.filter((c) => c.amount !== null && c.currency);
  const knownPart = currencies.size === 1 && known.length ? { amount: round6(known.reduce((s, c) => s + c.amount!, 0)), currency: [...currencies][0]! } : null;
  const unknown = charges.filter((c) => c.amount === null || !c.currency);
  if (unknown.length) return { state: "unknown", reason: `${unknown.length} of ${charges.length} charges have no known price${unknown[0]?.note ? ` (${unknown[0].note})` : ""}.`, knownPart };
  if (currencies.size > 1) return { state: "unknown", reason: `Charges in ${[...currencies].sort().join(" and ")}: no conversion is made.`, knownPart: null };
  const bySource: Partial<Record<Source, number>> = {};
  for (const c of charges) bySource[c.source] = round6((bySource[c.source] ?? 0) + c.amount!);
  const cloudCharges = charges.filter((c) => c.source === "cloud" || c.source === "cleanup");
  return {
    state: "known",
    amount: knownPart!.amount,
    currency: knownPart!.currency,
    bySource,
    // Cloud billing arrives late: a unit with no cloud line has an unknown cloud part, not a zero one.
    cloud: cloudCharges.length ? round6(cloudCharges.reduce((s, c) => s + c.amount!, 0)) : null,
    priceDate: charges.map((c) => c.priceDate).filter(Boolean).sort().at(-1) ?? null,
  };
}

/** Cost divided by successes, or why it cannot be. */
export function perSuccess(cost: UnitCost, successes: number): PerSuccess {
  if (cost.state === "unknown") return { state: "unknown", reason: cost.reason };
  if (successes <= 0) return { state: "no_successful_run" };
  return { state: "value", amount: round6(cost.amount / successes), currency: cost.currency };
}

/** Group linked runs into units and attach their reconciled charges. Runs without a link are left out (counted). */
export function buildUnits(attempts: Attempt[], links: RunLink[], charges: Charge[]): { units: Unit[]; unlinkedRuns: number; unattributedCharges: Charge[] } {
  const linkOf = new Map(links.map((l) => [l.runId, l]));
  const runsOf = new Map<string, Attempt[]>();
  for (const a of attempts) runsOf.set(a.runId, [...(runsOf.get(a.runId) ?? []), a]);
  const unlinkedRuns = [...runsOf.keys()].filter((r) => !linkOf.has(r)).length;
  const unitOfRun = new Map<string, string>();
  const groups = new Map<string, RunLink[]>();
  for (const l of links) {
    const key = l.experimentId ? `experiment:${l.experimentId}` : `run:${l.runId}`;
    unitOfRun.set(l.runId, key);
    groups.set(key, [...(groups.get(key) ?? []), l]);
  }
  const chargesOf = new Map<string, Charge[]>();
  const unattributedCharges: Charge[] = [];
  for (const c of charges) {
    const key = (c.runId && unitOfRun.get(c.runId)) || (c.experimentId && groups.has(`experiment:${c.experimentId}`) ? `experiment:${c.experimentId}` : null);
    if (key) chargesOf.set(key, [...(chargesOf.get(key) ?? []), c]);
    else unattributedCharges.push(c);
  }
  const units: Unit[] = [...groups.entries()].map(([key, ls]) => {
    const tries = ls.flatMap((l) => runsOf.get(l.runId) ?? []);
    const runs = new Set(tries.map((t) => t.runId));
    const successes = [...runs].filter((r) => (runsOf.get(r) ?? []).some((t) => t.outcome === "passed")).length;
    const durations = tries.map(seconds);
    const cleanups = ls.map((l) => l.cleanupSeconds);
    const cleanupSeconds = cleanups.some((c) => c === null) ? null : cleanups.reduce<number>((sum, c) => sum + c!, 0);
    const durationSeconds = !tries.length || durations.some((d) => d === null) || cleanupSeconds === null ? null : round6(durations.reduce<number>((sum, d) => sum + d!, 0) + cleanupSeconds);
    const starts = tries.map((t) => t.startedAt).filter(Boolean).sort() as string[];
    const ends = tries.map((t) => t.finishedAt).filter(Boolean).sort() as string[];
    const mine = chargesOf.get(key) ?? [];
    return {
      key,
      experimentId: ls[0]!.experimentId,
      articleIds: [...new Set(ls.map((l) => l.articleId).filter(Boolean) as string[])].sort(),
      configKey: ls[0]!.configKey,
      controlsDigests: [...new Set(ls.map((l) => l.controlsDigest).filter(Boolean) as string[])].sort(),
      runs: runs.size,
      attempts: tries.length,
      retries: tries.length - runs.size,
      failedAttempts: tries.filter((t) => t.outcome !== "passed").length,
      successes,
      startedAt: starts[0] ?? null,
      // A unit with a run still going (no finish time) is not finished.
      finishedAt: ends.length === tries.length && ends.length ? ends.at(-1)! : null,
      durationSeconds,
      cleanupSeconds,
      charges: mine.length,
      cost: tries.length ? costOf(mine) : { state: "unknown", reason: "No run outcome recorded for it yet.", knownPart: null },
    };
  });
  units.sort((a, b) => (a.finishedAt ?? "9").localeCompare(b.finishedAt ?? "9") || a.key.localeCompare(b.key));
  return { units, unlinkedRuns, unattributedCharges };
}

export type ArticleCost = { articleId: string; units: number; runs: number; attempts: number; successes: number; cost: UnitCost; perSuccess: PerSuccess };

/**
 * Cost per article: every unit that worked on it (a unit that worked on two articles counts fully in each, as D-394
 * does for runs) plus charges booked to the article alone. Failed attempts are part of the cost.
 */
export function articleCosts(units: Unit[], loose: Charge[]): ArticleCost[] {
  const ids = [...new Set([...units.flatMap((u) => u.articleIds), ...(loose.map((c) => c.articleId).filter(Boolean) as string[])])].sort();
  return ids.map((articleId) => {
    const mine = units.filter((u) => u.articleIds.includes(articleId));
    const direct = loose.filter((c) => c.articleId === articleId);
    const costs = mine.map((u) => u.cost);
    const unknown = costs.find((c) => c.state === "unknown") as Extract<UnitCost, { state: "unknown" }> | undefined;
    let cost: UnitCost;
    if (unknown) cost = { state: "unknown", reason: unknown.reason, knownPart: null };
    else {
      const parts = [...(costs as Extract<UnitCost, { state: "known" }>[])];
      const extra = direct.length ? costOf(direct) : null;
      if (extra?.state === "unknown") cost = { state: "unknown", reason: extra.reason, knownPart: null };
      else {
        if (extra) parts.push(extra);
        const currencies = new Set(parts.map((p) => p.currency));
        if (!parts.length) cost = { state: "unknown", reason: "No cost recorded for it: unknown, not zero.", knownPart: null };
        else if (currencies.size > 1) cost = { state: "unknown", reason: "Costs in more than one currency: no conversion is made.", knownPart: null };
        else {
          const bySource: Partial<Record<Source, number>> = {};
          for (const p of parts) for (const [s, v] of Object.entries(p.bySource)) bySource[s as Source] = round6((bySource[s as Source] ?? 0) + v!);
          const clouds = parts.map((p) => p.cloud);
          cost = { state: "known", amount: round6(parts.reduce((s, p) => s + p.amount, 0)), currency: parts[0]!.currency, bySource, cloud: clouds.some((c) => c === null) ? null : round6(clouds.reduce<number>((sum, c) => sum + c!, 0)), priceDate: parts.map((p) => p.priceDate).filter(Boolean).sort().at(-1) ?? null };
        }
      }
    }
    const successes = mine.reduce((s, u) => s + u.successes, 0);
    return { articleId, units: mine.length, runs: mine.reduce((s, u) => s + u.runs, 0), attempts: mine.reduce((s, u) => s + u.attempts, 0), successes, cost, perSuccess: perSuccess(cost, successes) };
  });
}
