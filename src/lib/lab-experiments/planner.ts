import { runtimeEnv } from "@/lib/runtime-env";
import { and, desc, eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { audit } from "@/lib/audit";
import { PostError } from "@/lib/posts";
import { probePrerequisites, waitingNotice, type ProbeCheck, type ProbeDeps, type Reason } from "./prerequisites";
import { compileSpec, digestOf, isRealCloudSpec, RECIPES, type ExperimentSpec } from "./spec";

/**
 * Cloud experiment planner (KAN-211, D-416). An experiment goes
 *
 *   draft → (probe) → waiting_for_prerequisites ⇄ ready_for_approval → (owner approves the digest) → approved
 *         → (resume) → queued   (one "generate" stage job, keyed by experiment + specification digest)
 *
 * Probing only reads (prerequisites.ts). Resume checks everything again first: the recipe in Git and the stored
 * specification still have the digests the owner approved (drift sends it back for approval), and every prerequisite
 * still holds (a new gap sends it back to waiting, with the owner told once per new set of reasons). Only then is the
 * stage job created, with a unique key, so resuming twice, or two people resuming at once, queues one job. Nothing in
 * this phase provisions, spends or changes a permission: the job is a queue entry that Phase 33 (generation) takes.
 *
 * Rollback: LAB_CLOUD_PLANNING=off. Drafts, plans and waiting reasons stay readable and editable; probing, approval
 * and resume start nothing and say planning is off.
 */

export const EXPERIMENT_STATUSES = ["draft", "waiting_for_prerequisites", "ready_for_approval", "approved", "queued", "cancelled"] as const;
export type ExperimentStatus = (typeof EXPERIMENT_STATUSES)[number];

/** How old the last clean probe may be when the owner approves: older facts are checked again first. */
export const APPROVAL_PROBE_MAX_AGE_MS = 6 * 3_600_000;

type Who = { id?: string | null; label: string };
type Db = Awaited<ReturnType<typeof getDb>>;
type Row = typeof schema.labExperiment.$inferSelect;
type StageRow = typeof schema.labExperimentStage.$inferSelect;

export type PlannerDeps = {
  db?: Db;
  now?: Date;
  env?: Record<string, string | undefined>;
  /** Read-only prerequisite views; probes-live.ts gives the real ones. */
  probes?: ProbeDeps;
  /** Sends the owner a notice (sendSeoAlert by default). */
  notify?: (subject: string, text: string) => Promise<boolean>;
};

export function planningEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return (env.LAB_CLOUD_PLANNING ?? "on").trim().toLowerCase() !== "off";
}

export type ExperimentView = {
  id: string;
  experimentId: string;
  title: string;
  status: ExperimentStatus;
  recipe: { id: string; version: number };
  calendarItemId: string | null;
  accountId: string | null;
  region: string;
  spec: ExperimentSpec;
  specDigest: string;
  checks: ProbeCheck[];
  reasons: Reason[];
  lastProbedAt: string | null;
  approval: { digest: string; by: string; at: string; current: boolean } | null;
  queuedAt: string | null;
  teardownOwner: string;
  deadline: string;
  stages: { id: string; stage: string; status: string; specDigest: string; createdAt: string }[];
  createdAt: string;
  updatedAt: string;
};

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

function view(r: Row, stages: StageRow[] = []): ExperimentView {
  return {
    id: r.id,
    experimentId: r.experimentId,
    title: r.title,
    status: r.status as ExperimentStatus,
    recipe: { id: r.recipeId, version: r.recipeVersion },
    calendarItemId: r.calendarItemId,
    accountId: r.accountId,
    region: r.region,
    spec: r.spec as unknown as ExperimentSpec,
    specDigest: r.specDigest,
    checks: r.checks as ProbeCheck[],
    reasons: r.reasons as Reason[],
    lastProbedAt: iso(r.lastProbedAt),
    approval: r.approvedDigest && r.approvedBy && r.approvedAt ? { digest: r.approvedDigest, by: r.approvedBy, at: r.approvedAt.toISOString(), current: r.approvedDigest === r.specDigest } : null,
    queuedAt: iso(r.queuedAt),
    teardownOwner: r.teardownOwner,
    deadline: r.deadline.toISOString(),
    stages: stages.map((s) => ({ id: s.id, stage: s.stage, status: s.status, specDigest: s.specDigest, createdAt: s.createdAt.toISOString() })),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

const refused = (problems: string[], status = 400) => new PostError(problems.length === 1 ? problems[0]! : "The experiment cannot be planned as given.", status, problems);

async function load(db: Db, experimentId: string): Promise<Row> {
  const [row] = await db.select().from(schema.labExperiment).where(eq(schema.labExperiment.experimentId, experimentId));
  if (!row) throw new PostError("No such experiment.", 404);
  return row;
}

async function stagesOf(db: Db, experimentId: string): Promise<StageRow[]> {
  return db.select().from(schema.labExperimentStage).where(eq(schema.labExperimentStage.experimentId, experimentId)).orderBy(desc(schema.labExperimentStage.createdAt));
}

export async function listExperiments(deps: PlannerDeps = {}): Promise<ExperimentView[]> {
  const db = deps.db ?? (await getDb());
  const rows = await db.select().from(schema.labExperiment).orderBy(desc(schema.labExperiment.updatedAt));
  return rows.map((r) => view(r));
}

export async function getExperiment(experimentId: string, deps: PlannerDeps = {}): Promise<ExperimentView> {
  const db = deps.db ?? (await getDb());
  return view(await load(db, experimentId), await stagesOf(db, experimentId));
}

/** Recipe + input → a stored draft. Refuses an unsupported provider or an emulator before anything is stored. */
export async function createExperiment(who: Who, raw: unknown, deps: PlannerDeps = {}): Promise<ExperimentView> {
  const now = deps.now ?? new Date();
  const compiled = compileSpec(raw, now);
  if (!compiled.ok) throw refused(compiled.problems);
  const { spec, digest } = compiled;
  const db = deps.db ?? (await getDb());
  const row = await db.transaction(async (tx) => {
    const [exists] = await tx.select({ id: schema.labExperiment.id }).from(schema.labExperiment).where(eq(schema.labExperiment.experimentId, spec.experimentId));
    if (exists) throw new PostError(`An experiment ${spec.experimentId} exists already; revise it or choose another id.`, 409);
    const [saved] = await tx
      .insert(schema.labExperiment)
      .values({
        experimentId: spec.experimentId,
        title: spec.title,
        recipeId: spec.recipe.id,
        recipeVersion: spec.recipe.version,
        calendarItemId: spec.calendarItemId,
        provider: "aws",
        accountId: spec.target.accountId,
        region: spec.target.region,
        spec: spec as unknown as Record<string, unknown>,
        specDigest: digest,
        status: "draft",
        teardownOwner: spec.teardownOwner,
        deadline: new Date(spec.deadline),
        createdBy: who.id ?? null,
        updatedBy: who.id ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    await audit(who, "lab.experiment.create", spec.experimentId, { recipe: `${spec.recipe.id}@${spec.recipe.version}`, region: spec.target.region, budgetUsd: spec.budget.capUsd, digest }, { db: tx });
    return saved!;
  });
  return view(row);
}

/**
 * Change an experiment's input (a new account, region, budget, deadline…). A different specification is a new plan:
 * it goes back to draft and needs a fresh probe and approval. Queued or cancelled experiments are not changed.
 */
export async function reviseExperiment(who: Who, experimentId: string, raw: unknown, deps: PlannerDeps = {}): Promise<ExperimentView> {
  const now = deps.now ?? new Date();
  const db = deps.db ?? (await getDb());
  const row = await load(db, experimentId);
  if (row.status === "queued" || row.status === "cancelled") throw new PostError(`The experiment is ${row.status}; it can no longer be changed. Plan a new one instead.`, 409);
  const input = { ...(raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {}), experimentId };
  const compiled = compileSpec(input, now);
  if (!compiled.ok) throw refused(compiled.problems);
  const { spec, digest } = compiled;
  if (digest === row.specDigest) return view(row, await stagesOf(db, experimentId));
  const [saved] = await db
    .update(schema.labExperiment)
    .set({
      title: spec.title,
      recipeId: spec.recipe.id,
      recipeVersion: spec.recipe.version,
      calendarItemId: spec.calendarItemId,
      accountId: spec.target.accountId,
      region: spec.target.region,
      spec: spec as unknown as Record<string, unknown>,
      specDigest: digest,
      status: "draft",
      checks: [],
      reasons: [],
      reasonFingerprint: null,
      teardownOwner: spec.teardownOwner,
      deadline: new Date(spec.deadline),
      updatedBy: who.id ?? null,
      updatedAt: now,
    })
    .where(eq(schema.labExperiment.id, row.id))
    .returning();
  await audit(who, "lab.experiment.revise", experimentId, { from: row.specDigest, to: digest, approvalStillCurrent: row.approvedDigest === digest }, { db });
  return view(saved!, await stagesOf(db, experimentId));
}

/** Reasons the stored plan no longer matches what was approved, or no longer matches Git. Empty when nothing drifted. */
export function driftOf(row: Pick<Row, "spec" | "specDigest" | "approvedDigest">): string[] {
  const out: string[] = [];
  const spec = row.spec as unknown;
  if (!isRealCloudSpec(spec)) return ["The stored specification is not a real-cloud AWS experiment; plan it again."];
  if (digestOf(spec) !== row.specDigest) out.push("The stored specification no longer matches its digest.");
  const recipe = RECIPES[`${spec.recipe.id}@${spec.recipe.version}`];
  if (!recipe) out.push(`Recipe ${spec.recipe.id} version ${spec.recipe.version} is no longer in Git.`);
  else if (digestOf(recipe) !== spec.recipe.digest) out.push(`Recipe ${spec.recipe.id} version ${spec.recipe.version} changed in Git since it was planned; a changed recipe needs a new version.`);
  if (row.approvedDigest && row.approvedDigest !== row.specDigest) out.push("The specification changed after it was approved.");
  return out;
}

type ProbeOutcome = { experiment: ExperimentView; disabled: boolean; notified: boolean; drift: string[] };

/** Next status after a probe: waiting when anything is missing; approved stays approved only for the same digest. */
function statusAfterProbe(row: Row, reasons: Reason[], drift: string[]): ExperimentStatus {
  if (reasons.length) return "waiting_for_prerequisites";
  if (!drift.length && row.approvedDigest === row.specDigest) return "approved";
  return "ready_for_approval";
}

async function runProbe(who: Who, db: Db, row: Row, deps: PlannerDeps, now: Date): Promise<{ row: Row; notified: boolean; drift: string[] }> {
  if (!deps.probes) throw new PostError("The prerequisite probes are not available.", 503);
  const drift = driftOf(row);
  const spec = row.spec as unknown as ExperimentSpec;
  const report = await probePrerequisites(spec, { ...deps.probes, now });
  const status = statusAfterProbe(row, report.reasons, drift);
  let notified = false;
  let notifiedFingerprint = row.notifiedFingerprint;
  let notifiedAt = row.notifiedAt;
  if (report.reasons.length && report.fingerprint !== row.notifiedFingerprint) {
    const notice = waitingNotice(spec, report.reasons);
    const send = deps.notify ?? (await import("@/lib/seo-intel/notify")).sendSeoAlert;
    notified = await send(notice.subject, notice.text).catch(() => false);
    if (notified) {
      notifiedFingerprint = report.fingerprint;
      notifiedAt = now;
    }
  }
  const [saved] = await db
    .update(schema.labExperiment)
    .set({ status, checks: report.checks, reasons: report.reasons, reasonFingerprint: report.fingerprint, notifiedFingerprint, notifiedAt, lastProbedAt: now, updatedBy: who.id ?? null, updatedAt: now })
    .where(eq(schema.labExperiment.id, row.id))
    .returning();
  await audit(who, "lab.experiment.probe", row.experimentId, { status, reasons: report.reasons.map((r) => r.code), notified, drift: drift.length }, { db });
  return { row: saved!, notified, drift };
}

/** Check every prerequisite (read only). Missing ones become reasons with remedies; the owner is told once per new set. */
export async function probeExperiment(who: Who, experimentId: string, deps: PlannerDeps = {}): Promise<ProbeOutcome> {
  const now = deps.now ?? new Date();
  const db = deps.db ?? (await getDb());
  const row = await load(db, experimentId);
  if (!planningEnabled(await runtimeEnv(deps.env))) return { experiment: view(row, await stagesOf(db, experimentId)), disabled: true, notified: false, drift: [] };
  if (row.status === "queued" || row.status === "cancelled") return { experiment: view(row, await stagesOf(db, experimentId)), disabled: false, notified: false, drift: [] };
  const r = await runProbe(who, db, row, deps, now);
  return { experiment: view(r.row, await stagesOf(db, experimentId)), disabled: false, notified: r.notified, drift: r.drift };
}

/**
 * The owner approves one specification digest: the one they reviewed. Only when the last probe found nothing missing,
 * is recent, and nothing drifted. Approval starts nothing; resume does.
 */
export async function approveExperiment(who: Who, experimentId: string, digest: string, deps: PlannerDeps = {}): Promise<ExperimentView> {
  const now = deps.now ?? new Date();
  const db = deps.db ?? (await getDb());
  const row = await load(db, experimentId);
  if (!planningEnabled(await runtimeEnv(deps.env))) throw new PostError("Cloud planning is off (LAB_CLOUD_PLANNING=off); nothing can be approved until it is on again.", 409);
  if (!who.id) throw new PostError("Approval needs a signed-in owner.", 403);
  if (digest !== row.specDigest) throw new PostError("This approval is for a different version of the experiment. Review the current specification and approve that.", 409);
  if (row.status !== "ready_for_approval") throw new PostError(`The experiment is ${row.status.replace(/_/g, " ")}; it can be approved only when every prerequisite is ready.`, 409);
  if (!row.lastProbedAt || now.getTime() - row.lastProbedAt.getTime() > APPROVAL_PROBE_MAX_AGE_MS) throw new PostError("The prerequisite check is older than 6 hours. Check the prerequisites again, then approve.", 409);
  const drift = driftOf({ ...row, approvedDigest: null });
  if (drift.length) throw refused(drift, 409);
  const [saved] = await db
    .update(schema.labExperiment)
    .set({ status: "approved", approvedDigest: digest, approvedBy: who.id, approvedAt: now, updatedBy: who.id, updatedAt: now })
    .where(and(eq(schema.labExperiment.id, row.id), eq(schema.labExperiment.status, "ready_for_approval"), eq(schema.labExperiment.specDigest, digest)))
    .returning();
  if (!saved) throw new PostError("The experiment changed while it was being approved. Review it again.", 409);
  await audit(who, "lab.experiment.approve", experimentId, { digest, region: row.region, budgetUsd: (row.spec as unknown as ExperimentSpec).budget?.capUsd }, { db });
  return view(saved, await stagesOf(db, experimentId));
}

export type ResumeOutcome = {
  experiment: ExperimentView;
  /** "queued": a stage job exists for the approved digest (created now, or already). */
  result: "queued" | "already_queued" | "waiting_for_prerequisites" | "needs_approval" | "disabled";
  stage: { id: string; stage: string; idempotencyKey: string; created: boolean } | null;
  drift: string[];
  notified: boolean;
};

export const stageKey = (experimentId: string, digest: string, stage = "generate") => `${experimentId}:${digest}:${stage}`;

/**
 * Resume after the owner fixed what was missing. Rechecks drift and every prerequisite first; queues the generate stage
 * exactly once for the approved digest. A second resume returns the existing job.
 */
export async function resumeExperiment(who: Who, experimentId: string, deps: PlannerDeps = {}): Promise<ResumeOutcome> {
  const now = deps.now ?? new Date();
  const db = deps.db ?? (await getDb());
  let row = await load(db, experimentId);
  if (!planningEnabled(await runtimeEnv(deps.env))) return { experiment: view(row, await stagesOf(db, experimentId)), result: "disabled", stage: null, drift: [], notified: false };
  if (row.status === "cancelled") throw new PostError("The experiment is cancelled.", 409);
  if (row.status === "queued" && row.approvedDigest) {
    const key = stageKey(experimentId, row.approvedDigest);
    const [existing] = await db.select().from(schema.labExperimentStage).where(eq(schema.labExperimentStage.idempotencyKey, key));
    if (existing) return { experiment: view(row, await stagesOf(db, experimentId)), result: "already_queued", stage: { id: existing.id, stage: existing.stage, idempotencyKey: key, created: false }, drift: [], notified: false };
  }

  const probed = await runProbe(who, db, row, deps, now);
  row = probed.row;
  if (probed.drift.length || !row.approvedDigest || row.approvedDigest !== row.specDigest) {
    let saved = row;
    if (row.status === "approved" || row.status === "queued") {
      [saved] = (await db.update(schema.labExperiment).set({ status: row.reasons.length ? "waiting_for_prerequisites" : "ready_for_approval", updatedAt: now }).where(eq(schema.labExperiment.id, row.id)).returning()) as [Row];
    }
    await audit(who, "lab.experiment.resume.refused", experimentId, { reason: "needs_approval", drift: probed.drift }, { db });
    return { experiment: view(saved, await stagesOf(db, experimentId)), result: (row.reasons as Reason[]).length ? "waiting_for_prerequisites" : "needs_approval", stage: null, drift: probed.drift, notified: probed.notified };
  }
  if ((row.reasons as Reason[]).length) {
    return { experiment: view(row, await stagesOf(db, experimentId)), result: "waiting_for_prerequisites", stage: null, drift: [], notified: probed.notified };
  }

  const digest = row.approvedDigest;
  const key = stageKey(experimentId, digest);
  const out = await db.transaction(async (tx) => {
    const inserted = await tx
      .insert(schema.labExperimentStage)
      .values({ experimentId, stage: "generate", specDigest: digest, idempotencyKey: key, status: "queued", detail: { region: row.region, recipe: `${row.recipeId}@${row.recipeVersion}` }, createdBy: who.id ?? null, createdAt: now, updatedAt: now })
      .onConflictDoNothing({ target: schema.labExperimentStage.idempotencyKey })
      .returning();
    const [stage] = inserted.length ? inserted : await tx.select().from(schema.labExperimentStage).where(eq(schema.labExperimentStage.idempotencyKey, key));
    const [saved] = await tx.update(schema.labExperiment).set({ status: "queued", queuedAt: row.queuedAt ?? now, updatedBy: who.id ?? null, updatedAt: now }).where(eq(schema.labExperiment.id, row.id)).returning();
    if (inserted.length) await audit(who, "lab.experiment.queue", experimentId, { stage: "generate", digest, key }, { db: tx });
    return { stage: stage!, created: inserted.length > 0, saved: saved! };
  });
  return {
    experiment: view(out.saved, await stagesOf(db, experimentId)),
    result: out.created ? "queued" : "already_queued",
    stage: { id: out.stage.id, stage: out.stage.stage, idempotencyKey: key, created: out.created },
    drift: [],
    notified: probed.notified,
  };
}

/** Cancel a plan that has not been queued. Nothing exists in any account, so nothing is torn down. */
export async function cancelExperiment(who: Who, experimentId: string, deps: PlannerDeps = {}): Promise<ExperimentView> {
  const now = deps.now ?? new Date();
  const db = deps.db ?? (await getDb());
  const row = await load(db, experimentId);
  if (row.status === "queued") throw new PostError("The experiment is queued; stop it from its stage job, which owns the teardown.", 409);
  const [saved] = await db.update(schema.labExperiment).set({ status: "cancelled", updatedBy: who.id ?? null, updatedAt: now }).where(eq(schema.labExperiment.id, row.id)).returning();
  await audit(who, "lab.experiment.cancel", experimentId, { from: row.status }, { db });
  return view(saved!, await stagesOf(db, experimentId));
}
