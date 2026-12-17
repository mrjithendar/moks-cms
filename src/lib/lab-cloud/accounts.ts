import { and, asc, eq, isNull } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { audit } from "@/lib/audit";
import { PostError } from "@/lib/posts";
import { accountProblems, enableProblems, PROVIDER_CAPABILITIES, SANDBOX_REGISTRY, registryVerdict, type CreateAccountInput, type Provider, type SandboxRegistry, type UpdateAccountInput } from "./model";

/**
 * Cloud sandbox account records (KAN-208, D-413). Admins only (the routes use seoRoute); every change is audit-logged
 * in the same transaction. Records hold no secret, so the view returns every field; the role ARN is a reference.
 * Enabling an account records the admin as its approver and needs the account in the sandbox registry in Git.
 * Revoking is final and also refuses every new session at once (the broker reads the status per request).
 */

type Row = typeof schema.labCloudAccount.$inferSelect;
type Who = { id: string; label: string };

export type AccountView = {
  id: string;
  name: string;
  provider: string;
  accountRef: string;
  regions: string[];
  scope: string;
  trustRef: string | null;
  status: string;
  supported: boolean;
  capability: string;
  inRegistry: boolean;
  registryNote: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  connectionStatus: string;
  connectionDetail: Record<string, unknown>;
  lastCheckedAt: string | null;
  revokedAt: string | null;
  quarantinedAt: string | null;
  quarantineReason: string | null;
  updatedAt: string;
};

export function accountView(r: Row, registry: SandboxRegistry = SANDBOX_REGISTRY): AccountView {
  const v = registryVerdict(registry, r);
  const cap = PROVIDER_CAPABILITIES[r.provider as Provider];
  return {
    id: r.id,
    name: r.name,
    provider: r.provider,
    accountRef: r.accountRef,
    regions: r.regions ?? [],
    scope: r.scope,
    trustRef: r.trustRef,
    status: r.status,
    supported: cap?.federation === "supported",
    capability: cap?.detail ?? "unknown provider",
    inRegistry: v.ok,
    registryNote: v.ok ? null : v.detail,
    approvedBy: r.approvedBy,
    approvedAt: r.approvedAt?.toISOString() ?? null,
    connectionStatus: r.connectionStatus,
    connectionDetail: r.connectionDetail ?? {},
    lastCheckedAt: r.lastCheckedAt?.toISOString() ?? null,
    revokedAt: r.revokedAt?.toISOString() ?? null,
    quarantinedAt: r.quarantinedAt?.toISOString() ?? null,
    quarantineReason: r.quarantineReason ?? null,
    updatedAt: r.updatedAt.toISOString(),
  };
}

const refused = (problems: string[]) => new PostError(problems[0] ?? "The account is not valid.", 422, problems);

export async function listAccounts(registry?: SandboxRegistry): Promise<AccountView[]> {
  const db = await getDb();
  const rows = await db.select().from(schema.labCloudAccount).orderBy(asc(schema.labCloudAccount.createdAt));
  return rows.map((r) => accountView(r, registry));
}

export async function getAccount(id: string, registry?: SandboxRegistry): Promise<AccountView> {
  const db = await getDb();
  const [row] = await db.select().from(schema.labCloudAccount).where(eq(schema.labCloudAccount.id, id));
  if (!row) throw new PostError("No such cloud account.", 404);
  return accountView(row, registry);
}

/** Record an account, pending. Azure and GCP are recorded with connection status "unsupported". */
export async function createAccount(who: Who, input: CreateAccountInput): Promise<AccountView> {
  const problems = accountProblems(input);
  if (problems.length) throw refused(problems);
  const db = await getDb();
  const row = await db.transaction(async (tx) => {
    const [exists] = await tx.select({ id: schema.labCloudAccount.id }).from(schema.labCloudAccount).where(eq(schema.labCloudAccount.accountRef, input.accountRef));
    if (exists) throw new PostError("This account is registered already: one registration per account keeps tenants apart.", 409);
    const supported = PROVIDER_CAPABILITIES[input.provider].federation === "supported";
    const [saved] = await tx
      .insert(schema.labCloudAccount)
      .values({
        name: input.name,
        provider: input.provider,
        accountRef: input.accountRef,
        regions: input.regions,
        scope: input.scope,
        trustRef: input.trustRef || null,
        status: "pending",
        isSandbox: true,
        connectionStatus: supported ? "unknown" : "unsupported",
        createdBy: who.id,
        updatedBy: who.id,
      })
      .returning();
    await audit(who, "lab.cloud.account.create", saved!.id, { provider: input.provider, account: input.accountRef, tenant: input.scope, regions: input.regions, trust: input.trustRef ? "set" : "none" }, { db: tx });
    return saved!;
  });
  return accountView(row);
}

/** Edit, enable (approve), disable or revoke. Every rule is checked on the record as it would be stored. */
export async function updateAccount(who: Who, id: string, patch: UpdateAccountInput, registry: SandboxRegistry = SANDBOX_REGISTRY): Promise<AccountView> {
  const db = await getDb();
  const row = await db.transaction(async (tx) => {
    const [before] = await tx.select().from(schema.labCloudAccount).where(eq(schema.labCloudAccount.id, id)).for("update");
    if (!before) throw new PostError("No such cloud account.", 404);
    if (before.status === "revoked") throw refused(["A revoked account stays revoked: register a new one after review."]);
    const next = {
      ...before,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.regions !== undefined ? { regions: patch.regions } : {}),
      ...(patch.trustRef !== undefined ? { trustRef: patch.trustRef || null } : {}),
    };
    const problems = accountProblems(next);
    const now = new Date();
    let status = before.status;
    let approval: Partial<Row> = {};
    if (patch.action === "enable") {
      problems.push(...enableProblems({ ...next, status: before.status }, registry).filter((p) => !problems.includes(p)));
      status = "enabled";
      approval = { approvedBy: who.label, approvedAt: now };
    } else if (patch.action === "disable") status = "disabled";
    else if (patch.action === "revoke") {
      status = "revoked";
      approval = { revokedBy: who.label, revokedAt: now };
    } else if (before.status === "enabled" && (patch.regions !== undefined || patch.trustRef !== undefined)) {
      // A changed role or region list is a new approval: the account goes back to pending.
      status = "pending";
      approval = { approvedBy: null, approvedAt: null };
    }
    if (problems.length) throw refused(problems);
    const [saved] = await tx
      .update(schema.labCloudAccount)
      .set({ name: next.name, regions: next.regions, trustRef: next.trustRef, status, ...approval, updatedBy: who.id, updatedAt: now })
      .where(eq(schema.labCloudAccount.id, id))
      .returning();
    if (patch.action === "revoke") {
      await tx.update(schema.labCloudSession).set({ revokedAt: now, revokedBy: who.label }).where(and(eq(schema.labCloudSession.accountId, id), isNull(schema.labCloudSession.revokedAt)));
    }
    const action = patch.action ? `lab.cloud.account.${patch.action}` : "lab.cloud.account.update";
    await audit(who, action, id, { account: before.accountRef, from: before.status, to: status, regions: next.regions, trust: next.trustRef ? "set" : "none", registry: registry.version }, { db: tx, severity: patch.action ? "notice" : undefined });
    return saved!;
  });
  return accountView(row, registry);
}
