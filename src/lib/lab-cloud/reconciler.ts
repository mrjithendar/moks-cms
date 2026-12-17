import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { audit } from "@/lib/audit";
import { log } from "@/lib/log";
import { recordLabCloudCleanup } from "@/lib/metrics";
import { PostError } from "@/lib/posts";
import { cloudAudit, type Actor } from "./cloud-audit";
import { cleanupDue, labOwnership } from "./ownership";

/**
 * Recovery of abandoned Lab cloud resources (KAN-210, D-415). The reconciler lists what is in a sandbox account (an
 * adapter; tests use a fake, the real one is not wired) and decides by tags alone (ownership.ts), never by the policy
 * engine, an approval or the provisioning kill switch, so it runs while any of those is down or off:
 *
 * - no Lab tag: not the Lab's. Never recorded, never touched.
 * - incomplete Lab tags: never deleted; recorded as quarantined and alerted.
 * - complete Lab tags: deleted only when expired (or its experiment was stopped at a hard limit) AND it matches the
 *   inventory, i.e. the CMS recorded it at apply, or its experiment is one the CMS approved or reserved for this
 *   account. A Lab-tagged resource of an experiment the CMS does not know is kept as "unknown" and alerted.
 * - lost CMS state (no inventory for the account): the inventory is rebuilt from tags; unknown experiments stay.
 * - the cloud refuses a delete (permission denied): the resource reads delete_failed, the account is quarantined (no
 *   new session or apply) and alerted; no further delete is tried in that run.
 *
 * cloudSideSweep() is the same rule without the CMS, as the cloud-side expiry function runs it (D-415): it deletes
 * only verified, expired resources and needs nothing from K3s.
 */
export type CloudResource = { id: string; type: string; region: string; tags: Record<string, string> };
export type CloudAccountRef = { accountRef: string; regions: string[] };
export class CloudPermissionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CloudPermissionError";
  }
}
export interface CloudInventoryAdapter {
  list(account: CloudAccountRef): Promise<CloudResource[]>;
  remove(account: CloudAccountRef, resource: CloudResource): Promise<void>;
}

/** No real inventory adapter is wired (D-415): listing refuses, so nothing is ever deleted by accident. */
export const notWiredInventory: CloudInventoryAdapter = {
  async list() {
    throw new Error("No cloud inventory adapter is wired (D-415): requires manual configuration.");
  },
  async remove() {
    throw new Error("No cloud inventory adapter is wired (D-415).");
  },
};

export type ReconcileReport = {
  accountId: string;
  rebuilt: boolean;
  deleted: string[];
  kept: string[];
  quarantined: string[];
  unknown: string[];
  failed: string[];
  gone: string[];
  untouched: number;
  accountQuarantined: boolean;
};

const UNRESOLVED = ["active", "quarantined", "unknown", "delete_failed"];

export async function quarantineAccount(actor: Actor, accountId: string, reason: string) {
  const db = await getDb();
  await db.transaction(async (tx) => {
    await tx.update(schema.labCloudAccount).set({ quarantinedAt: new Date(), quarantineReason: reason, updatedAt: new Date() }).where(eq(schema.labCloudAccount.id, accountId));
    await cloudAudit(actor, "account.quarantined", accountId, { reason }, tx);
    await audit(actor, "lab.cloud.account.quarantine", accountId, { reason }, { db: tx, severity: "critical" });
  });
}

export async function liftQuarantine(actor: Actor, accountId: string, reason: string): Promise<void> {
  const db = await getDb();
  await db.transaction(async (tx) => {
    const r = await tx.update(schema.labCloudAccount).set({ quarantinedAt: null, quarantineReason: null, updatedAt: new Date() }).where(eq(schema.labCloudAccount.id, accountId)).returning({ id: schema.labCloudAccount.id });
    if (!r.length) throw new PostError("No such account.", 404);
    await cloudAudit(actor, "account.quarantine_lifted", accountId, { reason }, tx);
    await audit(actor, "lab.cloud.account.quarantine_lifted", accountId, { reason }, { db: tx, severity: "warning" });
  });
}

/** Resources the Lab just applied: the inventory the reconciler matches against. */
export async function recordApplied(actor: Actor, accountId: string, experimentId: string, resources: CloudResource[]): Promise<void> {
  const db = await getDb();
  await db.transaction(async (tx) => {
    for (const r of resources) {
      const o = labOwnership(r.tags);
      await tx
        .insert(schema.labCloudResource)
        .values({ accountId, providerId: r.id, type: r.type, region: r.region, experimentId, tags: r.tags, ownership: o.verdict === "verified" ? "verified" : "partial", expiresAt: o.expiresAt, state: o.verdict === "verified" ? "active" : "quarantined", source: "apply" })
        .onConflictDoNothing();
    }
    await cloudAudit(actor, "resources.applied", experimentId, { accountId, count: resources.length }, tx);
  });
}

export async function reconcile(actor: Actor, accountId: string, adapter: CloudInventoryAdapter, opts: { now?: Date } = {}): Promise<ReconcileReport> {
  const now = opts.now ?? new Date();
  const db = await getDb();
  const [account] = await db.select().from(schema.labCloudAccount).where(eq(schema.labCloudAccount.id, accountId));
  if (!account) throw new PostError("No such account.", 404);
  const ref: CloudAccountRef = { accountRef: account.accountRef, regions: account.regions ?? [] };
  const report: ReconcileReport = { accountId, rebuilt: false, deleted: [], kept: [], quarantined: [], unknown: [], failed: [], gone: [], untouched: 0, accountQuarantined: false };

  let listing: CloudResource[];
  try {
    listing = await adapter.list(ref);
  } catch (e) {
    if (e instanceof CloudPermissionError) {
      await quarantineAccount(actor, accountId, `Listing refused: ${e.message}`);
      report.accountQuarantined = true;
      recordLabCloudCleanup("permission_denied");
      return report;
    }
    recordLabCloudCleanup("error");
    throw e;
  }

  const rows = await db.select().from(schema.labCloudResource).where(eq(schema.labCloudResource.accountId, accountId));
  const known = new Map(rows.map((r) => [r.providerId, r]));
  report.rebuilt = rows.length === 0 && listing.length > 0;
  const approved = await db
    .select({ experimentId: schema.labInfraApproval.experimentId })
    .from(schema.labInfraApproval)
    .where(and(eq(schema.labInfraApproval.accountId, accountId), inArray(schema.labInfraApproval.status, ["approved", "applied"])));
  const reservations = await db.select().from(schema.labCloudReservation).where(eq(schema.labCloudReservation.accountId, accountId));
  const knownExperiments = new Set([...approved.map((a) => a.experimentId), ...reservations.map((r) => r.experimentId)]);
  const stopped = new Set(reservations.filter((r) => r.status === "stopped").map((r) => r.experimentId));

  const upsert = async (r: CloudResource, values: Partial<typeof schema.labCloudResource.$inferInsert>) => {
    const o = labOwnership(r.tags);
    const base = { type: r.type, region: r.region, experimentId: o.experimentId, tags: r.tags, ownership: o.verdict === "verified" ? "verified" : "partial", expiresAt: o.expiresAt, lastSeenAt: now };
    await db
      .insert(schema.labCloudResource)
      .values({ accountId, providerId: r.id, state: "active", source: "rebuilt", ...base, ...values })
      .onConflictDoUpdate({ target: [schema.labCloudResource.accountId, schema.labCloudResource.providerId], set: { ...base, ...values } });
  };

  let deletesBlocked = false;
  for (const r of listing) {
    const o = labOwnership(r.tags);
    const row = known.get(r.id);
    if (o.verdict === "foreign") {
      report.untouched += 1;
      continue;
    }
    if (o.verdict === "partial") {
      await upsert(r, { state: "quarantined", note: `Incomplete Lab tags (${o.missing.join(", ")}): never deleted automatically.` });
      await cloudAudit(actor, "resource.quarantined", r.id, { accountId, missing: o.missing }, db);
      report.quarantined.push(r.id);
      recordLabCloudCleanup("quarantined");
      continue;
    }
    const recorded = row && row.source === "apply" && row.experimentId === o.experimentId;
    const inInventory = Boolean(recorded) || knownExperiments.has(o.experimentId!);
    if (!inInventory) {
      await upsert(r, { state: "unknown", note: "Lab tags, but an experiment the CMS does not know for this account: kept for review." });
      if (row?.state !== "unknown") await cloudAudit(actor, "resource.unknown", r.id, { accountId, experimentId: o.experimentId }, db);
      report.unknown.push(r.id);
      recordLabCloudCleanup("unknown");
      continue;
    }
    const due = cleanupDue(o, now) || stopped.has(o.experimentId!);
    if (!due || deletesBlocked) {
      await upsert(r, row ? {} : { state: "active" });
      report.kept.push(r.id);
      continue;
    }
    try {
      await adapter.remove(ref, r);
      await upsert(r, { state: "deleted", deletedAt: now, note: stopped.has(o.experimentId!) ? "Deleted: experiment stopped at a hard limit." : "Deleted: expired." });
      await cloudAudit(actor, "resource.deleted", r.id, { accountId, experimentId: o.experimentId, expiresAt: o.expiresAt?.toISOString() }, db);
      report.deleted.push(r.id);
      recordLabCloudCleanup("deleted");
    } catch (e) {
      const denied = e instanceof CloudPermissionError;
      await upsert(r, { state: "delete_failed", note: denied ? "The cloud refused the delete (permission denied)." : "The delete failed; retried next run." });
      await cloudAudit(actor, "resource.delete_failed", r.id, { accountId, denied }, db);
      report.failed.push(r.id);
      recordLabCloudCleanup(denied ? "permission_denied" : "error");
      if (denied) {
        deletesBlocked = true;
        if (!report.accountQuarantined) {
          await quarantineAccount(actor, accountId, "Cleanup was refused (permission denied): fix the cleanup role, then lift the quarantine.");
          report.accountQuarantined = true;
        }
      } else log.warn("lab cloud cleanup failed", { operation: "lab_cloud_cleanup", outcome: "error", errorType: (e as Error)?.name ?? "Error" });
    }
  }

  // Recorded resources the cloud no longer lists are gone (deleted elsewhere, e.g. by the cloud-side sweep).
  const seen = new Set(listing.map((r) => r.id));
  for (const row of rows) {
    if (seen.has(row.providerId) || !UNRESOLVED.includes(row.state)) continue;
    await db.update(schema.labCloudResource).set({ state: "gone", deletedAt: now }).where(eq(schema.labCloudResource.id, row.id));
    report.gone.push(row.providerId);
  }
  await cloudAudit(actor, "reconcile.done", accountId, { ...report, deleted: report.deleted.length, kept: report.kept.length, quarantined: report.quarantined.length, unknown: report.unknown.length, failed: report.failed.length, gone: report.gone.length }, db);
  return report;
}

/** The cloud-side expiry rule (D-415), with no CMS: delete verified, expired Lab resources; leave everything else. */
export async function cloudSideSweep(adapter: CloudInventoryAdapter, account: CloudAccountRef, now = new Date()): Promise<{ deleted: string[]; skipped: string[]; failed: string[] }> {
  const out = { deleted: [] as string[], skipped: [] as string[], failed: [] as string[] };
  for (const r of await adapter.list(account)) {
    if (!cleanupDue(labOwnership(r.tags), now)) {
      out.skipped.push(r.id);
      continue;
    }
    try {
      await adapter.remove(account, r);
      out.deleted.push(r.id);
    } catch {
      out.failed.push(r.id);
    }
  }
  return out;
}

/** Unresolved Lab resources per account (for the page and the rollback's precondition). */
export async function unresolvedCount(): Promise<number> {
  const db = await getDb();
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.labCloudResource).where(inArray(schema.labCloudResource.state, UNRESOLVED));
  return Number(r?.n ?? 0);
}
