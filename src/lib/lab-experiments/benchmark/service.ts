import { and, desc, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { audit } from "@/lib/audit";
import { PostError } from "@/lib/posts";
import type { Actor } from "@/lib/lab-cloud/cloud-audit";
import { isRealCloudSpec, type ExperimentSpec } from "../spec";
import { cellsFor } from "../generator/generate";
import { PINS } from "../generator/templates";
import { ANALYSIS_VERSION, analyse, buildInfo, pricingInput, rawDigest, rawRecord, type BenchmarkMatrix, type MeasuredSpend, type Pricing, type Summary } from "./analysis";

/**
 * Storage around the benchmark analysis (KAN-214, D-419). Raw records are stored once per run and never changed;
 * summaries are made from them by a named analysis version, invalidated (with the reason) when wrong, and regenerated
 * with the last validated analysis version. Nothing here calls a cloud API: the records come from the run's Lab Job.
 */

/** Analysis versions that may produce summaries, and the one regeneration uses. */
export const ANALYSES: Record<string, typeof analyse> = { [ANALYSIS_VERSION]: analyse };
export const LAST_VALIDATED_ANALYSIS = ANALYSIS_VERSION;

const RAW_PHASES = ["running", "destroying", "verifying", "completed", "cleanup_failed"];

export const recordRawInput = z.object({ runId: z.string().uuid(), records: z.array(rawRecord).max(100_000), build: buildInfo }).strict();
export const analyseInput = z.object({ rawId: z.string().uuid(), pricing: pricingInput.nullish() }).strict();
export const invalidateInput = z.object({ summaryId: z.string().uuid(), reason: z.string().trim().min(5).max(500) }).strict();
export const regenerateInput = z.object({ rawId: z.string().uuid(), reason: z.string().trim().min(5).max(500) }).strict();

/** The matrix a run was measured under, from its approved specification (same rules as the generator). */
export function matrixFor(spec: ExperimentSpec): BenchmarkMatrix {
  const { allowed, excluded } = cellsFor(spec);
  return {
    experimentId: spec.experimentId,
    region: spec.target.region,
    architecture: (spec.matrix.architectures[0] ?? PINS.architecture) as "arm64" | "x86_64",
    concurrency: spec.matrix.concurrency[0] ?? 1,
    memoryMb: allowed,
    excluded,
    payloads: [...spec.matrix.payloads],
    runtimes: { py: PINS.runtimes.python, go: `${PINS.runtimes.go} (Go ${PINS.goDirective})` },
    repeats: spec.repeats,
  };
}

export async function recordRaw(actor: Actor, experimentId: string, raw: z.input<typeof recordRawInput>) {
  const input = recordRawInput.parse(raw);
  const db = await getDb();
  const [run] = await db.select().from(schema.labExperimentRun).where(and(eq(schema.labExperimentRun.id, input.runId), eq(schema.labExperimentRun.experimentId, experimentId)));
  if (!run) throw new PostError("No such run for this experiment.", 404);
  if (!RAW_PHASES.includes(run.phase) || !run.workloadStartedAt) throw new PostError("The run has not executed its workload: there are no results to record.", 409);
  if (input.build.sourceDigest !== run.sourceDigest) throw new PostError("The build's source digest is not the source this run applied.", 409);
  const [exp] = await db.select().from(schema.labExperiment).where(eq(schema.labExperiment.experimentId, run.experimentId));
  if (!exp || !isRealCloudSpec(exp.spec)) throw new PostError("The run's experiment has no real cloud specification.", 409);
  const matrix = matrixFor(exp.spec as ExperimentSpec);
  const digest = rawDigest(input.records);
  const [row] = await db
    .insert(schema.labBenchmarkRaw)
    .values({ runId: run.id, experimentId: run.experimentId, rawDigest: digest, recordCount: input.records.length, matrix, build: input.build, records: input.records, recordedBy: actor.id ?? actor.label })
    .onConflictDoNothing()
    .returning();
  if (!row) {
    const [existing] = await db.select().from(schema.labBenchmarkRaw).where(and(eq(schema.labBenchmarkRaw.runId, run.id), eq(schema.labBenchmarkRaw.rawDigest, digest)));
    return { raw: existing!, created: false };
  }
  await audit(actor, "lab.benchmark.raw.recorded", run.experimentId, { run: run.id, raw: row.id, records: input.records.length, digest }, {});
  return { raw: row, created: true };
}

async function measuredSpend(experimentId: string): Promise<MeasuredSpend | null> {
  const db = await getDb();
  const [s] = await db
    .select({ usd: sql<string | null>`sum(${schema.labCloudCharge.amountUsd})`, n: sql<number>`count(*)::int` })
    .from(schema.labCloudCharge)
    .where(eq(schema.labCloudCharge.experimentId, experimentId));
  if (!s || !Number(s.n)) return null;
  return { usd: Number(s.usd ?? 0), billingLines: Number(s.n), source: "Cloud billing lines recorded for this experiment (D-415)." };
}

async function store(actor: Actor, experimentId: string, rawId: string, version: string, pricing: Pricing | null): Promise<{ summary: typeof schema.labBenchmarkSummary.$inferSelect; created: boolean }> {
  const db = await getDb();
  const [raw] = await db.select().from(schema.labBenchmarkRaw).where(and(eq(schema.labBenchmarkRaw.id, rawId), eq(schema.labBenchmarkRaw.experimentId, experimentId)));
  if (!raw) throw new PostError("No such raw result set.", 404);
  const fn = ANALYSES[version];
  if (!fn) throw new PostError(`Unknown analysis version ${version}.`, 422);
  const [current] = await db
    .select()
    .from(schema.labBenchmarkSummary)
    .where(and(eq(schema.labBenchmarkSummary.rawId, rawId), eq(schema.labBenchmarkSummary.analysisVersion, version), ne(schema.labBenchmarkSummary.status, "invalidated")));
  if (current) return { summary: current, created: false };
  const summary: Summary = fn({ matrix: raw.matrix as BenchmarkMatrix, build: buildInfo.parse(raw.build), records: z.array(rawRecord).parse(raw.records), pricing, measuredSpend: await measuredSpend(raw.experimentId) });
  if (summary.rawDigest !== raw.rawDigest) throw new PostError("The raw records no longer match their digest: refusing to summarise them.", 409);
  const [row] = await db
    .insert(schema.labBenchmarkSummary)
    .values({ rawId, experimentId: raw.experimentId, analysisVersion: version, status: summary.status, summary, pricing, createdBy: actor.id ?? actor.label })
    .onConflictDoNothing()
    .returning();
  if (!row) return store(actor, experimentId, rawId, version, pricing);
  await audit(actor, `lab.benchmark.summary.${summary.status}`, raw.experimentId, { raw: rawId, summary: row.id, version, rejections: summary.rejections.length, flags: summary.flags.map((f) => f.code) }, { severity: summary.status === "rejected" ? "notice" : undefined });
  return { summary: row, created: true };
}

export async function analyseRaw(actor: Actor, experimentId: string, raw: z.input<typeof analyseInput>) {
  const input = analyseInput.parse(raw);
  return store(actor, experimentId, input.rawId, ANALYSIS_VERSION, input.pricing ?? null);
}

export async function invalidateSummary(actor: Actor, experimentId: string, raw: z.input<typeof invalidateInput>) {
  const input = invalidateInput.parse(raw);
  const db = await getDb();
  const [row] = await db
    .update(schema.labBenchmarkSummary)
    .set({ status: "invalidated", invalidatedAt: new Date(), invalidatedReason: input.reason })
    .where(and(eq(schema.labBenchmarkSummary.id, input.summaryId), eq(schema.labBenchmarkSummary.experimentId, experimentId), ne(schema.labBenchmarkSummary.status, "invalidated")))
    .returning();
  if (!row) throw new PostError("No such current summary.", 404);
  await audit(actor, "lab.benchmark.summary.invalidated", row.experimentId, { summary: row.id, reason: input.reason }, { severity: "notice" });
  return row;
}

/** Rollback path: invalidate every current summary of a raw set and summarise it again with the last validated version. */
export async function regenerate(actor: Actor, experimentId: string, raw: z.input<typeof regenerateInput>) {
  const input = regenerateInput.parse(raw);
  const db = await getDb();
  const [own] = await db.select({ id: schema.labBenchmarkRaw.id }).from(schema.labBenchmarkRaw).where(and(eq(schema.labBenchmarkRaw.id, input.rawId), eq(schema.labBenchmarkRaw.experimentId, experimentId)));
  if (!own) throw new PostError("No such raw result set.", 404);
  const current = await db.select().from(schema.labBenchmarkSummary).where(and(eq(schema.labBenchmarkSummary.rawId, input.rawId), ne(schema.labBenchmarkSummary.status, "invalidated"))).orderBy(desc(schema.labBenchmarkSummary.createdAt));
  for (const s of current) await invalidateSummary(actor, experimentId, { summaryId: s.id, reason: input.reason });
  const pricing = current[0]?.pricing ? pricingInput.parse(current[0].pricing) : null;
  return store(actor, experimentId, input.rawId, LAST_VALIDATED_ANALYSIS, pricing);
}

export async function benchmarkView(experimentId: string) {
  const db = await getDb();
  const raws = await db
    .select({ id: schema.labBenchmarkRaw.id, runId: schema.labBenchmarkRaw.runId, rawDigest: schema.labBenchmarkRaw.rawDigest, recordCount: schema.labBenchmarkRaw.recordCount, createdAt: schema.labBenchmarkRaw.createdAt })
    .from(schema.labBenchmarkRaw)
    .where(eq(schema.labBenchmarkRaw.experimentId, experimentId))
    .orderBy(desc(schema.labBenchmarkRaw.createdAt));
  const summaries = await db.select().from(schema.labBenchmarkSummary).where(eq(schema.labBenchmarkSummary.experimentId, experimentId)).orderBy(desc(schema.labBenchmarkSummary.createdAt));
  return { analysisVersion: ANALYSIS_VERSION, lastValidated: LAST_VALIDATED_ANALYSIS, raws, summaries };
}

export async function rawExport(experimentId: string, rawId: string) {
  const db = await getDb();
  const [raw] = await db.select().from(schema.labBenchmarkRaw).where(and(eq(schema.labBenchmarkRaw.id, rawId), eq(schema.labBenchmarkRaw.experimentId, experimentId)));
  if (!raw) throw new PostError("No such raw result set.", 404);
  return raw;
}
