import { runtimeEnv } from "@/lib/runtime-env";
import fs from "node:fs";
import path from "node:path";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { getDb, schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { audit } from "@/lib/audit";
import type { Actor } from "@/lib/posts";
import { PostError } from "@/lib/posts";
import { setRuntimeValue } from "@/lib/runtime-settings";
import { EVAL_THRESHOLDS_FILE, evalThresholds, type Comparison } from "@/lib/slo/compare";
import { armConfigSchema, compareCandidate, configDigest, contentDigest, measurementSetSchema, rankCandidates, tolerancesFrom, type ArmConfig, type CandidateResult, type MeasurementSet, type Tolerances } from "./compare";
import { optimisationConfig, type OptimisationConfig } from "./config";
import { FAMILIES, familyOf, type Family } from "./families";

/**
 * Storage and admin actions for model and recipe optimisation recommendations (KAN-220, D-425). Server only.
 *
 * - `pinInitialBaseline` records a family's pinned configuration once; after that it changes only by a promoted or a
 *   reversed rollout, each a new version. Versions are never deleted: every model reference stays on record.
 * - `recordMeasurements` stores a set of paired measurements already taken (immutable, once per content digest). Nothing
 *   here runs a case, calls a model or spends anything.
 * - `familyComparison` compares every recorded candidate with the pinned baseline (compare.ts) and ranks them.
 * - `proposeRecommendation` keeps a qualified candidate's comparison for review; `reviewRecommendation` is a person's
 *   approval or rejection with a reason. No recommendation exists for an inadequate sample.
 * - Rollout, only with MODEL_OPT_TRIALS on and only of an approved recommendation, through the family's configuration
 *   owner: `startRollout` (a versioned change request), `applyRollout` (runtime settings by admin action, or a merged
 *   pull request recorded by reference), `promoteRollout` (pins the candidate as the next version). `reverseRollout`
 *   and `stopTrials` restore the pinned configuration and work with trials off too (the ticket's rollback).
 * Every action is an admin's, audit-logged (model_opt.*). Nothing switches configuration on its own.
 */

type Who = Actor;
export type OptDeps = { db?: Db; cfg?: OptimisationConfig; tolerances?: Tolerances; families?: Family[]; phase28?: (set: MeasurementSet) => Comparison | null; now?: Date };
type BaselineRow = typeof schema.modelOptBaseline.$inferSelect;
type RolloutRow = typeof schema.modelOptRollout.$inferSelect;
type RecommendationRow = typeof schema.modelOptRecommendation.$inferSelect;

export type HistoryEntry = { stage: string; at: string; by: string; note: string };

/** The Phase 28 tolerances in force (docs/slo/eval-thresholds.json). */
export function currentTolerances(root = process.cwd()): Tolerances {
  return tolerancesFrom(evalThresholds.parse(JSON.parse(fs.readFileSync(path.join(root, EVAL_THRESHOLDS_FILE), "utf8"))));
}

const deps0 = async (deps: OptDeps) => ({ db: deps.db ?? (await getDb()), cfg: deps.cfg ?? optimisationConfig(await runtimeEnv()), families: deps.families ?? FAMILIES, tolerances: deps.tolerances ?? currentTolerances(), now: deps.now ?? new Date() });

function needFamily(id: string, families: Family[]): Family {
  const f = familyOf(id, families);
  if (!f) throw new PostError(`Unknown task family ${id}: families are listed in src/lib/model-optimisation/families.json.`, 404);
  return f;
}

function needPerson(who: Who) {
  if (who.role !== "admin" || !who.id) throw new PostError("Only an admin signed in as themselves can do this.", 403);
}

const parseConfig = (v: unknown): ArmConfig => armConfigSchema.parse(v);
const entry = (stage: string, who: Who, note: string, now: Date): HistoryEntry => ({ stage, at: now.toISOString(), by: who.label, note });

export async function pinnedBaseline(db: Db, family: string): Promise<BaselineRow | null> {
  const [row] = await db.select().from(schema.modelOptBaseline).where(and(eq(schema.modelOptBaseline.family, family), isNull(schema.modelOptBaseline.supersededAt)));
  return row ?? null;
}

/** Pin a family's first baseline. Later changes only through a promoted or a reversed rollout. */
export async function pinInitialBaseline(who: Who, input: { family: string; config: unknown; reason: string }, deps: OptDeps = {}) {
  needPerson(who);
  const { db, families } = await deps0(deps);
  const family = needFamily(input.family, families);
  const parsed = armConfigSchema.safeParse(input.config);
  if (!parsed.success) throw new PostError("The configuration is not valid.", 422, parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`));
  if (input.reason.trim().length < 5) throw new PostError("Say why this is the baseline (at least 5 characters).", 422);
  return db.transaction(async (tx) => {
    const [any] = await tx.select({ id: schema.modelOptBaseline.id }).from(schema.modelOptBaseline).where(eq(schema.modelOptBaseline.family, family.id)).limit(1);
    if (any) throw new PostError("This family has a pinned baseline already: it changes only through an approved, promoted rollout or a reversal.", 409);
    const [row] = await tx
      .insert(schema.modelOptBaseline)
      .values({ family: family.id, version: 1, config: parsed.data, configDigest: configDigest(parsed.data), source: "initial", reason: input.reason.trim(), pinnedBy: who.label })
      .returning();
    await audit(who, "model_opt.baseline.pin", family.id, { version: 1, config: parsed.data, digest: row!.configDigest }, { db: tx, severity: "notice" });
    return row!;
  });
}

/** Store a set of paired measurements already taken. Idempotent per content; never changed afterwards. */
export async function recordMeasurements(who: Who, raw: unknown, deps: OptDeps = {}): Promise<{ id: string; created: boolean; pairs: number }> {
  needPerson(who);
  const { db, families } = await deps0(deps);
  const parsed = measurementSetSchema.safeParse(raw);
  if (!parsed.success) throw new PostError("The measurements are not valid.", 422, parsed.error.issues.slice(0, 20).map((i) => `${i.path.join(".")}: ${i.message}`));
  const set = parsed.data;
  needFamily(set.family, families);
  const digest = contentDigest(set);
  const ins = await db
    .insert(schema.modelOptMeasurement)
    .values({ family: set.family, label: set.label, source: set.source, baselineConfig: set.baseline, baselineDigest: configDigest(set.baseline), candidateConfig: set.candidate, candidateDigest: configDigest(set.candidate), pairs: set.pairs, pairCount: set.pairs.length, contentDigest: digest, recordedBy: who.label })
    .onConflictDoNothing()
    .returning({ id: schema.modelOptMeasurement.id });
  if (!ins.length) {
    const [prev] = await db.select({ id: schema.modelOptMeasurement.id }).from(schema.modelOptMeasurement).where(eq(schema.modelOptMeasurement.contentDigest, digest));
    return { id: prev!.id, created: false, pairs: set.pairs.length };
  }
  await audit(who, "model_opt.measurement.record", set.family, { id: ins[0]!.id, label: set.label, source: set.source, pairs: set.pairs.length, candidate: configDigest(set.candidate), content: digest }, { db });
  return { id: ins[0]!.id, created: true, pairs: set.pairs.length };
}

type MeasurementRow = typeof schema.modelOptMeasurement.$inferSelect;
const setOf = (m: MeasurementRow): MeasurementSet => measurementSetSchema.parse({ family: m.family, label: m.label, source: m.source, baseline: m.baselineConfig, candidate: m.candidateConfig, pairs: m.pairs });

export type FamilyComparison = {
  family: Family;
  pinned: { version: number; config: ArmConfig; digest: string; pinnedAt: string; pinnedBy: string; source: string } | null;
  history: { version: number; config: ArmConfig; source: string; reason: string; pinnedBy: string; pinnedAt: string; supersededAt: string | null }[];
  ranked: (CandidateResult & { measurementId: string; recordedAt: string })[];
};

/** Every recorded candidate of a family against its pinned baseline, ranked (newest measurement per candidate). */
export async function familyComparison(familyId: string, deps: OptDeps = {}): Promise<FamilyComparison> {
  const { db, cfg, families, tolerances } = await deps0(deps);
  const family = needFamily(familyId, families);
  const rows = await db.select().from(schema.modelOptBaseline).where(eq(schema.modelOptBaseline.family, family.id)).orderBy(desc(schema.modelOptBaseline.version));
  const pinnedRow = rows.find((r) => r.supersededAt === null) ?? null;
  const history = rows.map((r) => ({ version: r.version, config: parseConfig(r.config), source: r.source, reason: r.reason, pinnedBy: r.pinnedBy, pinnedAt: r.pinnedAt.toISOString(), supersededAt: r.supersededAt?.toISOString() ?? null }));
  if (!pinnedRow) return { family, pinned: null, history, ranked: [] };
  const pinned = { version: pinnedRow.version, config: parseConfig(pinnedRow.config) };
  const sets = await db.select().from(schema.modelOptMeasurement).where(eq(schema.modelOptMeasurement.family, family.id)).orderBy(desc(schema.modelOptMeasurement.recordedAt), desc(schema.modelOptMeasurement.id));
  const newest = new Map<string, MeasurementRow>();
  for (const m of sets) if (!newest.has(`${m.baselineDigest}|${m.candidateDigest}`)) newest.set(`${m.baselineDigest}|${m.candidateDigest}`, m);
  const results = [...newest.values()].map((m) => {
    const set = setOf(m);
    return { ...compareCandidate({ family, pinned, set, cfg, tolerances, phase28: deps.phase28?.(set) ?? null }), measurementId: m.id, recordedAt: m.recordedAt.toISOString() };
  });
  const ranked = rankCandidates(results) as FamilyComparison["ranked"];
  return { family, pinned: { ...pinned, digest: pinnedRow.configDigest, pinnedAt: pinnedRow.pinnedAt.toISOString(), pinnedBy: pinnedRow.pinnedBy, source: pinnedRow.source }, history, ranked };
}

async function comparisonFor(db: Db, measurementId: string, deps: OptDeps, d: Awaited<ReturnType<typeof deps0>>) {
  const [m] = await db.select().from(schema.modelOptMeasurement).where(eq(schema.modelOptMeasurement.id, measurementId));
  if (!m) throw new PostError("No such measurement set.", 404);
  const family = needFamily(m.family, d.families);
  const pinnedRow = await pinnedBaseline(db, family.id);
  if (!pinnedRow) throw new PostError("Pin a baseline for this family first.", 409);
  const set = setOf(m);
  const result = compareCandidate({ family, pinned: { version: pinnedRow.version, config: parseConfig(pinnedRow.config) }, set, cfg: d.cfg, tolerances: d.tolerances, phase28: deps.phase28?.(set) ?? null });
  return { m, family, pinnedRow, result };
}

/** Put a qualified candidate up for review. Anything else has no recommendation, and says why. */
export async function proposeRecommendation(who: Who, measurementId: string, deps: OptDeps = {}) {
  needPerson(who);
  const d = await deps0(deps);
  const { m, family, pinnedRow, result } = await comparisonFor(d.db, measurementId, deps, d);
  if (result.state !== "qualified") throw new PostError(`No recommendation: ${result.state.replace(/_/g, " ")}.`, 409, result.reasons);
  const ins = await d.db
    .insert(schema.modelOptRecommendation)
    .values({ family: family.id, baselineVersion: pinnedRow.version, measurementId: m.id, candidateConfig: result.candidate, candidateDigest: result.candidateDigest, state: result.state, result: result as unknown as Record<string, unknown>, thresholdsVersion: result.tolerancesVersion, createdBy: who.label })
    .onConflictDoNothing()
    .returning();
  if (!ins.length) throw new PostError("This candidate is up for review already against the pinned version.", 409);
  await audit(who, "model_opt.recommendation.propose", ins[0]!.id, { family: family.id, baselineVersion: pinnedRow.version, candidate: result.candidate, pairs: result.sample.pairs, heldOut: result.sample.heldOut, saving: result.metrics.cost.saving }, { db: d.db });
  return ins[0]!;
}

/** A person's approval (the candidate must still qualify against the same pinned version) or rejection with a reason. */
export async function reviewRecommendation(who: Who, id: string, input: { decision: "approve" | "reject"; reason: string }, deps: OptDeps = {}) {
  needPerson(who);
  const d = await deps0(deps);
  const [rec] = await d.db.select().from(schema.modelOptRecommendation).where(eq(schema.modelOptRecommendation.id, id));
  if (!rec) throw new PostError("No such recommendation.", 404);
  if (rec.status !== "proposed") throw new PostError(`This recommendation is ${rec.status} already.`, 409);
  const reason = input.reason.trim();
  if (input.decision === "reject") {
    if (reason.length < 5) throw new PostError("Give the reason for the rejection (at least 5 characters).", 422);
  } else {
    const { pinnedRow, result } = await comparisonFor(d.db, rec.measurementId, deps, d);
    if (pinnedRow.version !== rec.baselineVersion) throw new PostError(`The pinned baseline is version ${pinnedRow.version} now, not ${rec.baselineVersion}: compare again before approving.`, 409);
    if (result.state !== "qualified") throw new PostError(`The candidate no longer qualifies: ${result.state.replace(/_/g, " ")}.`, 409, result.reasons);
  }
  const status = input.decision === "approve" ? "approved" : "rejected";
  const [row] = await d.db
    .update(schema.modelOptRecommendation)
    .set({ status, reviewedBy: who.label, reviewedAt: d.now, reviewReason: reason || null })
    .where(and(eq(schema.modelOptRecommendation.id, id), eq(schema.modelOptRecommendation.status, "proposed")))
    .returning();
  if (!row) throw new PostError("This recommendation was reviewed meanwhile.", 409);
  await audit(who, `model_opt.recommendation.${input.decision}`, id, { family: rec.family, baselineVersion: rec.baselineVersion, candidate: rec.candidateConfig, reason: reason || null }, { db: d.db, severity: "notice" });
  return row;
}

const trialsOn = (cfg: OptimisationConfig) => {
  if (!cfg.trials) throw new PostError("Candidate trials are off (MODEL_OPT_TRIALS is not on): the pinned configuration stays in force.", 409);
};

/** Only the fields an owner can change differ between pinned and candidate. */
function ownerCanApply(family: Family, from: ArmConfig, to: ArmConfig): string | null {
  if (family.owner.kind === "git") return null;
  const other = (["prompt", "toolchain", "region", "resources"] as const).filter((k) => from[k] !== to[k]);
  return other.length ? `The runtime setting ${family.owner.ref} holds only the model; ${other.join(", ")} also differ and need a pull request.` : null;
}

/** An approved recommendation becomes a versioned change request (stage prepared). Trials must be on. */
export async function startRollout(who: Who, recommendationId: string, deps: OptDeps = {}) {
  needPerson(who);
  const d = await deps0(deps);
  trialsOn(d.cfg);
  const [rec] = await d.db.select().from(schema.modelOptRecommendation).where(eq(schema.modelOptRecommendation.id, recommendationId));
  if (!rec) throw new PostError("No such recommendation.", 404);
  if (rec.status !== "approved") throw new PostError("Only an approved recommendation can be rolled out.", 409);
  const family = needFamily(rec.family, d.families);
  const pinnedRow = await pinnedBaseline(d.db, family.id);
  if (!pinnedRow || pinnedRow.version !== rec.baselineVersion) throw new PostError("The pinned baseline changed since the approval: compare and review again.", 409);
  const from = parseConfig(pinnedRow.config);
  const to = parseConfig(rec.candidateConfig);
  const refusal = ownerCanApply(family, from, to);
  if (refusal) throw new PostError(refusal, 409);
  const pending = (await d.db.select().from(schema.modelOptRollout).where(and(eq(schema.modelOptRollout.family, family.id), eq(schema.modelOptRollout.stage, "stopped")))).filter(revertPending);
  if (pending.length) throw new PostError("A stopped rollout of this family still waits for its revert in Git: record it with Reverse first.", 409);
  const ins = await d.db
    .insert(schema.modelOptRollout)
    .values({ recommendationId: rec.id, family: family.id, fromVersion: pinnedRow.version, fromConfig: from, toConfig: to, ownerKind: family.owner.kind, ownerRef: family.owner.ref, stage: "prepared", history: [entry("prepared", who, `change request: version ${pinnedRow.version} → ${pinnedRow.version + 1} through ${family.owner.ref}`, d.now)], createdBy: who.label })
    .onConflictDoNothing()
    .returning();
  if (!ins.length) throw new PostError("A rollout is open for this family already: apply, promote, reverse or stop it first.", 409);
  await audit(who, "model_opt.rollout.prepare", ins[0]!.id, { family: family.id, fromVersion: pinnedRow.version, from, to, owner: family.owner.ref }, { db: d.db, severity: "notice" });
  return ins[0]!;
}

async function rolloutFor(db: Db, id: string): Promise<RolloutRow> {
  const [r] = await db.select().from(schema.modelOptRollout).where(eq(schema.modelOptRollout.id, id));
  if (!r) throw new PostError("No such rollout.", 404);
  return r;
}

const changeRefOk = (s: string | undefined) => typeof s === "string" && s.trim().length >= 3 && s.trim().length <= 300 && !/[\r\n]/.test(s);

/**
 * Apply a prepared change through its owner: a runtime setting is set by this admin action (the value saved before is
 * kept to restore it); a Git-owned change is recorded by the reference of the reviewed pull request that made it.
 */
export async function applyRollout(who: Who, id: string, input: { changeRef?: string } = {}, deps: OptDeps = {}) {
  needPerson(who);
  const d = await deps0(deps);
  trialsOn(d.cfg);
  const r = await rolloutFor(d.db, id);
  if (r.stage !== "prepared") throw new PostError(`This rollout is ${r.stage}, not prepared.`, 409);
  const to = parseConfig(r.toConfig);
  let priorValue: string | null = null;
  let appliedValue: string | null = null;
  let changeRef: string | null = null;
  if (r.ownerKind === "runtime_setting") {
    const { previous } = await setRuntimeValue(who, r.ownerRef, to.model, { via: `model_opt.rollout ${r.id}` });
    priorValue = previous;
    appliedValue = to.model;
    changeRef = `runtime setting ${r.ownerRef}`;
  } else {
    if (!changeRefOk(input.changeRef)) throw new PostError("Name the reviewed pull request that made this change (its address or number).", 422);
    changeRef = input.changeRef!.trim();
  }
  const history = [...(r.history as HistoryEntry[]), entry("applied", who, r.ownerKind === "runtime_setting" ? `${r.ownerRef} set to ${to.model} (was ${priorValue || "the deployment's value"})` : `applied in ${changeRef}`, d.now)];
  const [row] = await d.db.update(schema.modelOptRollout).set({ stage: "applied", priorValue, appliedValue, changeRef, history, updatedAt: d.now }).where(and(eq(schema.modelOptRollout.id, id), eq(schema.modelOptRollout.stage, "prepared"))).returning();
  await audit(who, "model_opt.rollout.apply", id, { family: r.family, owner: r.ownerRef, to, changeRef }, { db: d.db, severity: "notice" });
  return row!;
}

/** The applied candidate becomes the next pinned version; the previous version is kept, superseded. */
export async function promoteRollout(who: Who, id: string, deps: OptDeps = {}) {
  needPerson(who);
  const d = await deps0(deps);
  trialsOn(d.cfg);
  return d.db.transaction(async (tx) => {
    const r = await rolloutFor(tx as unknown as Db, id);
    if (r.stage !== "applied") throw new PostError(`This rollout is ${r.stage}, not applied.`, 409);
    const pinnedRow = await pinnedBaseline(tx as unknown as Db, r.family);
    if (!pinnedRow || pinnedRow.version !== r.fromVersion) throw new PostError("The pinned baseline changed during this rollout.", 409);
    const to = parseConfig(r.toConfig);
    await tx.update(schema.modelOptBaseline).set({ supersededAt: d.now }).where(eq(schema.modelOptBaseline.id, pinnedRow.id));
    await tx.insert(schema.modelOptBaseline).values({ family: r.family, version: r.fromVersion + 1, config: to, configDigest: configDigest(to), source: "promotion", reason: `promoted rollout ${r.id}`, rolloutId: r.id, pinnedBy: who.label });
    const history = [...(r.history as HistoryEntry[]), entry("promoted", who, `pinned as version ${r.fromVersion + 1}; version ${r.fromVersion} kept`, d.now)];
    const [row] = await tx.update(schema.modelOptRollout).set({ stage: "promoted", history, updatedAt: d.now }).where(eq(schema.modelOptRollout.id, id)).returning();
    await audit(who, "model_opt.rollout.promote", id, { family: r.family, version: r.fromVersion + 1, to }, { db: tx, severity: "notice" });
    return row!;
  });
}

const revertPending = (r: Pick<RolloutRow, "stage" | "ownerKind" | "changeRef" | "revertRef">) => r.stage === "stopped" && r.ownerKind === "git" && !!r.changeRef && !r.revertRef;

/**
 * Restore the pinned configuration: a runtime setting goes back to the value saved before the rollout (or the
 * deployment's value); a Git-owned change needs the reference of the revert pull request once it was applied; a
 * promoted rollout re-pins the configuration it replaced as the next version (nothing is deleted). Works with trials
 * off: this is the rollback.
 */
export async function reverseRollout(who: Who, id: string, input: { reason: string; revertRef?: string }, deps: OptDeps = {}) {
  needPerson(who);
  const d = await deps0(deps);
  const reason = input.reason.trim();
  if (reason.length < 5) throw new PostError("Say why it is reversed (at least 5 characters).", 422);
  const r = await rolloutFor(d.db, id);
  if (!["prepared", "applied", "promoted"].includes(r.stage) && !revertPending(r)) throw new PostError(`This rollout is ${r.stage}: nothing to reverse.`, 409);
  const wasLive = r.stage === "applied" || r.stage === "promoted" || revertPending(r);
  if (r.stage === "promoted") {
    const pinnedRow = await pinnedBaseline(d.db, r.family);
    if (!pinnedRow || pinnedRow.rolloutId !== r.id) throw new PostError("A later change is pinned now: reverse that one first.", 409);
  }
  if (wasLive && r.ownerKind === "git" && !changeRefOk(input.revertRef)) throw new PostError("Name the reviewed pull request that reverted this change.", 422);
  if (wasLive && r.ownerKind === "runtime_setting") await setRuntimeValue(who, r.ownerRef, r.priorValue ?? "", { via: `model_opt.rollout ${r.id} reversed` });
  return d.db.transaction(async (tx) => {
    if (r.stage === "promoted") {
      const pinnedRow = (await pinnedBaseline(tx as unknown as Db, r.family))!;
      const from = parseConfig(r.fromConfig);
      await tx.update(schema.modelOptBaseline).set({ supersededAt: d.now }).where(eq(schema.modelOptBaseline.id, pinnedRow.id));
      await tx.insert(schema.modelOptBaseline).values({ family: r.family, version: pinnedRow.version + 1, config: from, configDigest: configDigest(from), source: "reversal", reason: `reversed rollout ${r.id}: ${reason}`, rolloutId: r.id, pinnedBy: who.label });
    }
    const note = r.ownerKind === "runtime_setting" && wasLive ? `${r.ownerRef} restored to ${r.priorValue || "the deployment's value"}` : wasLive ? `reverted in ${input.revertRef!.trim()}` : "withdrawn before it was applied";
    const history = [...(r.history as HistoryEntry[]), entry("reversed", who, `${note}; ${reason}`, d.now)];
    const [row] = await tx.update(schema.modelOptRollout).set({ stage: "reversed", revertRef: wasLive && r.ownerKind === "git" ? input.revertRef!.trim() : r.revertRef, history, updatedAt: d.now }).where(eq(schema.modelOptRollout.id, id)).returning();
    await audit(who, "model_opt.rollout.reverse", id, { family: r.family, from: r.stage, reason, restored: r.fromConfig }, { db: tx, severity: "warning" });
    return row!;
  });
}

/**
 * The kill switch's action: stop every open candidate trial and restore the pinned configuration. Prepared rollouts
 * are withdrawn; applied runtime settings are restored; an applied Git change is stopped with its revert pending (a
 * pull request a person makes; Reverse then records it). Comparison evidence is kept.
 */
export async function stopTrials(who: Who, reason: string, deps: OptDeps = {}) {
  needPerson(who);
  const d = await deps0(deps);
  if (reason.trim().length < 5) throw new PostError("Say why trials are stopped (at least 5 characters).", 422);
  const open = await d.db.select().from(schema.modelOptRollout).where(inArray(schema.modelOptRollout.stage, ["prepared", "applied"]));
  const out: { id: string; family: string; result: "withdrawn" | "restored" | "revert_pending" }[] = [];
  for (const r of open) {
    let result: (typeof out)[number]["result"] = "withdrawn";
    let note = "withdrawn before it was applied";
    if (r.stage === "applied" && r.ownerKind === "runtime_setting") {
      await setRuntimeValue(who, r.ownerRef, r.priorValue ?? "", { via: `model_opt.trials.stop ${r.id}` });
      result = "restored";
      note = `${r.ownerRef} restored to ${r.priorValue || "the deployment's value"}`;
    } else if (r.stage === "applied") {
      result = "revert_pending";
      note = `revert pending in Git (${r.ownerRef}): record the revert pull request with Reverse`;
    }
    const history = [...(r.history as HistoryEntry[]), entry("stopped", who, `${note}; ${reason.trim()}`, d.now)];
    await d.db.update(schema.modelOptRollout).set({ stage: "stopped", history, updatedAt: d.now }).where(eq(schema.modelOptRollout.id, r.id));
    out.push({ id: r.id, family: r.family, result });
  }
  await audit(who, "model_opt.trials.stop", undefined, { reason: reason.trim(), rollouts: out }, { db: d.db, severity: "warning" });
  return { stopped: out };
}

export type RolloutView = Omit<RolloutRow, "fromConfig" | "toConfig" | "history" | "createdAt" | "updatedAt"> & { fromConfig: ArmConfig; toConfig: ArmConfig; history: HistoryEntry[]; createdAt: string; updatedAt: string; revertPending: boolean };
export type RecommendationView = Pick<RecommendationRow, "id" | "family" | "baselineVersion" | "measurementId" | "status" | "createdBy" | "reviewedBy" | "reviewReason" | "thresholdsVersion"> & { candidate: ArmConfig; result: CandidateResult; createdAt: string; reviewedAt: string | null };

export type OptimisationOverview = {
  trials: boolean;
  minPairs: number;
  minHeldOut: number;
  tolerancesVersion: string;
  families: FamilyComparison[];
  recommendations: RecommendationView[];
  rollouts: RolloutView[];
};

/** Everything the LiteLLM settings section shows. Read-only. */
export async function optimisationOverview(deps: OptDeps = {}): Promise<OptimisationOverview> {
  const d = await deps0(deps);
  const families: FamilyComparison[] = [];
  for (const f of d.families) families.push(await familyComparison(f.id, { ...deps, ...d }));
  const recs = await d.db.select().from(schema.modelOptRecommendation).orderBy(desc(schema.modelOptRecommendation.createdAt)).limit(25);
  const rolls = await d.db.select().from(schema.modelOptRollout).orderBy(desc(schema.modelOptRollout.updatedAt)).limit(25);
  return {
    trials: d.cfg.trials,
    minPairs: d.cfg.minPairs,
    minHeldOut: d.cfg.minHeldOut,
    tolerancesVersion: d.tolerances.version,
    families,
    recommendations: recs.map((r) => ({ id: r.id, family: r.family, baselineVersion: r.baselineVersion, measurementId: r.measurementId, status: r.status, createdBy: r.createdBy, reviewedBy: r.reviewedBy, reviewReason: r.reviewReason, thresholdsVersion: r.thresholdsVersion, candidate: parseConfig(r.candidateConfig), result: r.result as unknown as CandidateResult, createdAt: r.createdAt.toISOString(), reviewedAt: r.reviewedAt?.toISOString() ?? null })),
    rollouts: rolls.map((r) => ({ ...r, fromConfig: parseConfig(r.fromConfig), toConfig: parseConfig(r.toConfig), history: r.history as HistoryEntry[], createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(), revertPending: revertPending(r) })),
  };
}

/** Every model reference a family has had pinned or rolled out, oldest first (history is never deleted). */
export async function modelReferences(familyId: string, deps: OptDeps = {}): Promise<string[]> {
  const { db } = await deps0(deps);
  return rowsOf<{ model: string }>(await db.execute(sql`select config->>'model' as model, min(pinned_at) as first from model_opt_baseline where family = ${familyId} group by 1 order by 2, 1`)).map((r) => r.model);
}
