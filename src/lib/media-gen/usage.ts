import { and, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { deleteObject } from "../storage";

/** Usage for Admin → Site health: generation jobs of the last 24 hours by outcome. */
export async function generationUsage(now = Date.now()): Promise<Record<string, number>> {
  const db = await getDb();
  const rows = await db
    .select({ status: schema.mediaGenerationJob.status, n: sql<number>`count(*)::int` })
    .from(schema.mediaGenerationJob)
    .where(gt(schema.mediaGenerationJob.createdAt, new Date(now - 86_400_000)))
    .groupBy(schema.mediaGenerationJob.status);
  return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
}

/**
 * Temporary results no job keeps any more (Admin → Database → purge temporary media): candidates of finished jobs and
 * the pre-D-112 results nobody accepted, older than an hour. The bucket's lifecycle rule on tmp/ is the backstop.
 */
export async function expireGenerations(now = Date.now()): Promise<number> {
  const db = await getDb();
  const g = schema.imageGeneration;
  const old = await db
    .select({ id: g.id, tempKey: g.tempKey })
    .from(g)
    .leftJoin(schema.mediaGenerationJob, eq(schema.mediaGenerationJob.id, g.jobId))
    .where(
      and(
        inArray(g.status, ["succeeded", "running", "finalizing", "accepting"]),
        lt(g.createdAt, new Date(now - 3_600_000)),
        or(isNull(g.jobId), inArray(schema.mediaGenerationJob.status, ["completed", "failed", "cancelled"])),
      ),
    )
    .limit(200);
  for (const r of old) if (r.tempKey) await deleteObject(r.tempKey).catch(() => undefined);
  if (old.length) await db.update(g).set({ status: "expired", tempKey: null }).where(inArray(g.id, old.map((r) => r.id)));
  return old.length;
}
