import { and, eq, inArray, ne } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { audit } from "@/lib/audit";
import { PostError } from "@/lib/posts";
import { driftOf } from "../planner";
import { digestOf, isRealCloudSpec, type ExperimentSpec } from "../spec";
import { generateSource, type GeneratedSource } from "./generate";
import { GENERATOR_VERSION, MODULE_VERSION } from "./templates";
import { validateSource, type ValidateOptions, type Validation } from "./validate";

/**
 * The generate stage (KAN-212, D-417): takes the job Phase 32 queued for an approved specification, generates the
 * source, validates it and records the outcome on the stage row: generator and module versions, source digest, the
 * file manifest, every finding, which checks ran and which did not. Every attempt is kept (failed validation evidence
 * stays). Open plan approvals (Phase 30) for the experiment that were made for another source digest are invalidated,
 * so a regenerated tree, or a reverted generator, can never be applied under an approval of the old one.
 *
 * This creates nothing outside the database and calls no cloud API.
 */

type Who = { id?: string | null; label: string };
type Db = Awaited<ReturnType<typeof getDb>>;

export type StageAttempt = {
  at: string;
  by: string;
  generator: string;
  module: string;
  sourceDigest: string;
  manifestDigest: string;
  files: number;
  cells: number[];
  excluded: { memoryMb: number; reason: string }[];
  validation: Validation;
};
export type GenerateOutcome = { status: "succeeded" | "failed"; stageId: string; attempt: StageAttempt; invalidatedApprovals: number };

export type GenerateDeps = { db?: Db; now?: Date; validate?: ValidateOptions };

/** Generates and validates without storing anything: for inspection and for the source endpoint. */
export async function inspectSource(spec: ExperimentSpec, opts: ValidateOptions = {}): Promise<GeneratedSource & { validation: Validation }> {
  const source = generateSource(spec, { policy: opts.policy });
  return { ...source, validation: await validateSource(source.files, opts) };
}

export async function runGenerateStage(who: Who, experimentId: string, deps: GenerateDeps = {}): Promise<GenerateOutcome> {
  const db = deps.db ?? (await getDb());
  const now = deps.now ?? new Date();
  const [row] = await db.select().from(schema.labExperiment).where(eq(schema.labExperiment.experimentId, experimentId));
  if (!row) throw new PostError("No such experiment.", 404);
  if (row.status !== "queued" || !row.approvedDigest) throw new PostError(`The experiment is ${row.status}: only a queued experiment is generated.`, 409);
  const drift = driftOf(row);
  if (drift.length) throw new PostError("The specification drifted after approval: approve it again first.", 409, drift);
  const spec = row.spec as unknown;
  if (!isRealCloudSpec(spec)) throw new PostError("The stored specification is not a real cloud experiment.", 409);

  // Claim the queued (or earlier failed) generate job for the approved digest, once.
  const claimed = await db
    .update(schema.labExperimentStage)
    .set({ status: "running", updatedAt: now })
    .where(and(eq(schema.labExperimentStage.experimentId, experimentId), eq(schema.labExperimentStage.stage, "generate"), eq(schema.labExperimentStage.specDigest, row.approvedDigest), inArray(schema.labExperimentStage.status, ["queued", "failed"])))
    .returning();
  const stage = claimed[0];
  if (!stage) throw new PostError("No queued generate job for the approved specification (it may be running or done).", 409);

  let attempt: StageAttempt;
  try {
    const source = await inspectSource(spec, deps.validate);
    attempt = {
      at: now.toISOString(),
      by: who.label,
      generator: GENERATOR_VERSION,
      module: MODULE_VERSION,
      sourceDigest: source.manifest.sourceDigest,
      manifestDigest: digestOf(source.manifest),
      files: source.files.length,
      cells: source.manifest.cells.map((c) => c.memoryMb),
      excluded: source.manifest.excluded,
      validation: source.validation,
    };
  } catch (err) {
    attempt = {
      at: now.toISOString(),
      by: who.label,
      generator: GENERATOR_VERSION,
      module: MODULE_VERSION,
      sourceDigest: "",
      manifestDigest: "",
      files: 0,
      cells: [],
      excluded: [],
      validation: { ok: false, findings: [{ code: "generator_error", path: "", message: (err as Error).message }], ran: [], unrun: [] },
    };
  }
  const status = attempt.validation.ok ? ("succeeded" as const) : ("failed" as const);
  const previous = Array.isArray((stage.detail as { attempts?: unknown }).attempts) ? ((stage.detail as { attempts: StageAttempt[] }).attempts ?? []) : [];

  const invalidated = await db.transaction(async (tx) => {
    await tx
      .update(schema.labExperimentStage)
      .set({ status, detail: { ...stage.detail, current: status === "succeeded" ? attempt.sourceDigest : null, attempts: [...previous, attempt] }, updatedAt: now })
      .where(eq(schema.labExperimentStage.id, stage.id));
    const stale = await tx
      .update(schema.labInfraApproval)
      .set({ status: "invalidated", invalidatedAt: now, invalidatedReason: `Source regenerated by ${GENERATOR_VERSION}: the approved source digest is no longer current.`, updatedAt: now })
      .where(and(eq(schema.labInfraApproval.experimentId, experimentId), inArray(schema.labInfraApproval.status, ["pending", "approved"]), ne(schema.labInfraApproval.sourceDigest, attempt.sourceDigest || "-")))
      .returning({ id: schema.labInfraApproval.id });
    await audit(who, `lab.experiment.generate.${status}`, experimentId, { stage: stage.id, generator: GENERATOR_VERSION, source: attempt.sourceDigest, findings: attempt.validation.findings.map((f) => f.code), invalidated: stale.length }, { db: tx, severity: status === "failed" ? "notice" : undefined });
    return stale.length;
  });
  return { status, stageId: stage.id, attempt, invalidatedApprovals: invalidated };
}

/** The current generated source of an experiment (regenerated from its stored specification) with its validation. */
export async function experimentSource(experimentId: string, deps: GenerateDeps = {}) {
  const db = deps.db ?? (await getDb());
  const [row] = await db.select().from(schema.labExperiment).where(eq(schema.labExperiment.experimentId, experimentId));
  if (!row) throw new PostError("No such experiment.", 404);
  if (!isRealCloudSpec(row.spec)) throw new PostError("The stored specification is not a real cloud experiment.", 409);
  const src = await inspectSource(row.spec, deps.validate);
  return { experimentId, specDigest: row.specDigest, manifest: src.manifest, validation: src.validation, files: [...src.files, src.manifestFile] };
}
