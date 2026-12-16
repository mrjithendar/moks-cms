import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { log } from "../log";
import { CallbackError } from "../seo-agent/callbacks";

/**
 * D-391 (KAN-177): stage checkpoints. After a drafting chain's research stage stores a complete brief, the web app
 * keeps a checkpoint keyed by (lineage, stage, inputs hash). "Resume from failed stage" starts the research flow with
 * resume: true; the flow computes the hash of what it would research from (seo-agent app/flows/checkpoints.py) and asks
 * here whether a checkpoint with exactly that hash still points at a complete brief. If so, the flow reuses it and makes
 * no research model calls; if not, it says why and researches as usual. Deterministic: no model decides a reuse.
 */
export const CHECKPOINT_STAGES = ["research"] as const;
export type CheckpointStage = (typeof CHECKPOINT_STAGES)[number];
export const REUSE_REASONS = ["no_checkpoint", "inputs_changed", "brief_not_complete", "unavailable"] as const;
export type ReuseReason = (typeof REUSE_REASONS)[number];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const INPUTS_HASH = /^[0-9a-f]{64}$/;

export const lineageOf = (calendarId: string) => `calendar:${calendarId}`;

/** Postgres "relation does not exist": the migration is not applied yet (a rollout, or a rollback). */
const missingTable = (e: unknown) => {
  const err = e as { code?: string; cause?: { code?: string }; message?: string };
  return err?.code === "42P01" || err?.cause?.code === "42P01" || /seo_flow_checkpoints.*does not exist|does not exist.*seo_flow_checkpoints/i.test(String(err?.message ?? ""));
};

/**
 * Records the research checkpoint for a complete brief. Best effort: a failure is logged and the brief stays stored,
 * because a missing checkpoint only means a later resume researches again. Returns whether a checkpoint was written.
 */
export async function recordResearchCheckpoint(db: Db, a: { calendarId: string; inputsHash: string; researchId: string; runId: string }): Promise<boolean> {
  if (!INPUTS_HASH.test(a.inputsHash)) return false;
  try {
    await db.execute(sql`
      insert into seo_flow_checkpoints (lineage, stage, inputs_hash, output_ref, run_id)
      values (${lineageOf(a.calendarId)}, 'research', ${a.inputsHash}, ${JSON.stringify({ researchId: a.researchId })}::jsonb, ${a.runId})
      on conflict (lineage, stage, inputs_hash) do update set output_ref = excluded.output_ref, run_id = excluded.run_id, created_at = now()`);
    return true;
  } catch (e) {
    log.warn("research checkpoint not recorded", { operation: "flow_checkpoint", outcome: missingTable(e) ? "table_missing" : "error" });
    return false;
  }
}

export type CheckpointReuse =
  | { reused: true; researchId: string; runId: string; claims: number; verified: number; sources: number }
  | { reused: false; reason: ReuseReason };

/**
 * The decision a resume asks for. Reuses only a checkpoint with exactly this hash whose brief is still complete
 * (saveResearch can store a brief as insufficient, and a later run replaces nothing in place). Counts the reuse.
 */
export async function reuseCheckpoint(db: Db, a: { calendarId: string; stage: CheckpointStage; inputsHash: string; runId: string }): Promise<CheckpointReuse> {
  const lineage = lineageOf(a.calendarId);
  try {
    const [cp] = rowsOf<{ id: string; output_ref: unknown; run_id: string }>(
      await db.execute(sql`select id, output_ref, run_id from seo_flow_checkpoints where lineage = ${lineage} and stage = ${a.stage} and inputs_hash = ${a.inputsHash}`),
    );
    if (!cp) {
      const [other] = rowsOf(await db.execute(sql`select 1 from seo_flow_checkpoints where lineage = ${lineage} and stage = ${a.stage} limit 1`));
      return { reused: false, reason: other ? "inputs_changed" : "no_checkpoint" };
    }
    const ref = (typeof cp.output_ref === "string" ? JSON.parse(cp.output_ref) : cp.output_ref) as { researchId?: unknown } | null;
    const researchId = typeof ref?.researchId === "string" && UUID.test(ref.researchId) ? ref.researchId : null;
    if (!researchId) return { reused: false, reason: "brief_not_complete" };
    const [brief] = rowsOf<{ status: string; claims: unknown; sources: unknown }>(
      await db.execute(sql`select status, claims, sources from seo_editorial_research where id = ${researchId} and calendar_id = ${a.calendarId}`),
    );
    if (!brief || brief.status !== "complete") return { reused: false, reason: "brief_not_complete" };
    const list = (v: unknown) => (Array.isArray(v) ? v : typeof v === "string" ? (JSON.parse(v) as unknown[]) : []) as { verified?: unknown }[];
    const claims = list(brief.claims);
    await db.execute(sql`update seo_flow_checkpoints set reused_count = reused_count + 1, last_reused_at = now(), last_reused_run_id = ${a.runId} where id = ${cp.id}`);
    log.info("research checkpoint reused", { operation: "flow_checkpoint", outcome: "reused" });
    return { reused: true, researchId, runId: cp.run_id, claims: claims.length, verified: claims.filter((c) => c?.verified === true).length, sources: list(brief.sources).length };
  } catch (e) {
    if (missingTable(e)) return { reused: false, reason: "unavailable" };
    throw e;
  }
}

/** Whether the item has any research checkpoint: the Resume action is offered only then. */
export async function hasResearchCheckpoint(db: Db, calendarId: string): Promise<boolean> {
  try {
    return rowsOf(await db.execute(sql`select 1 from seo_flow_checkpoints where lineage = ${lineageOf(calendarId)} and stage = 'research' limit 1`)).length > 0;
  } catch (e) {
    if (missingTable(e)) return false;
    throw e;
  }
}

const reuseSchema = z.object({ stage: z.enum(CHECKPOINT_STAGES), inputsHash: z.string().regex(INPUTS_HASH), runId: z.string().min(1).max(80) });

/** POST /editorial/research/{calendarId}/checkpoint — content_research_agent_flow's resume step. */
export async function checkpointReuseCallback(calendarId: string, body: unknown, opts: { db?: Db } = {}) {
  if (!UUID.test(calendarId)) throw new CallbackError("Invalid calendar id.", 400, "invalid");
  const parsed = reuseSchema.safeParse(body ?? {});
  if (!parsed.success) throw new CallbackError(`Invalid request: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).slice(0, 3).join("; ")}`, 400, "invalid");
  return reuseCheckpoint(opts.db ?? (await getDb()), { calendarId, ...parsed.data });
}
