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
 * KAN-220 (D-425, migration 0134): validate model and recipe optimisation recommendations. Deterministic synthetic
 * fixtures only (tests/fixtures/model-optimisation, built on Phase 28's version fixtures and labelled cases): a cheaper
 * candidate that regresses critical facts, privacy, reproducibility, evidence coverage or residency is rejected; an
 * inadequate sample gives no recommendation; one candidate qualifies; approval rejection, controlled rollout through the
 * configuration owner and reversal keep every historical model reference. No model, no network, no spend.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }), usePathname: () => "/admin/settings", useSearchParams: () => new URLSearchParams() }));
let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", () => ({ getSessionUser: async () => currentUser, requireRole: async () => currentUser, requireUser: async () => currentUser }));

const { optimisationConfig } = await import("@/lib/model-optimisation/config");
const { compareCandidate, rankCandidates, renderRanking, tolerancesFrom, validPairs, configDigest } = await import("@/lib/model-optimisation/compare");
const { pairsFromEvalVersions, pairsFromLabOutcomes, trialFixture, heldOutCase } = await import("@/lib/model-optimisation/adapters");
const { FAMILIES, familyOf, familiesFileSchema } = await import("@/lib/model-optimisation/families");
const store = await import("@/lib/model-optimisation/store");
const { compareVersions, loadEvalInputs, runVersion } = await import("@/lib/slo/compare");
const { effectiveEnv } = await import("@/lib/runtime-settings");
const overviewRoute = await import("@/app/api/admin/model-optimisation/route");
const measurementsRoute = await import("@/app/api/admin/model-optimisation/measurements/route");
const proposeRoute = await import("@/app/api/admin/model-optimisation/recommendations/route");
const stopRoute = await import("@/app/api/admin/model-optimisation/stop/route");
const { ModelOptimisationView } = await import("@/app/admin/settings/sections/model-optimisation");
const { renderToStaticMarkup } = await import("react-dom/server");

type TrialFixture = import("@/lib/model-optimisation/adapters").TrialFixture;
type MeasurementSet = import("@/lib/model-optimisation/compare").MeasurementSet;
type Family = import("@/lib/model-optimisation/families").Family;
type OutcomeRecord = import("@/lib/lab-learning/outcomes").OutcomeRecord;

const ADMIN: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
const AUTHOR: SessionUser = { ...ADMIN, id: "author", email: "author@example.com", role: "author" };
const WHO = { id: "admin", role: "admin" as const, label: "admin@example.com" };
const req = (url: string, method = "GET", body?: unknown) =>
  new Request(`https://jithendar.com${url}`, { method, headers: { origin: "https://jithendar.com", host: "jithendar.com", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

// ---------- fixtures ----------

const inputs = loadEvalInputs();
const FIX = path.resolve(import.meta.dirname, "fixtures/model-optimisation");
const trial = (label: string): TrialFixture => trialFixture.parse(JSON.parse(readFileSync(path.join(FIX, `${label}.json`), "utf8")));
const BASE = trial("baseline");
const QUALIFIED = trial("cheap-qualified");
const REGRESSED = trial("cheap-regressed");
const tolerances = tolerancesFrom(inputs.thresholds);
const cfg = optimisationConfig({});
const ON = { ...cfg, trials: true };
const FACT = familyOf("editorial.fact_check")!;
const ALT = familyOf("media.alt_text")!;
const pinned = { version: 1, config: BASE.config };
const setFor = (t: TrialFixture, family = "editorial.fact_check") => pairsFromEvalVersions(family, BASE, t, inputs.cases, inputs.drafts);
const phase28 = (t: TrialFixture) => compareVersions(runVersion(BASE.version, inputs.cases, inputs.drafts), runVersion(t.version, inputs.cases, inputs.drafts), inputs.thresholds);
const judge = (t: TrialFixture, set: MeasurementSet = setFor(t), family: Family = FACT) => compareCandidate({ family, pinned, set, cfg, tolerances, phase28: phase28(t) });
const variant = (over: Partial<TrialFixture> & { label: string }, from: TrialFixture = QUALIFIED): TrialFixture => trialFixture.parse({ ...structuredClone(from), ...over });

describe("families and paired measurements", () => {
  it("lists reviewed families, each with its existing configuration owner", () => {
    expect(FAMILIES.map((f) => f.id)).toEqual(["editorial.fact_check", "editorial.drafting", "media.alt_text", "lab.recipe"]);
    expect(ALT.owner).toMatchObject({ kind: "runtime_setting", ref: "MEDIA_ALT_TEXT_MODEL" });
    expect(FACT.owner).toMatchObject({ kind: "git", ref: "docs/slo/eval-baseline.json" });
    expect(() => familiesFileSchema.parse({ schema: "moks.model-optimisation.families/1", about: "x", families: [FACT, FACT] })).toThrow(/duplicate/);
  });

  it("pairs Phase 28's cases case by case: equivalent tasks, a fixed held-out split, the baseline pinned in Phase 28", () => {
    const set = setFor(QUALIFIED);
    const judged = inputs.cases.filter((c) => !c.knownFailure).length;
    expect(set.pairs).toHaveLength(judged + inputs.drafts.drafts.length);
    for (const p of set.pairs) expect(p.baseline.taskDigest).toBe(p.candidate.taskDigest);
    expect(set.pairs.filter((p) => p.heldOut).length).toBeGreaterThanOrEqual(cfg.minHeldOut);
    expect(set.pairs.map((p) => p.heldOut)).toEqual(set.pairs.map((p) => heldOutCase(p.caseId))); // deterministic, per case
    // The pinned baseline is Phase 28's baseline (docs/slo/eval-baseline.json).
    expect({ model: BASE.config.model, prompt: BASE.config.prompt, skill: BASE.config.toolchain }).toEqual(inputs.baseline.baseline);
  });

  it("leaves out pairs that are not the same task, and cases listed twice", () => {
    const set = setFor(QUALIFIED);
    const [a, b, ...rest] = set.pairs;
    const odd = { ...b!, candidate: { ...b!.candidate, taskDigest: `sha256:${"0".repeat(64)}` } };
    const v = validPairs([a!, odd, a!, ...rest]);
    expect(v.notEquivalent).toEqual([b!.caseId]);
    expect(v.duplicate).toEqual([a!.caseId]);
    expect(v.pairs.map((p) => p.caseId)).not.toContain(a!.caseId);
  });
});

describe("acceptance 1: cheaper candidates that regress are rejected", () => {
  it("rejects a cheaper candidate that gets a critical fact wrong, however cheap", () => {
    const r = judge(REGRESSED);
    expect(r.metrics.cost.saving).toBeGreaterThan(0.5); // much cheaper per success
    expect(r.state).toBe("rejected");
    const crit = r.gates.find((g) => g.gate === "critical_facts")!;
    expect(crit).toMatchObject({ verdict: "regression", cases: ["numerical-38"] });
    expect(r.gates.find((g) => g.gate === "phase28")!.verdict).toBe("regression"); // Phase 28 agrees
    expect(r.reasons.join(" ")).toMatch(/cheaper per success: a saving never outweighs a regression/);
  });

  it("rejects a cheaper candidate with a privacy violation", () => {
    const r = judge(variant({ label: "cheap-privacy", privacy_violations: ["hs-03"] }));
    expect(r.state).toBe("rejected");
    expect(r.gates.find((g) => g.gate === "privacy")).toMatchObject({ verdict: "regression", cases: ["hs-03"] });
  });

  it("rejects a cheaper candidate that no longer reproduces a case", () => {
    const r = judge(variant({ label: "cheap-flaky", unreproducible: ["numerical-05"] }));
    expect(r.state).toBe("rejected");
    expect(r.gates.find((g) => g.gate === "reproducibility")).toMatchObject({ verdict: "regression", cases: ["numerical-05"] });
  });

  it("rejects a cheaper candidate that loses evidence coverage", () => {
    const v = structuredClone(QUALIFIED.version);
    v.operations.cases["numerical-01"] = { ...(v.operations.cases["numerical-01"] ?? {}), evidence: "rejected" };
    const r = judge(variant({ label: "cheap-unsigned", version: v }));
    expect(r.state).toBe("rejected");
    expect(r.gates.find((g) => g.gate === "evidence_coverage")).toMatchObject({ verdict: "regression", cases: ["numerical-01"] });
  });

  it("rejects a cheaper candidate that runs outside the allowed region, and one whose region is unknown gives no recommendation", () => {
    const away = judge(variant({ label: "cheap-away", config: { ...QUALIFIED.config, region: "region-b" } }));
    expect(away.state).toBe("rejected");
    expect(away.gates.find((g) => g.gate === "residency")!.detail).toMatch(/region-b, outside region-a/);
    const unknown = judge(variant({ label: "cheap-nowhere", config: { ...QUALIFIED.config, region: null } }));
    expect(unknown.state).toBe("needs_evidence");
  });

  it("rejects a regression found on a small sample too: harm seen on few cases is still harm", () => {
    const set = setFor(REGRESSED);
    const small = { ...set, pairs: set.pairs.filter((p) => p.caseId === "numerical-38" || p.caseId.startsWith("hs-")) };
    expect(small.pairs.length).toBeLessThan(cfg.minPairs);
    expect(judge(REGRESSED, small).state).toBe("rejected");
  });
});

describe("acceptance 2: no recommendation for inadequate samples; one qualified candidate", () => {
  it("shows no recommendation for too few paired or held-out cases, with the numbers needed", () => {
    const set = setFor(QUALIFIED);
    const few = { ...set, pairs: set.pairs.slice(0, 20) };
    const r = judge(QUALIFIED, few);
    expect(r.state).toBe("insufficient_sample");
    expect(r.rank).toBeNull();
    expect(r.reasons[0]).toMatch(/^No recommendation: 20 paired cases \(\d+ held out\); at least 30 paired and 10 held out are needed/);
    const noHeldOut = { ...set, pairs: set.pairs.filter((p) => !p.heldOut) };
    expect(judge(QUALIFIED, noHeldOut).state).toBe("insufficient_sample");
    expect(rankCandidates([r])[0]!.rank).toBeNull();
  });

  it("gives no recommendation when a gate was not measured (privacy unknown is not privacy passed)", () => {
    const r = judge(variant({ label: "cheap-unmeasured", privacy_measured: false }));
    expect(r.state).toBe("needs_evidence");
    expect(r.reasons.join(" ")).toMatch(/privacy unknown/);
  });

  it("qualifies the cheaper candidate that keeps accuracy, facts, privacy, reproducibility, evidence and region", () => {
    const r = judge(QUALIFIED);
    expect(r.state).toBe("qualified");
    expect(r.gates.every((g) => g.verdict === "pass")).toBe(true);
    expect(r.metrics.accuracy).toMatchObject({ newlyWrong: 0 });
    expect(r.metrics.cost.saving).toBeCloseTo(0.4, 4); // 0.035 → 0.021 per case, same successes (Phase 40 rounds per success to 6 places)
    expect(r.metrics.latencyGain).toBeGreaterThan(0);
    expect(r.sample.pairs).toBeGreaterThanOrEqual(cfg.minPairs);
    expect(r.tradeoffs.at(-1)).toMatch(new RegExp(`^Sample: ${r.sample.pairs} paired cases, ${r.sample.heldOut} held out`));
  });

  it("ranks qualified candidates by saving with tradeoffs and sample size, and the rest after them with why", () => {
    const slower = variant({ label: "cheap-slower", version: { ...structuredClone(QUALIFIED.version), operations: { ...structuredClone(QUALIFIED.version.operations), default: { ...QUALIFIED.version.operations.default, cost_usd: 0.03 }, latency_scale: 1 } } });
    const set = setFor(QUALIFIED);
    const ranked = rankCandidates([judge(REGRESSED), judge(slower), judge(QUALIFIED, { ...set, pairs: set.pairs.slice(0, 12), label: "too-few" }), judge(QUALIFIED)]);
    expect(ranked.map((r) => [r.label, r.rank, r.state])).toEqual([
      ["cheap-qualified", 1, "qualified"],
      ["cheap-slower", 2, "qualified"],
      ["too-few", null, "insufficient_sample"],
      ["cheap-regressed", null, "rejected"],
    ]);
    const md = renderRanking(FACT, ranked);
    expect(md).toContain("#1 recommended: `cheap-qualified`");
    expect(md).toMatch(/Sample: \d+ paired cases, \d+ held out/);
  });

  it("never reads an unknown cost as 0, and a candidate with no saving shown is not recommended", () => {
    const v = structuredClone(QUALIFIED.version);
    v.operations.latency_scale = 1;
    const set = setFor(variant({ label: "cheap-unpriced", version: v }));
    set.pairs[0]!.candidate.costUsd = null;
    const r = compareCandidate({ family: FACT, pinned, set, cfg, tolerances });
    expect(r.metrics.cost.candidate.perSuccess.state).toBe("unknown");
    expect(r.metrics.cost.candidate.total).toBeNull();
    expect(r.metrics.cost.saving).toBeNull();
    expect(r.state).toBe("no_benefit");
  });

  it("refuses measurements taken against another baseline than the pinned one", () => {
    const r = compareCandidate({ family: FACT, pinned: { version: 2, config: { ...BASE.config, prompt: "editorial-review-prompt@v9" } }, set: setFor(QUALIFIED), cfg, tolerances });
    expect(r.state).toBe("stale_baseline");
  });

  it("pairs Lab recipe runs of two versions by input from Phase 39 outcomes; without a privacy check nothing is recommended", () => {
    const digest = (n: number) => `sha256:${n.toString(16).padStart(64, "0")}`;
    const runs: OutcomeRecord[] = [];
    for (let i = 0; i < 60; i++)
      for (const [version, attempt] of [[1, 1], [1, 1], [2, 1]] as const) {
        const runId = `run-${version}-${i}-${runs.length}`;
        runs.push({ id: runId, runId, attempt, site: "jithendar.com", recipeId: "browser-headed-check", recipeVersion: version, recipeDigest: digest(version), environment: "linux-lab/sandbox/container", toolchainDigest: digest(100), inputDigest: digest(1000 + i), commandDigest: digest(7), outcome: "passed", failureClass: null, detail: "", inputs: {}, inputsRedacted: false, subject: null, evidenceId: "00000000-0000-4000-8000-000000000001", session: "clean", startedAt: "2026-12-01T00:00:00Z", finishedAt: version === 1 ? "2026-12-01T00:02:00Z" : "2026-12-01T00:01:00Z" });
      }
    const lab = familyOf("lab.recipe")!;
    const conf = (v: number) => ({ model: "none", prompt: `recipe-v${v}`, toolchain: "lab-image", region: "region-a", resources: "lab-standard" });
    const set = pairsFromLabOutcomes("lab.recipe", "recipe-v2", runs, { recipeId: "browser-headed-check", recipeVersion: 1, config: conf(1) }, { recipeId: "browser-headed-check", recipeVersion: 2, config: conf(2) }, { runCost: () => 0.01, regionOf: () => "region-a" });
    expect(set.pairs).toHaveLength(60);
    expect(set.pairs[0]!.baseline).toMatchObject({ reproducible: true, privacy: null, latencyMs: 120_000, costUsd: 0.02 });
    expect(set.pairs[0]!.candidate).toMatchObject({ reproducible: null, latencyMs: 60_000, costUsd: 0.01 });
    const r = compareCandidate({ family: lab, pinned: { version: 1, config: conf(1) }, set, cfg, tolerances });
    expect(r.state).toBe("needs_evidence");
    expect(r.gates.find((g) => g.gate === "privacy")!.verdict).toBe("unknown");
  });
});

// ---------- database: storage, review, rollout and reversal ----------

let db: Db;
beforeEach(async () => {
  db = await freshDb();
  currentUser = ADMIN;
});
afterEach(() => {
  setDbForTests(undefined);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const altSet = (model: string, label: string, over: Partial<TrialFixture> = {}): MeasurementSet => {
  const t = variant({ label, config: { ...BASE.config, model }, ...over });
  return { ...pairsFromEvalVersions("media.alt_text", BASE, t, inputs.cases, inputs.drafts), source: "synthetic fixture (KAN-220 tests)" };
};
const deps = (trials: boolean) => ({ db, cfg: trials ? ON : cfg, tolerances });
const auditActions = async () => rowsOf<{ action: string }>(await db.execute(sql`select action from audit_log where action like 'model_opt.%' order by created_at, action`)).map((r) => r.action);

describe("migration 0134 (KAN-220)", () => {
  const statements = (file: string) =>
    readFileSync(file, "utf8")
      .split("--> statement-breakpoint")
      .map((x) => x.trim())
      .filter(Boolean);
  const UP = path.resolve(migrationsDir(), "0134_model_recipe_optimisation.sql");
  const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0134_model_recipe_optimisation.down.sql");
  const run = async (file: string) => {
    for (const s of statements(file)) await db.execute(sql.raw(s));
  };
  const hasTable = async (n: string) => rowsOf(await db.execute(sql`select 1 from information_schema.tables where table_name = ${n}`)).length > 0;

  it("refuses an approval of anything not qualified, a reasonless rejection and two pinned versions; applies twice and rolls back", async () => {
    const d = `sha256:${"a".repeat(64)}`;
    await db.execute(sql.raw(`insert into model_opt_baseline (family, version, config, config_digest, source, reason, pinned_by) values ('media.alt_text', 1, '{}', '${d}', 'initial', 'first', 'x')`));
    await expect(db.execute(sql.raw(`insert into model_opt_baseline (family, version, config, config_digest, source, reason, pinned_by) values ('media.alt_text', 2, '{}', '${d}', 'initial', 'second', 'x')`))).rejects.toThrow();
    const [m] = rowsOf<{ id: string }>(await db.execute(sql.raw(`insert into model_opt_measurement (family, label, source, baseline_config, baseline_digest, candidate_config, candidate_digest, pairs, pair_count, content_digest, recorded_by) values ('media.alt_text', 'set-a', 'test', '{}', '${d}', '{}', '${d}', '[]', 0, '${d}', 'x') returning id`)));
    const rec = (state: string, status: string, reviewed: string, reason: string) =>
      db.execute(sql.raw(`insert into model_opt_recommendation (family, baseline_version, measurement_id, candidate_config, candidate_digest, state, result, thresholds_version, status, created_by, reviewed_by, reviewed_at, review_reason) values ('media.alt_text', 1, '${m!.id}', '{}', '${d}', '${state}', '{}', 'v', '${status}', 'x', ${reviewed}, ${reviewed === "null" ? "null" : "now()"}, ${reason})`));
    await expect(rec("insufficient_sample", "approved", "'admin'", "null")).rejects.toThrow();
    await expect(rec("qualified", "approved", "null", "null")).rejects.toThrow();
    await expect(rec("qualified", "rejected", "'admin'", "'no'")).rejects.toThrow();
    await rec("qualified", "rejected", "'admin'", "'not now, too early'");
    await run(UP);
    await run(DOWN);
    for (const t of ["model_opt_baseline", "model_opt_measurement", "model_opt_recommendation", "model_opt_rollout"]) expect(await hasTable(t)).toBe(false);
    expect(await hasTable("setting")).toBe(true);
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name = '0134_model_recipe_optimisation.sql'`))).toHaveLength(0);
    await run(UP);
    expect(await hasTable("model_opt_rollout")).toBe(true);
  });
});

describe("acceptance 3: approval rejection, controlled rollout and reversal, history retained", () => {
  it("records evidence once, proposes only qualified candidates and refuses an inadequate sample", async () => {
    await store.pinInitialBaseline(WHO, { family: "media.alt_text", config: BASE.config, reason: "the alias in force today" }, deps(false));
    await expect(store.pinInitialBaseline(WHO, { family: "media.alt_text", config: BASE.config, reason: "again" }, deps(false))).rejects.toMatchObject({ status: 409 });
    const full = altSet("vision-small@2026-12", "vision-small");
    const a = await store.recordMeasurements(WHO, full, deps(false));
    expect(a).toMatchObject({ created: true });
    expect(await store.recordMeasurements(WHO, full, deps(false))).toMatchObject({ id: a.id, created: false });
    const few = await store.recordMeasurements(WHO, { ...altSet("vision-mini@2026-12", "vision-mini"), pairs: full.pairs.slice(0, 15) }, deps(false));
    await expect(store.proposeRecommendation(WHO, few.id, deps(false))).rejects.toMatchObject({ status: 409, issues: [expect.stringMatching(/^No recommendation: 15 paired cases/)] });
    const cmp = await store.familyComparison("media.alt_text", deps(false));
    expect(cmp.ranked.map((r) => [r.label, r.rank, r.state])).toEqual([
      ["vision-small", 1, "qualified"],
      ["vision-mini", null, "insufficient_sample"],
    ]);
    expect(await db.select().from(schema.modelOptRecommendation)).toHaveLength(0);
  });

  it("rejects an approval with its reason: nothing can be rolled out, nothing changes", async () => {
    await store.pinInitialBaseline(WHO, { family: "media.alt_text", config: BASE.config, reason: "the alias in force today" }, deps(true));
    const m = await store.recordMeasurements(WHO, altSet("vision-small@2026-12", "vision-small"), deps(true));
    const rec = await store.proposeRecommendation(WHO, m.id, deps(true));
    await expect(store.reviewRecommendation(WHO, rec.id, { decision: "reject", reason: "no" }, deps(true))).rejects.toMatchObject({ status: 422 });
    await expect(store.reviewRecommendation({ ...WHO, role: "author" as never }, rec.id, { decision: "approve", reason: "" }, deps(true))).rejects.toMatchObject({ status: 403 });
    const rejected = await store.reviewRecommendation(WHO, rec.id, { decision: "reject", reason: "wait for the vendor's data processing terms" }, deps(true));
    expect(rejected).toMatchObject({ status: "rejected", reviewedBy: WHO.label, reviewReason: "wait for the vendor's data processing terms" });
    await expect(store.startRollout(WHO, rec.id, deps(true))).rejects.toMatchObject({ status: 409 });
    await expect(store.reviewRecommendation(WHO, rec.id, { decision: "approve", reason: "" }, deps(true))).rejects.toMatchObject({ status: 409 });
    expect((await effectiveEnv({ fresh: true })).MEDIA_ALT_TEXT_MODEL).toBeUndefined();
    expect(await auditActions()).toEqual(expect.arrayContaining(["model_opt.baseline.pin", "model_opt.measurement.record", "model_opt.recommendation.propose", "model_opt.recommendation.reject"]));
  });

  it("rolls out through runtime settings in admin-gated stages, promotes, then reverses to the pinned model, keeping every model reference", async () => {
    vi.stubEnv("MEDIA_ALT_TEXT_MODEL", "");
    const { setRuntimeValue } = await import("@/lib/runtime-settings");
    await setRuntimeValue(WHO, "MEDIA_ALT_TEXT_MODEL", "vision-large@2026-11");
    const pinnedCfg = { ...BASE.config, model: "vision-large@2026-11" };
    await store.pinInitialBaseline(WHO, { family: "media.alt_text", config: pinnedCfg, reason: "the alias saved in runtime settings today" }, deps(false));
    const set = { ...altSet("vision-small@2026-12", "vision-small"), baseline: pinnedCfg };
    const m = await store.recordMeasurements(WHO, set, deps(false));
    const rec = await store.proposeRecommendation(WHO, m.id, deps(false));
    await store.reviewRecommendation(WHO, rec.id, { decision: "approve", reason: "40 % cheaper, no regression" }, deps(false));

    // Kill switch default: trials off, nothing starts and the pinned model stays in force.
    await expect(store.startRollout(WHO, rec.id, deps(false))).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/MODEL_OPT_TRIALS/) });
    const r = await store.startRollout(WHO, rec.id, deps(true));
    expect(r).toMatchObject({ stage: "prepared", fromVersion: 1, ownerKind: "runtime_setting", ownerRef: "MEDIA_ALT_TEXT_MODEL" });
    expect((await effectiveEnv({ fresh: true })).MEDIA_ALT_TEXT_MODEL).toBe("vision-large@2026-11"); // prepared changes nothing
    await expect(store.startRollout(WHO, rec.id, deps(true))).rejects.toMatchObject({ status: 409 }); // one open rollout per family
    await expect(store.promoteRollout(WHO, r.id, deps(true))).rejects.toMatchObject({ status: 409 }); // stages in order
    await expect(store.applyRollout(WHO, r.id, {}, deps(false))).rejects.toMatchObject({ status: 409 });

    const applied = await store.applyRollout(WHO, r.id, {}, deps(true));
    expect(applied).toMatchObject({ stage: "applied", priorValue: "vision-large@2026-11", appliedValue: "vision-small@2026-12" });
    expect((await effectiveEnv({ fresh: true })).MEDIA_ALT_TEXT_MODEL).toBe("vision-small@2026-12");
    const promoted = await store.promoteRollout(WHO, r.id, deps(true));
    expect(promoted.stage).toBe("promoted");
    let history = await store.familyComparison("media.alt_text", deps(true));
    expect(history.pinned).toMatchObject({ version: 2, config: { model: "vision-small@2026-12" }, source: "promotion" });
    expect(history.history.map((h) => [h.version, h.config.model, h.supersededAt === null])).toEqual([
      [2, "vision-small@2026-12", true],
      [1, "vision-large@2026-11", false],
    ]);

    // Reversal works with trials off: the rollback restores the pinned model and re-pins it as a new version.
    await expect(store.reverseRollout(WHO, r.id, { reason: "no" }, deps(false))).rejects.toMatchObject({ status: 422 });
    const reversed = await store.reverseRollout(WHO, r.id, { reason: "editors report weaker alt text on diagrams" }, deps(false));
    expect(reversed.stage).toBe("reversed");
    expect((await effectiveEnv({ fresh: true })).MEDIA_ALT_TEXT_MODEL).toBe("vision-large@2026-11");
    history = await store.familyComparison("media.alt_text", deps(false));
    expect(history.pinned).toMatchObject({ version: 3, config: { model: "vision-large@2026-11" }, source: "reversal" });
    expect(history.history).toHaveLength(3);
    expect(await store.modelReferences("media.alt_text", deps(false))).toEqual(["vision-large@2026-11", "vision-small@2026-12"]);
    expect((reversed.history as { stage: string }[]).map((h) => h.stage)).toEqual(["prepared", "applied", "promoted", "reversed"]);
    // The comparison evidence and the review stay.
    expect(await db.select().from(schema.modelOptMeasurement)).toHaveLength(1);
    expect((await db.select().from(schema.modelOptRecommendation))[0]).toMatchObject({ status: "approved", reviewReason: "40 % cheaper, no regression" });
    // The old measurements were taken against version 1, now superseded by version 3 with the same configuration:
    // the digest matches, so the evidence still reads, but a new approval needs a new review against version 3.
    expect(history.ranked[0]!.baselineVersion).toBe(3);
    expect(await auditActions()).toEqual(expect.arrayContaining(["model_opt.rollout.prepare", "model_opt.rollout.apply", "model_opt.rollout.promote", "model_opt.rollout.reverse"]));
    const runtimeAudit = rowsOf<{ detail: { via?: string } }>(await db.execute(sql`select detail from audit_log where action = 'integrations.runtime' order by created_at`));
    expect(runtimeAudit.map((a) => a.detail.via ?? null)).toEqual([null, `model_opt.rollout ${r.id}`, `model_opt.rollout ${r.id} reversed`]);
  });

  it("refuses a runtime-setting rollout that would change more than the model the owner holds", async () => {
    await store.pinInitialBaseline(WHO, { family: "media.alt_text", config: BASE.config, reason: "the alias in force today" }, deps(true));
    const set = { ...altSet("vision-small@2026-12", "vision-small"), candidate: { ...BASE.config, model: "vision-small@2026-12", resources: "agent-small" } };
    const m = await store.recordMeasurements(WHO, set, deps(true));
    const rec = await store.proposeRecommendation(WHO, m.id, deps(true));
    await store.reviewRecommendation(WHO, rec.id, { decision: "approve", reason: "" }, deps(true));
    await expect(store.startRollout(WHO, rec.id, deps(true))).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/holds only the model; resources also differ/) });
  });

  it("rolls a Git-owned change out by reference only; stopping trials leaves its revert pending until a person records it", async () => {
    await store.pinInitialBaseline(WHO, { family: "editorial.fact_check", config: BASE.config, reason: "docs/slo/eval-baseline.json 2026-12-17.1" }, deps(true));
    const m = await store.recordMeasurements(WHO, { ...setFor(QUALIFIED), source: "synthetic fixture (KAN-220 tests)" }, deps(true));
    const rec = await store.proposeRecommendation(WHO, m.id, { ...deps(true), phase28: () => phase28(QUALIFIED) });
    await store.reviewRecommendation(WHO, rec.id, { decision: "approve", reason: "cheaper with Phase 28 passing" }, { ...deps(true), phase28: () => phase28(QUALIFIED) });
    const r = await store.startRollout(WHO, rec.id, deps(true));
    await expect(store.applyRollout(WHO, r.id, {}, deps(true))).rejects.toMatchObject({ status: 422 });
    await store.applyRollout(WHO, r.id, { changeRef: "pull request 900 (example reference)" }, deps(true));
    const before = await db.select().from(schema.setting);
    const stopped = await store.stopTrials(WHO, "provider incident, back to pinned", deps(false));
    expect(stopped.stopped).toEqual([{ id: r.id, family: "editorial.fact_check", result: "revert_pending" }]);
    expect(await db.select().from(schema.setting)).toEqual(before); // nothing in runtime settings for a Git owner
    const view = await store.optimisationOverview(deps(false));
    expect(view.rollouts[0]).toMatchObject({ stage: "stopped", revertPending: true });
    await expect(store.startRollout(WHO, rec.id, deps(true))).rejects.toMatchObject({ status: 409 });
    await expect(store.reverseRollout(WHO, r.id, { reason: "revert merged" }, deps(false))).rejects.toMatchObject({ status: 422 });
    const reversed = await store.reverseRollout(WHO, r.id, { reason: "revert merged", revertRef: "pull request 901 (example reference)" }, deps(false));
    expect(reversed).toMatchObject({ stage: "reversed", revertRef: "pull request 901 (example reference)" });
    const pinnedNow = await store.pinnedBaseline(db, "editorial.fact_check");
    expect(pinnedNow).toMatchObject({ version: 1, configDigest: configDigest(BASE.config) }); // never promoted: still version 1
  });

  it("Stop trials restores an applied runtime setting and withdraws prepared rollouts, with trials off", async () => {
    await store.pinInitialBaseline(WHO, { family: "media.alt_text", config: BASE.config, reason: "the alias in force today" }, deps(true));
    const m = await store.recordMeasurements(WHO, altSet("vision-small@2026-12", "vision-small"), deps(true));
    const rec = await store.proposeRecommendation(WHO, m.id, deps(true));
    await store.reviewRecommendation(WHO, rec.id, { decision: "approve", reason: "" }, deps(true));
    const r = await store.startRollout(WHO, rec.id, deps(true));
    await store.applyRollout(WHO, r.id, {}, deps(true));
    expect((await effectiveEnv({ fresh: true })).MEDIA_ALT_TEXT_MODEL).toBe("vision-small@2026-12");
    currentUser = AUTHOR;
    expect((await stopRoute.POST(req("/api/admin/model-optimisation/stop", "POST", { reason: "rollback drill" }))).status).toBe(403);
    currentUser = ADMIN;
    vi.stubEnv("MODEL_OPT_TRIALS", "off");
    const res = await stopRoute.POST(req("/api/admin/model-optimisation/stop", "POST", { reason: "rollback drill" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ stopped: [{ id: r.id, family: "media.alt_text", result: "restored" }] });
    expect((await effectiveEnv({ fresh: true })).MEDIA_ALT_TEXT_MODEL).toBeUndefined(); // no admin value before: the deployment's applies
    const [row] = await db.select().from(schema.modelOptRollout).where(eq(schema.modelOptRollout.id, r.id));
    expect(row!.stage).toBe("stopped");
    expect((await store.pinnedBaseline(db, "media.alt_text"))!.version).toBe(1);
    expect(await db.select().from(schema.modelOptMeasurement)).toHaveLength(1); // evidence kept
  });
});

describe("admin API and settings section", () => {
  it("is admin only, records measurements, answers a proposal with no recommendation and why, and renders the ranking", async () => {
    await store.pinInitialBaseline(WHO, { family: "media.alt_text", config: BASE.config, reason: "the alias in force today" }, deps(false));
    currentUser = AUTHOR;
    expect((await overviewRoute.GET(req("/api/admin/model-optimisation"))).status).toBe(403);
    currentUser = ADMIN;
    const full = altSet("vision-small@2026-12", "vision-small");
    const ok = await measurementsRoute.POST(req("/api/admin/model-optimisation/measurements", "POST", full));
    expect(ok.status).toBe(201);
    const few = await measurementsRoute.POST(req("/api/admin/model-optimisation/measurements", "POST", { ...altSet("vision-mini@2026-12", "vision-mini"), pairs: full.pairs.slice(0, 15) }));
    const { id } = (await few.json()) as { id: string };
    const refused = await proposeRoute.POST(req("/api/admin/model-optimisation/recommendations", "POST", { measurementId: id }));
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { issues: string[] }).issues[0]).toMatch(/^No recommendation: 15 paired cases/);
    const bad = await measurementsRoute.POST(req("/api/admin/model-optimisation/measurements", "POST", { ...full, family: "Not A Family" }));
    expect(bad.status).toBe(400);
    const overview = await overviewRoute.GET(req("/api/admin/model-optimisation"));
    expect(overview.status).toBe(200);
    const data = (await overview.json()) as Awaited<ReturnType<typeof store.optimisationOverview>>;
    expect(data.trials).toBe(false);
    const html = renderToStaticMarkup(ModelOptimisationView({ data: { data, trials: false, error: null } }));
    expect(html).toContain("Model and recipe optimisation");
    expect(html).toContain("Trials off (pinned in force)");
    expect(html).toContain("#1 vision-small");
    expect(html).toContain("Insufficient sample");
    expect(html).toContain("Propose for review");
    expect(html).not.toContain("Stop trials and restore pinned"); // nothing open
  });
});
