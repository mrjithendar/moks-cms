import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { audit } from "@/lib/audit";
import { recordLabCloudSpend } from "@/lib/metrics";
import { PostError } from "@/lib/posts";
import { cloudAudit, type Actor } from "./cloud-audit";
import { EXPERIMENT_RE } from "./model";

/**
 * Lab cloud spend control (KAN-210, D-415). Each tenant has one budget row (per experiment, per day, per month; no
 * row: nothing can be reserved). An experiment reserves its estimated cost once, before apply, in one transaction
 * under an advisory lock per tenant (the pattern of dataforseo_budget_holds, D-340), so two experiments racing for the
 * same dollars cannot both get them. Usage counts, for every reservation of the period, the larger of its estimate and
 * what billing has charged so far, plus charges no reservation claims; billing arrives late, so the estimate holds the
 * place until the charges exceed it. No estimate: the reservation waits for an admin's review and nothing is applied.
 * Hard limits (resources, invocations, runtime) apply whatever billing says: an experiment past one is stopped, its
 * credentials revoked and its resources become due for cleanup. Charges are idempotent by billing line id.
 */
export const HARD_LIMITS = { maxResources: 8, maxInvocations: 10_000, maxRuntimeSeconds: 4 * 3600 } as const;
const DEFAULT_LIMITS = { maxResources: 4, maxInvocations: 1000, maxRuntimeSeconds: 3600 };

const usd = z.number().finite().min(0).max(100_000);
export const budgetInput = z
  .object({ tenant: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{1,47}$/), experimentUsd: usd, dailyUsd: usd, monthlyUsd: usd })
  .strict()
  .refine((b) => b.experimentUsd <= b.dailyUsd && b.dailyUsd <= b.monthlyUsd, "Limits must grow: per experiment ≤ per day ≤ per month.");
export const reserveInput = z
  .object({
    experimentId: z.string().regex(EXPERIMENT_RE),
    accountId: z.string().uuid(),
    approvalId: z.string().uuid().optional(),
    /** null or absent: no estimate (the reservation waits for review). */
    estimateUsd: usd.nullable().optional(),
    limits: z.object({ maxResources: z.number().int().min(1).max(50), maxInvocations: z.number().int().min(0).max(1_000_000), maxRuntimeSeconds: z.number().int().min(1).max(86_400) }).partial().optional(),
  })
  .strict();
export const reviewInput = z.object({ estimateUsd: usd }).strict();
export const chargeLine = z.object({
  billingLineId: z.string().trim().min(1).max(200),
  accountId: z.string().uuid(),
  experimentId: z.string().regex(EXPERIMENT_RE).nullable().optional(),
  amountUsd: usd,
  usageDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

export type ReserveResult = { status: "reserved" | "needs_review" | "refused"; reason: string | null; reservationId: string | null; created: boolean };
type Exec = Pick<Db, "execute">;
const num = (v: unknown) => Number(v ?? 0);
const lockTenant = (tx: Exec, tenant: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`lab_cloud_budget:${tenant}`}, 0))`);

/** The tenant's spend in the day and month of `now`: max(estimate, charged) per reservation plus unclaimed charges. */
export async function tenantUsage(exec: Exec, tenant: string, now: Date): Promise<{ day: number; month: number }> {
  const at = now.toISOString();
  const [r] = rowsOf<{ day: string | null; month: string | null }>(
    await exec.execute(sql`
      with res as (
        select created_at, greatest(coalesce(estimate_usd, 0), charged_usd) as amount from lab_cloud_reservation
        where tenant = ${tenant} and status in ('reserved', 'stopped', 'released')
      ), loose as (
        select c.usage_date::timestamptz as created_at, c.amount_usd as amount from lab_cloud_charge c
        where c.tenant = ${tenant} and (c.experiment_id is null or not exists (select 1 from lab_cloud_reservation r where r.experiment_id = c.experiment_id and r.status in ('reserved', 'stopped', 'released')))
      ), alls as (select * from res union all select * from loose)
      select
        sum(amount) filter (where created_at >= date_trunc('day', ${at}::timestamptz, 'UTC')) as day,
        sum(amount) filter (where created_at >= date_trunc('month', ${at}::timestamptz, 'UTC')) as month
      from alls`),
  );
  return { day: num(r?.day), month: num(r?.month) };
}

type Budget = { experimentUsd: number; dailyUsd: number; monthlyUsd: number };
async function budgetOf(exec: Exec, tenant: string): Promise<Budget | null> {
  const [b] = rowsOf<{ experiment_usd: string; daily_usd: string; monthly_usd: string }>(await exec.execute(sql`select experiment_usd, daily_usd, monthly_usd from lab_cloud_budget where tenant = ${tenant}`));
  return b ? { experimentUsd: num(b.experiment_usd), dailyUsd: num(b.daily_usd), monthlyUsd: num(b.monthly_usd) } : null;
}

/** Why `estimate` does not fit, or null when it does. Call under the tenant's lock. */
async function overBudget(exec: Exec, tenant: string, estimate: number, now: Date): Promise<string | null> {
  const b = await budgetOf(exec, tenant);
  if (!b) return `No budget is set for tenant ${tenant}: nothing can be reserved.`;
  if (estimate > b.experimentUsd) return `The estimate $${estimate.toFixed(2)} exceeds the per-experiment limit $${b.experimentUsd.toFixed(2)}.`;
  const used = await tenantUsage(exec, tenant, now);
  if (used.day + estimate > b.dailyUsd) return `The daily budget is used: $${used.day.toFixed(2)} of $${b.dailyUsd.toFixed(2)} spent or reserved today.`;
  if (used.month + estimate > b.monthlyUsd) return `The monthly budget is used: $${used.month.toFixed(2)} of $${b.monthlyUsd.toFixed(2)} spent or reserved this month.`;
  return null;
}

export async function setBudget(actor: Actor, input: z.infer<typeof budgetInput>): Promise<void> {
  const db = await getDb();
  await db.transaction(async (tx) => {
    await lockTenant(tx, input.tenant);
    await tx
      .insert(schema.labCloudBudget)
      .values({ tenant: input.tenant, experimentUsd: String(input.experimentUsd), dailyUsd: String(input.dailyUsd), monthlyUsd: String(input.monthlyUsd), updatedBy: actor.label })
      .onConflictDoUpdate({ target: schema.labCloudBudget.tenant, set: { experimentUsd: String(input.experimentUsd), dailyUsd: String(input.dailyUsd), monthlyUsd: String(input.monthlyUsd), updatedBy: actor.label, updatedAt: new Date() } });
    await cloudAudit(actor, "budget.set", input.tenant, { experimentUsd: input.experimentUsd, dailyUsd: input.dailyUsd, monthlyUsd: input.monthlyUsd }, tx);
    await audit(actor, "lab.cloud.budget.set", input.tenant, { experimentUsd: input.experimentUsd, dailyUsd: input.dailyUsd, monthlyUsd: input.monthlyUsd }, { db: tx, severity: "notice" });
  });
}

/**
 * Reserve an experiment's estimated cost, atomically. Idempotent per experiment: a second call returns the existing
 * reservation. Refusals are audited and not stored, so the experiment can try again after the budget is raised.
 */
export async function reserve(actor: Actor, raw: z.input<typeof reserveInput>, opts: { now?: Date } = {}): Promise<ReserveResult> {
  const input = reserveInput.parse(raw);
  const now = opts.now ?? new Date();
  const db = await getDb();
  const result = await db.transaction(async (tx): Promise<ReserveResult & { tenant: string | null }> => {
    const [account] = await tx.select().from(schema.labCloudAccount).where(eq(schema.labCloudAccount.id, input.accountId));
    if (!account) return { status: "refused", reason: "Unknown account.", reservationId: null, created: false, tenant: null };
    const tenant = account.scope;
    await lockTenant(tx, tenant);
    const [existing] = await tx.select().from(schema.labCloudReservation).where(eq(schema.labCloudReservation.experimentId, input.experimentId));
    if (existing) return { status: existing.status === "needs_review" ? "needs_review" : existing.status === "reserved" ? "reserved" : "refused", reason: existing.reason, reservationId: existing.id, created: false, tenant };
    const refuse = (reason: string) => ({ status: "refused" as const, reason, reservationId: null, created: false, tenant });
    if (account.status !== "enabled") return refuse(`The account is ${account.status}.`);
    if (account.quarantinedAt) return refuse("The account is quarantined: nothing new is provisioned until an admin lifts it.");
    let approvalLimits: Record<string, unknown> = {};
    if (input.approvalId) {
      const [a] = await tx.select().from(schema.labInfraApproval).where(eq(schema.labInfraApproval.id, input.approvalId));
      if (!a || a.experimentId !== input.experimentId || a.accountId !== input.accountId) return refuse("The approval is for another experiment or account.");
      approvalLimits = a.limits ?? {};
    }
    const pick = (k: keyof typeof DEFAULT_LIMITS) => Number(input.limits?.[k] ?? approvalLimits[k] ?? DEFAULT_LIMITS[k]);
    const limits = { maxResources: pick("maxResources"), maxInvocations: pick("maxInvocations"), maxRuntimeSeconds: pick("maxRuntimeSeconds") };
    const over = (Object.keys(HARD_LIMITS) as (keyof typeof HARD_LIMITS)[]).filter((k) => limits[k] > HARD_LIMITS[k]);
    if (over.length) return refuse(`Above the hard limits: ${over.map((k) => `${k} ${limits[k]} > ${HARD_LIMITS[k]}`).join(", ")}.`);
    const estimate = input.estimateUsd ?? approvalLimits.estimateUsd;
    const row = { experimentId: input.experimentId, tenant, accountId: account.id, approvalId: input.approvalId ?? null, ...limits, createdBy: actor.label, createdAt: now };
    if (typeof estimate !== "number" || !Number.isFinite(estimate)) {
      const [r] = await tx.insert(schema.labCloudReservation).values({ ...row, estimateUsd: null, status: "needs_review", reason: "No cost estimate: an admin reviews it before anything is applied." }).returning();
      await cloudAudit(actor, "reservation.needs_review", input.experimentId, { tenant, accountId: account.id, approvalId: input.approvalId ?? null }, tx);
      return { status: "needs_review", reason: r!.reason, reservationId: r!.id, created: true, tenant };
    }
    const why = await overBudget(tx, tenant, estimate, now);
    if (why) {
      await cloudAudit(actor, "reservation.refused", input.experimentId, { tenant, estimateUsd: estimate, reason: why }, tx);
      return refuse(why);
    }
    const [r] = await tx.insert(schema.labCloudReservation).values({ ...row, estimateUsd: String(estimate), status: "reserved" }).returning();
    await cloudAudit(actor, "reservation.reserved", input.experimentId, { tenant, accountId: account.id, approvalId: input.approvalId ?? null, estimateUsd: estimate, ...limits }, tx);
    return { status: "reserved", reason: null, reservationId: r!.id, created: true, tenant };
  });
  if (result.created || result.status === "refused") recordLabCloudSpend(result.created ? result.status : "refused");
  return { status: result.status, reason: result.reason, reservationId: result.reservationId, created: result.created };
}

/** An admin gives a needs_review reservation its estimate; it is then reserved or refused like any other. */
export async function reviewReservation(actor: Actor, id: string, estimateUsd: number, opts: { now?: Date } = {}): Promise<ReserveResult> {
  const now = opts.now ?? new Date();
  const db = await getDb();
  return db.transaction(async (tx) => {
    const [r0] = await tx.select().from(schema.labCloudReservation).where(eq(schema.labCloudReservation.id, id));
    if (!r0) throw new PostError("No such reservation.", 404);
    await lockTenant(tx, r0.tenant);
    const [r] = await tx.select().from(schema.labCloudReservation).where(eq(schema.labCloudReservation.id, id));
    if (r!.status !== "needs_review") throw new PostError(`Only a reservation waiting for review can be reviewed (this one is ${r!.status}).`, 422);
    const why = await overBudget(tx, r!.tenant, estimateUsd, now);
    const status = why ? "refused" : "reserved";
    await tx.update(schema.labCloudReservation).set({ estimateUsd: String(estimateUsd), status, reason: why, decidedBy: actor.label }).where(eq(schema.labCloudReservation.id, id));
    await cloudAudit(actor, `reservation.review.${status}`, r!.experimentId, { estimateUsd, reason: why }, tx);
    await audit(actor, "lab.cloud.reservation.review", id, { status, estimateUsd }, { db: tx, severity: "notice" });
    recordLabCloudSpend(status);
    return { status, reason: why, reservationId: id, created: false };
  });
}

export async function releaseReservation(actor: Actor, experimentId: string, now = new Date()): Promise<void> {
  const db = await getDb();
  await db.transaction(async (tx) => {
    await tx.update(schema.labCloudReservation).set({ status: "released", endedAt: now }).where(sql`${schema.labCloudReservation.experimentId} = ${experimentId} and ${schema.labCloudReservation.status} in ('reserved', 'needs_review')`);
    await cloudAudit(actor, "reservation.released", experimentId, {}, tx);
  });
}

/**
 * Usage the Lab observed for a running experiment (invocations, runtime). Counters only grow. Past a hard limit the
 * experiment is stopped: its reservation reads `stopped`, its credentials are revoked (lab_cloud_revocation, D-413) and
 * the reconciler treats its resources as due. Independent of billing, which may lag by a day.
 */
export async function recordUsage(actor: Actor, experimentId: string, usage: { invocations?: number; runtimeSeconds?: number }, now = new Date()): Promise<{ stopped: boolean; breaches: string[] }> {
  const db = await getDb();
  return db.transaction(async (tx) => {
    const [r] = await tx.select().from(schema.labCloudReservation).where(eq(schema.labCloudReservation.experimentId, experimentId));
    if (!r) throw new PostError("No reservation for this experiment.", 404);
    const invocations = Math.max(r.invocations, Math.floor(usage.invocations ?? 0));
    const runtimeSeconds = Math.max(r.runtimeSeconds, Math.floor(usage.runtimeSeconds ?? 0));
    const breaches = [
      ...(invocations > r.maxInvocations ? [`invocations ${invocations} > ${r.maxInvocations}`] : []),
      ...(runtimeSeconds > r.maxRuntimeSeconds ? [`runtime ${runtimeSeconds}s > ${r.maxRuntimeSeconds}s`] : []),
    ];
    const stop = breaches.length > 0 && r.status !== "stopped";
    await tx
      .update(schema.labCloudReservation)
      .set({ invocations, runtimeSeconds, ...(stop ? { status: "stopped", reason: `Hard limit: ${breaches.join(", ")}.`, endedAt: now } : {}) })
      .where(eq(schema.labCloudReservation.id, r.id));
    if (stop) {
      await tx.insert(schema.labCloudRevocation).values({ experimentId, reason: `hard limit: ${breaches.join(", ")}`, revokedBy: actor.label }).onConflictDoNothing();
      await cloudAudit(actor, "experiment.stopped", experimentId, { breaches }, tx);
      await audit(actor, "lab.cloud.experiment.stopped", experimentId, { breaches }, { db: tx, severity: "warning" });
      recordLabCloudSpend("stopped");
    }
    return { stopped: stop || r.status === "stopped", breaches };
  });
}

/**
 * Billing lines, possibly days late and possibly repeated: each is stored once by its billing line id, and an
 * experiment's charged amount is recomputed from its stored lines, so a repeated or replayed line never counts twice.
 */
export async function recordCharges(actor: Actor, lines: z.input<typeof chargeLine>[]): Promise<{ recorded: number; duplicates: number }> {
  const parsed = z.array(chargeLine).max(5000).parse(lines);
  const db = await getDb();
  return db.transaction(async (tx) => {
    let recorded = 0;
    const touched = new Set<string>();
    for (const l of parsed) {
      const [account] = await tx.select({ scope: schema.labCloudAccount.scope }).from(schema.labCloudAccount).where(eq(schema.labCloudAccount.id, l.accountId));
      if (!account) throw new PostError(`Billing line ${l.billingLineId}: unknown account.`, 422);
      const ins = await tx
        .insert(schema.labCloudCharge)
        .values({ billingLineId: l.billingLineId, accountId: l.accountId, tenant: account.scope, experimentId: l.experimentId ?? null, amountUsd: String(l.amountUsd), usageDate: l.usageDate })
        .onConflictDoNothing()
        .returning({ id: schema.labCloudCharge.billingLineId });
      if (ins.length) {
        recorded += 1;
        if (l.experimentId) touched.add(l.experimentId);
      }
    }
    for (const exp of touched) {
      await tx.execute(sql`update lab_cloud_reservation set charged_usd = coalesce((select sum(amount_usd) from lab_cloud_charge where experiment_id = ${exp}), 0) where experiment_id = ${exp}`);
    }
    const duplicates = parsed.length - recorded;
    await cloudAudit(actor, "charges.recorded", null, { recorded, duplicates, experiments: [...touched] }, tx);
    return { recorded, duplicates };
  });
}

export type SpendView = {
  budgets: { tenant: string; experimentUsd: number; dailyUsd: number; monthlyUsd: number; usedToday: number; usedMonth: number; updatedBy: string | null }[];
  reservations: { id: string; experimentId: string; tenant: string; status: string; reason: string | null; estimateUsd: number | null; chargedUsd: number; invocations: number; maxInvocations: number; runtimeSeconds: number; maxRuntimeSeconds: number; maxResources: number; createdAt: string }[];
  resources: { id: string; accountId: string; providerId: string; type: string; region: string; experimentId: string | null; state: string; source: string; note: string | null; expiresAt: string | null; lastSeenAt: string }[];
};

/** What the Lab page shows: budgets with today's and this month's use, recent reservations, unresolved resources. */
export async function spendView(now = new Date()): Promise<SpendView> {
  const db = await getDb();
  const budgets = await db.select().from(schema.labCloudBudget).orderBy(schema.labCloudBudget.tenant);
  const out: SpendView["budgets"] = [];
  for (const b of budgets) {
    const used = await tenantUsage(db, b.tenant, now);
    out.push({ tenant: b.tenant, experimentUsd: num(b.experimentUsd), dailyUsd: num(b.dailyUsd), monthlyUsd: num(b.monthlyUsd), usedToday: used.day, usedMonth: used.month, updatedBy: b.updatedBy });
  }
  const reservations = await db.select().from(schema.labCloudReservation).orderBy(sql`${schema.labCloudReservation.createdAt} desc`).limit(50);
  const resources = await db
    .select()
    .from(schema.labCloudResource)
    .where(sql`${schema.labCloudResource.state} in ('active', 'quarantined', 'unknown', 'delete_failed') or ${schema.labCloudResource.lastSeenAt} > ${new Date(now.getTime() - 7 * 86_400_000)}`)
    .orderBy(sql`${schema.labCloudResource.lastSeenAt} desc`)
    .limit(100);
  return {
    budgets: out,
    reservations: reservations.map((r) => ({ id: r.id, experimentId: r.experimentId, tenant: r.tenant, status: r.status, reason: r.reason, estimateUsd: r.estimateUsd === null ? null : num(r.estimateUsd), chargedUsd: num(r.chargedUsd), invocations: r.invocations, maxInvocations: r.maxInvocations, runtimeSeconds: r.runtimeSeconds, maxRuntimeSeconds: r.maxRuntimeSeconds, maxResources: r.maxResources, createdAt: r.createdAt.toISOString() })),
    resources: resources.map((r) => ({ id: r.id, accountId: r.accountId, providerId: r.providerId, type: r.type, region: r.region, experimentId: r.experimentId, state: r.state, source: r.source, note: r.note, expiresAt: r.expiresAt?.toISOString() ?? null, lastSeenAt: r.lastSeenAt.toISOString() })),
  };
}
