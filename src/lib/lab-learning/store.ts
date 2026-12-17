import { runtimeEnv } from "@/lib/runtime-env";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { getDb, schema, type Db } from "@/db";
import { audit } from "@/lib/audit";
import { evidenceRows } from "@/lib/lab/evidence-ingest";
import { countersignKey } from "@/lib/lab/signed-evidence";
import { PostError } from "@/lib/posts";
import { analyse, type Analysis } from "./analysis";
import { learningConfig, type LearningConfig } from "./config";
import { isDigest, OUTCOMES, sanitizeInputs, sanitizeText, type OutcomeInput, type OutcomeRecord } from "./outcomes";
import { draftProposal } from "./proposals";
import { checkReuse, REUSE_REFUSALS, type ReuseDecision, type ReuseRequest } from "./reuse";

/**
 * Storage for learning from the Lab's execution history (KAN-218, D-423). Server only.
 *
 * - `recordOutcome` appends one sanitised run outcome (idempotent per run and attempt). It is the seam where the Lab
 *   Manager's run results (and, once merged, the tracing and replay history of KAN-205 and KAN-206) arrive; nothing
 *   calls it in production yet (D-423 "Not wired").
 * - `learningAnalysis` reads the window of history and ranks recurring problems (analysis.ts). Read-only.
 * - `createProposal` drafts a proposal for one actionable problem, only with LAB_LEARNING_SUGGESTIONS on, linked to its
 *   failing runs; `reviewProposal` marks it reviewed or rejected. Both audit-logged, admins only (the routes). Nothing
 *   here edits a recipe or promotes a proposal.
 * - `findReusableEvidence` answers whether an earlier run's signed evidence may stand in for a new run (reuse.ts),
 *   only with LAB_EVIDENCE_REUSE on.
 */

type Row = typeof schema.labExecutionOutcome.$inferSelect;
type ProposalRow = typeof schema.labRecipeProposal.$inferSelect;
type Who = { id: string; label: string };
type Deps = { db?: Db; cfg?: LearningConfig; now?: Date };

const iso = (d: Date | null) => d?.toISOString() ?? null;

export function outcomeRecord(r: Row): OutcomeRecord {
  return {
    id: r.id,
    runId: r.runId,
    attempt: r.attempt,
    site: r.site,
    recipeId: r.recipeId,
    recipeVersion: r.recipeVersion,
    recipeDigest: r.recipeDigest,
    environment: r.environment,
    toolchainDigest: r.toolchainDigest,
    inputDigest: r.inputDigest,
    commandDigest: r.commandDigest,
    outcome: r.outcome as OutcomeRecord["outcome"],
    failureClass: r.failureClass,
    detail: r.detail,
    inputs: r.inputs ?? {},
    inputsRedacted: r.inputsRedacted,
    subject: r.subject,
    evidenceId: r.evidenceId,
    session: r.session === "quarantined" ? "quarantined" : "clean",
    startedAt: iso(r.startedAt),
    finishedAt: iso(r.finishedAt),
  };
}

/** Append one run's outcome. Sanitised again here, whoever built it. Refused (422) when it is not comparable. */
export async function recordOutcome(input: OutcomeInput, deps: Deps = {}): Promise<{ id: string; duplicate: boolean }> {
  const problems: string[] = [];
  if (!(OUTCOMES as readonly string[]).includes(input.outcome)) problems.push("outcome: unknown");
  if ((input.outcome === "passed") !== (input.failureClass === null)) problems.push("failureClass: a pass has none, anything else has one");
  for (const k of ["recipeDigest", "toolchainDigest", "inputDigest"] as const) if (!isDigest(input[k])) problems.push(`${k}: sha256:<64 hex>`);
  if (input.commandDigest !== null && !isDigest(input.commandDigest)) problems.push("commandDigest: sha256:<64 hex>");
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(input.recipeId) || !Number.isInteger(input.recipeVersion) || input.recipeVersion < 1) problems.push("recipe: id and version");
  if (!input.site || !input.runId || !input.environment) problems.push("site, runId and environment are required");
  if (problems.length) throw new PostError(problems[0]!, 422, problems);
  const db = deps.db ?? (await getDb());
  const safe = sanitizeInputs(input.inputs);
  const [row] = await db
    .insert(schema.labExecutionOutcome)
    .values({
      runId: sanitizeText(input.runId, 120),
      attempt: Math.max(1, Math.round(input.attempt)),
      site: sanitizeText(input.site, 120),
      recipeId: input.recipeId,
      recipeVersion: input.recipeVersion,
      recipeDigest: input.recipeDigest,
      environment: sanitizeText(input.environment, 120),
      toolchainDigest: input.toolchainDigest,
      inputDigest: input.inputDigest,
      commandDigest: input.commandDigest,
      outcome: input.outcome,
      failureClass: input.failureClass === null ? null : sanitizeText(input.failureClass, 120),
      detail: sanitizeText(input.detail),
      inputs: safe.inputs,
      inputsRedacted: input.inputsRedacted || safe.redacted,
      subject: input.subject ? sanitizeText(input.subject, 80) : null,
      evidenceId: input.evidenceId && /^[0-9a-f-]{36}$/i.test(input.evidenceId) ? input.evidenceId : null,
      session: input.session === "quarantined" ? "quarantined" : "clean",
      startedAt: input.startedAt ? new Date(input.startedAt) : null,
      finishedAt: input.finishedAt ? new Date(input.finishedAt) : null,
    })
    .onConflictDoNothing()
    .returning({ id: schema.labExecutionOutcome.id });
  if (row) return { id: row.id, duplicate: false };
  const [prior] = await db
    .select({ id: schema.labExecutionOutcome.id })
    .from(schema.labExecutionOutcome)
    .where(and(eq(schema.labExecutionOutcome.runId, sanitizeText(input.runId, 120)), eq(schema.labExecutionOutcome.attempt, Math.max(1, Math.round(input.attempt)))));
  return { id: prior!.id, duplicate: true };
}

export async function listOutcomes(deps: Deps = {}): Promise<OutcomeRecord[]> {
  const db = deps.db ?? (await getDb());
  const cfg = deps.cfg ?? learningConfig(await runtimeEnv());
  const since = new Date((deps.now ?? new Date()).getTime() - cfg.windowDays * 86_400_000);
  const rows = await db.select().from(schema.labExecutionOutcome).where(gte(schema.labExecutionOutcome.recordedAt, since)).orderBy(desc(schema.labExecutionOutcome.recordedAt)).limit(5000);
  return rows.map(outcomeRecord);
}

export async function learningAnalysis(deps: Deps = {}): Promise<{ analysis: Analysis; outcomes: OutcomeRecord[] }> {
  const cfg = deps.cfg ?? learningConfig(await runtimeEnv());
  const outcomes = await listOutcomes({ ...deps, cfg });
  return { analysis: analyse(outcomes, cfg), outcomes };
}

export type ProposalView = {
  id: string;
  problemKey: string;
  recipe: string;
  recipeDigest: string;
  kind: string;
  failureClass: string;
  title: string;
  rationale: string;
  change: Record<string, unknown>;
  reproducer: Record<string, unknown>;
  tests: string[];
  outcomeIds: string[];
  stats: Record<string, unknown>;
  status: string;
  createdAt: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
};

export const proposalView = (r: ProposalRow): ProposalView => ({
  id: r.id,
  problemKey: r.problemKey,
  recipe: `${r.recipeId} v${r.recipeVersion}`,
  recipeDigest: r.recipeDigest,
  kind: r.kind,
  failureClass: r.failureClass,
  title: r.title,
  rationale: r.rationale,
  change: r.change ?? {},
  reproducer: r.reproducer ?? {},
  tests: r.tests ?? [],
  outcomeIds: r.outcomeIds ?? [],
  stats: r.stats ?? {},
  status: r.status,
  createdAt: r.createdAt.toISOString(),
  reviewedBy: r.reviewedBy,
  reviewedAt: iso(r.reviewedAt),
  reviewNote: r.reviewNote,
});

export async function listProposals(deps: Deps = {}): Promise<ProposalView[]> {
  const db = deps.db ?? (await getDb());
  const rows = await db.select().from(schema.labRecipeProposal).orderBy(desc(schema.labRecipeProposal.createdAt)).limit(50);
  return rows.map(proposalView);
}

/** Draft a proposal for one actionable problem. Refused while suggestions are off, for a problem that is not
 * actionable, or when a draft for it is open already. Changes nothing but the proposal table and the audit log. */
export async function createProposal(who: Who, problemKey: string, deps: Deps = {}): Promise<ProposalView> {
  const cfg = deps.cfg ?? learningConfig(await runtimeEnv());
  if (!cfg.suggestions) throw new PostError("Suggestions are off (LAB_LEARNING_SUGGESTIONS is not on): nothing is drafted.", 409);
  const db = deps.db ?? (await getDb());
  const { analysis, outcomes } = await learningAnalysis({ ...deps, db, cfg });
  const problem = analysis.problems.find((p) => p.key === problemKey);
  if (!problem) throw new PostError("No such problem in the current history window.", 404);
  if (!problem.actionable || problem.kind === "inconclusive") throw new PostError(`This problem is not actionable: ${problem.note}.`, 422, [problem.note]);
  const d = draftProposal(problem, outcomes);
  const row = await db.transaction(async (tx) => {
    const [open] = await tx.select({ id: schema.labRecipeProposal.id }).from(schema.labRecipeProposal).where(and(eq(schema.labRecipeProposal.problemKey, problemKey), eq(schema.labRecipeProposal.status, "draft")));
    if (open) throw new PostError("A draft for this problem is open already: review or reject it first.", 409);
    const [saved] = await tx
      .insert(schema.labRecipeProposal)
      .values({
        problemKey: d.problemKey,
        recipeId: d.recipeId,
        recipeVersion: d.recipeVersion,
        recipeDigest: d.recipeDigest,
        kind: d.kind,
        failureClass: d.failureClass,
        title: d.title,
        rationale: d.rationale,
        change: d.change,
        reproducer: d.reproducer,
        tests: d.tests,
        outcomeIds: d.outcomeIds,
        stats: d.stats,
        status: "draft",
        createdBy: who.id,
      })
      .returning();
    await audit(who, "lab.learning.proposal.draft", saved!.id, { problem: d.problemKey, recipe: `${d.recipeId}@${d.recipeVersion}`, kind: d.kind, failureClass: d.failureClass, runs: d.outcomeIds.length, confidence: d.stats.confidence }, { db: tx });
    return saved!;
  });
  return proposalView(row);
}

/** Mark a draft reviewed (a person will write the change as a pull request) or rejected. Final either way. */
export async function reviewProposal(who: Who, id: string, action: "review" | "reject", note: string, deps: Deps = {}): Promise<ProposalView> {
  const db = deps.db ?? (await getDb());
  const row = await db.transaction(async (tx) => {
    const [before] = await tx.select().from(schema.labRecipeProposal).where(eq(schema.labRecipeProposal.id, id)).for("update");
    if (!before) throw new PostError("No such proposal.", 404);
    if (before.status !== "draft") throw new PostError(`This proposal is ${before.status} already.`, 409);
    const status = action === "review" ? "reviewed" : "rejected";
    const [saved] = await tx
      .update(schema.labRecipeProposal)
      .set({ status, reviewedBy: who.label, reviewedAt: deps.now ?? new Date(), reviewNote: sanitizeText(note, 1000) || null })
      .where(eq(schema.labRecipeProposal.id, id))
      .returning();
    await audit(who, `lab.learning.proposal.${action}`, id, { recipe: `${before.recipeId}@${before.recipeVersion}`, from: before.status, to: status }, { db: tx, severity: "notice" });
    return saved!;
  });
  return proposalView(row);
}

/**
 * Whether a new run may reuse an earlier run's signed evidence: the recipe's latest passes, newest first, each checked
 * in full; the first that passes every check is reused. When none does, the refusal of the candidate that came closest
 * (the furthest check it reached) says why.
 */
export async function findReusableEvidence(req: ReuseRequest, deps: Deps & { env?: Record<string, string | undefined> } = {}): Promise<ReuseDecision> {
  const env = await runtimeEnv(deps.env);
  const cfg = deps.cfg ?? learningConfig(env);
  const ctx = { enabled: cfg.reuse, key: countersignKey(env), now: deps.now ?? new Date(), maxAgeMs: cfg.reuseMaxAgeMs };
  if (!cfg.reuse) return checkReuse(req, null, ctx);
  const db = deps.db ?? (await getDb());
  const rows = await db
    .select()
    .from(schema.labExecutionOutcome)
    .where(and(eq(schema.labExecutionOutcome.recipeId, req.recipeId), eq(schema.labExecutionOutcome.outcome, "passed")))
    .orderBy(desc(sql`coalesce(${schema.labExecutionOutcome.finishedAt}, ${schema.labExecutionOutcome.recordedAt})`))
    .limit(20);
  if (!rows.length) return checkReuse(req, null, ctx);
  const evidence = await evidenceRows(rows.map((r) => r.evidenceId ?? "").filter(Boolean), db);
  const reached = (d: ReuseDecision) => (d.reuse ? REUSE_REFUSALS.length : REUSE_REFUSALS.indexOf(d.reason));
  let closest: ReuseDecision | null = null;
  for (const r of rows) {
    const o = outcomeRecord(r);
    const d = checkReuse(req, { outcome: o, evidence: o.evidenceId ? evidence.get(o.evidenceId) : undefined }, ctx);
    if (d.reuse) return d;
    if (!closest || reached(d) > reached(closest)) closest = d;
  }
  return closest!;
}
