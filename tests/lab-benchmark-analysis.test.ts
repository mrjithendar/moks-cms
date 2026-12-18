import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { migrationsDir } from "@/db/migrate";
import { rowsOf } from "@/db/rows";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";
import { REGISTRY, SANDBOX } from "./lab-cloud-helpers";

/**
 * KAN-214 (D-419, migration 0129): benchmark analysis of a Lab cloud experiment. The figures are checked against a
 * fixed raw result set (tests/fixtures/lab-bench) whose expected values were computed by a separate implementation
 * (Python's statistics module and an exact binomial), not by the code under test. Nothing here reaches a cloud.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", () => ({ getSessionUser: async () => currentUser, requireRole: async () => currentUser, requireUser: async () => currentUser }));

const stats = await import("@/lib/lab-experiments/benchmark/stats");
const { analyse, rawDigest, ANALYSIS_VERSION } = await import("@/lib/lab-experiments/benchmark/analysis");
const svc = await import("@/lib/lab-experiments/benchmark/service");
const { compileSpec } = await import("@/lib/lab-experiments/spec");
const { createAccount, updateAccount } = await import("@/lib/lab-cloud/accounts");
const { submitPlan, approvePlan } = await import("@/lib/lab-cloud/approvals");
const benchRoute = await import("@/app/api/admin/lab/experiments/[id]/benchmark/route");
const rawRoute = await import("@/app/api/admin/lab/experiments/[id]/benchmark/raw/[rawId]/route");
type RawRecord = import("@/lib/lab-experiments/benchmark/analysis").RawRecord;
type BenchmarkMatrix = import("@/lib/lab-experiments/benchmark/analysis").BenchmarkMatrix;
type BuildInfo = import("@/lib/lab-experiments/benchmark/analysis").BuildInfo;
type Pricing = import("@/lib/lab-experiments/benchmark/analysis").Pricing;

const DIR = path.resolve("tests/fixtures/lab-bench");
const RAW: RawRecord[] = readFileSync(path.join(DIR, "raw.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const RUN = JSON.parse(readFileSync(path.join(DIR, "run.json"), "utf8")) as { matrix: BenchmarkMatrix; build: BuildInfo };
const WANT = JSON.parse(readFileSync(path.join(DIR, "expected.json"), "utf8")) as {
  warmPy128Small: Record<string, unknown>;
  coldGo512LargeInit: Record<string, unknown>;
  goMinusPyWarm128Small: { diff: number; ci95: [number, number] };
  estimateGo128SmallPerMillion: number;
  pricing: Pricing;
  counts: { records: number; observedCold: number; planned: number };
};
const clone = () => RAW.map((r) => ({ ...r }));
const run = (records: RawRecord[] = clone(), pricing: Pricing | null = null) => analyse({ matrix: RUN.matrix, build: RUN.build, records, pricing });
const cellOf = (s: ReturnType<typeof run>, memoryMb: number, payload: string, runtime: "go" | "py", start: "cold" | "warm") => s.cells.find((c) => c.memoryMb === memoryMb && c.payload === payload && c.runtime === runtime && c.start === start)!;
const codes = (s: ReturnType<typeof run>) => s.flags.map((f) => f.code);

describe("statistics (KAN-214)", () => {
  it("percentiles interpolate between order statistics (type 7) and need enough samples", () => {
    const s = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    expect(stats.quantileSorted(s, 0.5)).toBe(5.5);
    expect(stats.quantileSorted(s, 0.95)).toBeCloseTo(9.55, 10);
    expect(stats.quantileSorted([], 0.5)).toBeNull();
    const d = stats.describe(s);
    expect(d).toMatchObject({ n: 10, mean: 5.5, p50: 5.5, p95: null, p99: null, min: 1, max: 10 });
    expect(d.notes.join(" ")).toMatch(/p95 not reported: 10 samples, at least 20/);
    expect(stats.describe([4]).notes).toContain("One sample: no uncertainty can be given.");
    expect(stats.describe([]).mean).toBeNull();
  });
  it("t critical values are conservative between table rows; intervals widen with fewer samples", () => {
    expect(stats.t95(19)).toBe(2.093);
    expect(stats.t95(35)).toBe(2.042);
    expect(stats.t95(500)).toBe(1.98);
    expect(Number.isNaN(stats.t95(0))).toBe(true);
    const few = stats.meanInterval([10, 12, 14])!;
    const many = stats.meanInterval(Array.from({ length: 30 }, (_, i) => [10, 12, 14][i % 3]!))!;
    expect(few[1] - few[0]).toBeGreaterThan(many[1] - many[0]);
    expect(stats.quantileInterval([1, 2, 3], 0.5)).toBeNull(); // no 95 % order-statistic interval exists for n = 3
  });
});

describe("analysis of the fixed raw result set (KAN-214)", () => {
  it("is deterministic and records the configuration it measured", () => {
    const a = run();
    const b = analyse({ matrix: RUN.matrix, build: RUN.build, records: [...clone()].reverse() });
    expect(a).toEqual(b);
    expect(a.status).toBe("valid");
    expect(a.analysisVersion).toBe(ANALYSIS_VERSION);
    expect(a.rawDigest).toBe(rawDigest(RAW));
    expect(a.configuration).toMatchObject({ region: "eu-central-1", architecture: "arm64", concurrency: 1, memoryMb: [128, 512], payloads: ["small-1kib", "medium-64kib"], runtimes: { go: "provided.al2023 (Go 1.22)", py: "python3.13" } });
    expect(a.configuration.build.packages.go.bytes).toBe(4_200_000);
    expect(a.counts).toMatchObject({ records: WANT.counts.records, ok: WANT.counts.records, error: 0, throttled: 0, mismatch: 0, observedCold: WANT.counts.observedCold, planned: WANT.counts.planned });
    expect(a.cells).toHaveLength(2 * 2 * 2 * 2);
    expect(a.flags).toEqual([]);
  });

  it("matches the independently computed figures, in milliseconds", () => {
    const s = run();
    const warm = cellOf(s, 128, "small-1kib", "py", "warm");
    const w = WANT.warmPy128Small;
    expect(warm.billedMs.n).toBe(w.n);
    expect(warm.billedMs.mean).toBeCloseTo(w.mean as number, 2);
    expect(warm.billedMs.sd).toBeCloseTo(w.sd as number, 2);
    expect(warm.billedMs.meanCi95![0]).toBeCloseTo((w.meanCi95 as number[])[0]!, 2);
    expect(warm.billedMs.meanCi95![1]).toBeCloseTo((w.meanCi95 as number[])[1]!, 2);
    expect(warm.billedMs.p50).toBe(w.p50);
    expect(warm.billedMs.p50Ci95).toEqual(w.p50Ci95);
    expect(warm.billedMs.p95).toBe(w.p95);
    expect(warm.billedMs.p95Ci95).toBe(w.p95Ci95); // null: 40 samples cannot bound p95 at 95 %
    expect(warm.billedMs.p99).toBeNull();
    expect(warm.initMs).toBeNull();
    expect(warm.planned).toBe(40);

    const cold = cellOf(s, 512, "medium-64kib", "go", "cold");
    const c = WANT.coldGo512LargeInit;
    expect(cold.initMs!.n).toBe(c.n);
    expect(cold.initMs!.mean).toBeCloseTo(c.mean as number, 2);
    expect(cold.initMs!.sd).toBeCloseTo(c.sd as number, 2);
    expect(cold.initMs!.p50).toBeCloseTo(c.p50 as number, 2);
    expect(cold.initMs!.meanCi95![0]).toBeCloseTo((c.meanCi95 as number[])[0]!, 2);
    expect(cold.initMs!.p95).toBeNull(); // 12 cold starts: below the 20 needed for p95
    expect(cold.initMs!.p50Ci95).toEqual(c.p50Ci95);

    const cmp = s.comparisons.find((x) => x.memoryMb === 128 && x.payload === "small-1kib" && x.start === "warm")!;
    expect(cmp.goMinusPyMs).toBeCloseTo(WANT.goMinusPyWarm128Small.diff, 2);
    expect(cmp.ci95![0]).toBeCloseTo(WANT.goMinusPyWarm128Small.ci95[0], 2);
    expect(cmp.ci95![1]).toBeCloseTo(WANT.goMinusPyWarm128Small.ci95[1], 2);
    expect(cmp.reading).toMatch(/^In this configuration \(128 MB, small-1kib, warm\), Go's mean billed duration was lower/);
    for (const x of s.comparisons) expect(x.reading).not.toMatch(/faster in general|always|winner/i);
  });

  it("keeps measured spend and estimates apart; estimates only from a matching, dated price list", () => {
    expect(run().cost).toMatchObject({ estimates: [], basis: null, note: expect.stringMatching(/No price list/) });
    const priced = analyse({ matrix: RUN.matrix, build: RUN.build, records: clone(), pricing: WANT.pricing, measuredSpend: { usd: 0.0123, billingLines: 3, source: "billing lines" } });
    expect(priced.cost.measured).toEqual({ usd: 0.0123, billingLines: 3, source: "billing lines" });
    expect(priced.cost.basis).toMatch(/Estimate, not a measurement.*as of 2026-12-01/);
    expect(priced.cost.estimates.find((e) => e.memoryMb === 128 && e.payload === "small-1kib" && e.runtime === "go")!.perMillionUsd).toBeCloseTo(WANT.estimateGo128SmallPerMillion, 4);
    const elsewhere = run(clone(), { ...WANT.pricing, region: "us-east-1" });
    expect(elsewhere.cost.estimates).toEqual([]);
    expect(elsewhere.cost.note).toMatch(/not the measured eu-central-1 arm64/);
  });

  it("states methodology and limitations, including the memory sizes left out and why", () => {
    const s = run();
    expect(s.methodology.length).toBeGreaterThan(3);
    expect(s.limitations.join(" ")).toMatch(/1024 MB/);
    expect(s.limitations.join(" ")).toMatch(/lab-infra\/v1/);
  });
});

describe("rejection and flags (KAN-214)", () => {
  it("rejects unequal output: no timing from the run is used", () => {
    const recs = clone();
    recs[30] = { ...recs[30]!, outputDigest: "f".repeat(64) };
    const s = run(recs);
    expect(s.status).toBe("rejected");
    expect(s.rejections[0]).toMatch(/Unequal handler output: 1 response/);
    expect(s.cells).toEqual([]);
    expect(s.comparisons).toEqual([]);
    const harnessMismatch = clone();
    harnessMismatch[3] = { ...harnessMismatch[3]!, status: "mismatch" };
    expect(run(harnessMismatch).status).toBe("rejected");
  });
  it("rejects records outside the matrix, duplicates and changing expected outputs", () => {
    const recs = clone();
    recs.push({ ...recs[0]!, seq: 0 });
    recs.push({ ...recs[1]!, seq: 9001, memoryMb: 1024 });
    recs.push({ ...recs[2]!, seq: 9002, expectedDigest: "e".repeat(64), outputDigest: "e".repeat(64) });
    const s = run(recs);
    expect(s.status).toBe("rejected");
    expect(s.rejections.join(" ")).toMatch(/seq 0 appears twice/);
    expect(s.rejections.join(" ")).toMatch(/1024 MB is not in the matrix/);
    expect(s.rejections.join(" ")).toMatch(/checked against 2 different expected outputs/);
  });
  it("flags missing data, too few cold starts, throttling, errors, outliers and cold requests that ran warm", () => {
    const where = (r: RawRecord, m: number, p: string, rt: string) => r.memoryMb === m && r.payload === p && r.runtime === rt;
    let recs = clone().filter((r) => !(where(r, 512, "small-1kib", "py") && r.intended === "warm" && r.index < 5)); // 10 warm missing
    recs = recs.filter((r) => !(where(r, 128, "medium-64kib", "go") && r.intended === "cold" && r.index >= 2)); // 4 of 12 cold left
    recs = recs.map((r) => (where(r, 128, "small-1kib", "go") && r.intended === "warm" && r.index === 0 && r.round === 1 ? { ...r, status: "throttled" as const, outputDigest: null, billedMs: undefined, durationMs: undefined, maxMemoryMb: undefined } : r));
    recs = recs.map((r) => (where(r, 128, "small-1kib", "go") && r.intended === "warm" && r.index === 1 && r.round === 1 ? { ...r, status: "error" as const, outputDigest: null } : r));
    recs = recs.map((r) => (where(r, 512, "medium-64kib", "py") && r.intended === "warm" && r.index === 2 && r.round === 2 ? { ...r, billedMs: 5000, durationMs: 4999.5 } : r));
    recs = recs.map((r) => (where(r, 512, "medium-64kib", "go") && r.intended === "cold" && r.index === 0 && r.round === 1 ? { ...r, initMs: null } : r));
    recs = recs.map((r) => (where(r, 512, "small-1kib", "go") && r.intended === "warm" && r.index === 3 && r.round === 1 ? { ...r, billedMs: undefined } : r));
    const s = run(recs);
    expect(s.status).toBe("valid");
    expect(new Set(codes(s))).toEqual(new Set(["missing_data", "insufficient_cold_starts", "throttling", "errors", "outliers", "intended_cold_observed_warm", "no_report_line"]));
    expect(s.flags.find((f) => f.code === "insufficient_cold_starts")!.detail).toMatch(/go, 128 MB, medium-64kib, cold: 4 observed cold start\(s\), at least 10/);
    expect(s.flags.find((f) => f.code === "missing_data" && /py, 512 MB, small-1kib/.test(f.detail))!.detail).toMatch(/30 of 40/);
    expect(cellOf(s, 128, "small-1kib", "go", "warm").failures).toEqual({ error: 1, throttled: 1 });
    expect(cellOf(s, 512, "medium-64kib", "py", "warm").billedMs.max).toBe(5000); // kept, flagged
    expect(s.counts).toMatchObject({ error: 1, throttled: 1 });
  });
});

describe("storage, routes and rollback (KAN-214)", () => {
  const ADMIN: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
  const OWNER = { id: "owner", label: "owner@example.com" };
  const LAB = { id: null, label: "lab:system" };
  const EXP = "lambda-py-go-1";
  const SRC = RUN.build.sourceDigest;
  const PLAN = JSON.parse(readFileSync(path.resolve("tests/fixtures/lab-infra/minimal-lambda.json"), "utf8").replaceAll("exp-lambda-1", EXP).replaceAll("2026-12-17T20:00:00Z", new Date(Date.now() + 6 * 3600_000).toISOString()) /* the fixture's fixed moks:expires-at must stay within the next 24 hours */) as Record<string, unknown>;
  let db: Db;
  let runId: string;

  beforeEach(async () => {
    db = await freshDb();
    await db.insert(schema.user).values([{ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" }]);
    currentUser = ADMIN;
    const a = await createAccount(OWNER, { name: "Sandbox A", provider: "aws", accountRef: SANDBOX, regions: ["eu-central-1"], scope: "team-a", trustRef: `arn:aws:iam::${SANDBOX}:role/moks-lab-broker` });
    const accountId = (await updateAccount(OWNER, a.id, { action: "enable" }, REGISTRY)).id;
    const compiled = compileSpec({ recipeId: "aws-lambda-python-vs-go", experimentId: EXP, teardownOwner: "Jithendar", accountId }, new Date());
    if (!compiled.ok) throw new Error(compiled.problems.join("; "));
    await db.insert(schema.labExperiment).values({ experimentId: EXP, title: "Lambda Python vs Go", recipeId: "aws-lambda-python-vs-go", recipeVersion: 1, accountId, region: "eu-central-1", spec: compiled.spec as unknown as Record<string, unknown>, specDigest: compiled.digest, status: "queued", approvedDigest: compiled.digest, approvedBy: "owner@example.com", approvedAt: new Date(), queuedAt: new Date(), teardownOwner: "Jithendar", deadline: new Date(compiled.spec.deadline) });
    const { approval } = await submitPlan(LAB, { accountId, region: "eu-central-1", experimentId: EXP, sourceDigest: SRC, plan: PLAN }, { registry: REGISTRY });
    await approvePlan(OWNER, approval.id, 60, { registry: REGISTRY });
    const now = new Date();
    const [r] = await db
      .insert(schema.labExperimentRun)
      .values({ experimentId: EXP, accountId, approvalId: approval.id, region: "eu-central-1", sourceDigest: SRC, stateBucket: `moks-lab-tfstate-${SANDBOX}`, stateKey: `experiments/${EXP}/terraform.tfstate`, leaseOwner: "w", leaseExpiresAt: now, phase: "completed", outcome: "succeeded", workloadStartedAt: now, verifiedAt: now })
      .returning();
    runId = r!.id;
    await db.insert(schema.labCloudCharge).values([
      { billingLineId: "line-1", accountId, tenant: "team-a", experimentId: EXP, amountUsd: "0.0100", usageDate: "2026-12-17" },
      { billingLineId: "line-2", accountId, tenant: "team-a", experimentId: EXP, amountUsd: "0.0023", usageDate: "2026-12-17" },
    ]);
  });
  afterEach(() => {
    setDbForTests(undefined);
  });

  it("stores raw records once, immutably, and only for the source the run applied", async () => {
    const first = await svc.recordRaw(LAB, EXP, { runId, records: clone(), build: RUN.build });
    expect(first.created).toBe(true);
    expect(first.raw).toMatchObject({ recordCount: RAW.length, rawDigest: rawDigest(RAW) });
    expect((first.raw.matrix as BenchmarkMatrix).excluded).toEqual([expect.objectContaining({ memoryMb: 1024 })]);
    const again = await svc.recordRaw(LAB, EXP, { runId, records: clone().reverse(), build: RUN.build });
    expect(again).toMatchObject({ created: false, raw: { id: first.raw.id } });
    await expect(svc.recordRaw(LAB, EXP, { runId, records: clone(), build: { ...RUN.build, sourceDigest: "9".repeat(64) } })).rejects.toMatchObject({ status: 409 });
    await expect(svc.recordRaw(LAB, "other-exp", { runId, records: clone(), build: RUN.build })).rejects.toMatchObject({ status: 404 });
    await expect(db.execute(sql`update lab_benchmark_raw set record_count = 1 where id = ${first.raw.id}`)).rejects.toThrow();
    await expect(db.execute(sql`delete from lab_benchmark_raw where id = ${first.raw.id}`)).rejects.toThrow();
    await db.update(schema.labExperimentRun).set({ workloadStartedAt: null }).where(eq(schema.labExperimentRun.id, runId));
    await expect(svc.recordRaw(LAB, EXP, { runId, records: clone().slice(1), build: RUN.build })).rejects.toMatchObject({ status: 409 });
  });

  it("summarises with measured spend, invalidates and regenerates with the last validated version", async () => {
    const { raw } = await svc.recordRaw(LAB, EXP, { runId, records: clone(), build: RUN.build });
    const a = await svc.analyseRaw(OWNER, EXP, { rawId: raw.id, pricing: WANT.pricing });
    expect(a.created).toBe(true);
    // The run's spec plans 3 rounds of 20 cold and 200 warm: the fixture holds fewer, which the summary says.
    expect(a.summary.status).toBe("valid");
    const summary = a.summary.summary as ReturnType<typeof run>;
    expect(summary.cost.measured).toMatchObject({ usd: 0.0123, billingLines: 2 });
    expect(summary.flags.map((f) => f.code)).toContain("missing_data");
    expect(await svc.analyseRaw(OWNER, EXP, { rawId: raw.id })).toMatchObject({ created: false, summary: { id: a.summary.id } });
    const inv = await svc.invalidateSummary(OWNER, EXP, { summaryId: a.summary.id, reason: "Wrong price list date" });
    expect(inv).toMatchObject({ status: "invalidated", invalidatedReason: "Wrong price list date" });
    await expect(svc.invalidateSummary(OWNER, EXP, { summaryId: a.summary.id, reason: "again please" })).rejects.toMatchObject({ status: 404 });
    const b = await svc.analyseRaw(OWNER, EXP, { rawId: raw.id, pricing: WANT.pricing });
    expect(b.summary.id).not.toBe(a.summary.id);
    const c = await svc.regenerate(OWNER, EXP, { rawId: raw.id, reason: "Analysis rollback drill" });
    expect(c.summary).toMatchObject({ analysisVersion: svc.LAST_VALIDATED_ANALYSIS, status: "valid" });
    expect(c.summary.pricing).toEqual(WANT.pricing);
    const view = await svc.benchmarkView(EXP);
    expect(view.raws).toHaveLength(1);
    expect(view.summaries.map((s) => s.status).sort()).toEqual(["invalidated", "invalidated", "valid"]);
    const audits = rowsOf<{ action: string }>(await db.execute(sql`select action from audit_log where action like 'lab.benchmark.%' order by created_at, action`)).map((r) => r.action);
    expect(audits).toEqual(expect.arrayContaining(["lab.benchmark.raw.recorded", "lab.benchmark.summary.valid", "lab.benchmark.summary.invalidated"]));
  });

  it("stores a rejected summary for unequal output", async () => {
    const recs = clone();
    recs[0] = { ...recs[0]!, outputDigest: "0".repeat(64) };
    const { raw } = await svc.recordRaw(LAB, EXP, { runId, records: recs, build: RUN.build });
    const { summary } = await svc.analyseRaw(OWNER, EXP, { rawId: raw.id });
    expect(summary.status).toBe("rejected");
    expect((summary.summary as ReturnType<typeof run>).cells).toEqual([]);
  });

  it("routes: admin only; record, analyse, view and export", async () => {
    const req = (p: string, method = "GET", body?: unknown) =>
      new Request(`https://jithendar.com${p}`, { method, headers: { origin: "https://jithendar.com", host: "jithendar.com", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const params = { params: Promise.resolve({ id: EXP }) };
    const base = `/api/admin/lab/experiments/${EXP}/benchmark`;
    const rec = await benchRoute.POST(req(base, "POST", { action: "record", runId, records: clone(), build: RUN.build }), params);
    expect(rec.status).toBe(200);
    const rawId = ((await rec.json()) as { raw: { id: string } }).raw.id;
    expect((await benchRoute.POST(req(base, "POST", { action: "analyse", rawId }), params)).status).toBe(200);
    expect((await benchRoute.POST(req(base, "POST", { action: "analyse", rawId, pricing: { ...WANT.pricing, usdPerGbSecond: -1 } }), params)).status).toBe(400);
    const view = (await (await benchRoute.GET(req(base), params)).json()) as { summaries: unknown[]; raws: unknown[] };
    expect(view.raws).toHaveLength(1);
    expect(view.summaries).toHaveLength(1);
    const exp = await rawRoute.GET(req(`${base}/raw/${rawId}`), { params: Promise.resolve({ id: EXP, rawId }) });
    expect(((await exp.json()) as { raw: { records: unknown[] } }).raw.records).toHaveLength(RAW.length);
    currentUser = { ...ADMIN, role: "author" };
    expect((await benchRoute.GET(req(base), params)).status).toBe(403);
    expect((await benchRoute.POST(req(base, "POST", { action: "analyse", rawId }), params)).status).toBe(403);
  });

  it("migration 0129: idempotent; rollback refuses while raw results exist", async () => {
    const statements = (file: string) => readFileSync(file, "utf8").split("--> statement-breakpoint").map((x) => x.trim()).filter(Boolean);
    const exec = async (file: string) => {
      for (const s of statements(file)) await db.execute(sql.raw(s));
    };
    const UP = path.resolve(migrationsDir(), "0129_lab_benchmark.sql");
    const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0129_lab_benchmark.down.sql");
    expect(existsSync(DOWN)).toBe(true);
    const hasTable = async (n: string) => rowsOf(await db.execute(sql`select 1 from information_schema.tables where table_name = ${n}`)).length > 0;
    // A later migration that references summaries is rolled back first (0131, D-421).
    const later = path.resolve(migrationsDir(), "..", "rollback", "0131_lab_publication.down.sql");
    if (existsSync(later)) await exec(later);
    await exec(UP);
    await exec(DOWN);
    expect(await hasTable("lab_benchmark_raw")).toBe(false);
    expect(await hasTable("lab_experiment_run")).toBe(true);
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name = '0129_lab_benchmark.sql'`))).toHaveLength(0);
    await exec(UP);
    await svc.recordRaw(LAB, EXP, { runId, records: clone(), build: RUN.build });
    await expect(exec(DOWN)).rejects.toMatchObject({ cause: { message: expect.stringMatching(/export them before dropping/) } });
    expect(await hasTable("lab_benchmark_raw")).toBe(true);
  });
});
