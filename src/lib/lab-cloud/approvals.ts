import { and, desc, eq, inArray, ne, or } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { audit } from "@/lib/audit";
import { PostError } from "@/lib/posts";
import { ACTIVE_POLICY, evaluatePlan, limitsSchema, planDigest, type Evaluation, type Limits, type PolicyBundle } from "./infra-policy";
import { EXPERIMENT_RE, SANDBOX_REGISTRY, registryVerdict, type SandboxRegistry } from "./model";

/**
 * Plan approvals for Lab cloud experiments (KAN-209, D-414). A plan is submitted (authored) by the Lab or a person,
 * evaluated at once against the active policy bundle and stored as `pending` (allowed) or `denied` (with reasons),
 * with its sanitised diff; the raw plan is not kept. Someone other than its author approves it, for at most 24 hours;
 * the approval binds the account, region, experiment, source and plan digests, policy version and limits. The apply
 * gate (apply-gate.ts) checks every one of them again immediately before apply. Every step is audit-logged.
 */

type Who = { id?: string | null; label: string };
type Row = typeof schema.labInfraApproval.$inferSelect;

export const MAX_APPROVAL_MINUTES = 24 * 60;
const HEX64 = /^[0-9a-f]{64}$/;

export const submitPlanInput = z
  .object({
    accountId: z.string().uuid(),
    region: z.string().trim().max(30),
    experimentId: z.string().trim().regex(EXPERIMENT_RE, "experimentId: 3 to 48 lowercase letters, digits or hyphens"),
    sourceDigest: z.string().trim().regex(HEX64, "sourceDigest: a sha256 in hex"),
    plan: z.record(z.string(), z.unknown()),
    limits: limitsSchema.partial().optional(),
    publicRoutes: z.array(z.string().max(200)).max(5).optional(),
  })
  .strict();
export type SubmitPlanInput = z.infer<typeof submitPlanInput>;

export const approvalActionInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve"), ttlMinutes: z.number().int().min(5).max(MAX_APPROVAL_MINUTES).default(60) }).strict(),
  z.object({ action: z.literal("invalidate"), reason: z.string().trim().min(3).max(300) }).strict(),
]);

export type ApprovalView = {
  id: string;
  accountId: string;
  accountRef: string | null;
  region: string;
  experimentId: string;
  sourceDigest: string;
  planDigest: string;
  policyVersion: string;
  policyCurrent: boolean;
  limits: Record<string, unknown>;
  publicRoutes: string[];
  decision: Record<string, unknown>;
  diff: unknown[];
  status: string;
  effectiveStatus: string;
  authoredBy: string;
  approvedBy: string | null;
  approvedAt: string | null;
  expiresAt: string | null;
  invalidatedReason: string | null;
  appliedAt: string | null;
  createdAt: string;
};

export function approvalView(r: Row, accountRef: string | null, now = new Date()): ApprovalView {
  const expired = r.status === "approved" && r.expiresAt !== null && r.expiresAt.getTime() <= now.getTime();
  return {
    id: r.id,
    accountId: r.accountId,
    accountRef,
    region: r.region,
    experimentId: r.experimentId,
    sourceDigest: r.sourceDigest,
    planDigest: r.planDigest,
    policyVersion: r.policyVersion,
    policyCurrent: r.policyVersion === ACTIVE_POLICY.version,
    limits: r.limits,
    publicRoutes: r.publicRoutes,
    decision: r.decision,
    diff: r.diff,
    status: r.status,
    effectiveStatus: expired ? "expired" : r.status,
    authoredBy: r.authoredBy,
    approvedBy: r.approvedBy,
    approvedAt: r.approvedAt?.toISOString() ?? null,
    expiresAt: r.expiresAt?.toISOString() ?? null,
    invalidatedReason: r.invalidatedReason,
    appliedAt: r.appliedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
  };
}

export async function listApprovals(limit = 50): Promise<ApprovalView[]> {
  const db = await getDb();
  const rows = await db
    .select({ a: schema.labInfraApproval, ref: schema.labCloudAccount.accountRef })
    .from(schema.labInfraApproval)
    .leftJoin(schema.labCloudAccount, eq(schema.labCloudAccount.id, schema.labInfraApproval.accountId))
    .orderBy(desc(schema.labInfraApproval.createdAt))
    .limit(limit);
  return rows.map((r) => approvalView(r.a, r.ref));
}

export async function getApproval(id: string): Promise<Row> {
  const db = await getDb();
  const [row] = await db.select().from(schema.labInfraApproval).where(eq(schema.labInfraApproval.id, id));
  if (!row) throw new PostError("No such plan approval.", 404);
  return row;
}

/** Submit a plan: evaluate it now and record it pending (allowed) or denied (with every reason). */
export async function submitPlan(
  author: Who,
  input: SubmitPlanInput,
  deps: { policy?: PolicyBundle; registry?: SandboxRegistry; now?: Date } = {},
): Promise<{ approval: ApprovalView; evaluation: Evaluation }> {
  const policy = deps.policy ?? ACTIVE_POLICY;
  const registry = deps.registry ?? SANDBOX_REGISTRY;
  const now = deps.now ?? new Date();
  const limits: Limits = limitsSchema.parse(input.limits ?? {});
  const db = await getDb();
  const [account] = await db.select().from(schema.labCloudAccount).where(eq(schema.labCloudAccount.id, input.accountId));
  if (!account) throw new PostError("No such cloud account.", 404);
  const evaluation = evaluatePlan(input.plan, {
    accountRef: account.accountRef,
    region: input.region,
    experimentId: input.experimentId,
    accountRegions: account.regions,
    limits,
    publicRoutes: input.publicRoutes ?? [],
    now,
    productionAccounts: registry.production.map((p) => p.accountRef),
  }, policy);
  const v = registryVerdict(registry, account);
  if (!v.ok) evaluation.reasons.unshift({ code: v.reason === "production_account" ? "production_target" : v.reason, message: v.detail });
  if (account.status !== "enabled") evaluation.reasons.unshift({ code: "account_not_enabled", message: `The account is ${account.status}.` });
  evaluation.decision = evaluation.reasons.length ? "deny" : "allow";
  const digest = planDigest(input.plan);
  const row = await db.transaction(async (tx) => {
    const [open] = await tx
      .select({ id: schema.labInfraApproval.id })
      .from(schema.labInfraApproval)
      .where(and(eq(schema.labInfraApproval.experimentId, input.experimentId), eq(schema.labInfraApproval.planDigest, digest), inArray(schema.labInfraApproval.status, ["pending", "approved"])));
    if (open) throw new PostError("This plan is already waiting for approval or approved.", 409);
    const [saved] = await tx
      .insert(schema.labInfraApproval)
      .values({
        accountId: account.id,
        region: input.region,
        experimentId: input.experimentId,
        sourceDigest: input.sourceDigest,
        planDigest: digest,
        policyVersion: policy.version,
        limits,
        publicRoutes: input.publicRoutes ?? [],
        decision: { decision: evaluation.decision, reasons: evaluation.reasons, counts: evaluation.counts },
        diff: evaluation.diff,
        status: evaluation.decision === "allow" ? "pending" : "denied",
        authoredBy: author.label,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    await audit(author, "lab.cloud.plan.submit", saved!.id, { experiment: input.experimentId, account: account.accountRef, region: input.region, plan: digest, source: input.sourceDigest, policy: policy.version, decision: evaluation.decision, reasons: evaluation.reasons.map((r) => r.code) }, { db: tx });
    return saved!;
  });
  return { approval: approvalView(row, account.accountRef, now), evaluation };
}

/** Approve a pending plan: not by its author, under the current policy, for an enabled account, for a limited time. */
export async function approvePlan(approver: Who, id: string, ttlMinutes = 60, deps: { now?: Date; registry?: SandboxRegistry } = {}): Promise<ApprovalView> {
  const now = deps.now ?? new Date();
  const db = await getDb();
  const row = await db.transaction(async (tx) => {
    const [r] = await tx.select().from(schema.labInfraApproval).where(eq(schema.labInfraApproval.id, id)).for("update");
    if (!r) throw new PostError("No such plan approval.", 404);
    const problems: string[] = [];
    if (r.status !== "pending") problems.push(`The plan is ${r.status}: only a pending plan can be approved.`);
    if (r.authoredBy === approver.label) problems.push("The plan's author cannot approve it: another person approves.");
    if (r.policyVersion !== ACTIVE_POLICY.version) problems.push(`The plan was checked under ${r.policyVersion}; submit it again under ${ACTIVE_POLICY.version}.`);
    const [account] = await tx.select().from(schema.labCloudAccount).where(eq(schema.labCloudAccount.id, r.accountId));
    if (!account || account.status !== "enabled") problems.push("The account is not enabled.");
    else {
      const v = registryVerdict(deps.registry ?? SANDBOX_REGISTRY, account);
      if (!v.ok) problems.push(v.detail);
    }
    if (problems.length) throw new PostError(problems[0]!, 422, problems);
    const minutes = Math.min(MAX_APPROVAL_MINUTES, Math.max(5, ttlMinutes));
    const [saved] = await tx
      .update(schema.labInfraApproval)
      .set({ status: "approved", approvedBy: approver.label, approvedAt: now, expiresAt: new Date(now.getTime() + minutes * 60_000), updatedAt: now })
      .where(eq(schema.labInfraApproval.id, id))
      .returning();
    await audit(approver, "lab.cloud.plan.approve", id, { experiment: r.experimentId, account: account!.accountRef, region: r.region, plan: r.planDigest, source: r.sourceDigest, policy: r.policyVersion, limits: r.limits, minutes }, { db: tx, severity: "notice" });
    return { saved: saved!, ref: account!.accountRef };
  });
  return approvalView(row.saved, row.ref, now);
}

export async function invalidateApproval(actor: Who, id: string, reason: string): Promise<ApprovalView> {
  const db = await getDb();
  const row = await db.transaction(async (tx) => {
    const [r] = await tx.select().from(schema.labInfraApproval).where(eq(schema.labInfraApproval.id, id)).for("update");
    if (!r) throw new PostError("No such plan approval.", 404);
    if (!["pending", "approved"].includes(r.status)) throw new PostError(`The plan is ${r.status}: nothing to invalidate.`, 422);
    const [saved] = await tx.update(schema.labInfraApproval).set({ status: "invalidated", invalidatedAt: new Date(), invalidatedReason: reason, updatedAt: new Date() }).where(eq(schema.labInfraApproval.id, id)).returning();
    await audit(actor, "lab.cloud.plan.invalidate", id, { experiment: r.experimentId, reason }, { db: tx, severity: "notice" });
    return saved!;
  });
  return approvalView(row, null);
}

/**
 * Rollback helper: invalidate every open approval made under another policy version than the active one, or for an
 * account that is no longer enabled (after a bundle is restored, or an account disabled).
 */
export async function invalidateStaleApprovals(actor: Who, reason: string): Promise<number> {
  const db = await getDb();
  return db.transaction(async (tx) => {
    const notEnabled = tx.select({ id: schema.labCloudAccount.id }).from(schema.labCloudAccount).where(ne(schema.labCloudAccount.status, "enabled"));
    const rows = await tx
      .update(schema.labInfraApproval)
      .set({ status: "invalidated", invalidatedAt: new Date(), invalidatedReason: reason, updatedAt: new Date() })
      .where(and(inArray(schema.labInfraApproval.status, ["pending", "approved"]), or(ne(schema.labInfraApproval.policyVersion, ACTIVE_POLICY.version), inArray(schema.labInfraApproval.accountId, notEnabled))))
      .returning({ id: schema.labInfraApproval.id });
    await audit(actor, "lab.cloud.plan.invalidate_stale", ACTIVE_POLICY.version, { reason, count: rows.length }, { db: tx, severity: "notice" });
    return rows.length;
  });
}
