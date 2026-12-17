import { readFileSync } from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { migrationsDir } from "@/db/migrate";
import { rowsOf } from "@/db/rows";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";

/**
 * KAN-219 (D-424, migration 0133): predict cloud and AI cost per successful verification. Deterministic synthetic
 * fixtures only (built below; no real invoice, price or run): reconciliation of invoices and delayed partial charges
 * without double counting; zero successful runs, a new model and insufficient history, with no false zero; forecast
 * error against the baseline on time-separated data; suggestions that cannot bypass Phase 31 limits or change the
 * benchmark controls; the kill switch back to approved static estimates. No network, no cluster, no provider.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }), usePathname: () => "/admin/settings", useSearchParams: () => new URLSearchParams() }));
let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", () => ({ getSessionUser: async () => currentUser, requireRole: async () => currentUser, requireUser: async () => currentUser }));

const { costConfig } = await import("@/lib/lab-cost/config");
const { llmLines, reconcile, checkInvoices, totals } = await import("@/lib/lab-cost/ledger");
const { buildUnits, articleCosts, costOf, perSuccess } = await import("@/lib/lab-cost/units");
const { forecastConfig, evaluate, observations, estimate } = await import("@/lib/lab-cost/forecast");
const { buildPanel, EQUIVALENCE_GROUPS } = await import("@/lib/lab-cost/panel");
const store = await import("@/lib/lab-cost/store");
const { compileSpec, digestOf } = await import("@/lib/lab-experiments/spec");
const { reserve, reviewReservation, HARD_LIMITS } = await import("@/lib/lab-cloud/spend");
const overviewRoute = await import("@/app/api/admin/lab/costs/route");
const panelRoute = await import("@/app/api/admin/lab/costs/experiments/[id]/route");
const forecastRoute = await import("@/app/api/admin/lab/costs/experiments/[id]/forecast/route");
const invoiceRoute = await import("@/app/api/admin/lab/costs/invoices/route");
const { LabCostView } = await import("@/app/admin/settings/sections/lab-cost");
const { renderToStaticMarkup } = await import("react-dom/server");

type Unit = import("@/lib/lab-cost/units").Unit;
type AccruedLine = import("@/lib/lab-cost/ledger").AccruedLine;
type SettledLine = import("@/lib/lab-cost/ledger").SettledLine;
type EquivalenceGroup = import("@/lib/lab-cost/panel").EquivalenceGroup;

const ADMIN: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
const AUTHOR: SessionUser = { ...ADMIN, id: "author", email: "author@example.com", role: "author" };
const WHO = { id: "admin", label: "admin@example.com" };
const LAB = { id: null, label: "lab:system" };
const NOW = new Date("2026-12-10T12:00:00Z");
const ON = { ...costConfig({}), forecasting: true };
const OFF = costConfig({});
const req = (url: string, method = "GET", body?: unknown, origin = "https://jithendar.com") =>
  new Request(`https://jithendar.com${url}`, { method, headers: { origin, host: "jithendar.com", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const params = <T,>(p: T) => ({ params: Promise.resolve(p) });

// ---------- synthetic pure fixtures ----------

const DAY = 86_400_000;
const T0 = Date.parse("2026-09-01T00:00:00Z");
const at = (ms: number) => new Date(ms).toISOString();
/** One synthetic run group: `cost` in USD (null: unknown), `cloud` its cloud part, started on day `d`, one hour long. */
function unit(d: number, o: { config?: string; cost?: number | null; cloud?: number | null; successes?: number; runs?: number; controls?: string; finished?: boolean; currency?: string } = {}): Unit {
  const cost = o.cost === undefined ? 1 : o.cost;
  const currency = o.currency ?? "USD";
  return {
    key: `experiment:u-${o.config ?? "a"}-${d}`,
    experimentId: `u-${d}`,
    articleIds: [],
    configKey: o.config ?? "recipe@1/model-a",
    controlsDigests: [o.controls ?? "c".repeat(64)],
    runs: o.runs ?? 1,
    attempts: o.runs ?? 1,
    retries: 0,
    failedAttempts: (o.runs ?? 1) - (o.successes ?? 1),
    successes: o.successes ?? 1,
    startedAt: at(T0 + d * DAY),
    finishedAt: o.finished === false ? null : at(T0 + d * DAY + 3600_000),
    durationSeconds: 3600,
    cleanupSeconds: 0,
    charges: 2,
    cost: cost === null ? { state: "unknown", reason: "1 of 2 charges have no known price.", knownPart: null } : { state: "known", amount: cost, currency, bySource: { llm: cost - (o.cloud ?? cost / 2), cloud: o.cloud ?? cost / 2 }, cloud: o.cloud === undefined ? cost / 2 : o.cloud, priceDate: at(T0 + d * DAY).slice(0, 10) },
  };
}

const accrued = (key: string, amount: number | null, extra: Partial<AccruedLine> = {}): AccruedLine => ({ key, source: "cloud", runId: null, experimentId: "exp-1", articleId: null, amount, currency: "USD", priceDate: "2026-11-01", ...extra });
const line = (invoiceId: string, lineId: string, settlesKey: string | null, amount: number, final = false, extra: Partial<SettledLine> = {}): SettledLine => ({ invoiceId, lineId, settlesKey, source: "cloud", runId: null, experimentId: "exp-1", articleId: null, amount, currency: "USD", priceDate: "2026-12-03", final, ...extra });

describe("configuration", () => {
  it("defaults forecasting off (static approved estimates) and clamps the history settings", () => {
    expect(OFF).toMatchObject({ forecasting: false, minHistory: 5, windowDays: 180 });
    expect(costConfig({ LAB_COST_FORECAST: "ON", LAB_COST_MIN_HISTORY: "1", LAB_COST_WINDOW_DAYS: "99999" })).toMatchObject({ forecasting: true, minHistory: 3, windowDays: 730 });
    expect(EQUIVALENCE_GROUPS).toEqual([]); // nothing is equivalent until a reviewed pull request says so
  });
});

describe("reconciliation: known invoices and delayed partial charges, never counted twice", () => {
  it("keeps the estimate until a final line, then the invoiced sum replaces it, in any order and replayed", () => {
    const est = [accrued("cloud:bl-1", 1.0)];
    const p1 = line("inv-nov", "l1", "cloud:bl-1", 0.6);
    const p2 = line("inv-dec", "l7", "cloud:bl-1", 0.5, true);
    // Only the first partial line has arrived: the estimate holds its place (max of estimate and invoiced so far).
    const partial = reconcile(est, [p1]).charges[0]!;
    expect(partial).toMatchObject({ status: "partially_settled", kind: "accrued_estimate", amount: 1.0, settledSoFar: 0.6 });
    // The delayed final line: the invoiced sum replaces the estimate; replays and reordering change nothing.
    for (const lines of [[p1, p2], [p2, p1], [p1, p2, p1, p2, p2]]) {
      const r = reconcile([...est, ...est], lines);
      expect(r.charges).toHaveLength(1);
      expect(r.charges[0]).toMatchObject({ status: "settled", kind: "settled", amount: 1.1, currency: "USD", priceDate: "2026-12-03", accrued: 1.0 });
      expect(totals(r.charges).byCurrency.USD).toEqual({ accrued: 0, settled: 1.1, charges: 1 });
    }
    expect(reconcile([...est, ...est], [p1, p2, p1]).duplicates).toEqual({ accrued: 1, settled: 1 });
    // Partial lines exceeding the estimate count for what was invoiced.
    expect(reconcile(est, [line("i", "a", "cloud:bl-1", 1.4)]).charges[0]).toMatchObject({ status: "partially_settled", amount: 1.4 });
  });

  it("treats a partial charge with no estimate, an unknown estimate or two currencies as unknown, never 0", () => {
    expect(reconcile([], [line("i", "a", "cloud:bl-9", 0.3)]).charges[0]).toMatchObject({ status: "partially_settled", amount: null, settledSoFar: 0.3 });
    expect(reconcile([accrued("llm:r1", null, { source: "llm" })], [line("i", "a", "llm:r1", 0.3)]).charges[0]).toMatchObject({ status: "unknown", amount: null });
    expect(reconcile([accrued("cloud:x", 1)], [line("i", "a", "cloud:x", 1, false, { currency: "USD" }), line("j", "b", "cloud:x", 1, true, { currency: "EUR" })]).charges[0]).toMatchObject({ status: "unknown", amount: null, currency: null });
    // An invoice line that settles nothing accrued stands on its own, once.
    const alone = reconcile([], [line("inv-1", "tax", null, 0.2, true), line("inv-1", "tax", null, 0.2, true)]);
    expect(alone.charges).toEqual([expect.objectContaining({ key: "invoice:inv-1:tax", status: "settled", amount: 0.2 })]);
  });

  it("checks known invoices against their lines", () => {
    const inv = { invoiceId: "inv-dec", provider: "aws", currency: "USD", total: 1.5, priceDate: "2026-12-03" };
    const lines = [line("inv-dec", "l1", "cloud:a", 1.0, true), line("inv-dec", "l2", "cloud:b", 0.5, true), line("inv-dec", "l2", "cloud:b", 0.5, true)];
    expect(checkInvoices([inv], lines)[0]).toMatchObject({ state: "complete", lines: 2, linesTotal: 1.5, difference: 0 });
    expect(checkInvoices([inv], lines.slice(0, 1))[0]).toMatchObject({ state: "lines_missing", difference: 0.5 });
    expect(checkInvoices([{ ...inv, total: 1 }], lines)[0]).toMatchObject({ state: "lines_exceed" });
  });

  it("counts a LiteLLM request once and keeps an unpriced call unknown", () => {
    const rows = [
      { id: "1", requestId: "req-a", runId: "run-1", model: "m", at: "2026-11-02T10:00:00Z", costUsd: 0.2, tokens: 100 },
      { id: "2", requestId: "req-a", runId: "run-1", model: "m", at: "2026-11-02T10:00:01Z", costUsd: 0.2, tokens: 100 }, // the same booking again
      { id: "3", requestId: "req-b", runId: "run-1", model: "new-model", at: "2026-11-02T10:01:00Z", costUsd: 0, tokens: 900 }, // no price in LiteLLM
      { id: "4", requestId: null, runId: "run-1", model: "m", at: "2026-11-02T10:02:00Z", costUsd: 0, tokens: 0 }, // an empty call costs nothing
    ];
    const { lines, duplicates } = llmLines(rows, (runId) => ({ runId, experimentId: null, articleId: null }));
    expect(duplicates).toBe(1);
    expect(lines.map((l) => [l.key, l.amount])).toEqual([["llm:req-a", 0.2], ["llm:req-b", null], ["llm-row:4", 0]]);
    expect(lines.every((l) => l.currency === "USD" && l.priceDate === "2026-11-02")).toBe(true);
    const cost = costOf(reconcile(lines, []).charges);
    expect(cost).toMatchObject({ state: "unknown", knownPart: { amount: 0.2, currency: "USD" } });
  });
});

describe("cost per successful verification and article", () => {
  const attempts = [
    { runId: "r1", attempt: 1, outcome: "failed", startedAt: "2026-11-01T10:00:00Z", finishedAt: "2026-11-01T10:10:00Z" },
    { runId: "r1", attempt: 2, outcome: "passed", startedAt: "2026-11-01T10:11:00Z", finishedAt: "2026-11-01T10:21:00Z" },
    { runId: "r2", attempt: 1, outcome: "passed", startedAt: "2026-11-01T11:00:00Z", finishedAt: "2026-11-01T11:10:00Z" },
    { runId: "r3", attempt: 1, outcome: "error", startedAt: "2026-11-02T09:00:00Z", finishedAt: "2026-11-02T09:05:00Z" },
  ];
  const link = (runId: string, experimentId: string | null, articleId: string | null) => ({ runId, experimentId, articleId, configKey: "recipe@1", model: null, controlsDigest: null, flowRunIds: [], cleanupSeconds: 120 });

  it("divides the whole cost, failed attempts and retries included, by the runs that passed", () => {
    const charges = reconcile([accrued("cloud:1", 0.9), accrued("llm:a", 0.3, { source: "llm", runId: "r1" }), accrued("llm:b", 0.3, { source: "llm", runId: "r3", experimentId: null })], []).charges;
    const { units, unlinkedRuns } = buildUnits(attempts, [link("r1", "exp-1", "cal-1"), link("r2", "exp-1", "cal-1"), link("r3", null, "cal-1")], charges);
    expect(unlinkedRuns).toBe(0);
    const e1 = units.find((u) => u.key === "experiment:exp-1")!;
    expect(e1).toMatchObject({ runs: 2, attempts: 3, retries: 1, failedAttempts: 1, successes: 2, durationSeconds: 30 * 60 + 240, cost: { state: "known", amount: 1.2, cloud: 0.9 } });
    expect(perSuccess(e1.cost, e1.successes)).toEqual({ state: "value", amount: 0.6, currency: "USD" });
    const r3 = units.find((u) => u.key === "run:r3")!;
    expect(perSuccess(r3.cost, r3.successes)).toEqual({ state: "no_successful_run" });
    const [article] = articleCosts(units, []);
    expect(article).toMatchObject({ articleId: "cal-1", runs: 3, attempts: 4, successes: 2, cost: { state: "known", amount: 1.5 }, perSuccess: { state: "value", amount: 0.75 } });
  });

  it("never turns missing data into 0: no charge, no outcome, an unknown charge or a running attempt", () => {
    const none = buildUnits(attempts, [link("r1", "exp-1", null), link("r2", "exp-1", null)], []).units[0]!;
    expect(none.cost).toMatchObject({ state: "unknown", reason: expect.stringMatching(/unknown, not zero/) });
    expect(perSuccess(none.cost, none.successes)).toMatchObject({ state: "unknown" });
    const noOutcome = buildUnits([], [link("r9", null, null)], reconcile([accrued("llm:z", 0.1, { runId: "r9", source: "llm" })], []).charges).units[0]!;
    expect(noOutcome.cost.state).toBe("unknown");
    const running = buildUnits([{ ...attempts[2]!, finishedAt: null }], [link("r2", null, null)], []).units[0]!;
    expect(running).toMatchObject({ finishedAt: null, durationSeconds: null });
    expect(costOf([])).toMatchObject({ state: "unknown" });
  });
});

describe("forecasts: zero successes, a new model, insufficient history and error against the baseline", () => {
  it("reports the right state instead of a false estimate", () => {
    expect(forecastConfig("recipe@1/new-model", [unit(1)], ON)).toMatchObject({ state: "new_configuration", costPerSuccess: null });
    expect(forecastConfig("recipe@1/model-a", [1, 2, 3, 4].map((d) => unit(d)), ON)).toMatchObject({ state: "insufficient_history", costPerSuccess: null, history: { known: 4 } });
    const unknownHeavy = [1, 2, 3, 4, 5, 6].map((d) => unit(d, { cost: d % 2 ? null : 1 }));
    expect(forecastConfig("recipe@1/model-a", unknownHeavy, ON)).toMatchObject({ state: "insufficient_history", history: { known: 3, unknown: 3 } });
    const failing = [1, 2, 3, 4, 5, 6].map((d) => unit(d, { successes: 0, runs: 2 }));
    expect(forecastConfig("recipe@1/model-a", failing, ON)).toMatchObject({ state: "no_successful_history", costPerSuccess: null, reason: expect.stringMatching(/No successful verification/) });
  });

  it("forecasts failures into the cost per success, with a deterministic interval around the point", () => {
    // Every unit: 2 runs, 1 passes; costs 0.9, 1.0, 1.1, 0.9, ... → the trailing ratio is the mean cost per success.
    const units = Array.from({ length: 8 }, (_, d) => unit(d, { runs: 2, successes: 1, cost: 0.9 + (d % 3) * 0.1 }));
    const f = forecastConfig("recipe@1/model-a", units, ON);
    expect(f.state).toBe("forecast");
    expect(f.method).toBe("baseline");
    expect(f.costPerSuccess!.point).toBeCloseTo((0.9 * 3 + 1.0 * 3 + 1.1 * 2) / 8, 6);
    expect(f.costPerSuccess!.low!).toBeLessThanOrEqual(f.costPerSuccess!.point);
    expect(f.costPerSuccess!.high!).toBeGreaterThanOrEqual(f.costPerSuccess!.point);
    expect(f.costPerSuccess!.high! - f.costPerSuccess!.low!).toBeGreaterThan(0);
    expect(forecastConfig("recipe@1/model-a", units, ON)).toEqual(f); // seeded: the same history gives the same interval
    expect(f).toMatchObject({ currency: "USD", priceDate: units.at(-1)!.cost.state === "known" ? (units.at(-1)!.cost as { priceDate: string }).priceDate : null });
  });

  it("reports MAE and MAPE of the candidate against the baseline on time-separated held-out units", () => {
    // Prices fell by half from unit 6 on: the recency-weighted candidate should track it better than the trailing baseline.
    const units = Array.from({ length: 12 }, (_, d) => unit(d, { cost: d < 6 ? 2 : 1 }));
    const f = forecastConfig("recipe@1/model-a", units, ON);
    expect(f.evaluation).toMatchObject({ holdout: 4, evaluated: 4, better: "candidate" });
    expect(f.evaluation.baseline.mae!).toBeGreaterThan(f.evaluation.candidate.mae!);
    expect(f.evaluation.baseline.mape!).toBeGreaterThan(0);
    expect(f.method).toBe("candidate");
    // Steady prices: the candidate does not beat the baseline, which stays the method (interpretable by default).
    const steady = forecastConfig("recipe@1/model-a", Array.from({ length: 12 }, (_, d) => unit(d, { cost: 1 })), ON);
    expect(steady.method).toBe("baseline");
    expect(steady.evaluation.better).toBe("tie");
  });

  it("trains each held-out unit only on units that finished before it started", () => {
    const { obs } = observations(Array.from({ length: 8 }, (_, d) => unit(d)));
    // Move the last unit's start back to day 3.5: only 4 units had finished by then, fewer than the 5 required.
    const last = { ...obs.at(-1)!, startedAt: at(T0 + 3.5 * DAY) };
    const e = evaluate([...obs.slice(0, -1), last], ON, "x");
    expect(e.skippedShortHistory).toBeGreaterThanOrEqual(1);
    expect(e.points.map((p) => p.key)).not.toContain(last.key);
    // An interval with too few successes in the resamples is unbounded above, not a made-up number.
    const sparse = Array.from({ length: 6 }, (_, d) => unit(d, { successes: d === 5 ? 1 : 0, runs: 3 }));
    expect(estimate(observations(sparse).obs, "baseline", (o) => o.cost, ON, "y")).toMatchObject({ point: 6, high: null });
  });
});

describe("pre-approval panel (pure): budget, suggestions and the kill switch", () => {
  const CONTROLS = "c".repeat(64);
  const exp = { experimentId: "plan-1", status: "ready_for_approval", recipeId: "recipe", recipeVersion: 1, controlsDigest: CONTROLS, verifications: 3 };
  const history = [
    ...Array.from({ length: 6 }, (_, d) => unit(d, { config: "recipe@1/model-a", cost: 1, cloud: 0.4 })),
    ...Array.from({ length: 6 }, (_, d) => unit(d, { config: "recipe@1/model-b", cost: 0.5, cloud: 0.2 })),
    ...Array.from({ length: 6 }, (_, d) => unit(d, { config: "recipe@1/model-c", cost: 0.3, cloud: 0.1, controls: "d".repeat(64) })),
  ];
  const group: EquivalenceGroup = { id: "lambda-models", controlsDigest: CONTROLS, members: ["recipe@1/model-a", "recipe@1/model-b", "recipe@1/model-c"], reviewedIn: "synthetic test group" };
  const budget = { state: "ok" as const, tenant: "team-a", currency: "USD" as const, perExperiment: 5, remainingToday: 5, remainingMonth: 5, remaining: 5 };
  const noStatic = { state: "none" as const, reason: "No spend reservation exists for this experiment yet." };

  it("forecasts the planned rounds and suggests only reviewed equivalents run under the same controls", () => {
    const p = buildPanel({ experiment: exp, configKey: "recipe@1/model-a", units: history, cfg: ON, groups: [group], budget, staticEstimate: noStatic });
    expect(p.totals).toMatchObject({ currency: "USD", cost: { point: 3 }, cloud: { point: 1.2 } });
    expect(p.budget.fits).toBe(true);
    expect(p.reservationEstimateUsd).toBe(1.2);
    expect(p.suggestions.map((s) => s.configKey)).toEqual(["recipe@1/model-b"]);
    expect(p.suggestions[0]).toMatchObject({ savingPerSuccess: 0.5, withinBudget: true, recommended: true });
    expect(p.excluded).toEqual([expect.objectContaining({ configKey: "recipe@1/model-c", reason: expect.stringMatching(/controls digest/) })]);
    // A group reviewed for other controls than the experiment's suggests nothing: that would change the benchmark.
    const other = buildPanel({ experiment: { ...exp, controlsDigest: "e".repeat(64) }, configKey: "recipe@1/model-a", units: history, cfg: ON, groups: [group], budget, staticEstimate: noStatic });
    expect(other.suggestions).toEqual([]);
    expect(other.excluded.every((x) => /change the controls/.test(x.reason))).toBe(true);
  });

  it("marks a cheaper configuration over the remaining budget as not recommended and flags the overrun", () => {
    const tight = { ...budget, remaining: 0.5 };
    const p = buildPanel({ experiment: exp, configKey: "recipe@1/model-a", units: history, cfg: ON, groups: [group], budget: tight, staticEstimate: noStatic });
    expect(p.budget.fits).toBe(false);
    expect(p.manualReview).toBe(true);
    expect(p.suggestions[0]).toMatchObject({ configKey: "recipe@1/model-b", withinBudget: false, recommended: false });
  });

  it("asks for manual review and gives no reservation estimate when the cost is unknown", () => {
    const fresh = buildPanel({ experiment: exp, configKey: "recipe@1/model-z", units: history, cfg: ON, groups: [group], budget, staticEstimate: noStatic });
    expect(fresh).toMatchObject({ manualReview: true, totals: null, reservationEstimateUsd: null, budget: { fits: null } });
    expect(fresh.reasons.join(" ")).toMatch(/Never run with this configuration/);
    const noCloud = history.map((u) => (u.configKey === "recipe@1/model-a" ? { ...u, cost: { ...(u.cost as Extract<Unit["cost"], { state: "known" }>), cloud: null } } : u));
    const p = buildPanel({ experiment: exp, configKey: "recipe@1/model-a", units: noCloud, cfg: ON, groups: [], budget, staticEstimate: noStatic });
    expect(p).toMatchObject({ manualReview: true, reservationEstimateUsd: null, budget: { fits: null } });
  });

  it("with forecasting off shows only the approved static estimate, and manual review without one", () => {
    const approved = { state: "approved" as const, amount: 2, currency: "USD" as const, source: "Phase 31 reservation (reserved)" };
    const p = buildPanel({ experiment: exp, configKey: "recipe@1/model-a", units: history, cfg: OFF, groups: [group], budget, staticEstimate: approved });
    expect(p).toMatchObject({ forecasting: false, forecast: null, totals: null, suggestions: [], manualReview: false, reservationEstimateUsd: 2, budget: { fits: true } });
    const none = buildPanel({ experiment: exp, configKey: "recipe@1/model-a", units: history, cfg: OFF, groups: [group], budget, staticEstimate: noStatic });
    expect(none).toMatchObject({ manualReview: true, reservationEstimateUsd: null });
    expect(none.reasons[0]).toMatch(/reviews the cost by hand/);
  });
});

// ---------- database: migration, ledger, panel against Phase 31 and Phase 32 ----------

const D = `sha256:${"a".repeat(64)}`;
let db: Db;
let accountId: string;
const spec = (experimentId: string) => {
  const c = compileSpec({ recipeId: "aws-lambda-python-vs-go", experimentId, teardownOwner: "owner@example.com", budgetUsd: 5 }, new Date("2026-08-01T00:00:00Z"));
  if (!c.ok) throw new Error(c.problems.join("; "));
  return c;
};
const CONTROLS = digestOf(spec("x-probe").spec.controls);
const CONFIG = "aws-lambda-python-vs-go@1";

async function experiment(experimentId: string, status: string, calendarItemId: string | null) {
  const c = spec(experimentId);
  const approved = ["approved", "queued"].includes(status) ? { approvedDigest: c.digest, approvedBy: "owner@example.com", approvedAt: new Date("2026-08-02T00:00:00Z") } : {};
  await db.insert(schema.labExperiment).values({ experimentId, title: c.spec.title, recipeId: "aws-lambda-python-vs-go", recipeVersion: 1, calendarItemId, accountId, region: "eu-central-1", spec: c.spec as unknown as Record<string, unknown>, specDigest: c.digest, status, teardownOwner: "owner@example.com", deadline: new Date("2027-01-31T00:00:00Z"), ...approved });
}
async function outcome(runId: string, attempt: number, result: string, start: string, minutes: number) {
  const s = new Date(start);
  await db.insert(schema.labExecutionOutcome).values({ runId, attempt, site: "jithendar.com", recipeId: "aws-lambda-python-vs-go", recipeVersion: 1, recipeDigest: D, environment: "aws/real/cloud", toolchainDigest: D, inputDigest: D, outcome: result, failureClass: result === "passed" ? null : "exit:1:measure", startedAt: s, finishedAt: new Date(s.getTime() + minutes * 60_000), recordedAt: new Date(s.getTime() + minutes * 60_000) });
}
async function usage(runId: string, requestId: string | null, costUsd: number, tokens: number, atIso: string) {
  await db.execute(sql`insert into seo_llm_usage (at, provider, model, purpose, prompt_version, request_id, input_tokens, output_tokens, cost_usd, outcome, run_id)
    values (${atIso}::timestamptz, 'litellm', 'model-a', 'lab_research', 'v1', ${requestId}, ${tokens}, 0, ${costUsd}, 'ok', ${runId})`);
}
/** Six finished history experiments (synthetic): two runs each, one retried after a failure; LLM 0.5 + cloud 1.0 each. */
async function seedHistory() {
  for (let i = 1; i <= 6; i++) {
    const id = `hist-${i}`;
    const day = `2026-11-${String(i * 3).padStart(2, "0")}`;
    await experiment(id, "queued", i <= 3 ? "cal-a" : "cal-b");
    await outcome(`${id}-r1`, 1, "failed", `${day}T08:00:00Z`, 10);
    await outcome(`${id}-r1`, 2, "passed", `${day}T08:15:00Z`, 10);
    await outcome(`${id}-r2`, 1, "passed", `${day}T09:00:00Z`, 10);
    for (const r of ["r1", "r2"]) await store.linkRun({ runId: `${id}-${r}`, experimentId: id, configKey: CONFIG, controlsDigest: CONTROLS, flowRunIds: [`flow-${id}-${r}`], cleanupSeconds: 60 }, { db, by: "lab:system" });
    await usage(`flow-${id}-r1`, `req-${id}-1`, 0.3, 500, `${day}T08:05:00Z`);
    await usage(`flow-${id}-r1`, `req-${id}-1`, 0.3, 500, `${day}T08:05:02Z`); // booked twice by a retry: counted once
    await usage(`flow-${id}-r2`, `req-${id}-2`, 0.2, 400, `${day}T09:05:00Z`);
    await db.insert(schema.labCloudCharge).values({ billingLineId: `bl-${id}`, accountId, tenant: "team-a", experimentId: id, amountUsd: "1.0", usageDate: day });
  }
}

beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values([
    { id: "admin", name: "Admin", email: "admin@example.com", role: "admin" },
    { id: "author", name: "Author", email: "author@example.com", role: "author" },
  ]);
  currentUser = ADMIN;
  const [a] = await db.insert(schema.labCloudAccount).values({ name: "Sandbox A", provider: "aws", accountRef: "111122223333", regions: ["eu-central-1"], scope: "team-a", status: "enabled", approvedBy: "owner@example.com", approvedAt: new Date("2026-08-01T00:00:00Z"), trustRef: "arn:aws:iam::111122223333:role/moks-lab-broker" }).returning();
  accountId = a!.id;
  await db.insert(schema.labCloudBudget).values({ tenant: "team-a", experimentUsd: "5", dailyUsd: "10", monthlyUsd: "50" });
});
afterEach(() => {
  setDbForTests(undefined);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("migration 0133 (KAN-219)", () => {
  const statements = (file: string) =>
    readFileSync(file, "utf8")
      .split("--> statement-breakpoint")
      .map((x) => x.trim())
      .filter(Boolean);
  const UP = path.resolve(migrationsDir(), "0133_lab_cost_forecast.sql");
  const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0133_lab_cost_forecast.down.sql");
  const run = async (file: string) => {
    for (const s of statements(file)) await db.execute(sql.raw(s));
  };
  const hasTable = async (n: string) => rowsOf(await db.execute(sql`select 1 from information_schema.tables where table_name = ${n}`)).length > 0;

  it("refuses a numberless known forecast, a number on an unknown one and a line stored twice; applies twice and rolls back", async () => {
    const fc = (state: string, point: string, currency: string) => db.execute(sql.raw(`insert into lab_cost_forecast (experiment_id, config_key, method, state, currency, verifications, point) values ('e', 'k@1', 'baseline', '${state}', ${currency}, 1, ${point})`));
    await expect(fc("forecast", "null", "'USD'")).rejects.toThrow();
    await expect(fc("unknown", "0", "null")).rejects.toThrow(); // unknown is never stored as 0
    await expect(fc("forecast", "1", "'usd'")).rejects.toThrow();
    await fc("forecast", "1.5", "'USD'");
    await fc("unknown", "null", "null");
    await db.execute(sql`insert into lab_cost_invoice (invoice_id, provider, currency, total, price_date) values ('inv', 'aws', 'USD', 1, '2026-12-01')`);
    const ln = () => db.execute(sql`insert into lab_cost_invoice_line (invoice_id, line_id, source, amount) values ('inv', 'l1', 'cloud', 1)`);
    await ln();
    await expect(ln()).rejects.toThrow();
    await expect(db.execute(sql`insert into lab_cost_run_link (run_id, config_key) values ('r', 'Bad Key')`)).rejects.toThrow();
    await run(UP);
    await run(DOWN);
    for (const t of ["lab_cost_run_link", "lab_cost_invoice", "lab_cost_invoice_line", "lab_cost_forecast"]) expect(await hasTable(t)).toBe(false);
    expect(await hasTable("lab_cloud_charge")).toBe(true);
    expect(await hasTable("lab_execution_outcome")).toBe(true);
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name = '0133_lab_cost_forecast.sql'`))).toHaveLength(0);
    await run(UP);
    expect(await hasTable("lab_cost_forecast")).toBe(true);
  });
});

describe("ledger from the database: LiteLLM usage, Phase 31 billing, Phase 39 outcomes and settled invoices", () => {
  it("joins usage, billing, durations, retries and cleanup per run group and article, each request once", async () => {
    await seedHistory();
    const ledger = await store.loadLedger({ db, cfg: ON, now: NOW });
    expect(ledger.duplicates.llm).toBe(6);
    expect(ledger.units).toHaveLength(6);
    const u = ledger.units[0]!;
    expect(u).toMatchObject({ key: "experiment:hist-1", runs: 2, attempts: 3, retries: 1, failedAttempts: 1, successes: 2, durationSeconds: 30 * 60 + 120, cost: { state: "known", amount: 1.5, currency: "USD", cloud: 1.0, bySource: { llm: 0.5, cloud: 1.0 } } });
    expect(ledger.articles).toEqual([
      expect.objectContaining({ articleId: "cal-a", successes: 6, cost: expect.objectContaining({ amount: 4.5 }), perSuccess: { state: "value", amount: 0.75, currency: "USD" } }),
      expect.objectContaining({ articleId: "cal-b", successes: 6, perSuccess: { state: "value", amount: 0.75, currency: "USD" } }),
    ]);
    expect(ledger.totals.byCurrency.USD).toEqual({ accrued: 9, settled: 0, charges: 18 });
  });

  it("reconciles an invoice whose lines arrive late and partly, replayed, without double counting", async () => {
    await seedHistory();
    const first = { invoiceId: "inv-2026-11", provider: "aws", currency: "USD", total: 0.6, priceDate: "2026-12-01", lines: [{ lineId: "l1", settlesKey: "cloud:bl-hist-1", source: "cloud", amount: 0.6 }] };
    expect(await store.recordInvoice(WHO, first, { db })).toEqual({ invoiceId: "inv-2026-11", recorded: 1, duplicates: 0 });
    let h1 = (await store.loadLedger({ db, cfg: ON, now: NOW })).charges.find((c) => c.key === "cloud:bl-hist-1")!;
    expect(h1).toMatchObject({ status: "partially_settled", amount: 1.0, settledSoFar: 0.6 });
    const late = { invoiceId: "inv-2026-12", provider: "aws", currency: "USD", total: 0.55, priceDate: "2026-12-08", lines: [{ lineId: "l1", settlesKey: "cloud:bl-hist-1", source: "cloud", amount: 0.55, final: true }] };
    await store.recordInvoice(WHO, late, { db });
    expect(await store.recordInvoice(WHO, late, { db })).toMatchObject({ recorded: 0, duplicates: 1 }); // replayed
    expect(await store.recordInvoice(WHO, first, { db })).toMatchObject({ recorded: 0, duplicates: 1 });
    const ledger = await store.loadLedger({ db, cfg: ON, now: NOW });
    h1 = ledger.charges.find((c) => c.key === "cloud:bl-hist-1")!;
    expect(h1).toMatchObject({ status: "settled", kind: "settled", amount: 1.15, priceDate: "2026-12-08" });
    expect(ledger.units[0]!.cost).toMatchObject({ state: "known", amount: 1.65 });
    expect(ledger.totals.byCurrency.USD).toEqual({ accrued: 8.0, settled: 1.15, charges: 18 });
    expect(ledger.invoices.map((i) => i.state)).toEqual(["complete", "complete"]);
    // A line already stored with other figures, or the invoice id with another total, is refused, not replaced.
    await expect(store.recordInvoice(WHO, { ...late, lines: [{ ...late.lines[0]!, amount: 0.9 }] }, { db })).rejects.toMatchObject({ status: 409 });
    await expect(store.recordInvoice(WHO, { ...late, total: 9 }, { db })).rejects.toMatchObject({ status: 409 });
    const audits = rowsOf<{ action: string }>(await db.execute(sql`select action from audit_log where action = 'lab.cost.invoice.record'`));
    expect(audits.length).toBe(4);
  });

  it("refuses to move a run's attribution silently", async () => {
    await store.linkRun({ runId: "r-1", configKey: CONFIG }, { db });
    expect(await store.linkRun({ runId: "r-1", configKey: CONFIG }, { db })).toEqual({ created: false });
    await expect(store.linkRun({ runId: "r-1", configKey: `${CONFIG}/other` }, { db })).rejects.toMatchObject({ status: 409 });
  });
});

describe("pre-approval panel from the database, against Phase 31 budgets and Phase 32 experiments", () => {
  it("forecasts an experiment's planned rounds, never reserves, never changes its specification, and cannot pass Phase 31 limits", async () => {
    await seedHistory();
    await experiment("plan-1", "ready_for_approval", "cal-c");
    const [before] = await db.select().from(schema.labExperiment).where(eq(schema.labExperiment.experimentId, "plan-1"));
    const groups: EquivalenceGroup[] = [{ id: "lambda-models", controlsDigest: CONTROLS, members: [CONFIG, `${CONFIG}/model-b`], reviewedIn: "synthetic test group" }];
    const panel = await store.experimentPanel("plan-1", { db, cfg: ON, now: NOW, groups });
    expect(panel).toMatchObject({ forecasting: true, verifications: 3, configKey: CONFIG, forecast: { state: "forecast", currency: "USD", method: "baseline" } });
    expect(panel.forecast!.costPerSuccess).toEqual({ point: 0.75, low: 0.75, high: 0.75 });
    expect(panel.totals).toMatchObject({ cost: { point: 2.25 }, cloud: { point: 1.5, high: 1.5 }, durationSeconds: { point: 2880 } }); // (2 × 10 + 10 min runs + 2 min cleanup) ÷ 2 passes × 3 rounds
    expect(panel.budget).toMatchObject({ state: "ok", tenant: "team-a", remaining: 5, fits: true });
    expect(panel.excluded).toEqual([expect.objectContaining({ configKey: `${CONFIG}/model-b`, reason: expect.stringMatching(/Never run/) })]);
    expect(panel.reservationEstimateUsd).toBe(1.5);
    const [after] = await db.select().from(schema.labExperiment).where(eq(schema.labExperiment.experimentId, "plan-1"));
    expect(after!.specDigest).toBe(before!.specDigest);
    expect(after!.spec).toEqual(before!.spec);
    expect(after!.status).toBe("ready_for_approval");
    expect(await db.select().from(schema.labCloudReservation)).toEqual([]);
    // The Phase 31 limits still decide: with this month's budget almost spent, the forecast's estimate is refused.
    await db.update(schema.labCloudBudget).set({ monthlyUsd: "10" }).where(eq(schema.labCloudBudget.tenant, "team-a"));
    await db.insert(schema.labCloudCharge).values({ billingLineId: "bl-december", accountId, tenant: "team-a", experimentId: null, amountUsd: "9.0", usageDate: "2026-12-05" });
    const tight = await store.experimentPanel("plan-1", { db, cfg: ON, now: NOW, groups });
    expect(tight.budget).toMatchObject({ remaining: 1, fits: false });
    expect(tight.manualReview).toBe(true);
    const r = await reserve(LAB, { experimentId: "plan-1", accountId, estimateUsd: tight.reservationEstimateUsd }, { now: NOW });
    expect(r).toMatchObject({ status: "refused", reason: expect.stringMatching(/monthly budget/) });
    // And hard limits are Phase 31's alone: nothing in the panel raises them.
    expect(await reserve(LAB, { experimentId: "plan-1", accountId, estimateUsd: 0.5, limits: { maxResources: HARD_LIMITS.maxResources + 1 } }, { now: NOW })).toMatchObject({ status: "refused", reason: expect.stringMatching(/hard limits/) });
  });

  it("with forecasting off uses the approved static estimate of the reservation, and asks for manual review without one", async () => {
    await seedHistory();
    await experiment("plan-2", "ready_for_approval", null);
    const off = await store.experimentPanel("plan-2", { db, cfg: OFF, now: NOW });
    expect(off).toMatchObject({ forecasting: false, forecast: null, manualReview: true, reservationEstimateUsd: null });
    const res = await reserve(LAB, { experimentId: "plan-2", accountId }, { now: NOW });
    expect(res.status).toBe("needs_review");
    await reviewReservation(WHO, res.reservationId!, 2.5, { now: NOW });
    const approved = await store.experimentPanel("plan-2", { db, cfg: OFF, now: NOW });
    expect(approved).toMatchObject({ manualReview: false, staticEstimate: { state: "approved", amount: 2.5 }, reservationEstimateUsd: 2.5, suggestions: [] });
  });

  it("records a forecast apart from accrued and settled amounts, and an unknown one without a number", async () => {
    await seedHistory();
    await experiment("plan-3", "draft", null);
    const { forecast } = await store.recordForecast(WHO, "plan-3", { db, cfg: ON, now: NOW });
    expect(forecast).toMatchObject({ state: "forecast", method: "baseline", currency: "USD", point: 2.25, verifications: 3, priceDate: "2026-11-18" });
    const unknown = await store.recordForecast(WHO, "plan-3", { db, cfg: ON, now: NOW, configKey: `${CONFIG}/new-model` });
    expect(unknown.forecast).toMatchObject({ state: "unknown", point: null, low: null, high: null, currency: null });
    const audits = rowsOf<{ action: string }>(await db.execute(sql`select action from audit_log where action = 'lab.cost.forecast.record'`));
    expect(audits).toHaveLength(2);
    expect((await store.listForecasts({ db, experimentId: "plan-3" })).length).toBe(2);
  });
});

describe("admin API and the Lab page", () => {
  it("serves the overview and panel to admins only, records invoices and forecasts, refuses cross-site writes", async () => {
    vi.stubEnv("LAB_COST_FORECAST", "on");
    await seedHistory();
    await experiment("plan-4", "waiting_for_prerequisites", null);
    const overview = await overviewRoute.GET(req("/api/admin/lab/costs"));
    expect(overview.status).toBe(200);
    const body = (await overview.json()) as { forecasting: boolean; configs: { configKey: string; forecast: { state: string } }[]; panels: { experimentId: string }[]; pooled: { evaluated: number } };
    expect(body.forecasting).toBe(true);
    expect(body.configs).toEqual([expect.objectContaining({ configKey: CONFIG, forecast: expect.objectContaining({ state: "forecast" }) })]);
    expect(body.panels.map((p) => p.experimentId)).toEqual(["plan-4"]);
    const panel = await panelRoute.GET(req("/api/admin/lab/costs/experiments/plan-4"), params({ id: "plan-4" }));
    expect(panel.status).toBe(200);
    expect((await panelRoute.GET(req("/api/admin/lab/costs/experiments/none"), params({ id: "none" }))).status).toBe(404);
    const inv = { invoiceId: "inv-1", provider: "aws", currency: "USD", total: 1, priceDate: "2026-12-01", lines: [{ lineId: "a", settlesKey: "cloud:bl-hist-2", source: "cloud", amount: 1, final: true }] };
    expect((await invoiceRoute.POST(req("/api/admin/lab/costs/invoices", "POST", inv))).status).toBe(201);
    expect((await invoiceRoute.POST(req("/api/admin/lab/costs/invoices", "POST", { ...inv, currency: "usd" }))).status).toBe(400);
    expect((await invoiceRoute.POST(req("/api/admin/lab/costs/invoices", "POST", inv, "https://evil.example"))).status).toBe(403);
    expect((await forecastRoute.POST(req("/api/admin/lab/costs/experiments/plan-4/forecast", "POST", {}), params({ id: "plan-4" }))).status).toBe(201);
    currentUser = AUTHOR;
    expect((await overviewRoute.GET(req("/api/admin/lab/costs"))).status).toBe(403);
    expect((await panelRoute.GET(req("/api/admin/lab/costs/experiments/plan-4"), params({ id: "plan-4" }))).status).toBe(403);
    expect((await invoiceRoute.POST(req("/api/admin/lab/costs/invoices", "POST", inv))).status).toBe(403);
  });

  it("renders unknown as unknown, never as 0, and the static-estimate state when forecasting is off", async () => {
    await seedHistory();
    await experiment("plan-5", "draft", null);
    await store.linkRun({ runId: "lonely", configKey: `${CONFIG}/new-model` }, { db });
    const on = await store.costOverview({ db, cfg: ON, now: NOW });
    const html = renderToStaticMarkup(LabCostView({ data: { data: on, forecasting: true, error: null } }));
    expect(html).toContain("Cost forecasts");
    expect(html).toContain("Insufficient history"); // a linked run with no outcome yet: its cost is unknown, not 0
    expect(html).toContain("0 finished unit(s) with a known cost");
    expect(html).toContain("Record forecast");
    expect(html).toContain("0.7500 USD");
    const off = await store.costOverview({ db, cfg: OFF, now: NOW });
    const offHtml = renderToStaticMarkup(LabCostView({ data: { data: off, forecasting: false, error: null } }));
    expect(offHtml).toContain("Static estimates");
    expect(offHtml).toContain("Manual review");
    expect(offHtml).toContain("No approved static estimate");
    expect(offHtml).not.toContain("Cheaper equivalent");
    expect(off.configs.every((c) => c.forecast === null)).toBe(true);
  });
});
