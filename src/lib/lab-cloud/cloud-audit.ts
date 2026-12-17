import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { redact } from "./redact";

/**
 * The Lab cloud audit trail (KAN-210, D-415): one row per spend, budget, kill-switch, reconciliation and cleanup
 * decision in lab_cloud_audit, which a trigger keeps append-only (UPDATE, DELETE and TRUNCATE are refused). Details
 * go through redact() so no credential can land in it, and name accounts and resources by id, never a person's email
 * address (the actor column alone may hold one; an erasure may replace it with "erased user"). Written in the caller's
 * transaction when one is given, so the decision and its record commit together.
 */
export type Actor = { id?: string | null; label: string };
type Exec = Pick<Db, "execute">;

export async function cloudAudit(actor: Actor | string, action: string, target: string | null, detail: Record<string, unknown> = {}, db?: Exec): Promise<void> {
  const exec = db ?? (await getDb());
  const who = typeof actor === "string" ? actor : actor.label;
  await exec.execute(sql`insert into lab_cloud_audit (actor, action, target, detail) values (${who}, ${action}, ${target}, ${JSON.stringify(redact(detail))}::jsonb)`);
}
