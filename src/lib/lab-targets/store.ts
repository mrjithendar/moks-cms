import { asc, eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { audit } from "@/lib/audit";
import { PostError } from "@/lib/posts";
import { SeoApiError } from "@/lib/seo-intel/http";
import { AgentError, labTargetsDiscovery, probeLabTarget, type AgentDeps, type LabTargetProbe, type LabTargetsDiscovery } from "@/lib/seo-agent/client";
import {
  HEALTHS,
  LAB_NODE_SELECTOR,
  LAB_TARGET_ID,
  supported,
  targetProblems,
  unsupportedCapabilities,
  type Capability,
  type CreateInput,
  type Health,
  type UpdateInput,
} from "./model";

/**
 * Lab execution targets in the CMS (KAN-192, KAN-203, D-406). Admins only (the routes use seoRoute); every change is
 * audit-logged in the same transaction. The credential reference is stored but never returned: the view says only
 * whether one is set. Health and capabilities come from the agent's discovery (the Kubernetes API) and probes (a Lab
 * Job through the Lab Manager), never from a host's own report; there is no registration and no polling credential.
 */

type Row = typeof schema.labTarget.$inferSelect;
type Who = { id: string; label: string };

export type TargetView = {
  id: string;
  name: string;
  os: string;
  connection: string;
  selector: Record<string, string>;
  hostname: string | null;
  hasCredentialRef: boolean;
  capabilities: Capability[];
  concurrency: number;
  timeoutSeconds: number;
  enabled: boolean;
  maintenance: boolean;
  supported: boolean;
  health: string;
  healthDetail: Record<string, unknown>;
  healthCheckedAt: string | null;
  reconciledFromRunner: boolean;
  updatedAt: string;
};

export function view(r: Row): TargetView {
  return {
    id: r.id,
    name: r.name,
    os: r.os,
    connection: r.connection,
    selector: r.selector ?? {},
    hostname: r.hostname,
    hasCredentialRef: Boolean(r.credentialRef),
    capabilities: r.capabilities ?? [],
    concurrency: r.concurrency,
    timeoutSeconds: r.timeoutSeconds,
    enabled: r.enabled,
    maintenance: r.maintenance,
    supported: supported(r),
    health: r.health,
    healthDetail: r.healthDetail ?? {},
    healthCheckedAt: r.healthCheckedAt?.toISOString() ?? null,
    reconciledFromRunner: Boolean(r.legacyRunnerId),
    updatedAt: r.updatedAt.toISOString(),
  };
}

const refused = (problems: string[]) => new PostError(problems[0] ?? "The target is not valid.", 422, problems);

export async function listTargets(): Promise<TargetView[]> {
  const db = await getDb();
  const rows = await db.select().from(schema.labTarget).orderBy(asc(schema.labTarget.id));
  return rows.map(view);
}

async function getRow(id: string): Promise<Row> {
  const db = await getDb();
  const [row] = await db.select().from(schema.labTarget).where(eq(schema.labTarget.id, id));
  if (!row) throw new PostError(`No Lab target ${id}.`, 404);
  return row;
}

export async function getTarget(id: string): Promise<TargetView> {
  return view(await getRow(id));
}

/** Record a target. Only external Linux or Windows targets can be added (linux-lab exists from migration 0119); they
 * are stored disabled and unsupported, for later phases. */
export async function createTarget(who: Who, input: CreateInput): Promise<TargetView> {
  const shape = { ...input, selector: input.selector ?? {}, enabled: false };
  const problems = targetProblems(shape);
  if (problems.length) throw refused(problems);
  const db = await getDb();
  const row = await db.transaction(async (tx) => {
    const [exists] = await tx.select({ id: schema.labTarget.id }).from(schema.labTarget).where(eq(schema.labTarget.id, input.id));
    if (exists) throw new PostError(`A Lab target ${input.id} exists already.`, 409);
    const [saved] = await tx
      .insert(schema.labTarget)
      .values({
        id: input.id,
        name: input.name,
        os: input.os,
        connection: input.connection,
        selector: input.selector ?? {},
        hostname: input.hostname ?? null,
        credentialRef: input.credentialRef ?? null,
        concurrency: input.concurrency,
        timeoutSeconds: input.timeoutSeconds,
        enabled: false,
        health: supported(input) ? "unknown" : "unsupported",
        capabilities: supported(input) ? [] : unsupportedCapabilities(input),
        createdBy: who.id,
        updatedBy: who.id,
      })
      .returning();
    await audit(who, "lab.target.create", input.id, { name: input.name, os: input.os, connection: input.connection, credentialRef: input.credentialRef ? "set" : "none" }, { db: tx });
    return saved!;
  });
  return view(row);
}

/** Edit, enable, disable or put a target in maintenance. The policy is checked on the target as it would be stored. */
export async function updateTarget(who: Who, id: string, patch: UpdateInput): Promise<TargetView> {
  const db = await getDb();
  const row = await db.transaction(async (tx) => {
    const [before] = await tx.select().from(schema.labTarget).where(eq(schema.labTarget.id, id)).for("update");
    if (!before) throw new PostError(`No Lab target ${id}.`, 404);
    const next = {
      ...before,
      ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)),
    } as Row;
    const problems = targetProblems(next);
    if (problems.length) throw refused(problems);
    const changed = (Object.keys(patch) as (keyof UpdateInput)[]).filter((k) => patch[k] !== undefined && JSON.stringify(patch[k]) !== JSON.stringify(before[k as keyof Row]));
    if (!changed.length) return before;
    const [saved] = await tx
      .update(schema.labTarget)
      .set({ ...Object.fromEntries(changed.map((k) => [k, patch[k]])), updatedBy: who.id, updatedAt: new Date() })
      .where(eq(schema.labTarget.id, id))
      .returning();
    // What changed, never the credential reference itself.
    const detail: Record<string, unknown> = {};
    for (const k of changed) detail[k] = k === "credentialRef" ? (patch.credentialRef ? "changed" : "cleared") : { from: before[k as keyof Row] ?? null, to: patch[k] ?? null };
    const action =
      changed.length === 1 && changed[0] === "enabled" ? (patch.enabled ? "lab.target.enable" : "lab.target.disable")
      : changed.length === 1 && changed[0] === "maintenance" ? (patch.maintenance ? "lab.target.maintenance_on" : "lab.target.maintenance_off")
      : "lab.target.update";
    await audit(who, action, id, detail, { db: tx, severity: changed.includes("enabled") || changed.includes("maintenance") ? "notice" : undefined });
    return saved!;
  });
  return view(row);
}

const asHealth = (h: string): Health => ((HEALTHS as readonly string[]).includes(h) ? (h as Health) : "unknown");

/**
 * Probe a target: for linux-lab the agent reads its node from the Kubernetes API and runs one short sandbox Lab Job
 * through the Lab Manager; the outcome is stored as the target's health and verified capabilities. Any other target
 * reports unsupported without calling anything. A probe works on a disabled target or one in maintenance.
 */
export async function probeTarget(who: Who, id: string, deps?: AgentDeps): Promise<{ target: TargetView; probe: LabTargetProbe | null }> {
  const row = await getRow(id);
  let health: Health;
  let capabilities: Capability[];
  let detail: Record<string, unknown>;
  let probe: LabTargetProbe | null = null;
  if (!supported(row)) {
    health = "unsupported";
    capabilities = unsupportedCapabilities(row);
    detail = { reason: "only linux-lab is supported (D-406)" };
  } else {
    try {
      probe = await probeLabTarget(row.id, deps);
    } catch (e) {
      if (!(e instanceof AgentError)) throw e;
      throw new SeoApiError(`The Lab Manager could not probe ${row.id}: ${e.message}`, e.status >= 500 || e.status === 0 ? 502 : e.status, "agent_unavailable");
    }
    health = asHealth(probe.health);
    capabilities = probe.capabilities.map((c) => ({ id: String(c.id).slice(0, 40), ok: Boolean(c.ok), detail: String(c.detail ?? "").slice(0, 300) }));
    detail = {
      nodes: probe.worker.nodes.map((n) => ({ name: n.name, ready: n.ready, cordoned: n.cordoned, schedulable: n.schedulable, reason: n.reason, arch: n.arch, kubelet: n.kubelet })),
      available: probe.worker.available,
      reason: probe.worker.reason,
      probe: probe.probe ? { exitCode: probe.probe.exit_code, notStarted: probe.probe.not_started, queued: probe.probe.queued, node: probe.probe.node } : null,
      policy: LAB_NODE_SELECTOR,
    };
  }
  const db = await getDb();
  const saved = await db.transaction(async (tx) => {
    const [out] = await tx
      .update(schema.labTarget)
      .set({ health, capabilities, healthDetail: detail, healthCheckedAt: new Date() })
      .where(eq(schema.labTarget.id, row.id))
      .returning();
    await audit(who, "lab.target.probe", row.id, { health, ok: capabilities.filter((c) => c.ok).map((c) => c.id) }, { db: tx });
    return out!;
  });
  return { target: view(saved), probe };
}

/** Discovery (KAN-203): what the agent sees of linux-lab now, from the Kubernetes API. Read only; stores nothing. */
export async function discover(deps?: AgentDeps): Promise<{ discovery: LabTargetsDiscovery | null; error: string | null }> {
  try {
    return { discovery: await labTargetsDiscovery(deps), error: null };
  } catch (e) {
    if (!(e instanceof AgentError)) throw e;
    return { discovery: null, error: e.message };
  }
}

export { LAB_TARGET_ID };
