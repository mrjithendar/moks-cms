import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { audit } from "@/lib/audit";
import { cloudAudit, type Actor } from "./cloud-audit";

/**
 * The Lab cloud provisioning kill switch (KAN-210, D-415). Stored as the setting `lab_cloud.provisioning`; with no
 * row it is OFF. Provisioning (the apply gate, D-414) needs both this switch and `LAB_CLOUD_PROVISIONING=on`; a switch
 * that cannot be read counts as off (fails closed). Cleanup never reads it: turning provisioning off never stops the
 * removal of expired Lab resources. Every change is in the audit log and the append-only Lab cloud audit.
 */
export const KILL_SWITCH_KEY = "lab_cloud.provisioning";
export type KillSwitch = { enabled: boolean; changedBy: string | null; changedAt: string | null; reason: string | null; readable: boolean };

export async function killSwitchState(): Promise<KillSwitch> {
  try {
    const db = await getDb();
    const [row] = await db.select().from(schema.setting).where(eq(schema.setting.key, KILL_SWITCH_KEY));
    const v = (row?.value ?? {}) as { enabled?: unknown; reason?: unknown };
    return { enabled: v.enabled === true, changedBy: row?.updatedBy ?? null, changedAt: row?.updatedAt?.toISOString() ?? null, reason: typeof v.reason === "string" ? v.reason : null, readable: true };
  } catch {
    return { enabled: false, changedBy: null, changedAt: null, reason: "The switch could not be read: provisioning counts as off.", readable: false };
  }
}

export async function setKillSwitch(actor: Actor, enabled: boolean, reason: string): Promise<KillSwitch> {
  const db = await getDb();
  await db.transaction(async (tx) => {
    const value = { enabled, reason };
    await tx
      .insert(schema.setting)
      .values({ key: KILL_SWITCH_KEY, value, updatedBy: actor.label })
      .onConflictDoUpdate({ target: schema.setting.key, set: { value, updatedBy: actor.label, updatedAt: new Date() } });
    await cloudAudit(actor, enabled ? "provisioning.on" : "provisioning.off", KILL_SWITCH_KEY, { reason }, tx);
    await audit(actor, enabled ? "lab.cloud.provisioning.on" : "lab.cloud.provisioning.off", KILL_SWITCH_KEY, { reason }, { db: tx, severity: enabled ? "warning" : "notice" });
  });
  return killSwitchState();
}
